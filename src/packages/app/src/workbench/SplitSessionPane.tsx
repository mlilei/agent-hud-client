import { ArrowLeftToLine, X } from "lucide-react";
import { HUDArtwork } from "@agent-hud/hud/HUDArtwork";
import type {
  Approval,
  NativeMethod,
  RequestDecision,
  Session,
} from "@agent-hud/protocol";
import { useSessionDetail } from "../lib/use-sessions";
import { ApprovalCard } from "./ApprovalCard";
import { buildConversationBlocks } from "./blocks";
import { ComposerBar } from "./ComposerBar";
import { agentDisplayName, formatShortTime, shortProjectName } from "./extract";
import { MarkdownContent } from "./MarkdownContent";
import type { ClientModelsRow, ReachableSessionTarget } from "./types";

/** On-demand parallel session pane opened beside the main focused session. */
export function SplitSessionPane({
  light,
  session,
  active,
  act,
  archivedRevision,
  approvals,
  targetInfo,
  modelRow,
  onPromoteToMain,
  onClose,
  onOpenLink,
  onAnswerApproval,
  onSend,
  t,
}: {
  light: boolean;
  session: Session;
  active: boolean;
  act: (
    method: NativeMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  archivedRevision?: number;
  approvals: Approval[];
  targetInfo: ReachableSessionTarget | null;
  modelRow: ClientModelsRow | null;
  onPromoteToMain: () => void;
  onClose: () => void;
  onOpenLink: (url: string) => void;
  onAnswerApproval: (id: string, decision: RequestDecision) => Promise<void>;
  onSend: (opts: {
    text: string;
    model?: string;
    reasoningEffort?: string;
    permission?: string;
  }) => Promise<boolean>;
  t: (key: string) => string;
}) {
  const detailState = useSessionDetail(
    session.id,
    session,
    active,
    act,
    null,
    archivedRevision,
    true,
  );
  const blocks = buildConversationBlocks(detailState.detail?.messages ?? []);
  const pending = approvals.filter((a) => !a.answered);
  const project = shortProjectName(session.project, session.cwd);

  return (
    <section className="wb-split-pane">
      <header className="wb-main-header">
        <div className="wb-main-title-wrap">
          <HUDArtwork source={session.source} size={18} light={light} />
          <div style={{ minWidth: 0 }}>
            <div className="wb-main-title" style={{ fontSize: 12.5 }}>
              {session.title || session.id.slice(0, 12)}
            </div>
            <div className="wb-main-subtitle">
              {agentDisplayName(session.source)}
              {project ? ` · ${project}` : ""}
            </div>
          </div>
        </div>
        <div className="wb-header-actions">
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            title="切换为主会话"
            onClick={onPromoteToMain}
          >
            <ArrowLeftToLine size={13} />
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            title="关闭并行面板"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="wb-messages" style={{ padding: "12px 14px" }}>
        {blocks.length === 0 && pending.length === 0 ? (
          <div className="wb-empty" style={{ padding: 20 }}>
            <span style={{ fontSize: 12 }}>
              {detailState.loading ? t("Loading conversation…") : "暂无消息"}
            </span>
          </div>
        ) : (
          blocks.map((block) => {
            if (block.kind === "user") {
              return (
                <div className="wb-msg-user-row" key={block.id}>
                  <div className="wb-msg-user-bubble" style={{ fontSize: 12.5 }}>
                    {block.text}
                  </div>
                </div>
              );
            }
            if (block.kind === "thinking" || block.kind === "tools") {
              return (
                <div
                  key={block.id}
                  style={{ fontSize: 11.5, color: "var(--wb-text-muted)" }}
                >
                  {block.kind === "thinking"
                    ? "思考过程"
                    : `${block.tools?.length ?? 0} 项工具调用`}
                </div>
              );
            }
            return (
              <div className="wb-msg-agent" key={block.id}>
                <div className="wb-msg-agent-meta">
                  <HUDArtwork source={session.source} size={13} light={light} />
                  <span>{formatShortTime(block.timestamp)}</span>
                </div>
                <div className="wb-msg-agent-body" style={{ fontSize: 13 }}>
                  <MarkdownContent
                    text={block.text ?? ""}
                    onOpenLink={onOpenLink}
                  />
                </div>
              </div>
            );
          })
        )}

        {pending.map((approval) => (
          <ApprovalCard
            key={approval.id}
            approval={approval}
            onAnswer={onAnswerApproval}
            t={t}
          />
        ))}
      </div>

      <ComposerBar
        sessionId={session.id}
        source={session.source}
        targetInfo={targetInfo}
        modelRow={modelRow}
        onSend={onSend}
        t={t}
      />
    </section>
  );
}
