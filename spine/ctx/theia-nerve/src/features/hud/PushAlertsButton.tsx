import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, Loader2 } from 'lucide-react';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function detectIosNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return !isStandalone;
}

export function PushAlertsButton() {
  const [supported, setSupported] = useState(false);
  const [iosSafariHint, setIosSafariHint] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    const isIosTab = detectIosNonStandalone();
    setIosSafariHint(isIosTab);

    const hasApis =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window;
    setSupported(hasApis);

    if (!hasApis) return;

    let cancelled = false;
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (!cancelled) setSubscribed(Boolean(sub));
      })
      .catch(() => {
        // Ignore registration errors in unsupported contexts
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggle = useCallback(async () => {
    if (busy) return;
    setStatusNote(null);

    if (iosSafariHint) {
      setStatusNote('Add THEIA to your iPhone Home Screen first (Share → Add to Home Screen).');
      return;
    }

    if (!supported) {
      setStatusNote('Push notifications require HTTPS or a supported PWA browser.');
      return;
    }

    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;

      if (subscribed) {
        const existing = await reg.pushManager.getSubscription();
        if (existing) {
          await fetch('/api/aletheia/push/subscribe', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: existing.endpoint }),
          }).catch(() => {});
          await existing.unsubscribe();
        }
        setSubscribed(false);
        setStatusNote('Push alerts disabled.');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatusNote('Notification permission was not granted.');
        return;
      }

      const keyRes = await fetch('/api/aletheia/push/vapid-key');
      if (!keyRes.ok) throw new Error(`VAPID key fetch failed (${keyRes.status})`);
      const keyData = (await keyRes.json()) as { ok?: boolean; publicKey?: string };
      if (!keyData.publicKey) throw new Error('Missing VAPID public key');

      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
        }));

      const saveRes = await fetch('/api/aletheia/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
      if (!saveRes.ok) throw new Error(`Failed to save subscription (${saveRes.status})`);

      setSubscribed(true);
      setStatusNote('Push alerts active on this device.');
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Push setup failed.');
    } finally {
      setBusy(false);
    }
  }, [busy, iosSafariHint, subscribed, supported]);

  return (
    <div className="mt-2.5 flex flex-col gap-1.5 border-t border-[#cbd5e1]/10 pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-[0.62rem] uppercase tracking-[0.14em] text-[#cbd5e1]/65">
            Native Push Alerts
          </div>
          {iosSafariHint ? (
            <p className="mt-0.5 text-[0.68rem] text-[#fca5a5]" data-testid="ios-pwa-hint">
              Open via Home Screen PWA (Share → Add to Home Screen) to enable iOS push alerts.
            </p>
          ) : statusNote ? (
            <p className="mt-0.5 text-[0.68rem] text-[#cbd5e1]/80">{statusNote}</p>
          ) : (
            <p className="mt-0.5 text-[0.68rem] text-[#cbd5e1]/50">
              {subscribed
                ? 'Morning Brief & Stop-Briefings land natively on this device.'
                : 'Receive 7:30 AM Morning Brief & Stop-Briefing alerts natively.'}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleToggle()}
          disabled={busy}
          data-testid="push-alerts-toggle-btn"
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[0.72rem] font-medium transition-all disabled:opacity-50 ${
            subscribed
              ? 'border-[#10b981]/50 bg-[#10b981]/15 text-[#6ee7b7] hover:bg-[#10b981]/25'
              : 'border-[#dc2626]/60 bg-[#dc2626] text-white shadow-[0_0_12px_rgba(220,38,38,0.3)] hover:bg-[#b91c1c]'
          }`}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : subscribed ? (
            <BellRing className="h-3.5 w-3.5" />
          ) : iosSafariHint || !supported ? (
            <BellOff className="h-3.5 w-3.5" />
          ) : (
            <Bell className="h-3.5 w-3.5" />
          )}
          <span>{subscribed ? 'Push Active' : 'Enable Push Alerts'}</span>
        </button>
      </div>
    </div>
  );
}
