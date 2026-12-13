'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { GIFT_ITEMS, SHOP_ITEMS, SHOP_TOTAL, money, type ShopItem } from '../../lib/workshopScene';
import { BrandLogo } from './BrandLogo';
import { ProductImage } from './ProductImage';
import { sfx } from '../../lib/sfx';

/**
 * Jarvis shopping on Temu for the video: a store screen on the left, his
 * cursor picking things, each one flying into the cart on the right.
 * It is an animation. Nothing is opened, ordered or paid for.
 *
 * It fades in under the app picker as that fades out; the store and cart are
 * sliding in from the first frame.
 */

const ORANGE = '#fb7701';
/** The store and cart slide in straight away; there is no opening screen. */
const SPLASH_MS = 120;
const ITEM_MS = 1180;
const PRESS_MS = 560;
const FLY_MS = 560;
const HOLD_MS = 2800;

interface Flight { i: number; x: number; y: number; w: number; tx: number; ty: number }

export function TemuShopping({
  budget,
  onBuy,
  onDone,
}: {
  budget: number;
  onBuy: (item: ShopItem) => void;
  onDone: () => void;
}) {
  const [stage, setStage] = useState<'splash' | 'browse' | 'checkout' | 'placed'>('splash');
  const [active, setActive] = useState(-1);
  const [pressed, setPressed] = useState(-1);
  const [added, setAdded] = useState<number[]>([]);
  const [flights, setFlights] = useState<Flight[]>([]);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [leaving, setLeaving] = useState(false);

  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const imgRefs = useRef<(HTMLDivElement | null)[]>([]);
  const cartRef = useRef<HTMLDivElement>(null);
  const cb = useRef({ onBuy, onDone });
  useEffect(() => { cb.current = { onBuy, onDone }; }, [onBuy, onDone]);

  useEffect(() => {
    const timers: number[] = [];
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    sfx('app_open', 0.9);
    at(SPLASH_MS, () => { setStage('browse'); sfx('hologram', 0.6); });
    const t0 = SPLASH_MS + 850;
    SHOP_ITEMS.forEach((item, i) => {
      const t = t0 + i * ITEM_MS;
      at(t, () => { setActive(i); sfx('tick', 0.5, 1 + i * 0.05); });
      at(t + PRESS_MS, () => {
        setPressed(i);
        sfx('select', 0.7);
        const from = imgRefs.current[i]?.getBoundingClientRect();
        const to = cartRef.current?.getBoundingClientRect();
        if (from && to) {
          setFlights((f) => [...f, { i, x: from.left, y: from.top, w: from.width, tx: to.left + to.width * 0.2, ty: to.top + 70 + i * 34 }]);
        }
      });
      at(t + PRESS_MS + FLY_MS, () => {
        setAdded((a) => [...a, i]);
        setFlights((f) => f.filter((x) => x.i !== i));
        cb.current.onBuy(item);
        sfx('data', 0.5, 1.1 + i * 0.06);
      });
    });
    const end = t0 + SHOP_ITEMS.length * ITEM_MS + 200;
    at(end, () => { setActive(-1); setStage('checkout'); sfx('command', 0.7); });
    at(end + 950, () => { setStage('placed'); sfx('command_done', 1); });
    at(end + 950 + HOLD_MS, () => setLeaving(true));
    at(end + 950 + HOLD_MS + 500, () => cb.current.onDone());
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  // Jarvis types what he is looking for, and his cursor goes to it.
  useEffect(() => {
    if (active < 0) return;
    const name = SHOP_ITEMS[active].name.toLowerCase();
    let n = 0;
    const id = window.setInterval(() => {
      n += 2;
      setQuery(name.slice(0, n));
      if (n >= name.length) window.clearInterval(id);
    }, 24);
    const rect = cardRefs.current[active]?.getBoundingClientRect();
    if (rect) setCursor({ x: rect.left + rect.width * 0.62, y: rect.top + rect.height * 0.86 });
    return () => window.clearInterval(id);
  }, [active]);

  const spent = added.reduce((sum, i) => sum + SHOP_ITEMS[i].price, 0);
  const placed = stage === 'placed';

  return (
    <motion.div
      className="fixed inset-0 z-[66] overflow-hidden"
      initial={{ opacity: 0 }}
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: 0.45 }}
      style={{
        fontFamily: 'Arial, Helvetica, sans-serif',
        background:
          'radial-gradient(circle at 58% 50%, rgba(251,119,1,0.10) 0, rgba(20,8,0,0.55) 30vmin, rgba(12,5,0,0.9) 100%)',
      }}
    >
      {/* Deal tags drifting up behind everything */}
      {Array.from({ length: 12 }, (_, i) => (
        <motion.div
          key={i}
          className="pointer-events-none absolute"
          initial={{ y: '110vh', opacity: 0 }}
          animate={{ y: '-20vh', opacity: [0, 0.5, 0.5, 0] }}
          transition={{ duration: 5 + (i % 4), delay: 0.6 + i * 0.55, repeat: Infinity, ease: 'linear' }}
          style={{
            left: `${46 + ((i * 37) % 50)}vw`,
            padding: '0.3em 0.7em',
            borderRadius: 6,
            background: ORANGE,
            color: '#fff',
            fontWeight: 900,
            fontSize: `clamp(12px, ${0.9 + (i % 3) * 0.5}vw, 30px)`,
            rotate: (i % 2 ? 1 : -1) * (6 + (i % 5) * 3),
          }}
        >
          -{55 + ((i * 13) % 40)}%
        </motion.div>
      ))}

      {/* The store */}
      <motion.div
        className="absolute flex flex-col overflow-hidden"
        initial={{ x: '-60vw', rotate: -4 }}
        animate={stage === 'splash' ? { x: '-60vw', rotate: -4 } : { x: 0, rotate: 0 }}
        transition={{ type: 'spring', stiffness: 120, damping: 19 }}
        style={{
          left: '3vw', top: '5vh', width: '42vw', height: '90vh',
          borderRadius: 'clamp(18px, 2vw, 34px)',
          background: '#fff8f1',
          boxShadow: `0 0 0 clamp(5px, 0.5vw, 9px) #15100c, 0 0 90px -10px ${ORANGE}, 0 40px 80px -30px #000`,
        }}
      >
        <div style={{ background: ORANGE, padding: '1.6vh 1.4vw 1.4vh', flex: 'none' }}>
          <div className="flex items-center" style={{ gap: '1vw' }}>
            <BrandLogo brand="temu" height="clamp(40px, 6.4vh, 76px)" />
            <div className="flex min-w-0 flex-1 items-center" style={{ background: '#fff', borderRadius: 999, height: 'clamp(30px, 4.6vh, 52px)', padding: '0 1.1vw', gap: '0.6vw' }}>
              <svg viewBox="0 0 24 24" width="1.2em" height="1.2em" fill="none" stroke="#222" strokeWidth="2.6" strokeLinecap="round" style={{ flex: 'none', fontSize: 'clamp(12px, 1.1vw, 18px)' }}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></svg>
              <span className="truncate" style={{ color: '#222', fontSize: 'clamp(12px, 1.1vw, 18px)', fontWeight: 600 }}>
                {query}
                <span className="temu-caret">|</span>
              </span>
            </div>
            <div className="relative" style={{ flex: 'none', color: '#fff' }}>
              <svg viewBox="0 0 24 24" width="clamp(24px, 2.3vw, 40px)" height="clamp(24px, 2.3vw, 40px)" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4h3l2.4 11h10.2L21 7H7" /><circle cx="9.5" cy="19" r="1.5" /><circle cx="17.5" cy="19" r="1.5" /></svg>
              <motion.span
                key={added.length}
                initial={{ scale: 1.9 }}
                animate={{ scale: 1 }}
                className="absolute flex items-center justify-center"
                style={{ top: '-22%', right: '-28%', minWidth: '1.5em', height: '1.5em', borderRadius: 999, background: '#fff', color: ORANGE, fontWeight: 900, fontSize: 'clamp(10px, 0.9vw, 15px)' }}
              >
                {added.length}
              </motion.span>
            </div>
          </div>
          <div className="flex items-center justify-between" style={{ marginTop: '1.1vh', color: '#fff', fontWeight: 800, fontSize: 'clamp(10px, 0.9vw, 15px)', letterSpacing: '0.04em' }}>
            <span>⚡ Lightning deals · Workshop</span>
            <span>Budget {money(budget)} · Free shipping</span>
          </div>
        </div>

        <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: 'repeat(4, 1fr)', gridTemplateRows: 'repeat(2, 1fr)', gap: '0.8vw', padding: '1vw' }}>
          {SHOP_ITEMS.map((item, i) => {
            const isActive = active === i;
            const isAdded = added.includes(i) || pressed === i;
            return (
              <motion.div
                key={item.id}
                ref={(el) => { cardRefs.current[i] = el; }}
                className="flex min-h-0 flex-col overflow-hidden"
                initial={{ opacity: 0, y: 40 }}
                animate={{ opacity: stage === 'splash' ? 0 : 1, y: stage === 'splash' ? 40 : 0, scale: isActive ? 1.045 : 1 }}
                transition={{ delay: stage === 'browse' && active < 0 ? 0.25 + i * 0.07 : 0, duration: 0.3 }}
                style={{
                  borderRadius: 'clamp(8px, 0.8vw, 14px)',
                  background: '#fff',
                  boxShadow: isActive ? `0 0 0 3px ${ORANGE}, 0 14px 34px -10px rgba(251,119,1,0.75)` : '0 2px 10px -4px rgba(0,0,0,0.25)',
                  zIndex: isActive ? 2 : 1,
                }}
              >
                <div ref={(el) => { imgRefs.current[i] = el; }} className="relative min-h-0 flex-1" style={{ background: '#f3f3f3' }}>
                  <ProductImage item={item} style={{ position: 'absolute', inset: 0 }} />
                  {item.was && (
                    <span className="absolute" style={{ left: 0, top: '6%', background: ORANGE, color: '#fff', fontWeight: 900, fontSize: 'clamp(9px, 0.8vw, 14px)', padding: '0.2em 0.55em', borderRadius: '0 6px 6px 0' }}>
                      -{Math.round((1 - item.price / item.was) * 100)}%
                    </span>
                  )}
                </div>
                <div style={{ padding: '0.8vh 0.7vw 1vh', flex: 'none' }}>
                  <div className="truncate" style={{ color: '#222', fontSize: 'clamp(10px, 0.88vw, 15px)' }}>{item.name}</div>
                  <div className="flex items-baseline" style={{ gap: '0.5vw' }}>
                    <span style={{ color: ORANGE, fontWeight: 900, fontSize: 'clamp(15px, 1.5vw, 26px)' }}>{money(item.price)}</span>
                    {item.was && <span style={{ color: '#999', textDecoration: 'line-through', fontSize: 'clamp(9px, 0.75vw, 13px)' }}>{money(item.was)}</span>}
                  </div>
                  <div className="flex items-center justify-between" style={{ marginTop: '0.4vh' }}>
                    <span style={{ color: '#777', fontSize: 'clamp(8px, 0.7vw, 12px)' }}>{item.tag}</span>
                    <motion.span
                      animate={{ scale: pressed === i && !added.includes(i) ? 0.86 : 1 }}
                      style={{
                        background: isAdded ? '#1f9d55' : ORANGE,
                        color: '#fff', fontWeight: 800,
                        fontSize: 'clamp(8px, 0.72vw, 12px)',
                        padding: '0.45em 0.9em', borderRadius: 999,
                      }}
                    >
                      {isAdded ? '✓ Added' : 'Add'}
                    </motion.span>
                  </div>
                </div>
              </motion.div>
            );
          })}
          {/* The last place on the shelf: the gifts that come with the order */}
          <motion.div
            className="flex min-h-0 flex-col items-center justify-center text-center"
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: stage === 'splash' ? 0 : 1, y: stage === 'splash' ? 40 : 0, scale: placed ? [1, 1.06, 1] : 1 }}
            transition={{ delay: stage === 'browse' && active < 0 ? 0.25 + SHOP_ITEMS.length * 0.07 : 0, duration: placed ? 0.9 : 0.3, repeat: placed ? Infinity : 0 }}
            style={{ gridColumn: 'span 2', borderRadius: 'clamp(8px, 0.8vw, 14px)', background: ORANGE, color: '#fff', padding: '1vh 0.8vw' }}
          >
            <div style={{ fontWeight: 900, fontSize: 'clamp(22px, 2.6vw, 48px)', lineHeight: 1 }}>$0</div>
            <div style={{ fontWeight: 900, fontSize: 'clamp(14px, 1.5vw, 26px)', letterSpacing: '0.06em' }}>GIFTS</div>
            <div style={{ marginTop: '0.8vh', fontWeight: 700, fontSize: 'clamp(9px, 0.8vw, 14px)' }}>
              {added.length >= SHOP_ITEMS.length ? `${GIFT_ITEMS.length} gifts unlocked` : 'Free with your order'}
            </div>
          </motion.div>
        </div>
      </motion.div>

      {/* Jarvis's cursor */}
      {cursor && stage === 'browse' && (
        <motion.div
          className="pointer-events-none absolute left-0 top-0"
          initial={false}
          animate={{ x: cursor.x, y: cursor.y }}
          transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          style={{ zIndex: 4 }}
        >
          <motion.div
            animate={{ scale: pressed === active ? [1, 0.6, 1.25, 1] : 1 }}
            transition={{ duration: 0.35 }}
            style={{
              width: 'clamp(30px, 3vw, 54px)', height: 'clamp(30px, 3vw, 54px)',
              marginLeft: 'calc(clamp(30px, 3vw, 54px) / -2)', marginTop: 'calc(clamp(30px, 3vw, 54px) / -2)',
              borderRadius: '50%',
              border: '2.5px solid #22d3ee',
              boxShadow: '0 0 0 5px rgba(34,211,238,0.22), 0 0 26px #22d3ee, inset 0 0 12px rgba(34,211,238,0.7)',
              background: 'rgba(34,211,238,0.14)',
            }}
          />
        </motion.div>
      )}

      {/* Things on their way to the cart */}
      {flights.map((f) => (
        <motion.div
          key={`fly-${f.i}`}
          className="pointer-events-none absolute left-0 top-0"
          initial={{ x: f.x, y: f.y, width: f.w, height: f.w, opacity: 1, rotate: 0 }}
          animate={{
            x: [f.x, (f.x + f.tx) / 2, f.tx],
            y: [f.y, Math.min(f.y, f.ty) - window.innerHeight * 0.2, f.ty],
            width: [f.w, f.w * 0.8, 44],
            height: [f.w, f.w * 0.8, 44],
            rotate: [0, 200, 380],
            opacity: [1, 1, 0.5],
          }}
          transition={{ duration: FLY_MS / 1000, ease: [0.4, 0, 0.3, 1], times: [0, 0.5, 1] }}
          style={{ borderRadius: 12, overflow: 'hidden', zIndex: 6, boxShadow: `0 0 0 3px ${ORANGE}, 0 0 40px ${ORANGE}` }}
        >
          <ProductImage item={SHOP_ITEMS[f.i]} />
        </motion.div>
      ))}

      {/* Cart */}
      <motion.div
        ref={cartRef}
        className="absolute flex flex-col"
        initial={{ x: '40vw' }}
        animate={{ x: stage === 'splash' ? '40vw' : 0 }}
        transition={{ type: 'spring', stiffness: 120, damping: 19, delay: 0.1 }}
        style={{
          right: '3.5vw', top: '45vh', bottom: '4vh', width: 'clamp(280px, 25vw, 460px)',
          borderRadius: 'clamp(12px, 1.2vw, 22px)',
          background: 'rgba(22,10,2,0.82)',
          boxShadow: `inset 0 0 0 2px ${ORANGE}, 0 0 60px -14px ${ORANGE}`,
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          padding: '1.4vh 1.1vw',
          color: '#fff',
        }}
      >
        <div className="flex items-center justify-between" style={{ flex: 'none', paddingBottom: '1vh', borderBottom: '1px solid rgba(251,119,1,0.5)' }}>
          <div className="flex items-center" style={{ gap: '0.7vw' }}>
            <BrandLogo brand="temu" height="clamp(26px, 3.6vh, 44px)" />
            <span style={{ fontWeight: 900, letterSpacing: '0.16em', fontSize: 'clamp(12px, 1.1vw, 19px)' }}>CART</span>
          </div>
          <span style={{ fontWeight: 800, color: ORANGE, fontSize: 'clamp(11px, 1vw, 17px)' }}>{added.length} item{added.length === 1 ? '' : 's'}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden" style={{ paddingTop: '0.6vh' }}>
          <AnimatePresence>
            {added.map((i) => (
              <motion.div
                key={SHOP_ITEMS[i].id}
                initial={{ opacity: 0, x: 30, height: 0 }}
                animate={{ opacity: 1, x: 0, height: 'auto' }}
                transition={{ duration: 0.25 }}
                className="flex items-center overflow-hidden"
                style={{ gap: '0.7vw' }}
              >
                <span style={{ width: 'clamp(26px, 4.2vh, 46px)', height: 'clamp(26px, 4.2vh, 46px)', margin: '0.45vh 0', borderRadius: 6, overflow: 'hidden', flex: 'none' }}><ProductImage item={SHOP_ITEMS[i]} /></span>
                <span className="min-w-0 flex-1 truncate" style={{ fontSize: 'clamp(10px, 0.9vw, 15px)' }}>{SHOP_ITEMS[i].name}</span>
                <span style={{ fontWeight: 900, color: ORANGE, fontSize: 'clamp(11px, 1vw, 17px)' }}>{money(SHOP_ITEMS[i].price)}</span>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
        <div style={{ flex: 'none', borderTop: '1px solid rgba(251,119,1,0.5)', paddingTop: '1vh' }}>
          <div className="flex items-baseline justify-between">
            <span style={{ letterSpacing: '0.18em', fontSize: 'clamp(9px, 0.8vw, 13px)', opacity: 0.75 }}>TOTAL</span>
            <span style={{ fontWeight: 900, fontSize: 'clamp(20px, 2.1vw, 38px)' }}>{money(spent)}</span>
          </div>
          <motion.div
            animate={stage === 'checkout' ? { scale: [1, 1.05, 0.94, 1], boxShadow: [`0 0 0px ${ORANGE}`, `0 0 40px ${ORANGE}`, `0 0 10px ${ORANGE}`, `0 0 26px ${ORANGE}`] } : { scale: 1 }}
            transition={{ duration: 0.9 }}
            className="text-center"
            style={{
              marginTop: '0.8vh', padding: '1.1vh 0', borderRadius: 999,
              background: placed ? '#1f9d55' : stage === 'checkout' ? ORANGE : 'rgba(251,119,1,0.28)',
              fontWeight: 900, letterSpacing: '0.1em', fontSize: 'clamp(11px, 1.05vw, 18px)',
            }}
          >
            {placed ? (SHOP_TOTAL > budget ? '✓ ORDERED · OVER BUDGET' : '✓ PAID WITH WORKSHOP BUDGET') : stage === 'checkout' ? 'PLACING ORDER…' : 'PLACE ORDER'}
          </motion.div>
        </div>
      </motion.div>

      {/* Order confirmed: across the middle, unmissable */}
      <AnimatePresence>
        {placed && (
          <motion.div key="placed" className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ zIndex: 7 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            {Array.from({ length: 22 }, (_, i) => {
              const angle = (i / 22) * Math.PI * 2;
              return (
                <motion.span
                  key={i}
                  className="absolute"
                  initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
                  animate={{ x: Math.cos(angle) * (280 + (i % 4) * 90), y: Math.sin(angle) * (220 + (i % 3) * 80), opacity: 0, scale: 0.3, rotate: 240 }}
                  transition={{ duration: 1.3, ease: 'easeOut' }}
                  style={{ width: 14 + (i % 3) * 6, height: 14 + (i % 3) * 6, borderRadius: i % 2 ? '50%' : 3, background: i % 3 ? ORANGE : '#fff' }}
                />
              );
            })}
            <motion.div
              initial={{ scale: 0.3, rotate: -10 }}
              animate={{ scale: 1, rotate: -3 }}
              transition={{ type: 'spring', stiffness: 300, damping: 14 }}
              className="flex flex-col items-center"
              style={{
                padding: '3.4vh 3.4vw',
                borderRadius: 'clamp(16px, 1.8vw, 30px)',
                background: ORANGE,
                color: '#fff',
                boxShadow: `0 0 0 6px #fff, 0 0 140px ${ORANGE}, 0 40px 90px -20px #000`,
              }}
            >
              <BrandLogo brand="temu" height="clamp(70px, 13vh, 150px)" />
              <div style={{ marginTop: '2vh', fontWeight: 900, letterSpacing: '0.1em', fontSize: 'clamp(28px, 4.2vw, 76px)', lineHeight: 1 }}>ORDER PLACED</div>
              <div style={{ marginTop: '1.4vh', fontWeight: 800, fontSize: 'clamp(13px, 1.4vw, 24px)' }}>
                {SHOP_ITEMS.length} items · {money(SHOP_TOTAL)} ·{' '}
                {SHOP_TOTAL > budget ? `${money(SHOP_TOTAL - budget)} over the ${money(budget)} budget` : `${money(budget - SHOP_TOTAL)} to spare`} · + {GIFT_ITEMS.length} $0 gifts
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <style>{`
        .temu-caret { color: ${ORANGE}; font-weight: 400; animation: temu-blink 0.7s steps(1) infinite; }
        @keyframes temu-blink { 50% { opacity: 0; } }
      `}</style>
    </motion.div>
  );
}
