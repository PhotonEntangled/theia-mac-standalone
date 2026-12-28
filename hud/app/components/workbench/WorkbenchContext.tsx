'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type WorkbenchTabKind =
  | 'new'
  | 'file'
  | 'diff'
  | 'artifacts'
  | 'subagents'
  | 'swarm'
  | 'tasks'
  | 'side-question'
  | 'browser'
  | 'terminal';

export interface WorkbenchTab {
  id: string;
  kind: WorkbenchTabKind;
  title: string;
  path?: string;
  lineRange?: string;
  source?: 'local' | 'server';
  target?: 'local' | 'server';
  sessionKey?: string;
  url?: string;
}

interface WorkbenchContextValue {
  tabs: WorkbenchTab[];
  activeTabId: string;
  rightPaneOpen: boolean;
  activeSessionKey: string;
  activeFilePath?: string;
  modalOpenCount: number;
  setRightPaneOpen: (open: boolean) => void;
  setActiveTabId: (id: string) => void;
  setActiveSessionKey: (key: string) => void;
  openTab: (tab: Omit<WorkbenchTab, 'id'> & { id?: string }) => void;
  openFile: (path: string, lineRange?: string, source?: 'local' | 'server') => void;
  openDiff: (target?: 'local' | 'server') => void;
  closeTab: (id: string) => void;
  pushModalOpen: () => () => void;
  onOpenSubagentThread?: (sessionKey: string) => void;
  setOnOpenSubagentThread: (fn: ((sessionKey: string) => void) | undefined) => void;
}

const STORAGE_KEY = 'theia.workbench.state.v1';

const DEFAULT_TABS: WorkbenchTab[] = [
  { id: 'tab-new', kind: 'new', title: 'New Tab' },
];

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

function baseName(p: string): string {
  const cleaned = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function WorkbenchProvider({ children }: { children: React.ReactNode }) {
  const [tabs, setTabs] = useState<WorkbenchTab[]>(DEFAULT_TABS);
  const [activeTabId, setActiveTabId] = useState<string>('tab-new');
  const [rightPaneOpen, setRightPaneOpen] = useState<boolean>(true);
  const [activeSessionKey, setActiveSessionKey] = useState<string>('agent:main:main');
  const [modalOpenCount, setModalOpenCount] = useState<number>(0);
  const [onOpenSubagentThread, setOnOpenSubagentThreadState] = useState<((sessionKey: string) => void) | undefined>(undefined);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          tabs?: WorkbenchTab[];
          activeTabId?: string;
          rightPaneOpen?: boolean;
        };
        if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
          setTabs(parsed.tabs);
          setActiveTabId(
            typeof parsed.activeTabId === 'string' && parsed.tabs.some((t) => t.id === parsed.activeTabId)
              ? parsed.activeTabId
              : parsed.tabs[0].id,
          );
        }
        if (typeof parsed.rightPaneOpen === 'boolean') {
          setRightPaneOpen(parsed.rightPaneOpen);
        }
      }
    } catch {
      // ignore invalid saved state
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ tabs: tabs.slice(0, 16), activeTabId, rightPaneOpen }),
      );
    } catch {
      // ignore storage errors
    }
  }, [tabs, activeTabId, rightPaneOpen, hydrated]);

  const openTab = useCallback((spec: Omit<WorkbenchTab, 'id'> & { id?: string }) => {
    setRightPaneOpen(true);
    setTabs((prev) => {
      // Reuse singleton tabs for non-file panels or exact matching file/url
      const existing = prev.find((t) => {
        if (spec.id && t.id === spec.id) return true;
        if (spec.kind === 'file' && t.kind === 'file' && t.path === spec.path) return true;
        if (spec.kind !== 'file' && spec.kind !== 'new' && t.kind === spec.kind) return true;
        return false;
      });
      if (existing) {
        const updated = prev.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                ...spec,
                id: existing.id,
              }
            : t,
        );
        setActiveTabId(existing.id);
        return updated;
      }
      const id = spec.id || `tab-${spec.kind}-${Date.now().toString(36)}`;
      setActiveTabId(id);
      return [...prev, { ...spec, id }];
    });
  }, []);

  const openFile = useCallback(
    (filePath: string, lineRange?: string, source?: 'local' | 'server') => {
      const cleaned = filePath.trim();
      if (!cleaned) return;
      const inferredSource = source ?? (cleaned.startsWith('/srv/') ? 'server' : 'local');
      openTab({
        kind: 'file',
        title: lineRange ? `${baseName(cleaned)} #${lineRange.replace(/^#/, '')}` : baseName(cleaned),
        path: cleaned,
        lineRange: lineRange?.replace(/^#/, ''),
        source: inferredSource,
      });
    },
    [openTab],
  );

  const openDiff = useCallback(
    (target: 'local' | 'server' = 'local') => {
      openTab({
        kind: 'diff',
        title: target === 'server' ? 'Review (Spine)' : 'Review',
        target,
      });
    },
    [openTab],
  );

  const closeTab = useCallback((id: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (next.length === 0) {
        const fallback: WorkbenchTab = { id: 'tab-new', kind: 'new', title: 'New Tab' };
        setActiveTabId(fallback.id);
        return [fallback];
      }
      setActiveTabId((cur) => (cur === id ? next[next.length - 1].id : cur));
      return next;
    });
  }, []);

  const pushModalOpen = useCallback(() => {
    setModalOpenCount((c) => c + 1);
    return () => setModalOpenCount((c) => Math.max(0, c - 1));
  }, []);

  const setOnOpenSubagentThread = useCallback((fn: ((sessionKey: string) => void) | undefined) => {
    setOnOpenSubagentThreadState(() => fn);
  }, []);

  const activeFilePath = useMemo(() => {
    const active = tabs.find((t) => t.id === activeTabId);
    return active?.kind === 'file' ? active.path : undefined;
  }, [tabs, activeTabId]);

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      tabs,
      activeTabId,
      rightPaneOpen,
      activeSessionKey,
      activeFilePath,
      modalOpenCount,
      setRightPaneOpen,
      setActiveTabId,
      setActiveSessionKey,
      openTab,
      openFile,
      openDiff,
      closeTab,
      pushModalOpen,
      onOpenSubagentThread,
      setOnOpenSubagentThread,
    }),
    [
      tabs,
      activeTabId,
      rightPaneOpen,
      activeSessionKey,
      activeFilePath,
      modalOpenCount,
      openTab,
      openFile,
      openDiff,
      closeTab,
      pushModalOpen,
      onOpenSubagentThread,
      setOnOpenSubagentThread,
    ],
  );

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) {
    throw new Error('useWorkbench must be used inside WorkbenchProvider');
  }
  return ctx;
}
