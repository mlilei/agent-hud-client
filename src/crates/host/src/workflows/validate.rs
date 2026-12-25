//! Validation, normalization, scope matching, and authoritative stage action guards.
use super::schema::{
    CollaborationConfig, EdgeKind, RunStatus, StageKind, StageStatus, TransitionMode,
    WorkflowEdge, WorkflowRun, WorkflowTemplate,
};
use std::collections::HashSet;

pub const MIN_TIMEOUT_SECS: u64 = 30;
pub const MAX_TIMEOUT_SECS: u64 = 86_400;

/// Normalizes a filesystem path for cross-platform and `~` prefix comparison.
pub fn normalize_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .map(|home| format!("{home}/{rest}"))
            .unwrap_or_else(|_| trimmed.to_owned())
    } else if trimmed == "~" {
        std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_else(|_| trimmed.to_owned())
    } else {
        trimmed.to_owned()
    };
    let unified = expanded.replace('\\', "/");
    let mut collapsed = String::with_capacity(unified.len());
    let mut prev_slash = false;
    for ch in unified.chars() {
        if ch == '/' {
            if !prev_slash {
                collapsed.push(ch);
            }
            prev_slash = true;
        } else {
            collapsed.push(ch);
            prev_slash = false;
        }
    }
    let trimmed_end = collapsed.trim_end_matches('/');
    if trimmed_end.is_empty() && collapsed.starts_with('/') {
        "/".into()
    } else {
        trimmed_end.to_owned()
    }
}

/// Checks whether `target` matches a configured project path rule or scope path.
pub fn path_matches(target_raw: &str, rule_raw: &str) -> bool {
    let mut target = normalize_path(target_raw);
    let mut rule = normalize_path(rule_raw);
    if target.is_empty() || rule.is_empty() {
        return false;
    }
    if std::env::consts::OS == "windows" {
        target = target.to_lowercase();
        rule = rule.to_lowercase();
    }
    target == rule
        || target.starts_with(&format!("{rule}/"))
        || target.ends_with(&format!("/{rule}"))
}

pub fn validate_config(cfg: &mut CollaborationConfig) -> Result<(), String> {
    cfg.defaults.default_agent = cfg.defaults.default_agent.trim().to_owned();
    if cfg.defaults.default_agent.is_empty() {
        cfg.defaults.default_agent = "claude".into();
    }
    let mut seen_roles = HashSet::new();
    for role in &mut cfg.global_roles {
        role.id = role.id.trim().to_owned();
        role.name = role.name.trim().to_owned();
        role.agent = role.agent.trim().to_owned();
        if role.id.is_empty() || role.name.is_empty() || role.agent.is_empty() {
            return Err("全局协作角色的 ID、名称与负责人不能为空".into());
        }
        if !seen_roles.insert(role.id.clone()) {
            return Err(format!("存在重复的全局角色 ID：{}", role.id));
        }
    }
    Ok(())
}

pub fn validate_template(tpl: &mut WorkflowTemplate) -> Result<(), String> {
    tpl.name = tpl.name.trim().to_owned();
    if tpl.name.is_empty() {
        return Err("工作流名称不能为空".into());
    }
    if tpl.stages.is_empty() {
        return Err("工作流至少需要一个阶段".into());
    }
    if tpl.scope != "global" && tpl.scope != "project" {
        tpl.scope = "global".into();
    }
    tpl.project_paths = tpl
        .project_paths
        .iter()
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty())
        .collect();

    let mut seen = HashSet::new();
    for (idx, stage) in tpl.stages.iter_mut().enumerate() {
        stage.id = stage.id.trim().to_owned();
        stage.name = stage.name.trim().to_owned();
        if stage.id.is_empty() || stage.name.is_empty() {
            return Err(format!("第 {} 个阶段的 ID 或名称不能为空", idx + 1));
        }
        if !seen.insert(stage.id.clone()) {
            return Err(format!("存在重复的阶段 ID：{}", stage.id));
        }
        stage.timeout_secs = stage.timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
        if let Some(ref target) = stage.reject_target_stage_id {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                stage.reject_target_stage_id = None;
            } else {
                stage.reject_target_stage_id = Some(trimmed.to_owned());
            }
        }
    }

    // Validate reject targets point strictly to earlier stages.
    for idx in 0..tpl.stages.len() {
        if let Some(ref target) = tpl.stages[idx].reject_target_stage_id {
            let pos = tpl.stages.iter().position(|s| s.id == *target);
            match pos {
                Some(t_idx) if t_idx < idx => {}
                _ => {
                    return Err(format!(
                        "阶段「{}」的退回目标「{}」无效，必须指向其前置阶段",
                        tpl.stages[idx].name, target
                    ));
                }
            }
        }
    }

    // Rebuild canonical edges from ordered stages + single-source rejectTargetStageId.
    let mut edges = Vec::new();
    for idx in 0..tpl.stages.len() {
        if idx + 1 < tpl.stages.len() {
            let from = &tpl.stages[idx].id;
            let to = &tpl.stages[idx + 1].id;
            let label = tpl
                .edges
                .iter()
                .find(|e| e.kind == EdgeKind::Next && e.from == *from && e.to == *to)
                .and_then(|e| e.label.clone());
            edges.push(WorkflowEdge {
                id: format!("next-{from}-{to}"),
                from: from.clone(),
                to: to.clone(),
                kind: EdgeKind::Next,
                label,
            });
        }
        if let Some(ref target) = tpl.stages[idx].reject_target_stage_id {
            let from = &tpl.stages[idx].id;
            let label = tpl
                .edges
                .iter()
                .find(|e| e.kind == EdgeKind::Reject && e.from == *from && e.to == *target)
                .and_then(|e| e.label.clone())
                .or_else(|| Some("退回修改".into()));
            edges.push(WorkflowEdge {
                id: format!("reject-{from}-{target}"),
                from: from.clone(),
                to: target.clone(),
                kind: EdgeKind::Reject,
                label,
            });
        }
    }
    tpl.edges = edges;
    Ok(())
}

pub fn check_template_scope(tpl: &WorkflowTemplate, project_path: &str) -> Result<(), String> {
    if tpl.scope != "project" || tpl.project_paths.is_empty() {
        return Ok(());
    }
    let trimmed = project_path.trim();
    if trimmed.is_empty() {
        return Err(format!(
            "工作流「{}」仅适用于指定项目，请先选择匹配的项目目录",
            tpl.name
        ));
    }
    if tpl.project_paths.iter().any(|p| path_matches(trimmed, p)) {
        return Ok(());
    }
    Err(format!(
        "当前项目目录「{}」不在工作流「{}」允许的适用范围（{}）内",
        trimmed,
        tpl.name,
        tpl.project_paths.join(", ")
    ))
}

pub fn validate_run(run: &WorkflowRun) -> Result<(), String> {
    if run.stages.is_empty() || run.stages.len() != run.template_snapshot.stages.len() {
        return Err("工作流运行记录结构不完整或已损坏".into());
    }
    if run.current_stage_index >= run.stages.len() {
        return Err("工作流当前阶段索引越界".into());
    }
    Ok(())
}

pub fn stage_timeout_ms(timeout_secs: u64) -> i64 {
    let clamped = timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    (clamped as i64).saturating_mul(1000)
}

pub fn can_skip_stage(run: &WorkflowRun, idx: usize) -> bool {
    if run.status.is_terminal() || idx != run.current_stage_index {
        return false;
    }
    let Some(exec) = run.stages.get(idx) else {
        return false;
    };
    let Some(def) = run.template_snapshot.stages.get(idx) else {
        return false;
    };
    if def.kind == StageKind::HumanGate || def.requires_approval {
        return false;
    }
    if idx + 1 >= run.stages.len() && def.transition_mode == TransitionMode::Manual {
        return false;
    }
    matches!(
        exec.status,
        StageStatus::Pending | StageStatus::Failed | StageStatus::WaitingConfirm
    )
}

/// Computes authoritative allowed user actions for a stage so UI stays in lockstep with backend guards.
pub fn compute_allowed_actions(run: &WorkflowRun, idx: usize) -> Vec<String> {
    let mut actions = Vec::new();
    let Some(exec) = run.stages.get(idx) else {
        return actions;
    };
    let Some(def) = run.template_snapshot.stages.get(idx) else {
        return actions;
    };
    if run.status.is_terminal() {
        if run.status == RunStatus::Failed
            && idx == run.current_stage_index
            && exec.status == StageStatus::Failed
        {
            actions.push("retry".into());
            if exec.kind == StageKind::Agent {
                actions.push("reassign".into());
            }
            if idx > 0 {
                actions.push("reject".into());
            }
        }
        return actions;
    }

    let is_current = idx == run.current_stage_index;
    if is_current {
        match exec.status {
            StageStatus::WaitingApproval => {
                actions.push("approve".into());
                if idx > 0 {
                    actions.push("reject".into());
                }
            }
            StageStatus::WaitingConfirm => {
                actions.push("confirm".into());
                if idx > 0 {
                    actions.push("reject".into());
                }
                actions.push("retry".into());
            }
            StageStatus::Failed => {
                actions.push("retry".into());
                if idx > 0 {
                    actions.push("reject".into());
                }
            }
            _ => {}
        }
        if can_skip_stage(run, idx) {
            actions.push("skip".into());
        }
    }

    if exec.kind == StageKind::Agent
        && exec.status != StageStatus::Running
        && exec.status != StageStatus::Completed
        && exec.status != StageStatus::Skipped
        && idx >= run.current_stage_index
    {
        actions.push("reassign".into());
    }

    let _ = def;
    actions
}
