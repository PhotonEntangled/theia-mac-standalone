import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Cpu,
  DollarSign,
  Film,
  Kanban,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Send,
  Shield,
  Square,
  Bell,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ListTodo,
  Mic,
  MicOff,
  Phone,
  Plus,
  Sunrise,
  Trash2,
} from 'lucide-react';
import type { HarnessOverviewPayload } from '@/features/harness/HarnessInspectorTabs';
import type { KanbanTask, TaskPriority } from '@/features/kanban/types';
import { THEIA_ACRONYM, THEIA_WORDMARK } from '@/lib/theia-brand';
import { PushAlertsButton } from './PushAlertsButton';

type HudCardKey = 'morning' | 'swarm' | 'kanban' | 'studio' | 'todos' | 'journal';

interface MorningBriefLead {
  id: number;
  businessName: string;
  trade: string;
  suburb: string;
  phone: string;
  email: string;
  contactName: string;
  score: number;
  painSignal: string;
  opener: string;
}

interface MorningBriefData {
  dateKey: string;
  dateLabel: string;
  isSunday: boolean;
  generatedAt: string;
  synthesizedBy: string;
  synthesis: {
    headline: string;
    executiveSummary: string;
    topPriorities: string[];
    tradiesFocus: string;
    journalCarryover: string;
    opsHealthLine: string;
  };
  todos: { openCount: number; completedCount: number };
  tradieLeads: { totalCount: number; uncalledCount: number; topLeads: MorningBriefLead[] };
  opsQueue: { pendingStopBriefingsCount: number; pendingDreamConsolidationsCount: number };
}
type TodoPriority = 'low' | 'medium' | 'high';

interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  priority: TodoPriority;
  dueDate?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

interface JournalEntry {
  id: string;
  dateKey: string;
  timeLabel: string;
  title: string;
  content: string;
  tags: string[];
  mood?: string;
  actionItems: string[];
  vaultRelativePath: string;
  structuredByModel?: string;
  createdAt: string;
}
type SecurityLevel = 'L3_DEV' | 'L4_PINNED' | 'L5_NO_BASH';

interface HealthPayload {
  status?: string;
  durablePi?: string;
  voiceGpu?: string;
}

interface VideoArtifactSummary {
  name: string;
  path: string;
  ext: string;
  sizeBytes: number;
  updatedAt: string;
}

interface VideoStatusPayload {
  ok: boolean;
  available: boolean;
  videoDir: string;
  studio: {
    name: string | null;
    version: string | null;
    description: string | null;
    scripts: string[];
  };
  pipeline: {
    generateScript: boolean;
    buildAudio: boolean;
    kokoroSynth: boolean;
    soundDesign: boolean;
    render: boolean;
    criticLoop: boolean;
    remotionConfig: boolean;
    ready: boolean;
  };
  outDirExists: boolean;
  artifacts: VideoArtifactSummary[];
  latestRenderReport: {
    file: string;
    updatedAt: string;
    data: Record<string, unknown>;
  } | null;
  latestCriticReport: {
    file: string;
    updatedAt: string;
    data: Record<string, unknown>;
  } | null;
  checkedAt: string;
}

interface MobileHudDeckProps {
  pendingBriefingsCount?: number;
  onOpenBriefings?: () => void;
  pendingVoiceoversCount?: number;
  onOpenVoiceovers?: () => void;
}

const DECK_TABS: ReadonlyArray<{
  id: HudCardKey;
  label: string;
  shortLabel: string;
  icon: typeof Activity;
}> = [
  { id: 'morning', label: 'Morning Brief', shortLabel: 'Brief', icon: Sunrise },
  { id: 'swarm', label: 'Swarm & Spend', shortLabel: 'Swarm', icon: Shield },
  { id: 'kanban', label: 'Kanban & Dispatch', shortLabel: 'Kanban', icon: Kanban },
  { id: 'studio', label: 'Kurzgesagt Studio', shortLabel: 'Studio', icon: Clapperboard },
  { id: 'todos', label: 'To-Do List', shortLabel: 'To-Do', icon: ListTodo },
  { id: 'journal', label: 'Voice Journal', shortLabel: 'Journal', icon: BookOpen },
];

const SECURITY_MODES: ReadonlyArray<{ level: SecurityLevel; label: string; hint: string }> = [
  { level: 'L3_DEV', label: 'L3_DEV', hint: 'Sandboxed dev shell' },
  { level: 'L4_PINNED', label: 'L4_PINNED', hint: 'Pinned scripts only' },
  { level: 'L5_NO_BASH', label: 'L5_NO_BASH', hint: 'Shell disabled (403)' },
];

function formatUsd(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '$0.00';
  if (val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function extractCriticScore(data: Record<string, unknown> | undefined): {
  scoreText: string | null;
  verdict: string | null;
} {
  if (!data) return { scoreText: null, verdict: null };
  const numericKeys = ['overallScore', 'score', 'averageScore', 'finalScore', 'rating', 'qualityScore'];
  let scoreText: string | null = null;
  for (const key of numericKeys) {
    const val = data[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      scoreText = val <= 10 ? `${val.toFixed(1)} / 10` : `${Math.round(val)}%`;
      break;
    }
    if (typeof val === 'string' && val.trim()) {
      scoreText = val.trim();
      break;
    }
  }
  let verdict: string | null = null;
  if (typeof data.verdict === 'string' && data.verdict.trim()) {
    verdict = data.verdict.trim();
  } else if (typeof data.status === 'string' && data.status.trim()) {
    verdict = data.status.trim();
  } else if (typeof data.passed === 'boolean') {
    verdict = data.passed ? 'PASSED' : 'REVISION';
  }
  return { scoreText, verdict };
}

function extractRenderStatus(data: Record<string, unknown> | undefined): {
  statusText: string;
  detail: string | null;
} {
  if (!data) return { statusText: 'No render report yet', detail: null };
  const statusVal =
    (typeof data.status === 'string' && data.status.trim()) ||
    (typeof data.outcome === 'string' && data.outcome.trim()) ||
    (data.ok === true ? 'SUCCEEDED' : data.ok === false ? 'FAILED' : 'COMPLETED');

  const detailParts: string[] = [];
  if (typeof data.composition === 'string' && data.composition.trim()) {
    detailParts.push(data.composition.trim());
  } else if (typeof data.title === 'string' && data.title.trim()) {
    detailParts.push(data.title.trim());
  }
  if (typeof data.durationSec === 'number' && Number.isFinite(data.durationSec)) {
    detailParts.push(`${data.durationSec.toFixed(1)}s`);
  } else if (typeof data.durationMs === 'number' && Number.isFinite(data.durationMs)) {
    detailParts.push(`${(data.durationMs / 1000).toFixed(1)}s`);
  }
  if (typeof data.output === 'string' && data.output.trim()) {
    detailParts.push(data.output.split('/').pop() || data.output);
  }
  return {
    statusText: statusVal.toUpperCase(),
    detail: detailParts.length > 0 ? detailParts.join(' · ') : null,
  };
}

export function MobileHudDeck({
  pendingBriefingsCount = 0,
  onOpenBriefings,
  pendingVoiceoversCount = 0,
  onOpenVoiceovers,
}: MobileHudDeckProps) {
  const [activeCard, setActiveCard] = useState<HudCardKey>('swarm');
  const [overview, setOverview] = useState<HarnessOverviewPayload | null>(null);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [tasks, setTasks] = useState<KanbanTask[]>([]);
  const [videoStatus, setVideoStatus] = useState<VideoStatusPayload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  // Swarm security toggle state
  const [updatingSecurity, setUpdatingSecurity] = useState(false);
  const [securityFeedback, setSecurityFeedback] = useState<string | null>(null);

  // Quick dispatch state
  const [dispatchTitle, setDispatchTitle] = useState('');
  const [dispatchDesc, setDispatchDesc] = useState('');
  const [dispatchPriority, setDispatchPriority] = useState<TaskPriority>('normal');
  const [dispatchAutoRun, setDispatchAutoRun] = useState(true);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchFeedback, setDispatchFeedback] = useState<string | null>(null);
  const [abortingId, setAbortingId] = useState<string | null>(null);

  // To-Do List state
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [todoTitle, setTodoTitle] = useState('');
  const [todoPriority, setTodoPriority] = useState<TodoPriority>('medium');
  const [todoSaving, setTodoSaving] = useState(false);
  const [todoBusyId, setTodoBusyId] = useState<string | null>(null);
  const [todoFeedback, setTodoFeedback] = useState<string | null>(null);

  // Morning Brief state
  const [morningBrief, setMorningBrief] = useState<MorningBriefData | null>(null);
  const [morningRefreshing, setMorningRefreshing] = useState(false);
  const [morningFeedback, setMorningFeedback] = useState<string | null>(null);

  // Voice Journal state
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [journalRawText, setJournalRawText] = useState('');
  const [journalSaving, setJournalSaving] = useState(false);
  const [journalFeedback, setJournalFeedback] = useState<string | null>(null);
  const [expandedJournalId, setExpandedJournalId] = useState<string | null>(null);
  const [dictating, setDictating] = useState(false);
  const speechRef = useRef<{ stop: () => void } | null>(null);

  // Touch swipe tracking for mobile card navigation
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const [ovRes, healthRes, kanbanRes, videoRes, todosRes, journalRes, morningRes] = await Promise.all([
        fetch('/api/aletheia/harness/overview').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/health').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/kanban/tasks?limit=100').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/aletheia/video/status').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/aletheia/todos').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/aletheia/journal?limit=20').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/aletheia/briefings/morning').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (ovRes?.ok) setOverview(ovRes as HarnessOverviewPayload);
      if (healthRes) setHealth(healthRes as HealthPayload);
      if (kanbanRes && Array.isArray(kanbanRes.items)) {
        setTasks(kanbanRes.items as KanbanTask[]);
      }
      if (videoRes?.ok) setVideoStatus(videoRes as VideoStatusPayload);
      if (todosRes?.ok && Array.isArray(todosRes.items)) {
        setTodos(todosRes.items as TodoItem[]);
      }
      if (journalRes?.ok && Array.isArray(journalRes.entries)) {
        setJournalEntries(journalRes.entries as JournalEntry[]);
      }
      if (morningRes?.ok && morningRes.brief) {
        setMorningBrief(morningRes.brief as MorningBriefData);
      }
      setLastUpdated(Date.now());
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
    const id = window.setInterval(() => {
      void loadAll(true);
    }, 15_000);
    return () => window.clearInterval(id);
  }, [loadAll]);

  const handleRefreshMorningBrief = useCallback(async () => {
    if (morningRefreshing) return;
    setMorningRefreshing(true);
    setMorningFeedback('Refreshing morning brief...');
    try {
      const res = await fetch('/api/aletheia/briefings/morning/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notify: false }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.brief) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setMorningBrief(data.brief as MorningBriefData);
      setMorningFeedback(`Refreshed (${data.brief.synthesizedBy})`);
    } catch (err) {
      setMorningFeedback(err instanceof Error ? err.message : 'Failed to refresh brief');
    } finally {
      setMorningRefreshing(false);
    }
  }, [morningRefreshing]);

  const handleSetSecurity = useCallback(
    async (level: SecurityLevel) => {
      if (updatingSecurity || overview?.budget?.securityLevel === level) return;
      setUpdatingSecurity(true);
      setSecurityFeedback(null);
      try {
        const res = await fetch('/api/aletheia/security/mode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ level, actor: 'mobile-hud' }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        setSecurityFeedback(`Mode switched to ${data.securityLevel}`);
        await loadAll(true);
      } catch (err) {
        setSecurityFeedback(err instanceof Error ? err.message : 'Security toggle failed');
      } finally {
        setUpdatingSecurity(false);
      }
    },
    [updatingSecurity, overview?.budget?.securityLevel, loadAll],
  );

  const handleQuickDispatch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const title = dispatchTitle.trim();
      if (!title || dispatching) return;
      setDispatching(true);
      setDispatchFeedback(null);
      try {
        const createRes = await fetch('/api/kanban/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            description: dispatchDesc.trim() || undefined,
            status: 'todo',
            priority: dispatchPriority,
            labels: ['hud-dispatch'],
          }),
        });
        const created = await createRes.json();
        if (!createRes.ok) {
          throw new Error(created?.details || created?.error || `HTTP ${createRes.status}`);
        }

        if (dispatchAutoRun && created?.id) {
          const execRes = await fetch(`/api/kanban/tasks/${encodeURIComponent(created.id)}/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          if (!execRes.ok) {
            const execErr = await execRes.json().catch(() => ({}));
            setDispatchFeedback(`Queued, but execute returned: ${execErr?.details || execErr?.error || execRes.status}`);
          } else {
            setDispatchFeedback('Dispatched & running');
          }
        } else {
          setDispatchFeedback('Queued in To Do');
        }

        setDispatchTitle('');
        setDispatchDesc('');
        await loadAll(true);
      } catch (err) {
        setDispatchFeedback(err instanceof Error ? err.message : 'Dispatch failed');
      } finally {
        setDispatching(false);
      }
    },
    [dispatchTitle, dispatchDesc, dispatchPriority, dispatchAutoRun, dispatching, loadAll],
  );

  const handleAbortTask = useCallback(
    async (taskId: string) => {
      if (abortingId) return;
      setAbortingId(taskId);
      setDispatchFeedback(null);
      try {
        const res = await fetch(`/api/kanban/tasks/${encodeURIComponent(taskId)}/abort`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note: 'Aborted via Mobile HUD Deck' }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body?.details || body?.error || `HTTP ${res.status}`);
        }
        setDispatchFeedback('Task aborted');
        await loadAll(true);
      } catch (err) {
        setDispatchFeedback(err instanceof Error ? err.message : 'Abort failed');
      } finally {
        setAbortingId(null);
      }
    },
    [abortingId, loadAll],
  );

  const handleAddTodo = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const title = todoTitle.trim();
      if (!title || todoSaving) return;
      setTodoSaving(true);
      setTodoFeedback(null);
      try {
        const res = await fetch('/api/aletheia/todos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, priority: todoPriority }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setTodoTitle('');
        setTodoFeedback('Added to shared To-Do list');
        await loadAll(true);
      } catch (err) {
        setTodoFeedback(err instanceof Error ? err.message : 'Failed to add todo');
      } finally {
        setTodoSaving(false);
      }
    },
    [todoTitle, todoPriority, todoSaving, loadAll],
  );

  const handleToggleTodo = useCallback(
    async (item: TodoItem) => {
      if (todoBusyId) return;
      setTodoBusyId(item.id);
      setTodoFeedback(null);
      try {
        const res = await fetch(`/api/aletheia/todos/${encodeURIComponent(item.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ completed: !item.completed }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        await loadAll(true);
      } catch (err) {
        setTodoFeedback(err instanceof Error ? err.message : 'Failed to update todo');
      } finally {
        setTodoBusyId(null);
      }
    },
    [todoBusyId, loadAll],
  );

  const handleDeleteTodo = useCallback(
    async (id: string) => {
      if (todoBusyId) return;
      setTodoBusyId(id);
      setTodoFeedback(null);
      try {
        const res = await fetch(`/api/aletheia/todos/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        await loadAll(true);
      } catch (err) {
        setTodoFeedback(err instanceof Error ? err.message : 'Failed to delete todo');
      } finally {
        setTodoBusyId(null);
      }
    },
    [todoBusyId, loadAll],
  );

  const handleToggleDictation = useCallback(() => {
    if (dictating && speechRef.current) {
      speechRef.current.stop();
      speechRef.current = null;
      setDictating(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setJournalFeedback('Browser speech dictation unavailable — type or use Talk voice.');
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-NZ';
      rec.onresult = (ev) => {
        let added = '';
        for (let i = 0; i < ev.results.length; i += 1) {
          if (ev.results[i].isFinal) {
            added += (added ? ' ' : '') + ev.results[i][0].transcript.trim();
          }
        }
        if (added) {
          setJournalRawText((prev) => (prev.trim() ? `${prev.trim()} ${added}` : added));
        }
      };
      rec.onerror = () => {
        setDictating(false);
        speechRef.current = null;
      };
      rec.onend = () => {
        setDictating(false);
        speechRef.current = null;
      };
      speechRef.current = rec;
      setDictating(true);
      setJournalFeedback('Listening (en-NZ)...');
      rec.start();
    } catch {
      setDictating(false);
      setJournalFeedback('Could not start dictation.');
    }
  }, [dictating]);

  const handleSaveJournal = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const rawText = journalRawText.trim();
      if (!rawText || journalSaving) return;
      if (dictating && speechRef.current) {
        speechRef.current.stop();
        speechRef.current = null;
        setDictating(false);
      }
      setJournalSaving(true);
      setJournalFeedback('Structuring & saving to Obsidian...');
      try {
        const res = await fetch('/api/aletheia/journal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawText }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setJournalRawText('');
        setExpandedJournalId(data.entry?.id ?? null);
        setJournalFeedback(`Saved to ${data.entry?.vaultRelativePath || 'Journal'}`);
        await loadAll(true);
      } catch (err) {
        setJournalFeedback(err instanceof Error ? err.message : 'Failed to save journal entry');
      } finally {
        setJournalSaving(false);
      }
    },
    [journalRawText, journalSaving, dictating, loadAll],
  );

    const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) < 52 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    const idx = DECK_TABS.findIndex((t) => t.id === activeCard);
    if (dx < 0 && idx < DECK_TABS.length - 1) {
      setActiveCard(DECK_TABS[idx + 1].id);
    } else if (dx > 0 && idx > 0) {
      setActiveCard(DECK_TABS[idx - 1].id);
    }
  };

  // Derived metrics
  const budget = overview?.budget;
  const leases = overview?.leases;
  const dailySpent = budget?.dailySpentUsd ?? 0;
  const dailyCap = budget?.dailyCapUsd ?? 0;
  const spendPct = Math.min(100, Math.max(0, budget?.dailyUtilizationPct ?? (dailyCap > 0 ? (dailySpent / dailyCap) * 100 : 0)));
  const currentSecurity = (budget?.securityLevel as SecurityLevel | undefined) ?? 'L3_DEV';
  const dlqCount = budget?.dlqCount ?? 0;
  const durablePiOk = health?.durablePi === 'ok';
  const voiceGpuOk = health?.voiceGpu === 'ok';

  const activeTasks = tasks.filter((t) => t.status === 'in-progress' || t.status === 'review' || t.run?.status === 'running');
  const queuedTasks = tasks.filter((t) => t.status === 'backlog' || t.status === 'todo');
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const runningTasks = tasks.filter((t) => t.run?.status === 'running' || t.status === 'in-progress');

  const renderInfo = extractRenderStatus(videoStatus?.latestRenderReport?.data);
  const criticInfo = extractCriticScore(videoStatus?.latestCriticReport?.data);

  return (
    <div
      data-testid="mobile-hud-deck"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[#0b0c10] px-3 py-3 text-[#f1f5f9] sm:px-5 sm:py-4"
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        {/* Holographic HUD Deck Header */}
        <header className="relative overflow-hidden theia-holo-glass rounded-xl px-3.5 py-3">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#cbd5e1]/40 to-transparent"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="h-3.5 w-1 rounded-full bg-[#dc2626] shadow-[0_0_8px_rgba(220,38,38,0.75)]" />
                <h2 className="font-display text-[0.88rem] font-semibold tracking-[0.18em] text-[#f8fafc]">
                  {THEIA_WORDMARK} HUD
                </h2>
              </div>
              <p className="mt-0.5 truncate font-mono text-[0.62rem] tracking-[0.04em] text-[#cbd5e1]/60">
                {THEIA_ACRONYM}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenBriefings && pendingBriefingsCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenBriefings}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#dc2626]/65 bg-[#dc2626]/20 px-2 py-1 font-mono text-[0.68rem] font-semibold text-[#fca5a5] hover:bg-[#dc2626]/30"
                >
                  <Bell className="h-3 w-3 animate-pulse text-[#ef4444]" />
                  <span>{pendingBriefingsCount}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadAll(false)}
                disabled={refreshing}
                aria-label="Refresh HUD widgets"
                title={lastUpdated ? `Last updated ${new Date(lastUpdated).toLocaleTimeString()}` : 'Refresh'}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1] transition-colors hover:border-[#cbd5e1]/35 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-[var(--accent-hex,#22d3ee)]' : ''}`} />
              </button>
            </div>
          </div>

          {/* Pill Switcher */}
          <div
            role="tablist"
            aria-label="HUD Widget Deck"
            className="mt-3 grid grid-cols-5 gap-1 rounded-lg border border-[#cbd5e1]/15 bg-[#0b0c10] p-1"
          >
            {DECK_TABS.map(({ id, shortLabel, icon: Icon }) => {
              const active = activeCard === id;
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  data-testid={`hud-tab-${id}`}
                  onClick={() => setActiveCard(id)}
                  className={`flex cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[0.68rem] font-medium transition-all ${
                    active
                      ? 'bg-[#dc2626] text-white shadow-[0_0_12px_rgba(220,38,38,0.35)]'
                      : 'text-[#cbd5e1]/70 hover:bg-[#151822] hover:text-[#f8fafc]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{shortLabel}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-center font-mono text-[0.6rem] uppercase tracking-[0.14em] text-[#cbd5e1]/40 sm:hidden">
            Swipe left or right to switch cards
          </p>

          <PushAlertsButton />
        </header>

        {/* Voiceover Queue Quick-Launch HUD Card */}
        {onOpenVoiceovers && (
          <button
            type="button"
            onClick={onOpenVoiceovers}
            data-testid="hud-voiceover-queue-card"
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#cbd5e1]/15 bg-[#0f1117] px-3.5 py-2.5 text-left transition-colors hover:border-[#dc2626]/55 hover:bg-[#131620]"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#dc2626]/45 bg-[#dc2626]/15 text-[#fca5a5]">
                <Mic className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[0.8rem] font-semibold text-[#f8fafc]">Voiceover Queue</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[0.62rem] font-semibold ${
                      pendingVoiceoversCount > 0
                        ? 'bg-[#dc2626] text-white'
                        : 'bg-[#1e222d] text-[#cbd5e1]/75'
                    }`}
                  >
                    {pendingVoiceoversCount} pending
                  </span>
                </div>
                <p className="truncate text-[0.7rem] text-[#cbd5e1]/60">
                  Open teleprompter studio to batch-record voiceovers
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-md border border-[#dc2626]/45 bg-[#dc2626]/15 px-2.5 py-1 font-mono text-[0.68rem] font-semibold text-[#fca5a5]">
              Studio
            </span>
          </button>
        )}

        {/* CARD 1: SWARM & SPEND */}
        {activeCard === 'morning' && (
          <section className="space-y-3" aria-label="Morning Wake-Up Brief">
            <div className="rounded-lg border border-[#dc2626]/30 bg-[#121319] p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-[#fca5a5]">
                    <Sunrise className="h-3.5 w-3.5" />
                    <span>07:30 NZDT Morning Brief</span>
                  </div>
                  <h3 className="mt-1 text-[0.88rem] font-semibold text-[#f8fafc]">
                    {morningBrief?.synthesis.headline || 'No Morning Brief generated yet'}
                  </h3>
                  {morningBrief && (
                    <p className="mt-0.5 font-mono text-[0.62rem] text-[#cbd5e1]/60">
                      {morningBrief.dateLabel} · {morningBrief.synthesizedBy}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleRefreshMorningBrief}
                  disabled={morningRefreshing}
                  className="inline-flex items-center gap-1 rounded border border-[#dc2626]/40 bg-[#1c1015] px-2.5 py-1 font-mono text-[0.66rem] text-[#fca5a5] hover:bg-[#dc2626]/20 disabled:opacity-50"
                >
                  {morningRefreshing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  <span>Refresh</span>
                </button>
              </div>

              {morningFeedback && (
                <p className="mt-2 font-mono text-[0.66rem] text-[#cbd5e1]/80">{morningFeedback}</p>
              )}

              {morningBrief ? (
                <div className="mt-2.5 space-y-2.5">
                  <p className="text-[0.78rem] leading-relaxed text-[#e2e8f0]">
                    {morningBrief.synthesis.executiveSummary}
                  </p>

                  {morningBrief.synthesis.topPriorities.length > 0 && (
                    <div className="rounded border border-[#cbd5e1]/15 bg-[#0b0c10]/80 p-2.5">
                      <div className="font-mono text-[0.62rem] uppercase tracking-[0.12em] text-[#cbd5e1]/70">
                        Top Priorities
                      </div>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[0.74rem] text-[#e2e8f0]">
                        {morningBrief.synthesis.topPriorities.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 font-mono text-[0.66rem]">
                    <div className="rounded border theia-holo-card p-2">
                      <div className="text-[#cbd5e1]/60">Open To-Dos</div>
                      <div className="mt-0.5 text-[0.88rem] font-semibold text-[#f8fafc]">
                        {morningBrief.todos.openCount}
                      </div>
                    </div>
                    <div className="rounded border theia-holo-card p-2">
                      <div className="text-[#cbd5e1]/60">Tradie Pool</div>
                      <div className="mt-0.5 text-[0.88rem] font-semibold text-[#f8fafc]">
                        {morningBrief.tradieLeads.uncalledCount}
                      </div>
                    </div>
                    <div className="rounded border theia-holo-card p-2">
                      <div className="text-[#cbd5e1]/60">Dreams / SB</div>
                      <div className="mt-0.5 text-[0.88rem] font-semibold text-[#f8fafc]">
                        {morningBrief.opsQueue.pendingDreamConsolidationsCount} / {morningBrief.opsQueue.pendingStopBriefingsCount}
                      </div>
                    </div>
                  </div>

                  <p className="font-mono text-[0.66rem] text-[#cbd5e1]/75">
                    {morningBrief.synthesis.opsHealthLine}
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-[0.76rem] text-[#cbd5e1]/70">
                  Tap Refresh to generate today&apos;s Morning Brief on demand.
                </p>
              )}
            </div>

            {morningBrief && morningBrief.tradieLeads.topLeads.length > 0 && (
              <div className="rounded-lg border border-[#cbd5e1]/15 bg-[#121319] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-[#fca5a5]">
                    Top 5 NZ Tradies Leads
                  </span>
                  {morningBrief.isSunday && (
                    <span className="rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[0.58rem] text-amber-300">
                      SUNDAY PREP ONLY
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[0.72rem] text-[#cbd5e1]/75">
                  {morningBrief.synthesis.tradiesFocus}
                </p>
                <ul className="mt-2.5 space-y-2">
                  {morningBrief.tradieLeads.topLeads.map((lead) => (
                    <li
                      key={lead.id}
                      className="rounded border border-[#cbd5e1]/15 bg-[#0b0c10]/80 p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[0.8rem] font-semibold text-[#f8fafc]">
                            {lead.businessName}
                          </div>
                          <div className="font-mono text-[0.62rem] text-[#cbd5e1]/65">
                            {lead.trade} · {lead.suburb}
                          </div>
                        </div>
                        <span className="rounded border border-[#dc2626]/40 bg-[#dc2626]/15 px-1.5 py-0.5 font-mono text-[0.62rem] text-[#fca5a5]">
                          {lead.score}/100
                        </span>
                      </div>
                      {lead.phone && (
                        <a
                          href={`tel:${lead.phone.replace(/\s+/g, '')}`}
                          className="mt-1.5 inline-flex items-center gap-1 font-mono text-[0.7rem] text-emerald-300 hover:underline"
                        >
                          <Phone className="h-3 w-3" />
                          <span>{lead.phone}</span>
                          {lead.contactName ? ` (${lead.contactName})` : ''}
                        </a>
                      )}
                      <p className="mt-1 text-[0.71rem] text-[#cbd5e1]/80">{lead.painSignal}</p>
                      <p className="mt-1 rounded bg-[#151822] p-1.5 text-[0.7rem] italic text-[#e2e8f0]/90">
                        &ldquo;{lead.opener}&rdquo;
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {activeCard === 'swarm' && (
          <section
            data-testid="hud-card-swarm"
            className="flex flex-col gap-3 theia-holo-glass rounded-xl p-3.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2.5">
              <div className="flex items-center gap-2">
                <DollarSign className="h-4 w-4 text-[var(--accent-hex,#22d3ee)]" />
                <h3 className="text-[0.86rem] font-semibold tracking-wide text-[#f8fafc]">
                  Swarm & Spend
                </h3>
              </div>
              <span className="font-mono text-[0.68rem] text-[#cbd5e1]/70">
                {budget?.date || 'TODAY'}
              </span>
            </div>

            {/* Daily Spend Bar */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-[#cbd5e1]/70">
                  Daily OpenRouter Spend
                </span>
                <span
                  data-testid="hud-spend-readout"
                  className="font-mono text-[0.84rem] font-semibold tabular-nums text-[#f8fafc]"
                >
                  {formatUsd(dailySpent)}{' '}
                  <span className="text-[#cbd5e1]/55">/ {formatUsd(dailyCap)}</span>
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#1a1d27]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    budget?.capReached || spendPct >= 85
                      ? 'bg-[#dc2626] shadow-[0_0_10px_rgba(220,38,38,0.65)]'
                      : spendPct >= 60
                        ? 'bg-amber-400'
                        : 'bg-[#cbd5e1]'
                  }`}
                  style={{ width: `${Math.max(spendPct, dailySpent > 0 ? 3 : 0)}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between font-mono text-[0.66rem] text-[#cbd5e1]/60 tabular-nums">
                <span>{spendPct.toFixed(1)}% utilized</span>
                <span>{budget?.callCount ?? 0} calls</span>
              </div>
            </div>

            {/* Health Pills + DLQ Count */}
            <div className="grid grid-cols-3 gap-2">
              <div
                data-testid="hud-pill-durable-pi"
                className={`flex flex-col gap-1 rounded-lg border px-2.5 py-2 ${
                  durablePiOk
                    ? 'border-emerald-500/30 bg-emerald-500/10'
                    : 'border-[#dc2626]/45 bg-[#dc2626]/12'
                }`}
              >
                <span className="font-mono text-[0.6rem] uppercase tracking-wider text-[#cbd5e1]/70">
                  durable-pi
                </span>
                <span className={`flex items-center gap-1 font-mono text-[0.72rem] font-semibold ${durablePiOk ? 'text-emerald-300' : 'text-[#fca5a5]'}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${durablePiOk ? 'bg-emerald-400' : 'bg-[#ef4444]'}`} />
                  {durablePiOk ? 'ONLINE' : 'DOWN'}
                </span>
              </div>

              <div
                data-testid="hud-pill-voice-gpu"
                className={`flex flex-col gap-1 rounded-lg border px-2.5 py-2 ${
                  voiceGpuOk
                    ? 'border-emerald-500/30 bg-emerald-500/10'
                    : 'border-amber-500/40 bg-amber-500/10'
                }`}
              >
                <span className="font-mono text-[0.6rem] uppercase tracking-wider text-[#cbd5e1]/70">
                  voiceGpu
                </span>
                <span className={`flex items-center gap-1 font-mono text-[0.72rem] font-semibold ${voiceGpuOk ? 'text-emerald-300' : 'text-amber-300'}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${voiceGpuOk ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  {voiceGpuOk ? 'READY' : 'DEGRADED'}
                </span>
              </div>

              <div
                data-testid="hud-pill-dlq"
                className={`flex flex-col gap-1 rounded-lg border px-2.5 py-2 ${
                  dlqCount > 0
                    ? 'border-[#dc2626]/55 bg-[#dc2626]/15'
                    : 'border-[#cbd5e1]/15 bg-[#0b0c10]'
                }`}
              >
                <span className="font-mono text-[0.6rem] uppercase tracking-wider text-[#cbd5e1]/70">
                  DLQ
                </span>
                <span className={`font-mono text-[0.76rem] font-semibold tabular-nums ${dlqCount > 0 ? 'text-[#fca5a5]' : 'text-[#cbd5e1]'}`}>
                  {dlqCount} {dlqCount === 1 ? 'item' : 'items'}
                </span>
              </div>
            </div>

            {/* Runtime Security Toggle (L3_DEV / L4_PINNED / L5_NO_BASH) */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-[#cbd5e1]/75">
                  <Lock className="h-3.5 w-3.5 text-[var(--accent-hex,#22d3ee)]" />
                  <span>Runtime Security Level</span>
                </span>
                {updatingSecurity && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-hex,#22d3ee)]" />}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {SECURITY_MODES.map((opt) => {
                  const active = currentSecurity === opt.level;
                  return (
                    <button
                      key={opt.level}
                      type="button"
                      disabled={updatingSecurity}
                      data-testid={`hud-sec-${opt.level}`}
                      title={opt.hint}
                      onClick={() => void handleSetSecurity(opt.level)}
                      className={`cursor-pointer rounded-md border px-2 py-2 font-mono text-[0.68rem] font-semibold transition-all disabled:opacity-50 ${
                        active
                          ? 'border-[#dc2626] bg-[#dc2626] text-white shadow-[0_0_12px_rgba(220,38,38,0.35)]'
                          : 'border-[rgba(var(--accent-rgb,34,211,238),0.22)] bg-[#071020]/80 text-[#cbd5e1]/80 hover:border-[#cbd5e1]/35 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {securityFeedback && (
                <p className="mt-2 font-mono text-[0.66rem] text-[#cbd5e1]/75">{securityFeedback}</p>
              )}
            </div>

            {/* Active Writer Leases */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-[#cbd5e1]/75">
                  <Cpu className="h-3.5 w-3.5 text-[#cbd5e1]" />
                  <span>Active Writer Leases</span>
                </span>
                <span
                  data-testid="hud-leases-count"
                  className="font-mono text-[0.72rem] font-semibold tabular-nums text-[#f8fafc]"
                >
                  {leases?.activeCount ?? 0} / {leases?.maxConcurrentWriteEnabledChildren ?? 3}
                </span>
              </div>
              {leases && leases.leases.length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {leases.leases.map((lease) => (
                    <li
                      key={`${lease.ownerId}-${lease.cwd}`}
                      className="flex items-center justify-between gap-2 rounded border border-[rgba(var(--accent-rgb,34,211,238),0.16)] bg-[#071020]/75 px-2.5 py-1.5 text-[0.72rem]"
                    >
                      <span className="min-w-0 truncate font-medium text-[#f1f5f9]">
                        {lease.taskTitle || lease.ownerId}
                      </span>
                      <span className="shrink-0 font-mono text-[0.64rem] text-[#cbd5e1]/60">
                        {lease.cwd.split('/').slice(-2).join('/')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-[0.74rem] text-[#cbd5e1]/50">
                  No active CWD write locks held.
                </p>
              )}
            </div>
          </section>
        )}

        {/* CARD 2: KANBAN & QUICK DISPATCH */}
        {activeCard === 'kanban' && (
          <section
            data-testid="hud-card-kanban"
            className="flex flex-col gap-3 theia-holo-glass rounded-xl p-3.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2.5">
              <div className="flex items-center gap-2">
                <Kanban className="h-4 w-4 text-[var(--accent-hex,#22d3ee)]" />
                <h3 className="text-[0.86rem] font-semibold tracking-wide text-[#f8fafc]">
                  Kanban & Quick Dispatch
                </h3>
              </div>
              <span className="font-mono text-[0.68rem] text-[#cbd5e1]/65 tabular-nums">
                {tasks.length} total
              </span>
            </div>

            {/* Active / Queued / Done Counters */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-[#dc2626]/35 bg-[#dc2626]/10 px-3 py-2 text-center">
                <div className="font-mono text-[0.62rem] uppercase tracking-wider text-[#fca5a5]">
                  Active
                </div>
                <div className="mt-0.5 font-mono text-[1.1rem] font-semibold tabular-nums text-[#f8fafc]">
                  {activeTasks.length}
                </div>
              </div>
              <div className="rounded-lg border border-[#cbd5e1]/15 bg-[#0b0c10] px-3 py-2 text-center">
                <div className="font-mono text-[0.62rem] uppercase tracking-wider text-[#cbd5e1]/70">
                  Queued
                </div>
                <div className="mt-0.5 font-mono text-[1.1rem] font-semibold tabular-nums text-[#f8fafc]">
                  {queuedTasks.length}
                </div>
              </div>
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-center">
                <div className="font-mono text-[0.62rem] uppercase tracking-wider text-emerald-300">
                  Done
                </div>
                <div className="mt-0.5 font-mono text-[1.1rem] font-semibold tabular-nums text-[#f8fafc]">
                  {doneTasks.length}
                </div>
              </div>
            </div>

            {/* Inline Quick-Dispatch Form */}
            <form
              onSubmit={(e) => void handleQuickDispatch(e)}
              className="flex flex-col gap-2 rounded-lg border theia-holo-card p-3"
            >
              <div className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-[#cbd5e1]/75">
                Quick Dispatch
              </div>
              <input
                type="text"
                value={dispatchTitle}
                onChange={(e) => setDispatchTitle(e.target.value)}
                placeholder="Task title (e.g. Audit nightly vault sync)…"
                data-testid="hud-dispatch-title"
                className="w-full rounded-md border border-[rgba(var(--accent-rgb,34,211,238),0.22)] bg-[#071020]/80 px-2.5 py-2 text-[0.84rem] text-[#f8fafc] placeholder:text-[#cbd5e1]/40 focus:border-[#dc2626]/65 focus:outline-none"
              />
              <textarea
                rows={2}
                value={dispatchDesc}
                onChange={(e) => setDispatchDesc(e.target.value)}
                placeholder="Optional scope / acceptance criteria…"
                data-testid="hud-dispatch-desc"
                className="w-full resize-none rounded-md border border-[rgba(var(--accent-rgb,34,211,238),0.22)] bg-[#071020]/80 px-2.5 py-1.5 text-[0.78rem] text-[#f1f5f9] placeholder:text-[#cbd5e1]/40 focus:border-[#dc2626]/65 focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Priority"
                    value={dispatchPriority}
                    onChange={(e) => setDispatchPriority(e.target.value as TaskPriority)}
                    className="rounded-md border border-[rgba(var(--accent-rgb,34,211,238),0.22)] bg-[#071020]/80 px-2 py-1.5 font-mono text-[0.7rem] text-[#cbd5e1] focus:border-[#dc2626]/65 focus:outline-none"
                  >
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                    <option value="low">Low</option>
                  </select>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[0.74rem] text-[#cbd5e1]/80">
                    <input
                      type="checkbox"
                      checked={dispatchAutoRun}
                      onChange={(e) => setDispatchAutoRun(e.target.checked)}
                      className="accent-[#dc2626]"
                    />
                    <span>Auto-run</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={dispatching || !dispatchTitle.trim()}
                  data-testid="hud-dispatch-submit"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#dc2626] bg-[#dc2626] px-3 py-1.5 text-[0.76rem] font-semibold text-white transition-colors hover:bg-[#b91c1c] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {dispatching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : dispatchAutoRun ? (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span>{dispatchAutoRun ? 'Dispatch' : 'Queue'}</span>
                </button>
              </div>
              {dispatchFeedback && (
                <p className="font-mono text-[0.68rem] text-[#cbd5e1]/80">{dispatchFeedback}</p>
              )}
            </form>

            {/* Running Tasks with One-Tap Abort */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-[#cbd5e1]/75">
                  Running Tasks
                </span>
                <span className="font-mono text-[0.68rem] text-[#cbd5e1]/55 tabular-nums">
                  {runningTasks.length} active
                </span>
              </div>
              {runningTasks.length === 0 ? (
                <p className="text-[0.75rem] text-[#cbd5e1]/50">
                  No tasks currently executing.
                </p>
              ) : (
                <ul className="space-y-2">
                  {runningTasks.slice(0, 6).map((task) => (
                    <li
                      key={task.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[rgba(var(--accent-rgb,34,211,238),0.18)] bg-[#071020]/75 px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[0.8rem] font-medium text-[#f8fafc]">
                          {task.title}
                        </p>
                        <p className="font-mono text-[0.64rem] uppercase text-[#cbd5e1]/60">
                          {task.status} · {task.priority}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={abortingId === task.id}
                        data-testid={`hud-abort-${task.id}`}
                        onClick={() => void handleAbortTask(task.id)}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[#dc2626]/65 bg-[#dc2626]/20 px-2.5 py-1.5 font-mono text-[0.7rem] font-semibold text-[#fca5a5] transition-colors hover:bg-[#dc2626] hover:text-white disabled:opacity-50"
                      >
                        {abortingId === task.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Square className="h-3 w-3 fill-current" />
                        )}
                        <span>Abort</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {/* CARD 3: KURZGESAGT STUDIO */}
        {activeCard === 'studio' && (
          <section
            data-testid="hud-card-studio"
            className="flex flex-col gap-3 theia-holo-glass rounded-xl p-3.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2.5">
              <div className="flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[var(--accent-hex,#22d3ee)]" />
                <h3 className="text-[0.86rem] font-semibold tracking-wide text-[#f8fafc]">
                  Kurzgesagt Studio
                </h3>
              </div>
              <span
                data-testid="hud-studio-readiness"
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[0.66rem] font-semibold ${
                  videoStatus?.pipeline.ready
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#dc2626]/50 bg-[#dc2626]/15 text-[#fca5a5]'
                }`}
              >
                {videoStatus?.pipeline.ready ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <AlertTriangle className="h-3 w-3" />
                )}
                <span>{videoStatus?.pipeline.ready ? 'PIPELINE READY' : 'NOT READY'}</span>
              </span>
            </div>

            {/* Latest Render + Critic Score */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-lg border theia-holo-card p-3">
                <div className="font-mono text-[0.64rem] uppercase tracking-[0.1em] text-[#cbd5e1]/65">
                  Latest Render
                </div>
                <div
                  data-testid="hud-studio-render-status"
                  className="mt-1 font-mono text-[0.84rem] font-semibold text-[#f8fafc]"
                >
                  {renderInfo.statusText}
                </div>
                <div className="mt-0.5 truncate font-mono text-[0.66rem] text-[#cbd5e1]/60">
                  {renderInfo.detail ||
                    (videoStatus?.latestRenderReport
                      ? `${videoStatus.latestRenderReport.file} · ${formatRelativeTime(videoStatus.latestRenderReport.updatedAt)}`
                      : 'Awaiting first render')}
                </div>
              </div>

              <div className="rounded-lg border theia-holo-card p-3">
                <div className="font-mono text-[0.64rem] uppercase tracking-[0.1em] text-[#cbd5e1]/65">
                  Critic Score
                </div>
                <div
                  data-testid="hud-studio-critic-score"
                  className="mt-1 font-mono text-[0.84rem] font-semibold text-[#f8fafc]"
                >
                  {criticInfo.scoreText || (criticInfo.verdict ? criticInfo.verdict : 'No critic score yet')}
                </div>
                <div className="mt-0.5 truncate font-mono text-[0.66rem] text-[#cbd5e1]/60">
                  {videoStatus?.latestCriticReport
                    ? `${criticInfo.verdict ? `${criticInfo.verdict} · ` : ''}${formatRelativeTime(videoStatus.latestCriticReport.updatedAt)}`
                    : 'Critic loop idle'}
                </div>
              </div>
            </div>

            {/* Pipeline Readiness Chips */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.1em] text-[#cbd5e1]/70">
                Pipeline Modules
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Script', ok: videoStatus?.pipeline.generateScript },
                  { label: 'Audio', ok: videoStatus?.pipeline.buildAudio },
                  { label: 'Kokoro', ok: videoStatus?.pipeline.kokoroSynth },
                  { label: 'SFX', ok: videoStatus?.pipeline.soundDesign },
                  { label: 'Render', ok: videoStatus?.pipeline.render },
                  { label: 'Critic', ok: videoStatus?.pipeline.criticLoop },
                  { label: 'Remotion', ok: videoStatus?.pipeline.remotionConfig },
                ].map((stage) => (
                  <span
                    key={stage.label}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[0.66rem] ${
                      stage.ok
                        ? 'border-[#cbd5e1]/20 bg-[#141720] text-[#e2e8f0]'
                        : 'border-[#dc2626]/35 bg-[#190d11] text-[#fca5a5]/75'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${stage.ok ? 'bg-emerald-400' : 'bg-[#dc2626]'}`}
                    />
                    {stage.label}
                  </span>
                ))}
              </div>
            </div>

            {/* Recent Artifacts */}
            <div className="rounded-lg border theia-holo-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-mono text-[0.66rem] uppercase tracking-[0.1em] text-[#cbd5e1]/70">
                  <Film className="h-3.5 w-3.5 text-[#cbd5e1]" />
                  <span>Recent Output Artifacts</span>
                </span>
                <span className="font-mono text-[0.66rem] text-[#cbd5e1]/55 tabular-nums">
                  {videoStatus?.artifacts.length ?? 0} files
                </span>
              </div>
              {videoStatus && videoStatus.artifacts.length > 0 ? (
                <ul className="space-y-1.5">
                  {videoStatus.artifacts.slice(0, 5).map((art) => (
                    <li
                      key={art.path}
                      className="flex items-center justify-between gap-2 rounded border border-[rgba(var(--accent-rgb,34,211,238),0.16)] bg-[#071020]/75 px-2.5 py-1.5 font-mono text-[0.7rem]"
                    >
                      <span className="min-w-0 truncate text-[#e2e8f0]">{art.name}</span>
                      <span className="shrink-0 text-[#cbd5e1]/55">
                        {formatBytes(art.sizeBytes)} · {formatRelativeTime(art.updatedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[0.75rem] text-[#cbd5e1]/50">
                  No rendered artifacts in output directory yet.
                </p>
              )}
            </div>
          </section>
        )}

        {/* CARD 4: TO-DO LIST */}
        {activeCard === 'todos' && (
          <section
            data-testid="hud-card-todos"
            className="flex flex-col gap-3 theia-holo-glass rounded-xl p-3.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2.5">
              <div className="flex items-center gap-2">
                <ListTodo className="h-4 w-4 text-[var(--accent-hex,#22d3ee)]" />
                <h3 className="text-[0.86rem] font-semibold tracking-wide text-[#f8fafc]">
                  Shared To-Do List
                </h3>
              </div>
              <span className="font-mono text-[0.68rem] text-[#cbd5e1]/70 tabular-nums">
                {todos.filter((t) => !t.completed).length} open · {todos.length} total
              </span>
            </div>

            <form
              onSubmit={(e) => void handleAddTodo(e)}
              className="flex flex-col gap-2 rounded-lg border theia-holo-card p-3"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={todoTitle}
                  onChange={(e) => setTodoTitle(e.target.value)}
                  placeholder="Quick add to-do..."
                  data-testid="hud-todo-input"
                  className="min-w-0 flex-1 rounded-md border border-[#cbd5e1]/15 bg-[#12141c] px-2.5 py-1.5 text-[0.82rem] text-[#f8fafc] placeholder-[#cbd5e1]/40 focus:border-[#dc2626] focus:outline-none"
                />
                <select
                  value={todoPriority}
                  onChange={(e) => setTodoPriority(e.target.value as TodoPriority)}
                  aria-label="Priority"
                  className="rounded-md border border-[#cbd5e1]/15 bg-[#12141c] px-2 py-1.5 font-mono text-[0.72rem] uppercase text-[#cbd5e1] focus:border-[#dc2626] focus:outline-none"
                >
                  <option value="high">High</option>
                  <option value="medium">Med</option>
                  <option value="low">Low</option>
                </select>
                <button
                  type="submit"
                  disabled={todoSaving || !todoTitle.trim()}
                  data-testid="hud-todo-submit"
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[#dc2626] px-2.5 py-1.5 font-mono text-[0.72rem] font-semibold text-white transition-colors hover:bg-[#b91c1c] disabled:opacity-45"
                >
                  {todoSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  <span>Add</span>
                </button>
              </div>
              {todoFeedback && (
                <p className="font-mono text-[0.66rem] text-[#cbd5e1]/75">{todoFeedback}</p>
              )}
            </form>

            <div className="rounded-lg border theia-holo-card p-3">
              {todos.length === 0 ? (
                <p className="text-[0.76rem] text-[#cbd5e1]/50">
                  No to-dos yet. Add one above or ask Aletheia in Talk.
                </p>
              ) : (
                <ul className="space-y-2">
                  {todos.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[rgba(var(--accent-rgb,34,211,238),0.18)] bg-[#071020]/75 px-2.5 py-2"
                    >
                      <button
                        type="button"
                        disabled={todoBusyId === item.id}
                        onClick={() => void handleToggleTodo(item)}
                        aria-label={item.completed ? 'Mark incomplete' : 'Mark complete'}
                        className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors ${
                          item.completed
                            ? 'border-[var(--accent-hex,#22d3ee)] bg-[var(--accent-hex,#22d3ee)] text-slate-950'
                            : 'border-[#cbd5e1]/35 bg-[#0b0c10] text-transparent hover:border-[#dc2626]'
                        }`}
                      >
                        <Check className="h-3 w-3" />
                      </button>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-[0.8rem] font-medium ${
                            item.completed ? 'text-[#cbd5e1]/45 line-through' : 'text-[#f8fafc]'
                          }`}
                        >
                          {item.title}
                        </p>
                        {(item.dueDate || item.notes) && (
                          <p className="truncate font-mono text-[0.64rem] text-[#cbd5e1]/55">
                            {[item.dueDate ? `Due ${item.dueDate}` : null, item.notes].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[0.62rem] uppercase ${
                          item.priority === 'high'
                            ? 'border-[#dc2626]/60 bg-[#dc2626]/20 text-[#fca5a5]'
                            : item.priority === 'medium'
                              ? 'border-[#cbd5e1]/30 bg-[#cbd5e1]/10 text-[#cbd5e1]'
                              : 'border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1]/55'
                        }`}
                      >
                        {item.priority}
                      </span>
                      <button
                        type="button"
                        disabled={todoBusyId === item.id}
                        onClick={() => void handleDeleteTodo(item.id)}
                        aria-label="Delete todo"
                        className="shrink-0 cursor-pointer rounded p-1 text-[#cbd5e1]/45 transition-colors hover:bg-[#dc2626]/20 hover:text-[#fca5a5] disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {/* CARD 5: VOICE JOURNAL */}
        {activeCard === 'journal' && (
          <section
            data-testid="hud-card-journal"
            className="flex flex-col gap-3 theia-holo-glass rounded-xl p-3.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2.5">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[var(--accent-hex,#22d3ee)]" />
                <h3 className="text-[0.86rem] font-semibold tracking-wide text-[#f8fafc]">
                  Voice Journal
                </h3>
              </div>
              <span className="font-mono text-[0.66rem] text-[#cbd5e1]/65">
                Obsidian · Pacific/Auckland
              </span>
            </div>

            <form
              onSubmit={(e) => void handleSaveJournal(e)}
              className="flex flex-col gap-2 rounded-lg border theia-holo-card p-3"
            >
              <textarea
                rows={3}
                value={journalRawText}
                onChange={(e) => setJournalRawText(e.target.value)}
                placeholder="Dictate or jot down raw thoughts — DeepSeek V4.1 Flash structures & appends to ALETHEIORAMA/Journal/YYYY-MM-DD.md..."
                data-testid="hud-journal-input"
                className="w-full resize-none rounded-md border border-[#cbd5e1]/15 bg-[#12141c] px-2.5 py-2 text-[0.8rem] text-[#f8fafc] placeholder-[#cbd5e1]/40 focus:border-[#dc2626] focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleToggleDictation}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[0.7rem] font-medium transition-colors ${
                    dictating
                      ? 'border-[var(--accent-hex,#22d3ee)] bg-[rgba(var(--accent-rgb,34,211,238),0.22)] text-white'
                      : 'border-[#cbd5e1]/20 bg-[#12141c] text-[#cbd5e1] hover:border-[#cbd5e1]/45'
                  }`}
                >
                  {dictating ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                  <span>{dictating ? 'Stop Mic' : 'Dictate'}</span>
                </button>
                <button
                  type="submit"
                  disabled={journalSaving || !journalRawText.trim()}
                  data-testid="hud-journal-submit"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#dc2626] px-3 py-1.5 font-mono text-[0.72rem] font-semibold text-white transition-colors hover:bg-[#b91c1c] disabled:opacity-45"
                >
                  {journalSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  <span>{journalSaving ? 'Structuring...' : 'Log Entry'}</span>
                </button>
              </div>
              {journalFeedback && (
                <p className="font-mono text-[0.66rem] text-[#cbd5e1]/75">{journalFeedback}</p>
              )}
            </form>

            <div className="rounded-lg border theia-holo-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono text-[0.66rem] uppercase tracking-[0.1em] text-[#cbd5e1]/70">
                  Recent Entries
                </span>
                <span className="font-mono text-[0.66rem] text-[#cbd5e1]/55 tabular-nums">
                  {journalEntries.length} shown
                </span>
              </div>
              {journalEntries.length === 0 ? (
                <p className="text-[0.76rem] text-[#cbd5e1]/50">
                  No journal entries yet. Dictate above or say &quot;log a journal entry&quot; in Talk.
                </p>
              ) : (
                <ul className="space-y-2">
                  {journalEntries.map((entry) => {
                    const expanded = expandedJournalId === entry.id;
                    return (
                      <li
                        key={entry.id}
                        className="rounded-lg border border-[rgba(var(--accent-rgb,34,211,238),0.18)] bg-[#071020]/75 px-2.5 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedJournalId(expanded ? null : entry.id)}
                          className="flex w-full cursor-pointer items-start justify-between gap-2 text-left"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[0.8rem] font-semibold text-[#f8fafc]">
                              {entry.title}
                            </p>
                            <p className="mt-0.5 font-mono text-[0.64rem] text-[#cbd5e1]/60">
                              {entry.dateKey} · {entry.timeLabel}
                              {entry.mood ? ` · ${entry.mood}` : ''}
                            </p>
                          </div>
                          {expanded ? (
                            <ChevronUp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#cbd5e1]/60" />
                          ) : (
                            <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#cbd5e1]/60" />
                          )}
                        </button>
                        {expanded && (
                          <div className="mt-2 border-t border-[#cbd5e1]/10 pt-2 text-[0.76rem] leading-relaxed text-[#e2e8f0]">
                            <p className="whitespace-pre-wrap">{entry.content}</p>
                            {entry.actionItems.length > 0 && (
                              <div className="mt-2 rounded border border-[#dc2626]/30 bg-[#190d11]/60 p-2">
                                <div className="font-mono text-[0.62rem] uppercase tracking-[0.1em] text-[#fca5a5]">
                                  Action Items
                                </div>
                                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[0.72rem] text-[#cbd5e1]">
                                  {entry.actionItems.map((act, idx) => (
                                    <li key={idx}>{act}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {entry.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded border border-[#cbd5e1]/20 bg-[#0b0c10] px-1.5 py-0.5 font-mono text-[0.6rem] text-[#cbd5e1]/75"
                                >
                                  #{tag}
                                </span>
                              ))}
                              <span className="ml-auto font-mono text-[0.58rem] text-[#cbd5e1]/45">
                                {entry.vaultRelativePath}
                              </span>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
