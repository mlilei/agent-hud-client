import { Plus, Workflow } from "lucide-react";
import type { WorkflowRun, WorkflowTemplate } from "./types";

export function WorkflowListPane({
  mode,
  templates,
  runs,
  selectedTplId,
  selectedRunId,
  onCreateBlank,
  onSelectTemplate,
  onSelectRun,
}: {
  mode: "template" | "run";
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
  selectedTplId: string | null;
  selectedRunId: string | null;
  onCreateBlank: () => void;
  onSelectTemplate: (tpl: WorkflowTemplate) => void;
  onSelectRun: (runId: string) => void;
}) {
  return (
    <aside className="wf-list-pane">
      <div className="wf-list-head" data-tauri-drag-region>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontWeight: 600,
          }}
        >
          <Workflow size={15} /> 多 Agent 工作流
        </span>
        <button
          type="button"
          className="wb-rail-btn"
          style={{ width: 26, height: 26 }}
          title="新建工作流"
          onClick={onCreateBlank}
        >
          <Plus size={15} />
        </button>
      </div>

      <div className="wf-list-scroll">
        <div style={{ display: "grid", gap: 4 }}>
          <div className="wf-section-label">
            <span>工作流模板（{templates.length}）</span>
          </div>
          {templates.map((tpl) => {
            const selected = mode === "template" && selectedTplId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                className={`wf-item-card ${selected ? "is-selected" : ""}`}
                onClick={() => onSelectTemplate(tpl)}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <span className="wb-session-title" style={{ fontWeight: 600 }}>
                    {tpl.name}
                  </span>
                  <span className={`wf-chip ${tpl.enabled ? "is-green" : ""}`}>
                    {tpl.enabled ? "启用" : "停用"}
                  </span>
                </div>
                <span style={{ fontSize: 11.5, color: "var(--wb-text-muted)" }}>
                  {tpl.stages.length} 个阶段 ·{" "}
                  {tpl.scope === "project" ? "指定项目" : "全局适用"}
                </span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "grid", gap: 4 }}>
          <div className="wf-section-label">
            <span>运行记录（{runs.length}）</span>
          </div>
          {runs.length === 0 ? (
            <div
              style={{
                fontSize: 11.5,
                color: "var(--wb-text-muted)",
                padding: "4px 6px",
              }}
            >
              暂无运行中的工作流
            </div>
          ) : (
            runs.map((r) => {
              const selected = mode === "run" && selectedRunId === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  className={`wf-item-card ${selected ? "is-selected" : ""}`}
                  onClick={() => onSelectRun(r.id)}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <span className="wb-session-title" style={{ fontWeight: 500 }}>
                      {r.goal}
                    </span>
                    <span
                      className={`wf-chip ${
                        r.status === "running" || r.status === "completed"
                          ? "is-green"
                          : r.status === "failed"
                            ? "is-red"
                            : "is-amber"
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, color: "var(--wb-text-muted)" }}>
                    {r.templateName} · 阶段 {r.currentStageIndex + 1}/
                    {r.stages.length}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
