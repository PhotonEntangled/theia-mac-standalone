'use client';

import { motion } from 'framer-motion';
import { sfx } from '../lib/sfx';
import { isInterfaceLocked } from './LockScreen';

export const ICON_PROPS = {
  viewBox: '0 0 24 24',
  width: 22,
  height: 22,
  fill: 'none' as const,
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export const PAGE_ITEMS: { page: string; label: string; icon: React.ReactNode }[] = [
  { page: 'home', label: 'Home', icon: (
    <svg {...ICON_PROPS}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></svg>
  ) },
  { page: 'message', label: 'Message', icon: (
    <svg {...ICON_PROPS}><path d="M4 5h16v11H11l-5 4v-4H4z" /><path d="M8 9.5h8M8 12.5h5" /></svg>
  ) },
  { page: 'cockpit', label: 'Cockpit', icon: (
    <svg {...ICON_PROPS}><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M8.5 4v16M15.5 4v16" /></svg>
  ) },
  { page: 'memory', label: 'Memory', icon: (
    <svg {...ICON_PROPS}><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.300 16.300l2.1 2.1M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100" /></svg>
  ) },
  { page: 'projects', label: 'Projects', icon: (
    <svg {...ICON_PROPS}><path d="M3 7.5V19h18V8.5h-9l-2-2.500H3z" /><path d="M8 13h8M8 16h5" /></svg>
  ) },
  { page: 'news', label: 'News', icon: (
    <svg {...ICON_PROPS}><rect x="3" y="4" width="15" height="16" rx="1" /><path d="M18 8h3v11a1.5 1.5 0 0 1-3 0z" /><path d="M6 8h9M6 12h9M6 16h6" /></svg>
  ) },
  { page: 'map', label: 'Map', icon: (
    <svg {...ICON_PROPS}><path d="M12 21s-6.5-5.5-6.5-10a6.5 6.5 0 0 1 13 0c0 4.5-6.5 10-6.5 10z" /><circle cx="12" cy="11" r="2.2" /></svg>
  ) },
  { page: 'calendar', label: 'Calendar', icon: (
    <svg {...ICON_PROPS}><rect x="3" y="5" width="18" height="16" rx="1.5" /><path d="M3 9.5h18M8 3v4M16 3v4" /></svg>
  ) },
  { page: 'home-assistant', label: 'Smart Home', icon: (
    <svg {...ICON_PROPS}><path d="M12 3 3 11h2v9h5v-5h4v5h5v-9h2z" /><circle cx="12" cy="11" r="1.4" /></svg>
  ) },
  { page: '3d-printers', label: 'Printers', icon: (
    <svg {...ICON_PROPS}><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></svg>
  ) },
  { page: 'music', label: 'Music', icon: (
    <svg {...ICON_PROPS}><circle cx="7" cy="18" r="2.6" /><circle cx="17.5" cy="15.5" r="2.6" /><path d="M9.6 18V6.5l10.5-2.5v11.5" /></svg>
  ) },
  { page: 'manufacturing', label: 'Fabrication', icon: (
    <svg {...ICON_PROPS}><path d="M3 21V10l6 4v-4l6 4V7l6-3v17z" /><path d="M7 17h2M12 17h2M17 17h2" /></svg>
  ) },
  { page: 'social', label: 'Social', icon: (
    <svg {...ICON_PROPS}><rect x="3" y="3" width="8" height="8" rx="1" /><rect x="13" y="3" width="8" height="8" rx="1" /><rect x="3" y="13" width="8" height="8" rx="1" /><rect x="13" y="13" width="8" height="8" rx="1" /></svg>
  ) },
  { page: 'audio-test', label: 'Audio Lab', icon: (
    <svg {...ICON_PROPS}><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></svg>
  ) },
  { page: 'automations', label: 'Automations', icon: (
    <svg {...ICON_PROPS}><path d="M4 6h10M4 12h6M4 18h10" /><path d="M16 4v4l4-2zM16 16v4l4-2z" /></svg>
  ) },
  { page: 'youtube', label: 'YouTube', icon: (
    <svg {...ICON_PROPS}><rect x="2.5" y="5.5" width="19" height="13" rx="3.5" /><path d="M10.5 9.5v5l4.5-2.5z" /></svg>
  ) },
  { page: 'devices', label: 'Devices', icon: (
    <svg {...ICON_PROPS}><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><circle cx="12" cy="14" r="3.2" /><circle cx="12" cy="7" r="1.1" /></svg>
  ) },
  { page: 'skills', label: 'Skills', icon: (
    <svg {...ICON_PROPS}><path d="M13 2.5L4 13.5h7l-1 8 9-11h-7z" /></svg>
  ) },
  { page: 'cnc', label: 'CNC', icon: (
    <svg {...ICON_PROPS}><path d="M4 18h16M6 18V8l6-3 6 3v10" /><path d="M12 8v6M9.5 11.5h5" /></svg>
  ) },
  { page: 'round-display', label: 'Round HUD', icon: (
    <svg {...ICON_PROPS}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4" /></svg>
  ) },
];

export const LOCK_ICON = (
  <svg {...ICON_PROPS}><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V7.5a4 4 0 0 1 8 0V11" /></svg>
);

export const AMBIENT_ICON = (
  <svg {...ICON_PROPS}><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" /></svg>
);

/**
 * The settings cog, docked bottom-left on every page. Page navigation moved to
 * the Jarvis logo itself (see JarvisOrbitMenu).
 */
export function SettingsCog() {
  return (
    <motion.button
      type="button"
      onClick={() => {
        if (isInterfaceLocked()) return;
        sfx('sfx_settings_open', 0.5);
        window.dispatchEvent(new CustomEvent('jarvis:open-settings'));
      }}
      whileHover={{ scale: 1.08 }}
      whileTap={{ scale: 0.92 }}
      className="group fixed bottom-5 left-5 z-[70] pointer-events-auto"
      title="Settings"
      aria-label="Open settings"
    >
      <span
        className="jv-hex relative flex h-12 w-[54px] items-center justify-center text-[var(--jv-ink)]"
        style={{
          background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.45), rgba(var(--accent-rgb),0.12) 55%, rgba(4,12,24,0.8))',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          filter: 'drop-shadow(0 0 8px rgba(var(--accent-rgb),0.55))',
        }}
      >
        <svg
          viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={1.6}
          strokeLinecap="round" strokeLinejoin="round"
          className="opacity-80 transition-transform duration-700 group-hover:rotate-90 group-hover:opacity-100"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z" />
        </svg>
      </span>
    </motion.button>
  );
}
