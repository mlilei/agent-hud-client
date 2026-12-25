export interface AgentModelDefault {
  model?: string;
  reasoningEffort?: string;
}

export interface CollaborationDefaults {
  defaultAgent: string;
  agentModels: Record<string, AgentModelDefault>;
}

export interface RoleAssignment {
  id: string;
  name: string;
  agent: string;
  model?: string;
  reasoningEffort?: string;
  description: string;
}

export interface AgentRuleProfile {
  agent: string;
  roleTitle: string;
  responsibilities: string;
  guidelines: string;
  outputRequirements: string;
  prohibitions: string;
  strengths: string[];
  allowedOperations: string[];
  handoffRequirements: string;
  customRuleText: string;
}

export interface RoleOverride {
  agent: string;
  model?: string;
  reasoningEffort?: string;
}

export interface ProjectRuleOverride {
  id: string;
  projectPath: string;
  projectName: string;
  defaultAgent?: string;
  roleOverrides: Record<string, RoleOverride>;
  extraInstructions: string;
}

export interface CollaborationConfig {
  schemaVersion: number;
  updatedAt: string;
  defaults: CollaborationDefaults;
  globalRoles: RoleAssignment[];
  agentRules: Record<string, AgentRuleProfile>;
  projectRules: ProjectRuleOverride[];
}

export interface NodePosition {
  x: number;
  y: number;
}

export type StageKind = "agent" | "human_gate";
export type TransitionMode = "auto" | "manual";
export type EdgeKind = "next" | "reject";

export interface WorkflowStage {
  id: string;
  name: string;
  roleId?: string;
  agentOverride?: string;
  modelOverride?: string;
  reasoningEffort?: string;
  kind: StageKind;
  instructions: string;
  inputSpec: string;
  outputSpec: string;
  transitionMode: TransitionMode;
  requiresApproval: boolean;
  blockExecutionUntilApproved: boolean;
  rejectTargetStageId?: string;
  timeoutSecs: number;
  position: NodePosition;
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  scope: string;
  projectPaths: string[];
  stages: WorkflowStage[];
  edges: WorkflowEdge[];
  createdAt: string;
  updatedAt: string;
}

export type RunStatus =
  | "running"
  | "paused"
  | "waiting_approval"
  | "waiting_confirm"
  | "completed"
  | "failed"
  | "cancelled";

export type StageStatus =
  | "pending"
  | "waiting_approval"
  | "running"
  | "waiting_confirm"
  | "completed"
  | "failed"
  | "skipped"
  | "rejected"
  | "cancelled";

export interface ResolvedAssignment {
  agent: string;
  model?: string;
  reasoningEffort?: string;
  source: string;
}

export interface StageAttemptRecord {
  attempt: number;
  agent: string;
  model?: string;
  sessionId?: string;
  status: StageStatus;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  outputText?: string;
  reason?: string;
}

export interface StageExecution {
  stageId: string;
  stageName: string;
  kind: StageKind;
  status: StageStatus;
  resolved: ResolvedAssignment;
  sessionId?: string;
  promptText: string;
  upstreamStageIds: string[];
  outputText?: string;
  reason?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  attempts: number;
  deliveryState?: string;
  approvalGranted?: boolean;
  approvedAt?: string;
  attemptHistory?: StageAttemptRecord[];
  allowedActions?: string[];
}

export interface AuditEvent {
  at: string;
  action: string;
  actor: string;
  stageId?: string;
  detail: string;
}

export interface WorkflowRun {
  id: string;
  revision?: number;
  templateId: string;
  templateName: string;
  goal: string;
  projectPath: string;
  sourceSessionId?: string;
  status: RunStatus;
  currentStageIndex: number;
  templateSnapshot: WorkflowTemplate;
  rulesSnapshot: CollaborationConfig;
  stages: StageExecution[];
  auditLog: AuditEvent[];
  pendingFeedback?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowStatePayload {
  revision?: number;
  config: CollaborationConfig;
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
}
