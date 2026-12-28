'use client';

import { useState } from 'react';
import { Markdown } from '../../message/Markdown';
import { useWorkbench } from '../WorkbenchContext';

interface SideQA {
  id: string;
  question: string;
  reply: string;
  model?: string;
  latencyMs?: number;
}

export function SideQuestionTab() {
  const { activeSessionKey, activeFilePath, openFile } = useWorkbench();
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<SideQA[]>([]);

  const submit = async () => {
    const q = input.trim();
    if (!q || loading) return;
    setLoading(true);
    setError(null);
    setInput('');
    try {
      const res = await fetch('/api/aletheia/side-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionKey: activeSessionKey,
          question: q,
          activeFilePath,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        model?: string;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Failed (${res.status})`);
        return;
      }
      setItems((prev) => [
        ...prev,
        {
          id: `sq-${Date.now()}`,
          question: q,
          reply: data.reply || '',
          model: data.model,
          latencyMs: data.latencyMs,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Side question failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="border-b border-white/10 px-4 py-2.5 text-[11.5px] text-neutral-400">
        Ephemeral Q&A using current thread context{activeFilePath ? ` + ${activeFilePath.split(/[\\/]/).pop()}` : ''}. Does not mutate main conversation history.
      </div>
      <div className="jv-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {items.length === 0 && !loading && (
          <div className="py-12 text-center text-[12.5px] text-neutral-500">
            Ask a quick side question without interrupting THEIA&apos;s main turn.
          </div>
        )}
        {items.map((item) => (
          <div key={item.id} className="space-y-2 border-b border-white/[0.06] pb-4">
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-xl bg-white/[0.07] px-3 py-2 text-[13px] text-neutral-100">
                {item.question}
              </div>
            </div>
            <div className="text-[13px] text-neutral-300">
              <Markdown text={item.reply} onOpenFile={(p, lr) => openFile(p, lr)} />
              {item.model && (
                <div className="mt-1 font-mono text-[10px] text-neutral-500">
                  {item.model} {item.latencyMs ? `· ${(item.latencyMs / 1000).toFixed(1)}s` : ''}
                </div>
              )}
            </div>
          </div>
        ))}
        {loading && <div className="text-[12px] text-neutral-400">Thinking...</div>}
        {error && <div className="text-[12px] text-red-400">{error}</div>}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="border-t border-white/10 p-3"
      >
        <div className="flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a side question..."
            className="min-w-0 flex-1 bg-transparent text-[13px] text-neutral-100 outline-none placeholder:text-neutral-500"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="cursor-pointer rounded-lg bg-blue-600 px-3 py-1 text-[12px] font-medium text-white hover:bg-blue-500 disabled:opacity-40"
          >
            Ask
          </button>
        </div>
      </form>
    </div>
  );
}
