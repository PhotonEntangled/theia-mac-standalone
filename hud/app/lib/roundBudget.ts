/**
 * Shared ceiling for model -> tools -> model loops.
 *
 * Typed chat used to stop at 12 rounds and voice at 8, which cut off long
 * agent replies. Both now share 40 rounds as the ceiling.
 */
export const MAX_ROUNDS = 40;

export function outOfRounds(round: number, max: number = MAX_ROUNDS): boolean {
  return round >= max;
}

export function outOfRoundsLine(max: number = MAX_ROUNDS): string {
  return `Jarvis took ${max} rounds of steps on this and paused there. Say "keep going" to have him carry on.`;
}
