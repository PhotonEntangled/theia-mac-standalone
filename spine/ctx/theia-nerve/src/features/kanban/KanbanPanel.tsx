import { useState, useCallback, useEffect, useRef } from 'react';
import { Bell } from 'lucide-react';
import type { KanbanTask } from './types';
import { useKanban } from './hooks/useKanban';
import { useProposals } from './hooks/useProposals';
import { KanbanHeader } from './KanbanHeader';
import { KanbanBoard } from './KanbanBoard';
import { CreateTaskDialog } from './CreateTaskDialog';
import { TaskDetailDrawer } from './TaskDetailDrawer';
import { AgentTeamPanel } from './AgentTeamPanel';
import { SelfEditPipelinePanel } from './SelfEditPipelinePanel';

interface KanbanPanelProps {
  /** If set, auto-open the drawer for this task ID on mount. */
  initialTaskId?: string | null;
  /** Called after the initial task drawer has been opened (to clear the ID). */
  onInitialTaskConsumed?: () => void;
  /** Number of pending consolidated Stop-Briefings awaiting Gate A decision. */
  pendingBriefingsCount?: number;
  /** Opens the Stop-Briefings drawer. */
  onOpenBriefings?: () => void;
}

/**
 * Main Kanban panel — replaces the placeholder from Wave 1.
 * Full board with header, columns, create dialog, and detail drawer.
 */
export function KanbanPanel({
  initialTaskId,
  onInitialTaskConsumed,
  pendingBriefingsCount = 0,
  onOpenBriefings,
}: KanbanPanelProps = {}) {
  const {
    tasks,
    loading,
    error,
    filters,
    setFilters,
    fetchTasks,
    createTask,
    updateTask,
    deleteTask,
    reorderTask,
    tasksByStatus,
    statusCounts,
    boardColumns,
    executeTask,
    approveTask,
    rejectTask,
    abortTask,
  } = useKanban();

  const {
    proposals,
    pendingCount: pendingProposalCount,
    approveProposal,
    rejectProposal,
  } = useProposals();

  const [createOpen, setCreateOpen] = useState(false);
  const [boardSubView, setBoardSubView] = useState<'board' | 'team' | 'self-edit'>('board');
  const [selectedTask, setSelectedTask] = useState<KanbanTask | null>(null);
  const consumedRef = useRef<string | null>(null);

  // Auto-open drawer for initialTaskId
  useEffect(() => {
    if (!initialTaskId || initialTaskId === consumedRef.current) return;
    const match = tasks.find((t) => t.id === initialTaskId);
    if (match) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional one-time sync from prop
      setSelectedTask(match);
      consumedRef.current = initialTaskId;
      onInitialTaskConsumed?.();
    }
  }, [initialTaskId, tasks, onInitialTaskConsumed]);

  /* ── Card click → open drawer ── */
  const handleCardClick = useCallback((task: KanbanTask) => {
    setSelectedTask(task);
  }, []);

  /* ── Close drawer ── */
  const handleCloseDrawer = useCallback(() => {
    setSelectedTask(null);
  }, []);

  /* ── Create handler ── */
  const handleCreate = useCallback(async (payload: Parameters<typeof createTask>[0]) => {
    await createTask(payload);
  }, [createTask]);

  /* ── Update handler (refreshes selected task) ── */
  const handleUpdate = useCallback(async (...args: Parameters<typeof updateTask>) => {
    const updated = await updateTask(...args);
    setSelectedTask(updated);
    return updated;
  }, [updateTask]);

  /* ── Delete handler ── */
  const handleDelete = useCallback(async (id: string) => {
    await deleteTask(id);
  }, [deleteTask]);

  /* ── Open create dialog ── */
  const openCreateDialog = useCallback(() => {
    setCreateOpen(true);
  }, []);

  return (
    <div className="nerve-room-plate flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Header with search, filters, the board in words, and New task */}
      <KanbanHeader
        filters={filters}
        onFiltersChange={setFilters}
        statusCounts={statusCounts}
        onCreateTask={openCreateDialog}
        proposals={proposals}
        pendingProposalCount={pendingProposalCount}
        onApproveProposal={async (id) => { await approveProposal(id); await fetchTasks(); }}
        onRejectProposal={async (id) => { await rejectProposal(id); }}
      />

      {pendingBriefingsCount > 0 && onOpenBriefings && (
        <div
          data-testid="board-briefings-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#dc2626]/35 bg-[#dc2626]/10 px-4 py-2 text-[0.78rem]"
        >
          <div className="flex min-w-0 items-center gap-2 text-[#fca5a5]">
            <Bell className="h-3.5 w-3.5 shrink-0 text-[#ef4444]" />
            <span className="truncate font-medium">
              {pendingBriefingsCount} Stop-Briefing{pendingBriefingsCount === 1 ? '' : 's'} awaiting Gate A decision
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenBriefings}
            className="shrink-0 cursor-pointer rounded-md border border-[#dc2626]/60 bg-[#dc2626] px-2.5 py-1 text-[0.74rem] font-semibold text-white transition-colors hover:bg-[#b91c1c]"
          >
            Review Briefings
          </button>
        </div>
      )}

      {/* Board / Agent Team Sub-View Switcher (IndyDevDan v3/v4 Team Visibility) */}
      <div className="flex shrink-0 items-center justify-between border-b border-cyan-500/20 bg-[#050b12] px-4 py-1.5">
        <div className="inline-flex rounded-lg border border-cyan-500/25 bg-[#07111c] p-0.5">
          <button
            type="button"
            data-testid="board-subview-board"
            onClick={() => setBoardSubView('board')}
            className={`cursor-pointer rounded-md px-3 py-1 font-mono text-[0.72rem] transition-colors ${
              boardSubView === 'board'
                ? 'border border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                : 'border border-transparent text-slate-400 hover:text-cyan-100'
            }`}
          >
            Kanban Board ({tasks.length})
          </button>
          <button
            type="button"
            data-testid="board-subview-team"
            onClick={() => setBoardSubView('team')}
            className={`cursor-pointer rounded-md px-3 py-1 font-mono text-[0.72rem] transition-colors ${
              boardSubView === 'team'
                ? 'border border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                : 'border border-transparent text-slate-400 hover:text-cyan-100'
            }`}
          >
            Agent Team &amp; Comms
          </button>
          <button
            type="button"
            data-testid="board-subview-self-edit"
            onClick={() => setBoardSubView('self-edit')}
            className={`cursor-pointer rounded-md px-3 py-1 font-mono text-[0.72rem] transition-colors ${
              boardSubView === 'self-edit'
                ? 'border border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                : 'border border-transparent text-slate-400 hover:text-cyan-100'
            }`}
          >
            Self-Edit Pipeline
          </button>
        </div>
        <span className="hidden sm:inline font-mono text-[0.68rem] text-slate-400">
          15 Specialists · Default-Deny · Gate A
        </span>
      </div>

      {/* Board body */}
      {boardSubView === 'team' ? (
        <AgentTeamPanel tasks={tasks} onSelectTask={handleCardClick} />
      ) : boardSubView === 'self-edit' ? (
        <SelfEditPipelinePanel />
      ) : (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <KanbanBoard
            tasksByStatus={tasksByStatus}
            onCardClick={handleCardClick}
            loading={loading}
            error={error}
            onRetry={() => fetchTasks()}
            hasAnyTasks={tasks.length > 0}
            onCreateTask={openCreateDialog}
            reorderTask={reorderTask}
            boardColumns={boardColumns}
          />
        </div>
      )}

      {/* Create Task Modal */}
      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={handleCreate}
      />

      {/* Task Detail Drawer */}
      <TaskDetailDrawer
        task={selectedTask}
        onClose={handleCloseDrawer}
        onUpdate={handleUpdate}
        onDelete={handleDelete}
        onExecute={executeTask}
        onApprove={approveTask}
        onReject={rejectTask}
        onAbort={abortTask}
      />
    </div>
  );
}
