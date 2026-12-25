import { useEffect, useState } from "react";
import { Copy, Play, Power, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ClientModelsRow, StartOfferTarget } from "../workbench/types";
import { StageInspector } from "./StageInspector";
import { StartRunModal } from "./StartRunModal";
import type {
  CollaborationConfig,
  WorkflowRun,
  WorkflowStage,
  WorkflowTemplate,
} from "./types";
import {
  makeBlankWorkflowTemplate,
  normalizeTemplateStages,
} from "./template-helpers";
import { WorkflowCanvas } from "./WorkflowCanvas";
import { WorkflowListPane } from "./WorkflowListPane";
import { WorkflowRunView } from "./WorkflowRunView";

export function WorkflowsPage({
  light,
  config,
  templates,
  runs,
  modelsByClient,
  starts,
  initialRunId,
  onSaveTemplate,
  onDeleteTemplate,
  onDuplicateTemplate,
  onToggleTemplate,
  onStartRun,
  onApproveStage,
  onRejectStage,
  onReassignStage,
  onSkipStage,
  onRetryStage,
  onPauseRun,
  onResumeRun,
  onCancelRun,
  onDeleteRun,
  onOpenSession,
  onOpenLink,
}: {
  light: boolean;
  config?: CollaborationConfig;
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
  modelsByClient: Record<string, ClientModelsRow>;
  starts: StartOfferTarget[];
  initialRunId?: string | null;
  onSaveTemplate: (tpl: WorkflowTemplate) => Promise<string>;
  onDeleteTemplate: (id: string) => Promise<unknown>;
  onDuplicateTemplate: (id: string) => Promise<string>;
  onToggleTemplate: (id: string, enabled: boolean) => Promise<unknown>;
  onStartRun: (params: {
    templateId: string;
    goal: string;
    projectPath: string;
  }) => Promise<string>;
  onApproveStage: (runId: string, stageId: string, note?: string) => Promise<unknown>;
  onRejectStage: (
    runId: string,
    stageId: string,
    reason: string,
    targetStageId?: string,
  ) => Promise<unknown>;
  onReassignStage: (
    runId: string,
    stageId: string,
    agent: string,
    model?: string,
  ) => Promise<unknown>;
  onSkipStage: (runId: string, stageId: string, reason?: string) => Promise<unknown>;
  onRetryStage: (runId: string, stageId: string) => Promise<unknown>;
  onPauseRun: (runId: string) => Promise<unknown>;
  onResumeRun: (runId: string) => Promise<unknown>;
  onCancelRun: (runId: string) => Promise<unknown>;
  onDeleteRun: (runId: string) => Promise<unknown>;
  onOpenSession: (sessionId: string) => void;
  onOpenLink?: (url: string) => void;
}) {
  const [mode, setMode] = useState<"template" | "run">(
    initialRunId ? "run" : "template",
  );
  const [selectedTplId, setSelectedTplId] = useState<string | null>(
    templates[0]?.id ?? null,
  );
  const [draft, setDraft] = useState<WorkflowTemplate | null>(
    templates[0] ?? null,
  );
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(
    templates[0]?.stages[0]?.id ?? null,
  );
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialRunId ?? runs[0]?.id ?? null,
  );
  const [runModalOpen, setRunModalOpen] = useState(false);

  useEffect(() => {
    if (initialRunId) {
      setSelectedRunId(initialRunId);
      setMode("run");
    }
  }, [initialRunId]);

  // Never overwrite an active blank draft or dirty edits when templates refresh (P1-15).
  useEffect(() => {
    if (isNewDraft) return;
    if (!selectedTplId && templates.length > 0) {
      setSelectedTplId(templates[0].id);
      setDraft(templates[0]);
      setSelectedStageId(templates[0].stages[0]?.id ?? null);
      setDirty(false);
      return;
    }
    if (selectedTplId && !dirty) {
      const latest = templates.find((t) => t.id === selectedTplId);
      if (latest) setDraft(latest);
    }
  }, [templates, selectedTplId, isNewDraft, dirty]);

  const allFolders = Array.from(
    new Set(starts.flatMap((s) => s.folders ?? [])),
  );

  const editDraft = (next: WorkflowTemplate) => {
    setDraft(next);
    setDirty(true);
  };

  const selectTemplate = (tpl: WorkflowTemplate) => {
    setIsNewDraft(false);
    setDirty(false);
    setSelectedTplId(tpl.id);
    setDraft(tpl);
    setSelectedStageId(tpl.stages[0]?.id ?? null);
    setMode("template");
  };

  const createBlankTemplate = () => {
    const { template, firstStageId } = makeBlankWorkflowTemplate();
    setIsNewDraft(true);
    setDirty(true);
    setSelectedTplId(null);
    setDraft(template);
    setSelectedStageId(firstStageId);
    setMode("template");
  };

  const handleSave = async (): Promise<string | null> => {
    if (!draft) return null;
    try {
      const { stages, edges } = normalizeTemplateStages(draft.stages);
      const savedId = await onSaveTemplate({ ...draft, stages, edges });
      setIsNewDraft(false);
      setDirty(false);
      setSelectedTplId(savedId);
      setDraft({ ...draft, id: savedId, stages, edges });
      toast.success("工作流已保存");
      return savedId;
    } catch (err) {
      toast.error(String(err));
      return null;
    }
  };

  const handleSaveAndRun = async () => {
    if (!draft) return;
    if (dirty || !draft.id) {
      const savedId = await handleSave();
      if (!savedId) return;
    }
    setRunModalOpen(true);
  };

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;
  const stageIdx = draft
    ? draft.stages.findIndex((s) => s.id === selectedStageId)
    : -1;
  const activeStage = stageIdx >= 0 && draft ? draft.stages[stageIdx] : null;

  return (
    <div className="wf-page">
      <WorkflowListPane
        mode={mode}
        templates={templates}
        runs={runs}
        selectedTplId={isNewDraft ? null : (draft?.id ?? null)}
        selectedRunId={selectedRun?.id ?? null}
        onCreateBlank={createBlankTemplate}
        onSelectTemplate={selectTemplate}
        onSelectRun={(id) => {
          setSelectedRunId(id);
          setMode("run");
        }}
      />

      {mode === "run" && selectedRun ? (
        <WorkflowRunView
          key={selectedRun.id}
          light={light}
          run={selectedRun}
          modelsByClient={modelsByClient}
          onOpenSession={onOpenSession}
          onOpenLink={onOpenLink}
          onApprove={(sid, note) => onApproveStage(selectedRun.id, sid, note)}
          onReject={(sid, reason, target) =>
            onRejectStage(selectedRun.id, sid, reason, target)
          }
          onReassign={(sid, agent, model) =>
            onReassignStage(selectedRun.id, sid, agent, model)
          }
          onSkip={(sid, reason) => onSkipStage(selectedRun.id, sid, reason)}
          onRetry={(sid) => onRetryStage(selectedRun.id, sid)}
          onPause={() => onPauseRun(selectedRun.id)}
          onResume={() => onResumeRun(selectedRun.id)}
          onCancel={() => onCancelRun(selectedRun.id)}
          onDelete={async () => {
            await onDeleteRun(selectedRun.id);
            setMode("template");
          }}
        />
      ) : draft ? (
        <div className="wf-workspace">
          <div className="wf-toolbar" data-tauri-drag-region>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <input
                type="text"
                className="wb-search"
                style={{ width: 220, paddingLeft: 10, fontWeight: 600 }}
                value={draft.name}
                onChange={(e) => editDraft({ ...draft, name: e.target.value })}
              />
              <input
                type="text"
                className="wb-search"
                style={{ flex: 1, minWidth: 120, paddingLeft: 10 }}
                placeholder="工作流说明…"
                value={draft.description}
                onChange={(e) =>
                  editDraft({ ...draft, description: e.target.value })
                }
              />
              {dirty && <span className="wf-chip is-amber">未保存</span>}
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              {draft.id && (
                <>
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ height: 28 }}
                    title="启用/停用"
                    onClick={() => {
                      const next = !draft.enabled;
                      setDraft({ ...draft, enabled: next });
                      void onToggleTemplate(draft.id, next);
                    }}
                  >
                    <Power size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                    {draft.enabled ? "已启用" : "已停用"}
                  </button>
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ height: 28 }}
                    title="复制模板"
                    onClick={() => {
                      void onDuplicateTemplate(draft.id).then((copyId) => {
                        setIsNewDraft(false);
                        setDirty(false);
                        setSelectedTplId(copyId);
                        toast.success("已复制工作流模板");
                      });
                    }}
                  >
                    <Copy size={13} />
                  </button>
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ height: 28, color: "var(--wb-red)" }}
                    title="删除模板"
                    onClick={() => {
                      void onDeleteTemplate(draft.id);
                      setIsNewDraft(false);
                      setDirty(false);
                      setDraft(null);
                      setSelectedTplId(null);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="wb-btn-secondary"
                style={{ height: 28 }}
                onClick={() => void handleSave()}
              >
                <Save size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                保存
              </button>
              <button
                type="button"
                className="wb-btn-allow"
                style={{ height: 28 }}
                disabled={!draft.enabled}
                onClick={() => void handleSaveAndRun()}
              >
                <Play size={13} /> {dirty || !draft.id ? "保存并运行" : "运行工作流"}
              </button>
            </div>
          </div>

          <div className="wf-editor-body">
            <WorkflowCanvas
              light={light}
              stages={draft.stages}
              edges={draft.edges}
              config={config}
              selectedStageId={selectedStageId}
              onSelectStage={setSelectedStageId}
              onMoveStage={(id, x, y) =>
                editDraft({
                  ...draft,
                  stages: draft.stages.map((s) =>
                    s.id === id ? { ...s, position: { x, y } } : s,
                  ),
                })
              }
              onAddStage={(kind) => {
                const nextId = `stage-${Date.now()}`;
                const nextX =
                  draft.stages.reduce(
                    (max, s) => Math.max(max, s.position?.x ?? 0),
                    -180,
                  ) + 220;
                const node: WorkflowStage = {
                  id: nextId,
                  name: kind === "human_gate" ? "人工确认" : `阶段 ${draft.stages.length + 1}`,
                  kind,
                  instructions: "",
                  inputSpec: "上游阶段结果",
                  outputSpec: "阶段产物",
                  transitionMode: kind === "human_gate" ? "manual" : "auto",
                  requiresApproval: kind === "human_gate",
                  blockExecutionUntilApproved: false,
                  timeoutSecs: 900,
                  position: { x: Math.max(40, nextX), y: 120 },
                };
                const { stages, edges } = normalizeTemplateStages([...draft.stages, node]);
                editDraft({ ...draft, stages, edges });
                setSelectedStageId(nextId);
              }}
              onAutoLayout={() => {
                const laidOut = draft.stages.map((s, i) => ({
                  ...s,
                  position: { x: 40 + i * 220, y: 120 },
                }));
                const { stages, edges } = normalizeTemplateStages(laidOut);
                editDraft({ ...draft, stages, edges });
              }}
            />

            <StageInspector
              template={draft}
              stage={activeStage}
              stageIndex={stageIdx}
              config={config}
              modelsByClient={modelsByClient}
              onUpdateStage={(id, patch) => {
                const updated = draft.stages.map((s) =>
                  s.id === id ? { ...s, ...patch } : s,
                );
                const { stages, edges } = normalizeTemplateStages(updated);
                editDraft({ ...draft, stages, edges });
              }}
              onDeleteStage={(id) => {
                const remaining = draft.stages.filter((s) => s.id !== id);
                const { stages, edges } = normalizeTemplateStages(remaining);
                editDraft({ ...draft, stages, edges });
                setSelectedStageId(stages[0]?.id ?? null);
              }}
              onMoveOrder={(id, delta) => {
                const i = draft.stages.findIndex((s) => s.id === id);
                const j = i + delta;
                if (i < 0 || j < 0 || j >= draft.stages.length) return;
                const reordered = [...draft.stages];
                [reordered[i], reordered[j]] = [reordered[j], reordered[i]];
                const positioned = reordered.map((s, idx) => ({
                  ...s,
                  position: { x: 40 + idx * 220, y: s.position?.y ?? 120 },
                }));
                const { stages, edges } = normalizeTemplateStages(positioned);
                editDraft({ ...draft, stages, edges });
              }}
              onReplaceTemplate={(tpl) => {
                const { stages, edges } = normalizeTemplateStages(tpl.stages);
                editDraft({ ...tpl, stages, edges });
                setSelectedStageId(stages[0]?.id ?? null);
              }}
            />
          </div>
        </div>
      ) : (
        <div className="wb-empty">
          <span>请选择或新建一个多 Agent 工作流</span>
        </div>
      )}

      {runModalOpen && draft?.id && (
        <StartRunModal
          templates={templates}
          defaultTemplateId={draft.id}
          folders={allFolders}
          onClose={() => setRunModalOpen(false)}
          onStartRun={onStartRun}
          onStarted={(id) => {
            setSelectedRunId(id);
            setMode("run");
          }}
        />
      )}
    </div>
  );
}
