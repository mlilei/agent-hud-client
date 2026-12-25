import { Columns2, Workflow } from "lucide-react";
import { HUDArtwork } from "@agent-hud/hud/HUDArtwork";
import type { Approval, Session } from "@agent-hud/protocol";
import type { WorkflowRun } from "../workflows/types";
import { agentDisplayName } from "./extract";

/** Compact live multi-agent status strip: shows running/waiting agents and
 * active workflow runs, letting the user jump to any session or open it
 * side-by-side in a parallel split pane on demand. */
export function AgentStatusStrip({
  light,
  sessions,
  approvals,
  runs,
  selectedId,
  splitIds,
  onFocusSession,
  onToggleSplit,
  onOpenRun,
}: {
  light: boolean;
  sessions: Session[];
  approvals: Approval[];
  runs: WorkflowRun[];
  selectedId: string | null;
  splitIds: string[];
  onFocusSession: (id: string) => void;
  onToggleSplit: (id: string) => void;
  onOpenRun: (runId: string) => void;
}) {
  const waitingSet = new Set(
    approvals
      .filter((a) => !a.answered && a.sessionId)
      .map((a) => a.sessionId as string),
  );
  const liveSessions = sessions
    .filter((s) => s.state === "running" || waitingSet.has(s.id))
    .slice(0, 6);
  const activeRuns = runs
    .filter((r) =>
      ["running", "waiting_approval", "waiting_confirm", "paused"].includes(
        r.status,
      ),
    )
    .slice(0, 3);

  if (liveSessions.length === 0 && activeRuns.length === 0 && splitIds.length === 0) {
    return null;
  }

  return (
    <div className="wb-status-strip">
      {activeRuns.map((run) => (
        <button
          key={run.id}
          type="button"
          className="wb-strip-pill is-workflow"
          onClick={() => onOpenRun(run.id)}
          title={run.goal}
        >
          <Workflow size={12} />
          <span>
            {run.templateName} · {run.currentStageIndex + 1}/{run.stages.length}
          </span>
        </button>
      ))}

      {liveSessions.map((session) => {
        const waiting = waitingSet.has(session.id);
        const isMain = session.id === selectedId;
        const isSplit = splitIds.includes(session.id);
        return (
          <div
            key={session.id}
            className={`wb-strip-pill ${waiting ? "is-warn" : ""} ${isMain ? "is-current" : ""}`}
          >
            <button
              type="button"
              className="wb-strip-main"
              onClick={() => onFocusSession(session.id)}
              title={`${agentDisplayName(session.source)} · ${session.title}`}
            >
              <HUDArtwork source={session.source} size={13} light={light} />
              <span className="wb-strip-name">
                {session.title || agentDisplayName(session.source)}
              </span>
              {waiting ? (
                <span className="wb-strip-tag is-warn">待审批</span>
              ) : (
                <span className="wb-live-dot" />
              )}
            </button>
            {!isMain && (
              <button
                type="button"
                className={`wb-strip-split ${isSplit ? "is-on" : ""}`}
                title={isSplit ? "关闭分屏" : "并排分屏查看"}
                onClick={() => onToggleSplit(session.id)}
              >
                <Columns2 size={11} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
