//! Rule priority resolution and context-handoff prompt assembly.
//! Precedence: Current Task/Stage Override > Project Rule > Global Role > Agent Default.
use super::{
    schema::{
        CollaborationConfig, ProjectRuleOverride, ResolvedAssignment, StageKind, WorkflowRun,
        WorkflowStage, WorkflowTemplate,
    },
    validate::{normalize_path, path_matches},
};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default)]
pub struct TaskStageOverride {
    pub agent: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub fn matching_project<'a>(
    project_path: &str,
    config: &'a CollaborationConfig,
) -> Option<&'a ProjectRuleOverride> {
    let target = normalize_path(project_path);
    if target.is_empty() {
        return None;
    }
    config
        .project_rules
        .iter()
        .filter(|rule| path_matches(&target, &rule.project_path))
        .max_by_key(|rule| normalize_path(&rule.project_path).len())
}

pub fn resolve_stage_assignment(
    stage: &WorkflowStage,
    project_path: &str,
    task_override: Option<&TaskStageOverride>,
    config: &CollaborationConfig,
) -> ResolvedAssignment {
    if stage.kind == StageKind::HumanGate {
        return ResolvedAssignment {
            agent: "human".into(),
            model: None,
            reasoning_effort: None,
            source: "human_gate".into(),
        };
    }

    let project = matching_project(project_path, config);
    let project_role = project.and_then(|p| {
        stage
            .role_id
            .as_deref()
            .and_then(|rid| p.role_overrides.get(rid))
    });
    let global_role = stage
        .role_id
        .as_deref()
        .and_then(|rid| config.global_roles.iter().find(|r| r.id == rid));

    let (agent, source) = if let Some(a) =
        task_override.and_then(|o| non_empty(o.agent.as_deref()))
    {
        (a, "task_override")
    } else if let Some(a) = non_empty(stage.agent_override.as_deref()) {
        (a, "stage_override")
    } else if let Some(pr) = project_role.and_then(|r| non_empty(Some(&r.agent))) {
        (pr, "project_rule")
    } else if let Some(gr) = global_role.and_then(|r| non_empty(Some(&r.agent))) {
        (gr, "global_role")
    } else if let Some(pa) = project.and_then(|p| non_empty(p.default_agent.as_deref())) {
        (pa, "project_default")
    } else {
        (
            non_empty(Some(&config.defaults.default_agent)).unwrap_or_else(|| "claude".into()),
            "agent_default",
        )
    };

    let agent_default = config.defaults.agent_models.get(&agent);
    let model = task_override
        .and_then(|o| non_empty(o.model.as_deref()))
        .or_else(|| non_empty(stage.model_override.as_deref()))
        .or_else(|| {
            project_role
                .filter(|r| r.agent == agent)
                .and_then(|r| non_empty(r.model.as_deref()))
        })
        .or_else(|| {
            global_role
                .filter(|r| r.agent == agent)
                .and_then(|r| non_empty(r.model.as_deref()))
        })
        .or_else(|| agent_default.and_then(|d| non_empty(d.model.as_deref())));

    let reasoning_effort = task_override
        .and_then(|o| non_empty(o.reasoning_effort.as_deref()))
        .or_else(|| non_empty(stage.reasoning_effort.as_deref()))
        .or_else(|| {
            project_role
                .filter(|r| r.agent == agent)
                .and_then(|r| non_empty(r.reasoning_effort.as_deref()))
        })
        .or_else(|| {
            global_role
                .filter(|r| r.agent == agent)
                .and_then(|r| non_empty(r.reasoning_effort.as_deref()))
        })
        .or_else(|| agent_default.and_then(|d| non_empty(d.reasoning_effort.as_deref())));

    ResolvedAssignment {
        agent,
        model,
        reasoning_effort,
        source: source.into(),
    }
}

pub fn preview_assignments(
    template: &WorkflowTemplate,
    project_path: &str,
    overrides: &BTreeMap<String, TaskStageOverride>,
    config: &CollaborationConfig,
) -> BTreeMap<String, ResolvedAssignment> {
    template
        .stages
        .iter()
        .map(|stage| {
            (
                stage.id.clone(),
                resolve_stage_assignment(stage, project_path, overrides.get(&stage.id), config),
            )
        })
        .collect()
}

pub fn build_stage_prompt(
    run: &WorkflowRun,
    stage: &WorkflowStage,
    resolved: &ResolvedAssignment,
    upstream: &[(String, String, String)],
    feedback: Option<&str>,
) -> String {
    let mut sections = Vec::new();
    sections.push(format!(
        "# 多 Agent 工作流任务：{}\n- 当前阶段：{}\n- 任务总目标：{}\n- 项目目录：{}",
        run.template_name,
        stage.name,
        run.goal.trim(),
        if run.project_path.is_empty() {
            "(未绑定目录)"
        } else {
            &run.project_path
        }
    ));

    if !stage.instructions.trim().is_empty() {
        sections.push(format!("## 本阶段指令\n{}", stage.instructions.trim()));
    }
    if !stage.input_spec.trim().is_empty() {
        sections.push(format!("## 输入要求\n{}", stage.input_spec.trim()));
    }
    if !stage.output_spec.trim().is_empty() {
        sections.push(format!("## 期望产出\n{}", stage.output_spec.trim()));
    }

    if let Some(profile) = run.rules_snapshot.agent_rules.get(&resolved.agent) {
        let mut lines = Vec::new();
        if !profile.role_title.trim().is_empty() {
            lines.push(format!("- 角色定位：{}", profile.role_title.trim()));
        }
        if !profile.responsibilities.trim().is_empty() {
            lines.push(format!("- 工作职责：{}", profile.responsibilities.trim()));
        }
        if !profile.strengths.is_empty() {
            lines.push(format!("- 擅长任务：{}", profile.strengths.join("、")));
        }
        if !profile.allowed_operations.is_empty() {
            lines.push(format!(
                "- 建议操作边界（由客户端审批机制兜底执行）：{}",
                profile.allowed_operations.join("、")
            ));
        }
        if !profile.guidelines.trim().is_empty() {
            lines.push(format!("- 行为规范：{}", profile.guidelines.trim()));
        }
        if !profile.output_requirements.trim().is_empty() {
            lines.push(format!("- 输出要求：{}", profile.output_requirements.trim()));
        }
        if !profile.prohibitions.trim().is_empty() {
            lines.push(format!("- 禁止事项：{}", profile.prohibitions.trim()));
        }
        if !profile.handoff_requirements.trim().is_empty() {
            lines.push(format!("- 交接要求：{}", profile.handoff_requirements.trim()));
        }
        if !profile.custom_rule_text.trim().is_empty() {
            lines.push(format!("- 自定义规则：{}", profile.custom_rule_text.trim()));
        }
        if !lines.is_empty() {
            sections.push(format!("## Agent 协作规则\n{}", lines.join("\n")));
        }
    }

    if let Some(proj) = matching_project(&run.project_path, &run.rules_snapshot) {
        if !proj.extra_instructions.trim().is_empty() {
            sections.push(format!(
                "## 项目补充约束（{}）\n{}",
                proj.project_name,
                proj.extra_instructions.trim()
            ));
        }
    }

    if !upstream.is_empty() {
        let body = upstream
            .iter()
            .map(|(name, agent, output)| {
                let clipped: String = output.chars().take(6000).collect();
                format!("### 上游阶段：{name}（{agent}）\n{clipped}")
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        sections.push(format!("## 上游阶段真实结果\n{body}"));
    }

    if let Some(note) = feedback.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(format!("## 审核退回 / 修订意见（请优先处理）\n{note}"));
    }

    sections.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflows::schema::{AgentModelDefault, NodePosition, RoleOverride, TransitionMode};

    fn sample_stage() -> WorkflowStage {
        WorkflowStage {
            id: "exec".into(),
            name: "代码执行".into(),
            role_id: Some("code_execution".into()),
            agent_override: None,
            model_override: None,
            reasoning_effort: None,
            kind: StageKind::Agent,
            instructions: "实现功能".into(),
            input_spec: String::new(),
            output_spec: String::new(),
            transition_mode: TransitionMode::Auto,
            requires_approval: false,
            block_execution_until_approved: false,
            reject_target_stage_id: None,
            timeout_secs: 600,
            position: NodePosition::default(),
        }
    }

    #[test]
    fn precedence_prefers_task_then_project_then_global_then_default() {
        let mut cfg = CollaborationConfig::seeded("2026-12-24T00:00:00Z");
        cfg.defaults.agent_models.insert(
            "codex".into(),
            AgentModelDefault {
                model: Some("codex-default".into()),
                reasoning_effort: Some("medium".into()),
            },
        );
        let mut overrides = BTreeMap::new();
        overrides.insert(
            "code_execution".into(),
            RoleOverride {
                agent: "claude".into(),
                model: Some("claude-project".into()),
                reasoning_effort: Some("high".into()),
            },
        );
        cfg.project_rules.push(ProjectRuleOverride {
            id: "p1".into(),
            project_path: "/work/alph-qa/".into(),
            project_name: "alph-qa".into(),
            default_agent: None,
            role_overrides: overrides,
            extra_instructions: "run strict checks".into(),
        });

        let stage = sample_stage();
        let global = resolve_stage_assignment(&stage, "/work/other", None, &cfg);
        assert_eq!(global.agent, "codex");
        assert_eq!(global.model.as_deref(), Some("codex-default"));
        assert_eq!(global.source, "global_role");

        // Trailing slashes & normalized subdirectories match cleanly.
        let proj = resolve_stage_assignment(&stage, "/work/alph-qa/sub", None, &cfg);
        assert_eq!(proj.agent, "claude");
        assert_eq!(proj.model.as_deref(), Some("claude-project"));
        assert_eq!(proj.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(proj.source, "project_rule");

        let task = TaskStageOverride {
            agent: Some("antigravity".into()),
            model: Some("gemini-pro".into()),
            reasoning_effort: Some("low".into()),
        };
        let forced = resolve_stage_assignment(&stage, "/work/alph-qa", Some(&task), &cfg);
        assert_eq!(forced.agent, "antigravity");
        assert_eq!(forced.model.as_deref(), Some("gemini-pro"));
        assert_eq!(forced.source, "task_override");
    }
}
