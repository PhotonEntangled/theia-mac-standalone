/**
 * SourcePickerModal — Quick Source Switcher for THEIA Reader
 *  - Upload PDF or Markdown paper -> /api/aletheia/reader/upload
 *  - Open previously uploaded paper -> /api/aletheia/reader/files
 *  - Extract web article URL -> /api/aletheia/reader/article?url=...
 *  - Open Obsidian note (ALETHEIORAMA, read-only) -> /api/aletheia/vault/list + /api/aletheia/reader/vault?path=...
 */

import { useEffect, useRef, useState } from 'react';
import { BookMarked, FileText, Globe, Search, Upload, X } from 'lucide-react';
import type { ReaderStoredFile } from './types';

interface VaultListItem {
  title: string;
  path: string;
  folder: string;
  size: number;
}

export interface SourcePickerModalProps {
  open: boolean;
  onClose: () => void;
  onOpenStoredFile: (file: ReaderStoredFile) => void;
  onOpenArticleUrl: (url: string) => void;
  onOpenVaultNote: (relPath: string, title?: string) => void;
}

type PickerTab = 'papers' | 'article' | 'vault';

export function SourcePickerModal({
  open,
  onClose,
  onOpenStoredFile,
  onOpenArticleUrl,
  onOpenVaultNote,
}: SourcePickerModalProps) {
  const [tab, setTab] = useState<PickerTab>('papers');
  const [files, setFiles] = useState<ReaderStoredFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [articleUrl, setArticleUrl] = useState('');

  const [vaultQuery, setVaultQuery] = useState('');
  const [vaultNotes, setVaultNotes] = useState<VaultListItem[]>([]);
  const [loadingVault, setLoadingVault] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (tab === 'papers') {
      setLoadingFiles(true);
      fetch('/api/aletheia/reader/files')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok && Array.isArray(d.files)) setFiles(d.files);
        })
        .catch(() => {})
        .finally(() => setLoadingFiles(false));
    }
  }, [open, tab]);

  useEffect(() => {
    if (!open || tab !== 'vault') return;
    const timer = window.setTimeout(() => {
      setLoadingVault(true);
      fetch(`/api/aletheia/vault/list?q=${encodeURIComponent(vaultQuery)}&limit=40`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok && Array.isArray(d.notes)) setVaultNotes(d.notes);
        })
        .catch(() => {})
        .finally(() => setLoadingVault(false));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, tab, vaultQuery]);

  if (!open) return null;

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/aletheia/reader/upload', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data.file) {
        throw new Error(data?.error || 'Upload failed');
      }
      const stored = data.file as ReaderStoredFile;
      setFiles((prev) => [stored, ...prev.filter((f) => f.id !== stored.id)]);
      onOpenStoredFile(stored);
      onClose();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleArticleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = articleUrl.trim();
    if (!cleaned) return;
    onOpenArticleUrl(cleaned);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Open Reader Source"
        className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#cbd5e1]/18 bg-[#0b0c10] text-[#f1f5f9] shadow-2xl"
      >
        <div className="h-[2px] w-full bg-gradient-to-r from-[#dc2626] via-[#dc2626]/50 to-transparent" />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#cbd5e1]/12 px-4 py-3">
          <h2 className="text-[0.95rem] font-semibold tracking-tight text-[#f8fafc]">
            Open Reading Source
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close source picker"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#94a3b8] hover:bg-[#161922] hover:text-[#f8fafc]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[#cbd5e1]/10 bg-[#101218] p-1.5">
          {(
            [
              { id: 'papers', label: 'Upload / Papers', icon: FileText },
              { id: 'article', label: 'Web Article', icon: Globe },
              { id: 'vault', label: 'Obsidian Vault', icon: BookMarked },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.78rem] font-medium transition-colors ${
                tab === id
                  ? 'bg-[#dc2626] text-white'
                  : 'text-[#cbd5e1]/75 hover:bg-[#161922] hover:text-[#f8fafc]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === 'papers' && (
            <div className="space-y-4">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#cbd5e1]/25 bg-[#12141a] px-4 py-6 text-center transition-colors hover:border-[#dc2626]/65 hover:bg-[#161116]"
              >
                <Upload className="h-5 w-5 text-[#dc2626]" />
                <div className="text-[0.84rem] font-medium text-[#f1f5f9]">
                  {uploading ? 'Uploading…' : 'Upload PDF or Markdown paper'}
                </div>
                <div className="text-[0.72rem] text-[#94a3b8]">
                  Supports .pdf, .md, .markdown, .txt (up to 50 MB)
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain"
                  className="hidden"
                  onChange={(e) => void handleFileSelected(e.target.files?.[0])}
                />
              </div>

              {uploadError && (
                <div className="rounded-lg border border-[#dc2626]/45 bg-[#1d0e12] px-3 py-2 text-[0.78rem] text-[#fca5a5]">
                  {uploadError}
                </div>
              )}

              <div>
                <div className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.12em] text-[#64748b]">
                  Saved Papers ({files.length})
                </div>
                {loadingFiles ? (
                  <p className="text-[0.8rem] text-[#94a3b8]">Loading library…</p>
                ) : files.length === 0 ? (
                  <p className="text-[0.8rem] text-[#64748b]">
                    No uploaded papers yet. Drop a PDF or Markdown file above to start.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {files.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          onOpenStoredFile(f);
                          onClose();
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-[#cbd5e1]/12 bg-[#12141a] px-3 py-2.5 text-left transition-colors hover:border-[#dc2626]/50 hover:bg-[#171922]"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[0.84rem] font-medium text-[#f1f5f9]">
                            {f.title}
                          </div>
                          <div className="truncate font-mono text-[0.68rem] text-[#94a3b8]">
                            {f.kind.toUpperCase()} · {(f.sizeBytes / 1024).toFixed(0)} KB · {f.originalName}
                          </div>
                        </div>
                        <span className="shrink-0 rounded border border-[#cbd5e1]/15 px-2 py-0.5 text-[0.68rem] text-[#cbd5e1]">
                          Open
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'article' && (
            <form onSubmit={handleArticleSubmit} className="space-y-3">
              <label className="block text-[0.8rem] text-[#cbd5e1]">
                Paste any public article or essay URL (extracted cleanly via Readability):
              </label>
              <input
                type="url"
                required
                value={articleUrl}
                onChange={(e) => setArticleUrl(e.target.value)}
                placeholder="https://plato.stanford.edu/entries/..."
                className="w-full rounded-lg border border-[#cbd5e1]/20 bg-[#12141a] px-3 py-2.5 text-[0.84rem] text-[#f8fafc] placeholder:text-[#64748b] focus:border-[#dc2626] focus:outline-none"
              />
              <button
                type="submit"
                className="w-full cursor-pointer rounded-lg bg-[#dc2626] px-4 py-2 text-[0.84rem] font-medium text-white transition-colors hover:bg-[#b91c1c]"
              >
                Extract &amp; Open in Obsidian Reader
              </button>
            </form>
          )}

          {tab === 'vault' && (
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#64748b]" />
                <input
                  type="text"
                  value={vaultQuery}
                  onChange={(e) => setVaultQuery(e.target.value)}
                  placeholder="Search ALETHEIORAMA notes (read-only)…"
                  className="w-full rounded-lg border border-[#cbd5e1]/18 bg-[#12141a] py-2 pl-9 pr-3 text-[0.82rem] text-[#f8fafc] placeholder:text-[#64748b] focus:border-[#dc2626] focus:outline-none"
                />
              </div>

              {loadingVault ? (
                <p className="text-[0.8rem] text-[#94a3b8]">Searching ALETHEIORAMA…</p>
              ) : vaultNotes.length === 0 ? (
                <p className="text-[0.8rem] text-[#64748b]">No matching notes found.</p>
              ) : (
                <div className="space-y-1.5">
                  {vaultNotes.map((n) => (
                    <button
                      key={n.path}
                      type="button"
                      onClick={() => {
                        onOpenVaultNote(n.path, n.title);
                        onClose();
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[#cbd5e1]/12 bg-[#12141a] px-3 py-2 text-left transition-colors hover:border-[#dc2626]/50 hover:bg-[#171922]"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[0.83rem] font-medium text-[#f1f5f9]">
                          {n.title}
                        </div>
                        <div className="truncate font-mono text-[0.68rem] text-[#94a3b8]">
                          {n.path}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[0.65rem] text-[#64748b]">
                        RO
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
