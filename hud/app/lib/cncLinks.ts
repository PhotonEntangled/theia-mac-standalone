'use client';

import { useCallback, useEffect, useState } from 'react';

const STORAGE_KEY = 'jarvis_cnc_links';

/** A mill on the page, tied to the address discovery found for it. */
export interface CncLink {
  machineId: string;
  ip: string;
  port: number;
  name: string;
  busy: boolean;
}

export interface DiscoveredDevice {
  ip: string;
  port: number;
  name: string;
  busy: boolean;
  message: string;
}

function readLinks(): Record<string, CncLink> {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, CncLink>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLinks(links: Record<string, CncLink>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(links));
}

/** Which discovered address belongs to each machine on the wheel. */
export function useCncLinks() {
  const [links, setLinks] = useState<Record<string, CncLink>>({});

  useEffect(() => {
    setLinks(readLinks());
  }, []);

  const assign = useCallback((link: CncLink) => {
    setLinks((current) => {
      const next = { ...current };
      for (const [id, existing] of Object.entries(next)) {
        if (existing.ip === link.ip) delete next[id];
      }
      next[link.machineId] = link;
      writeLinks(next);
      return next;
    });
  }, []);

  const forget = useCallback((machineId: string) => {
    setLinks((current) => {
      const next = { ...current };
      delete next[machineId];
      writeLinks(next);
      return next;
    });
  }, []);

  return { links, assign, forget };
}
