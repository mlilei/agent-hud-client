import { useEffect, useMemo, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Download, Plus, Save, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@agent-hud/ui/components/button";
import { agentDisplayName } from "../workbench/extract";
import type {
  ClientModelsRow,
  ModelOption,
  WorkbenchModels,
  WorkbenchTargets,
} from "../workbench/types";
import { useWorkflows } from "../workflows/client";
import type {
  AgentRuleProfile,
  CollaborationConfig,
  RoleAssignment,
} from "../workflows/types";
import { CollaborationProjectRules } from "./CollaborationProjectRules";

const AGENTS = ["claude", "codex", "antigravity", "deepseek"];

function modelOptions(row?: ClientModelsRow): ModelOption[] {
  return (row?.models ?? []).map((entry) =>
    typeof entry === "string" ? { id: entry, name: entry } : entry,
  );
}

export function CollaborationPane() {
  const wf = useWorkflows(true);
  const [draft, setDraft] = useState<CollaborationConfig | null>(null);
  const [activeAgent, setActiveAgent] = useState("claude");
  const [modelsByClient, setModelsByClient] = useState<
    Record<string, ClientModelsRow>
  >({});
  const [knownFolders, setKnownFolders] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (wf.state?.config && !draft) {
      setDraft(wf.state.config);
    }
  }, [wf.state?.config, draft]);

  useEffect(() => {
    if (!isTauri()) return;
    void invoke<WorkbenchModels>("workbench_request", {
      method: "models",
      params: {},
    })
      .then((res) => {
        const map: Record<string, ClientModelsRow> = {};
        for (const row of res?.clients ?? []) map[row.client] = row;
        setModelsByClient(map);
      })
      .catch(() => {});
    void invoke<WorkbenchTargets>("workbench_request", {
      method: "targets",
      params: {},
    })
      .then((res) => {
        const set = new Set<string>();
        for (const s of res?.starts ?? []) {
          for (const f of s.folders ?? []) set.add(f);
        }
        setKnownFolders(Array.from(set));
      })
      .catch(() => {});
  }, []);

  const currentRule = useMemo<AgentRuleProfile>(() => {
    return (
      draft?.agentRules[activeAgent] ?? {
        agent: activeAgent,
        roleTitle: "",
        responsibilities: "",
        guidelines: "",
        outputRequirements: "",
        prohibitions: "",
        strengths: [],
        allowedOperations: [],
        handoffRequirements: "",
        customRuleText: "",
      }
    );
  }, [draft, activeAgent]);

  if (!draft) {
    return (
      <div className="settings-page">
        <div className="settings-card" style={{ padding: 16, fontSize: 13 }}>
          {wf.error || "正在加载协作规则配置…"}
        </div>
      </div>
    );
  }

  const updateRule = (patch: Partial<AgentRuleProfile>) => {
    setDraft({
      ...draft,
      agentRules: {
        ...draft.agentRules,
        [activeAgent]: { ...currentRule, ...patch },
      },
    });
  };

  const updateRole = (id: string, patch: Partial<RoleAssignment>) => {
    setDraft({
      ...draft,
      globalRoles: draft.globalRoles.map((r) =>
        r.id === id ? { ...r, ...patch } : r,
      ),
    });
  };

  const addRole = () => {
    const id = `role_${Date.now()}`;
    setDraft({
      ...draft,
      globalRoles: [
        ...draft.globalRoles,
        {
          id,
          name: "自定义角色",
          agent: draft.defaults.defaultAgent || "claude",
          description: "",
        },
      ],
    });
  };

  const saveAll = async () => {
    setSaving(true);
    try {
      const next = await wf.saveConfig(draft);
      if (next?.config) setDraft(next.config);
      toast.success("协作规则已保存（新规则将在下次启动任务时生效）");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    try {
      const data = await wf.exportBackup();
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      toast.success("已将协作规则与工作流备份 JSON 复制到剪贴板");
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleImport = async () => {
    const raw = window.prompt("请粘贴之前导出的协作规则与工作流备份 JSON：");
    if (!raw?.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      const next = await wf.importBackup(parsed);
      if (next?.config) setDraft(next.config);
      toast.success("备份已恢复");
    } catch (err) {
      toast.error(`导入失败：${String(err)}`);
    }
  };

  return (
    <div className="settings-page">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          规则优先级：当前任务临时指定 &gt; 项目级规则 &gt; 全局角色规则 &gt; Agent 默认配置
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="outline" size="sm" onClick={() => void handleExport()}>
            <Download size={14} /> 导出备份
          </Button>
          <Button variant="outline" size="sm" onClick={() => void handleImport()}>
            <Upload size={14} /> 导入恢复
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void saveAll()}>
            <Save size={14} /> {saving ? "保存中…" : "保存配置"}
          </Button>
        </div>
      </div>

      {/* Global defaults */}
      <section className="settings-section">
        <div className="settings-section-header">
          <div>
            <h2>默认 Agent 与模型配置</h2>
            <p>
              新建会话时自动使用以下默认值；临时切换其他模型不会覆盖此配置。模型选项实时读取各客户端实际配置。
            </p>
          </div>
        </div>
        <div className="settings-card" style={{ padding: 14, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>全局默认 Agent</span>
            <select
              className="wb-search"
              style={{ width: 220, paddingLeft: 10, height: 32 }}
              value={draft.defaults.defaultAgent}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  defaults: { ...draft.defaults, defaultAgent: e.target.value },
                })
              }
            >
              {AGENTS.map((a) => (
                <option key={a} value={a}>
                  {agentDisplayName(a)}
                </option>
              ))}
            </select>
          </div>

          {AGENTS.map((agent) => {
            const row = modelsByClient[agent];
            const models = modelOptions(row);
            const cur = draft.defaults.agentModels[agent] ?? {};
            const active =
              models.find((m) => m.id === cur.model) ??
              models.find((m) => m.id === row?.default) ??
              null;
            const efforts = active?.supportedReasoningEfforts ?? [];
            const updateModel = (patch: Partial<typeof cur>) =>
              setDraft({
                ...draft,
                defaults: {
                  ...draft.defaults,
                  agentModels: {
                    ...draft.defaults.agentModels,
                    [agent]: { ...cur, ...patch },
                  },
                },
              });
            return (
              <div key={agent} style={{ display: "grid", gridTemplateColumns: "150px 1fr 130px", gap: 8, alignItems: "center", fontSize: 12.5 }}>
                <span>{agentDisplayName(agent)}</span>
                <select
                  className="wb-search"
                  style={{ paddingLeft: 8, height: 30 }}
                  value={cur.model ?? ""}
                  onChange={(e) =>
                    updateModel({ model: e.target.value || undefined, reasoningEffort: undefined })
                  }
                >
                  <option value="">
                    {row?.default ? `跟随客户端默认 (${row.default})` : "跟随客户端默认"}
                  </option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>{m.name || m.id}</option>
                  ))}
                </select>
                {efforts.length > 0 ? (
                  <select
                    className="wb-search"
                    style={{ paddingLeft: 8, height: 30 }}
                    value={cur.reasoningEffort ?? ""}
                    onChange={(e) => updateModel({ reasoningEffort: e.target.value || undefined })}
                  >
                    <option value="">默认思考强度</option>
                    {efforts.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.name || opt.id}</option>
                    ))}
                  </select>
                ) : (
                  <span style={{ fontSize: 11.5, color: "var(--muted-foreground)" }}>不支持档位</span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Global Roles */}
      <section className="settings-section">
        <div className="settings-section-header">
          <div>
            <h2>全局协作角色分工</h2>
            <p>定义多 Agent 协作中的默认角色负责人与模型，工作流阶段可直接引用角色。</p>
          </div>
          <Button size="sm" variant="outline" onClick={addRole}>
            <Plus size={14} /> 新增角色
          </Button>
        </div>
        <div className="settings-card" style={{ padding: 14, display: "grid", gap: 8 }}>
          {draft.globalRoles.map((role) => {
            const models = modelOptions(modelsByClient[role.agent]);
            return (
              <div
                key={role.id}
                style={{
                  display: "grid",
                  gridTemplateColumns: "150px 135px 1fr 32px",
                  gap: 8,
                  alignItems: "center",
                }}
              >
                <input
                  type="text"
                  className="wb-search"
                  style={{ paddingLeft: 8, height: 30 }}
                  value={role.name}
                  onChange={(e) => updateRole(role.id, { name: e.target.value })}
                />
                <select
                  className="wb-search"
                  style={{ paddingLeft: 8, height: 30 }}
                  value={role.agent}
                  onChange={(e) =>
                    updateRole(role.id, {
                      agent: e.target.value,
                      model: undefined,
                    })
                  }
                >
                  {AGENTS.map((a) => (
                    <option key={a} value={a}>
                      {agentDisplayName(a)}
                    </option>
                  ))}
                </select>
                <select
                  className="wb-search"
                  style={{ paddingLeft: 8, height: 30 }}
                  value={role.model ?? ""}
                  onChange={(e) =>
                    updateRole(role.id, { model: e.target.value || undefined })
                  }
                >
                  <option value="">继承该 Agent 默认模型</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      globalRoles: draft.globalRoles.filter(
                        (r) => r.id !== role.id,
                      ),
                    })
                  }
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Per-Agent Rules */}
      <section className="settings-section">
        <div className="settings-section-header">
          <div>
            <h2>Agent 独立协作规则</h2>
            <p>分别为每个 Agent 定义职责、规范、产出要求、禁止事项、权限边界与交接说明。</p>
          </div>
        </div>
        <div className="settings-card" style={{ padding: 14, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {AGENTS.map((a) => (
              <Button
                key={a}
                size="sm"
                variant={activeAgent === a ? "default" : "outline"}
                onClick={() => setActiveAgent(a)}
              >
                {agentDisplayName(a)}
              </Button>
            ))}
          </div>

          {(
            [
              ["roleTitle", "角色定位"],
              ["responsibilities", "工作职责"],
              ["guidelines", "行为规范"],
              ["outputRequirements", "输出要求"],
              ["prohibitions", "禁止事项"],
              ["handoffRequirements", "任务完成后交接要求"],
            ] as [keyof AgentRuleProfile, string][]
          ).map(([field, label]) => (
            <label key={field} style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--muted-foreground)" }}>{label}</span>
              <input
                type="text"
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={String(currentRule[field] ?? "")}
                onChange={(e) => updateRule({ [field]: e.target.value })}
              />
            </label>
          ))}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--muted-foreground)" }}>
                擅长任务类型（逗号分隔）
              </span>
              <input
                type="text"
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={currentRule.strengths.join(", ")}
                onChange={(e) =>
                  updateRule({
                    strengths: e.target.value
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--muted-foreground)" }}>
                允许执行的操作（逗号分隔）
              </span>
              <input
                type="text"
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={currentRule.allowedOperations.join(", ")}
                onChange={(e) =>
                  updateRule({
                    allowedOperations: e.target.value
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
          </div>

          <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
            <span style={{ color: "var(--muted-foreground)" }}>
              自定义规则文本（自由补充）
            </span>
            <textarea
              className="wb-code-box"
              style={{ minHeight: 72, fontFamily: "inherit" }}
              value={currentRule.customRuleText}
              onChange={(e) => updateRule({ customRuleText: e.target.value })}
            />
          </label>
        </div>
      </section>

      <CollaborationProjectRules
        config={draft}
        modelsByClient={modelsByClient}
        knownFolders={knownFolders}
        onChange={setDraft}
      />
    </div>
  );
}
