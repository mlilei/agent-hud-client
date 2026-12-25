import { toast } from "sonner";
import type { Session } from "@agent-hud/protocol";
import { StartRunModal } from "../workflows/StartRunModal";
import type { CollaborationConfig, WorkflowTemplate } from "../workflows/types";
import { NewSessionModal } from "./NewSessionModal";
import type { ClientModelsRow, StartOfferTarget } from "./types";

export function WorkbenchModals({
  newModalOpen,
  sessionWorkflowModal,
  selectedSession,
  starts,
  modelsByClient,
  config,
  templates,
  allFolders,
  onCloseNew,
  onCloseSessionWorkflow,
  onStartSession,
  onStartWorkflow,
  onSaveConfig,
  onSessionStarted,
  onWorkflowStarted,
  t,
}: {
  newModalOpen: boolean;
  sessionWorkflowModal: boolean;
  selectedSession: Session | null;
  starts: StartOfferTarget[];
  modelsByClient: Record<string, ClientModelsRow>;
  config?: CollaborationConfig;
  templates: WorkflowTemplate[];
  allFolders: string[];
  onCloseNew: () => void;
  onCloseSessionWorkflow: () => void;
  onStartSession: (opts: {
    client: string;
    folder: string;
    text: string;
    model?: string;
    reasoningEffort?: string;
    permission?: string;
  }) => Promise<string | null>;
  onStartWorkflow: (opts: {
    templateId: string;
    goal: string;
    projectPath: string;
    sourceSessionId?: string;
  }) => Promise<string>;
  onSaveConfig: (cfg: CollaborationConfig) => Promise<unknown>;
  onSessionStarted: (sessionId: string) => void;
  onWorkflowStarted: (runId: string) => void;
  t: (key: string) => string;
}) {
  return (
    <>
      {newModalOpen && (
        <NewSessionModal
          starts={starts}
          modelsByClient={modelsByClient}
          config={config}
          templates={templates}
          onClose={onCloseNew}
          onStart={async (opts) => {
            const sid = await onStartSession(opts);
            if (sid === null) return false;
            onSessionStarted(sid);
            return true;
          }}
          onStartWorkflow={async (opts) => {
            try {
              const id = await onStartWorkflow(opts);
              toast.success("多 Agent 工作流已启动");
              onWorkflowStarted(id);
              return true;
            } catch (err) {
              toast.error(String(err));
              return false;
            }
          }}
          onSaveDefaults={async (agent, model, reasoningEffort) => {
            if (!config) return;
            await onSaveConfig({
              ...config,
              defaults: {
                defaultAgent: agent,
                agentModels: {
                  ...config.defaults.agentModels,
                  [agent]: { model, reasoningEffort },
                },
              },
            });
            toast.success("已更新全局默认 Agent 与模型配置");
          }}
          t={t}
        />
      )}

      {sessionWorkflowModal && selectedSession && (
        <StartRunModal
          templates={templates}
          folders={allFolders}
          defaultFolder={selectedSession.cwd || selectedSession.project || ""}
          sourceSessionId={selectedSession.id}
          onClose={onCloseSessionWorkflow}
          onStartRun={onStartWorkflow}
          onStarted={onWorkflowStarted}
        />
      )}
    </>
  );
}
