import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ReaderView } from '../reader/ReaderView';
import { MobileTalkHud, type MobileMode } from './MobileTalkHud';

vi.mock('../reader/PdfReaderPane', () => ({ PdfReaderPane: () => null }));

function MobileReader({ initialPane = 'source', onOpenSource = () => {} }: {
  initialPane?: 'chat' | 'source';
  onOpenSource?: () => void;
}) {
  const [pane, setPane] = useState(initialPane);
  const [mode, setMode] = useState<MobileMode>('auto');
  const [zoomSlot, setZoomSlot] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <MobileTalkHud
        pane={pane}
        sourceTitle="Paper 1: Unbeginning Energies"
        threadTitle="Main"
        onPaneChange={setPane}
        onOpenSource={onOpenSource}
        onOpenThreads={() => {}}
        zoomSlotRef={setZoomSlot}
        mode={mode}
        onModeChange={setMode}
        controls={<button type="button">Start Call</button>}
      />
      {pane === 'source' && (
        <ReaderView
          mobileChrome
          zoomSlot={zoomSlot}
          onOpenSourcePicker={onOpenSource}
          source={{
            sourceId: 'paper-1', url: '/paper-1.md', vaultPath: 'Papers/paper-1.md',
            title: 'Paper 1: Unbeginning Energies', sourceType: 'obsidian_note',
            markdownContent: '---\nstatus: draft\n---\n# Paper 1: Unbeginning Energies\n\nFirst paragraph.',
          }}
        />
      )}
    </>
  );
}

describe('mobile Talk HUD', () => {
  it('keeps the island safe-area strip opaque and inset-aware in standalone mode', () => {
    render(<MobileReader initialPane="chat" />);
    const hud = screen.getByTestId('mobile-talk-hud');
    expect(hud.className).toContain('relative');
    expect(hud.className).toContain('theia-top-inset-fallback');
    expect(hud.className).toContain('pt-[env(safe-area-inset-top,0px)]');
    const shim = screen.getByTestId('mobile-talk-hud-safe-top');
    expect(shim.className).toContain('h-[env(safe-area-inset-top,0px)]');
    expect(shim.className).toContain('bg-[#070c15]');
    expect(shim).toHaveAttribute('aria-hidden', 'true');
  });

  it('defaults Source to focus with one switch, one source action and zoom in the HUD', () => {
    const onOpenSource = vi.fn();
    render(<MobileReader onOpenSource={onOpenSource} />);
    const hud = screen.getByTestId('mobile-talk-hud');
    expect(hud).toHaveAttribute('data-collapsed', 'true');
    expect(screen.queryByTestId('mobile-talk-hud-controls')).not.toBeInTheDocument();
    expect(screen.queryByText('Back to Chat')).not.toBeInTheDocument();
    const sourceSwitch = screen.getByRole('button', { name: /switch source/i });
    expect(screen.queryByTestId('reader-open-source-btn')).not.toBeInTheDocument();
    fireEvent.click(sourceSwitch);
    expect(onOpenSource).toHaveBeenCalledOnce();
    const zoom = within(hud).getByRole('group', { name: 'Reader zoom' });
    fireEvent.click(within(zoom).getByRole('button', { name: 'Increase text size' }));
    expect(zoom).toHaveTextContent('110%');
    const reader = within(screen.getByTestId('reader-view'));
    expect(reader.queryByRole('group', { name: 'Reader zoom' })).not.toBeInTheDocument();
    expect(reader.getAllByRole('heading', { name: 'Paper 1: Unbeginning Energies' })).toHaveLength(1);
    expect(reader.getByText('First paragraph.')).toBeInTheDocument();
    expect(reader.queryByText('status: draft')).not.toBeInTheDocument();
  });

  it('toggles focus on either pane and switches mode using one compact control', () => {
    render(<MobileReader initialPane="chat" />);
    expect(screen.getByTestId('mobile-talk-hud')).toHaveAttribute('data-collapsed', 'false');
    const mode = screen.getByRole('combobox', { name: 'Conversation mode' });
    fireEvent.change(mode, { target: { value: 'deep' } });
    expect(mode).toHaveValue('deep');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse top controls' }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand top controls' }));
    expect(screen.getByRole('combobox')).toHaveValue('deep');
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('uses seamless holographic dark bottom chrome without a slate slab or border-t seam', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../../index.html'), 'utf-8');
    expect(html).toContain('<meta name="theme-color" content="#040811" />');
    const talkViewSrc = fs.readFileSync(path.resolve(__dirname, './TalkView.tsx'), 'utf-8');
    const dockIdx = talkViewSrc.indexOf('data-testid="talk-composer-dock"');
    expect(dockIdx).toBeGreaterThan(-1);
    const dockSlice = talkViewSrc.slice(dockIdx, dockIdx + 240);
    expect(dockSlice).not.toContain('bg-[#0b0c10]');
    expect(dockSlice).not.toContain('border-t');
  });
});
