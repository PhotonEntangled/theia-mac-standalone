'use client';

import { useEffect, useState } from 'react';
import { useWorkbench, type WorkbenchTab } from './WorkbenchContext';
import { FileViewerTab } from './tabs/FileViewerTab';
import { DiffReviewTab } from './tabs/DiffReviewTab';
import { ArtifactsTab } from './tabs/ArtifactsTab';
import { SubagentsTab } from './tabs/SubagentsTab';
import { SwarmTab } from './tabs/SwarmTab';
import { BackgroundTasksTab } from './tabs/BackgroundTasksTab';
import { SideQuestionTab } from './tabs/SideQuestionTab';
import { BrowserTab } from './tabs/BrowserTab';
import { TerminalTab } from './tabs/TerminalTab';

function NewTabLauncher({ tabId }: { tabId: string }) {
  const { openTab, openFile, openDiff } = useWorkbench();
  const [query, setQuery] = useState('');
  const [counts, setCounts] = useState({ artifacts: 0, subagents: 0, tasks: 0 });

  useEffect(() => {
    void Promise.allSettled([
      fetch('/api/workbench/artifacts', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/aletheia/subagents', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/aletheia/factory', { cache: 'no-store' }).then((r) => r.json()),
    ]).then(([art, sub, fac]) => {
      setCounts({
        artifacts: art.status === 'fulfilled' && Array.isArray(art.value?.items) ? art.value.items.length : 0,
        subagents: sub.status === 'fulfilled' && Array.isArray(sub.value?.subagents) ? sub.value.subagents.length : 0,
        tasks: fac.status === 'fulfilled' && Array.isArray(fac.value?.items) ? fac.value.items.length : 0,
      });
    });
  }, []);

  const handleOmniboxSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    if (/^https?:\/\//i.test(val) || /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(val)) {
      const url = /^https?:\/\//i.test(val) ? val : `https://${val}`;
      openTab({ id: tabId, kind: 'browser', title: 'Browser', url });
      return;
    }
    openFile(val);
  };

  const quickActions: Array<{ label: string; glyph: string; onClick: () => void }> = [
    { label: 'Review', glyph: '⇄', onClick: () => openDiff('local') },
    { label: 'Open File', glyph: '📄', onClick: () => openTab({ id: tabId, kind: 'file', title: 'Open File' }) },
    { label: 'Terminal', glyph: '>_', onClick: () => openTab({ id: tabId, kind: 'terminal', title: 'Terminal' }) },
    { label: 'Browser', glyph: '🌐', onClick: () => openTab({ id: tabId, kind: 'browser', title: 'Browser' }) },
    { label: 'Side Question', glyph: '💬', onClick: () => openTab({ id: tabId, kind: 'side-question', title: 'Side Question' }) },
    { label: 'Swarm', glyph: '◈', onClick: () => openTab({ id: tabId, kind: 'swarm', title: 'Swarm' }) },
  ];

  return (
    <div className="jv-scroll flex h-full flex-col items-center overflow-y-auto bg-[#080b10] px-6 py-10">
      <div className="w-full max-w-md space-y-6">
        <form onSubmit={handleOmniboxSubmit}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search or enter a URL or file path"
            className="w-full rounded-lg border border-blue-500/40 bg-[#0d1117] px-3.5 py-2 text-[13px] text-neutral-100 outline-none placeholder:text-neutral-500 focus:border-blue-400"
          />
        </form>

        <div className="space-y-1">
          {quickActions.map((act) => (
            <button
              key={act.label}
              type="button"
              onClick={act.onClick}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] text-neutral-300 transition-colors hover:bg-white/[0.05] hover:text-white"
            >
              <span className="w-5 text-center font-mono text-[12px] text-neutral-400">{act.glyph}</span>
              <span>{act.label}</span>
            </button>
          ))}
        </div>

        <div className="space-y-1 border-t border-white/[0.07] pt-4">
          <button
            type="button"
            onClick={() => openTab({ id: tabId, kind: 'artifacts', title: 'Artifacts' })}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] text-neutral-400 hover:bg-white/[0.05] hover:text-white"
          >
            <span>Artifacts</span>
            <span className="font-mono text-[11px] text-neutral-500">{counts.artifacts}</span>
          </button>
          <button
            type="button"
            onClick={() => openTab({ id: tabId, kind: 'subagents', title: 'Subagents' })}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] text-neutral-400 hover:bg-white/[0.05] hover:text-white"
          >
            <span>Subagents</span>
            <span className="font-mono text-[11px] text-neutral-500">{counts.subagents}</span>
          </button>
          <button
            type="button"
            onClick={() => openTab({ id: tabId, kind: 'tasks', title: 'Background Tasks' })}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] text-neutral-400 hover:bg-white/[0.05] hover:text-white"
          >
            <span>Background Tasks</span>
            <span className="font-mono text-[11px] text-neutral-500">{counts.tasks}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function renderTabBody(tab: WorkbenchTab, openFile: (p: string, lr?: string, s?: 'local' | 'server') => void) {
  switch (tab.kind) {
    case 'new':
      return <NewTabLauncher tabId={tab.id} />;
    case 'file':
      return (
        <FileViewerTab
          initialPath={tab.path}
          lineRange={tab.lineRange}
          source={tab.source}
          onSelectPath={(p, src) => openFile(p, undefined, src)}
        />
      );
    case 'diff':
      return <DiffReviewTab initialTarget={tab.target} />;
    case 'artifacts':
      return <ArtifactsTab />;
    case 'subagents':
      return <SubagentsTab />;
    case 'swarm':
      return <SwarmTab />;
    case 'tasks':
      return <BackgroundTasksTab />;
    case 'side-question':
      return <SideQuestionTab />;
    case 'browser':
      return <BrowserTab initialUrl={tab.url} />;
    case 'terminal':
      return <TerminalTab />;
  }
}

export function WorkbenchRightPane() {
  const { tabs, activeTabId, setActiveTabId, openTab, closeTab, openFile, setRightPaneOpen } = useWorkbench();
  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];

  return (
    <div className="flex h-full min-h-0 flex-col border-l border-white/[0.08] bg-[#080b10]">
      {/* Tab Strip */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0b0e14] px-2">
        <div className="jv-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                className={`group flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] transition-colors ${
                  active
                    ? 'bg-white/[0.08] text-white'
                    : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveTabId(tab.id)}
                  className="max-w-[140px] cursor-pointer truncate text-left"
                >
                  {tab.title}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className="cursor-pointer rounded px-0.5 text-[11px] text-neutral-500 opacity-60 hover:bg-white/10 hover:text-white group-hover:opacity-100"
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            title="New Tab"
            onClick={() => openTab({ id: `tab-new-${Date.now().toString(36)}`, kind: 'new', title: 'New Tab' })}
            className="ml-0.5 cursor-pointer rounded-md px-2 py-1 text-[13px] text-neutral-400 hover:bg-white/[0.06] hover:text-white"
          >
            +
          </button>
        </div>
        <button
          type="button"
          title="Hide Workbench Pane"
          onClick={() => setRightPaneOpen(false)}
          className="ml-2 shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-white/[0.06] hover:text-neutral-200"
        >
          ✕
        </button>
      </div>

      {/* Active Tab Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab && renderTabBody(activeTab, openFile)}
      </div>
    </div>
  );
}
