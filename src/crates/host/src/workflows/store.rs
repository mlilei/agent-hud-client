//! Atomic JSON persistence with automatic `.bak` backups, corruption quarantine,
//! recovery, and validated export/import for collaboration rules, templates, and runs.
use super::{
    schema::{CollaborationConfig, WorkflowCatalog, WorkflowRun, SCHEMA_VERSION},
    validate::{validate_config, validate_run, validate_template},
};
use agent_hud_runtime::delivery::atomic_json;
use chrono::Utc;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

const MAX_TERMINAL_RUNS: usize = 100;

pub struct WorkflowStore {
    root: PathBuf,
    runs_dir: PathBuf,
}

impl WorkflowStore {
    pub fn new(base: PathBuf) -> Result<Self, String> {
        let root = base.join("workflows");
        let runs_dir = root.join("runs");
        fs::create_dir_all(&runs_dir)
            .map_err(|e| format!("Could not create workflows dir: {e}"))?;
        Ok(Self { root, runs_dir })
    }

    fn config_path(&self) -> PathBuf {
        self.root.join("collaboration-config.json")
    }

    fn catalog_path(&self) -> PathBuf {
        self.root.join("workflows.json")
    }

    fn run_path(&self, id: &str) -> PathBuf {
        let safe: String = id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        self.runs_dir.join(format!("{safe}.json"))
    }

    pub fn load_config(&self) -> CollaborationConfig {
        let now = Utc::now().to_rfc3339();
        let path = self.config_path();
        if let Some((mut cfg, recovered)) = read_with_backup::<CollaborationConfig>(&path) {
            if validate_config(&mut cfg).is_ok() {
                if cfg.schema_version < SCHEMA_VERSION || recovered {
                    cfg.schema_version = SCHEMA_VERSION;
                    let _ = self.save_config(&cfg);
                }
                return cfg;
            }
        }
        let seeded = CollaborationConfig::seeded(&now);
        let _ = self.save_config(&seeded);
        seeded
    }

    pub fn save_config(&self, config: &CollaborationConfig) -> Result<(), String> {
        write_with_backup(&self.config_path(), config)
    }

    pub fn load_catalog(&self) -> WorkflowCatalog {
        let now = Utc::now().to_rfc3339();
        let path = self.catalog_path();
        if let Some((mut cat, recovered)) = read_with_backup::<WorkflowCatalog>(&path) {
            let mut valid = Vec::new();
            for mut tpl in cat.templates {
                if validate_template(&mut tpl).is_ok() {
                    valid.push(tpl);
                }
            }
            if !valid.is_empty() {
                cat.templates = valid;
                if cat.schema_version < SCHEMA_VERSION || recovered {
                    cat.schema_version = SCHEMA_VERSION;
                    let _ = self.save_catalog(&cat);
                }
                return cat;
            }
        }
        let seeded = WorkflowCatalog::seeded(&now);
        let _ = self.save_catalog(&seeded);
        seeded
    }

    pub fn save_catalog(&self, catalog: &WorkflowCatalog) -> Result<(), String> {
        write_with_backup(&self.catalog_path(), catalog)
    }

    pub fn load_runs(&self) -> Vec<WorkflowRun> {
        let Ok(entries) = fs::read_dir(&self.runs_dir) else {
            return Vec::new();
        };
        let mut active = Vec::new();
        let mut terminal = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Some((run, recovered)) = read_with_backup::<WorkflowRun>(&path) {
                if validate_run(&run).is_ok() {
                    if recovered {
                        let _ = self.save_run(&run);
                    }
                    if run.status.is_terminal() {
                        terminal.push(run);
                    } else {
                        active.push(run);
                    }
                } else {
                    quarantine_corrupt(&path);
                }
            }
        }
        active.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        terminal.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        terminal.truncate(MAX_TERMINAL_RUNS);
        active.extend(terminal);
        active.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        active
    }

    pub fn save_run(&self, run: &WorkflowRun) -> Result<(), String> {
        write_with_backup(&self.run_path(&run.id), run)
    }

    pub fn delete_run(&self, id: &str) -> Result<(), String> {
        let path = self.run_path(id);
        let bak = backup_path(&path);
        if path.exists() {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        if bak.exists() {
            let _ = fs::remove_file(&bak);
        }
        Ok(())
    }

    pub fn export_backup(&self, config: &CollaborationConfig, catalog: &WorkflowCatalog) -> Value {
        json!({
            "schemaVersion": SCHEMA_VERSION,
            "exportedAt": Utc::now().to_rfc3339(),
            "config": config,
            "catalog": catalog,
        })
    }

    pub fn parse_backup(raw: &Value) -> Result<(CollaborationConfig, WorkflowCatalog), String> {
        let mut config: CollaborationConfig = serde_json::from_value(raw["config"].clone())
            .map_err(|e| format!("备份中的协作规则格式错误：{e}"))?;
        let mut catalog: WorkflowCatalog = serde_json::from_value(raw["catalog"].clone())
            .map_err(|e| format!("备份中的工作流目录格式错误：{e}"))?;
        validate_config(&mut config)?;
        if catalog.templates.is_empty() {
            return Err("备份中至少需要包含一个有效的工作流模板".into());
        }
        for tpl in &mut catalog.templates {
            validate_template(tpl)?;
        }
        config.schema_version = SCHEMA_VERSION;
        catalog.schema_version = SCHEMA_VERSION;
        Ok((config, catalog))
    }
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".bak");
    path.with_file_name(name)
}

fn quarantine_corrupt(path: &Path) {
    if !path.exists() {
        return;
    }
    let ts = Utc::now().timestamp_millis();
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".corrupt.{ts}"));
    let _ = fs::rename(path, path.with_file_name(name));
}

fn read_with_backup<T: DeserializeOwned>(path: &Path) -> Option<(T, bool)> {
    if let Ok(bytes) = fs::read(path) {
        if let Ok(parsed) = serde_json::from_slice::<T>(&bytes) {
            return Some((parsed, false));
        }
        quarantine_corrupt(path);
    }
    let bak = backup_path(path);
    if let Ok(bytes) = fs::read(&bak) {
        if let Ok(parsed) = serde_json::from_slice::<T>(&bytes) {
            return Some((parsed, true));
        }
    }
    None
}

fn write_with_backup<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if path.exists() {
        let _ = fs::copy(path, backup_path(path));
    }
    let json_val = serde_json::to_value(value).map_err(|e| e.to_string())?;
    atomic_json(path, &json_val).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflows::{runner::new_run, schema::RunStatus};
    use std::collections::BTreeMap;

    #[test]
    fn recovers_corrupted_primary_from_bak_and_preserves_active_runs() {
        let dir = std::env::temp_dir().join(format!(
            "agent-hud-wf-store-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let store = WorkflowStore::new(dir.clone()).unwrap();
        let cfg = store.load_config();
        // Second save creates .bak
        let mut cfg2 = cfg.clone();
        cfg2.defaults.default_agent = "codex".into();
        store.save_config(&cfg2).unwrap();
        store.save_config(&cfg2).unwrap();

        // Corrupt primary config file; store should recover from .bak and repair primary
        fs::write(store.config_path(), b"{broken-json").unwrap();
        let recovered = store.load_config();
        assert_eq!(recovered.defaults.default_agent, "codex");
        assert!(serde_json::from_slice::<CollaborationConfig>(
            &fs::read(store.config_path()).unwrap()
        )
        .is_ok());

        // Active runs are preserved even when saved alongside terminal runs
        let cat = store.load_catalog();
        let active = new_run(
            &cat.templates[0],
            &cfg2,
            "active goal".into(),
            "/work/a".into(),
            None,
            &BTreeMap::new(),
        )
        .unwrap();
        let mut done = new_run(
            &cat.templates[0],
            &cfg2,
            "done goal".into(),
            "/work/b".into(),
            None,
            &BTreeMap::new(),
        )
        .unwrap();
        done.status = RunStatus::Completed;
        store.save_run(&active).unwrap();
        store.save_run(&done).unwrap();

        let runs = store.load_runs();
        assert!(runs.iter().any(|r| r.id == active.id));
        assert!(runs.iter().any(|r| r.id == done.id));
        let _ = fs::remove_dir_all(&dir);
    }
}
