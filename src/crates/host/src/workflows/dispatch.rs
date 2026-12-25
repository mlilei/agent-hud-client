//! External Agent dispatch, preflight checks, and pure read-only turn polling.
use super::{
    rules::{resolve_stage_assignment, TaskStageOverride},
    runner::{now_ms, DispatchJob},
    schema::{CollaborationConfig, StageKind, WorkflowTemplate},
    validate::{check_template_scope, path_matches, stage_timeout_ms},
};
use crate::held::messages;
use agent_hud_messaging::UserTarget;
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug)]
pub struct DispatchReceipt {
    pub state: String,
    pub session_id: String,
    pub cursor: Option<u64>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PollInput {
    pub run_id: String,
    pub stage_index: usize,
    pub attempt_id: u64,
    pub agent: String,
    pub session_id: String,
    pub prompt: String,
    pub cursor: Option<u64>,
    pub turn_id: Option<String>,
    pub sent_at_ms: i64,
    pub timeout_secs: u64,
    pub is_paused: bool,
}

#[derive(Clone, Debug)]
pub enum PollOutcome {
    TurnCompleted {
        answer: Option<String>,
        outcome: Option<String>,
        turn_id: Option<String>,
        turn_cursor: u64,
    },
    TurnRunning {
        turn_id: Option<String>,
        turn_cursor: u64,
    },
    TimedOut,
    NoChange,
}

/// Validates template scope, enabled agents, and folder availability before starting a run.
pub fn preflight_run(
    app: &tauri::AppHandle,
    template: &WorkflowTemplate,
    project_path: &str,
    config: &CollaborationConfig,
    overrides: &BTreeMap<String, TaskStageOverride>,
) -> Result<(), String> {
    crate::demo::leaves_clients_alone(app)?;
    check_template_scope(template, project_path)?;
    let mut required_agents = HashSet::new();
    for stage in &template.stages {
        if stage.kind == StageKind::Agent {
            let resolved = resolve_stage_assignment(
                stage,
                project_path,
                overrides.get(&stage.id),
                config,
            );
            required_agents.insert(resolved.agent);
        }
    }
    if required_agents.is_empty() {
        return Ok(());
    }
    let mgr = messages(app)?;
    let targets = mgr.as_user(|messaging, host| messaging.user_sessions(host))?;
    let starts = targets["starts"].as_array().cloned().unwrap_or_default();
    let folder = project_path.trim();
    for agent in required_agents {
        let offer = starts.iter().find(|s| s["client"].as_str() == Some(&agent));
        let Some(offer) = offer else {
            return Err(format!(
                "Agent「{agent}」当前未启用或不支持新建会话，请先在设置中心启用后再运行工作流"
            ));
        };
        if folder.is_empty() {
            if offer["withoutFolder"].as_bool() != Some(true) {
                return Err(format!(
                    "Agent「{agent}」要求必须绑定项目目录，请先选择项目目录后再启动"
                ));
            }
        } else {
            let offered_folders = offer["folders"].as_array();
            let allowed = offered_folders.is_some_and(|list| {
                list.iter()
                    .filter_map(|v| v.as_str())
                    .any(|f| path_matches(folder, f))
            });
            if !allowed {
                return Err(format!(
                    "项目目录「{folder}」不在 Agent「{agent}」已信任的启动目录列表中，请先在对应客户端打开过该项目或更换目录"
                ));
            }
        }
    }
    Ok(())
}

pub fn execute_dispatch(
    app: &tauri::AppHandle,
    job: &DispatchJob,
) -> Result<DispatchReceipt, String> {
    crate::demo::leaves_clients_alone(app)?;
    let mgr = messages(app)?;
    let now = now_ms();
    mgr.as_user(|messaging, host| {
        // Existing sessions poll from their previous end offset; brand-new sessions
        // start from 0 so long turns never lose their prompt off a 200-item tail (P1-6).
        let cursor = match job.existing_session_id.as_deref() {
            Some(sid) => messaging.user_transcript_end(&job.agent, sid, host),
            None => Some(0),
        };
        let target = match &job.existing_session_id {
            Some(sid) => UserTarget::Session {
                client: job.agent.clone(),
                session_id: sid.clone(),
                permission: None,
                model: job.model.clone(),
                reasoning_effort: job.reasoning_effort.clone(),
            },
            None => UserTarget::New {
                client: job.agent.clone(),
                folder: job.folder.clone(),
                permission: None,
                model: job.model.clone(),
                reasoning_effort: job.reasoning_effort.clone(),
            },
        };
        let res = messaging.user_send_with_id(
            &target,
            &job.prompt,
            Some(job.request_id.clone()),
            host,
            now,
        )?;
        let state = res["state"].as_str().unwrap_or("refused").to_owned();
        let reason = res["reason"].as_str().map(str::to_owned);
        if matches!(state.as_str(), "refused" | "expired") {
            return Err(reason.unwrap_or_else(|| format!("目标 Agent 投递失败（{state}）")));
        }
        let raw_sid = res["sessionId"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| job.existing_session_id.clone())
            .unwrap_or_default();
        let canonical = if raw_sid.is_empty() {
            String::new()
        } else {
            messaging.canonical_session_id(&job.agent, &raw_sid, host)
        };
        Ok(DispatchReceipt {
            state,
            session_id: canonical,
            cursor,
            reason,
        })
    })?
}

/// Pure read-only external turn probe. Always checks actual turn completion BEFORE
/// declaring timeout, and never mutates workflow state or writes to disk (P0-2, P1-10).
pub fn poll_stage_probe(app: &tauri::AppHandle, input: &PollInput) -> PollOutcome {
    if !input.session_id.is_empty() {
        if let Ok(mgr) = messages(app) {
            let found = mgr
                .as_user(|messaging, host| {
                    messaging.user_turn_answer(
                        &input.agent,
                        &input.session_id,
                        &input.prompt,
                        input.cursor,
                        input.turn_id.as_deref(),
                        input.sent_at_ms,
                        host,
                    )
                })
                .ok()
                .flatten();
            if let Some(probe) = found {
                if probe.done {
                    return PollOutcome::TurnCompleted {
                        answer: probe.answer,
                        outcome: probe.outcome,
                        turn_id: probe.turn_id,
                        turn_cursor: probe.turn_cursor,
                    };
                }
                if probe.turn_id != input.turn_id || Some(probe.turn_cursor) != input.cursor {
                    return PollOutcome::TurnRunning {
                        turn_id: probe.turn_id,
                        turn_cursor: probe.turn_cursor,
                    };
                }
            }
        }
    }

    if !input.is_paused {
        let timeout_ms = stage_timeout_ms(input.timeout_secs);
        if now_ms().saturating_sub(input.sent_at_ms) > timeout_ms {
            return PollOutcome::TimedOut;
        }
    }
    PollOutcome::NoChange
}
