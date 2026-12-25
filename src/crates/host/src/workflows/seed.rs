//! Default seeded collaboration rules and sample workflow templates.
use super::schema::{
    AgentRuleProfile, CollaborationConfig, CollaborationDefaults, EdgeKind, NodePosition,
    RoleAssignment, StageKind, TransitionMode, WorkflowCatalog, WorkflowEdge, WorkflowStage,
    WorkflowTemplate, SCHEMA_VERSION,
};
use std::collections::BTreeMap;

impl CollaborationConfig {
    pub fn seeded(now: &str) -> Self {
        let role = |id: &str, name: &str, agent: &str, desc: &str| RoleAssignment {
            id: id.into(),
            name: name.into(),
            agent: agent.into(),
            model: None,
            reasoning_effort: None,
            description: desc.into(),
        };
        let mut agent_rules = BTreeMap::new();
        agent_rules.insert(
            "claude".into(),
            AgentRuleProfile {
                agent: "claude".into(),
                role_title: "需求分析 / 架构设计与验收负责人".into(),
                responsibilities: "梳理需求边界、设计架构与验收最终交付质量".into(),
                guidelines: "输出结构化结论，先核验上下文再给判断".into(),
                output_requirements: "使用清晰的 Markdown 列表与验收结论".into(),
                prohibitions: "未经确认不得擅自更改全局协作规则或执行破坏性命令".into(),
                strengths: vec!["需求分析".into(), "方案设计".into(), "最终验收".into()],
                allowed_operations: vec!["read".into(), "review".into(), "plan".into()],
                handoff_requirements: "明确列出下一阶段的输入前提与关键约束".into(),
                custom_rule_text: String::new(),
            },
        );
        agent_rules.insert(
            "antigravity".into(),
            AgentRuleProfile {
                agent: "antigravity".into(),
                role_title: "方案编写与测试验证负责人".into(),
                responsibilities: "编写可执行技术方案、补齐测试并验证端到端体验".into(),
                guidelines: "对照源码核对文件路径与边界条件".into(),
                output_requirements: "输出具体改动文件清单、测试结果与残余风险".into(),
                prohibitions: "不得跳过测试验证或编造未执行的命令结果".into(),
                strengths: vec!["方案编写".into(), "集成测试".into(), "界面验证".into()],
                allowed_operations: vec!["read".into(), "edit".into(), "test".into()],
                handoff_requirements: "附上可复现的验证命令与改动摘要".into(),
                custom_rule_text: String::new(),
            },
        );
        agent_rules.insert(
            "codex".into(),
            AgentRuleProfile {
                agent: "codex".into(),
                role_title: "方案审核与代码执行负责人".into(),
                responsibilities: "严格审查方案可行性与风险，并高质量落地代码修改".into(),
                guidelines: "按 P0/P1/P2 分级给出审查意见；代码实现保持最小侵入".into(),
                output_requirements: "列出变更文件、关键实现与本地测试输出".into(),
                prohibitions: "禁止修改无关模块或绕过安全审批".into(),
                strengths: vec!["方案审核".into(), "代码实现".into(), "重构优化".into()],
                allowed_operations: vec![
                    "read".into(),
                    "edit".into(),
                    "command".into(),
                    "review".into(),
                ],
                handoff_requirements: "写明变更范围、测试命令及需要下游重点验证的点".into(),
                custom_rule_text: String::new(),
            },
        );
        Self {
            schema_version: SCHEMA_VERSION,
            updated_at: now.into(),
            defaults: CollaborationDefaults::default(),
            global_roles: vec![
                role("requirement_analysis", "需求分析负责人", "claude", "拆解目标、边界与验收标准"),
                role("solution_design", "方案设计负责人", "claude", "确定架构设计与关键决策"),
                role("solution_authoring", "方案编写负责人", "antigravity", "输出可执行实施文档与改动清单"),
                role("solution_review", "方案审核负责人", "codex", "评估风险、边界条件与兼容性"),
                role("code_execution", "代码执行负责人", "codex", "按方案完成代码开发与自测"),
                role("testing", "测试负责人", "antigravity", "执行回归测试与端到端验证"),
                role("final_acceptance", "最终验收负责人", "claude", "核对需求清单并给出最终验收结论"),
            ],
            agent_rules,
            project_rules: Vec::new(),
        }
    }
}

impl WorkflowCatalog {
    pub fn seeded(now: &str) -> Self {
        let mk_stage = |id: &str,
                        name: &str,
                        role: Option<&str>,
                        kind: StageKind,
                        instr: &str,
                        out: &str,
                        mode: TransitionMode,
                        approval: bool,
                        reject_to: Option<&str>,
                        x: f64| WorkflowStage {
            id: id.into(),
            name: name.into(),
            role_id: role.map(str::to_owned),
            agent_override: None,
            model_override: None,
            reasoning_effort: None,
            kind,
            instructions: instr.into(),
            input_spec: "结合原始需求与上游阶段产物".into(),
            output_spec: out.into(),
            transition_mode: mode,
            requires_approval: approval,
            block_execution_until_approved: id == "execute",
            reject_target_stage_id: reject_to.map(str::to_owned),
            timeout_secs: 900,
            position: NodePosition { x, y: 120.0 },
        };
        let stages = vec![
            mk_stage("analyze", "需求分析", Some("requirement_analysis"), StageKind::Agent, "梳理需求目标、范围、边界与验收标准。", "结构化需求分析文档", TransitionMode::Auto, false, None, 40.0),
            mk_stage("author", "方案编写", Some("solution_authoring"), StageKind::Agent, "基于需求分析输出详细实施方案与文件改动计划。", "可执行技术方案", TransitionMode::Auto, false, None, 260.0),
            mk_stage("review", "方案审核", Some("solution_review"), StageKind::Agent, "审查方案可行性、风险与兼容性，给出通过或退回建议。", "分级评审意见（P0/P1/P2）", TransitionMode::Manual, false, Some("author"), 480.0),
            mk_stage("confirm", "人工确认", None, StageKind::HumanGate, "人工确认技术方案无误后再进入代码执行阶段。", "人工审批结论", TransitionMode::Manual, true, Some("author"), 700.0),
            mk_stage("execute", "代码执行", Some("code_execution"), StageKind::Agent, "严格按已确认方案实现代码并运行基础自测。", "代码改动清单与自测输出", TransitionMode::Auto, false, None, 920.0),
            mk_stage("test", "测试验证", Some("testing"), StageKind::Agent, "执行自动化测试与边界验证，确认无回归问题。", "测试报告与问题清单", TransitionMode::Auto, false, Some("execute"), 1140.0),
            mk_stage("accept", "最终验收", Some("final_acceptance"), StageKind::Agent, "对照初始需求与测试报告进行最终验收总结。", "最终验收结论", TransitionMode::Manual, false, Some("execute"), 1360.0),
        ];
        let edges = vec![
            WorkflowEdge { id: "e1".into(), from: "analyze".into(), to: "author".into(), kind: EdgeKind::Next, label: None },
            WorkflowEdge { id: "e2".into(), from: "author".into(), to: "review".into(), kind: EdgeKind::Next, label: None },
            WorkflowEdge { id: "e3".into(), from: "review".into(), to: "confirm".into(), kind: EdgeKind::Next, label: Some("通过".into()) },
            WorkflowEdge { id: "e3r".into(), from: "review".into(), to: "author".into(), kind: EdgeKind::Reject, label: Some("退回修改".into()) },
            WorkflowEdge { id: "e4".into(), from: "confirm".into(), to: "execute".into(), kind: EdgeKind::Next, label: Some("确认执行".into()) },
            WorkflowEdge { id: "e4r".into(), from: "confirm".into(), to: "author".into(), kind: EdgeKind::Reject, label: Some("退回".into()) },
            WorkflowEdge { id: "e5".into(), from: "execute".into(), to: "test".into(), kind: EdgeKind::Next, label: None },
            WorkflowEdge { id: "e6".into(), from: "test".into(), to: "accept".into(), kind: EdgeKind::Next, label: None },
            WorkflowEdge { id: "e6r".into(), from: "test".into(), to: "execute".into(), kind: EdgeKind::Reject, label: Some("修复".into()) },
            WorkflowEdge { id: "e7r".into(), from: "accept".into(), to: "execute".into(), kind: EdgeKind::Reject, label: Some("返工".into()) },
        ];
        Self {
            schema_version: SCHEMA_VERSION,
            templates: vec![WorkflowTemplate {
                id: "default-feature-delivery".into(),
                name: "标准研发交付流（可自由编辑）".into(),
                description: "示例工作流：需求分析 → 方案编写 → 方案审核 → 人工确认 → 代码执行 → 测试 → 最终验收".into(),
                enabled: true,
                scope: "global".into(),
                project_paths: Vec::new(),
                stages,
                edges,
                created_at: now.into(),
                updated_at: now.into(),
            }],
        }
    }
}
