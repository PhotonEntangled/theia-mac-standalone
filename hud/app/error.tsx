'use client';

import { useEffect } from 'react';

/**
 * The last resort when a screen fails to draw: say so, and offer the two things
 * that get a person going again. The saved home layout is the usual cause of a
 * failure that repeats on every launch, so it can be put back to the default
 * from here without opening anything else.
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[app] A screen could not be drawn:', error);
  }, [error]);

  const resetLayout = () => {
    try {
      localStorage.removeItem('jarvis_hud_layout_current');
      localStorage.removeItem('jarvis_current_page');
    } catch {
      // Storage can be unavailable; reloading is still worth trying.
    }
    window.location.reload();
  };

  const button: React.CSSProperties = {
    padding: '10px 18px',
    borderRadius: 999,
    border: '1px solid rgba(255,255,255,0.25)',
    background: 'rgba(255,255,255,0.06)',
    color: '#fff',
    fontSize: 14,
    cursor: 'pointer',
  };

  return (
    <div
      style={{
        position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        gap: 18, background: '#000', color: '#fff', fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: 24,
      }}
    >
      <p style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>Jarvis hit a problem drawing this screen.</p>
      <p style={{ fontSize: 14, opacity: 0.65, margin: 0, maxWidth: 460, lineHeight: 1.5 }}>
        Try again first. If it keeps happening, reset the home layout: your widgets go back to the default arrangement and nothing else is changed.
      </p>
      <div style={{ display: 'flex', gap: 12 }}>
        <button type="button" style={button} onClick={() => reset()}>Try again</button>
        <button type="button" style={button} onClick={resetLayout}>Reset home layout</button>
      </div>
    </div>
  );
}
