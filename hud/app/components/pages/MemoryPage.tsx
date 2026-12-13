'use client';

/**
 * Memory: everything Jarvis keeps.
 *
 * Two things live here. Files are whatever was dropped on him, of any type,
 * whether or not a card for them is out on the dashboard. Facts are the short
 * things he has been told to remember. Both can be searched, changed and
 * removed here, and files can be added by dropping them anywhere on the page.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { KindGlyph, MemoryPicture } from '../MemoryFileCard';
import { ObsidianVaultTab } from './ObsidianVaultTab';
import { sfx } from '@/app/lib/sfx';
import { notify } from '@/app/lib/notify';
import { getMemoryAccountId } from '@/app/lib/functions';
import { takeDropped } from '@/app/lib/dropFiles';
import {
  addMemoryFiles, createMemoryText, fileUrl, formatBytes, KIND_LABEL, listMemoryFiles, patchMemoryFile, readMemoryFile, readWholeText, removeMemoryFiles,
  MEMORY_FILES_CHANGED, type MemoryContents, type MemoryFile, type MemoryFileKind,
} from '@/app/lib/memoryFiles';

interface Fact { id: string; text: string; category: string; importance: number; createdAt: string; lastUsedAt: string; useCount: number }

type Filter = 'all' | 'images' | 'documents' | 'text' | 'media' | 'other';
const FILTERS: { id: Filter; label: string; kinds: MemoryFileKind[] | null }[] = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'images', label: 'Images', kinds: ['image'] },
  { id: 'documents', label: 'Documents', kinds: ['pdf', 'document'] },
  { id: 'text', label: 'Text', kinds: ['text'] },
  { id: 'media', label: 'Media', kinds: ['audio', 'video'] },
  { id: 'other', label: 'Other', kinds: ['model', 'archive', 'other'] },
];
type Sort = 'recent' | 'name' | 'size';
const CATEGORIES = ['identity', 'preference', 'home', 'hardware', 'project', 'routine', 'contact', 'general'];

const when = (iso: string) => {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};

async function memoryCall<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/memory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId: getMemoryAccountId(), ...body }),
  });
  const data = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Memory could not be reached.');
  return data;
}

export function MemoryPage({ onNavigateHome }: { onNavigateHome: () => void }) {
  const [tab, setTab] = useState<'vault' | 'files' | 'facts'>('vault');
  const [files, setFiles] = useState<MemoryFile[] | null>(null);
  const [bytes, setBytes] = useState(0);
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('recent');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const loadFiles = useCallback(async () => {
    try {
      const data = await listMemoryFiles();
      setFiles(data.files);
      setBytes(data.totalBytes);
    } catch {
      setFiles([]);
    }
  }, []);

  const loadFacts = useCallback(async () => {
    try {
      const data = await memoryCall<{ entries?: Fact[] }>({ action: 'list' });
      setFacts((data.entries ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    } catch {
      setFacts([]);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
    void loadFacts();
    // A card clicked on the home screen opens here on its file.
    try {
      const want = sessionStorage.getItem('jarvis_memory_open');
      if (want) {
        sessionStorage.removeItem('jarvis_memory_open');
        setOpenId(want);
      }
    } catch { /* nothing to open */ }
    window.addEventListener(MEMORY_FILES_CHANGED, loadFiles);
    window.addEventListener('jarvis:memory-changed', loadFacts);
    return () => {
      window.removeEventListener(MEMORY_FILES_CHANGED, loadFiles);
      window.removeEventListener('jarvis:memory-changed', loadFacts);
    };
  }, [loadFiles, loadFacts]);

  const shown = useMemo(() => {
    const kinds = FILTERS.find((f) => f.id === filter)?.kinds;
    const q = query.trim().toLowerCase();
    const list = (files ?? []).filter((f) => (!kinds || kinds.includes(f.kind)) && (!q || `${f.name} ${f.note}`.toLowerCase().includes(q)));
    if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'size') list.sort((a, b) => b.size - a.size);
    else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }, [files, filter, query, sort]);

  const open = files?.find((f) => f.id === openId) ?? null;
  const pickedShown = shown.filter((f) => picked.has(f.id));

  const add = async (list: File[]) => {
    if (!list.length) return;
    setBusy(true);
    try {
      const result = await addMemoryFiles(list);
      if (result.files.length) sfx('select_confirm', 0.6);
      if (result.refused.length) {
        notify(
          result.refused.length === 1 ? 'One file was not kept' : `${result.refused.length} files were not kept`,
          result.refused.map((r) => `${r.name}: ${r.reason}`).join('\n').slice(0, 400),
          'warn',
        );
      }
    } catch (e) {
      notify('Those could not be kept', e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    const names = (files ?? []).filter((f) => ids.includes(f.id)).map((f) => f.name);
    const label = ids.length === 1 ? `"${names[0]}"` : `${ids.length} files`;
    if (!window.confirm(`Remove ${label} from Jarvis's memory? This cannot be undone.`)) return;
    try {
      await removeMemoryFiles(ids);
      sfx('app_close', 0.5);
      setPicked(new Set());
      if (openId && ids.includes(openId)) setOpenId(null);
    } catch (e) {
      notify('Could not remove', e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const setDashboard = async (ids: string[], on: boolean) => {
    try {
      await Promise.all(ids.map((id) => patchMemoryFile(id, on ? { onDashboard: true } : { onDashboard: false, pos: null }, true)));
      window.dispatchEvent(new CustomEvent(MEMORY_FILES_CHANGED));
      sfx('select', 0.5);
    } catch (e) {
      notify('Could not change that', e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const toggle = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const newNote = async () => {
    // Made at once and opened; it is named in the panel that opens.
    try {
      const file = await createMemoryText('Note.md', '');
      setOpenId(file.id);
    } catch (e) {
      notify('Could not make that', e instanceof Error ? e.message : String(e), 'error');
    }
  };

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ opacity: 0, scale: 1.02, filter: 'blur(14px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.98, filter: 'blur(14px)' }}
      transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        setDropping(false);
        setTab('files');
        // Asked for during the drop; a folder is read and packed into a zip afterwards.
        const taking = takeDropped(e.dataTransfer);
        void taking.then(({ files, notes }) => {
          if (notes.length) notify('Folder kept as a zip', notes.join('\n').slice(0, 400), 'info', 9000);
          return add(files);
        });
      }}
    >
      <PageHeader
        title="Memory"
        subtitle="The files and facts Jarvis keeps"
        onNavigateHome={onNavigateHome}
        right={
          <span className="jv-pill">
            <span className="jv-dot" style={{ background: 'rgb(var(--accent-rgb))' }} />
            {files ? `${files.length} file${files.length === 1 ? '' : 's'} · ${formatBytes(bytes)}` : 'Reading…'}
            {facts ? ` · ${facts.length} fact${facts.length === 1 ? '' : 's'}` : ''}
          </span>
        }
      />

      <div className="flex min-h-0 flex-1">
        <div className="jv-scroll min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1240px] px-6 py-6">
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <div className="jv-seg">
                <button type="button" aria-pressed={tab === 'vault'} onClick={() => { setTab('vault'); setOpenId(null); sfx('switch_interface', 0.4); }}>Vault (Obsidian)</button>
                <button type="button" aria-pressed={tab === 'files'} onClick={() => { setTab('files'); sfx('switch_interface', 0.4); }}>Files</button>
                <button type="button" aria-pressed={tab === 'facts'} onClick={() => { setTab('facts'); setOpenId(null); sfx('switch_interface', 0.4); }}>Facts</button>
              </div>
              <input
                className="jv-input"
                style={{ maxWidth: 300 }}
                placeholder={tab === 'vault' ? 'Search Obsidian vault (qmd)' : tab === 'files' ? 'Search files' : 'Search facts'}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {tab === 'files' && (
                <>
                  <div className="jv-seg">
                    {FILTERS.map((f) => (
                      <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
                    ))}
                  </div>
                  <div className="ml-auto flex items-center gap-2">
                    <select
                      className="jv-input"
                      style={{ width: 'auto', height: 36 }}
                      value={sort}
                      onChange={(e) => setSort(e.target.value as Sort)}
                      aria-label="Sort files"
                    >
                      <option value="recent">Newest first</option>
                      <option value="name">By name</option>
                      <option value="size">Largest first</option>
                    </select>
                    <button type="button" className="jv-btn" onClick={newNote}>New note</button>
                    <button type="button" className="jv-btn" disabled={busy} onClick={() => input.current?.click()}>
                      {busy ? 'Adding…' : 'Add files'}
                    </button>
                    <input
                      ref={input}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        void add(Array.from(e.target.files ?? []));
                        e.target.value = '';
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            {tab === 'files' && (
              <>
                <AnimatePresence initial={false}>
                  {pickedShown.length > 0 && (
                    <motion.div
                      className="jv-glass mb-4 flex flex-wrap items-center gap-3 px-4 py-2.5"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                    >
                      <span className="jv-readout" style={{ color: 'var(--jv-ink)' }}>{pickedShown.length} selected</span>
                      <button type="button" className="jv-btn" onClick={() => setDashboard(pickedShown.map((f) => f.id), true)}>Show on dashboard</button>
                      <button type="button" className="jv-btn" onClick={() => setDashboard(pickedShown.map((f) => f.id), false)}>Take off dashboard</button>
                      <button type="button" className="jv-btn" style={{ color: '#fca5a5' }} onClick={() => remove(pickedShown.map((f) => f.id))}>Remove</button>
                      <button type="button" className="ml-auto text-xs underline-offset-2 hover:underline" style={{ color: 'var(--jv-mist)' }} onClick={() => setPicked(new Set())}>Clear selection</button>
                      <button type="button" className="text-xs underline-offset-2 hover:underline" style={{ color: 'var(--jv-mist)' }} onClick={() => setPicked(new Set(shown.map((f) => f.id)))}>Select all {shown.length}</button>
                    </motion.div>
                  )}
                </AnimatePresence>

                {files === null ? (
                  <p className="jv-readout py-16 text-center">Reading memory…</p>
                ) : files.length === 0 ? (
                  <EmptyFiles onAdd={() => input.current?.click()} />
                ) : shown.length === 0 ? (
                  <p className="py-16 text-center text-sm" style={{ color: 'var(--jv-mist)' }}>Nothing in memory matches that.</p>
                ) : (
                  <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(176px, 1fr))' }}>
                    {shown.map((f) => (
                      <FileTile
                        key={f.id}
                        file={f}
                        picked={picked.has(f.id)}
                        open={openId === f.id}
                        onPick={() => toggle(f.id)}
                        onOpen={() => { setOpenId(f.id); sfx('select', 0.4); }}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {tab === 'vault' && <ObsidianVaultTab query={query} />}
            {tab === 'facts' && <Facts facts={facts} query={query} reload={loadFacts} />}
          </div>
        </div>

        <AnimatePresence>
          {tab === 'files' && open && (
            <FileDetail
              key={open.id}
              file={open}
              onClose={() => setOpenId(null)}
              onRemove={() => remove([open.id])}
              onDashboard={(on) => setDashboard([open.id], on)}
            />
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {dropping && (
          <motion.div
            className="pointer-events-none absolute inset-0 z-20 grid place-items-center"
            style={{ background: 'rgba(2,5,11,0.72)', backdropFilter: 'blur(4px)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className="jv-glass-strong px-12 py-9 text-center"
              initial={{ scale: 0.92 }}
              animate={{ scale: 1 }}
              style={{ boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.9), 0 0 60px rgba(var(--accent-rgb),0.35)' }}
            >
              <div className="jv-title text-xl font-semibold uppercase tracking-[0.28em]" style={{ color: '#fff', textShadow: '0 0 18px rgba(var(--accent-rgb),0.9)' }}>Keep in memory</div>
              <div className="mt-2 text-sm" style={{ color: 'var(--jv-mist)' }}>Let go to give these to Jarvis.</div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function EmptyFiles({ onAdd }: { onAdd: () => void }) {
  return (
    <section className="jv-glass mx-auto mt-6 max-w-[620px] px-8 py-10 text-center">
      <div className="mx-auto mb-4 grid h-14 w-14 place-items-center" style={{ color: 'rgb(var(--accent-rgb))' }}>
        <KindGlyph kind="other" size={44} />
      </div>
      <h2 className="jv-title text-lg font-semibold" style={{ color: 'var(--jv-ink)' }}>Nothing in memory yet</h2>
      <p className="mx-auto mt-2 max-w-[440px] text-sm leading-relaxed" style={{ color: 'var(--jv-mist)' }}>
        Drop any file here, or onto Jarvis on the home screen. Drop it on the core to keep it in memory only, or anywhere else to put a card on the dashboard as well.
        Jarvis can read and change text files, and look at pictures, whenever you ask.
      </p>
      <button type="button" className="jv-btn mt-5" onClick={onAdd}>Add files</button>
    </section>
  );
}

function FileTile({ file, picked, open, onPick, onOpen }: { file: MemoryFile; picked: boolean; open: boolean; onPick: () => void; onOpen: () => void }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      className="group relative"
    >
      <button
        type="button"
        onClick={onOpen}
        className="block w-full overflow-hidden text-left"
        style={{
          background: open ? 'rgba(var(--accent-rgb),0.14)' : 'var(--jv-fill)',
          boxShadow: `inset 0 0 0 1px rgba(var(--accent-rgb), ${open || picked ? 0.9 : 0.2})`,
          clipPath: 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)',
          transition: 'box-shadow .15s, background .15s',
        }}
      >
        <div className="grid h-[118px] place-items-center overflow-hidden bg-black/40" style={{ color: 'rgba(var(--accent-rgb),0.85)' }}>
          {file.kind === 'image' ? (
            <MemoryPicture file={file} lazy glyph={42} className="h-full w-full object-cover" />
          ) : (
            <KindGlyph kind={file.kind} size={42} />
          )}
        </div>
        <div className="px-3 py-2">
          <div className="truncate text-[13px] font-medium" style={{ color: 'var(--jv-ink)' }} title={file.name}>{file.name}</div>
          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--jv-faint)' }}>
            <span className="truncate">{KIND_LABEL[file.kind]} · {formatBytes(file.size)}</span>
            <span className="shrink-0">{when(file.updatedAt)}</span>
          </div>
        </div>
      </button>

      <label
        className={`absolute left-2 top-2 grid h-5 w-5 cursor-pointer place-items-center transition-opacity ${picked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
        style={{ background: picked ? 'rgb(var(--accent-rgb))' : 'rgba(2,5,11,0.8)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.9)' }}
        title="Select"
      >
        <input type="checkbox" className="sr-only" checked={picked} onChange={onPick} aria-label={`Select ${file.name}`} />
        {picked && <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="#02050b" strokeWidth="2"><path d="M2.5 6.5l2.500 2.500 4.500-5.500" /></svg>}
      </label>
      {file.onDashboard && (
        <span
          className="pointer-events-none absolute right-2 top-2 px-1.5 py-0.5 font-mono uppercase"
          style={{ fontSize: 9, letterSpacing: '0.12em', color: 'var(--jv-ink)', background: 'rgba(2,5,11,0.82)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.6)' }}
        >
          On dashboard
        </span>
      )}
    </motion.div>
  );
}

function FileDetail({ file, onClose, onRemove, onDashboard }: { file: MemoryFile; onClose: () => void; onRemove: () => void; onDashboard: (on: boolean) => void }) {
  const [name, setName] = useState(file.name);
  const [note, setNote] = useState(file.note);
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [tooLong, setTooLong] = useState(false);
  const [saving, setSaving] = useState(false);
  // What Jarvis gets when he reads this file: the words taken out of it, or the facts about it.
  const [reads, setReads] = useState<MemoryContents | null>(null);

  useEffect(() => { setName(file.name); setNote(file.note); }, [file.name, file.note]);

  useEffect(() => {
    let alive = true;
    setReads(null);
    setText(null);
    setTooLong(false);
    if (file.kind === 'image') return;
    readMemoryFile(file.id, { max: 20_000 })
      .then(async (r) => {
        if (!alive) return;
        setReads(r);
        if (!r.editable) return;
        // Text is edited whole. Past this size the editor would crawl, so it is shown but not edited here.
        if (r.chars > 600_000) { setText(r.text); setSaved(r.text); setTooLong(true); return; }
        const whole = await readWholeText(file.id);
        if (!alive) return;
        setText(whole);
        setSaved(whole);
      })
      .catch(() => { if (alive) setReads(null); });
    return () => { alive = false; };
    // Reloaded when Jarvis changes the file while it is open here.
  }, [file.id, file.kind, file.updatedAt]);

  const editable = reads?.editable === true;

  const commit = async (patch: { name?: string; note?: string; text?: string }) => {
    setSaving(true);
    try {
      await patchMemoryFile(file.id, patch);
      if (typeof patch.text === 'string') setSaved(patch.text);
      sfx('select_confirm', 0.4);
    } catch (e) {
      notify('Could not save', e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const dirty = text !== null && text !== saved;

  return (
    <motion.aside
      className="jv-glass-strong jv-scroll relative z-10 flex w-[440px] shrink-0 flex-col overflow-y-auto"
      style={{ borderLeft: '1px solid rgba(var(--accent-rgb),0.3)' }}
      initial={{ x: 60, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 60, opacity: 0 }}
      transition={{ duration: 0.22 }}
    >
      <div className="flex items-center gap-2 px-5 pt-4">
        <p className="jv-readout flex-1">{KIND_LABEL[file.kind]} · {formatBytes(file.size)} · added {when(file.addedAt)}</p>
        <button type="button" className="jv-icon-btn" onClick={onClose} title="Close" aria-label="Close">
          <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
        </button>
      </div>

      <div className="px-5 pt-3">
        {file.kind === 'image' && (
          <MemoryPicture file={file} className="max-h-[300px] w-full bg-black/50 object-contain" />
        )}
        {file.kind === 'pdf' && <iframe src={fileUrl(file.id)} title={file.name} className="h-[360px] w-full bg-black/50" />}
        {file.kind === 'audio' && <audio src={fileUrl(file.id)} controls className="w-full" />}
        {file.kind === 'video' && <video src={fileUrl(file.id)} controls className="max-h-[300px] w-full bg-black" />}
        {editable && (
          <>
            <textarea
              className="jv-scroll block h-[320px] w-full resize-y bg-black/45 p-3 font-mono outline-none"
              style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--jv-ink)', boxShadow: `inset 0 0 0 1px rgba(var(--accent-rgb), ${dirty ? 0.8 : 0.25})` }}
              value={text ?? ''}
              placeholder={text === null ? 'Reading…' : 'Empty. Type here, or ask Jarvis to write it.'}
              readOnly={text === null || tooLong}
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="mt-2 flex items-center gap-3">
              <button type="button" className="jv-btn" disabled={!dirty || saving || tooLong} style={{ opacity: dirty && !tooLong ? 1 : 0.45 }} onClick={() => text !== null && commit({ text })}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              {dirty && <button type="button" className="text-xs hover:underline" style={{ color: 'var(--jv-mist)' }} onClick={() => setText(saved)}>Discard</button>}
              {tooLong && <span className="text-xs" style={{ color: 'var(--jv-faint)' }}>Too long to edit here; only the start is shown.</span>}
            </div>
          </>
        )}
        {!['image', 'pdf', 'audio', 'video'].includes(file.kind) && !editable && !reads?.text.trim() && (
          <div className="grid h-[150px] place-items-center bg-black/40" style={{ color: 'rgba(var(--accent-rgb),0.85)' }}>
            <KindGlyph kind={file.kind} size={56} />
          </div>
        )}
        {reads && !editable && (
          <div className={file.kind === 'pdf' || file.kind === 'audio' || file.kind === 'video' || reads.text.trim() ? 'mt-3' : 'mt-2'}>
            <p className="jv-readout mb-1.5">
              What Jarvis reads{reads.format ? ` · ${reads.format}` : ''}
              {reads.text.trim() ? ` · ${reads.totalLines.toLocaleString()} line${reads.totalLines === 1 ? '' : 's'}` : ''}
            </p>
            {reads.note && <p className="mb-2 text-xs leading-relaxed" style={{ color: 'var(--jv-mist)' }}>{reads.note}</p>}
            {reads.text.trim() ? (
              <pre
                className="jv-scroll m-0 overflow-auto bg-black/45 p-3 font-mono"
                style={{
                  maxHeight: 280, fontSize: 11.5, lineHeight: 1.5, color: 'var(--jv-mist)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.2)', tabSize: 14,
                  // A table keeps its columns and scrolls sideways; prose wraps.
                  ...(/workbook|spreadsheet|table/i.test(reads.format) ? { whiteSpace: 'pre' as const } : { whiteSpace: 'pre-wrap' as const, overflowWrap: 'anywhere' as const }),
                }}
              >
                {reads.text}
                {reads.truncated ? '\n…' : ''}
              </pre>
            ) : null}
          </div>
        )}
      </div>

      {/* Room at the bottom so the last controls can be scrolled clear of Jarvis in the corner. */}
      <div className="space-y-4 px-5 pb-44 pt-5">
        <label className="block">
          <span className="jv-readout mb-1.5 block">Name</span>
          <input
            className="jv-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name.trim() !== file.name) void commit({ name: name.trim() }); else setName(file.name); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
        </label>
        <label className="block">
          <span className="jv-readout mb-1.5 block">What this is</span>
          <textarea
            className="jv-input"
            style={{ height: 66, padding: '9px 14px', resize: 'vertical' }}
            value={note}
            maxLength={500}
            placeholder="A line Jarvis reads with the file's name, so he knows when it matters."
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => { if (note !== file.note) void commit({ note }); }}
          />
        </label>

        <div className="jv-group jv-row">
          <div className="min-w-0 flex-1">
            <span className="jv-row-title block">On the dashboard</span>
            <span className="jv-row-desc block">Shows a card on the home screen. Jarvis keeps the file either way.</span>
          </div>
          <button type="button" className="jv-toggle" role="switch" aria-checked={file.onDashboard} onClick={() => onDashboard(!file.onDashboard)} />
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <a className="jv-btn" href={fileUrl(file.id, true)} download={file.name}>Download</a>
          <button type="button" className="jv-btn" style={{ color: '#fca5a5' }} onClick={onRemove}>Remove from memory</button>
        </div>
      </div>
    </motion.aside>
  );
}

function Facts({ facts, query, reload }: { facts: Fact[] | null; query: string; reload: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState('general');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const q = query.trim().toLowerCase();
  const shown = (facts ?? []).filter((f) => !q || `${f.text} ${f.category}`.toLowerCase().includes(q));
  const groups = useMemo(() => {
    const map = new Map<string, Fact[]>();
    for (const f of shown) map.set(f.category, [...(map.get(f.category) ?? []), f]);
    return [...map.entries()].sort((a, b) => CATEGORIES.indexOf(a[0]) - CATEGORIES.indexOf(b[0]));
    // shown is derived from facts and q on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, q]);

  const run = async (body: Record<string, unknown>) => {
    try {
      await memoryCall(body);
      window.dispatchEvent(new CustomEvent('jarvis:memory-changed'));
      await reload();
    } catch (e) {
      notify('Memory could not be changed', e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const addFact = async () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    await run({ action: 'remember', text: t, category });
    sfx('select_confirm', 0.5);
  };

  const saveEdit = async (fact: Fact) => {
    const t = draft.trim();
    setEditing(null);
    if (!t || t === fact.text) return;
    // The store has no "change": the old line goes and the new one takes its place.
    await memoryCall({ action: 'forget', id: fact.id }).catch(() => {});
    await run({ action: 'remember', text: t, category: fact.category, importance: fact.importance });
  };

  return (
    <div className="mx-auto max-w-[860px]">
      <section className="jv-glass mb-6 px-5 py-4">
        <p className="jv-readout mb-2">Tell Jarvis something to remember</p>
        <div className="flex flex-wrap gap-2">
          <input
            className="jv-input min-w-[240px] flex-1"
            placeholder="The workshop printer is called Atlas."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void addFact(); }}
          />
          <select className="jv-input" style={{ width: 'auto' }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kind of fact">
            {CATEGORIES.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}
          </select>
          <button type="button" className="jv-btn" disabled={!text.trim()} onClick={addFact}>Remember</button>
        </div>
      </section>

      {facts === null ? (
        <p className="jv-readout py-12 text-center">Reading memory…</p>
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-sm" style={{ color: 'var(--jv-mist)' }}>
          {facts.length ? 'No facts match that.' : 'Jarvis has not been told to remember anything yet. Say "remember that…" during a call, or add a fact above.'}
        </p>
      ) : (
        groups.map(([cat, list]) => (
          <section key={cat} className="mb-6">
            <h3 className="jv-section-title">{cat}</h3>
            <div className="jv-group">
              {list.map((f) => (
                <div key={f.id} className="jv-row items-start">
                  <div className="min-w-0 flex-1">
                    {editing === f.id ? (
                      <input
                        autoFocus
                        className="jv-input"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => void saveEdit(f)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          if (e.key === 'Escape') setEditing(null);
                        }}
                      />
                    ) : (
                      <span className="jv-row-title block">{f.text}</span>
                    )}
                    <span className="jv-row-desc block">Added {when(f.createdAt)}{f.useCount ? ` · used ${f.useCount} time${f.useCount === 1 ? '' : 's'}` : ''}</span>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button type="button" className="jv-icon-btn" title="Change" aria-label="Change this fact" onClick={() => { setEditing(f.id); setDraft(f.text); }}>
                      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M2.500 13.500l.600-3L10.500 3l2.500 2.500-7.500 7.500z" /></svg>
                    </button>
                    <button
                      type="button"
                      className="jv-icon-btn"
                      title="Forget"
                      aria-label="Forget this fact"
                      onClick={() => { if (window.confirm('Forget this?')) void run({ action: 'forget', id: f.id }); }}
                    >
                      <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
