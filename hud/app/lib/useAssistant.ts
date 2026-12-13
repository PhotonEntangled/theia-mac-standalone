'use client';

/**
 * Who the assistant is right now, for any part of the screen that names it.
 *
 * JarvisAssistant owns the settings and calls `setAssistant` when they load or
 * change; everything else reads the name through `useAssistant`, so a page
 * says "Friday" the moment the persona is switched.
 */

import { useSyncExternalStore } from 'react';
import { ASSISTANT_NAME_EVENT, assistantName, personaOf, type Persona, type ThemeSettings } from './theme';

export interface AssistantIdentity {
  /** The name on screen. */
  name: string;
  persona: Persona;
}

let current: AssistantIdentity = { name: 'Jarvis', persona: personaOf('jarvis') };
const listeners = new Set<() => void>();

export function setAssistant(settings: ThemeSettings): void {
  const name = assistantName(settings);
  const persona = personaOf(settings.persona);
  if (name === current.name && persona.id === current.persona.id) return;
  current = { name, persona };
  listeners.forEach((fn) => fn());
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ASSISTANT_NAME_EVENT, { detail: { name, persona: persona.id } }));
  }
}

export const getAssistant = (): AssistantIdentity => current;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

const SERVER: AssistantIdentity = { name: 'Jarvis', persona: personaOf('jarvis') };

export function useAssistant(): AssistantIdentity {
  return useSyncExternalStore(subscribe, getAssistant, () => SERVER);
}
