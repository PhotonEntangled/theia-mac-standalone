'use client';

/**
 * Deterministic Code-Scanned THEIA Architecture Visualization.
 *
 * Renders live subsystem nodes, static import + service dependency edges,
 * git commit provenance, active Factory pods, and "Where does a new feature
 * slot in?" recipes to prevent scope creep and duplicate subsystems.
 */

import React, { useMemo, useState } from 'react';
import { sfx } from '../../lib/sfx';
import type {
  ArchitectureEdge,
  ArchitectureLayer,
  ArchitectureSubsystem,
  SlotInTemplate,
  SystemArchitectureSnapshot,
} from '../../lib/server/architectureScanner';

interface ArchitectureMapViewProps {
  snapshot: SystemArchitectureSnapshot | null;
  loading?: boolean;
  compact?: boolean;
  busyAction?: string | null;
  onRefresh: (force?: boolean) => void;
  onOpenBlueprint?: () => void;
  onDispatchScopedFeature?: (template: SlotInTemplate, customGoal?: string) => void;
}

const LAYER_ORDER: Array<{ id: ArchitectureLayer; label: string; short: string }> = [
  { id: 'interface', label: 'HUD & Interface', short: 'HUD' },
  { id: 'local-engine', label: 'Local Engines', short: 'LOCAL' },
  { id: 'spine', label: 'Spine Control Plane', short: 'SPINE' },
  { id: 'execution-storage', label: 'Execution & Storage', short: 'EXEC' },
];

function healthColor(health: ArchitectureSubsystem['health']): string {
  if (health === 'online') return 'var(--jv-ok)';
  if (health === 'degraded') return 'var(--jv-warn)';
  return 'var(--jv-bad)';
}

export function ArchitectureMapView({
  snapshot,
  loading = false,
  compact = false,
  busyAction = null,
  onRefresh,
  onOpenBlueprint,
  onDispatchScopedFeature,
}: ArchitectureMapViewProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<string>('factory-pods');
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [customNote, setCustomNote] = useState('');

  const subsystems = useMemo(() => snapshot?.subsystems ?? [], [snapshot]);
  const edges = useMemo(() => snapshot?.edges ?? [], [snapshot]);
  const slots = useMemo(() => snapshot?.slotInTemplates ?? [], [snapshot]);

  const byId = useMemo(() => new Map(subsystems.map((s) => [s.id, s])), [subsystems]);
  const activeSlot = useMemo(
    () => (selectedSlotId ? slots.find((t) => t.id === selectedSlotId) ?? null : null),
    [selectedSlotId, slots],
  );

  const focusedIds = useMemo(() => {
    if (activeSlot) return new Set(activeSlot.targetSubsystems);
    return new Set(selectedNodeId ? [selectedNodeId] : []);
  }, [activeSlot, selectedNodeId]);

  const upstreamIds = useMemo(() => {
    const set = new Set<string>();
    for (const id of focusedIds) {
      const sub = byId.get(id);
      for (const dep of sub?.dependsOn ?? []) set.add(dep);
    }
    return set;
  }, [focusedIds, byId]);

  const downstreamIds = useMemo(() => {
    const set = new Set<string>();
    for (const e of edges) {
      if (focusedIds.has(e.to)) set.add(e.from);
    }
    return set;
  }, [edges, focusedIds]);

  const inspectedNode = useMemo(() => {
    if (activeSlot && activeSlot.targetSubsystems[0]) {
      return byId.get(activeSlot.targetSubsystems[0]) ?? subsystems[0] ?? null;
    }
    return byId.get(selectedNodeId) ?? subsystems[0] ?? null;
  }, [activeSlot, byId, selectedNodeId, subsystems]);

  // 4-column SVG coordinates for Blueprint mode
  const layout = useMemo(() => {
    const colX: Record<ArchitectureLayer, number> = {
      interface: 16,
      'local-engine': 196,
      spine: 376,
      'execution-storage': 556,
    };
    const nodeW = 158;
    const nodeH = 68;
    const positions = new Map<string, { x: number; y: number }>();

    for (const layerMeta of LAYER_ORDER) {
      const colNodes = subsystems.filter((s) => s.layer === layerMeta.id);
      colNodes.forEach((n, idx) => {
        positions.set(n.id, {
          x: colX[layerMeta.id],
          y: 38 + idx * 88,
        });
      });
    }
    const maxPerCol = Math.max(1, ...LAYER_ORDER.map((l) => subsystems.filter((s) => s.layer === l.id).length));
    const svgHeight = Math.max(290, 48 + maxPerCol * 88);
    return { positions, nodeW, nodeH, svgWidth: 730, svgHeight, colX };
  }, [subsystems]);

  if (!snapshot) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-6 text-center text-[11.5px] text-[var(--jv-faint)]">
        <p>{loading ? 'Scanning codebase & git history…' : 'Architecture snapshot not loaded yet.'}</p>
        <button type="button" className="jv-btn sm" onClick={() => onRefresh(true)}>
          Scan Codebase
        </button>
      </div>
    );
  }

  if (compact) {
    return (
      <div className="min-w-0 max-w-full space-y-2 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-1.5 px-0.5">
          <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-[var(--jv-faint)]">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: snapshot.spineOnline ? 'var(--jv-ok)' : 'var(--jv-warn)' }}
            />
            <span className="truncate">
              CODE-SCANNED · {subsystems.length} NODES · {edges.length} EDGES
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              className="jv-btn sm"
              disabled={loading}
              onClick={() => { sfx('click_sfx', 0.35); onRefresh(true); }}
            >
              {loading ? '…' : 'Rescan'}
            </button>
            {onOpenBlueprint && (
              <button
                type="button"
                className="jv-btn sm"
                onClick={() => { sfx('click_sfx', 0.4); onOpenBlueprint(); }}
              >
                Blueprint
              </button>
            )}
          </div>
        </div>

        {/* Feature Slot-In selector */}
        <div className="rounded-lg border border-white/10 bg-black/30 p-2">
          <p className="mb-1.5 font-mono text-[9.5px] uppercase tracking-wider text-[var(--jv-faint)]">
            Where does a new feature slot in?
          </p>
          <div className="flex flex-wrap gap-1">
            {slots.map((slot) => {
              const active = selectedSlotId === slot.id;
              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => {
                    sfx('click_sfx', 0.35);
                    setSelectedSlotId(active ? null : slot.id);
                  }}
                  className="rounded px-1.5 py-0.5 font-mono text-[9.5px] transition"
                  style={{
                    background: active ? 'rgba(var(--accent-rgb), 0.24)' : 'rgba(255,255,255,0.05)',
                    color: active ? 'rgb(var(--accent-rgb))' : 'var(--jv-mist)',
                    border: `1px solid ${active ? 'rgba(var(--accent-rgb), 0.45)' : 'rgba(255,255,255,0.08)'}`,
                  }}
                >
                  {slot.label}
                </button>
              );
            })}
          </div>
          {activeSlot && (
            <div className="mt-2 space-y-1 border-t border-white/10 pt-1.5 text-[10.5px]">
              <p className="text-[var(--jv-mist)]">{activeSlot.summary}</p>
              <div className="flex flex-wrap gap-1 font-mono text-[9.5px] text-cyan-200/90">
                {activeSlot.exactFiles.map((f) => (
                  <span key={f} className="rounded bg-cyan-500/10 px-1 py-0.5">{f}</span>
                ))}
              </div>
              {onDispatchScopedFeature && (
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => onDispatchScopedFeature(activeSlot)}
                    className="rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9.5px] text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    {busyAction === `slot:${activeSlot.id}` ? 'Dispatching…' : `Dispatch Scoped (${activeSlot.podMode})`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact layer-grouped subsystem cards */}
        <div className="space-y-2">
          {LAYER_ORDER.map((layerMeta) => {
            const layerSubs = subsystems.filter((s) => s.layer === layerMeta.id);
            if (layerSubs.length === 0) return null;
            return (
              <div key={layerMeta.id} className="space-y-1">
                <div className="flex items-center justify-between px-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--jv-faint)]">
                  <span>{layerMeta.label}</span>
                  <span>{layerSubs.length}</span>
                </div>
                {layerSubs.map((sub) => {
                  const isTarget = focusedIds.has(sub.id);
                  const isDep = upstreamIds.has(sub.id);
                  const latestCommit = sub.recentCommits[0];
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        sfx('click_sfx', 0.3);
                        setSelectedSlotId(null);
                        setSelectedNodeId(sub.id);
                      }}
                      className="w-full min-w-0 overflow-hidden rounded-lg border px-2.5 py-1.5 text-left transition hover:border-white/25"
                      style={{
                        background: isTarget ? 'rgba(var(--accent-rgb), 0.14)' : 'rgba(0,0,0,0.28)',
                        borderColor: isTarget
                          ? 'rgba(var(--accent-rgb), 0.5)'
                          : isDep
                            ? 'rgba(34,211,238,0.35)'
                            : 'rgba(255,255,255,0.1)',
                      }}
                    >
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: healthColor(sub.health) }} />
                          <span className="truncate font-medium text-[11px] text-[var(--jv-ink)]">{sub.name}</span>
                        </div>
                        <span className="shrink-0 rounded bg-white/5 px-1 font-mono text-[9px] text-[var(--jv-faint)]">
                          {sub.host.toUpperCase()} · {sub.fileCount}f
                        </span>
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[9.5px] text-[var(--jv-faint)]">
                        {latestCommit ? (
                          <span className="block min-w-0 flex-1 truncate text-cyan-200/80">
                            #{latestCommit.hash} {latestCommit.subject}
                          </span>
                        ) : (
                          <span className="truncate">{sub.dependsOn.length} deps</span>
                        )}
                        {sub.activePods.length > 0 && (
                          <span className="shrink-0 rounded bg-amber-500/20 px-1 text-[9px] text-amber-200">
                            {sub.activePods.length} live pod
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Inline quick inspector for selected node */}
        {inspectedNode && (
          <div className="min-w-0 rounded-lg border border-cyan-400/25 bg-black/35 p-2 text-[10.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[10px] font-semibold text-cyan-200">
                {inspectedNode.name}
              </span>
              {onOpenBlueprint && (
                <button
                  type="button"
                  className="shrink-0 rounded border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[9px] text-cyan-200 hover:bg-cyan-500/20"
                  onClick={() => { sfx('click_sfx', 0.4); onOpenBlueprint(); }}
                >
                  Open Full Blueprint
                </button>
              )}
            </div>
            <p className="mt-1 text-[10px] text-[var(--jv-mist)]">{inspectedNode.summary}</p>
            {inspectedNode.plugInPoints.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1 font-mono text-[9px] text-cyan-200/85">
                {inspectedNode.plugInPoints.slice(0, 3).map((pt) => (
                  <span key={pt} className="max-w-full truncate rounded bg-cyan-500/10 px-1 py-0.5">{pt}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Full-screen Blueprint Mode
  return (
    <div className="space-y-4 text-[12px]">
      {/* Top Bar: Slot-in Feature Recipes */}
      <div className="rounded-xl border border-white/10 bg-black/30 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--jv-faint)]">
              FEATURE SLOT-IN PLANNER (PREVENTS SCOPE CREEP &amp; DUPLICATE SYSTEMS)
            </p>
            <p className="text-[11px] text-[var(--jv-mist)]">
              Select what you want to build to highlight the exact subsystems, plug-in files, and upstream/downstream coupling.
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span className="rounded bg-white/5 px-2 py-0.5 text-[var(--jv-faint)]">
              {snapshot.architectureDocExists ? 'ARCHITECTURE.md synced' : 'ARCHITECTURE.md missing'}
            </span>
            <button
              type="button"
              className="jv-btn sm"
              disabled={loading}
              onClick={() => { sfx('click_sfx', 0.35); onRefresh(true); }}
            >
              {loading ? 'Scanning…' : 'Rescan Codebase'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {slots.map((slot) => {
            const active = selectedSlotId === slot.id;
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => {
                  sfx('click_sfx', 0.35);
                  setSelectedSlotId(active ? null : slot.id);
                }}
                className="rounded-md px-2.5 py-1 font-mono text-[10.5px] transition"
                style={{
                  background: active ? 'rgba(var(--accent-rgb), 0.25)' : 'rgba(255,255,255,0.06)',
                  color: active ? 'rgb(var(--accent-rgb))' : 'var(--jv-mist)',
                  border: `1px solid ${active ? 'rgba(var(--accent-rgb), 0.55)' : 'rgba(255,255,255,0.1)'}`,
                }}
              >
                {slot.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Split: 4-Column SVG Graph + Deterministic Inspector */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.45fr_1fr]">
        {/* Left: Interactive SVG Dependency Graph */}
        <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/35 p-3">
          <div className="mb-2 flex items-center justify-between font-mono text-[10px] text-[var(--jv-faint)]">
            <span>DEPENDENCY TOPOLOGY ({subsystems.length} SUBSYSTEMS · {edges.length} EDGES)</span>
            <span className="flex items-center gap-3">
              <span className="text-emerald-300">■ Selected</span>
              <span className="text-cyan-300">■ Depends On</span>
              <span className="text-amber-300">■ Used By</span>
            </span>
          </div>

          <svg
            viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
            className="w-full min-w-[660px]"
            role="img"
            aria-label="THEIA Deterministic System Architecture Graph"
          >
            <defs>
              <marker id="arch-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(148,163,184,0.5)" />
              </marker>
              <marker id="arch-arrow-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(34,211,238,0.9)" />
              </marker>
            </defs>

            {/* Column headers */}
            {LAYER_ORDER.map((l) => (
              <text
                key={l.id}
                x={layout.colX[l.id] + layout.nodeW / 2}
                y={18}
                textAnchor="middle"
                fill="rgba(148,163,184,0.75)"
                fontSize="10"
                fontFamily="monospace"
              >
                {l.label.toUpperCase()}
              </text>
            ))}

            {/* Dependency Edges */}
            {edges.map((edge: ArchitectureEdge) => {
              const p1 = layout.positions.get(edge.from);
              const p2 = layout.positions.get(edge.to);
              if (!p1 || !p2) return null;
              const x1 = p1.x + layout.nodeW / 2;
              const y1 = p1.y + layout.nodeH / 2;
              const x2 = p2.x + layout.nodeW / 2;
              const y2 = p2.y + layout.nodeH / 2;
              const highlighted = focusedIds.has(edge.from) || focusedIds.has(edge.to);
              const dx = Math.abs(x2 - x1) * 0.45;
              const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
              return (
                <path
                  key={`${edge.from}->${edge.to}`}
                  d={pathD}
                  fill="none"
                  stroke={highlighted ? 'rgba(34,211,238,0.8)' : 'rgba(148,163,184,0.2)'}
                  strokeWidth={highlighted ? 1.8 : 1}
                  strokeDasharray={edge.kind === 'service' ? '4 3' : undefined}
                  markerEnd={highlighted ? 'url(#arch-arrow-hi)' : 'url(#arch-arrow)'}
                />
              );
            })}

            {/* Subsystem Nodes */}
            {subsystems.map((sub) => {
              const pos = layout.positions.get(sub.id);
              if (!pos) return null;
              const isFocus = focusedIds.has(sub.id);
              const isUp = upstreamIds.has(sub.id);
              const isDown = downstreamIds.has(sub.id);
              const dimmed = focusedIds.size > 0 && !isFocus && !isUp && !isDown;
              const stroke = isFocus
                ? 'rgba(52,211,153,0.95)'
                : isUp
                  ? 'rgba(34,211,238,0.8)'
                  : isDown
                    ? 'rgba(251,191,36,0.8)'
                    : 'rgba(255,255,255,0.16)';
              const fill = isFocus
                ? 'rgba(16,185,129,0.16)'
                : 'rgba(10,16,28,0.92)';

              return (
                <g
                  key={sub.id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  style={{ cursor: 'pointer', opacity: dimmed ? 0.45 : 1 }}
                  onClick={() => {
                    sfx('click_sfx', 0.35);
                    setSelectedSlotId(null);
                    setSelectedNodeId(sub.id);
                  }}
                >
                  <rect
                    width={layout.nodeW}
                    height={layout.nodeH}
                    rx={8}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={isFocus ? 2 : 1.2}
                  />
                  <circle
                    cx={12}
                    cy={16}
                    r={3.5}
                    fill={sub.health === 'online' ? '#34d399' : sub.health === 'degraded' ? '#fbbf24' : '#f87171'}
                  />
                  <text x={22} y={19} fill="#f1f5f9" fontSize="10.5" fontWeight="600" fontFamily="sans-serif">
                    {sub.name.length > 20 ? `${sub.name.slice(0, 19)}…` : sub.name}
                  </text>
                  <text x={12} y={36} fill="rgba(148,163,184,0.9)" fontSize="9" fontFamily="monospace">
                    {sub.host.toUpperCase()} · {sub.fileCount} files{sub.headCommit ? ` · #${sub.headCommit}` : ''}
                  </text>
                  <text x={12} y={53} fill="rgba(103,232,249,0.85)" fontSize="8.8" fontFamily="monospace">
                    {sub.recentCommits[0]
                      ? `${sub.recentCommits[0].subject.slice(0, 23)}${sub.recentCommits[0].subject.length > 23 ? '…' : ''}`
                      : `${sub.dependsOn.length} deps`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Right: Code-Grounded Inspector */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-black/35 p-3.5">
          {activeSlot ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase text-emerald-300">SLOT-IN RECIPE · {activeSlot.podMode}</span>
                <button
                  type="button"
                  className="font-mono text-[10px] text-[var(--jv-faint)] hover:text-white"
                  onClick={() => setSelectedSlotId(null)}
                >
                  Clear
                </button>
              </div>
              <h3 className="text-[15px] font-semibold text-white">{activeSlot.label}</h3>
              <p className="text-[11.5px] text-[var(--jv-mist)]">{activeSlot.summary}</p>
              <div>
                <p className="mb-1 font-mono text-[9.5px] uppercase text-[var(--jv-faint)]">Exact Plug-In Files</p>
                <div className="space-y-1 font-mono text-[10.5px] text-cyan-200">
                  {activeSlot.exactFiles.map((f) => (
                    <div key={f} className="rounded bg-cyan-500/10 px-2 py-1">{f}</div>
                  ))}
                </div>
              </div>
              {onDispatchScopedFeature && (
                <div className="space-y-1.5 border-t border-white/10 pt-2">
                  <input
                    type="text"
                    value={customNote}
                    onChange={(e) => setCustomNote(e.target.value)}
                    placeholder="Optional feature detail to append to scoped pod goal…"
                    className="w-full rounded border border-white/15 bg-black/40 px-2.5 py-1.5 text-[11px] text-white placeholder:text-[var(--jv-faint)]"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => {
                      const fullGoal = customNote.trim()
                        ? `${activeSlot.goalTemplate}\n\nOperator detail: ${customNote.trim()}`
                        : activeSlot.goalTemplate;
                      onDispatchScopedFeature(activeSlot, fullGoal);
                    }}
                    className="w-full rounded border border-emerald-400/45 bg-emerald-500/20 px-3 py-1.5 font-mono text-[10.5px] font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
                  >
                    {busyAction === `slot:${activeSlot.id}` ? 'Dispatching Scoped Pod…' : `Dispatch Scoped ${activeSlot.podMode} Pod`}
                  </button>
                </div>
              )}
            </div>
          ) : inspectedNode ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase text-[var(--jv-faint)]">
                  {inspectedNode.host} · {inspectedNode.layer}
                </span>
                <span className="jv-pill text-[9.5px]">{inspectedNode.health}</span>
              </div>
              <h3 className="text-[15px] font-semibold text-white">{inspectedNode.name}</h3>
              <p className="text-[11.5px] text-[var(--jv-mist)]">{inspectedNode.summary}</p>

              {inspectedNode.meta && typeof inspectedNode.meta.totalDirectorNotes === 'number' && (
                <div className="rounded border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-1.5 font-mono text-[10.5px] text-cyan-200">
                  Director Notes: {String(inspectedNode.meta.openDirectorNotes)} open / {String(inspectedNode.meta.totalDirectorNotes)} total
                </div>
              )}

              <div>
                <p className="mb-1 font-mono text-[9.5px] uppercase text-[var(--jv-faint)]">Plug-In Entry Points</p>
                <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                  {inspectedNode.plugInPoints.map((p) => (
                    <span key={p} className="rounded bg-white/5 px-1.5 py-0.5 text-cyan-200">{p}</span>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-1 font-mono text-[9.5px] uppercase text-[var(--jv-faint)]">Verified Key Files</p>
                <div className="space-y-0.5 font-mono text-[10px]">
                  {inspectedNode.keyFiles.map((kf) => (
                    <div key={kf.path} className="flex items-center justify-between gap-2 rounded bg-black/30 px-2 py-0.5">
                      <span className="truncate text-[var(--jv-mist)]">{kf.path}</span>
                      <span className={kf.exists ? 'text-emerald-300' : 'text-red-300'}>
                        {kf.exists ? 'OK' : 'MISSING'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-1 font-mono text-[9.5px] uppercase text-[var(--jv-faint)]">
                  Recent Git Commits {inspectedNode.dirtyCount > 0 ? `(${inspectedNode.dirtyCount} dirty)` : ''}
                </p>
                {inspectedNode.recentCommits.length === 0 ? (
                  <p className="font-mono text-[10px] text-[var(--jv-faint)]">No git history available.</p>
                ) : (
                  <div className="space-y-1 font-mono text-[10px]">
                    {inspectedNode.recentCommits.map((c) => (
                      <div key={c.hash} className="rounded bg-white/5 px-2 py-1">
                        <span className="text-cyan-300">#{c.hash}</span>{' '}
                        <span className="text-[var(--jv-faint)]">{c.date}</span>{' '}
                        <span className="text-[var(--jv-ink)]">{c.subject}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {inspectedNode.activePods.length > 0 && (
                <div>
                  <p className="mb-1 font-mono text-[9.5px] uppercase text-[var(--jv-faint)]">Active Factory Pods</p>
                  <div className="space-y-1 font-mono text-[10px]">
                    {inspectedNode.activePods.map((pod) => (
                      <div key={pod.podId} className="rounded border border-amber-400/25 bg-amber-500/10 px-2 py-1 text-amber-200">
                        [{pod.status}] {pod.title}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
