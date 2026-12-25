//! Multi-agent collaboration rules & workflow coordinator lifecycle.
mod commands;
pub mod dispatch;
pub mod planner;
pub mod rules;
pub mod runner;
pub mod schema;
mod scheduler;
mod seed;
pub mod store;
pub mod validate;

use crate::workflows::{
    schema::{CollaborationConfig, RunStatus, StageStatus, WorkflowCatalog, WorkflowRun},
    scheduler::{agy_key, tick},
    store::WorkflowStore,
    validate::compute_allowed_actions,
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, PoisonError,
    },
    thread::JoinHandle,
    time::Duration,
};
use tauri::Emitter;

pub(super) struct EngineState {
    pub(super) revision: u64,
    pub(super) config: CollaborationConfig,
    pub(super) catalog: WorkflowCatalog,
    pub(super) runs: Vec<WorkflowRun>,
    pub(super) antigravity_in_flight: HashSet<String>,
}

pub struct AntigravityLease {
    state: Arc<Mutex<EngineState>>,
    holder: String,
}

impl Drop for AntigravityLease {
    fn drop(&mut self) {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        guard.antigravity_in_flight.remove(&self.holder);
    }
}

pub struct WorkflowCoordinator {
    pub(super) store: Arc<WorkflowStore>,
    pub(super) state: Arc<Mutex<EngineState>>,
    wake: Arc<(Mutex<bool>, Condvar)>,
    stopped: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl WorkflowCoordinator {
    pub fn start(app: tauri::AppHandle, data_dir: PathBuf) -> Result<Self, String> {
        let store = Arc::new(WorkflowStore::new(data_dir)?);
        let config = store.load_config();
        let catalog = store.load_catalog();
        let runs = store.load_runs();
        let mut antigravity_in_flight = HashSet::new();
        for run in &runs {
            for (idx, s) in run.stages.iter().enumerate() {
                if s.status == StageStatus::Running && s.resolved.agent == "antigravity" {
                    antigravity_in_flight.insert(agy_key(&run.id, idx, s.active_attempt_id));
                }
            }
        }
        let state = Arc::new(Mutex::new(EngineState {
            revision: 1,
            config,
            catalog,
            runs,
            antigravity_in_flight,
        }));
        let wake = Arc::new((Mutex::new(false), Condvar::new()));
        let stopped = Arc::new(AtomicBool::new(false));

        let s_clone = Arc::clone(&state);
        let st_clone = Arc::clone(&store);
        let w_clone = Arc::clone(&wake);
        let stop_clone = Arc::clone(&stopped);
        let app_clone = app.clone();

        let handle = std::thread::Builder::new()
            .name("agenthud-workflows".into())
            .spawn(move || loop {
                if stop_clone.load(Ordering::Acquire) {
                    break;
                }
                let changed = tick(&app_clone, &s_clone, &st_clone);
                if changed {
                    emit_state(&app_clone, &s_clone);
                }
                let has_active = {
                    let guard = s_clone.lock().unwrap_or_else(PoisonError::into_inner);
                    guard.runs.iter().any(|r| {
                        r.status == RunStatus::Running
                            || r.stages.iter().any(|s| s.status == StageStatus::Running)
                    })
                };
                let wait = if has_active {
                    Duration::from_secs(2)
                } else {
                    Duration::from_secs(15)
                };
                let (lock, cvar) = &*w_clone;
                let mut guard = lock.lock().unwrap_or_else(PoisonError::into_inner);
                if !*guard {
                    let (g, _) = cvar
                        .wait_timeout(guard, wait)
                        .unwrap_or_else(PoisonError::into_inner);
                    guard = g;
                }
                *guard = false;
            })
            .map_err(|e| format!("Could not start workflow scheduler: {e}"))?;

        Ok(Self {
            store,
            state,
            wake,
            stopped,
            worker: Mutex::new(Some(handle)),
        })
    }

    pub fn try_acquire_antigravity_lease(&self, holder: String) -> Result<AntigravityLease, String> {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !guard.antigravity_in_flight.is_empty() {
            return Err("当前有 Antigravity 任务正在执行，请等待其完成后再发送消息".into());
        }
        guard.antigravity_in_flight.insert(holder.clone());
        Ok(AntigravityLease {
            state: Arc::clone(&self.state),
            holder,
        })
    }

    pub(super) fn signal(&self) {
        let (lock, cvar) = &*self.wake;
        *lock.lock().unwrap_or_else(PoisonError::into_inner) = true;
        cvar.notify_one();
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        self.signal();
        if let Some(handle) = self
            .worker
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            let _ = handle.join();
        }
    }

    pub(super) fn snapshot_json(&self) -> Value {
        snapshot_value(&self.state)
    }
}

pub(super) fn snapshot_value(state: &Mutex<EngineState>) -> Value {
    let guard = state.lock().unwrap_or_else(PoisonError::into_inner);
    let runs: Vec<WorkflowRun> = guard
        .runs
        .iter()
        .map(|run| {
            let mut copy = run.clone();
            for idx in 0..copy.stages.len() {
                copy.stages[idx].allowed_actions = compute_allowed_actions(run, idx);
            }
            copy
        })
        .collect();
    json!({
        "revision": guard.revision,
        "config": guard.config,
        "templates": guard.catalog.templates,
        "runs": runs,
    })
}

pub(super) fn emit_state(app: &tauri::AppHandle, state: &Mutex<EngineState>) {
    let _ = app.emit_to("main", "workflow:update", snapshot_value(state));
}

#[tauri::command]
pub(crate) async fn workflow_request(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    method: String,
    params: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("仅主客户端窗口允许访问工作流与协作规则".into());
    }
    tauri::async_runtime::spawn_blocking(move || commands::handle(&app, &method, &params))
        .await
        .map_err(|_| "Workflow command worker stopped".to_owned())?
}
