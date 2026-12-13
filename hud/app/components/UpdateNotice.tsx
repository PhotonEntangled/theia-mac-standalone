'use client';

import { useEffect, useState } from 'react';

const DISMISS_KEY = 'jarvis:update-dismissed';

interface AvailableUpdate {
  current: string;
  latest: string;
}

/**
 * Shown once a launch when the download page has a newer installer than this
 * copy. Dismissing it hides that version until a later one is published.
 */
export default function UpdateNotice() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);

  useEffect(() => {
    const updates = window.electron?.updates;
    if (!updates) return;

    let cancelled = false;
    void updates.check().then((status) => {
      if (cancelled || !status.available || !status.latest) return;
      try {
        if (localStorage.getItem(DISMISS_KEY) === status.latest) return;
      } catch {
        // Storage can be unavailable; showing the notice is the safe default.
      }
      setUpdate({ current: status.current, latest: status.latest });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!update) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, update.latest);
    } catch {
      // Closing it for this launch is enough when storage is blocked.
    }
    setUpdate(null);
  };

  return (
    <div
      role="status"
      aria-labelledby="update-notice-title"
      className="fixed top-6 left-1/2 -translate-x-1/2 z-[140] w-[min(92vw,420px)] rounded-xl border border-cyan-400/30 bg-[#060a14]/95 backdrop-blur-md p-5 text-center shadow-[0_0_40px_rgba(0,212,255,0.18)] pointer-events-auto"
    >
      <h2 id="update-notice-title" className="text-base font-semibold text-white mb-1">
        A newer Jarvis is available
      </h2>
      <p className="text-sm text-white/60 mb-4">
        Version {update.latest} is ready to install. This copy is {update.current}.
      </p>
      <button
        onClick={() => void window.electron?.updates?.openDownload()}
        className="w-full py-2.5 rounded-lg font-semibold text-sm text-white bg-gradient-to-r from-violet-600 to-cyan-400 hover:brightness-110 transition"
      >
        Download update
      </button>
      <button
        onClick={dismiss}
        className="mt-2 text-xs text-white/40 hover:text-white/70 underline underline-offset-4"
      >
        Not now
      </button>
    </div>
  );
}
