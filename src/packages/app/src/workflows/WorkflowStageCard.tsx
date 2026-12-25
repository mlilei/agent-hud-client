import { useState } from "react";
import { Check, ExternalLink, RotateCcw, SkipForward, UserCog, X } from "lucide-react";
import { HUDArtwork } from "@agent-hud/hud/HUDArtwork";
import { agentDisplayName, formatDuration, formatShortTime } from "../workbench/extract";
import { MarkdownContent } from "../workbench/MarkdownContent";
import type { ClientModelsRow, ModelOption } from "../workbench/types";
import type { StageExecution, StageStatus, WorkflowStage } from "./types";

const AGENTS = ["claude", "codex", "antigravity", "deepseek"];

export function workflowStatusBadge(status: StageStatus | string) {
  switch (status) {
    case "running":
      return { text: "运行中", cls: "wf-chip is-green" };
    case "completed":
      return { text: "已完成", cls: "wf-chip is-green" };
    case "waiting_approval":
      return { text: "待审批", cls: "wf-chip is-amber" };
    case "waiting_confirm":
      return { text: "待确认流转", cls: "wf-chip is-amber" };
    case "paused":
      return { text: "已暂停", cls: "wf-chip is-amber" };
    case "failed":
      return { text: "失败", cls: "wf-chip is-red" };
    case "rejected":
      return { text: "已退回", cls: "wf-chip is-red" };
    case "cancelled":
      return { text: "已取消", cls: "wf-chip" };
    case "skipped":
      return { text: "已跳过", cls: "wf-chip" };
    default:
      return { text: "待执行", cls: "wf-chip" };
  }
}

function modelOptions(row?: ClientModelsRow): ModelOption[] {
  return (row?.models ?? []).map((entry) =>
    typeof entry === "string" ? { id: entry, name: entry } : entry,
  );
}

export function WorkflowStageCard({
  light,
  stage,
  index,
  def,
  earlierStages,
  modelsByClient,
  onOpenSession,
  onOpenLink,
  onApprove,
  onReject,
  onReassign,
  onSkip,
  onRetry,
}: {
  light: boolean;
  stage: StageExecution;
  index: number;
  def?: WorkflowStage;
  earlierStages: StageExecution[];
  modelsByClient: Record<string, ClientModelsRow>;
  onOpenSession: (sessionId: string) => void;
  onOpenLink?: (url: string) => void;
  onApprove: (note?: string) => Promise<void>;
  onReject: (reason: string, targetStageId?: string) => Promise<void>;
  onReassign: (agent: string, model?: string) => Promise<void>;
  onSkip: () => Promise<void>;
  onRetry: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectTarget, setRejectTarget] = useState(
    def?.rejectTargetStageId ||
      earlierStages[earlierStages.length - 1]?.stageId ||
      "",
  );
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignAgent, setReassignAgent] = useState(stage.resolved.agent);
  const [reassignModel, setReassignModel] = useState(stage.resolved.model ?? "");

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const allowed = new Set(stage.allowedActions ?? []);
  const canApprove = allowed.has("approve") || allowed.has("confirm");
  const canReject = allowed.has("reject") && earlierStages.length > 0;
  const canRetry = allowed.has("retry");
  const canReassign = allowed.has("reassign");
  const canSkip = allowed.has("skip");

  const stBadge = workflowStatusBadge(stage.status);
  const cardState =
    stage.status === "running"
      ? "is-running"
      : stage.status === "waiting_approval" || stage.status === "waiting_confirm"
        ? "is-waiting"
        : stage.status === "failed" || stage.status === "rejected"
          ? "is-failed"
          : stage.status === "completed"
            ? "is-completed"
            : "";
  const models = modelOptions(modelsByClient[reassignAgent]);

  return (
    <div className={`wf-stage-card ${cardState}`}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong>
            {index + 1}. {stage.stageName}
          </strong>
          <span className={stBadge.cls}>{stBadge.text}</span>
          {stage.kind === "agent" && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 12,
                color: "var(--wb-text-secondary)",
              }}
            >
              <HUDArtwork source={stage.resolved.agent} size={14} light={light} />
              {agentDisplayName(stage.resolved.agent)}
              {stage.resolved.model ? ` · ${stage.resolved.model}` : ""}
            </span>
          )}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 11.5,
            color: "var(--wb-text-muted)",
          }}
        >
          {stage.startedAt && <span>开始 {formatShortTime(stage.startedAt)}</span>}
          {stage.durationMs != null && <span>耗时 {formatDuration(stage.durationMs)}</span>}
          {stage.sessionId && (
            <button
              type="button"
              className="wb-btn-secondary"
              style={{ height: 24, padding: "0 8px", fontSize: 11 }}
              onClick={() => onOpenSession(stage.sessionId!)}
            >
              <ExternalLink size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
              进入会话
            </button>
          )}
        </div>
      </div>

      {stage.reason && (
        <div style={{ fontSize: 12, color: "var(--wb-amber)" }}>{stage.reason}</div>
      )}

      {stage.promptText && (
        <details style={{ fontSize: 12 }}>
          <summary style={{ cursor: "pointer", color: "var(--wb-text-secondary)" }}>
            查看阶段输入与引用的上游上下文（{stage.upstreamStageIds.length} 个上游）
          </summary>
          <div className="wb-code-box" style={{ marginTop: 6 }}>
            {stage.promptText}
          </div>
        </details>
      )}

      {stage.outputText && (
        <div style={{ borderTop: "1px solid var(--wb-border)", paddingTop: 10 }}>
          <MarkdownContent text={stage.outputText} onOpenLink={onOpenLink} />
        </div>
      )}

      {stage.attemptHistory && stage.attemptHistory.length > 0 && (
        <details style={{ fontSize: 11.5, color: "var(--wb-text-secondary)" }}>
          <summary style={{ cursor: "pointer" }}>
            历史尝试记录（{stage.attemptHistory.length} 次）
          </summary>
          <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
            {stage.attemptHistory.map((item, hIdx) => (
              <div key={hIdx} className="wb-code-box">
                #{item.attempt} · {agentDisplayName(item.agent)} · {item.status}
                {item.reason ? ` · ${item.reason}` : ""}
              </div>
            ))}
          </div>
        </details>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {canApprove && (
          <>
            <input
              type="text"
              className="wb-search"
              style={{ width: 220, paddingLeft: 10, height: 28 }}
              placeholder="审批备注（可选）"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button
              type="button"
              className="wb-btn-allow"
              style={{ height: 28 }}
              disabled={busy}
              onClick={() => void runAction(() => onApprove(note))}
            >
              <Check size={13} />
              {allowed.has("approve") ? "批准通过" : "确认进入下一阶段"}
            </button>
          </>
        )}

        {canReject && (
          <button
            type="button"
            className="wb-btn-deny"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => setRejectOpen((v) => !v)}
          >
            <X size={13} /> 审核不通过并退回
          </button>
        )}

        {canRetry && (
          <button
            type="button"
            className="wb-btn-allow"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => void runAction(onRetry)}
          >
            <RotateCcw size={13} /> 从本阶段重试
          </button>
        )}

        {canReassign && (
          <button
            type="button"
            className="wb-btn-secondary"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => setReassignOpen((v) => !v)}
          >
            <UserCog size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
            改派 Agent / 模型
          </button>
        )}

        {canSkip && (
          <button
            type="button"
            className="wb-btn-secondary"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => void runAction(onSkip)}
          >
            <SkipForward size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
            跳过
          </button>
        )}
      </div>

      {rejectOpen && (
        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            paddingTop: 6,
            borderTop: "1px solid var(--wb-border)",
          }}
        >
          <select
            className="wb-search"
            style={{ width: 170, paddingLeft: 8, height: 28 }}
            value={rejectTarget}
            onChange={(e) => setRejectTarget(e.target.value)}
          >
            {earlierStages.map((p, i) => (
              <option key={p.stageId} value={p.stageId}>
                退回至 {i + 1}. {p.stageName}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="wb-search"
            style={{ flex: 1, minWidth: 180, paddingLeft: 10, height: 28 }}
            placeholder="填写退回原因与修改要求…"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
          <button
            type="button"
            className="wb-btn-deny"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => {
              void runAction(async () => {
                await onReject(
                  rejectReason.trim() || "审核未通过，请按意见修订",
                  rejectTarget,
                );
                setRejectOpen(false);
              });
            }}
          >
            确认退回
          </button>
        </div>
      )}

      {reassignOpen && (
        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            paddingTop: 6,
            borderTop: "1px solid var(--wb-border)",
          }}
        >
          <select
            className="wb-search"
            style={{ width: 150, paddingLeft: 8, height: 28 }}
            value={reassignAgent}
            onChange={(e) => {
              setReassignAgent(e.target.value);
              setReassignModel("");
            }}
          >
            {AGENTS.map((a) => (
              <option key={a} value={a}>
                {agentDisplayName(a)}
              </option>
            ))}
          </select>
          <select
            className="wb-search"
            style={{ flex: 1, minWidth: 170, paddingLeft: 8, height: 28 }}
            value={reassignModel}
            onChange={(e) => setReassignModel(e.target.value)}
          >
            <option value="">默认模型</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name || m.id}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="wb-btn-allow"
            style={{ height: 28 }}
            disabled={busy}
            onClick={() => {
              void runAction(async () => {
                await onReassign(reassignAgent, reassignModel || undefined);
                setReassignOpen(false);
              });
            }}
          >
            保存改派
          </button>
        </div>
      )}
    </div>
  );
}
