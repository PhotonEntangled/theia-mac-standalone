/**
 * App.tsx — THEIA v2 Talk-First Cockpit
 *
 * Three clean primary views:
 *   1. Talk (default on both desktop and mobile) — fast phone-first voice + text chat
 *   2. Board (spacious 4-column Kanban with on-demand Quick Chat slide-over drawer)
 *   3. Harness (prompts, team pods, live model tiers & masked OpenRouter status)
 */
import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { MessageSquare, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useGateway } from '@/contexts/GatewayContext';
import { useSessionContext } from '@/contexts/SessionContext';
import { useSettings, type STTInputMode } from '@/contexts/SettingsContext';
import { useConnectionManager } from '@/hooks/useConnectionManager';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useGatewayRestart } from '@/hooks/useGatewayRestart';
import { ConnectDialog } from '@/features/connect/ConnectDialog';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PanelErrorBoundary } from '@/components/PanelErrorBoundary';
import { ProjectModePicker, TradiesProject } from '@/features/project-modes/TradiesProject';
import { TheiaNavBar, type TheiaPrimaryView } from '@/components/TheiaNavBar';
import { WorkspaceMenuTrigger } from '@/components/WorkspaceMenuTrigger';
import { applyHoloAccent, initHoloAccent, HOLO_ACCENTS, type HoloAccentId } from '@/lib/holoAccent';
import { TalkView } from '@/features/talk/TalkView';
import { BriefingsDrawer } from '@/features/briefings/BriefingsDrawer';
import { useBriefings } from '@/features/briefings/useBriefings';
import { HarnessView } from '@/features/harness/HarnessView';
import { CoreFourModal } from '@/features/harness/CoreFourModal';
import { MobileHudDeck } from '@/features/hud/MobileHudDeck';
import { VoiceoverStudioModal } from '@/features/voiceover/VoiceoverStudioModal';
import type { TTSProvider } from '@/features/tts/useTTS';

const SettingsDrawer = lazy(() =>
  import('@/features/settings/SettingsDrawer').then((m) => ({ default: m.SettingsDrawer })),
);
const KanbanPanel = lazy(() =>
  import('@/features/kanban/KanbanPanel').then((m) => ({ default: m.KanbanPanel })),
);

interface AppProps {
  onLogout?: () => void;
}

function getInitialView(): TheiaPrimaryView {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'reader') return 'talk';
    if (v === 'board' || v === 'harness' || v === 'hud' || v === 'talk') return v;
  }
  return 'talk';
}

function getInitialReaderOpen(): boolean {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'reader';
  }
  return false;
}

export default function App(props: AppProps) {
  const [mode, setMode] = useState<'operator' | 'nz-tradies'>('operator');
  const picker = <ProjectModePicker value={mode} onChange={setMode} />;
  return mode === 'nz-tradies' ? <TradiesProject modePicker={picker} /> : <OperatorWorkspace {...props} modePicker={picker} />;
}

function OperatorWorkspace({ onLogout, modePicker }: AppProps & { modePicker: React.ReactNode }) {
  const [holoAccent, setHoloAccent] = useState<HoloAccentId>('cyan');
  useEffect(() => {
    setHoloAccent(initHoloAccent());
    const onMsg = (ev: MessageEvent) => {
      const data = ev.data as { type?: string; accentRgb?: string; accentHex?: string } | null;
      if (data?.type === 'theia:set-accent' && data.accentRgb) {
        applyHoloAccent({ rgb: data.accentRgb, hex: data.accentHex });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  const handleCycleAccent = useCallback(() => {
    const idx = HOLO_ACCENTS.findIndex((a) => a.id === holoAccent);
    const next = HOLO_ACCENTS[(idx + 1) % HOLO_ACCENTS.length]!;
    setHoloAccent(next.id);
    applyHoloAccent(next);
  }, [holoAccent]);
  const { connectionState, connectError, reconnectAttempt } = useGateway();
  const { agentName } = useSessionContext();
  const {
    soundEnabled,
    toggleSound,
    uiSoundVolume,
    setUiSoundVolume,
    ttsProvider,
    setTtsProvider,
    ttsModel,
    setTtsModel,
    sttProvider,
    setSttProvider,
    sttInputMode,
    setSttInputMode,
    sttModel,
    setSttModel,
    wakeWordEnabled,
    setWakeWordEnabled,
    liveTranscriptionPreview,
    toggleLiveTranscriptionPreview,
  } = useSettings();

  const {
    dialogOpen,
    editableUrl,
    setEditableUrl,
    officialUrl,
    editableToken,
    setEditableToken,
    handleConnect,
    handleReconnect,
    serverSideAuth,
  } = useConnectionManager();

  const { tokenData, refreshTokens } = useDashboardData();

  const {
    showGatewayRestartConfirm,
    gatewayRestarting,
    handleGatewayRestart,
    cancelGatewayRestart,
    confirmGatewayRestart,
  } = useGatewayRestart();

  const [activeView, setActiveView] = useState<TheiaPrimaryView>(getInitialView);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [coreFourOpen, setCoreFourOpen] = useState(false);
  const [briefingsOpen, setBriefingsOpen] = useState(false);
  const [voiceoverOpen, setVoiceoverOpen] = useState(false);
  const [pendingVoiceoversCount, setPendingVoiceoversCount] = useState(0);
  const [boardChatOpen, setBoardChatOpen] = useState(false);
  const [voiceGpuHealthy, setVoiceGpuHealthy] = useState(true);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setCoreFourOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);


  const {
    briefings,
    pendingCount: pendingBriefingsCount,
    loading: briefingsLoading,
    error: briefingsError,
    decidingId: briefingDecidingId,
    refresh: refreshBriefings,
    decideBriefing,
  } = useBriefings();

  useEffect(() => {
    fetch('/api/aletheia/voiceovers')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.pendingCount === 'number') {
          setPendingVoiceoversCount(d.pendingCount);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch('/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.voiceGpu === 'string') {
          setVoiceGpuHealthy(d.voiceGpu === 'ok');
        }
      })
      .catch(() => {});
  }, []);

  const handleTtsProviderChange = useCallback(
    (provider: TTSProvider) => setTtsProvider(provider),
    [setTtsProvider],
  );
  const handleTtsModelChange = useCallback(
    (model: string) => setTtsModel(model),
    [setTtsModel],
  );
  const handleSttProviderChange = useCallback(
    (provider: 'local' | 'openai') => setSttProvider(provider),
    [setSttProvider],
  );
  const handleSttInputModeChange = useCallback(
    (mode: STTInputMode) => setSttInputMode(mode),
    [setSttInputMode],
  );
  const handleSttModelChange = useCallback(
    (model: string) => setSttModel(model),
    [setSttModel],
  );
  const handleToggleWakeWord = useCallback(() => {
    setWakeWordEnabled(!wakeWordEnabled);
  }, [setWakeWordEnabled, wakeWordEnabled]);

  const sessionCostUsd = tokenData?.totalCost ?? 0;
  const renderNavigation = (variant: 'bar' | 'popover') => (
    <TheiaNavBar
      variant={variant}
      holoAccentId={holoAccent}
      onCycleHoloAccent={handleCycleAccent}
      modePicker={modePicker}
      activeView={activeView}
      onViewChange={(view) => {
        setWorkspaceMenuOpen(false);
        setActiveView(view);
        if (view !== 'board') setBoardChatOpen(false);
      }}
      connectionState={connectionState}
      voiceGpuHealthy={voiceGpuHealthy}
      sessionCostUsd={sessionCostUsd}
      pendingBriefingsCount={pendingBriefingsCount}
      onOpenBriefings={() => {
        setWorkspaceMenuOpen(false);
        setBriefingsOpen(true);
        void refreshBriefings();
      }}
      pendingVoiceoversCount={pendingVoiceoversCount}
      onOpenVoiceovers={() => {
        setWorkspaceMenuOpen(false);
        setVoiceoverOpen(true);
      }}
      onOpenSettings={() => {
        setWorkspaceMenuOpen(false);
        setSettingsOpen(true);
      }}
      onOpenCoreFour={() => {
        setWorkspaceMenuOpen(false);
        setCoreFourOpen(true);
      }}
    />
  );
  const navigation = renderNavigation('bar');

  return (
    <div
      className="fixed inset-0 flex w-full flex-col overflow-hidden bg-transparent text-[#f1f5f9]"
      data-testid="app-shell"
    >
      <ConnectDialog
        open={dialogOpen && connectionState !== 'connected' && connectionState !== 'reconnecting'}
        onConnect={handleConnect}
        error={connectError}
        defaultUrl={editableUrl}
        defaultToken={editableToken}
        officialUrl={officialUrl}
        serverSideAuth={serverSideAuth}
      />

      {connectionState === 'reconnecting' && !gatewayRestarting && (
        <div className="fixed left-1/2 top-[calc(env(safe-area-inset-top,0px)+3.75rem)] z-50 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-[#ef4444]/35 bg-[#14161c] px-3 py-1.5 text-[0.82rem] text-[#fca5a5] shadow-lg">
          <span className="h-2 w-2 rounded-full bg-[#ef4444]" />
          <span>Reconnecting{reconnectAttempt > 1 ? ` (attempt ${reconnectAttempt})` : ''}…</span>
        </div>
      )}

      <div className={activeView === 'talk' ? 'hidden shrink-0 lg:block' : 'shrink-0'}>{navigation}</div>

      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Unified Talk + Primary Source Reader View — kept mounted so active Live Voice/TTS is never dropped */}
        <div className={activeView === 'talk' ? 'flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden' : 'hidden'}>
          <PanelErrorBoundary name="Talk">
            <TalkView
              initialReaderOpen={getInitialReaderOpen()}
              onSurfaceReader={() => setActiveView('talk')}
              onUsageUpdate={() => void refreshTokens()}
              mobileNavigation={
                <Popover.Root open={activeView === 'talk' && workspaceMenuOpen} onOpenChange={setWorkspaceMenuOpen}>
                  <Popover.Trigger asChild>
                    <WorkspaceMenuTrigger open={activeView === 'talk' && workspaceMenuOpen} />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      aria-label="THEIA workspace"
                      align="end"
                      sideOffset={6}
                      collisionPadding={8}
                      className="z-[60] w-[min(22rem,calc(100vw-1rem))] overflow-hidden rounded-xl border border-cyan-500/25 bg-[#070d19]/95 shadow-xl backdrop-blur-xl lg:hidden"
                    >{renderNavigation('popover')}</Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              }
            />
          </PanelErrorBoundary>
        </div>

        {/* HUD View — Phone-First Holographic Widget Deck */}
        {activeView === 'hud' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelErrorBoundary name="HUD">
              <MobileHudDeck
                pendingBriefingsCount={pendingBriefingsCount}
                onOpenBriefings={() => {
                  setBriefingsOpen(true);
                  void refreshBriefings();
                }}
                pendingVoiceoversCount={pendingVoiceoversCount}
                onOpenVoiceovers={() => setVoiceoverOpen(true)}
              />
            </PanelErrorBoundary>
          </div>
        )}

        {/* Board View — spacious full-width 4-column Kanban with on-demand slide-over chat */}
        {activeView === 'board' && (
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#09090b]">
            <PanelErrorBoundary name="Board">
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center text-[0.85rem] text-[#94a3b8]">
                    Loading board…
                  </div>
                }
              >
                <KanbanPanel
                  pendingBriefingsCount={pendingBriefingsCount}
                  onOpenBriefings={() => {
                    setBriefingsOpen(true);
                    void refreshBriefings();
                  }}
                />
              </Suspense>
            </PanelErrorBoundary>

            {/* Quick Coordinator Chat toggle button */}
            {!boardChatOpen && (
              <button
                type="button"
                onClick={() => setBoardChatOpen(true)}
                data-testid="board-quick-chat-btn"
                className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-[max(1.25rem,env(safe-area-inset-right))] z-30 flex cursor-pointer items-center gap-2 rounded-full border border-[#dc2626]/40 bg-[#dc2626] px-4 py-2.5 text-[0.82rem] font-medium text-white shadow-lg transition-colors hover:bg-[#b91c1c]"
              >
                <MessageSquare className="h-4 w-4" />
                <span>Quick Chat</span>
              </button>
            )}

            {/* Slide-over Coordinator Chat Drawer */}
            {boardChatOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close Quick Chat"
                  onClick={() => setBoardChatOpen(false)}
                  className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px]"
                />
                <aside className="fixed inset-y-0 right-0 z-40 flex w-full sm:w-[420px] flex-col border-l border-border bg-[#09090b] shadow-2xl">
                  <div className="flex min-h-12 shrink-0 items-center justify-between border-b border-border bg-[#0c0d11] px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-2.5">
                    <span className="text-[0.85rem] font-semibold text-[#f1f5f9]">
                      Coordinator Chat
                    </span>
                    <button
                      type="button"
                      onClick={() => setBoardChatOpen(false)}
                      aria-label="Close drawer"
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#94a3b8] hover:bg-[#181a20] hover:text-[#f1f5f9]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <TalkView compact onUsageUpdate={() => void refreshTokens()} />
                  </div>
                </aside>
              </>
            )}
          </div>
        )}

        {/* Harness View — prompts, team pods, live model tiers */}
        {activeView === 'harness' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelErrorBoundary name="Harness">
              <HarnessView />
            </PanelErrorBoundary>
          </div>
        )}
      </main>

      <PanelErrorBoundary name="Core Four Controls">
        <CoreFourModal
          open={coreFourOpen}
          onClose={() => setCoreFourOpen(false)}
          onOpenHarnessView={() => setActiveView('harness')}
        />
      </PanelErrorBoundary>

      <PanelErrorBoundary name="Settings">
        <Suspense fallback={null}>
          <SettingsDrawer
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            gatewayUrl={editableUrl}
            gatewayToken={editableToken}
            onUrlChange={setEditableUrl}
            onTokenChange={setEditableToken}
            onReconnect={handleReconnect}
            connectionState={connectionState}
            soundEnabled={soundEnabled}
            onToggleSound={toggleSound}
            uiSoundVolume={uiSoundVolume}
            onUiSoundVolumeChange={setUiSoundVolume}
            ttsProvider={ttsProvider}
            ttsModel={ttsModel}
            onTtsProviderChange={handleTtsProviderChange}
            onTtsModelChange={handleTtsModelChange}
            sttProvider={sttProvider}
            sttInputMode={sttInputMode}
            sttModel={sttModel}
            onSttProviderChange={handleSttProviderChange}
            onSttInputModeChange={handleSttInputModeChange}
            onSttModelChange={handleSttModelChange}
            wakeWordEnabled={wakeWordEnabled}
            onToggleWakeWord={handleToggleWakeWord}
            liveTranscriptionPreview={liveTranscriptionPreview}
            onToggleLiveTranscriptionPreview={toggleLiveTranscriptionPreview}
            agentName={agentName}
            onLogout={onLogout}
            onGatewayRestart={handleGatewayRestart}
            gatewayRestarting={gatewayRestarting}
          />
        </Suspense>
      </PanelErrorBoundary>

      <BriefingsDrawer
        open={briefingsOpen}
        onClose={() => setBriefingsOpen(false)}
        briefings={briefings}
        pendingCount={pendingBriefingsCount}
        loading={briefingsLoading}
        error={briefingsError}
        decidingId={briefingDecidingId}
        onRefresh={refreshBriefings}
        onDecide={decideBriefing}
      />

      <VoiceoverStudioModal
        open={voiceoverOpen}
        onClose={() => setVoiceoverOpen(false)}
        onQueueUpdated={setPendingVoiceoversCount}
      />

      <ConfirmDialog
        open={showGatewayRestartConfirm}
        title="Restart gateway"
        message="This will briefly interrupt connectivity. Continue?"
        confirmLabel="Restart"
        cancelLabel="Cancel"
        onConfirm={confirmGatewayRestart}
        onCancel={cancelGatewayRestart}
        variant="warning"
      />
    </div>
  );
}
