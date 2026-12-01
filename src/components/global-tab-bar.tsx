"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatCircleIcon,
  FileCodeIcon,
  FileIcon,
  FilmStripIcon,
  FolderPlusIcon,
  GaugeIcon,
  ImageIcon,
  MusicNotesIcon,
  PlusIcon,
  PlusMinusIcon,
  TerminalWindowIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Dropdown, DropdownSeparator } from "@/components/ui/dropdown";
import { MenuItem } from "@/components/ui/menu-item";
import { ThreadTabMenu } from "@/components/thread-tab-menu";
import { Tabs, TabsList, TabItem } from "@/components/ui/tabs";
import { LayoutTab, SortableTab } from "@/components/sortable-tabs";
import { dragItemSelector, useDragReorder, type DragGroupMeasure } from "@/components/drag-reorder";
import { threadsNeedingUser } from "@/lib/agent-task-tree";
import { ProjectMark } from "@/components/project-shape";
import { PixelGridLoader } from "@/components/ui/pixel-grid-loader";
import { toast } from "@/components/ui/toast";
import { useProjectStore } from "@/store/project-store";
import { useThreadStore } from "@/store/thread-store";
import { useAgentStore } from "@/store/agent-store";
import { useWorktreeStore } from "@/store/worktree-store";
import { makeWorkspaceKey, useTerminalStore } from "@/store/terminal-store";
import { useWorkspaceViewStore } from "@/store/workspace-view-store";
import { usePreviewStore } from "@/store/preview-store";
import { useShownPreviewWorkspaceKey } from "@/lib/file-preview-actions";
import { openDiffView, useDiffTabShown, useThreadHasEdits } from "@/lib/diff-actions";
import { useDiffStore } from "@/store/diff-store";
import { useTabGestureStore } from "@/store/tab-gesture-store";
import { useThreadCompletionStore } from "@/store/thread-completion-store";
import { confirmDiscardDraft, selectThread } from "@/lib/thread-actions";
import { beginRendererInteraction } from "@/lib/monitor-runtime-observer";
import { visibleProjectThreadTabs } from "@/lib/thread-tab-state";
import { listenForPageSwipes } from "@/lib/page-swipe";
import { useShellProjectId } from "@/lib/shell-project";
import { newDraftWorktreePath } from "@/lib/draft-worktree";
import { resolveTerminalWorkspace } from "@/lib/terminal-workspace";
import { useAnchoredPopoverPosition } from "@/lib/anchored-popover";
import {
  OPEN_TABS_QUERY_KEY,
  useOpenTabsQuery,
  usePrefetchRecentProjects,
  useRecentProjectsQuery,
} from "@/lib/thread-queries";
import type { Thread } from "../../contracts/threads.ts";
import {
  activeTabToClose,
  isCloseTabShortcutEvent,
  isNewTabShortcutEvent,
  isNewTerminalShortcutEvent,
  isUsageShortcutEvent,
  tabIndexFromShortcutEvent,
  tabValueAfterSwipe,
  tabValueAtShortcutIndex,
} from "@/lib/tab-shortcuts";
import { USAGE_TAB_VALUE } from "@/lib/usage-limits";

const TERMINAL_TAB_PREFIX = "terminal:";
/** The workspace's single file preview tab. */
const PREVIEW_TAB_VALUE = "__preview__";
/** The active thread's changes tab (hybrid shell). */
const DIFF_TAB_VALUE = "__diff__";

const IMAGE_EXTENSION = /\.(png|apng|jpe?g|gif|webp|avif|svg|ico|bmp)$/i;
const VIDEO_EXTENSION = /\.(mp4|m4v|webm|mov|ogv)$/i;
const AUDIO_EXTENSION = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i;
const BINARY_EXTENSION = /\.(pdf|zip|gz|tar|dmg|exe|bin|woff2?|ttf|otf)$/i;

function previewTabIcon(path: string) {
  if (IMAGE_EXTENSION.test(path)) return ImageIcon;
  if (VIDEO_EXTENSION.test(path)) return FilmStripIcon;
  if (AUDIO_EXTENSION.test(path)) return MusicNotesIcon;
  if (BINARY_EXTENSION.test(path)) return FileIcon;
  return FileCodeIcon;
}

// Stable component identity — a fresh function reference remounts the icon on
// every unrelated re-render (e.g. streaming), restarting the CSS pulse.
function TabWorkingIcon(props: { className?: string; size?: number }) {
  return <PixelGridLoader size={props.size} className={props.className} />;
}

const projectIconComponentCache = new Map<
  string,
  (props: { className?: string }) => ReactElement
>();
function getProjectIconComponent(project: { id: string; icon: string | null }) {
  const key = `${project.id}:${project.icon ?? ""}`;
  let Component = projectIconComponentCache.get(key);
  if (!Component) {
    Component = (props: { className?: string }) => (
      <ProjectMark project={project} className={props.className} />
    );
    projectIconComponentCache.set(key, Component);
  }
  return Component;
}

/**
 * The shared tab strip that lives above the active workspace. It merges the
 * two kinds of views into one row:
 *   - agent threads (persisted, backed by open-tabs)
 *   - terminals (ephemeral, backed by the in-memory terminal store)
 *
 * "New thread" opens a draft composer (no session spawn). Creation happens on
 * first send in AgentPanel.
 */
export function GlobalTabBar() {
  const queryClient = useQueryClient();
  const { activeProject } = useProjectStore();
  const { pagesByProject, loadProjectThreads, renameThread } = useThreadStore();
  const snapshot = useAgentStore((state) => state.snapshot);
  const agentError = useAgentStore((state) => state.error);
  const runningThreadIds = useAgentStore((state) => state.runningThreadIds);
  const agentTasks = useAgentStore((state) => state.agentTasks);
  const threadsWaitingOnUser = useMemo(() => threadsNeedingUser(agentTasks), [agentTasks]);
  const pendingThreadTarget = useAgentStore((state) => state.pendingThreadTarget);

  const requestedThreadId = useWorkspaceViewStore((state) => state.requestedThreadId);
  const requestThread = useWorkspaceViewStore((state) => state.requestThread);
  const mode = useWorkspaceViewStore((state) => state.mode);
  const showAgent = useWorkspaceViewStore((state) => state.showAgent);
  const showTerminal = useWorkspaceViewStore((state) => state.showTerminal);
  const showPreview = useWorkspaceViewStore((state) => state.showPreview);
  const previewKey = useShownPreviewWorkspaceKey();
  // The path shown in this workspace's preview tab, or null when it has none.
  const previewPath = usePreviewStore((state) => {
    const preview = previewKey ? state.workspaces[previewKey] : undefined;
    return preview?.path ?? null;
  });
  const closePreview = usePreviewStore((state) => state.close);
  const showDiff = useWorkspaceViewStore((state) => state.showDiff);
  const usageOpen = useWorkspaceViewStore((state) => state.usageOpen);
  const showUsage = useWorkspaceViewStore((state) => state.showUsage);
  const closeUsage = useWorkspaceViewStore((state) => state.closeUsage);
  const closeDiff = useDiffStore((state) => state.close);
  const diffFileCount = useDiffStore((state) => state.order.length);
  const showDiffTab = useDiffTabShown();
  const draft = useWorkspaceViewStore((state) => state.draft);
  const draftCompletionThreadId = useWorkspaceViewStore((state) => state.draftCompletionThreadId);
  const beginDraft = useWorkspaceViewStore((state) => state.beginDraft);
  const endDraft = useWorkspaceViewStore((state) => state.endDraft);
  const clearDraftCompletion = useWorkspaceViewStore((state) => state.clearDraftCompletion);

  const terminalTabsRevision = useTerminalStore((state) => state.tabsRevision);
  const terminalTabs = useMemo(
    () =>
      useTerminalStore.getState().sessions.map(({ id, title, status, cwd, anchorThreadId }) => ({
        id,
        title,
        status,
        cwd,
        anchorThreadId: anchorThreadId ?? null,
      })),
    [terminalTabsRevision],
  );
  const activeTerminalId = useWorkspaceViewStore((state) => state.activeTerminalId);
  const setViewActiveTerminalId = useWorkspaceViewStore((state) => state.setActiveTerminalId);
  const closeSession = useTerminalStore((state) => state.closeSession);
  const initializeGlobalListener = useTerminalStore((state) => state.initializeGlobalListener);

  // Tabs are scoped to the selected project (a draft's, while drafting).
  const shellProjectId = useShellProjectId();
  // There is no diff toggle in a header: the add menu reopens a closed tab.
  const threadHasEdits = useThreadHasEdits();
  const canViewChanges = !draft && threadHasEdits;

  const [projectsList, setProjectsList] = useState<
    Array<{ id: string; name: string; icon: string; path?: string }>
  >([]);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [threadMenu, setThreadMenu] = useState<{
    thread: Thread;
    position: { x: number; y: number };
  } | null>(null);
  const [editingThreadTitle, setEditingThreadTitle] = useState("");
  const [editingThreadOriginalTitle, setEditingThreadOriginalTitle] = useState("");

  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownPosition = useAnchoredPopoverPosition(buttonRef, isDropdownOpen, 224);
  const closingTabIdsRef = useRef<Set<string>>(new Set());
  const openedDraftCompletionRef = useRef<string | null>(null);

  const openTabsQuery = useOpenTabsQuery();
  const openTabsState = openTabsQuery.data;
  const openThreads = useMemo(() => openTabsState?.openThreads ?? [], [openTabsState?.openThreads]);
  const orderedOpenThreads = useMemo(() => {
    const threadsById = new Map(openThreads.map((thread) => [thread.id, thread]));
    return (openTabsState?.openThreadIds ?? [])
      .map((threadId) => threadsById.get(threadId))
      .filter((thread): thread is Thread => Boolean(thread));
  }, [openTabsState?.openThreadIds, openThreads]);
  const activeThreadId = openTabsState?.activeThreadId ?? null;
  const threadSwitchHistory = openTabsState?.threadSwitchHistory ?? [];
  const snapshotThreadId = snapshot?.threadId ?? null;
  const optimisticRequestedThreadId =
    requestedThreadId && pendingThreadTarget === requestedThreadId ? requestedThreadId : null;

  // The thread behind a draft isn't on screen, so it earns no tab of its own
  // when it belongs to another project.
  const visibleOpenThreads = useMemo(
    () =>
      visibleProjectThreadTabs(
        orderedOpenThreads,
        shellProjectId,
        draft ? null : snapshotThreadId,
        optimisticRequestedThreadId,
      ),
    [orderedOpenThreads, shellProjectId, draft, snapshotThreadId, optimisticRequestedThreadId],
  );

  const recentProjectsQuery = useRecentProjectsQuery(
    activeProject?.id,
    threadSwitchHistory,
    openThreads,
  );
  usePrefetchRecentProjects(recentProjectsQuery.data ?? []);

  useEffect(() => {
    async function loadProjects() {
      const list = await window.omni.projects.list();
      setProjectsList(list);
    }
    void loadProjects();
  }, [activeProject?.id]);

  useEffect(() => {
    if (!window.omni?.projects?.onListChanged) return;
    const unsubscribe = window.omni.projects.onListChanged(() => {
      void window.omni.projects
        .list()
        .then((list) => setProjectsList(list))
        .catch((err) => console.error("Failed to reload projects list:", err));
    });
    return unsubscribe;
  }, []);
  useEffect(() => {
    initializeGlobalListener();
  }, [initializeGlobalListener]);

  useEffect(() => {
    for (const projectId of recentProjectsQuery.data ?? []) {
      if (!pagesByProject[projectId]) void loadProjectThreads(projectId, { reset: true });
    }
  }, [loadProjectThreads, pagesByProject, recentProjectsQuery.data]);

  useEffect(() => {
    // While composing a draft, the snapshot can still belong to the previous
    // live thread (or to an unrelated background activation). Do not turn that
    // snapshot into an open tab until the draft has become a real thread.
    if (draft) return;
    // Draft submission provides the authoritative new thread id. Keep using
    // it until the agent snapshot catches up; otherwise a stale snapshot can
    // reopen the thread that was visible before the draft started.
    if (draftCompletionThreadId) {
      const targetThreadId = draftCompletionThreadId;
      if (openedDraftCompletionRef.current !== targetThreadId) {
        openedDraftCompletionRef.current = targetThreadId;
        void window.omni.tabs
          .open(targetThreadId)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: OPEN_TABS_QUERY_KEY });
          })
          .catch(() => {});
      }
      if (snapshotThreadId === targetThreadId) {
        openedDraftCompletionRef.current = null;
        clearDraftCompletion();
      }
      return;
    }
    if (!snapshotThreadId) return;
    // While a user switch is pending, snapshotThreadId is intentionally still
    // the previous thread. Persisting it here races the target activation and
    // makes the tab highlight jump back to the old thread.
    if (pendingThreadTarget) return;
    if (closingTabIdsRef.current.has(snapshotThreadId)) return;
    void window.omni.tabs
      .open(snapshotThreadId)
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: OPEN_TABS_QUERY_KEY });
      })
      .catch(() => {});
  }, [
    snapshotThreadId,
    pendingThreadTarget,
    draft,
    draftCompletionThreadId,
    clearDraftCompletion,
    queryClient,
  ]);

  useEffect(() => {
    if (!requestedThreadId) return;
    if (requestedThreadId === snapshotThreadId || pendingThreadTarget !== requestedThreadId) {
      requestThread(null);
    }
  }, [requestedThreadId, snapshotThreadId, pendingThreadTarget, requestThread]);

  useEffect(() => {
    if (requestedThreadId && agentError) requestThread(null);
  }, [agentError, requestedThreadId, requestThread]);

  useEffect(() => {
    if (!editingThreadId) return;
    if (openThreads.some((thread) => thread.id === editingThreadId)) return;
    cancelRenameThread();
  }, [editingThreadId, openThreads]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (
        isDropdownOpen &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isDropdownOpen]);

  const startRenameThread = (threadId: string, title: string) => {
    setEditingThreadId(threadId);
    setEditingThreadTitle(title);
    setEditingThreadOriginalTitle(title);
  };
  const cancelRenameThread = () => {
    setEditingThreadId(null);
    setEditingThreadTitle("");
    setEditingThreadOriginalTitle("");
  };
  const commitRenameThread = async () => {
    if (!editingThreadId) return false;
    const nextTitle = editingThreadTitle.trim();
    const originalTitle = editingThreadOriginalTitle.trim();
    if (!nextTitle || nextTitle === originalTitle) {
      cancelRenameThread();
      return true;
    }
    const renamedThread = await renameThread(editingThreadId, nextTitle);
    if (!renamedThread) {
      toast({
        icon: <WarningIcon className="size-5 text-red-500" />,
        title: "Rename failed",
        description: useThreadStore.getState().error ?? "The thread title was not updated.",
      });
      return false;
    }
    queryClient.setQueryData<{ openThreads: Thread[] } | undefined>(
      OPEN_TABS_QUERY_KEY,
      (current) =>
        current
          ? {
              ...current,
              openThreads: current.openThreads.map((thread) =>
                thread.id === renamedThread.id ? renamedThread : thread,
              ),
            }
          : current,
    );
    cancelRenameThread();
    return true;
  };

  const handleSelectThread = async (id: string, activateView = true) => {
    const currentDraft = useWorkspaceViewStore.getState().draft;
    if (currentDraft?.dirty) {
      const ok = confirmDiscardDraft();
      if (!ok) return;
    }
    if (currentDraft) endDraft();
    closingTabIdsRef.current.delete(id);
    await selectThread(id, { activateView });
  };

  const handleCloseThreadTab = async (id: string) => {
    if (closingTabIdsRef.current.has(id)) return;
    closingTabIdsRef.current.add(id);
    // Closing stops the run too; that stop is not a completion to announce.
    useThreadCompletionStore.getState().dismissThread(id);
    try {
      const wasActive = id === (snapshotThreadId ?? activeThreadId);
      const nextState = await window.omni.tabs.close(id);
      await queryClient.invalidateQueries({ queryKey: OPEN_TABS_QUERY_KEY });
      if (!wasActive) return;
      // Persisted state always names *some* open tab as active, and when the
      // closed tab was its workspace's last one that is a tab from another
      // project, which the tab bar hides, so activating it would jump the user
      // to a thread they cannot see; fall through to the draft/terminal path
      // instead, exactly as if no tab remained.
      const nextThread = nextState.activeThreadId
        ? openThreads.find((thread) => thread.id === nextState.activeThreadId)
        : undefined;
      const nextIsVisible = nextThread !== undefined && nextThread.project_id === activeProject?.id;
      if (nextState.activeThreadId && nextIsVisible) {
        // Only bring the agent view forward when it was the view on screen.
        await handleSelectThread(nextState.activeThreadId, mode === "agent");
      } else {
        requestThread(null);
        const sessions = useTerminalStore.getState().sessions;
        const referencedTerminalId = useWorkspaceViewStore.getState().activeTerminalId;
        const terminalId = sessions.some((session) => session.id === referencedTerminalId)
          ? referencedTerminalId
          : (sessions[0]?.id ?? null);
        if (mode === "agent" && terminalId) {
          showTerminal(terminalId);
        } else {
          const project = activeProject;
          const worktreePath = newDraftWorktreePath(project);
          beginDraft({
            projectId: project?.id ?? null,
            previousActiveProjectId: project?.id ?? null,
            worktreePath,
          });
          // beginDraft shows the agent view; a preview on screen stays there.
          if (mode === "preview" && previewPath) showPreview();
          else showAgent();
        }
      }
    } catch (err) {
      toast({
        icon: <WarningIcon className="size-5 text-red-500" />,
        title: "Close tab failed",
        description: err instanceof Error ? err.message : "The active tab could not be changed.",
      });
    } finally {
      closingTabIdsRef.current.delete(id);
    }
  };

  const handleNewThread = () => {
    setIsDropdownOpen(false);
    const currentDraft = useWorkspaceViewStore.getState().draft;
    if (currentDraft?.dirty) {
      const ok = confirmDiscardDraft();
      if (!ok) return;
    } else if (currentDraft) {
      showAgent();
      return;
    }
    const project = activeProject;
    const worktreePath = newDraftWorktreePath(project);
    beginDraft({
      projectId: project?.id ?? null,
      previousActiveProjectId: project?.id ?? null,
      worktreePath,
    });
    showAgent();
  };

  const handleSelectTerminal = (id: string) => {
    showTerminal(id);
  };

  const handleNewTerminal = () => {
    setIsDropdownOpen(false);
    const project = useProjectStore.getState().activeProject;
    const workspace = resolveTerminalWorkspace({
      preferThread: !useWorkspaceViewStore.getState().draft,
      thread: useAgentStore.getState().snapshot,
      project,
      selectedPath: project
        ? useWorktreeStore.getState().selectedWorktreePathByProject[project.id]
        : null,
    });
    const terminals = useTerminalStore.getState();
    if (workspace) {
      terminals.setWorkspace(makeWorkspaceKey(workspace.projectId, workspace.cwd), workspace.cwd);
    }
    // Anchor to the thread on screen so the terminal tab renders left of it
    // (screen left) instead of in the terminal section at the far end.
    const anchorThreadId = useWorkspaceViewStore.getState().draft
      ? null
      : (useAgentStore.getState().snapshot?.threadId ?? null);
    const id = useTerminalStore.getState().createSession(workspace?.cwd, anchorThreadId);
    showTerminal(id);
  };

  /** After closing the visible terminal or preview: the agent thread, or a draft when none is open. */
  const showAgentOrDraft = () => {
    const hasOpenThreads = orderedOpenThreads.length > 0;
    const targetThreadId = snapshotThreadId ?? activeThreadId ?? orderedOpenThreads[0]?.id;
    if (hasOpenThreads && targetThreadId) {
      showAgent();
      return;
    }
    const project = activeProject;
    const worktreePath = newDraftWorktreePath(project);
    beginDraft({
      projectId: project?.id ?? null,
      previousActiveProjectId: project?.id ?? null,
      worktreePath,
    });
    showAgent();
  };

  const handleCloseTerminal = (id: string) => {
    const wasViewTerminal = mode === "terminal";
    const wasReferencedTerminal = activeTerminalId === id;
    const next = closeSession(id);
    if (!wasReferencedTerminal) return;
    if (wasViewTerminal) {
      if (next) showTerminal(next);
      else showAgentOrDraft();
    } else {
      setViewActiveTerminalId(next);
    }
  };

  const handleClosePreview = () => {
    if (previewKey) closePreview(previewKey);
    if (useWorkspaceViewStore.getState().mode === "preview") showAgentOrDraft();
  };

  // A preview tab belongs to one workspace. Switching to a workspace without
  // one (or closing it elsewhere) must not leave the view on an empty preview.
  useEffect(() => {
    if (mode === "preview" && !previewPath) showAgent();
  }, [mode, previewPath, showAgent]);

  const handleCloseDiff = () => {
    closeDiff();
    if (useWorkspaceViewStore.getState().mode === "diff") showAgentOrDraft();
  };

  const handleCloseUsage = () => {
    const wasUsage = useWorkspaceViewStore.getState().mode === "usage";
    closeUsage();
    if (wasUsage) showAgentOrDraft();
  };

  // The changes tab belongs to its thread. Switching to a thread without open
  // changes (or starting a draft) must not leave the view on an empty tab.
  useEffect(() => {
    if (mode === "diff" && !showDiffTab) showAgent();
  }, [mode, showDiffTab, showAgent]);

  // Draft is tab-less: use a sentinel that matches no TabItem so nothing highlights.
  const selectedThreadId = optimisticRequestedThreadId ?? snapshotThreadId ?? activeThreadId ?? "";
  const selectedTabValue =
    mode === "usage" && usageOpen
      ? USAGE_TAB_VALUE
      : mode === "preview" && previewPath
        ? PREVIEW_TAB_VALUE
        : mode === "diff" && showDiffTab
          ? DIFF_TAB_VALUE
          : mode === "terminal" && activeTerminalId
            ? `${TERMINAL_TAB_PREFIX}${activeTerminalId}`
            : draft
              ? "__draft__"
              : selectedThreadId;

  // Bar order: anchored terminals sit left of their thread; unanchored ones
  // (or anchors not visible here) fall back to the end of the thread row.
  const visibleThreadIds = useMemo(
    () => new Set(visibleOpenThreads.map((thread) => thread.id)),
    [visibleOpenThreads],
  );
  const terminalsByAnchor = useMemo(() => {
    const map = new Map<string, typeof terminalTabs>();
    for (const session of terminalTabs) {
      if (!session.anchorThreadId || !visibleThreadIds.has(session.anchorThreadId)) continue;
      const list = map.get(session.anchorThreadId) ?? [];
      list.push(session);
      map.set(session.anchorThreadId, list);
    }
    return map;
  }, [terminalTabs, visibleThreadIds]);
  const unanchoredTerminals = useMemo(
    () =>
      terminalTabs.filter(
        (session) => !session.anchorThreadId || !visibleThreadIds.has(session.anchorThreadId),
      ),
    [terminalTabs, visibleThreadIds],
  );

  const orderedTabValues = useMemo(() => {
    const values: string[] = [];
    for (const thread of visibleOpenThreads) {
      for (const session of terminalsByAnchor.get(thread.id) ?? []) {
        values.push(`${TERMINAL_TAB_PREFIX}${session.id}`);
      }
      values.push(thread.id);
    }
    for (const session of unanchoredTerminals) {
      values.push(`${TERMINAL_TAB_PREFIX}${session.id}`);
    }
    if (previewPath) values.push(PREVIEW_TAB_VALUE);
    if (showDiffTab) values.push(DIFF_TAB_VALUE);
    if (usageOpen) values.push(USAGE_TAB_VALUE);
    return values;
  }, [
    visibleOpenThreads,
    terminalsByAnchor,
    unanchoredTerminals,
    previewPath,
    showDiffTab,
    usageOpen,
  ]);

  const tabsListRef = useRef<HTMLDivElement>(null);
  const threadOrder = useMemo(
    () => visibleOpenThreads.map((thread) => thread.id),
    [visibleOpenThreads],
  );
  // A terminal tied to a thread sits before it and moves with it as one.
  const measureThreadGroup: DragGroupMeasure = (list, threadId, gap) => {
    const lead = (terminalsByAnchor.get(threadId) ?? []).reduce((sum, session) => {
      const terminal = list.querySelector<HTMLElement>(
        `[data-pipper-id="anchored-${TERMINAL_TAB_PREFIX}${session.id}"]`,
      );
      return sum + (terminal?.offsetWidth ?? 0) + gap;
    }, 0);
    const tab = list.querySelector<HTMLElement>(dragItemSelector(threadId));
    return { lead, size: lead + (tab?.offsetWidth ?? 0) };
  };
  const reorder = useDragReorder({
    axis: "x",
    ids: threadOrder,
    listRef: tabsListRef,
    measure: measureThreadGroup,
    onCommit: async (order) => {
      try {
        const allIds = (openTabsState?.openThreadIds ?? []).filter((id) =>
          threadOrder.includes(id),
        );
        const result = await window.omni.tabs.reorder([
          ...order,
          ...allIds.filter((id) => !order.includes(id)),
        ]);
        queryClient.setQueryData(OPEN_TABS_QUERY_KEY, result);
      } catch (err) {
        toast({
          icon: <WarningIcon className="size-5 text-red-500" />,
          title: "Could not reorder tabs",
          description: err instanceof Error ? err.message : "The tab order was not saved.",
        });
      }
    },
  });
  const displayedThreads = useMemo(() => {
    const byId = new Map(visibleOpenThreads.map((thread) => [thread.id, thread]));
    return reorder.order.flatMap((id) => byId.get(id) ?? []);
  }, [reorder.order, visibleOpenThreads]);
  // The active tab's highlight steps aside while that tab is off its slot:
  // the tab carries its own raised surface until it lands. A terminal
  // anchored to a thread moves with that thread, so it is off its slot
  // whenever its anchor is.
  const selectedDragId = useMemo(() => {
    if (!selectedTabValue.startsWith(TERMINAL_TAB_PREFIX)) return selectedTabValue;
    const terminalId = selectedTabValue.slice(TERMINAL_TAB_PREFIX.length);
    const anchor = terminalTabs.find((session) => session.id === terminalId)?.anchorThreadId;
    return anchor && visibleThreadIds.has(anchor) ? anchor : selectedTabValue;
  }, [selectedTabValue, terminalTabs, visibleThreadIds]);
  const quietTabValue =
    reorder.heldId === selectedDragId || reorder.liftedIds.includes(selectedDragId)
      ? selectedTabValue
      : reorder.heldId;

  const threadTabIcon = (thread: Thread) => {
    if (runningThreadIds.includes(thread.id)) return TabWorkingIcon;
    const project = projectsList.find((item) => item.id === thread.project_id);
    return project ? getProjectIconComponent(project) : undefined;
  };

  const handleTabChangeRef = useRef<(value: string) => void>(() => {});
  const handleNewThreadRef = useRef(handleNewThread);
  handleNewThreadRef.current = handleNewThread;
  const handleNewTerminalRef = useRef(handleNewTerminal);
  handleNewTerminalRef.current = handleNewTerminal;

  const handleTabChange = (value: string) => {
    const clickStartedAt = performance.now();
    beginRendererInteraction("tab-click");
    if (value.startsWith(TERMINAL_TAB_PREFIX)) {
      handleSelectTerminal(value.slice(TERMINAL_TAB_PREFIX.length));
      return;
    }
    if (value === PREVIEW_TAB_VALUE) {
      showPreview();
      return;
    }
    if (value === DIFF_TAB_VALUE) {
      showDiff();
      return;
    }
    if (value === USAGE_TAB_VALUE) {
      showUsage();
      return;
    }
    const highlightPaint = new Promise<number>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve(performance.now() - clickStartedAt));
      });
    });
    void handleSelectThread(value)
      .then(async () => {
        const clickToSwitchResolvedMs = performance.now() - clickStartedAt;
        // The selected tab changes optimistically, before the main-process
        // activation promise settles. Start its double-rAF clock at click time
        // so a background snapshot reconciliation is not misreported as paint.
        const clickToHighlightPaintMs = await highlightPaint;
        void window.omni.monitor?.reportTabClickTiming({
          timestamp: Date.now(),
          threadId: value,
          clickToHighlightPaintMs,
          clickToSwitchResolvedMs,
          switchDurationMs: null,
          phase: null,
          success: true,
        });
      })
      .catch((err) => {
        void window.omni.monitor?.reportTabClickTiming({
          timestamp: Date.now(),
          threadId: value,
          clickToHighlightPaintMs: performance.now() - clickStartedAt,
          clickToSwitchResolvedMs: performance.now() - clickStartedAt,
          switchDurationMs: null,
          phase: null,
          success: false,
        });
        toast({
          icon: <WarningIcon className="size-5 text-red-500" />,
          title: "Thread switch failed",
          description: err instanceof Error ? err.message : "The thread could not be opened.",
        });
      });
  };
  handleTabChangeRef.current = handleTabChange;

  const swipeNavigationRef = useRef({ orderedTabValues, selectedTabValue });
  swipeNavigationRef.current = { orderedTabValues, selectedTabValue };

  useEffect(() => {
    return listenForPageSwipes({
      readFluidSwipeEnabled: () =>
        window.omni.tabs.isFluidPageSwipeEnabled?.() ?? Promise.resolve(false),
      subscribeToNativeSwipe: (callback) => window.omni.tabs.onSwipe?.(callback),
      isEnabled: () => useTabGestureStore.getState().swipeEnabled,
      navigate: (direction) => {
        const { orderedTabValues, selectedTabValue } = swipeNavigationRef.current;
        const value = tabValueAfterSwipe(orderedTabValues, selectedTabValue, direction);
        if (value) handleTabChangeRef.current(value);
      },
    });
  }, []);

  const handleCloseActiveTab = () => {
    const currentMode = useWorkspaceViewStore.getState().mode;
    const currentDraft = useWorkspaceViewStore.getState().draft;
    const curTerminalId = useWorkspaceViewStore.getState().activeTerminalId;
    const curThreadId = optimisticRequestedThreadId ?? snapshotThreadId ?? activeThreadId;

    switch (
      activeTabToClose({
        mode: currentMode,
        terminalId: curTerminalId,
        hasDraft: currentDraft !== null,
        threadId: curThreadId,
      })
    ) {
      case "preview":
        handleClosePreview();
        return;
      case "diff":
        handleCloseDiff();
        return;
      case "usage":
        handleCloseUsage();
        return;
      case "terminal":
        if (curTerminalId) handleCloseTerminal(curTerminalId);
        return;
      case "draft":
        if (currentDraft?.dirty && !confirmDiscardDraft()) return;
        endDraft();
        return;
      case "thread":
        if (curThreadId) void handleCloseThreadTab(curThreadId);
        return;
    }
  };

  const handleCloseActiveTabRef = useRef(handleCloseActiveTab);
  handleCloseActiveTabRef.current = handleCloseActiveTab;
  const handleOpenUsageRef = useRef(() => {
    setIsDropdownOpen(false);
    showUsage();
  });
  handleOpenUsageRef.current = () => {
    setIsDropdownOpen(false);
    showUsage();
  };

  useEffect(() => {
    const activateTabAtIndex = (index: number) => {
      const value = tabValueAtShortcutIndex(orderedTabValues, index);
      if (!value) return;
      handleTabChangeRef.current(value);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isNewTerminalShortcutEvent(event)) {
        event.preventDefault();
        handleNewTerminalRef.current();
        return;
      }
      if (isNewTabShortcutEvent(event)) {
        event.preventDefault();
        handleNewThreadRef.current();
        return;
      }
      if (isUsageShortcutEvent(event)) {
        event.preventDefault();
        handleOpenUsageRef.current();
        return;
      }
      if (isCloseTabShortcutEvent(event)) {
        event.preventDefault();
        handleCloseActiveTabRef.current();
        return;
      }
      const index = tabIndexFromShortcutEvent(event);
      if (index == null) return;
      if (!tabValueAtShortcutIndex(orderedTabValues, index)) return;
      event.preventDefault();
      activateTabAtIndex(index);
    };

    window.addEventListener("keydown", onKeyDown, true);
    const unsubscribeSelect = window.omni.tabs.onSelectByIndex?.(activateTabAtIndex);
    const unsubscribeNewTab = window.omni.tabs.onNewTab?.(() => handleNewThreadRef.current());
    const unsubscribeNewTerminal = window.omni.tabs.onNewTerminal?.(() =>
      handleNewTerminalRef.current(),
    );
    const unsubscribeCloseActive = window.omni.tabs.onCloseActive?.(() =>
      handleCloseActiveTabRef.current(),
    );
    const unsubscribeOpenUsage = window.omni.tabs.onOpenUsage?.(() => handleOpenUsageRef.current());
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribeSelect?.();
      unsubscribeNewTab?.();
      unsubscribeNewTerminal?.();
      unsubscribeCloseActive?.();
      unsubscribeOpenUsage?.();
    };
  }, [orderedTabValues]);

  const renderTerminalTab = (session: (typeof terminalTabs)[number], index: number) => (
    <TabItem
      key={session.id}
      index={index}
      value={`${TERMINAL_TAB_PREFIX}${session.id}`}
      label={session.title}
      scrollLabelOnHover
      icon={
        session.status === "exited" || session.status === "error" ? WarningIcon : TerminalWindowIcon
      }
      onClose={() => handleCloseTerminal(session.id)}
      title={
        session.status === "exited"
          ? "Terminal process exited"
          : session.status === "error"
            ? "Terminal failed to start"
            : undefined
      }
      className={
        session.status === "exited" || session.status === "error"
          ? "[&_svg]:!text-red-500"
          : undefined
      }
      data-pipper-id={`terminal-tab-${session.id}`}
    />
  );

  return (
    <Tabs className="w-full min-w-0" value={selectedTabValue} onValueChange={handleTabChange}>
      {threadMenu && (
        <ThreadTabMenu
          thread={threadMenu.thread}
          projectPath={
            projectsList.find((item) => item.id === threadMenu.thread.project_id)?.path ?? ""
          }
          position={threadMenu.position}
          onClose={() => setThreadMenu(null)}
        />
      )}
      <div
        className="flex w-full max-w-[1000px] min-w-0 items-center gap-1"
        data-pipper-id="global-tab-bar"
      >
        <TabsList
          ref={tabsListRef}
          heldValue={quietTabValue}
          data-pipper-id="global-tabs"
          className="min-w-0 max-w-full flex-[0_1_auto] gap-1 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {displayedThreads.flatMap((thread, idx) => {
            const project = projectsList.find((item) => item.id === thread.project_id);
            const Icon = threadTabIcon(thread);
            const isEditing = editingThreadId === thread.id;
            const tabTitle = thread.title ?? "New thread";
            const anchored = terminalsByAnchor.get(thread.id) ?? [];
            return [
              ...anchored.map((session, i) => (
                <LayoutTab
                  key={session.id}
                  reorder={reorder}
                  followId={thread.id}
                  value={`${TERMINAL_TAB_PREFIX}${session.id}`}
                  data-pipper-id={`anchored-${TERMINAL_TAB_PREFIX}${session.id}`}
                >
                  {renderTerminalTab(session, idx + i)}
                </LayoutTab>
              )),
              <SortableTab
                key={thread.id}
                reorder={reorder}
                id={thread.id}
                value={thread.id}
                disabled={isEditing}
                data-pipper-id={`sortable-thread-tab-${thread.id}`}
              >
                <TabItem
                  index={idx}
                  value={thread.id}
                  label={tabTitle}
                  scrollLabelOnHover
                  icon={Icon}
                  attention={threadsWaitingOnUser.has(thread.id)}
                  title={threadsWaitingOnUser.has(thread.id) ? "A subthread needs you" : undefined}
                  onClose={() => handleCloseThreadTab(thread.id)}
                  editing={isEditing}
                  editValue={isEditing ? editingThreadTitle : tabTitle}
                  onEditValueChange={setEditingThreadTitle}
                  onEditCommit={commitRenameThread}
                  onEditCancel={cancelRenameThread}
                  onDoubleClick={() => startRenameThread(thread.id, tabTitle)}
                  onContextMenu={(event) => {
                    if (!project) return;
                    event.preventDefault();
                    setThreadMenu({ thread, position: { x: event.clientX, y: event.clientY } });
                  }}
                  data-pipper-id={`thread-tab-${thread.id}`}
                />
              </SortableTab>,
            ];
          })}
          {unanchoredTerminals.map((session, idx) =>
            renderTerminalTab(session, visibleOpenThreads.length + idx),
          )}
          {previewPath && (
            <TabItem
              key={PREVIEW_TAB_VALUE}
              index={visibleOpenThreads.length + terminalTabs.length}
              value={PREVIEW_TAB_VALUE}
              label={previewPath.slice(previewPath.lastIndexOf("/") + 1)}
              scrollLabelOnHover
              icon={previewTabIcon(previewPath)}
              onClose={handleClosePreview}
              title={previewPath}
              data-pipper-id="preview-tab"
            />
          )}
          {showDiffTab && (
            <TabItem
              key={DIFF_TAB_VALUE}
              index={visibleOpenThreads.length + terminalTabs.length + (previewPath ? 1 : 0)}
              value={DIFF_TAB_VALUE}
              label="Changes"
              icon={PlusMinusIcon}
              onClose={handleCloseDiff}
              title={
                diffFileCount > 0
                  ? `${diffFileCount} changed ${diffFileCount === 1 ? "file" : "files"}`
                  : "Changes"
              }
              data-pipper-id="diff-tab"
            />
          )}
          {usageOpen && (
            <TabItem
              key={USAGE_TAB_VALUE}
              index={
                visibleOpenThreads.length +
                terminalTabs.length +
                (previewPath ? 1 : 0) +
                (showDiffTab ? 1 : 0)
              }
              value={USAGE_TAB_VALUE}
              label="Usage"
              icon={GaugeIcon}
              onClose={handleCloseUsage}
              title="Usage limits"
              data-pipper-id="usage-tab"
            />
          )}
        </TabsList>

        <div className="relative shrink-0" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
          <Button
            data-pipper-id="add-tab-button"
            ref={buttonRef}
            variant="ghost"
            size="icon-sm"
            active={isDropdownOpen}
            aria-label="Add tab"
            onClick={() => setIsDropdownOpen((prev) => !prev)}
          >
            <PlusIcon size={16} />
          </Button>

          {isDropdownOpen &&
            dropdownPosition &&
            createPortal(
              <div
                data-pipper-id="add-tab-dropdown"
                data-placement={dropdownPosition.placement}
                ref={dropdownRef}
                className="fixed z-[250]"
                style={
                  {
                    left: dropdownPosition.left,
                    top: dropdownPosition.top,
                    bottom: dropdownPosition.bottom,
                    width: dropdownPosition.width,
                    maxHeight: dropdownPosition.maxHeight,
                    WebkitAppRegion: "no-drag",
                  } as CSSProperties
                }
              >
                <Dropdown className="w-full" style={{ maxHeight: dropdownPosition.maxHeight }}>
                  <MenuItem
                    index={0}
                    label="New terminal"
                    icon={TerminalWindowIcon}
                    onSelect={handleNewTerminal}
                  />
                  <MenuItem
                    index={1}
                    label="New thread"
                    icon={ChatCircleIcon}
                    onSelect={handleNewThread}
                  />
                  {canViewChanges && (
                    <MenuItem
                      index={2}
                      label="View changes"
                      icon={PlusMinusIcon}
                      onSelect={() => {
                        setIsDropdownOpen(false);
                        openDiffView();
                      }}
                    />
                  )}
                  <MenuItem
                    index={canViewChanges ? 3 : 2}
                    label="Usage limits"
                    icon={GaugeIcon}
                    onSelect={() => {
                      setIsDropdownOpen(false);
                      showUsage();
                    }}
                  />
                  <DropdownSeparator />
                  <MenuItem
                    index={canViewChanges ? 4 : 3}
                    label="New project"
                    icon={FolderPlusIcon}
                    onSelect={async () => {
                      setIsDropdownOpen(false);
                      await window.omni.launch.show("add");
                    }}
                  />
                </Dropdown>
              </div>,
              document.body,
            )}
        </div>
      </div>
    </Tabs>
  );
}
