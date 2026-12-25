import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@agent-hud/ui/components/button";
import { agentDisplayName } from "../workbench/extract";
import type { ClientModelsRow, ModelOption } from "../workbench/types";
import type {
  CollaborationConfig,
  ProjectRuleOverride,
} from "../workflows/types";

const AGENT_OPTIONS = ["claude", "codex", "antigravity", "deepseek"];

function modelOptions(row?: ClientModelsRow): ModelOption[] {
  return (row?.models ?? []).map((entry) =>
    typeof entry === "string" ? { id: entry, name: entry } : entry,
  );
}

export function CollaborationProjectRules({
  config,
  modelsByClient,
  knownFolders,
  onChange,
}: {
  config: CollaborationConfig;
  modelsByClient: Record<string, ClientModelsRow>;
  knownFolders: string[];
  onChange: (next: CollaborationConfig) => void;
}) {
  const [newPath, setNewPath] = useState("");
  const [newName, setNewName] = useState("");

  const addProject = () => {
    const trimmed = newPath.trim();
    if (!trimmed) return;
    const base = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
    const item: ProjectRuleOverride = {
      id: `proj-${Date.now()}`,
      projectPath: trimmed,
      projectName: newName.trim() || base,
      defaultAgent: undefined,
      roleOverrides: {},
      extraInstructions: "",
    };
    onChange({
      ...config,
      projectRules: [...config.projectRules, item],
    });
    setNewPath("");
    setNewName("");
  };

  const updateProject = (id: string, patch: Partial<ProjectRuleOverride>) => {
    onChange({
      ...config,
      projectRules: config.projectRules.map((p) =>
        p.id === id ? { ...p, ...patch } : p,
      ),
    });
  };

  const removeProject = (id: string) => {
    onChange({
      ...config,
      projectRules: config.projectRules.filter((p) => p.id !== id),
    });
  };

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2>项目级协作规则</h2>
          <p>
            项目级规则优先于全局规则；未单独配置的角色自动继承全局分工。变更仅对新启动任务生效。
          </p>
        </div>
      </div>

      <div className="settings-card" style={{ padding: 14, display: "grid", gap: 12 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="text"
            list="collab-known-folders"
            className="wb-search"
            style={{ flex: 2, minWidth: 220, paddingLeft: 10, height: 32 }}
            placeholder="项目路径（如 /Users/.../alph-qa 或 alph-qa）"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
          />
          <datalist id="collab-known-folders">
            {knownFolders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <input
            type="text"
            className="wb-search"
            style={{ flex: 1, minWidth: 130, paddingLeft: 10, height: 32 }}
            placeholder="项目简称（可选）"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button size="sm" onClick={addProject}>
            <Plus size={14} /> 添加项目规则
          </Button>
        </div>

        {config.projectRules.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
            暂未添加项目级覆盖规则，当前所有项目均使用全局默认分工。
          </div>
        ) : (
          config.projectRules.map((proj) => (
            <div
              key={proj.id}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 10,
                padding: 12,
                display: "grid",
                gap: 10,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div>
                  <strong>{proj.projectName}</strong>
                  <div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
                    {proj.projectPath}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => removeProject(proj.id)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>

              <div style={{ display: "grid", gap: 6 }}>
                {config.globalRoles.map((role) => {
                  const ov = proj.roleOverrides[role.id];
                  const selectedAgent = ov?.agent ?? "";
                  const models = selectedAgent
                    ? modelOptions(modelsByClient[selectedAgent])
                    : [];
                  return (
                    <div
                      key={role.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "150px 140px 1fr",
                        gap: 8,
                        alignItems: "center",
                        fontSize: 12,
                      }}
                    >
                      <span>{role.name}</span>
                      <select
                        className="wb-search"
                        style={{ paddingLeft: 8, height: 28 }}
                        value={selectedAgent}
                        onChange={(e) => {
                          const nextOverrides = { ...proj.roleOverrides };
                          if (!e.target.value) {
                            delete nextOverrides[role.id];
                          } else {
                            nextOverrides[role.id] = {
                              agent: e.target.value,
                              model: undefined,
                            };
                          }
                          updateProject(proj.id, {
                            roleOverrides: nextOverrides,
                          });
                        }}
                      >
                        <option value="">
                          继承全局（{agentDisplayName(role.agent)}）
                        </option>
                        {AGENT_OPTIONS.map((a) => (
                          <option key={a} value={a}>
                            {agentDisplayName(a)}
                          </option>
                        ))}
                      </select>
                      {selectedAgent ? (
                        <select
                          className="wb-search"
                          style={{ paddingLeft: 8, height: 28 }}
                          value={ov?.model ?? ""}
                          onChange={(e) => {
                            const nextOverrides = {
                              ...proj.roleOverrides,
                              [role.id]: {
                                agent: selectedAgent,
                                model: e.target.value || undefined,
                              },
                            };
                            updateProject(proj.id, {
                              roleOverrides: nextOverrides,
                            });
                          }}
                        >
                          <option value="">跟随 Agent 默认模型</option>
                          {models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name || m.id}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
                          继承全局模型
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <textarea
                className="wb-code-box"
                style={{ minHeight: 54, fontFamily: "inherit" }}
                placeholder="项目补充约束（注入给参与该项目的每个 Agent）"
                value={proj.extraInstructions}
                onChange={(e) =>
                  updateProject(proj.id, { extraInstructions: e.target.value })
                }
              />
            </div>
          ))
        )}
      </div>
    </section>
  );
}
