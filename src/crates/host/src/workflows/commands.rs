//! Command handlers for workflow templates, collaboration rules, and run mutations.
use super::{
    dispatch::preflight_run,
    emit_state,
    rules::{preview_assignments, TaskStageOverride},
    runner::{
        approve_or_confirm, cancel_run, new_run, now_iso, pause_run, reassign_stage, reject_stage,
        resume_run, retry_stage, skip_stage,
    },
    schema::{CollaborationConfig, WorkflowTemplate, SCHEMA_VERSION},
    store::WorkflowStore,
    validate::{validate_config, validate_template},
    WorkflowCoordinator,
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::PoisonError};
use tauri::Manager;

pub(super) fn handle(app: &tauri::AppHandle, method: &str, params: &Value) -> Result<Value, String> {
    let coord = app.state::<WorkflowCoordinator>();
    match method {
        "state" => Ok(coord.snapshot_json()),
        "preview_assignment" => {
            let tpl_id = params["templateId"].as_str().ok_or("缺少 templateId")?;
            let project_path = params["projectPath"].as_str().unwrap_or_default();
            let overrides = parse_overrides(&params["stageOverrides"]);
            let guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let tpl = guard
                .catalog
                .templates
                .iter()
                .find(|t| t.id == tpl_id)
                .ok_or("未找到指定工作流模板")?;
            let preview = preview_assignments(tpl, project_path, &overrides, &guard.config);
            Ok(json!({ "assignments": preview }))
        }
        "save_config" => {
            let mut cfg: CollaborationConfig = serde_json::from_value(params["config"].clone())
                .map_err(|e| format!("协作规则格式错误：{e}"))?;
            validate_config(&mut cfg)?;
            cfg.schema_version = SCHEMA_VERSION;
            cfg.updated_at = now_iso();
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            coord.store.save_config(&cfg)?;
            guard.config = cfg;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(coord.snapshot_json())
        }
        "export_backup" => {
            let guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            Ok(coord.store.export_backup(&guard.config, &guard.catalog))
        }
        "import_backup" => {
            let (cfg, cat) = WorkflowStore::parse_backup(&params["backup"])?;
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let prev_cfg = guard.config.clone();
            coord.store.save_config(&cfg)?;
            if let Err(err) = coord.store.save_catalog(&cat) {
                let _ = coord.store.save_config(&prev_cfg);
                return Err(format!("导入工作流目录失败，已回滚配置：{err}"));
            }
            guard.config = cfg;
            guard.catalog = cat;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(coord.snapshot_json())
        }
        "save_template" => {
            let mut tpl: WorkflowTemplate = serde_json::from_value(params["template"].clone())
                .map_err(|e| format!("工作流模板格式错误：{e}"))?;
            validate_template(&mut tpl)?;
            let now = now_iso();
            if tpl.id.trim().is_empty() {
                tpl.id = format!("wf-{}", uuid::Uuid::new_v4().simple());
                tpl.created_at = now.clone();
            }
            tpl.updated_at = now;
            let saved_id = tpl.id.clone();
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut next_catalog = guard.catalog.clone();
            if let Some(existing) = next_catalog.templates.iter_mut().find(|t| t.id == tpl.id) {
                *existing = tpl;
            } else {
                next_catalog.templates.insert(0, tpl);
            }
            coord.store.save_catalog(&next_catalog)?;
            guard.catalog = next_catalog;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(json!({ "templateId": saved_id, "state": coord.snapshot_json() }))
        }
        "delete_template" => {
            let id = params["id"].as_str().ok_or("缺少工作流 ID")?;
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut next_catalog = guard.catalog.clone();
            next_catalog.templates.retain(|t| t.id != id);
            coord.store.save_catalog(&next_catalog)?;
            guard.catalog = next_catalog;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(coord.snapshot_json())
        }
        "duplicate_template" => {
            let id = params["id"].as_str().ok_or("缺少工作流 ID")?;
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut copy = guard
                .catalog
                .templates
                .iter()
                .find(|t| t.id == id)
                .cloned()
                .ok_or("未找到该工作流模板")?;
            let now = now_iso();
            copy.id = format!("wf-{}", uuid::Uuid::new_v4().simple());
            copy.name = format!("{} (副本)", copy.name);
            copy.created_at = now.clone();
            copy.updated_at = now;
            let copy_id = copy.id.clone();
            let mut next_catalog = guard.catalog.clone();
            next_catalog.templates.insert(0, copy);
            coord.store.save_catalog(&next_catalog)?;
            guard.catalog = next_catalog;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(json!({ "templateId": copy_id, "state": coord.snapshot_json() }))
        }
        "toggle_template" => {
            let id = params["id"].as_str().ok_or("缺少工作流 ID")?;
            let enabled = params["enabled"].as_bool().ok_or("缺少 enabled 参数")?;
            let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut next_catalog = guard.catalog.clone();
            let tpl = next_catalog
                .templates
                .iter_mut()
                .find(|t| t.id == id)
                .ok_or("未找到该工作流模板")?;
            tpl.enabled = enabled;
            tpl.updated_at = now_iso();
            coord.store.save_catalog(&next_catalog)?;
            guard.catalog = next_catalog;
            guard.revision = guard.revision.saturating_add(1);
            drop(guard);
            emit_state(app, &coord.state);
            Ok(coord.snapshot_json())
        }
        "start_run" => start_run(app, &coord, params),
        "approve_stage" | "reject_stage" | "reassign_stage" | "skip_stage" | "retry_stage"
        | "pause_run" | "resume_run" | "cancel_run" | "delete_run" => {
            mutate_run(app, &coord, method, params)
        }
        _ => Err(format!("未知工作流操作：{method}")),
    }
}

fn parse_overrides(raw: &Value) -> BTreeMap<String, TaskStageOverride> {
    let mut overrides = BTreeMap::new();
    if let Some(map) = raw.as_object() {
        for (k, v) in map {
            overrides.insert(
                k.clone(),
                TaskStageOverride {
                    agent: v["agent"].as_str().map(str::to_owned),
                    model: v["model"].as_str().map(str::to_owned),
                    reasoning_effort: v["reasoningEffort"].as_str().map(str::to_owned),
                },
            );
        }
    }
    overrides
}

fn start_run(
    app: &tauri::AppHandle,
    coord: &WorkflowCoordinator,
    params: &Value,
) -> Result<Value, String> {
    let tpl_id = params["templateId"].as_str().ok_or("请选择一个工作流")?;
    let goal = params["goal"].as_str().unwrap_or_default().trim().to_owned();
    if goal.is_empty() {
        return Err("请输入任务需求目标".into());
    }
    let project_path = params["projectPath"].as_str().unwrap_or_default().to_owned();
    let source_session_id = params["sourceSessionId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let overrides = parse_overrides(&params["stageOverrides"]);
    let (tpl, cfg) = {
        let guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
        let tpl = guard
            .catalog
            .templates
            .iter()
            .find(|t| t.id == tpl_id)
            .cloned()
            .ok_or("未找到指定工作流模板")?;
        if !tpl.enabled {
            return Err("该工作流已停用，请先启用后再运行".into());
        }
        (tpl, guard.config.clone())
    };
    preflight_run(app, &tpl, &project_path, &cfg, &overrides)?;
    let run = new_run(&tpl, &cfg, goal, project_path, source_session_id, &overrides)?;
    let run_id = run.id.clone();
    let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
    coord.store.save_run(&run)?;
    guard.runs.insert(0, run);
    guard.revision = guard.revision.saturating_add(1);
    drop(guard);
    coord.signal();
    emit_state(app, &coord.state);
    Ok(json!({ "runId": run_id, "state": coord.snapshot_json() }))
}

fn mutate_run(
    app: &tauri::AppHandle,
    coord: &WorkflowCoordinator,
    method: &str,
    params: &Value,
) -> Result<Value, String> {
    let run_id = params["runId"].as_str().ok_or("缺少 runId")?;
    let mut guard = coord.state.lock().unwrap_or_else(PoisonError::into_inner);
    if method == "delete_run" {
        coord.store.delete_run(run_id)?;
        guard.runs.retain(|r| r.id != run_id);
        guard.revision = guard.revision.saturating_add(1);
        drop(guard);
        emit_state(app, &coord.state);
        return Ok(coord.snapshot_json());
    }
    let idx = guard
        .runs
        .iter()
        .position(|r| r.id == run_id)
        .ok_or("未找到该工作流运行记录")?;
    let mut candidate = guard.runs[idx].clone();
    let stage_id = params["stageId"].as_str().unwrap_or_default();
    match method {
        "approve_stage" => approve_or_confirm(&mut candidate, stage_id, params["note"].as_str())?,
        "reject_stage" => reject_stage(
            &mut candidate,
            stage_id,
            params["targetStageId"].as_str(),
            params["reason"].as_str().unwrap_or("审核未通过"),
        )?,
        "reassign_stage" => reassign_stage(
            &mut candidate,
            stage_id,
            params["agent"].as_str().ok_or("缺少 agent")?.to_owned(),
            params["model"].as_str().map(str::to_owned),
            params["reasoningEffort"].as_str().map(str::to_owned),
        )?,
        "skip_stage" => {
            skip_stage(&mut candidate, stage_id, params["reason"].as_str().unwrap_or(""))?
        }
        "retry_stage" => retry_stage(&mut candidate, stage_id)?,
        "pause_run" => pause_run(&mut candidate)?,
        "resume_run" => resume_run(&mut candidate)?,
        "cancel_run" => cancel_run(&mut candidate)?,
        _ => {}
    }
    coord.store.save_run(&candidate)?;
    guard.runs[idx] = candidate;
    guard.revision = guard.revision.saturating_add(1);
    drop(guard);
    coord.signal();
    emit_state(app, &coord.state);
    Ok(coord.snapshot_json())
}
