import { useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import type { WorkflowTemplate } from "./types";

export function StartRunModal({
  templates,
  defaultTemplateId,
  folders,
  defaultFolder = "",
  sourceSessionId,
  onClose,
  onStarted,
  onStartRun,
}: {
  templates: WorkflowTemplate[];
  defaultTemplateId?: string;
  folders: string[];
  defaultFolder?: string;
  sourceSessionId?: string;
  onClose: () => void;
  onStarted: (runId: string) => void;
  onStartRun: (params: {
    templateId: string;
    goal: string;
    projectPath: string;
    sourceSessionId?: string;
  }) => Promise<string>;
}) {
  const enabled = templates.filter((t) => t.enabled);
  const [tplId, setTplId] = useState(defaultTemplateId || enabled[0]?.id || "");
  const [folder, setFolder] = useState(defaultFolder || folders[0] || "");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);

  const launch = async () => {
    if (!tplId || !goal.trim() || busy) return;
    setBusy(true);
    try {
      const id = await onStartRun({
        templateId: tplId,
        goal: goal.trim(),
        projectPath: folder.trim(),
        sourceSessionId,
      });
      toast.success("多 Agent 工作流已启动");
      onStarted(id);
      onClose();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wb-modal-backdrop" onClick={onClose}>
      <div className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 14 }}>启动多 Agent 自动工作流</strong>
          <button
            type="button"
            className="wb-rail-btn"
            style={{ width: 26, height: 26 }}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        {enabled.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--wb-text-secondary)" }}>
            当前没有启用的工作流模板，请先在左侧「多 Agent 工作流」中启用或新建一个工作流。
          </div>
        ) : (
          <>
            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--wb-text-secondary)" }}>工作流模板</span>
              <select
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                value={tplId}
                onChange={(e) => setTplId(e.target.value)}
              >
                {enabled.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}（{tpl.stages.length} 个阶段）
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
              <span style={{ color: "var(--wb-text-secondary)" }}>目标项目目录</span>
              <input
                type="text"
                list="wf-start-folders"
                className="wb-search"
                style={{ paddingLeft: 10, height: 32 }}
                placeholder="选择或输入项目路径（自动匹配项目级协作规则）"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
              />
              <datalist id="wf-start-folders">
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>

            <textarea
              className="wb-code-box"
              style={{ minHeight: 96, fontFamily: "inherit" }}
              placeholder="输入本次任务的完整需求目标…"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="wb-btn-secondary" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="wb-btn-allow"
                disabled={busy || !goal.trim()}
                onClick={() => void launch()}
              >
                {busy ? "启动中…" : "立即启动"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
