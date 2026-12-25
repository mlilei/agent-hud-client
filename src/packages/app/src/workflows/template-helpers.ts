import type { WorkflowEdge, WorkflowStage, WorkflowTemplate } from "./types";

/** Single source of truth for edges & valid earlier-only reject references (P2-15). */
export function normalizeTemplateStages(
  rawStages: WorkflowStage[],
): { stages: WorkflowStage[]; edges: WorkflowEdge[] } {
  const indexById = new Map(rawStages.map((s, idx) => [s.id, idx]));
  const stages = rawStages.map((s, idx) => {
    const target = s.rejectTargetStageId;
    const validTarget =
      target && indexById.has(target) && (indexById.get(target) ?? idx) < idx
        ? target
        : undefined;
    return { ...s, rejectTargetStageId: validTarget };
  });
  const edges: WorkflowEdge[] = [];
  stages.forEach((s, idx) => {
    if (idx + 1 < stages.length) {
      edges.push({
        id: `next-${s.id}-${stages[idx + 1].id}`,
        from: s.id,
        to: stages[idx + 1].id,
        kind: "next",
      });
    }
    if (s.rejectTargetStageId) {
      edges.push({
        id: `reject-${s.id}-${s.rejectTargetStageId}`,
        from: s.id,
        to: s.rejectTargetStageId,
        kind: "reject",
        label: "退回修改",
      });
    }
  });
  return { stages, edges };
}

export function makeBlankWorkflowTemplate(): {
  template: WorkflowTemplate;
  firstStageId: string;
} {
  const now = new Date().toISOString();
  const s1: WorkflowStage = {
    id: `stage-${Date.now()}-1`,
    name: "分析阶段",
    roleId: "requirement_analysis",
    kind: "agent",
    instructions: "明确目标与拆解方案",
    inputSpec: "原始需求",
    outputSpec: "结构化方案",
    transitionMode: "auto",
    requiresApproval: false,
    blockExecutionUntilApproved: false,
    timeoutSecs: 900,
    position: { x: 40, y: 120 },
  };
  const s2: WorkflowStage = {
    id: `stage-${Date.now()}-2`,
    name: "执行阶段",
    roleId: "code_execution",
    kind: "agent",
    instructions: "按方案实施并自测",
    inputSpec: "上游方案",
    outputSpec: "实施总结",
    transitionMode: "manual",
    requiresApproval: false,
    blockExecutionUntilApproved: false,
    rejectTargetStageId: s1.id,
    timeoutSecs: 900,
    position: { x: 280, y: 120 },
  };
  const { stages, edges } = normalizeTemplateStages([s1, s2]);
  return {
    firstStageId: s1.id,
    template: {
      id: "",
      name: "新建工作流",
      description: "自定义多 Agent 协作流程",
      enabled: true,
      scope: "global",
      projectPaths: [],
      stages,
      edges,
      createdAt: now,
      updatedAt: now,
    },
  };
}
