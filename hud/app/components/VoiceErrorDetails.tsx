'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatVoiceErrorReport, type VoiceErrorReport } from '../lib/voiceDiagnostics';

export default function VoiceErrorDetails({
  report,
  onClose,
  onRetry,
}: {
  report: VoiceErrorReport;
  onClose: () => void;
  onRetry: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatVoiceErrorReport(report));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // Portalled because the assistant sits inside transformed motion containers,
  // which would otherwise pin a fixed overlay to them instead of the viewport.
  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 pointer-events-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-error-title"
    >
      <div
        className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-xl border border-red-500/30 bg-[#070b14] p-6 text-left shadow-[0_0_40px_rgba(255,60,60,0.15)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 mb-1">
          <h2 id="voice-error-title" className="text-lg font-semibold text-red-300">
            {report.title}
          </h2>
          <button onClick={onClose} className="text-white/40 hover:text-white/80 text-xl leading-none" aria-label="Close">
            ×
          </button>
        </div>
        <p className="text-xs uppercase tracking-widest text-white/40 mb-5">
          Failed while: {report.stage}
        </p>

        <h3 className="text-sm font-semibold text-cyan-300 mb-2">How to fix it</h3>
        <ol className="list-decimal pl-5 space-y-1.5 text-sm text-white/75 mb-5">
          {report.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>

        <div className="flex flex-wrap gap-2 mb-6">
          {report.offerMicSettings && window.electron?.openMicSettings && (
            <button
              onClick={() => void window.electron?.openMicSettings?.()}
              className="px-3 py-1.5 rounded bg-cyan-900/50 text-cyan-200 text-sm hover:bg-cyan-900/80"
            >
              Open microphone privacy settings
            </button>
          )}
          <button
            onClick={() => {
              onClose();
              onRetry();
            }}
            className="px-3 py-1.5 rounded bg-cyan-900/50 text-cyan-200 text-sm hover:bg-cyan-900/80"
          >
            Retry
          </button>
          <button
            onClick={() => void copy()}
            className="px-3 py-1.5 rounded border border-white/15 text-white/70 text-sm hover:bg-white/5"
          >
            {copied ? 'Copied' : 'Copy details'}
          </button>
        </div>

        <h3 className="text-sm font-semibold text-cyan-300 mb-2">Technical details</h3>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs font-mono">
          <dt className="text-white/40">Error</dt>
          <dd className="text-red-300/90 break-all">
            {report.name}: {report.message}
          </dd>
          <dt className="text-white/40">Time</dt>
          <dd className="text-white/70">{new Date(report.at).toLocaleString()}</dd>
          {Object.entries(report.environment).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-white/40">{k}</dt>
              <dd className="text-white/70 break-all">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>,
    document.body,
  );
}
