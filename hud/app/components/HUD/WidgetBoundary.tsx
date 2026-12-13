'use client';

import { Component, type ReactNode } from 'react';
import { trackTool } from '../../lib/telemetry';

/**
 * Keeps one broken widget from taking the whole app down.
 *
 * A widget that throws while it draws (a 3D model whose file has been moved or
 * deleted, a feed that returns something unexpected) used to bring down every
 * screen, and because the layout is saved, the app then failed the same way on
 * every launch. Each widget is drawn inside one of these: if it throws, its
 * panel says so and offers to remove it, and everything else carries on.
 */
export class WidgetBoundary extends Component<
  { name: string; onRemove?: () => void; children: ReactNode },
  { failed: boolean; errorMessage?: string }
> {
  state: { failed: boolean; errorMessage?: string } = { failed: false, errorMessage: undefined };

  static getDerivedStateFromError(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error ?? 'Unknown render error');
    return { failed: true, errorMessage: msg.slice(0, 180) };
  }

  componentDidCatch(error: unknown) {
    console.warn(`[hud] The ${this.props.name} widget could not be drawn:`, error);
    try {
      trackTool(`widget:${this.props.name}`, false, { error: error instanceof Error ? error.message : String(error) });
    } catch {
      // Reporting a failure must never be one.
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full min-h-[96px] w-full flex-col items-center justify-center gap-2 px-4 py-3 text-center">
        <p className="hud-font text-[12px] leading-snug" style={{ color: 'var(--hud-ink-dim, rgba(255,255,255,0.6))' }}>
          This widget could not load. What it shows may have been moved or deleted.
        </p>
        {this.state.errorMessage && (
          <p className="max-w-full break-words font-mono text-[10px] text-amber-300/80">
            [{this.props.name}] {this.state.errorMessage}
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => this.setState({ failed: false, errorMessage: undefined })}
          >
            Try again
          </button>
          {this.props.onRemove && (
            <button type="button" className="jv-btn sm" onClick={this.props.onRemove}>
              Remove
            </button>
          )}
        </div>
      </div>
    );
  }
}
