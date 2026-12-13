'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  BOOT_PROJECT_ID,
  SCENE_EVENT,
  SCRIPTED_ENDED_EVENT,
  DONE_LINE,
  FOLLOW_UP_LINE,
  sendScene,
  type SceneDetail,
  type ShopItem,
} from '../../lib/workshopScene';
import { prefetchAutomationSpeech, speakScripted, type Automation } from '../../lib/automations';
import { sendProjectsCommand } from '../../lib/projects';
import { BootHologram } from './BootHologram';
import { OrderParts } from './OrderParts';
import { WorkshopTools } from './WorkshopTools';
import { BudgetCard } from './BudgetCard';
import { AppPicker } from './AppPicker';
import { TemuShopping } from './TemuShopping';
import { GiftPopup } from './GiftPopup';

/**
 * Runs the boot-build scene. Each step is started by a `jarvis:workshop-scene`
 * event (from an automation, a button, or the keys below). The order step
 * carries on by itself: parts → Send to PCBWay → confirmation → Jarvis says he
 * cannot find an electromagnet → the confirmation clears.
 *
 * The workbench scene is one step, `shop`: the budget card is tapped → Jarvis
 * goes along the store apps and stops on Temu → Temu opens → the order. The
 * `gifts` step, later, pops up the $0 phone chargers.
 *
 * Keys, for filming without the voice:  Ctrl+Alt+1 boot · 2 order · 3 tools ·
 * 4 card · 5 shop · 6 gifts · 0 clear.
 */

/** From the card tap to the store apps appearing. */
const APPS_AFTER_CARD_MS = 2300;
/** The card and order clear this long after the Temu order is placed. */
const CLEAR_AFTER_SHOP_MS = 600;

/** The pause between the confirmation settling and Jarvis's next line. */
const PAUSE_BEFORE_LINE_MS = 500;
/** The confirmation stays this long after he finishes the line. */
const CLEAR_AFTER_LINE_MS = 3000;
/** If the line never reports finishing (voice still loading), clear anyway. */
const CLEAR_FALLBACK_MS = 12000;

/** The shopping run is off, so nothing fills the empty places on the tool shelf. */
const NOTHING_ACQUIRED: Record<string, string> = {};

const goTo = (page: string) =>
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page } }));

export function SceneLayer() {
  const [boot, setBoot] = useState(false);
  const [order, setOrder] = useState<{ run: number; followUp: boolean } | null>(null);
  const [tools, setTools] = useState(false);
  const [card, setCard] = useState<'off' | 'intro' | 'instant'>('off');
  const [budget, setBudget] = useState(100);
  const [shop, setShop] = useState<{ run: number; stage: 'card' | 'apps' | 'temu' } | null>(null);
  const [spent, setSpent] = useState(0);
  const [gifts, setGifts] = useState(false);

  const timers = useRef<number[]>([]);
  const awaitingLine = useRef(false);
  const cardRef = useRef(card);
  useEffect(() => { cardRef.current = card; }, [card]);
  const orderRef = useRef(order);
  useEffect(() => { orderRef.current = order; }, [order]);

  const later = (ms: number, fn: () => void) => { timers.current.push(window.setTimeout(fn, ms)); };
  const clearTimers = () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current = []; };

  const showCard = useCallback(() => {
    awaitingLine.current = false;
    if (cardRef.current === 'off') setCard('intro');
  }, []);

  useEffect(() => {
    const onScene = (e: Event) => {
      const detail = (e as CustomEvent<SceneDetail>).detail;
      if (!detail) return;
      switch (detail.step) {
        case 'boot':
          clearTimers();
          awaitingLine.current = false;
          setOrder(null);
          goTo('projects');
          sendProjectsCommand({ command: 'open', id: BOOT_PROJECT_ID });
          setBoot(true);
          // Have the next line ready in his voice before it is needed.
          void prefetchAutomationSpeech([{ reply: FOLLOW_UP_LINE } as Automation, { reply: DONE_LINE } as Automation]);
          break;
        case 'order':
          clearTimers();
          awaitingLine.current = false;
          setBoot(false); setTools(false); setCard('off'); setShop(null); setGifts(false);
          goTo('home');
          if (detail.say) speakScripted(DONE_LINE);
          setOrder((o) => ({ run: (o?.run ?? 0) + 1, followUp: detail.followUp !== false }));
          void prefetchAutomationSpeech([{ reply: FOLLOW_UP_LINE } as Automation, { reply: DONE_LINE } as Automation]);
          break;
        case 'tools':
          setBoot(false);
          setTools(true);
          break;
        case 'card':
          if (typeof detail.budget === 'number') setBudget(detail.budget);
          showCard();
          break;
        case 'shop':
          clearTimers();
          awaitingLine.current = false;
          setBoot(false); setOrder(null); setTools(false); setGifts(false);
          if (typeof detail.budget === 'number') setBudget(detail.budget);
          setSpent(0);
          goTo('home');
          setCard('off');
          // Off and on again, so the tap plays even if the card was already up.
          later(60, () => setCard('intro'));
          setShop((sh) => ({ run: (sh?.run ?? 0) + 1, stage: 'card' }));
          later(APPS_AFTER_CARD_MS, () => setShop((sh) => (sh ? { ...sh, stage: 'apps' } : sh)));
          break;
        case 'gifts':
          later(Math.max(0, detail.delayMs ?? 0), () => { goTo('home'); setGifts(true); });
          break;
        case 'close':
          clearTimers();
          awaitingLine.current = false;
          setBoot(false); setOrder(null); setTools(false); setCard('off'); setShop(null); setSpent(0); setGifts(false);
          break;
      }
    };
    const onLineEnded = () => {
      if (!awaitingLine.current) return;
      awaitingLine.current = false;
      later(CLEAR_AFTER_LINE_MS, () => setOrder(null));
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.altKey) return;
      const step = ({ Digit1: 'boot', Digit2: 'order', Digit3: 'tools', Digit4: 'card', Digit5: 'shop', Digit6: 'gifts', Digit0: 'close' } as const)[e.code as 'Digit1'];
      if (!step) return;
      e.preventDefault();
      sendScene({ step });
    };
    window.addEventListener(SCENE_EVENT, onScene);
    window.addEventListener(SCRIPTED_ENDED_EVENT, onLineEnded);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(SCENE_EVENT, onScene);
      window.removeEventListener(SCRIPTED_ENDED_EVENT, onLineEnded);
      window.removeEventListener('keydown', onKey);
      clearTimers();
    };
  }, [showCard]);

  // The order is confirmed on screen. It stays up while Jarvis says his line.
  const orderConfirmed = useCallback(() => {
    if (!orderRef.current?.followUp) {
      later(CLEAR_AFTER_LINE_MS, () => setOrder(null));
      return;
    }
    later(PAUSE_BEFORE_LINE_MS, () => {
      awaitingLine.current = true;
      speakScripted(FOLLOW_UP_LINE);
      later(CLEAR_FALLBACK_MS, () => { if (awaitingLine.current) { awaitingLine.current = false; setOrder(null); } });
    });
  }, []);

  const onBuy = useCallback((item: ShopItem) => setSpent((n) => n + item.price), []);
  const shopDone = useCallback(() => {
    setShop(null);
    later(CLEAR_AFTER_SHOP_MS, () => setCard('off'));
  }, []);

  return (
    <>
      <AnimatePresence>
        {boot && <BootHologram key="boot" onClose={() => setBoot(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {order && <OrderParts key={`order-${order.run}`} onConfirmed={orderConfirmed} onClose={() => { awaitingLine.current = false; setOrder(null); }} />}
      </AnimatePresence>
      <AnimatePresence>
        {tools && <WorkshopTools key="tools" acquired={NOTHING_ACQUIRED} onClose={() => setTools(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {shop?.stage === 'apps' && (
          <AppPicker key={`apps-${shop.run}`} onDone={() => setShop((sh) => (sh ? { ...sh, stage: 'temu' } : sh))} />
        )}
      </AnimatePresence>
      {shop?.stage === 'temu' && <TemuShopping key={`temu-${shop.run}`} budget={budget} onBuy={onBuy} onDone={shopDone} />}
      <AnimatePresence>
        {gifts && <GiftPopup key="gifts" onClose={() => setGifts(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {card !== 'off' && <BudgetCard key="card" budget={budget} spent={spent} instant={card === 'instant'} onClose={() => setCard('off')} />}
      </AnimatePresence>
    </>
  );
}
