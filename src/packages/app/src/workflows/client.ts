import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type {
  CollaborationConfig,
  ResolvedAssignment,
  WorkflowStatePayload,
  WorkflowTemplate,
} from "./types";

export async function callWorkflow<T = WorkflowStatePayload>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  if (!isTauri()) {
    throw new Error("多 Agent 工作流需要在原生桌面客户端中使用");
  }
  return invoke<T>("workflow_request", { method, params });
}

export function useWorkflows(active: boolean) {
  const [state, setState] = useState<WorkflowStatePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revRef = useRef(0);

  const applyState = useCallback((next: WorkflowStatePayload | null | undefined) => {
    if (!next || !("config" in next)) return;
    const rev = next.revision ?? 0;
    if (rev > 0 && rev < revRef.current) return;
    if (rev > revRef.current) revRef.current = rev;
    setState(next);
    setError(null);
  }, []);

  const reload = useCallback(async () => {
    if (!isTauri()) return;
    setLoading(true);
    try {
      const next = await callWorkflow<WorkflowStatePayload>("state");
      applyState(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [applyState]);

  // Subscribe BEFORE initial fetch and guard with revision to avoid stale overwrites (P2-5).
  useEffect(() => {
    if (!active || !isTauri()) return;
    let cancelled = false;
    const win = getCurrentWebviewWindow();
    const unlistenPromise = win.listen<WorkflowStatePayload>(
      "workflow:update",
      (event) => {
        if (!cancelled) applyState(event.payload);
      },
    );
    void unlistenPromise.then(() => {
      if (!cancelled) void reload();
    });
    return () => {
      cancelled = true;
      void unlistenPromise.then((fn) => fn());
    };
  }, [active, reload, applyState]);

  const mutate = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      const res = await callWorkflow<WorkflowStatePayload>(method, params);
      applyState(res);
      return res;
    },
    [applyState],
  );

  return {
    state,
    loading,
    error,
    reload,
    saveConfig: (config: CollaborationConfig) =>
      mutate("save_config", { config }),
    exportBackup: () => callWorkflow<unknown>("export_backup"),
    importBackup: (backup: unknown) => mutate("import_backup", { backup }),
    previewAssignment: (params: {
      templateId: string;
      projectPath: string;
      stageOverrides?: Record<
        string,
        { agent?: string; model?: string; reasoningEffort?: string }
      >;
    }) =>
      callWorkflow<{ assignments: Record<string, ResolvedAssignment> }>(
        "preview_assignment",
        params,
      ),
    saveTemplate: async (template: WorkflowTemplate) => {
      const res = await callWorkflow<{
        templateId: string;
        state: WorkflowStatePayload;
      }>("save_template", { template });
      applyState(res?.state);
      return res.templateId;
    },
    deleteTemplate: (id: string) => mutate("delete_template", { id }),
    duplicateTemplate: async (id: string) => {
      const res = await callWorkflow<{
        templateId: string;
        state: WorkflowStatePayload;
      }>("duplicate_template", { id });
      applyState(res?.state);
      return res.templateId;
    },
    toggleTemplate: (id: string, enabled: boolean) =>
      mutate("toggle_template", { id, enabled }),
    startRun: async (params: {
      templateId: string;
      goal: string;
      projectPath: string;
      sourceSessionId?: string;
      stageOverrides?: Record<
        string,
        { agent?: string; model?: string; reasoningEffort?: string }
      >;
    }) => {
      const res = await callWorkflow<{
        runId: string;
        state: WorkflowStatePayload;
      }>("start_run", params);
      applyState(res?.state);
      return res.runId;
    },
    approveStage: (runId: string, stageId: string, note?: string) =>
      mutate("approve_stage", { runId, stageId, note }),
    rejectStage: (
      runId: string,
      stageId: string,
      reason: string,
      targetStageId?: string,
    ) => mutate("reject_stage", { runId, stageId, reason, targetStageId }),
    reassignStage: (
      runId: string,
      stageId: string,
      agent: string,
      model?: string,
      reasoningEffort?: string,
    ) =>
      mutate("reassign_stage", {
        runId,
        stageId,
        agent,
        model,
        reasoningEffort,
      }),
    skipStage: (runId: string, stageId: string, reason = "人工跳过") =>
      mutate("skip_stage", { runId, stageId, reason }),
    retryStage: (runId: string, stageId: string) =>
      mutate("retry_stage", { runId, stageId }),
    pauseRun: (runId: string) => mutate("pause_run", { runId }),
    resumeRun: (runId: string) => mutate("resume_run", { runId }),
    cancelRun: (runId: string) => mutate("cancel_run", { runId }),
    deleteRun: (runId: string) => mutate("delete_run", { runId }),
  };
}
