'use client';

import { useState, useEffect, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import { JarvisAssistant } from "./components/JarvisAssistant";
import { HUDLayer } from "./components/HUD/HUDLayer";
import { IntroAnimation } from "./components/IntroAnimation";
import { NotificationLayer } from "./components/NotificationLayer";
import { AgentApprovalPrompt } from "./components/AgentApprovalPrompt";
import AccessController from "./components/AccessController";
import UpdateNotice from "./components/UpdateNotice";
import { SettingsCog } from "./components/RadialNav";
import { CommandPalette } from "./components/CommandPalette";
import { AmbientMode, AMBIENT_STATE_EVENT } from "./components/AmbientMode";
import { LockController } from "./components/LockScreen";
import { SignInGate } from "./components/SignInGate";
import { FirstRunExperience } from "./components/firstrun/FirstRunExperience";
import { ArrivalCaption } from "./components/firstrun/ArrivalCaption";
import { ModuleInstallLayer } from "./components/firstrun/ModuleInstall";
import { isFirstRunPending, SHOW_ONBOARDING_EVENT } from "./lib/firstRun";
import { NewsPage } from "./components/pages/NewsPage";
import { CalendarPage } from "./components/pages/CalendarPage";
import { HomeAssistantPage } from "./components/pages/HomeAssistantPage";
import { PrinterPage } from "./components/pages/PrinterPage";
import { MusicPage } from "./components/pages/MusicPage";
import { AnimatePresence } from 'framer-motion';
import { loadServerSettings } from './lib/serverSettings';
import { playSfxAwait } from './lib/sfx';
import { holdForIntroSpeech } from './lib/introGate';
import { AutomationListener } from './components/AutomationListener';
import { AutomationsPage } from './components/pages/AutomationsPage';
import { YouTubePage } from './components/pages/YouTubePage';
import type { YouTubeCommand } from './lib/youtube';
import { type JarvisPage, VALID_PAGES, pageFromPath, pathForPage } from './lib/pages';
import { SecurityCameraKeeper } from './lib/securityCameraShare';
import { SpeakerBridge } from './components/SpeakerBridge';
import { ParticleLayer } from './components/fx/ParticleLayer';
import { HomeHud } from './components/fx/HomeHud';
import { trackFeature } from './lib/telemetry';
import { ComputerGate } from './components/ComputerGate';
import { applyRearProjection, isRearProjection, setRearProjection } from './lib/rearProjection';
import { holdPageSwitch } from './lib/message/bridge';
import { QuickMessage } from './components/message/CoreMenu';
import { isLocalOwnerMode } from './lib/access';

function isIntroAnimationDisabled(): boolean {
  try {
    const raw = localStorage.getItem('jarvis_settings');
    if (!raw) return false;
    return !!(JSON.parse(raw) as { disableIntroAnimation?: boolean }).disableIntroAnimation;
  } catch {
    return false;
  }
}

// MapLibre GL JS accesses browser APIs on import — must be client-only (no SSR)
const MapPage = dynamic(
  () => import('./components/pages/MapPage').then((m) => ({ default: m.MapPage })),
  { ssr: false }
);

// Three.js fabrication bay — client-only, keeps three out of the main bundle
const ManufacturingPage = dynamic(
  () => import('./components/pages/ManufacturingPage').then((m) => ({ default: m.ManufacturingPage })),
  { ssr: false }
);

// Electron <webview> social dashboard — client-only
const SocialMediaPage = dynamic(
  () => import('./components/pages/SocialMediaPage').then((m) => ({ default: m.SocialMediaPage })),
  { ssr: false }
);

const AudioTestPage = dynamic(
  () => import('./components/pages/AudioTestPage').then((m) => ({ default: m.AudioTestPage })),
  { ssr: false }
);

// Web Serial flasher (esptool-js) — client-only, loaded when the page opens
const DevicesPage = dynamic(
  () => import('./components/pages/DevicesPage').then((m) => ({ default: m.DevicesPage })),
  { ssr: false }
);

const SkillsPage = dynamic(
  () => import('./components/pages/SkillsPage').then((m) => ({ default: m.SkillsPage })),
  { ssr: false }
);

const MemoryPage = dynamic(
  () => import('./components/pages/MemoryPage').then((m) => ({ default: m.MemoryPage })),
  { ssr: false }
);

const CncPage = dynamic(
  () => import('./components/pages/CncPage').then((m) => ({ default: m.CncPage })),
  { ssr: false }
);

// Projects blueprint (three.js holograms) — client-only, loaded when the page opens
const ProjectsPage = dynamic(
  () => import('./components/pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })),
  { ssr: false }
);

// Typed conversations with Jarvis — loaded when the page opens
const MessagePage = dynamic(
  () => import('./components/pages/MessagePage').then((m) => ({ default: m.MessagePage })),
  { ssr: false }
);

// Unified THEIA Cockpit (single web UI shared with Mobile)
const CockpitPage = dynamic(
  () => import('./components/pages/CockpitPage').then((m) => ({ default: m.CockpitPage })),
  { ssr: false }
);

// Boot-build scene (three.js hologram, order and shopping animations) — client-only
const SceneLayer = dynamic(
  () => import('./components/scenes/SceneLayer').then((m) => ({ default: m.SceneLayer })),
  { ssr: false }
);

interface BuildModel { file: string; name: string; sub: string }

/**
 * Backstop for the no-highlight rule in globals.css: a drag or swipe never
 * starts a text selection, except in fields and anything marked select-text
 * (the terminal). Covers the case where a stylesheet has not reloaded yet.
 */
function blockStraySelection(e: Event) {
  const el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
  if (!el) return;
  if (el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .select-text')) return;
  e.preventDefault();
}

export default function Home() {
  const pathname = usePathname();

  const [showIntro, setShowIntro]         = useState(false);
  const [contentReady, setContentReady]   = useState(false);
  // The HUD starts building under the intro's covers, before the rest of the
  // interface is revealed, so the covers can scan away over finished widgets.
  const [hudReady, setHudReady]           = useState(false);
  // 'checking' until we know whether this is a fresh install. 'first' plays the
  // first-run experience before anything else; 'replay' is the Settings button.
  const [firstRun, setFirstRun]           = useState<'checking' | 'first' | 'replay' | 'done'>('checking');
  // Pathname is the same on the server and the client for this route, so the
  // first paint can open /homeassistant without a hydration mismatch.
  const [currentPage, setCurrentPage]     = useState<JarvisPage>(
    () => pageFromPath(pathname) ?? 'home',
  );

  // pushState, not router.push: Next would remount this shell on / → /homeassistant
  // and tear down the voice session that has to survive page changes.
  const goTo = useCallback((page: JarvisPage) => {
    setCurrentPage(page);
    const next = pathForPage(page);
    if (window.location.pathname !== next) {
      window.history.pushState({ jarvisPage: page }, '', next);
    }
  }, []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [pendingMapCmd, setPendingMapCmd] = useState<Record<string, any> | null>(null);
  const [pendingYouTubeCmd, setPendingYouTubeCmd] = useState<YouTubeCommand | null>(null);
  // Model handed to the fabrication bay along with a navigation event
  const [pendingBuildModel, setPendingBuildModel] = useState<BuildModel | null>(null);
  const [pendingBuildMachine, setPendingBuildMachine] = useState<string | null>(null);
  // Cleared when a scripted line already announced the job, so Jarvis does not
  // follow his own scripted quip with an estimate nobody asked for.
  const [pendingBuildAnnounce, setPendingBuildAnnounce] = useState(true);
  const [pendingNc, setPendingNc] = useState<string | null>(null);

  // Persist current page so it survives full tab reloads (iOS Safari jettisoning,
  // Next.js HMR reconnects, etc.)
  useEffect(() => {
    document.addEventListener('selectstart', blockStraySelection);
    return () => document.removeEventListener('selectstart', blockStraySelection);
  }, []);

  useEffect(() => {
    localStorage.setItem('jarvis_current_page', currentPage);
    trackFeature('page', currentPage);
  }, [currentPage]);

  useEffect(() => {
    trackFeature('app', 'open');
  }, []);

  // While standby is up the widgets are put away, so that waking rebuilds them.
  const [standby, setStandby] = useState(false);
  useEffect(() => {
    const onState = (e: Event) => setStandby(!!(e as CustomEvent<{ active?: boolean }>).detail?.active);
    window.addEventListener(AMBIENT_STATE_EVENT, onState);
    return () => window.removeEventListener(AMBIENT_STATE_EVENT, onState);
  }, []);

  // A74: startup marks for the local log. Also records each time the page is
  // told it is hidden or visible, so it can be seen whether that ever happens.
  useEffect(() => {
    const mark = window.electron?.startupMark;
    if (!mark) return;
    mark('page-interactive');
    const onVisibility = () => mark(document.hidden ? 'page-hidden' : 'page-visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Rear projection: mirror the interface if this device is set to, and let
  // Ctrl+Alt+M switch it, since a mirrored Settings page is hard to read.
  useEffect(() => {
    applyRearProjection();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.code === 'KeyM') {
        e.preventDefault();
        setRearProjection(!isRearProjection());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const file = new URLSearchParams(window.location.search).get('file')?.trim();
    if (file) setPendingNc(file);
  }, []);

  useEffect(() => {
    // Log the reason for this page mount — critical for diagnosing unexpected reloads.
    const nav = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined);
    const navType = nav?.type ?? 'unknown'; // 'navigate' | 'reload' | 'back_forward' | 'prerender'
    const restored = localStorage.getItem('jarvis_current_page');
    console.log(
      `%c[Jarvis Page] MOUNTED — nav type: "${navType}" | restored page: "${restored ?? 'none'}" | timestamp: ${new Date().toLocaleTimeString()}`,
      'background:#1a1a2e;color:#00d4ff;font-weight:bold;padding:2px 6px;border-radius:3px'
    );
    if (navType === 'reload') {
      console.warn('[Jarvis Page] ⚠️  This was a hard browser reload (F5 or programmatic window.location.reload).');
    } else if (navType === 'navigate') {
      console.warn('[Jarvis Page] ⚠️  This was a fresh navigation — likely Next.js HMR reconnect or iOS/Android tab jettison (browser killed the tab due to memory pressure).');
    }
  }, []);

  useEffect(() => {
    // Pre-warm the server settings cache so all child components can read
    // getCachedSetting() synchronously before their own effects run.
    loadServerSettings();
    // Listing installed apps takes seconds on Windows; do it before anyone asks to open one.
    fetch('/api/apps').catch(() => {});

    let cancelled = false;
    void (async () => {
      if (isLocalOwnerMode()) {
        setFirstRun('done');
        sessionStorage.setItem('jarvis_intro_done', '1');
        setHudReady(true);
        setContentReady(true);
        return;
      }

      // A fresh install gets the first-run experience instead of the boot intro;
      // its own hand-off reveals the interface.
      const fresh = await isFirstRunPending();
      if (cancelled) return;
      if (fresh) {
        setFirstRun('first');
        return;
      }
      setFirstRun('done');
      const deepLink = (pageFromPath(window.location.pathname) ?? 'home') !== 'home';
      const seen = sessionStorage.getItem('jarvis_intro_done');
      if (!deepLink && !seen && !isIntroAnimationDisabled()) {
        // The recorded boot-up line. Registered before anything else can start,
        // so the live Jarvis holds his greeting until it has finished.
        holdForIntroSpeech(playSfxAwait('jarvis_intro_preferences', 1));
        setShowIntro(true);
      } else {
        sessionStorage.setItem('jarvis_intro_done', '1');
        setContentReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (pageFromPath(pathname) == null && pathname !== '/') {
      window.history.replaceState({}, '', '/');
    }
    const onPop = () => {
      const page = pageFromPath(window.location.pathname);
      if (page) {
        setCurrentPage(page);
        return;
      }
      setCurrentPage('home');
      if (window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [pathname]);

  // Listen for navigate events dispatched by Jarvis functions
  useEffect(() => {
    const handler = (e: Event) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const detail = (e as CustomEvent<any>).detail ?? {};
      const page: JarvisPage = detail.page;
      if (VALID_PAGES.includes(page)) {
        // A step in a typed conversation offers the page as a button instead of
        // pulling the user out of what they are reading.
        if (holdPageSwitch(pageFromPath(window.location.pathname) ?? 'home', detail)) return;
        goTo(page);
        if (page === 'map' && detail.mapCommand) {
          setPendingMapCmd(detail.mapCommand);
        }
        if (page === 'youtube' && detail.youtubeCommand) {
          setPendingYouTubeCmd(detail.youtubeCommand);
        }
        if (page === 'manufacturing') {
          setPendingBuildModel(detail.buildModel ?? null);
          setPendingBuildMachine(detail.buildMachine ?? null);
          setPendingBuildAnnounce(detail.buildAnnounce !== false);
        }
        if (page === 'cnc' && typeof detail.ncFile === 'string' && detail.ncFile.trim()) {
          setPendingNc(detail.ncFile.trim());
        }
      }
    };
    window.addEventListener('jarvis:navigate', handler);
    return () => window.removeEventListener('jarvis:navigate', handler);
  }, [goTo]);

  // Settings → Replay
  useEffect(() => {
    const open = () => setFirstRun('replay');
    window.addEventListener(SHOW_ONBOARDING_EVENT, open);
    return () => window.removeEventListener(SHOW_ONBOARDING_EVENT, open);
  }, []);

  const handleFirstRunComplete = () => {
    sessionStorage.setItem('jarvis_intro_done', '1');
    setFirstRun('done');
    setContentReady(true);
  };

  const handleIntroComplete = () => {
    sessionStorage.setItem('jarvis_intro_done', '1');
    window.electron?.startupMark?.('intro-done');
    setShowIntro(false);
  };

  return (
    <main className="min-h-screen bg-black text-white overflow-hidden relative">
      {/* Home layer — always mounted so audio/AI session persists across pages.
          JarvisAssistant becomes a compact corner visualizer when on other pages. */}
      <div style={{ opacity: contentReady ? 1 : 0, transition: 'none' }}>
        {/* Not mounted during first run: it starts a voice call on mount, and
            nobody should be greeted (or billed) from behind the tour. */}
        {(firstRun === 'done' || firstRun === 'replay') && (
          <JarvisAssistant
            compact={currentPage !== 'home' && currentPage !== 'round-display'}
            roundDisplay={currentPage === 'round-display'}
            hideVisuals={currentPage === 'message'}
          />
        )}
      </div>

      {/* Frame around the home screen: top rail, corner brackets, rulers */}
      {contentReady && currentPage === 'home' && <HomeHud />}

      {/* HUD widgets — sit behind page overlays, hidden on round display */}
      {currentPage !== 'round-display' && <HUDLayer scanReady={(contentReady || hudReady) && !standby} />}

      {/* Page overlays — slide in over the home layer */}
      <AnimatePresence mode="wait">
        {currentPage === 'news' && (
          <NewsPage key="news" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'map' && (
          <MapPage
            key="map"
            onNavigateHome={() => goTo('home')}
            pendingCommand={pendingMapCmd}
            onPendingCommandConsumed={() => setPendingMapCmd(null)}
          />
        )}
        {currentPage === 'calendar' && (
          <CalendarPage key="calendar" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'home-assistant' && (
          <HomeAssistantPage key="home-assistant" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === '3d-printers' && (
          <PrinterPage key="3d-printers" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'music' && (
          <MusicPage key="music" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'manufacturing' && (
          <ManufacturingPage
            key="manufacturing"
            onNavigateHome={() => goTo('home')}
            initialModel={pendingBuildModel}
            initialMachineId={pendingBuildMachine}
            initialAnnounce={pendingBuildAnnounce}
          />
        )}
        {currentPage === 'social' && (
          <SocialMediaPage key="social" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'audio-test' && (
          <AudioTestPage key="audio-test" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'automations' && (
          <AutomationsPage key="automations" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'youtube' && (
          <YouTubePage
            key="youtube"
            onNavigateHome={() => goTo('home')}
            pendingCommand={pendingYouTubeCmd}
            onPendingCommandConsumed={() => setPendingYouTubeCmd(null)}
          />
        )}
        {currentPage === 'devices' && (
          <DevicesPage key="devices" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'skills' && (
          <SkillsPage key="skills" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'memory' && (
          <MemoryPage key="memory" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'projects' && (
          <ProjectsPage key="projects" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'message' && (
          <MessagePage key="message" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'cockpit' && (
          <CockpitPage key="cockpit" onNavigateHome={() => goTo('home')} />
        )}
        {currentPage === 'cnc' && (
          <CncPage key="cnc" onNavigateHome={() => goTo('home')} initialQuery={pendingNc} />
        )}
      </AnimatePresence>

      {/* Every particle effect (widgets being built, tool data flows, ambient
          dust) is drawn on this one canvas. */}
      {currentPage !== 'message' && <ParticleLayer home={currentPage === 'home'} />}

      {/* Global chrome — settings cog, palette, toasts, ambient, lock */}
      {contentReady && (
        <>
          <AutomationListener />
          <SceneLayer />
          <SecurityCameraKeeper />
          <SpeakerBridge />
          {currentPage !== 'message' && <SettingsCog />}
          <QuickMessage />
          <CommandPalette />
          <NotificationLayer />
          <AgentApprovalPrompt />
          <ComputerGate />
          {!isLocalOwnerMode() && <AccessController />}
          <UpdateNotice />
          <AmbientMode />
          <ModuleInstallLayer />
          <LockController />
        </>
      )}

      {/* Intro overlay */}
      <AnimatePresence>
        {showIntro && (
          <IntroAnimation
            onComplete={handleIntroComplete}
            onWidgetsCovering={() => setHudReady(true)}
            onFadeStart={() => setContentReady(true)}
          />
        )}
      </AnimatePresence>

      {/* A108: what Jarvis says while the dashboard assembles itself on a first arrival. */}
      <ArrivalCaption />

      {/* First run — sits above the sign-in gate, which handles anyone who
          skipped signing in once it hands over. */}
      <AnimatePresence>
        {!isLocalOwnerMode() && (firstRun === 'first' || firstRun === 'replay') && (
          <FirstRunExperience
            key="first-run"
            replay={firstRun === 'replay'}
            onComplete={handleFirstRunComplete}
          />
        )}
      </AnimatePresence>

      {/* Account gate. Held while the intro or the first-run tour plays, so
          everyone sees the intro first; it appears as the intro starts to fade
          (or when the tour hands over), before the interface is usable. */}
      {!isLocalOwnerMode() && <SignInGate held={firstRun !== 'done' || (showIntro && !contentReady)} />}
    </main>
  );
}
