import { ExternalLink, Pause, Play, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { formatShortTime } from "../workbench/extract";
import type { ClientModelsRow } from "../workbench/types";
import type { WorkflowRun } from "./types";
import { WorkflowStageCard, workflowStatusBadge } from "./WorkflowStageCard";

export function WorkflowRunView({
  light,
  run,
  modelsByClient,
  onOpenSession,
  onOpenLink,
  onApprove,
  onReject,
  onReassign,
  onSkip,
  onRetry,
  onPause,
  onResume,
  onCancel,
  onDelete,
}: {
  light: boolean;
  run: WorkflowRun;
  modelsByClient: Record<string, ClientModelsRow>;
  onOpenSession: (sessionId: string) => void;
  onOpenLink?: (url: string) => void;
  onApprove: (stageId: string, note?: string) => Promise<unknown>;
  onReject: (stageId: string, reason: string, targetStageId?: string) => Promise<unknown>;
  onReassign: (stageId: string, agent: string, model?: string) => Promise<unknown>;
  onSkip: (stageId: string, reason?: string) => Promise<unknown>;
  onRetry: (stageId: string) => Promise<unknown>;
  onPause: () => Promise<unknown>;
  onResume: () => Promise<unknown>;
  onCancel: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const badge = workflowStatusBadge(run.status);
  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    try {
      await fn();
      toast.success(okMsg);
    } catch (err) {
      toast.error(String(err));
    }
  };

  return (
    <div className="wf-workspace">
      <div className="wf-toolbar" data-tauri-drag-region>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <strong className="wb-session-title">{run.templateName}</strong>
          <span className={badge.cls}>{badge.text}</span>
          {run.projectPath && (
            <span style={{ fontSize: 11.5, color: "var(--wb-text-muted)" }}>
              {run.projectPath.split(/[\\/]/).pop()}
            </span>
          )}
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          {run.status === "running" && (
            <button
              type="button"
              className="wb-btn-secondary"
              style={{ height: 28 }}
              onClick={() => void act(onPause, "已暂停工作流")}
            >
              <Pause size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
              暂停
            </button>
          )}
          {run.status === "paused" && (
            <button
              type="button"
              className="wb-btn-allow"
              style={{ height: 28 }}
              onClick={() => void act(onResume, "已恢复运行")}
            >
              <Play size={13} /> 恢复
            </button>
          )}
          {!["completed", "cancelled"].includes(run.status) && (
            <button
              type="button"
              className="wb-btn-deny"
              style={{ height: 28 }}
              onClick={() => void act(onCancel, "已取消工作流")}
            >
              <X size={13} /> 取消
            </button>
          )}
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 28, height: 28 }}
            title="删除记录"
            onClick={() => void act(onDelete, "已删除运行记录")}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="wf-run-scroll">
        <div className="wf-stage-card">
          <div style={{ fontSize: 12, color: "var(--wb-text-secondary)" }}>主任务目标</div>
          <div style={{ fontSize: 13.5, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {run.goal}
          </div>
          {run.sourceSessionId && (
            <button
              type="button"
              className="wb-btn-secondary"
              style={{ alignSelf: "flex-start", height: 26, fontSize: 11.5 }}
              onClick={() => onOpenSession(run.sourceSessionId!)}
            >
              <ExternalLink size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
              查看发起会话
            </button>
          )}
        </div>

        {run.stages.map((stage, idx) => (
          <WorkflowStageCard
            key={`${run.id}:${stage.stageId}`}
            light={light}
            stage={stage}
            index={idx}
            def={run.templateSnapshot.stages[idx]}
            earlierStages={run.stages.slice(0, idx)}
            modelsByClient={modelsByClient}
            onOpenSession={onOpenSession}
            onOpenLink={onOpenLink}
            onApprove={(note) =>
              act(() => onApprove(stage.stageId, note), "已确认并推进下一阶段")
            }
            onReject={(reason, target) =>
              act(() => onReject(stage.stageId, reason, target), "已退回目标阶段重做")
            }
            onReassign={(agent, model) =>
              act(() => onReassign(stage.stageId, agent, model), "已改派阶段负责人")
            }
            onSkip={() =>
              act(() => onSkip(stage.stageId, "用户手动跳过"), "已跳过该阶段")
            }
            onRetry={() =>
              act(() => onRetry(stage.stageId), "已从该阶段重试")
            }
          />
        ))}

        <details className="wf-stage-card">
          <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 12.5 }}>
            任务流转与审批历史（{run.auditLog.length} 条记录）
          </summary>
          <div style={{ display: "grid", gap: 6, marginTop: 8, fontSize: 12 }}>
            {run.auditLog.map((ev, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 10,
                  color: "var(--wb-text-secondary)",
                }}
              >
                <span>
                  <strong>[{ev.actor}]</strong> {ev.detail}
                </span>
                <span style={{ color: "var(--wb-text-muted)", flexShrink: 0 }}>
                  {formatShortTime(ev.at)}
                </span>
              </div>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
