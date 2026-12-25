//! Pure multi-agent workflow state-machine transitions.
use super::{
    rules::{resolve_stage_assignment, TaskStageOverride},
    schema::{
        AuditEvent, CollaborationConfig, RunStatus, StageAttemptRecord, StageExecution, StageKind,
        StageStatus, WorkflowRun, WorkflowTemplate,
    },
    validate::{can_skip_stage, check_template_scope, validate_run},
};
pub use super::planner::{plan_step, DispatchJob};
use chrono::Utc;
use std::collections::BTreeMap;

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn new_run(
    template: &WorkflowTemplate,
    config: &CollaborationConfig,
    goal: String,
    project_path: String,
    source_session_id: Option<String>,
    overrides: &BTreeMap<String, TaskStageOverride>,
) -> Result<WorkflowRun, String> {
    if template.stages.is_empty() {
        return Err("工作流至少需要一个阶段".into());
    }
    check_template_scope(template, &project_path)?;
    let created = now_iso();
    let stages = template
        .stages
        .iter()
        .map(|stage| {
            let resolved = resolve_stage_assignment(
                stage,
                &project_path,
                overrides.get(&stage.id),
                config,
            );
            StageExecution {
                stage_id: stage.id.clone(),
                stage_name: stage.name.clone(),
                kind: stage.kind,
                status: StageStatus::Pending,
                resolved,
                session_id: None,
                prompt_text: String::new(),
                upstream_stage_ids: Vec::new(),
                output_text: None,
                reason: None,
                started_at: None,
                ended_at: None,
                duration_ms: None,
                attempts: 0,
                active_attempt_id: 0,
                sent_at_ms: None,
                transcript_cursor: None,
                turn_id: None,
                request_id: None,
                delivery_state: None,
                approval_granted: false,
                approved_attempt: 0,
                approved_at: None,
                attempt_history: Vec::new(),
                allowed_actions: Vec::new(),
            }
        })
        .collect();
    let id = format!("run-{}", uuid::Uuid::new_v4().simple());
    let mut run = WorkflowRun {
        id,
        revision: 1,
        template_id: template.id.clone(),
        template_name: template.name.clone(),
        goal,
        project_path,
        source_session_id,
        status: RunStatus::Running,
        current_stage_index: 0,
        template_snapshot: template.clone(),
        rules_snapshot: config.clone(),
        stages,
        audit_log: Vec::new(),
        pending_feedback: None,
        created_at: created.clone(),
        updated_at: created,
    };
    push_audit(&mut run, "start", "user", None, "启动多 Agent 工作流运行");
    Ok(run)
}

pub fn push_audit(
    run: &mut WorkflowRun,
    action: &str,
    actor: &str,
    stage_id: Option<&str>,
    detail: impl Into<String>,
) {
    let at = now_iso();
    run.revision = run.revision.saturating_add(1);
    run.updated_at = at.clone();
    run.audit_log.push(AuditEvent {
        at,
        action: action.into(),
        actor: actor.into(),
        stage_id: stage_id.map(str::to_owned),
        detail: detail.into(),
    });
}

fn find_stage_index(run: &WorkflowRun, stage_id: &str) -> Result<usize, String> {
    validate_run(run)?;
    run.stages
        .iter()
        .position(|s| s.stage_id == stage_id)
        .ok_or_else(|| format!("未找到阶段：{stage_id}"))
}

fn archive_and_reset_stage(exec: &mut StageExecution, reset_session: bool, reset_approval: bool) {
    if exec.attempts > 0 || exec.output_text.is_some() || exec.started_at.is_some() {
        exec.attempt_history.push(StageAttemptRecord {
            attempt: exec.attempts,
            agent: exec.resolved.agent.clone(),
            model: exec.resolved.model.clone(),
            session_id: exec.session_id.clone(),
            status: exec.status,
            started_at: exec.started_at.clone(),
            ended_at: exec.ended_at.clone(),
            duration_ms: exec.duration_ms,
            output_text: exec.output_text.clone(),
            reason: exec.reason.clone(),
        });
    }
    exec.status = StageStatus::Pending;
    exec.prompt_text.clear();
    exec.output_text = None;
    exec.reason = None;
    exec.started_at = None;
    exec.ended_at = None;
    exec.duration_ms = None;
    exec.sent_at_ms = None;
    exec.transcript_cursor = None;
    exec.turn_id = None;
    exec.request_id = None;
    exec.delivery_state = None;
    if reset_session {
        exec.session_id = None;
    }
    if reset_approval {
        exec.approval_granted = false;
        exec.approved_attempt = 0;
        exec.approved_at = None;
    }
}

pub fn approve_or_confirm(
    run: &mut WorkflowRun,
    stage_id: &str,
    note: Option<&str>,
) -> Result<(), String> {
    if run.status.is_terminal() {
        return Err("该工作流已结束，无法继续审批或确认".into());
    }
    let idx = find_stage_index(run, stage_id)?;
    if idx != run.current_stage_index {
        return Err("仅允许对当前活跃阶段执行审批或确认".into());
    }
    let status = run.stages[idx].status;
    let is_human = run.stages[idx].kind == StageKind::HumanGate;
    match status {
        StageStatus::WaitingApproval if is_human => {
            let now = now_iso();
            run.stages[idx].status = StageStatus::Completed;
            run.stages[idx].approval_granted = true;
            run.stages[idx].approved_at = Some(now.clone());
            run.stages[idx].ended_at = Some(now);
            run.stages[idx].output_text = Some(
                note.filter(|s| !s.trim().is_empty())
                    .unwrap_or("人工已确认通过")
                    .into(),
            );
            run.stages[idx].reason = None;
            advance_from(run, idx);
            push_audit(
                run,
                "approve_gate",
                "user",
                Some(stage_id),
                note.unwrap_or("人工确认门禁通过"),
            );
            Ok(())
        }
        StageStatus::WaitingApproval => {
            let now = now_iso();
            let next_attempt = run.stages[idx].attempts.saturating_add(1);
            run.stages[idx].status = StageStatus::Pending;
            run.stages[idx].approval_granted = true;
            run.stages[idx].approved_attempt = next_attempt;
            run.stages[idx].approved_at = Some(now);
            run.stages[idx].reason = Some("已获人工批准，等待调度执行".into());
            run.current_stage_index = idx;
            run.status = RunStatus::Running;
            push_audit(
                run,
                "approve_stage",
                "user",
                Some(stage_id),
                note.unwrap_or("批准阶段进入执行"),
            );
            Ok(())
        }
        StageStatus::WaitingConfirm => {
            run.stages[idx].status = StageStatus::Completed;
            run.stages[idx].reason = None;
            if let Some(n) = note.filter(|s| !s.trim().is_empty()) {
                let merged = match &run.stages[idx].output_text {
                    Some(prev) => format!("{prev}\n\n[人工补充] {n}"),
                    None => n.into(),
                };
                run.stages[idx].output_text = Some(merged);
            }
            advance_from(run, idx);
            push_audit(
                run,
                "confirm_stage",
                "user",
                Some(stage_id),
                note.unwrap_or("确认阶段结果并进入下一阶段"),
            );
            Ok(())
        }
        _ => Err("当前阶段未处于等待审批或等待确认状态".into()),
    }
}

pub fn reject_stage(
    run: &mut WorkflowRun,
    stage_id: &str,
    target_stage_id: Option<&str>,
    reason: &str,
) -> Result<(), String> {
    if matches!(run.status, RunStatus::Completed | RunStatus::Cancelled) {
        return Err("已完成或已取消的工作流无法退回".into());
    }
    let idx = find_stage_index(run, stage_id)?;
    if idx != run.current_stage_index {
        return Err("仅允许退回当前阶段".into());
    }
    if !matches!(
        run.stages[idx].status,
        StageStatus::WaitingApproval | StageStatus::WaitingConfirm | StageStatus::Failed
    ) {
        return Err("仅等待审批、等待确认或失败的阶段允许退回".into());
    }
    let configured_target = run
        .template_snapshot
        .stages
        .get(idx)
        .and_then(|s| s.reject_target_stage_id.as_deref());
    let target_id = target_stage_id
        .filter(|s| !s.trim().is_empty())
        .or(configured_target)
        .ok_or("请指定审核不通过后要退回的目标阶段")?;
    let target_idx = find_stage_index(run, target_id)?;
    if target_idx >= idx {
        return Err("退回目标必须是当前阶段之前的阶段".into());
    }
    let stage_name = run.stages[idx].stage_name.clone();
    let target_name = run.stages[target_idx].stage_name.clone();
    run.stages[idx].status = StageStatus::Rejected;
    run.stages[idx].reason = Some(reason.to_owned());
    for stage in &mut run.stages[target_idx..=idx] {
        archive_and_reset_stage(stage, false, true);
    }
    run.current_stage_index = target_idx;
    run.status = RunStatus::Running;
    run.pending_feedback = Some(format!(
        "阶段「{stage_name}」审核未通过，退回至「{target_name}」重做。意见：{reason}"
    ));
    push_audit(
        run,
        "reject",
        "user",
        Some(stage_id),
        format!("退回至「{target_name}」：{reason}"),
    );
    Ok(())
}

pub fn reassign_stage(
    run: &mut WorkflowRun,
    stage_id: &str,
    agent: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
) -> Result<(), String> {
    if matches!(run.status, RunStatus::Completed | RunStatus::Cancelled) {
        return Err("已结束的工作流不能改派负责人".into());
    }
    let idx = find_stage_index(run, stage_id)?;
    if idx < run.current_stage_index {
        return Err("已完成的历史阶段不支持改派".into());
    }
    if run.stages[idx].kind == StageKind::HumanGate {
        return Err("人工确认节点不能分配给 Agent".into());
    }
    if matches!(
        run.stages[idx].status,
        StageStatus::Running | StageStatus::Completed | StageStatus::Skipped
    ) {
        return Err("正在运行或已完成的阶段不可直接改派，请先等待完成、失败或退回".into());
    }
    let trimmed_agent = agent.trim().to_owned();
    if trimmed_agent.is_empty() {
        return Err("请选择有效的目标 Agent".into());
    }
    let agent_changed = run.stages[idx].resolved.agent != trimmed_agent;
    if agent_changed {
        let prev_status = run.stages[idx].status;
        archive_and_reset_stage(&mut run.stages[idx], true, false);
        run.stages[idx].status = prev_status;
    }
    let detail = format!(
        "人工改派为 {}（模型：{}）{}",
        trimmed_agent,
        model.as_deref().unwrap_or("默认"),
        if agent_changed {
            "，已重置关联会话上下文"
        } else {
            ""
        }
    );
    run.stages[idx].resolved.agent = trimmed_agent;
    run.stages[idx].resolved.model = model.filter(|s| !s.trim().is_empty());
    run.stages[idx].resolved.reasoning_effort =
        reasoning_effort.filter(|s| !s.trim().is_empty());
    run.stages[idx].resolved.source = "manual_reassign".into();
    push_audit(run, "reassign", "user", Some(stage_id), detail);
    Ok(())
}

pub fn skip_stage(run: &mut WorkflowRun, stage_id: &str, reason: &str) -> Result<(), String> {
    let idx = find_stage_index(run, stage_id)?;
    if !can_skip_stage(run, idx) {
        return Err("当前阶段不允许跳过（仅当前活跃、非审批门禁且非运行中的阶段可跳过）".into());
    }
    run.stages[idx].status = StageStatus::Skipped;
    run.stages[idx].ended_at = Some(now_iso());
    run.stages[idx].reason = Some(if reason.trim().is_empty() {
        "人工跳过".into()
    } else {
        reason.to_owned()
    });
    advance_from(run, idx);
    push_audit(run, "skip", "user", Some(stage_id), reason.to_owned());
    Ok(())
}

pub fn retry_stage(run: &mut WorkflowRun, stage_id: &str) -> Result<(), String> {
    if matches!(run.status, RunStatus::Completed | RunStatus::Cancelled) {
        return Err("已完成或已取消的工作流不可重试阶段".into());
    }
    let idx = find_stage_index(run, stage_id)?;
    if idx != run.current_stage_index {
        return Err("仅允许重试当前阶段（若需回退前置阶段，请使用退回功能）".into());
    }
    if !matches!(
        run.stages[idx].status,
        StageStatus::Failed | StageStatus::WaitingConfirm | StageStatus::Rejected
    ) {
        return Err("仅失败或等待确认的当前阶段支持直接重试".into());
    }
    archive_and_reset_stage(&mut run.stages[idx], false, false);
    run.current_stage_index = idx;
    run.status = RunStatus::Running;
    push_audit(
        run,
        "retry",
        "user",
        Some(stage_id),
        "从该阶段重新执行（保留已成功上游阶段）",
    );
    Ok(())
}

pub fn pause_run(run: &mut WorkflowRun) -> Result<(), String> {
    if !matches!(
        run.status,
        RunStatus::Running | RunStatus::WaitingApproval | RunStatus::WaitingConfirm
    ) {
        return Err("当前工作流状态不可暂停".into());
    }
    run.status = RunStatus::Paused;
    push_audit(run, "pause", "user", None, "人工暂停工作流");
    Ok(())
}

pub fn resume_run(run: &mut WorkflowRun) -> Result<(), String> {
    validate_run(run)?;
    if run.status != RunStatus::Paused {
        return Err("仅已暂停的工作流可以恢复".into());
    }
    run.status = match run.stages[run.current_stage_index].status {
        StageStatus::WaitingApproval => RunStatus::WaitingApproval,
        StageStatus::WaitingConfirm => RunStatus::WaitingConfirm,
        StageStatus::Failed => RunStatus::Failed,
        _ => RunStatus::Running,
    };
    push_audit(run, "resume", "user", None, "恢复运行工作流");
    Ok(())
}

pub fn cancel_run(run: &mut WorkflowRun) -> Result<(), String> {
    if run.status.is_terminal() {
        return Err("该工作流已经结束".into());
    }
    run.status = RunStatus::Cancelled;
    for s in &mut run.stages {
        if matches!(
            s.status,
            StageStatus::Pending
                | StageStatus::Running
                | StageStatus::WaitingApproval
                | StageStatus::WaitingConfirm
        ) {
            s.status = StageStatus::Cancelled;
            s.ended_at.get_or_insert_with(now_iso);
        }
    }
    push_audit(run, "cancel", "user", None, "人工取消工作流");
    Ok(())
}

pub fn advance_from(run: &mut WorkflowRun, completed_idx: usize) {
    if completed_idx + 1 >= run.stages.len() {
        run.status = RunStatus::Completed;
        run.current_stage_index = completed_idx;
        push_audit(run, "complete", "system", None, "全部阶段已完成");
    } else {
        run.current_stage_index = completed_idx + 1;
        run.status = RunStatus::Running;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflows::schema::WorkflowCatalog;

    fn sample_run() -> WorkflowRun {
        let now = "2026-12-24T00:00:00Z";
        let cfg = CollaborationConfig::seeded(now);
        let cat = WorkflowCatalog::seeded(now);
        new_run(
            &cat.templates[0],
            &cfg,
            "实现多 Agent 协作".into(),
            "/work/demo".into(),
            None,
            &BTreeMap::new(),
        )
        .unwrap()
    }

    #[test]
    fn workflow_state_machine_handles_approval_reject_and_retry_without_rerunning_done() {
        let mut run = sample_run();

        // Stage 0 (analyze) dispatches cleanly
        let (job0, changed0) = plan_step(&mut run, false);
        assert!(changed0);
        let job0 = job0.expect("stage 0 should dispatch");
        assert_eq!(job0.agent, "claude");
        run.stages[0].status = StageStatus::Completed;
        run.stages[0].output_text = Some("需求文档内容".into());
        advance_from(&mut run, 0);

        // Stage 1 (author) gets upstream context from stage 0
        let (job1, _) = plan_step(&mut run, false);
        let job1 = job1.expect("stage 1 should dispatch");
        assert_eq!(job1.agent, "antigravity");
        assert!(job1.prompt.contains("需求文档内容"));
        run.stages[1].status = StageStatus::Completed;
        run.stages[1].output_text = Some("方案初稿".into());
        advance_from(&mut run, 1);

        // Stage 2 (review) waits for confirm -> rejected back to stage 1
        let (job2, _) = plan_step(&mut run, false);
        assert_eq!(job2.unwrap().agent, "codex");
        run.stages[2].status = StageStatus::WaitingConfirm;
        run.status = RunStatus::WaitingConfirm;
        reject_stage(&mut run, "review", None, "需补充回滚策略").unwrap();
        assert_eq!(run.current_stage_index, 1);
        assert_eq!(run.stages[0].status, StageStatus::Completed);
        assert_eq!(run.stages[1].status, StageStatus::Pending);
        assert!(run.stages[1].output_text.is_none());
        assert_eq!(run.stages[1].attempt_history.len(), 1);

        // Stage 1 re-dispatches with rejection feedback (kept until dispatch succeeds)
        let (job1b, _) = plan_step(&mut run, false);
        assert!(job1b.unwrap().prompt.contains("需补充回滚策略"));
        assert!(run.pending_feedback.is_some());
        run.pending_feedback = None;
        run.stages[1].status = StageStatus::Completed;
        advance_from(&mut run, 1);

        // Stage 2 confirmed -> Stage 3 human gate pauses for approval
        run.stages[2].status = StageStatus::WaitingConfirm;
        run.status = RunStatus::WaitingConfirm;
        approve_or_confirm(&mut run, "review", Some("通过")).unwrap();
        assert!(plan_step(&mut run, false).0.is_none());
        assert_eq!(run.stages[3].status, StageStatus::WaitingApproval);

        // Approve human gate -> moves to execute (stage 4)
        approve_or_confirm(&mut run, "confirm", None).unwrap();
        assert_eq!(run.current_stage_index, 4);

        // Failed stage 4 retries without resetting stages 0..3
        run.stages[4].status = StageStatus::Failed;
        run.status = RunStatus::Failed;
        retry_stage(&mut run, "execute").unwrap();
        assert_eq!(run.current_stage_index, 4);
        assert_eq!(run.stages[0].status, StageStatus::Completed);
        assert_eq!(run.stages[3].status, StageStatus::Completed);
        assert_eq!(run.stages[4].status, StageStatus::Pending);
    }

    #[test]
    fn forbids_cross_stage_skip_and_human_gate_skip() {
        let mut run = sample_run();
        // Cannot skip future stage (index 4 while at index 0)
        assert!(skip_stage(&mut run, "execute", "bypass").is_err());
        // Cannot skip final manual stage
        assert!(skip_stage(&mut run, "accept", "bypass").is_err());
        // Move to human gate (index 3) and ensure skip is rejected
        run.current_stage_index = 3;
        run.stages[3].status = StageStatus::WaitingApproval;
        run.status = RunStatus::WaitingApproval;
        assert!(skip_stage(&mut run, "confirm", "bypass gate").is_err());
    }

    #[test]
    fn explicit_approval_survives_antigravity_wait_reason_overwrite() {
        let mut run = sample_run();
        run.template_snapshot.stages[1].requires_approval = true;
        run.stages[0].status = StageStatus::Completed;
        run.current_stage_index = 1;

        // First plan_step pauses for approval
        let (job, changed) = plan_step(&mut run, false);
        assert!(job.is_none() && changed);
        assert_eq!(run.stages[1].status, StageStatus::WaitingApproval);

        // User approves
        approve_or_confirm(&mut run, "author", None).unwrap();
        assert!(run.stages[1].approval_granted);

        // Antigravity busy overwrites reason text, but approval_granted stays true!
        let (job_busy, _) = plan_step(&mut run, true);
        assert!(job_busy.is_none());
        assert_eq!(run.stages[1].status, StageStatus::Pending);

        // Once Antigravity frees up, stage dispatches without asking for approval again
        let (job_ready, _) = plan_step(&mut run, false);
        assert!(job_ready.is_some());
    }

    #[test]
    fn reassign_forbids_running_and_clears_session_on_agent_change() {
        let mut run = sample_run();
        run.stages[0].session_id = Some("claude-sess-1".into());
        run.stages[0].status = StageStatus::Running;
        assert!(reassign_stage(&mut run, "analyze", "codex".into(), None, None).is_err());

        run.stages[0].status = StageStatus::Failed;
        run.status = RunStatus::Failed;
        reassign_stage(&mut run, "analyze", "codex".into(), Some("gpt-5".into()), None).unwrap();
        assert_eq!(run.stages[0].resolved.agent, "codex");
        assert!(run.stages[0].session_id.is_none());
    }
}
