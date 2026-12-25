//! Background workflow scheduling tick with optimistic concurrency checks.
use super::{
    dispatch::{execute_dispatch, poll_stage_probe, PollInput, PollOutcome},
    runner::{self, now_iso, now_ms, plan_step, push_audit},
    schema::{RunStatus, StageStatus, TransitionMode},
    store::WorkflowStore,
    EngineState,
};
use std::sync::{Mutex, PoisonError};

pub(super) fn agy_key(run_id: &str, stage_index: usize, attempt_id: u64) -> String {
    format!("wf:{run_id}:{stage_index}:{attempt_id}")
}

pub(super) fn tick(
    app: &tauri::AppHandle,
    state: &Mutex<EngineState>,
    store: &WorkflowStore,
) -> bool {
    let mut changed = false;

    // Step 1: Plan dispatch jobs under lock, persisting candidate runs before committing.
    let jobs = {
        let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
        let state_ref = &mut *guard;
        let mut agy_busy = !state_ref.antigravity_in_flight.is_empty();
        let mut jobs = Vec::new();
        for run in &mut state_ref.runs {
            if run.status != RunStatus::Running {
                continue;
            }
            let mut candidate = run.clone();
            let (job, step_changed) = plan_step(&mut candidate, agy_busy);
            if !step_changed {
                continue;
            }
            if store.save_run(&candidate).is_err() {
                continue;
            }
            if let Some(ref j) = job {
                if j.agent == "antigravity" {
                    agy_busy = true;
                    state_ref
                        .antigravity_in_flight
                        .insert(agy_key(&j.run_id, j.stage_index, j.attempt_id));
                }
            }
            *run = candidate;
            state_ref.revision = state_ref.revision.saturating_add(1);
            changed = true;
            if let Some(j) = job {
                jobs.push(j);
            }
        }
        jobs
    };

    // Step 2: Execute external dispatches outside lock with pre/post optimistic validation.
    for job in jobs {
        let still_valid = {
            let guard = state.lock().unwrap_or_else(PoisonError::into_inner);
            guard.runs.iter().any(|r| {
                r.id == job.run_id
                    && r.revision == job.expected_revision
                    && r.status == RunStatus::Running
                    && r.current_stage_index == job.stage_index
                    && r.stages.get(job.stage_index).is_some_and(|s| {
                        s.status == StageStatus::Running
                            && s.active_attempt_id == job.attempt_id
                    })
            })
        };
        if !still_valid {
            if job.agent == "antigravity" {
                let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
                guard
                    .antigravity_in_flight
                    .remove(&agy_key(&job.run_id, job.stage_index, job.attempt_id));
            }
            continue;
        }
        let outcome = execute_dispatch(app, &job);
        let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
        let state_ref = &mut *guard;
        let key = agy_key(&job.run_id, job.stage_index, job.attempt_id);
        let Some(run) = state_ref.runs.iter_mut().find(|r| r.id == job.run_id) else {
            state_ref.antigravity_in_flight.remove(&key);
            continue;
        };
        let valid_commit = run.stages.get(job.stage_index).is_some_and(|s| {
            s.active_attempt_id == job.attempt_id && s.status == StageStatus::Running
        });
        if !valid_commit {
            if outcome.is_err() {
                state_ref.antigravity_in_flight.remove(&key);
            }
            continue;
        }
        let mut candidate = run.clone();
        if let Some(exec) = candidate.stages.get_mut(job.stage_index) {
            let stage_id = exec.stage_id.clone();
            match outcome {
                Ok(receipt) => {
                    if !receipt.session_id.is_empty() {
                        exec.session_id = Some(receipt.session_id);
                    }
                    exec.transcript_cursor = receipt.cursor;
                    exec.delivery_state = Some(receipt.state.clone());
                    exec.sent_at_ms = Some(now_ms());
                    candidate.pending_feedback = None;
                    if receipt.state == "uncertain" {
                        exec.status = StageStatus::Failed;
                        exec.ended_at = Some(now_iso());
                        exec.reason = Some(receipt.reason.unwrap_or_else(|| {
                            "投递回执不确定，请核对目标会话后再决定是否重试".into()
                        }));
                        candidate.status = RunStatus::Failed;
                        state_ref.antigravity_in_flight.remove(&key);
                        push_audit(
                            &mut candidate,
                            "dispatch_uncertain",
                            &job.agent,
                            Some(&stage_id),
                            "投递状态不确定，已暂停自动推进并等待人工核对",
                        );
                    } else {
                        exec.reason = receipt.reason.or_else(|| Some("执行中…".into()));
                        push_audit(
                            &mut candidate,
                            "dispatch",
                            &job.agent,
                            Some(&stage_id),
                            format!("任务已投递至目标 Agent（状态：{}）", receipt.state),
                        );
                    }
                }
                Err(err) => {
                    exec.status = StageStatus::Failed;
                    exec.ended_at = Some(now_iso());
                    exec.reason = Some(err.clone());
                    candidate.status = RunStatus::Failed;
                    state_ref.antigravity_in_flight.remove(&key);
                    push_audit(
                        &mut candidate,
                        "dispatch_failed",
                        &job.agent,
                        Some(&stage_id),
                        err,
                    );
                }
            }
            if store.save_run(&candidate).is_ok() {
                *run = candidate;
                state_ref.revision = state_ref.revision.saturating_add(1);
                changed = true;
            }
        }
    }

    // Step 3: Poll currently running stages (including paused runs so finished turns settle).
    let poll_inputs: Vec<PollInput> = {
        let guard = state.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .runs
            .iter()
            .filter_map(|run| {
                if !matches!(run.status, RunStatus::Running | RunStatus::Paused) {
                    return None;
                }
                let idx = run.current_stage_index;
                let exec = run.stages.get(idx)?;
                let def = run.template_snapshot.stages.get(idx)?;
                if exec.status != StageStatus::Running {
                    return None;
                }
                Some(PollInput {
                    run_id: run.id.clone(),
                    stage_index: idx,
                    attempt_id: exec.active_attempt_id,
                    agent: exec.resolved.agent.clone(),
                    session_id: exec.session_id.clone().unwrap_or_default(),
                    prompt: exec.prompt_text.clone(),
                    cursor: exec.transcript_cursor,
                    turn_id: exec.turn_id.clone(),
                    sent_at_ms: exec.sent_at_ms.unwrap_or_else(now_ms),
                    timeout_secs: def.timeout_secs,
                    is_paused: run.status == RunStatus::Paused,
                })
            })
            .collect()
    };

    for input in poll_inputs {
        let outcome = poll_stage_probe(app, &input);
        if matches!(outcome, PollOutcome::NoChange) {
            continue;
        }
        let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
        let state_ref = &mut *guard;
        let key = agy_key(&input.run_id, input.stage_index, input.attempt_id);
        let Some(run) = state_ref.runs.iter_mut().find(|r| r.id == input.run_id) else {
            state_ref.antigravity_in_flight.remove(&key);
            continue;
        };
        let still_same = run.current_stage_index == input.stage_index
            && run.stages.get(input.stage_index).is_some_and(|s| {
                s.status == StageStatus::Running && s.active_attempt_id == input.attempt_id
            });
        if !still_same {
            continue;
        }
        let mut candidate = run.clone();
        let idx = input.stage_index;
        let stage_id = candidate.stages[idx].stage_id.clone();
        match outcome {
            PollOutcome::TurnRunning {
                turn_id,
                turn_cursor,
            } => {
                candidate.stages[idx].turn_id = turn_id;
                candidate.stages[idx].transcript_cursor = Some(turn_cursor);
                candidate.revision = candidate.revision.saturating_add(1);
                candidate.updated_at = now_iso();
            }
            PollOutcome::TimedOut => {
                candidate.stages[idx].status = StageStatus::Failed;
                candidate.stages[idx].ended_at = Some(now_iso());
                candidate.stages[idx].duration_ms =
                    Some(now_ms().saturating_sub(input.sent_at_ms).max(0));
                candidate.stages[idx].reason =
                    Some("阶段执行超时，可手动重试或改派其他 Agent".into());
                candidate.status = RunStatus::Failed;
                state_ref.antigravity_in_flight.remove(&key);
                push_audit(&mut candidate, "timeout", "system", Some(&stage_id), "阶段执行超时");
            }
            PollOutcome::TurnCompleted {
                answer,
                outcome: turn_outcome,
                turn_id,
                turn_cursor,
            } => {
                state_ref.antigravity_in_flight.remove(&key);
                candidate.stages[idx].turn_id = turn_id;
                candidate.stages[idx].transcript_cursor = Some(turn_cursor);
                candidate.stages[idx].ended_at = Some(now_iso());
                candidate.stages[idx].duration_ms =
                    Some(now_ms().saturating_sub(input.sent_at_ms).max(0));
                let bad_outcome = turn_outcome.as_deref().is_some_and(|o| {
                    matches!(o, "failed" | "error" | "interrupted" | "cancelled")
                });
                let cleaned_answer = answer.filter(|s| !s.trim().is_empty());
                if bad_outcome {
                    let label = turn_outcome.unwrap_or_else(|| "failed".into());
                    candidate.stages[idx].status = StageStatus::Failed;
                    candidate.stages[idx].output_text = cleaned_answer;
                    candidate.stages[idx].reason = Some(format!(
                        "目标 Agent 本轮异常结束（{label}），已停止自动流转"
                    ));
                    candidate.status = RunStatus::Failed;
                    push_audit(
                        &mut candidate,
                        "stage_failed",
                        &input.agent,
                        Some(&stage_id),
                        format!("Agent 本轮异常结束：{label}"),
                    );
                } else if cleaned_answer.is_none() {
                    candidate.stages[idx].status = StageStatus::WaitingConfirm;
                    candidate.stages[idx].reason =
                        Some("Agent 已结束但未捕获到明确文本输出，请核对关联会话后人工确认".into());
                    if candidate.status != RunStatus::Paused {
                        candidate.status = RunStatus::WaitingConfirm;
                    }
                    push_audit(
                        &mut candidate,
                        "stage_empty_output",
                        &input.agent,
                        Some(&stage_id),
                        "未捕获到文本输出，转为人工确认",
                    );
                } else {
                    candidate.stages[idx].output_text = cleaned_answer;
                    candidate.stages[idx].reason = None;
                    let mode = candidate.template_snapshot.stages[idx].transition_mode;
                    if candidate.status == RunStatus::Paused || mode == TransitionMode::Manual {
                        candidate.stages[idx].status = StageStatus::WaitingConfirm;
                        if candidate.status != RunStatus::Paused {
                            candidate.status = RunStatus::WaitingConfirm;
                        }
                        push_audit(
                            &mut candidate,
                            "stage_done_wait_confirm",
                            &input.agent,
                            Some(&stage_id),
                            "阶段产出已完成，等待人工确认后进入下一阶段",
                        );
                    } else {
                        candidate.stages[idx].status = StageStatus::Completed;
                        push_audit(
                            &mut candidate,
                            "stage_completed",
                            &input.agent,
                            Some(&stage_id),
                            "阶段执行完成并自动流转",
                        );
                        runner::advance_from(&mut candidate, idx);
                    }
                }
            }
            PollOutcome::NoChange => continue,
        }
        if store.save_run(&candidate).is_ok() {
            *run = candidate;
            state_ref.revision = state_ref.revision.saturating_add(1);
            changed = true;
        }
    }
    changed
}
