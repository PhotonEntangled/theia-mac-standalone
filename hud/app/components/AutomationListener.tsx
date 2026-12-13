'use client';

/**
 * Keeps the voice agent supplied with the user's automations.
 *
 * The agent fires them itself by calling `run_automation`, so this component
 * does not normally speak: it loads the rules, renders their audio ahead of
 * time, and announces later edits to a session already under way — the trigger
 * list itself reaches the agent through its system prompt. Matching here is only
 * a safety net for when the agent misses a cue *and* says nothing at all —
 * anything more eager ends up talking over Jarvis's own reply.
 */

import { useEffect, useRef } from 'react';
import {
  fetchAutomations,
  fireAutomation,
  matchCue,
  motionWindowAllows,
  prefetchAutomationSpeech,
  rewarmAutomationSpeech,
  publishAutomationBriefing,
  scheduleIsDue,
  scheduleStamp,
  setLoadedAutomations,
  triggerKindOf,
  type Automation,
} from '../lib/automations';

const COOLDOWN_MS = 2200;
const SCHEDULE_TICK_MS = 15000;
const MOTION_TICK_MS = 2000;
const SCHEDULE_FIRED_KEY = 'jarvis-automation-schedule-fired';

function readScheduleFired(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SCHEDULE_FIRED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

export function AutomationListener() {
  const rulesRef = useRef<Automation[]>([]);
  const lastFire = useRef(0);
  const pendingRef = useRef<{ rule: Automation; timer: number } | null>(null);
  const seenMotion = useRef<Record<string, number>>({});
  const motionPrimed = useRef(false);
  const cameraRanToday = useRef<Record<string, string>>({});

  useEffect(() => {
    let alive = true;

    // A session reads the rules into its system prompt as it connects, so only
    // an edit made *during* a conversation needs announcing.
    const load = (announce: boolean) => {
      void fetchAutomations().then((account) => {
        if (!alive) return;
        rulesRef.current = account.automations;
        setLoadedAutomations(account.automations);
        if (announce) publishAutomationBriefing(account.automations);
        void prefetchAutomationSpeech(account.automations);
      });
    };
    load(false);

    const onChanged = () => load(true);

    window.addEventListener('jarvis:automations-changed', onChanged);
    // Coming out of standby: make sure the rules and their recorded lines are in hand again.
    const onStandby = (e: Event) => {
      if ((e as CustomEvent<{ active?: boolean }>).detail?.active !== false) return;
      if (rulesRef.current.length === 0) load(false);
      else { setLoadedAutomations(rulesRef.current); rewarmAutomationSpeech(); }
    };
    window.addEventListener('jarvis:ambient-state', onStandby);
    const unsub = window.electron?.auth?.onChanged?.(() => load(true));

    return () => {
      alive = false;
      window.removeEventListener('jarvis:automations-changed', onChanged);
      window.removeEventListener('jarvis:ambient-state', onStandby);
      unsub?.();
    };
  }, []);

  useEffect(() => {
    const cancelPending = () => {
      if (!pendingRef.current) return;
      window.clearTimeout(pendingRef.current.timer);
      pendingRef.current = null;
    };

    const onTranscript = (e: Event) => {
      const detail = (e as CustomEvent<{ role?: string; text?: string }>).detail;
      if (!detail?.text) return;

      // Jarvis answered in his own words. Whatever the cue was, it is his turn
      // now — playing a clip on top of it is the double-voice problem.
      if (detail.role !== 'user') {
        cancelPending();
        return;
      }

      if (Date.now() - lastFire.current < COOLDOWN_MS) return;
      const hit = matchCue(detail.text).rule;
      if (!hit) return;

      // Played at once. The line is already recorded, so there is nothing to
      // wait for, and waiting for Jarvis to pick the cue up himself is what
      // made scripted lines slow. If he does pick it up as well, the second
      // run is dropped by fireAutomation, so it is never said twice.
      cancelPending();
      lastFire.current = Date.now();
      void fireAutomation(hit);
    };

    // The agent took the cue itself, which is the intended path.
    const onFired = () => {
      cancelPending();
      lastFire.current = Date.now();
    };

    window.addEventListener('jarvis:transcript', onTranscript);
    window.addEventListener('jarvis:automation-fired', onFired);

    const tickSchedule = () => {
      const now = new Date();
      const fired = readScheduleFired();
      let changed = false;
      for (const rule of rulesRef.current) {
        if (!scheduleIsDue(rule, now)) continue;
        const stamp = scheduleStamp(rule, now);
        if (fired[rule.id] === stamp) continue;
        fired[rule.id] = stamp;
        changed = true;
        void fireAutomation(rule, 'schedule');
      }
      if (changed) {
        try { localStorage.setItem(SCHEDULE_FIRED_KEY, JSON.stringify(fired)); } catch { /* storage full */ }
      }
    };
    tickSchedule();
    const scheduleTimer = window.setInterval(tickSchedule, SCHEDULE_TICK_MS);

    const tickMotion = async () => {
      // Only ask about cameras while an automation is waiting on one. Without
      // this the camera list was fetched every two seconds for nothing.
      if (!rulesRef.current.some((rule) => rule.enabled && triggerKindOf(rule) === 'camera')) {
        // Start fresh when a camera automation is switched on, so old motion cannot fire it.
        motionPrimed.current = false;
        return;
      }
      let cameras: Array<{ id: string; name: string; motionAt?: number }> = [];
      try {
        const res = await fetch('/api/security/cameras', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { cameras?: Array<{ id: string; name: string; motionAt?: number }> };
        cameras = data.cameras ?? [];
      } catch {
        return;
      }
      if (!motionPrimed.current) {
        motionPrimed.current = true;
        for (const cam of cameras) seenMotion.current[cam.id] = cam.motionAt ?? 0;
        return;
      }
      const now = new Date();
      for (const cam of cameras) {
        const at = cam.motionAt ?? 0;
        if (!at || seenMotion.current[cam.id] === at) continue;
        seenMotion.current[cam.id] = at;
        if (Date.now() - at > 30_000) continue;
        const rules = rulesRef.current.filter((rule) => {
          if (!rule.enabled || triggerKindOf(rule) !== 'camera') return false;
          const sameCamera = rule.cameraId ? rule.cameraId === cam.id : rule.cameraName === cam.name;
          return sameCamera && motionWindowAllows(rule, now);
        });
        if (!rules.length) continue;
        const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        for (const rule of rules) {
          if (cameraRanToday.current[rule.id] === day) continue;
          let run = false;
          try {
            const res = await fetch('/api/automations/camera-day', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ruleId: rule.id }),
            });
            const body = (await res.json()) as { run?: boolean };
            run = res.ok && body.run === true;
            if (res.ok) cameraRanToday.current[rule.id] = day;
          } catch {
            run = false;
          }
          if (run) void fireAutomation(rule, 'camera');
        }
      }
    };
    void tickMotion();
    const motionTimer = window.setInterval(() => void tickMotion(), MOTION_TICK_MS);

    return () => {
      window.removeEventListener('jarvis:transcript', onTranscript);
      window.removeEventListener('jarvis:automation-fired', onFired);
      window.clearInterval(scheduleTimer);
      window.clearInterval(motionTimer);
      cancelPending();
    };
  }, []);

  return null;
}
