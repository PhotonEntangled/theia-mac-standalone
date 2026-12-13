/**
 * Abilities the user has switched off in Settings → Abilities.
 *
 * Everything is on unless listed here, so new abilities (and MCP or skill
 * tools) are available to every user the moment they ship. The voice agent
 * registers every tool regardless, so this is checked when a tool is called.
 */

let disabled = new Set<string>();

export function setDisabledAbilities(names: readonly string[] | undefined): void {
  disabled = new Set(names ?? []);
}

export function isAbilityDisabled(name: string): boolean {
  return disabled.has(name);
}

export function disabledAbilities(): string[] {
  return [...disabled];
}

export const DISABLED_RESULT = {
  error:
    'The user has turned this ability off in Settings → Abilities. Tell them it is switched off and where to turn it back on; do not try another way.',
};
