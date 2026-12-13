'use client';

import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { GIFT_ITEMS, money } from '../../lib/workshopScene';
import { BrandLogo } from './BrandLogo';
import { ProductImage } from './ProductImage';
import { sfx } from '../../lib/sfx';

/**
 * The $0 gifts that came with the Temu order: the phone chargers and the
 * pocket camera. Pops up in
 * the middle of the screen and stays until it is closed.
 * Part of the show: no promotion was claimed and nothing was ordered.
 */
const ORANGE = '#fb7701';

export function GiftPopup({ onClose }: { onClose: () => void }) {
  useEffect(() => { sfx('notification', 0.9); }, []);

  return (
    <motion.div
      className="fixed inset-0 z-[68] flex items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      style={{ fontFamily: 'Arial, Helvetica, sans-serif', background: 'rgba(8,3,0,0.72)' }}
      onClick={onClose}
    >
      {/* burst */}
      {Array.from({ length: 26 }, (_, i) => {
        const angle = (i / 26) * Math.PI * 2;
        return (
          <motion.span
            key={i}
            className="pointer-events-none absolute"
            initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
            animate={{ x: Math.cos(angle) * (340 + (i % 4) * 110), y: Math.sin(angle) * (260 + (i % 3) * 90), opacity: 0, scale: 0.3, rotate: 260 }}
            transition={{ duration: 1.5, ease: 'easeOut', delay: 0.15 }}
            style={{ width: 14 + (i % 3) * 7, height: 14 + (i % 3) * 7, borderRadius: i % 2 ? '50%' : 3, background: i % 3 ? ORANGE : '#fff' }}
          />
        );
      })}

      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ scale: 0.4, y: 60, rotate: -6 }}
        animate={{ scale: 1, y: 0, rotate: 0 }}
        exit={{ scale: 0.7, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 17 }}
        className="relative"
        style={{
          width: 'clamp(520px, 58vw, 1080px)',
          borderRadius: 'clamp(18px, 1.8vw, 32px)',
          background: '#fff8f1',
          boxShadow: `0 0 0 6px ${ORANGE}, 0 0 140px ${ORANGE}, 0 50px 100px -30px #000`,
          overflow: 'hidden',
        }}
      >
        <div className="flex items-center justify-between" style={{ background: ORANGE, padding: '2vh 1.8vw' }}>
          <BrandLogo brand="temu" height="clamp(40px, 6.4vh, 74px)" />
          <div style={{ color: '#fff', textAlign: 'right' }}>
            <div style={{ fontWeight: 900, fontSize: 'clamp(26px, 3.6vw, 66px)', lineHeight: 1, letterSpacing: '0.02em' }}>$0 GIFTS</div>
            <div style={{ fontWeight: 700, fontSize: 'clamp(11px, 1vw, 17px)', marginTop: 4 }}>Free with your order</div>
          </div>
        </div>

        <div className="flex" style={{ gap: '1.4vw', padding: '2.4vh 1.8vw 1.4vh' }}>
          {GIFT_ITEMS.map((item, i) => (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, y: 40, rotate: i ? 5 : -5 }}
              animate={{ opacity: 1, y: 0, rotate: 0 }}
              transition={{ delay: 0.35 + i * 0.22, type: 'spring', stiffness: 240, damping: 16 }}
              className="relative min-w-0 flex-1 overflow-hidden"
              style={{ borderRadius: 14, background: '#fff', boxShadow: '0 6px 20px -8px rgba(0,0,0,0.35)' }}
            >
              <div style={{ aspectRatio: '1.25 / 1' }}><ProductImage item={item} /></div>
              <span className="absolute" style={{ left: 0, top: '5%', background: ORANGE, color: '#fff', fontWeight: 900, fontSize: 'clamp(11px, 1vw, 17px)', padding: '0.3em 0.7em', borderRadius: '0 8px 8px 0' }}>
                FREE GIFT
              </span>
              <div style={{ padding: '1.2vh 1vw 1.6vh' }}>
                <div className="truncate" style={{ color: '#222', fontSize: 'clamp(12px, 1.1vw, 18px)' }}>{item.name}</div>
                <div className="flex items-baseline" style={{ gap: '0.7vw' }}>
                  <span style={{ color: ORANGE, fontWeight: 900, fontSize: 'clamp(26px, 3vw, 54px)', lineHeight: 1.1 }}>{money(0)}</span>
                  {item.was && <span style={{ color: '#999', textDecoration: 'line-through', fontSize: 'clamp(12px, 1.1vw, 18px)' }}>{money(item.was)}</span>}
                </div>
              </div>
            </motion.div>
          ))}
        </div>
        <div style={{ padding: '0 1.8vw 2.2vh', color: '#555', fontSize: 'clamp(11px, 0.95vw, 16px)', fontWeight: 700 }}>
          {GIFT_ITEMS.length} gifts added to your order at no charge
        </div>

        <button
          aria-label="Close gifts"
          onClick={() => { sfx('app_close'); onClose(); }}
          className="absolute flex items-center justify-center"
          style={{ right: 14, bottom: 12, width: 40, height: 40, borderRadius: '50%', background: 'rgba(0,0,0,0.55)', color: '#fff', fontSize: 22, cursor: 'pointer' }}
        >
          ×
        </button>
      </motion.div>
    </motion.div>
  );
}
