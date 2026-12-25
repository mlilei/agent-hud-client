import {
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Toaster, toast } from "sonner";
import type {
  NativeMethod,
  RequestDecision,
  Session,
  SessionsQuery,
} from "@agent-hud/protocol";
import { systemTimeZone } from "@agent-hud/ui/format";
import { useFormat, useT } from "@agent-hud/ui/format-context";
import { useSessionDetail, useSessions } from "../lib/use-sessions";
import { SettingsWindow } from "../settings/SettingsWindow";
import { WindowCaption } from "../window-caption/WindowCaption";
import { useWorkflows } from "../workflows/client";
import { WorkflowsPage } from "../workflows/WorkflowsPage";
import { AgentStatusStrip } from "./AgentStatusStrip";
import { ConversationPane } from "./ConversationPane";
import {
  extractQuotaBadges,
  extractWorkbenchInsights,
  groupSessionsByProject,
} from "./extract";
import { workbenchTranslator } from "./i18n";
import { IconRail } from "./IconRail";
import { InspectorPane } from "./InspectorPane";
import { SessionSidebar } from "./SessionSidebar";
import { SplitSessionPane } from "./SplitSessionPane";
import { useWorkbenchHost } from "./useWorkbenchHost";
import { useWorkbenchWindowState } from "./useWorkbenchWindowState";
import { WorkbenchModals } from "./WorkbenchModals";

type SettingsWindowProps = ComponentProps<typeof SettingsWindow>;

export function WorkbenchWindow({
  act,
  windowActive,
  ...settingsProps
}: SettingsWindowProps & {
  act: (
    method: NativeMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  windowActive: boolean;
}) {
  const { snapshot, theme, refresh } = settingsProps;
  const light = theme === "light";
  const baseT = useT();
  const { language } = useFormat();
  const t = useMemo(
    () => workbenchTranslator(language, baseT),
    [language, baseT],
  );

  const {
    viewMode,
    setViewMode,
    settingsPage,
    setSettingsPage,
    sidebarOpen,
    setSidebarOpen,
    splitIds,
    setSplitIds,
    toggleSplit,
  } = useWorkbenchWindowState();
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [sessionWorkflowModal, setSessionWorkflowModal] = useState(false);
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fullHistoryIds, setFullHistoryIds] = useState<Record<string, boolean>>({});

  const wbActive = windowActive && viewMode === "workbench";
  const revision = snapshot?.sessionsRevision ?? 0;
  const timeZone = useMemo(systemTimeZone, []);

  const wf = useWorkflows(windowActive);
  const selectedSource =
    snapshot?.sessions.find((s) => s.id === selectedId)?.source ?? null;
  const host = useWorkbenchHost(
    windowActive && viewMode !== "settings",
    revision,
    selectedId,
    selectedSource,
  );

  const listQuery = useMemo<Omit<SessionsQuery, "offset" | "limit">>(
    () => ({
      scope: "recent",
      rootsOnly: false,
      ...(sourceFilter ? { source: sourceFilter } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
      timeZone,
    }),
    [sourceFilter, search, timeZone],
  );

  const list = useSessions(listQuery, revision, wbActive, act);

  const mergedSessions = useMemo(() => {
    const map = new Map<string, Session>();
    for (const s of list.page?.items ?? []) map.set(s.id, s);
    for (const s of snapshot?.sessions ?? []) {
      if (sourceFilter && s.source !== sourceFilter) continue;
      if (
        search.trim() &&
        !(s.title || "").toLowerCase().includes(search.trim().toLowerCase()) &&
        !(s.project || "").toLowerCase().includes(search.trim().toLowerCase())
      ) {
        continue;
      }
      if (!map.has(s.id)) map.set(s.id, s);
    }
    return Array.from(map.values()).sort((a, b) =>
      (b.lastMessageAt || b.updatedAt || "").localeCompare(
        a.lastMessageAt || a.updatedAt || "",
      ),
    );
  }, [list.page?.items, snapshot?.sessions, sourceFilter, search]);

  const approvals = snapshot?.approvals ?? [];
  const groups = useMemo(
    () => groupSessionsByProject(mergedSessions, approvals, t("No project")),
    [mergedSessions, approvals, t],
  );

  useEffect(() => {
    if (selectedId && mergedSessions.some((s) => s.id === selectedId)) return;
    const first = groups[0]?.nodes[0]?.session;
    if (first) setSelectedId(first.id);
  }, [selectedId, mergedSessions, groups]);

  const selectedSession = useMemo(
    () => mergedSessions.find((s) => s.id === selectedId) ?? null,
    [mergedSessions, selectedId],
  );

  const useTail = selectedSession ? !fullHistoryIds[selectedSession.id] : true;
  const detailState = useSessionDetail(
    selectedSession?.id ?? null,
    selectedSession,
    wbActive,
    act,
    null,
    snapshot?.archived?.revision,
    useTail,
  );

  const sessionApprovals = useMemo(() => {
    if (!selectedSession) return [];
    const childIds = new Set(
      (detailState.detail?.children ?? []).map((c) => c.id),
    );
    return approvals.filter(
      (a) =>
        !a.answered &&
        (a.sessionId === selectedSession.id ||
          (a.sessionId != null && childIds.has(a.sessionId))),
    );
  }, [approvals, selectedSession, detailState.detail?.children]);

  const insights = useMemo(
    () =>
      extractWorkbenchInsights(
        detailState.detail,
        sessionApprovals,
        host.exchanges,
      ),
    [detailState.detail, sessionApprovals, host.exchanges],
  );

  const sources = useMemo(() => {
    const set = new Set<string>();
    for (const src of list.page?.sources ?? []) set.add(src);
    for (const s of snapshot?.sessions ?? []) set.add(s.source);
    return Array.from(set);
  }, [list.page?.sources, snapshot?.sessions]);

  const quotas = useMemo(() => extractQuotaBadges(snapshot), [snapshot]);
  const runs = wf.state?.runs ?? [];
  const templates = wf.state?.templates ?? [];
  const activeWorkflowCount = runs.filter((r) =>
    ["running", "waiting_approval", "waiting_confirm", "paused"].includes(
      r.status,
    ),
  ).length;

  const linkedRun = useMemo(() => {
    if (!selectedSession) return null;
    return (
      runs.find(
        (r) =>
          r.sourceSessionId === selectedSession.id ||
          r.stages.some((st) => st.sessionId === selectedSession.id),
      ) ?? null
    );
  }, [runs, selectedSession]);

  const handleAnswerApproval = async (
    id: string,
    decision: RequestDecision,
  ) => {
    try {
      await act("answer_request", { id, decision });
      toast.success(t("Response sent"));
    } catch (failure) {
      toast.error(String(failure));
    }
  };

  const openSessionFromWorkflow = (sessionId: string) => {
    setSelectedId(sessionId);
    setViewMode("workbench");
  };

  const allFolders = Array.from(
    new Set(host.targets.starts.flatMap((s) => s.folders ?? [])),
  );

  const openLink = (url: string) =>
    void act("open_link", { url }).catch((err) =>
      toast.error(`无法打开链接：${String(err)}`),
    );
  const openRun = (runId: string) => {
    setFocusRunId(runId);
    setViewMode("workflows");
  };
  const openNewModal = () => {
    host.reloadTargetsAndModels(false);
    setNewModalOpen(true);
  };
  const findTarget = (s: Session | null) =>
    s ? (host.targets.sessions.find((r) => r.id === s.id && r.client === s.source) ?? null) : null;

  if (viewMode === "settings") {
    return (
      <SettingsWindow
        {...settingsProps}
        initialPage={settingsPage}
        onBackToWorkbench={() => {
          setSettingsPage(null);
          setViewMode("workbench");
        }}
      />
    );
  }

  return (
    <div className="wb-shell" data-theme={theme}>
      <WindowCaption />
      <IconRail
        light={light}
        activeView={viewMode === "workflows" ? "workflows" : "workbench"}
        activeWorkflowCount={activeWorkflowCount}
        sidebarOpen={sidebarOpen}
        onSelectView={(v) => setViewMode(v)}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onNewSession={openNewModal}
        quotas={quotas}
        selectedSource={sourceFilter}
        onSelectSource={setSourceFilter}
        onOpenStatistics={() => {
          if (isTauri()) void invoke("open_statistics", {});
        }}
  onToggleTheme={() =>
    void act("set_setting", { key: "appearance", value: light ? "dark" : "light" })
  }
  onToggleLanguage={() =>
    void act("set_setting", {
      key: "language",
      value: language.startsWith("zh") ? "en" : "zh-Hans",
    })
  }
        onOpenSettings={() => setViewMode("settings")}
        t={t}
      />

      {viewMode === "workflows" ? (
        <WorkflowsPage
          light={light}
          config={wf.state?.config}
          templates={templates}
          runs={runs}
          modelsByClient={host.modelsByClient}
          starts={host.targets.starts}
          initialRunId={focusRunId}
          onSaveTemplate={wf.saveTemplate}
          onDeleteTemplate={wf.deleteTemplate}
          onDuplicateTemplate={wf.duplicateTemplate}
          onToggleTemplate={wf.toggleTemplate}
          onStartRun={wf.startRun}
          onApproveStage={wf.approveStage}
          onRejectStage={wf.rejectStage}
          onReassignStage={wf.reassignStage}
          onSkipStage={wf.skipStage}
          onRetryStage={wf.retryStage}
          onPauseRun={wf.pauseRun}
          onResumeRun={wf.resumeRun}
          onCancelRun={wf.cancelRun}
          onDeleteRun={wf.deleteRun}
          onOpenSession={openSessionFromWorkflow}
          onOpenLink={openLink}
        />
      ) : (
        <>
          {sidebarOpen && (
            <SessionSidebar
              hostName={host.hostName}
              light={light}
              sources={sources}
              selectedSource={sourceFilter}
              onSelectSource={setSourceFilter}
              search={search}
              onSearch={setSearch}
              groups={groups}
              selectedSessionId={selectedSession?.id ?? null}
              splitSessionIds={splitIds}
              activeWorkflowCount={activeWorkflowCount}
              onSelectSession={(s) => {
                setSelectedId(s.id);
                setSplitIds((prev) => prev.filter((x) => x !== s.id));
              }}
              onToggleSplit={toggleSplit}
              onNewSession={openNewModal}
              onOpenWorkflows={() => setViewMode("workflows")}
              onOpenSettings={() => setViewMode("settings")}
              hasMore={list.page?.nextOffset != null}
              loadingMore={list.loadingMore}
              onLoadMore={() => void list.loadMore()}
              onRefresh={() => {
                void refresh();
                list.retry();
                host.reloadTargetsAndModels(true);
              }}
              t={t}
            />
          )}

          <div className="wb-workspace-col">
            <AgentStatusStrip
              light={light}
              sessions={mergedSessions}
              approvals={approvals}
              runs={runs}
              selectedId={selectedId}
              splitIds={splitIds}
              onFocusSession={(id) => {
                setSelectedId(id);
                setSplitIds((prev) => prev.filter((x) => x !== id));
              }}
              onToggleSplit={toggleSplit}
              onOpenRun={(runId) => {
                setFocusRunId(runId);
                setViewMode("workflows");
              }}
            />

            <div className="wb-workspace-panes">
              <ConversationPane
                light={light}
                session={selectedSession}
                detail={detailState.detail}
                loading={detailState.loading}
                error={detailState.error}
                approvals={sessionApprovals}
                targetInfo={findTarget(selectedSession)}
                modelRow={
                  selectedSession
                    ? (host.modelsByClient[selectedSession.source] ?? null)
                    : null
                }
                inspectorOpen={inspectorOpen}
                onToggleInspector={() => setInspectorOpen((v) => !v)}
                onSelectSession={(s) => setSelectedId(s.id)}
                onOpenNativeSession={(id) => {
                  void act("open_session", { id }).catch((err) =>
                    toast.error(String(err)),
                  );
                }}
                onOpenStatistics={(sessionId) => {
                  if (isTauri()) void invoke("open_statistics", { sessionId });
                }}
                onOpenLink={openLink}
                onNewSession={openNewModal}
                onLaunchWorkflow={() => setSessionWorkflowModal(true)}
                linkedRun={linkedRun}
                onOpenRun={openRun}
                onLoadMoreMessages={() => void detailState.loadMessages()}
                onLoadEarlierMessages={() => {
                  if (!selectedSession) return;
                  setFullHistoryIds((prev) => ({
                    ...prev,
                    [selectedSession.id]: true,
                  }));
                }}
                loadingMessages={detailState.loadingMessages}
                onAnswerApproval={handleAnswerApproval}
                onSend={async (opts) => {
                  if (!selectedSession) return false;
                  const ok = await host.sendToSession(
                    selectedSession.source,
                    selectedSession.id,
                    opts,
                  );
                  if (ok) void detailState.retry();
                  return ok;
                }}
                t={t}
              />

              {splitIds.map((sid) => {
                const sess = mergedSessions.find((s) => s.id === sid);
                if (!sess) return null;
                return (
                  <SplitSessionPane
                    key={sid}
                    light={light}
                    session={sess}
                    active={wbActive}
                    act={act}
                    archivedRevision={snapshot?.archived?.revision}
                    approvals={approvals.filter((a) => a.sessionId === sid)}
                    targetInfo={findTarget(sess)}
                    modelRow={host.modelsByClient[sess.source] ?? null}
                    onPromoteToMain={() => {
                      const prevMain = selectedId;
                      setSelectedId(sid);
                      setSplitIds((prev) =>
                        prevMain
                          ? prev.map((x) => (x === sid ? prevMain : x))
                          : prev.filter((x) => x !== sid),
                      );
                    }}
                    onClose={() =>
                      setSplitIds((prev) => prev.filter((x) => x !== sid))
                    }
                    onOpenLink={openLink}
                    onAnswerApproval={handleAnswerApproval}
                    onSend={(opts) =>
                      host.sendToSession(sess.source, sess.id, opts)
                    }
                    t={t}
                  />
                );
              })}

              {inspectorOpen && splitIds.length === 0 && (
                <InspectorPane
                  light={light}
                  timeline={insights.timeline}
                  tasks={insights.tasks}
                  changes={insights.changes}
                  files={insights.files}
                  onClose={() => setInspectorOpen(false)}
                  t={t}
                />
              )}
            </div>
          </div>
        </>
      )}

      <WorkbenchModals
        newModalOpen={newModalOpen}
        sessionWorkflowModal={sessionWorkflowModal}
        selectedSession={selectedSession}
        starts={host.targets.starts}
        modelsByClient={host.modelsByClient}
        config={wf.state?.config}
        templates={templates}
        allFolders={allFolders}
        onCloseNew={() => setNewModalOpen(false)}
        onCloseSessionWorkflow={() => setSessionWorkflowModal(false)}
        onStartSession={host.startSession}
        onStartWorkflow={wf.startRun}
        onSaveConfig={wf.saveConfig}
        onSessionStarted={(sid) => {
          if (sid) setSelectedId(sid);
          setViewMode("workbench");
          void refresh();
          list.retry();
        }}
        onWorkflowStarted={(runId) => {
          setFocusRunId(runId);
          setViewMode("workflows");
        }}
        t={t}
      />

      <Toaster theme={theme} position="bottom-right" />
    </div>
  );
}
