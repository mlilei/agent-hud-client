import { useState } from "react";
import { ArrowLeft, ArrowRight, Code2, SlidersHorizontal, Trash2 } from "lucide-react";
import { agentDisplayName } from "../workbench/extract";
import type { ClientModelsRow, ModelOption } from "../workbench/types";
import type {
  CollaborationConfig,
  WorkflowStage,
  WorkflowTemplate,
} from "./types";

const AGENTS = ["claude", "codex", "antigravity", "deepseek"];

function modelOptions(row?: ClientModelsRow): ModelOption[] {
  return (row?.models ?? []).map((entry) =>
    typeof entry === "string" ? { id: entry, name: entry } : entry,
  );
}

export function StageInspector({
  template,
  stage,
  stageIndex,
  config,
  modelsByClient,
  onUpdateStage,
  onDeleteStage,
  onMoveOrder,
  onReplaceTemplate,
}: {
  template: WorkflowTemplate;
  stage: WorkflowStage | null;
  stageIndex: number;
  config?: CollaborationConfig;
  modelsByClient: Record<string, ClientModelsRow>;
  onUpdateStage: (id: string, patch: Partial<WorkflowStage>) => void;
  onDeleteStage: (id: string) => void;
  onMoveOrder: (id: string, delta: -1 | 1) => void;
  onReplaceTemplate: (tpl: WorkflowTemplate) => void;
}) {
  const [mode, setMode] = useState<"form" | "json">("form");
  const [jsonText, setJsonText] = useState("");
  const [jsonErr, setJsonErr] = useState<string | null>(null);

  const openJson = () => {
    setJsonText(JSON.stringify(template, null, 2));
    setJsonErr(null);
    setMode("json");
  };

  const applyJson = () => {
    try {
      const parsed = JSON.parse(jsonText) as Partial<WorkflowTemplate>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.stages)) {
        throw new Error("模板必须包含 stages 数组");
      }
      if (parsed.stages.length === 0) {
        throw new Error("至少需要保留一个阶段");
      }
      const stages: WorkflowStage[] = parsed.stages.map((raw, idx) => {
        const s = (raw ?? {}) as Partial<WorkflowStage>;
        return {
          id: String(s.id || `stage-${idx + 1}`).trim(),
          name: String(s.name || `阶段 ${idx + 1}`).trim(),
          roleId: s.roleId ? String(s.roleId) : undefined,
          agentOverride: s.agentOverride ? String(s.agentOverride) : undefined,
          modelOverride: s.modelOverride ? String(s.modelOverride) : undefined,
          reasoningEffort: s.reasoningEffort ? String(s.reasoningEffort) : undefined,
          kind: s.kind === "human_gate" ? "human_gate" : "agent",
          instructions: String(s.instructions ?? ""),
          inputSpec: String(s.inputSpec ?? ""),
          outputSpec: String(s.outputSpec ?? ""),
          transitionMode: s.transitionMode === "manual" ? "manual" : "auto",
          requiresApproval: Boolean(s.requiresApproval),
          blockExecutionUntilApproved: Boolean(s.blockExecutionUntilApproved),
          rejectTargetStageId: s.rejectTargetStageId
            ? String(s.rejectTargetStageId)
            : undefined,
          timeoutSecs: Math.max(30, Math.min(86400, Number(s.timeoutSecs) || 900)),
          position: {
            x: Number(s.position?.x) || 40 + idx * 220,
            y: Number(s.position?.y) || 120,
          },
        };
      });
      const normalized: WorkflowTemplate = {
        ...template,
        ...parsed,
        name: String(parsed.name || template.name || "未命名工作流").trim(),
        description: String(parsed.description ?? ""),
        enabled: parsed.enabled !== false,
        scope: parsed.scope === "project" ? "project" : "global",
        projectPaths: Array.isArray(parsed.projectPaths)
          ? parsed.projectPaths.map(String).filter(Boolean)
          : [],
        stages,
        edges: Array.isArray(parsed.edges) ? parsed.edges : [],
      };
      onReplaceTemplate(normalized);
      setJsonErr(null);
      setMode("form");
    } catch (err) {
      setJsonErr(String(err));
    }
  };

  if (mode === "json") {
    return (
      <aside className="wf-inspector-side">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>模板 JSON 文本编辑</strong>
          <button
            type="button"
            className="wb-btn-secondary"
            style={{ height: 26 }}
            onClick={() => setMode("form")}
          >
            <SlidersHorizontal size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            表单视图
          </button>
        </div>
        <textarea
          className="wb-code-box"
          style={{ flex: 1, minHeight: 360, fontSize: 11.5 }}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
        />
        {jsonErr && <div style={{ fontSize: 11.5, color: "var(--wb-red)" }}>{jsonErr}</div>}
        <button type="button" className="wb-btn-allow" onClick={applyJson}>
          应用 JSON 改动
        </button>
      </aside>
    );
  }

  if (!stage) {
    return (
      <aside className="wf-inspector-side">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>阶段配置</strong>
          <button
            type="button"
            className="wb-btn-secondary"
            style={{ height: 26 }}
            onClick={openJson}
          >
            <Code2 size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            JSON
          </button>
        </div>
        <div style={{ fontSize: 12, color: "var(--wb-text-secondary)" }}>
          点击画布中的任意阶段节点以编辑其负责 Agent、模型、指令、审批门禁和审核退回目标。
        </div>
      </aside>
    );
  }

  const effectiveAgent =
    stage.agentOverride ||
    config?.globalRoles.find((r) => r.id === stage.roleId)?.agent ||
    config?.defaults.defaultAgent ||
    "claude";
  const models = modelOptions(modelsByClient[effectiveAgent]);
  const earlierStages = template.stages.slice(0, stageIndex);

  return (
    <aside className="wf-inspector-side">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>阶段 #{stageIndex + 1} 属性</strong>
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            title="前移阶段"
            disabled={stageIndex <= 0}
            onClick={() => onMoveOrder(stage.id, -1)}
          >
            <ArrowLeft size={13} />
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            title="后移阶段"
            disabled={stageIndex >= template.stages.length - 1}
            onClick={() => onMoveOrder(stage.id, 1)}
          >
            <ArrowRight size={13} />
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            title="切换 JSON 文本编辑"
            onClick={openJson}
          >
            <Code2 size={13} />
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26, color: "var(--wb-red)" }}
            title="删除该阶段"
            onClick={() => onDeleteStage(stage.id)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>阶段名称</span>
        <input
          type="text"
          className="wb-search"
          style={{ paddingLeft: 10, height: 30 }}
          value={stage.name}
          onChange={(e) => onUpdateStage(stage.id, { name: e.target.value })}
        />
      </label>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>节点类型</span>
        <select
          className="wb-search"
          style={{ paddingLeft: 8, height: 30 }}
          value={stage.kind}
          onChange={(e) =>
            onUpdateStage(stage.id, {
              kind: e.target.value as "agent" | "human_gate",
            })
          }
        >
          <option value="agent">Agent 执行阶段</option>
          <option value="human_gate">人工确认门禁节点</option>
        </select>
      </label>

      {stage.kind === "agent" && (
        <>
          <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
            <span style={{ color: "var(--wb-text-secondary)" }}>
              绑定角色（继承全局/项目规则）
            </span>
            <select
              className="wb-search"
              style={{ paddingLeft: 8, height: 30 }}
              value={stage.roleId ?? ""}
              onChange={(e) =>
                onUpdateStage(stage.id, {
                  roleId: e.target.value || undefined,
                })
              }
            >
              <option value="">不绑定角色（按指定 Agent 或全局默认）</option>
              {(config?.globalRoles ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}（默认：{agentDisplayName(r.agent)}）
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
            <span style={{ color: "var(--wb-text-secondary)" }}>
              强制指定 Agent（可选，优先于角色）
            </span>
            <select
              className="wb-search"
              style={{ paddingLeft: 8, height: 30 }}
              value={stage.agentOverride ?? ""}
              onChange={(e) =>
                onUpdateStage(stage.id, {
                  agentOverride: e.target.value || undefined,
                  modelOverride: undefined,
                })
              }
            >
              <option value="">跟随规则解析（当前：{agentDisplayName(effectiveAgent)}）</option>
              {AGENTS.map((a) => (
                <option key={a} value={a}>
                  {agentDisplayName(a)}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
            <span style={{ color: "var(--wb-text-secondary)" }}>指定模型（可选）</span>
            <select
              className="wb-search"
              style={{ paddingLeft: 8, height: 30 }}
              value={stage.modelOverride ?? ""}
              onChange={(e) =>
                onUpdateStage(stage.id, {
                  modelOverride: e.target.value || undefined,
                })
              }
            >
              <option value="">跟随规则/客户端默认模型</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.id}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>任务指令</span>
        <textarea
          className="wb-code-box"
          style={{ minHeight: 72, fontFamily: "inherit" }}
          value={stage.instructions}
          onChange={(e) => onUpdateStage(stage.id, { instructions: e.target.value })}
        />
      </label>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>输入要求</span>
        <input
          type="text"
          className="wb-search"
          style={{ paddingLeft: 10, height: 30 }}
          value={stage.inputSpec}
          onChange={(e) => onUpdateStage(stage.id, { inputSpec: e.target.value })}
        />
      </label>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>期望产出</span>
        <input
          type="text"
          className="wb-search"
          style={{ paddingLeft: 10, height: 30 }}
          value={stage.outputSpec}
          onChange={(e) => onUpdateStage(stage.id, { outputSpec: e.target.value })}
        />
      </label>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>阶段完成后流转方式</span>
        <select
          className="wb-search"
          style={{ paddingLeft: 8, height: 30 }}
          value={stage.transitionMode}
          onChange={(e) =>
            onUpdateStage(stage.id, {
              transitionMode: e.target.value as "auto" | "manual",
            })
          }
        >
          <option value="auto">自动进入下一阶段</option>
          <option value="manual">等待人工确认后再流转</option>
        </select>
      </label>

      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
        <span style={{ color: "var(--wb-text-secondary)" }}>
          审核不通过时退回至
        </span>
        <select
          className="wb-search"
          style={{ paddingLeft: 8, height: 30 }}
          value={stage.rejectTargetStageId ?? ""}
          onChange={(e) =>
            onUpdateStage(stage.id, {
              rejectTargetStageId: e.target.value || undefined,
            })
          }
        >
          <option value="">不设置退回分支</option>
          {earlierStages.map((prev, i) => (
            <option key={prev.id} value={prev.id}>
              {i + 1}. {prev.name}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
        <input
          type="checkbox"
          checked={stage.requiresApproval}
          onChange={(e) =>
            onUpdateStage(stage.id, { requiresApproval: e.target.checked })
          }
        />
        <span>进入本阶段前需要人工审批</span>
      </label>

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
        <input
          type="checkbox"
          checked={stage.blockExecutionUntilApproved}
          onChange={(e) =>
            onUpdateStage(stage.id, {
              blockExecutionUntilApproved: e.target.checked,
            })
          }
        />
        <span>前置审核/确认通过前禁止执行</span>
      </label>
    </aside>
  );
}
