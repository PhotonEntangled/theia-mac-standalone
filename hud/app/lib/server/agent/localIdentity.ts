/**
 * This machine in local owner mode.
 *
 * The installation id is the account. Nothing here calls jarvisdesktop.com
 * or reads a commercial user id.
 */
export function localOwnerModeEnabled(): boolean {
  return process.env.JARVIS_LOCAL_OWNER_MODE === 'true' ||
    process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE === 'true';
}

export function localOwnerIdentity(installationId: string): { userId: string; deviceId: string } | null {
  if (!localOwnerModeEnabled()) return null;
  const id = installationId.trim();
  if (!id) return null;
  return { userId: id, deviceId: id };
}
