'use client';

import { useEffect, useMemo, useState } from 'react';
import { useWorkbench } from '../WorkbenchContext';

interface ChangedFile {
  status: string;
  file: string;
}

interface ParsedFileDiff {
  header: string;
  file: string;
  lines: string[];
  adds: number;
  dels: number;
}

function parseUnifiedDiff(raw: string): ParsedFileDiff[] {
  if (!raw.trim()) return [];
  const chunks = raw.split(/^diff --git /m).filter(Boolean);
  return chunks.map((chunk) => {
    const lines = chunk.split(/\r?\n/);
    const first = lines[0] || '';
    const m = /b\/(.+)$/.exec(first);
    const file = m ? m[1].trim() : first.trim();
    let adds = 0;
    let dels = 0;
    for (const l of lines) {
      if (l.startsWith('+') && !l.startsWith('+++')) adds += 1;
      else if (l.startsWith('-') && !l.startsWith('---')) dels += 1;
    }
    return { header: `diff --git ${first}`, file, lines: lines.slice(1), adds, dels };
  });
}

export function DiffReviewTab({ initialTarget = 'local' }: { initialTarget?: 'local' | 'server' }) {
  const { openFile } = useWorkbench();
  const [target, setTarget] = useState<'local' | 'server'>(initialTarget);
  const [repo, setRepo] = useState<string>('');
  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [diffText, setDiffText] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  const loadDiff = async (tgt: 'local' | 'server') => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/workbench/git-diff?target=${tgt}`, { cache: 'no-store' });
      const data = (await res.json()) as {
        ok?: boolean;
        repo?: string;
        files?: ChangedFile[];
        diff?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Failed (${res.status})`);
        return;
      }
      setRepo(data.repo || '');
      setFiles(Array.isArray(data.files) ? data.files : []);
      setDiffText(data.diff || '');
      setSelectedFile(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load git diff');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDiff(target);
  }, [target]);

  const parsed = useMemo(() => parseUnifiedDiff(diffText), [diffText]);
  const visibleDiffs = useMemo(
    () => (selectedFile ? parsed.filter((d) => d.file === selectedFile) : parsed),
    [parsed, selectedFile],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-2">
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value as 'local' | 'server')}
            className="rounded border border-white/10 bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-neutral-200 outline-none"
          >
            <option value="local" className="bg-[#0b0f16]">Desktop HUD</option>
            <option value="server" className="bg-[#0b0f16]">Linux Spine</option>
          </select>
          <span className="truncate font-mono text-[11px] text-neutral-500">
            {files.length} changed {repo ? `· ${repo.split(/[\\/]/).pop()}` : ''}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void loadDiff(target)}
          className="cursor-pointer rounded border border-white/10 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-white/[0.06]"
        >
          Refresh
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside className="jv-scroll w-52 shrink-0 overflow-y-auto border-r border-white/10 p-2">
          <button
            type="button"
            onClick={() => setSelectedFile(null)}
            className={`mb-1 w-full cursor-pointer rounded px-2 py-1 text-left font-mono text-[11px] ${
              selectedFile === null ? 'bg-white/[0.08] text-white' : 'text-neutral-400 hover:bg-white/[0.04]'
            }`}
          >
            All changes ({files.length})
          </button>
          {files.map((f) => {
            const active = selectedFile === f.file;
            const stats = parsed.find((p) => p.file === f.file);
            return (
              <button
                key={f.file}
                type="button"
                onClick={() => setSelectedFile(f.file)}
                className={`flex w-full cursor-pointer items-center justify-between gap-1 rounded px-2 py-1 text-left font-mono text-[11px] ${
                  active ? 'bg-white/[0.08] text-white' : 'text-neutral-400 hover:bg-white/[0.04]'
                }`}
              >
                <span className="truncate">{f.file.split('/').pop()}</span>
                <span className="shrink-0 text-[10px]">
                  {stats ? (
                    <>
                      <span className="text-emerald-400">+{stats.adds}</span>{' '}
                      <span className="text-red-400">-{stats.dels}</span>
                    </>
                  ) : (
                    <span className="text-amber-400">{f.status}</span>
                  )}
                </span>
              </button>
            );
          })}
        </aside>

        <div className="jv-scroll min-w-0 flex-1 overflow-auto p-3 font-mono text-[11.5px] leading-[1.55]">
          {loading && <div className="text-neutral-400">Loading diff...</div>}
          {error && <div className="text-red-400">{error}</div>}
          {!loading && !error && visibleDiffs.length === 0 && (
            <div className="py-10 text-center text-neutral-500">Working tree has no unstaged diffs.</div>
          )}
          {!loading &&
            !error &&
            visibleDiffs.map((d) => (
              <div key={d.file} className="mb-4 overflow-hidden rounded-lg border border-white/10">
                <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const base = repo || (target === 'server' ? '/srv/aletheia/stack/theia-nerve' : 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev');
                      const sep = target === 'server' ? '/' : '\\';
                      openFile(`${base}${sep}${d.file.replace(/\//g, sep)}`, undefined, target);
                    }}
                    className="cursor-pointer truncate text-[11.5px] font-medium text-cyan-300 hover:underline"
                  >
                    {d.file}
                  </button>
                  <span className="shrink-0 text-[10.5px]">
                    <span className="text-emerald-400">+{d.adds}</span>{' '}
                    <span className="text-red-400">-{d.dels}</span>
                  </span>
                </div>
                <div className="overflow-x-auto bg-black/40 py-1">
                  {d.lines.map((line, i) => {
                    const isAdd = line.startsWith('+') && !line.startsWith('+++');
                    const isDel = line.startsWith('-') && !line.startsWith('---');
                    const isHunk = line.startsWith('@@');
                    return (
                      <div
                        key={i}
                        className={`whitespace-pre px-3 ${
                          isAdd
                            ? 'bg-emerald-500/12 text-emerald-200'
                            : isDel
                              ? 'bg-red-500/12 text-red-200'
                              : isHunk
                                ? 'bg-cyan-500/10 text-cyan-300'
                                : 'text-neutral-400'
                        }`}
                      >
                        {line || ' '}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
