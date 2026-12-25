import { useRef, useState } from "react";
import { LayoutGrid, Plus, ShieldCheck } from "lucide-react";
import { HUDArtwork } from "@agent-hud/hud/HUDArtwork";
import { agentDisplayName } from "../workbench/extract";
import type {
  CollaborationConfig,
  WorkflowEdge,
  WorkflowStage,
} from "./types";

const NODE_W = 186;
const NODE_H = 88;

function resolveDisplayAgent(
  stage: WorkflowStage,
  config?: CollaborationConfig,
): string {
  if (stage.kind === "human_gate") return "human";
  if (stage.agentOverride) return stage.agentOverride;
  if (stage.roleId && config) {
    const role = config.globalRoles.find((r) => r.id === stage.roleId);
    if (role?.agent) return role.agent;
  }
  return config?.defaults.defaultAgent || "claude";
}

export function WorkflowCanvas({
  light,
  stages,
  edges,
  config,
  selectedStageId,
  onSelectStage,
  onMoveStage,
  onAddStage,
  onAutoLayout,
}: {
  light: boolean;
  stages: WorkflowStage[];
  edges: WorkflowEdge[];
  config?: CollaborationConfig;
  selectedStageId: string | null;
  onSelectStage: (id: string) => void;
  onMoveStage: (id: string, x: number, y: number) => void;
  onAddStage: (kind: "agent" | "human_gate") => void;
  onAutoLayout: () => void;
}) {
  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const stageById = new Map(stages.map((s) => [s.id, s]));
  const maxX = Math.max(
    1480,
    ...stages.map((s) => (s.position?.x ?? 0) + NODE_W + 120),
  );
  const maxY = Math.max(
    420,
    ...stages.map((s) => (s.position?.y ?? 0) + NODE_H + 140),
  );

  // Single source of truth for rendered edges: stage order + stage.rejectTargetStageId (P2-15).
  const renderedEdges: WorkflowEdge[] = [];
  stages.forEach((stage, idx) => {
    if (idx + 1 < stages.length) {
      const next = stages[idx + 1];
      const existing = edges.find(
        (e) => e.kind === "next" && e.from === stage.id && e.to === next.id,
      );
      renderedEdges.push({
        id: `next-${stage.id}-${next.id}`,
        from: stage.id,
        to: next.id,
        kind: "next",
        label: existing?.label,
      });
    }
    if (stage.rejectTargetStageId && stageById.has(stage.rejectTargetStageId)) {
      const existing = edges.find(
        (e) =>
          e.kind === "reject" &&
          e.from === stage.id &&
          e.to === stage.rejectTargetStageId,
      );
      renderedEdges.push({
        id: `reject-${stage.id}-${stage.rejectTargetStageId}`,
        from: stage.id,
        to: stage.rejectTargetStageId,
        kind: "reject",
        label: existing?.label ?? "退回",
      });
    }
  });

  const endDrag = () => {
    dragRef.current = null;
    setDraggingId(null);
  };

  return (
    <div className="wf-canvas-wrap">
      <div className="wf-canvas-bar">
        <button
          type="button"
          className="wb-btn-secondary"
          style={{ height: 28 }}
          onClick={() => onAddStage("agent")}
        >
          <Plus size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
          添加 Agent 阶段
        </button>
        <button
          type="button"
          className="wb-btn-secondary"
          style={{ height: 28 }}
          onClick={() => onAddStage("human_gate")}
        >
          <ShieldCheck size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
          添加人工确认节点
        </button>
        <button
          type="button"
          className="wb-btn-secondary"
          style={{ height: 28 }}
          onClick={onAutoLayout}
        >
          <LayoutGrid size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
          自动排布
        </button>
        <span style={{ fontSize: 11.5, color: "var(--wb-text-muted)", marginLeft: "auto" }}>
          拖拽节点可调整排布；点击节点在右侧编辑详细规则与退回分支
        </span>
      </div>

      <div
        className="wf-canvas-viewport"
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          const nx = Math.max(16, Math.round(d.origX + (e.clientX - d.startX)));
          const ny = Math.max(16, Math.round(d.origY + (e.clientY - d.startY)));
          onMoveStage(d.id, nx, ny);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <div
          className="wf-canvas-stage"
          style={{ width: maxX, height: maxY }}
        >
          <svg className="wf-canvas-svg" width={maxX} height={maxY}>
            <defs>
              <marker
                id="wf-arrow-next"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M0,1 L7,4 L0,7 z" fill="#3b82f6" />
              </marker>
              <marker
                id="wf-arrow-reject"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M0,1 L7,4 L0,7 z" fill="#f59e0b" />
              </marker>
            </defs>

            {renderedEdges.map((edge) => {
              const from = stageById.get(edge.from);
              const to = stageById.get(edge.to);
              if (!from || !to) return null;
              const fx = from.position?.x ?? 0;
              const fy = from.position?.y ?? 100;
              const tx = to.position?.x ?? 0;
              const ty = to.position?.y ?? 100;

              if (edge.kind === "reject") {
                const sx = fx + NODE_W / 2;
                const sy = fy + NODE_H;
                const ex = tx + NODE_W / 2;
                const ey = ty + NODE_H;
                const bendY = Math.max(sy, ey) + 56;
                const d = `M ${sx} ${sy} C ${sx} ${bendY}, ${ex} ${bendY}, ${ex} ${ey}`;
                return (
                  <g key={edge.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="1.8"
                      strokeDasharray="5 4"
                      markerEnd="url(#wf-arrow-reject)"
                    />
                    {edge.label && (
                      <text
                        x={(sx + ex) / 2}
                        y={bendY - 8}
                        textAnchor="middle"
                        fontSize="10.5"
                        fill="#f59e0b"
                      >
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              }

              const sx = fx + NODE_W;
              const sy = fy + NODE_H / 2;
              const ex = tx;
              const ey = ty + NODE_H / 2;
              const dx = Math.max(36, Math.abs(ex - sx) * 0.45);
              const d = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey}, ${ex} ${ey}`;
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke="#3b82f6"
                    strokeWidth="2"
                    markerEnd="url(#wf-arrow-next)"
                  />
                  {edge.label && (
                    <text
                      x={(sx + ex) / 2}
                      y={(sy + ey) / 2 - 7}
                      textAnchor="middle"
                      fontSize="10.5"
                      fill="#94a3b8"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {stages.map((stage, idx) => {
            const agent = resolveDisplayAgent(stage, config);
            const selected = selectedStageId === stage.id;
            const isHuman = stage.kind === "human_gate";
            return (
              <div
                key={stage.id}
                className={`wf-node ${selected ? "is-selected" : ""} ${isHuman ? "is-human" : ""}`}
                style={{
                  left: stage.position?.x ?? idx * 220 + 40,
                  top: stage.position?.y ?? 120,
                  zIndex: draggingId === stage.id ? 20 : selected ? 10 : 2,
                }}
                onPointerDown={(e) => {
                  onSelectStage(stage.id);
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // ignore synthetic pointers
                  }
                  dragRef.current = {
                    id: stage.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: stage.position?.x ?? idx * 220 + 40,
                    origY: stage.position?.y ?? 120,
                  };
                  setDraggingId(stage.id);
                }}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onLostPointerCapture={endDrag}
              >
                <div className="wf-node-head">
                  <span className="wb-session-title">
                    {idx + 1}. {stage.name}
                  </span>
                </div>
                <div className="wf-node-meta">
                  {isHuman ? (
                    <>
                      <ShieldCheck size={14} style={{ color: "var(--wb-amber)" }} />
                      <span>人工确认节点</span>
                    </>
                  ) : (
                    <>
                      <HUDArtwork source={agent} size={14} light={light} />
                      <span>
                        {agentDisplayName(agent)}
                        {stage.modelOverride ? ` · ${stage.modelOverride}` : ""}
                      </span>
                    </>
                  )}
                </div>
                <div className="wf-node-badges">
                  <span className="wf-chip">
                    {stage.transitionMode === "auto" ? "自动流转" : "人工确认"}
                  </span>
                  {stage.requiresApproval && (
                    <span className="wf-chip is-amber">需审批</span>
                  )}
                  {stage.blockExecutionUntilApproved && (
                    <span className="wf-chip is-amber">审批前置门禁</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
