//! Pure step planner: evaluates a running workflow and produces an external DispatchJob.
use super::{
    rules::build_stage_prompt,
    runner::{now_iso, push_audit},
    schema::{RunStatus, StageKind, StageStatus, WorkflowRun},
    validate::validate_run,
};

pub struct DispatchJob {
    pub run_id: String,
    pub expected_revision: u64,
    pub stage_index: usize,
    pub attempt_id: u64,
    pub request_id: String,
    pub agent: String,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub folder: String,
    pub prompt: String,
    pub existing_session_id: Option<String>,
}

fn has_unapproved_gate_before(run: &WorkflowRun, index: usize) -> bool {
    run.stages
        .iter()
        .take(index)
        .enumerate()
        .any(|(i, exec)| {
            let Some(def) = run.template_snapshot.stages.get(i) else {
                return true;
            };
            (def.kind == StageKind::HumanGate || def.requires_approval)
                && exec.status != StageStatus::Completed
        })
}

/// Evaluates one active run and returns `(Option<DispatchJob>, changed)`.
pub fn plan_step(run: &mut WorkflowRun, antigravity_busy: bool) -> (Option<DispatchJob>, bool) {
    if run.status != RunStatus::Running {
        return (None, false);
    }
    if validate_run(run).is_err() {
        run.status = RunStatus::Failed;
        push_audit(
            run,
            "invalid_state",
            "system",
            None,
            "工作流状态损坏，已停止调度",
        );
        return (None, true);
    }
    let idx = run.current_stage_index;
    let Some(def) = run.template_snapshot.stages.get(idx).cloned() else {
        run.status = RunStatus::Failed;
        return (None, true);
    };
    if run.stages[idx].status != StageStatus::Pending {
        return (None, false);
    }

    if def.block_execution_until_approved && has_unapproved_gate_before(run, idx) {
        run.stages[idx].status = StageStatus::WaitingApproval;
        run.stages[idx].reason = Some("前置方案审核/确认尚未通过，禁止进入执行阶段".into());
        run.status = RunStatus::WaitingApproval;
        push_audit(
            run,
            "blocked_by_gate",
            "system",
            Some(&def.id),
            "前置审批门禁未通过，阻断执行阶段",
        );
        return (None, true);
    }

    if def.kind == StageKind::HumanGate
        || (def.requires_approval && !run.stages[idx].approval_granted)
    {
        run.stages[idx].status = StageStatus::WaitingApproval;
        run.stages[idx].started_at.get_or_insert_with(now_iso);
        run.stages[idx].reason = Some(if def.kind == StageKind::HumanGate {
            "等待人工确认后进入下一阶段".into()
        } else {
            "等待人工审批后开始执行".into()
        });
        run.status = RunStatus::WaitingApproval;
        push_audit(
            run,
            "wait_approval",
            "system",
            Some(&def.id),
            "阶段已暂停，等待人工审批/确认",
        );
        return (None, true);
    }

    if run.stages[idx].resolved.agent == "antigravity" && antigravity_busy {
        let wait_msg = "等待另一个 Antigravity 会话完成后自动启动";
        if run.stages[idx].reason.as_deref() != Some(wait_msg) {
            run.stages[idx].reason = Some(wait_msg.into());
            run.revision = run.revision.saturating_add(1);
            run.updated_at = now_iso();
            return (None, true);
        }
        return (None, false);
    }

    let upstream: Vec<(String, String, String)> = run.stages[..idx]
        .iter()
        .filter(|s| s.status == StageStatus::Completed)
        .filter_map(|s| {
            s.output_text
                .as_ref()
                .filter(|t| !t.trim().is_empty())
                .map(|t| (s.stage_name.clone(), s.resolved.agent.clone(), t.clone()))
        })
        .collect();
    let upstream_ids: Vec<String> = run.stages[..idx]
        .iter()
        .filter(|s| s.status == StageStatus::Completed)
        .map(|s| s.stage_id.clone())
        .collect();

    // Keep pending_feedback intact until external dispatch succeeds (P1-9).
    let resolved = run.stages[idx].resolved.clone();
    let prompt = build_stage_prompt(
        run,
        &def,
        &resolved,
        &upstream,
        run.pending_feedback.as_deref(),
    );

    run.revision = run.revision.saturating_add(1);
    let expected_revision = run.revision;
    let exec = &mut run.stages[idx];
    exec.status = StageStatus::Running;
    exec.attempts = exec.attempts.saturating_add(1);
    exec.active_attempt_id = exec.active_attempt_id.saturating_add(1);
    let attempt_id = exec.active_attempt_id;
    let request_id = format!("wf-{}-{}-{}", run.id, def.id, exec.attempts);
    exec.request_id = Some(request_id.clone());
    exec.prompt_text = prompt.clone();
    exec.upstream_stage_ids = upstream_ids;
    exec.started_at = Some(now_iso());
    exec.sent_at_ms = None; // Stamped after dispatch succeeds (P1-10)
    exec.turn_id = None;
    exec.reason = Some(format!("正在向 {} 投递任务…", resolved.agent));
    let existing_session = exec.session_id.clone();
    run.updated_at = now_iso();

    (
        Some(DispatchJob {
            run_id: run.id.clone(),
            expected_revision,
            stage_index: idx,
            attempt_id,
            request_id,
            agent: resolved.agent,
            model: resolved.model,
            reasoning_effort: resolved.reasoning_effort,
            folder: run.project_path.clone(),
            prompt,
            existing_session_id: existing_session,
        }),
        true,
    )
}
