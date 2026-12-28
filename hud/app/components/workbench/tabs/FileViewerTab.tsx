'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import githubDarkDefault from 'shiki/themes/github-dark-default.mjs';
import langTs from 'shiki/langs/typescript.mjs';
import langTsx from 'shiki/langs/tsx.mjs';
import langJs from 'shiki/langs/javascript.mjs';
import langJson from 'shiki/langs/json.mjs';
import langMd from 'shiki/langs/markdown.mjs';
import langPy from 'shiki/langs/python.mjs';
import langCss from 'shiki/langs/css.mjs';
import langBash from 'shiki/langs/bash.mjs';

let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [githubDarkDefault],
      langs: [langTs, langTsx, langJs, langJson, langMd, langPy, langCss, langBash],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return highlighterPromise;
}

function parseLineRange(raw?: string): { start: number; end: number } | null {
  if (!raw) return null;
  const m = /^#?L?(\d+)(?:-L?(\d+))?$/i.exec(raw.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : start;
  return { start, end: Math.max(start, end) };
}

interface DirItem {
  name: string;
  path: string;
  type: 'dir' | 'file';
}

export function FileViewerTab({
  initialPath,
  lineRange,
  source = 'local',
  onSelectPath,
}: {
  initialPath?: string;
  lineRange?: string;
  source?: 'local' | 'server';
  onSelectPath?: (path: string, source: 'local' | 'server') => void;
}) {
  const [activeSource, setActiveSource] = useState<'local' | 'server'>(source);
  const [pathInput, setPathInput] = useState(
    initialPath ||
      (source === 'server'
        ? '/srv/aletheia/stack/theia-nerve/server/lib/aletheia-gateway.ts'
        : 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev\\app\\components\\pages\\MessagePage.tsx'),
  );
  const [content, setContent] = useState<string>('');
  const [language, setLanguage] = useState<string>('typescript');
  const [dirItems, setDirItems] = useState<DirItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokensByLine, setTokensByLine] = useState<Array<Array<{ content: string; color?: string }>> | null>(null);
  const [copied, setCopied] = useState(false);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialPath) setPathInput(initialPath);
    if (source) setActiveSource(source);
  }, [initialPath, source]);

  const loadPath = async (targetPath: string, src: 'local' | 'server') => {
    const clean = targetPath.trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    setDirItems(null);
    try {
      const qs = new URLSearchParams({ path: clean, source: src });
      const res = await fetch(`/api/workbench/file?${qs.toString()}`, { cache: 'no-store' });
      const data = (await res.json()) as {
        ok?: boolean;
        kind?: 'file' | 'dir';
        content?: string;
        language?: string;
        items?: DirItem[];
        error?: string;
        path?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Failed to load (${res.status})`);
        return;
      }
      if (data.kind === 'dir') {
        setDirItems(data.items || []);
        setContent('');
        return;
      }
      setContent(data.content || '');
      setLanguage(data.language || 'text');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPath(pathInput, activeSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath, source]);

  useEffect(() => {
    let cancelled = false;
    if (!content) {
      setTokensByLine(null);
      return;
    }
    const langMap: Record<string, string> = {
      typescript: 'typescript',
      tsx: 'tsx',
      javascript: 'javascript',
      jsx: 'tsx',
      json: 'json',
      markdown: 'markdown',
      python: 'python',
      css: 'css',
      bash: 'bash',
    };
    const shikiLang = langMap[language] || 'text';
    if (shikiLang === 'text') {
      setTokensByLine(null);
      return;
    }
    void getHighlighter()
      .then((hl) => {
        if (cancelled) return;
        const result = hl.codeToTokens(content, {
          lang: shikiLang as never,
          theme: 'github-dark-default',
        });
        setTokensByLine(result.tokens);
      })
      .catch(() => {
        if (!cancelled) setTokensByLine(null);
      });
    return () => {
      cancelled = true;
    };
  }, [content, language]);

  const highlightRange = useMemo(() => parseLineRange(lineRange), [lineRange]);
  const lines = useMemo(() => content.split(/\r?\n/), [content]);

  useEffect(() => {
    if (highlightRef.current) {
      highlightRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [highlightRange, content]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSelectPath?.(pathInput, activeSource);
          void loadPath(pathInput, activeSource);
        }}
        className="flex items-center gap-1.5 border-b border-white/10 px-3 py-2"
      >
        <select
          value={activeSource}
          onChange={(e) => {
            const nextSrc = e.target.value as 'local' | 'server';
            setActiveSource(nextSrc);
            const nextDefault =
              nextSrc === 'server'
                ? '/srv/aletheia/stack/theia-nerve'
                : 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev';
            setPathInput(nextDefault);
            void loadPath(nextDefault, nextSrc);
          }}
          className="rounded border border-white/10 bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-neutral-300 outline-none"
        >
          <option value="local" className="bg-[#0b0f16]">Desktop</option>
          <option value="server" className="bg-[#0b0f16]">Spine</option>
        </select>
        <input
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          placeholder="Enter file or folder path..."
          className="min-w-0 flex-1 rounded border border-white/10 bg-black/40 px-2.5 py-1 font-mono text-[11.5px] text-neutral-200 outline-none focus:border-cyan-400/50"
        />
        <button
          type="submit"
          className="cursor-pointer rounded border border-white/10 bg-white/[0.05] px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-white/[0.1]"
        >
          Open
        </button>
        {content && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(pathInput).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1200);
              });
            }}
            className="cursor-pointer rounded border border-white/10 px-2 py-1 text-[11px] text-neutral-400 hover:text-white"
          >
            {copied ? 'Copied' : 'Copy Path'}
          </button>
        )}
      </form>

      <div className="jv-scroll min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-[1.6]">
        {loading && <div className="p-4 text-neutral-400">Loading...</div>}
        {error && <div className="p-4 text-red-400">{error}</div>}
        {dirItems && (
          <div className="divide-y divide-white/[0.05] p-2">
            {dirItems.map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => {
                  setPathInput(item.path);
                  onSelectPath?.(item.path, activeSource);
                  void loadPath(item.path, activeSource);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-[12px] text-neutral-300 hover:bg-white/[0.05]"
              >
                <span className="w-4 text-center text-neutral-500">{item.type === 'dir' ? '▸' : '·'}</span>
                <span className={item.type === 'dir' ? 'text-cyan-300' : 'text-neutral-200'}>{item.name}</span>
              </button>
            ))}
          </div>
        )}
        {!loading && !error && !dirItems && content && (
          <div className="py-2">
            {lines.map((line, idx) => {
              const lineNo = idx + 1;
              const isHighlighted =
                highlightRange !== null && lineNo >= highlightRange.start && lineNo <= highlightRange.end;
              const isFirstHighlight = highlightRange !== null && lineNo === highlightRange.start;
              const lineTokens = tokensByLine?.[idx];
              return (
                <div
                  key={lineNo}
                  ref={isFirstHighlight ? highlightRef : undefined}
                  className={`flex px-3 ${isHighlighted ? 'bg-cyan-500/15' : 'hover:bg-white/[0.03]'}`}
                >
                  <span className="w-11 shrink-0 select-none pr-3 text-right text-[11px] text-neutral-600">
                    {lineNo}
                  </span>
                  <span className="whitespace-pre text-neutral-200">
                    {lineTokens
                      ? lineTokens.map((t, ti) => (
                          <span key={ti} style={t.color ? { color: t.color } : undefined}>
                            {t.content}
                          </span>
                        ))
                      : line || ' '}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
