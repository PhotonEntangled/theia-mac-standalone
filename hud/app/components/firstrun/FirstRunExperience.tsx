'use client';

import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { sfx } from '../../lib/sfx';
import { markFirstRunDone } from '../../lib/firstRun';
import { firstRunCompleted, firstRunStarted, firstRunStepLeft, firstRunStepReached } from '../../lib/firstRunMilestones';
import { stopTourLine } from '../../lib/tourVoice';
import { requestArrivalSequence } from '../../lib/arrivalSequence';
import { loadServerSettings, saveServerSettings } from '../../lib/serverSettings';
import { WAKE_WORD_CHOICE_EVENT, withWakeWord, type WakeWordChoiceDetail } from '../../lib/wakeWordChoice';
import { BootScene, CHAPTERS, ChapterScene } from './TourScenes';
import { AccountScene, OnlineScene, SuiteScene } from './SetupScenes';
import { Backdrop, GhostButton, Icon } from './visuals';

type Step =
  | { kind: 'boot' }
  | { kind: 'tour'; index: number }
  | { kind: 'account' }
  | { kind: 'suite' }
  | { kind: 'online' };

const RAIL = ['Voice', 'HUD', 'Navigate', 'Action', 'Account', 'Suite', 'Online'];

function railIndex(step: Step): number {
  switch (step.kind) {
    case 'boot': return -1;
    case 'tour': return step.index;
    case 'account': return 4;
    case 'suite': return 5;
    case 'online': return 6;
  }
}

/** A95: the step's name in the first-run milestones (firstRunMilestones.ts). */
function stepId(step: Step): string {
  return step.kind === 'tour' ? `tour-${CHAPTERS[step.index]?.id}` : step.kind;
}

/**
 * The first thing a new user sees: a boot sequence, a short guided tour, sign-in,
 * connecting their first apps, and a hand-off into the live interface. Plays
 * before sign-in on a fresh install, and again from Settings → Replay.
 */
export function FirstRunExperience({ replay = false, onComplete }: { replay?: boolean; onComplete: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'boot' });
  const [signedIn, setSignedIn] = useState(false);
  const [connected, setConnected] = useState<string[]>([]);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    firstRunStarted(replay); // A95; a replay records nothing
  }, [replay]);

  useEffect(() => {
    sfx('intro_sfx', 0.6);
    const t = window.setTimeout(() => sfx('loading', 0.5), 450);
    return () => { window.clearTimeout(t); stopTourLine(); };
  }, []);

  const go = useCallback((next: Step) => {
    sfx('switch_interface', 0.35, 1.4);
    stopTourLine();
    firstRunStepReached(stepId(next));
    setStep(next);
  }, []);

  const tourNext = useCallback(() => {
    if (step.kind !== 'tour') return;
    firstRunStepLeft(stepId(step), 'finished');
    go(step.index < CHAPTERS.length - 1 ? { kind: 'tour', index: step.index + 1 } : { kind: 'account' });
  }, [step, go]);

  const tourBack = useCallback(() => {
    if (step.kind !== 'tour' || step.index === 0) return;
    go({ kind: 'tour', index: step.index - 1 });
  }, [step, go]);

  useEffect(() => {
    if (step.kind !== 'tour') return;
    const onKey = (e: KeyboardEvent) => {
      // Enter on a focused button already clicks it; handling it here too would skip a chapter.
      if (e.key === 'Enter' && (e.target as HTMLElement | null)?.tagName === 'BUTTON') return;
      if (e.key === 'ArrowRight' || e.key === 'Enter') tourNext();
      if (e.key === 'ArrowLeft') tourBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step.kind, tourNext, tourBack]);

  const engage = async (location: string, wakeWord: boolean | null) => {
    sfx('select_confirm', 0.7);
    sfx('intro2', 0.6);
    if (wakeWord !== null) {
      try {
        // The server copy wins when the assistant loads its settings, so the
        // choice is laid over that copy; everything else saved is kept.
        const server = await Promise.race([
          loadServerSettings(),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
        ]);
        const saved = server?.jarvis_settings ?? localStorage.getItem('jarvis_settings');
        const next = withWakeWord(saved, wakeWord);
        if (next) {
          localStorage.setItem('jarvis_settings', next);
          await saveServerSettings({ jarvis_settings: next });
          // On a replay the assistant is already on screen and holds its own copy.
          window.dispatchEvent(new CustomEvent<WakeWordChoiceDetail>(WAKE_WORD_CHOICE_EVENT, { detail: { enabled: wakeWord } }));
        }
      } catch { /* the wake word stays as it was; Settings has the same switch */ }
    }
    if (location) {
      try {
        localStorage.setItem('jarvis_weather_location', location);
        await saveServerSettings({ jarvis_weather_location: location });
      } catch { /* the weather widget falls back to geolocation */ }
    }
    if (!replay) {
      markFirstRunDone();
      // A108: the dashboard assembles itself on this first arrival, once per machine.
      requestArrivalSequence();
    }
    firstRunCompleted();
    setLeaving(true);
    window.setTimeout(onComplete, 1100);
  };

  const rail = railIndex(step);
  const sceneKey = step.kind === 'tour' ? `tour-${step.index}` : step.kind;

  return (
    <motion.div
      className="fixed inset-0 z-[10001] overflow-hidden text-white"
      style={{
        // The same field as .jv-page, written out so the scenes keep their own stacking.
        background:
          'radial-gradient(60% 50% at 12% 0%, rgba(var(--accent-rgb), 0.16) 0%, transparent 60%), radial-gradient(50% 45% at 100% 100%, rgba(var(--accent-rgb), 0.08) 0%, transparent 65%), var(--jv-void)',
      }}
      initial={{ opacity: 0 }}
      animate={leaving ? { opacity: 0, scale: 1.08, filter: 'blur(10px)' } : { opacity: 1 }}
      transition={{ duration: leaving ? 1.05 : 0.5, ease: 'easeInOut' }}
    >
      <Backdrop />

      {/* A flash as the interface takes over */}
      {leaving && (
        <motion.div
          className="pointer-events-none absolute inset-0"
          style={{ background: 'radial-gradient(circle at center, rgba(var(--accent-rgb),0.55), transparent 60%)' }}
          initial={{ opacity: 0, scale: 0.4 }}
          animate={{ opacity: [0, 1, 0], scale: 1.6 }}
          transition={{ duration: 1 }}
        />
      )}

      {/* Progress rail */}
      {rail >= 0 && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="absolute left-1/2 top-7 z-20 flex -translate-x-1/2 items-center gap-2"
        >
          {RAIL.map((label, k) => (
            <div key={label} className="flex flex-col items-center gap-1.5">
              <div className="h-[3px] w-12 overflow-hidden rounded-full bg-white/10">
                <motion.div
                  className="h-full bg-[rgb(var(--accent-rgb))]"
                  style={{ boxShadow: '0 0 8px rgba(var(--accent-rgb),0.9)' }}
                  initial={false}
                  animate={{ width: k < rail ? '100%' : k === rail ? '100%' : '0%', opacity: k === rail ? 1 : 0.55 }}
                  transition={{ duration: 0.5 }}
                />
              </div>
              <span className={`font-mono text-[8px] uppercase tracking-[0.2em] ${k === rail ? 'text-[var(--jv-ink)]' : 'text-white/25'}`}>{label}</span>
            </div>
          ))}
        </motion.div>
      )}

      <div className="absolute inset-0 pt-16 pb-24">
        <AnimatePresence mode="wait">
          <motion.div
            key={sceneKey}
            className="h-full w-full overflow-y-auto"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.25 } }}
          >
            {step.kind === 'boot' && <BootScene onBegin={() => { firstRunStepLeft('boot', 'finished'); go({ kind: 'tour', index: 0 }); }} />}
            {step.kind === 'tour' && <ChapterScene chapter={CHAPTERS[step.index]} />}
            {step.kind === 'account' && (
              <AccountScene onDone={(ok) => { setSignedIn(ok); firstRunStepLeft('account', ok ? 'finished' : 'skipped'); go(ok ? { kind: 'suite' } : { kind: 'online' }); }} />
            )}
            {step.kind === 'suite' && <SuiteScene onDone={(apps) => { setConnected(apps); firstRunStepLeft('suite', apps.length ? 'finished' : 'skipped'); go({ kind: 'online' }); }} />}
            {step.kind === 'online' && <OnlineScene signedIn={signedIn} connected={connected} onEngage={(loc, wake) => void engage(loc, wake)} />}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Tour controls */}
      {step.kind === 'tour' && (
        <div className="absolute inset-x-0 bottom-8 z-20 flex items-center justify-between px-10 md:px-20">
          <GhostButton onClick={() => { firstRunStepLeft(stepId(step), 'skipped'); go({ kind: 'account' }); }}>Skip tour</GhostButton>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={tourBack}
              disabled={step.index === 0}
              aria-label="Back"
              className="flex h-11 w-11 rotate-180 items-center justify-center rounded-full border border-[rgba(var(--accent-rgb),0.25)] text-[var(--jv-ink)] transition-colors hover:border-[rgba(var(--accent-rgb),0.6)] disabled:opacity-20"
            >
              <Icon name="arrow" size={18} />
            </button>
            <motion.button
              type="button"
              onClick={tourNext}
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              className="flex items-center gap-3 rounded-full border border-[rgba(var(--accent-rgb),0.55)] bg-[rgba(var(--accent-rgb),0.15)] px-6 py-3 font-mono text-xs font-semibold uppercase tracking-[0.25em] text-[var(--jv-ink)] [backdrop-filter:blur(12px)]"
              style={{ boxShadow: '0 0 24px rgba(var(--accent-rgb),0.25), inset 0 1px 0 rgba(255,255,255,0.18)' }}
            >
              {step.index < CHAPTERS.length - 1 ? 'Next' : 'Set up'}
              <Icon name="arrow" size={16} />
            </motion.button>
          </div>
        </div>
      )}

      {replay && !leaving && (
        <button
          type="button"
          onClick={() => { setLeaving(true); window.setTimeout(onComplete, 600); }}
          className="absolute right-6 top-6 z-30 font-mono text-[10px] uppercase tracking-[0.3em] text-white/30 hover:text-white"
        >
          Close
        </button>
      )}
    </motion.div>
  );
}
