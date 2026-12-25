import { useEffect, useMemo, useState } from "react";
import { Workflow, X } from "lucide-react";
import { toast } from "sonner";
import type {
  CollaborationConfig,
  WorkflowTemplate,
} from "../workflows/types";
import { agentDisplayName } from "./extract";
import type {
  ClientModelsRow,
  ModelOption,
  PermissionOption,
  StartOfferTarget,
} from "./types";

function normalizeModel(entry: ModelOption | string): ModelOption {
  return typeof entry === "string" ? { id: entry, name: entry } : entry;
}

function permissionLabel(opt: PermissionOption): string {
  const base = opt.name || opt.label || opt.id;
  if (opt.neverAsks) return `${base}（全自动·不询问）`;
  if (opt.needsConsent) return `${base}（需确认）`;
  return base;
}

export function NewSessionModal({
  starts,
  modelsByClient,
  config,
  templates,
  onClose,
  onStart,
  onStartWorkflow,
  onSaveDefaults,
  t,
}: {
  starts: StartOfferTarget[];
  modelsByClient: Record<string, ClientModelsRow>;
  config?: CollaborationConfig;
  templates: WorkflowTemplate[];
  onClose: () => void;
  onStart: (opts: {
    client: string;
    folder: string;
    text: string;
    model?: string;
    reasoningEffort?: string;
    permission?: string;
  }) => Promise<boolean>;
  onStartWorkflow: (opts: {
    templateId: string;
    goal: string;
    projectPath: string;
  }) => Promise<boolean>;
  onSaveDefaults?: (
    agent: string,
    model?: string,
    reasoningEffort?: string,
  ) => Promise<void>;
  t: (key: string) => string;
}) {
  const [mode, setMode] = useState<"single" | "workflow">("single");
  const preferredAgent =
    starts.find((s) => s.client === config?.defaults.defaultAgent)?.client ??
    starts[0]?.client ??
    config?.defaults.defaultAgent ??
    "claude";
  const initialDefaults = config?.defaults.agentModels[preferredAgent];

  const [client, setClient] = useState(preferredAgent);
  const [userEdited, setUserEdited] = useState(false);
  const currentOffer =
    starts.find((item) => item.client === client) ?? starts[0];
  const [folder, setFolder] = useState(currentOffer?.folders[0] ?? "");
  const [model, setModel] = useState(initialDefaults?.model ?? "");
  const [effort, setEffort] = useState(initialDefaults?.reasoningEffort ?? "");
  const [permission, setPermission] = useState("");
  const [saveAsDefault, setSaveAsDefault] = useState(false);

  const enabledTemplates = templates.filter((tpl) => tpl.enabled);
  const [templateId, setTemplateId] = useState(enabledTemplates[0]?.id ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  // Sync async defaults/starts if user hasn't manually changed selection yet (P2-2).
  useEffect(() => {
    if (userEdited) return;
    const nextAgent =
      starts.find((s) => s.client === config?.defaults.defaultAgent)?.client ??
      starts[0]?.client ??
      config?.defaults.defaultAgent ??
      "claude";
    const offer = starts.find((item) => item.client === nextAgent) ?? starts[0];
    const saved = config?.defaults.agentModels[nextAgent];
    setClient(nextAgent);
    setFolder(offer?.folders[0] ?? "");
    setModel(saved?.model ?? "");
    setEffort(saved?.reasoningEffort ?? "");
  }, [starts, config, userEdited]);

  useEffect(() => {
    if (!templateId && enabledTemplates.length > 0) {
      setTemplateId(enabledTemplates[0].id);
    }
  }, [templateId, enabledTemplates]);

  const modelRow = modelsByClient[client];
  const canPickModelAtStart = modelRow?.atStart !== false;
  const canPickEffortAtStart = modelRow?.reasoningEffortAtStart !== false;
  const normalizedModels = useMemo(
    () => (modelRow?.models ?? []).map(normalizeModel),
    [modelRow?.models],
  );
  const defaultModelName =
    normalizedModels.find((m) => m.id === modelRow?.default)?.name ??
    modelRow?.default ??
    null;
  const activeModel =
    normalizedModels.find((m) => m.id === model) ??
    normalizedModels.find((m) => m.id === modelRow?.default) ??
    null;
  const effortOptions = activeModel?.supportedReasoningEfforts ?? [];
  const allFolders = Array.from(
    new Set(starts.flatMap((s) => s.folders ?? [])),
  );

  const handleClientChange = (nextClient: string) => {
    setUserEdited(true);
    setClient(nextClient);
    const offer = starts.find((item) => item.client === nextClient);
    if (offer && !offer.folders.includes(folder)) {
      setFolder(offer.folders[0] ?? "");
    }
    const saved = config?.defaults.agentModels[nextClient];
    setModel(saved?.model ?? "");
    setEffort(saved?.reasoningEffort ?? "");
    setPermission("");
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      if (mode === "workflow") {
        if (!templateId) return;
        const ok = await onStartWorkflow({
          templateId,
          goal: text.trim(),
          projectPath: folder.trim(),
        });
        if (ok) onClose();
        return;
      }
      const chosenModel = canPickModelAtStart && model ? model : undefined;
      const chosenEffort =
        canPickEffortAtStart && effortOptions.length > 0 && effort
          ? effort
          : undefined;
      const ok = await onStart({
        client,
        folder,
        text: text.trim(),
        model: chosenModel,
        reasoningEffort: chosenEffort,
        permission: permission || undefined,
      });
      if (ok) {
        if (saveAsDefault && onSaveDefaults) {
          try {
            await onSaveDefaults(client, chosenModel, chosenEffort);
          } catch (err) {
            toast.error(`默认配置保存失败：${String(err)}`);
          }
        }
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wb-modal-backdrop" onClick={onClose}>
      <div className="wb-modal" onClick={(event) => event.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <strong style={{ fontSize: 14 }}>{t("New session")}</strong>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className={`wb-tab ${mode === "single" ? "is-active" : ""}`}
            onClick={() => setMode("single")}
          >
            单 Agent 会话
          </button>
          <button
            type="button"
            className={`wb-tab ${mode === "workflow" ? "is-active" : ""}`}
            onClick={() => setMode("workflow")}
          >
            <Workflow size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            多 Agent 协作工作流
          </button>
        </div>

        {mode === "workflow" ? (
          enabledTemplates.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--wb-text-secondary)" }}>
              暂无启用的工作流模板，请先在左侧「多 Agent 工作流」中创建或启用。
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <span style={{ color: "var(--wb-text-secondary)" }}>选择工作流</span>
                <select
                  className="wb-search"
                  style={{ paddingLeft: 10, height: 32 }}
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                >
                  {enabledTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}（{tpl.stages.length} 个阶段）
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <span style={{ color: "var(--wb-text-secondary)" }}>
                  项目目录（自动应用项目级协作规则并校验可用性）
                </span>
                <input
                  type="text"
                  list="ns-wf-folders"
                  className="wb-search"
                  style={{ paddingLeft: 10, height: 32 }}
                  value={folder}
                  onChange={(e) => {
                    setUserEdited(true);
                    setFolder(e.target.value);
                  }}
                />
                <datalist id="ns-wf-folders">
                  {allFolders.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </label>

              <textarea
                className="wb-code-box"
                style={{ minHeight: 96, fontFamily: "inherit", outline: "none" }}
                placeholder="输入多 Agent 协作任务需求…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
          )
        ) : starts.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--wb-text-secondary)" }}>
            {t(
              "No agents are currently available to start a new session. Enable an agent in Settings first.",
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--wb-text-secondary)" }}>
                Agent（已自动读取当前可用客户端与默认配置）
              </span>
              <select
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={client}
                onChange={(event) => handleClientChange(event.target.value)}
              >
                {starts.map((item) => (
                  <option key={item.client} value={item.client}>
                    {agentDisplayName(item.client)} · 可用
                    {config?.defaults.defaultAgent === item.client ? "（默认）" : ""}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--wb-text-secondary)" }}>
                {t("Project folder")}
              </span>
              <select
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={folder}
                onChange={(event) => {
                  setUserEdited(true);
                  setFolder(event.target.value);
                }}
              >
                {currentOffer?.withoutFolder && (
                  <option value="">{t("No folder (scratch)")}</option>
                )}
                {(currentOffer?.folders ?? []).map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {canPickModelAtStart && normalizedModels.length > 0 && (
                <select
                  className="wb-select"
                  style={{ border: "1px solid var(--wb-border)", flex: 1 }}
                  value={model}
                  onChange={(event) => {
                    setUserEdited(true);
                    setModel(event.target.value);
                    setEffort("");
                  }}
                >
                  <option value="">
                    {defaultModelName
                      ? `默认 (${defaultModelName})`
                      : "默认模型"}
                  </option>
                  {normalizedModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              )}

              {canPickEffortAtStart && effortOptions.length > 0 && (
                <select
                  className="wb-select"
                  style={{ border: "1px solid var(--wb-border)" }}
                  value={effort}
                  onChange={(event) => {
                    setUserEdited(true);
                    setEffort(event.target.value);
                  }}
                >
                  <option value="">
                    {activeModel?.defaultReasoningEffort ||
                    modelRow?.defaultReasoningEffort
                      ? `默认 (${activeModel?.defaultReasoningEffort || modelRow?.defaultReasoningEffort})`
                      : "默认思考强度"}
                  </option>
                  {effortOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name || opt.id}
                    </option>
                  ))}
                </select>
              )}

              {currentOffer?.permissions &&
                currentOffer.permissions.length > 0 && (
                  <select
                    className="wb-select"
                    style={{ border: "1px solid var(--wb-border)" }}
                    value={permission}
                    onChange={(event) => setPermission(event.target.value)}
                  >
                    <option value="">默认权限</option>
                    {currentOffer.permissions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {permissionLabel(opt)}
                      </option>
                    ))}
                  </select>
                )}
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: 11.5,
                color: "var(--wb-text-secondary)",
              }}
            >
              <input
                type="checkbox"
                checked={saveAsDefault}
                onChange={(e) => setSaveAsDefault(e.target.checked)}
              />
              <span>将本次所选 Agent 与模型保存为全局默认（不勾选则仅本次临时生效）</span>
            </label>

            <textarea
              className="wb-code-box"
              style={{
                minHeight: 96,
                fontFamily: "inherit",
                color: "var(--wb-text)",
                outline: "none",
              }}
              placeholder={t("What should this agent work on?")}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="wb-btn-secondary" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="wb-btn-allow"
            disabled={
              busy ||
              !text.trim() ||
              (mode === "workflow" ? !templateId : starts.length === 0)
            }
            onClick={() => void submit()}
          >
            {busy
              ? t("Starting…")
              : mode === "workflow"
                ? "启动工作流"
                : t("Start session")}
          </button>
        </div>
      </div>
    </div>
  );
}
