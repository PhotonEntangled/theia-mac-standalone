'use client';

import { useState } from 'react';
import { CNC_MACHINES, type Machine } from '../../lib/machines';
import { sfx } from '../../lib/sfx';
import { notify } from '../../lib/notify';
import { type CncLink, type DiscoveredDevice } from '../../lib/cncLinks';

const ACCENT = '#22d3ee';
const ACCENT_DIM = 'rgba(34,211,238,';

const LEFT = [
  { title: 'Lights', on: 'M821', off: 'M822' },
  { title: 'Air', on: 'M8', off: 'M9' },
  { title: 'Vacuum', on: 'M801 S100', off: 'M802' },
];

const RIGHT = [
  { title: 'Auto vacuum', on: 'M331', off: 'M332' },
  { title: 'External', on: 'M851 S100', off: 'M852' },
];

const READS = [
  { label: 'Status', command: '?' },
  { label: 'Diagnose', command: 'diagnose' },
  { label: 'Position', command: 'M114' },
];

interface Props {
  machine: Machine;
  links: Record<string, CncLink>;
  onAssign: (link: CncLink) => void;
  onForget: (machineId: string) => void;
}

function formatReply(reply: string, state: string | null, position: [number, number, number] | null): string {
  if (state && position) {
    const [x, y, z] = position.map((value) => value.toFixed(2));
    return `${state} · X ${x}  Y ${y}  Z ${z}`;
  }
  if (state) return state;
  const line = reply.replace(/\s+/g, ' ').trim();
  return line.slice(0, 160);
}

export function CncConsole({ machine, links, onAssign, onForget }: Props) {
  const link = links[machine.id] ?? null;
  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<DiscoveredDevice[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null>(null);

  const scan = async () => {
    if (scanning) return;
    sfx('click', 0.4);
    setScanning(true);
    setScanError(null);
    setDevices(null);
    try {
      const res = await fetch('/api/makera/discover?timeout=5000');
      const data = await res.json() as { devices?: DiscoveredDevice[]; error?: string };
      setDevices(data.devices ?? []);
      setScanError(data.error ?? null);
    } catch {
      setScanError('The network scan did not finish.');
      setDevices([]);
    } finally {
      setScanning(false);
    }
  };

  const send = async (command: string) => {
    if (!link || pending) return;
    sfx('click', 0.45);
    setPending(command);
    setReply(null);
    try {
      const res = await fetch('/api/makera/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: link.ip, port: link.port, command }),
      });
      const data = await res.json() as {
        error?: string;
        reply?: string;
        state?: string | null;
        position?: [number, number, number] | null;
      };
      if (!res.ok || data.error) {
        const message = data.error ?? 'The machine did not answer.';
        setReply(message);
        notify(machine.name, message, 'warn');
        return;
      }
      const line = formatReply(data.reply ?? '', data.state ?? null, data.position ?? null);
      setReply(line || 'Sent');
    } catch {
      setReply('The machine did not answer.');
      notify(machine.name, 'The machine did not answer.', 'warn');
    } finally {
      setPending(null);
    }
  };

  const showFinder = !link || devices !== null || scanning;

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-4 pb-3 pt-2">
      <div className="flex flex-1 items-center justify-center gap-8 min-h-0 w-full">
      {link && (
      <div className="flex flex-col justify-center gap-5 w-36 shrink-0">
        {LEFT.map((group) => (
          <div key={group.title} className="flex flex-col gap-1.5">
            <span className="font-mono text-[8px] uppercase tracking-[0.28em] text-white/35">{group.title}</span>
            <div className="flex gap-1.5">
              <CommandButton label="On" command={group.on} pending={pending} onSend={send} />
              <CommandButton label="Off" command={group.off} pending={pending} onSend={send} />
            </div>
          </div>
        ))}
      </div>
      )}

      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={machine.img}
        alt={machine.name}
        className="object-contain min-h-0"
        style={{
          height: link ? 'min(68vh, 100%)' : 'min(76vh, 100%)',
          maxWidth: link ? '46%' : '62%',
          filter: `drop-shadow(0 22px 28px rgba(0,0,0,0.55)) drop-shadow(0 0 26px ${ACCENT_DIM}0.28))`,
        }}
        draggable={false}
      />

      {link && (
      <div className="flex flex-col justify-center gap-5 w-36 shrink-0">
        {RIGHT.map((group) => (
          <div key={group.title} className="flex flex-col gap-1.5">
            <span className="font-mono text-[8px] uppercase tracking-[0.28em] text-white/35">{group.title}</span>
            <div className="flex gap-1.5">
              <CommandButton label="On" command={group.on} pending={pending} onSend={send} />
              <CommandButton label="Off" command={group.off} pending={pending} onSend={send} />
            </div>
          </div>
        ))}
        <div className="flex flex-col gap-1.5">
            <span className="font-mono text-[8px] uppercase tracking-[0.28em] text-white/35">Read</span>
            <div className="flex flex-col gap-1.5">
              {READS.map((item) => (
                <CommandButton key={item.command} label={item.label} command={item.command} pending={pending} onSend={send} wide />
              ))}
            </div>
          </div>
      </div>
      )}

      </div>
      <div className="w-full max-w-xl flex flex-col items-center gap-3">
        {link && !showFinder && (
          <div className="flex flex-col items-center gap-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-center" style={{ color: reply ? ACCENT : 'rgba(255,255,255,0.4)' }}>
              {pending ? 'Sending' : (reply || `${link.name} · ${link.ip}`)}
            </div>
            <div className="flex gap-3">
              <button onClick={scan} className="font-mono text-[8px] uppercase tracking-[0.25em] text-white/40 hover:text-white">
                Rescan
              </button>
              <button onClick={() => { sfx('click', 0.3); onForget(machine.id); setReply(null); }} className="font-mono text-[8px] uppercase tracking-[0.25em] text-white/40 hover:text-white">
                Forget
              </button>
            </div>
          </div>
        )}

        {showFinder && (
          <div className="w-full max-w-xl border px-4 py-3" style={{ borderColor: `${ACCENT_DIM}0.25)`, background: 'rgba(2,8,20,0.88)' }}>
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className="font-mono text-[9px] uppercase tracking-[0.3em]" style={{ color: ACCENT }}>
                {scanning ? 'Listening' : devices ? 'On the network' : 'Add this machine'}
              </span>
              <button
                onClick={scan}
                disabled={scanning}
                className="font-mono text-[8px] uppercase tracking-[0.25em] px-3 py-1"
                style={{ color: ACCENT, border: `1px solid ${ACCENT_DIM}0.45)` }}
              >
                {scanning ? 'Listening' : devices ? 'Scan again' : 'Find on network'}
              </button>
            </div>
            {scanError && <p className="font-mono text-[10px] text-white/50">{scanError}</p>}
            {devices && devices.length === 0 && !scanError && (
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
                No mills announced. They broadcast while they are powered on.
              </p>
            )}
            <div className="flex flex-col gap-2 mt-1">
              {devices?.map((device) => {
                const owner = Object.values(links).find((item) => item.ip === device.ip);
                const ownerName = owner ? CNC_MACHINES.find((item) => item.id === owner.machineId)?.name : null;
                return (
                <button
                  key={device.ip}
                  onClick={() => {
                    sfx('click', 0.45);
                    onAssign({
                      machineId: machine.id,
                      ip: device.ip,
                      port: device.port || 2222,
                      name: device.name,
                      busy: device.busy,
                    });
                    setDevices(null);
                    setReply(null);
                  }}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-left"
                  style={{ border: `1px solid ${ACCENT_DIM}0.2)` }}
                >
                  <span>
                    <span className="block font-mono text-[11px] uppercase tracking-[0.16em] text-white">{device.name}</span>
                    <span className="block font-mono text-[9px] text-white/40">{device.ip}{device.busy ? ' · controller connected' : ''}</span>
                  </span>
                  <span className="font-mono text-[8px] uppercase tracking-[0.2em] shrink-0" style={{ color: ACCENT }}>
                    {ownerName ? `Saved as ${ownerName}` : `This is the ${machine.name}`}
                  </span>
                </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CommandButton({
  label,
  command,
  pending,
  onSend,
  wide = false,
}: {
  label: string;
  command: string;
  pending: string | null;
  onSend: (command: string) => void;
  wide?: boolean;
}) {
  const active = pending === command;
  return (
    <button
      onClick={() => onSend(command)}
      disabled={pending !== null}
      className={`font-mono uppercase tracking-[0.16em] py-2 ${wide ? 'w-full text-[9px]' : 'flex-1 text-[9px]'}`}
      style={{
        color: active ? ACCENT : 'rgba(255,255,255,0.78)',
        border: `1px solid ${active ? ACCENT : `${ACCENT_DIM}0.32)`}`,
        background: active ? `${ACCENT_DIM}0.12)` : 'transparent',
      }}
    >
      {label}
    </button>
  );
}
