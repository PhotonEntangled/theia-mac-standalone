'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { sfx } from '../../lib/sfx';
import { plainMessage } from '../../lib/plainError';
import {
  AUTOMATION_SEED_ID,
  PAGE_OPTIONS,
  SCRIPT_OWNER_EMAIL,
  blankAutomation,
  fetchAutomations,
  fireAutomation,
  isHomeAutomation,
  listFunctionOptions,
  newAutomationId,
  saveAutomations,
  scriptAutomations,
  type Automation,
  type AutomationAction,
  type FunctionOption,
} from '../../lib/automations';

interface Props {
  onNavigateHome: () => void;
}

const ACCENT = '#22d3ee';

export function AutomationsPage({ onNavigateHome }: Props) {
  const [rules, setRules] = useState<Automation[]>([]);
  const [appliedSeeds, setAppliedSeeds] = useState<string[]>([]);
  const [email, setEmail] = useState<string | null>(null);
  const [accountId, setAccountId] = useState('default');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState('Loading…');
  const [saving, setSaving] = useState(false);
  const functions = useMemo(() => listFunctionOptions(), []);

  const selected = rules.find((r) => r.id === selectedId) ?? null;
  const owner = email === SCRIPT_OWNER_EMAIL;

  const persist = useCallback(
    async (next: Automation[], seeds = appliedSeeds) => {
      setSaving(true);
      try {
        const current = await fetchAutomations();
        const home = current.automations.filter(isHomeAutomation);
        const saved = await saveAutomations([...next, ...home], seeds);
        setRules(saved.automations.filter((rule) => !isHomeAutomation(rule)));
        setAppliedSeeds(saved.appliedSeeds);
        setAccountId(saved.accountId);
        setEmail(saved.email);
        window.dispatchEvent(new Event('jarvis:automations-changed'));
        const voiceCount = saved.automations.filter((rule) => !isHomeAutomation(rule)).length;
        setStatus(`Saved · ${voiceCount} rule${voiceCount === 1 ? '' : 's'}`);
      } catch (err) {
        setStatus(plainMessage(err, {}));
      } finally {
        setSaving(false);
      }
    },
    [appliedSeeds],
  );

  useEffect(() => {
    let alive = true;
    void fetchAutomations().then(async (account) => {
      if (!alive) return;
      setAccountId(account.accountId);
      setEmail(account.email);
      setAppliedSeeds(account.appliedSeeds);

      const voice = account.automations.filter((rule) => !isHomeAutomation(rule));
      const shouldSeed =
        account.email === SCRIPT_OWNER_EMAIL
        && !account.appliedSeeds.includes(AUTOMATION_SEED_ID)
        && voice.length === 0;

      if (shouldSeed) {
        const seeded = scriptAutomations();
        const seeds = [...account.appliedSeeds, AUTOMATION_SEED_ID];
        const saved = await saveAutomations([...seeded, ...account.automations.filter(isHomeAutomation)], seeds);
        if (!alive) return;
        setRules(saved.automations.filter((rule) => !isHomeAutomation(rule)));
        setAppliedSeeds(saved.appliedSeeds);
        setSelectedId(seeded[0]?.id ?? null);
        window.dispatchEvent(new Event('jarvis:automations-changed'));
        setStatus('Loaded your scripted lines');
        return;
      }

      setRules(voice);
      setSelectedId(voice[0]?.id ?? null);
      setStatus(
        account.email
          ? `Signed in as ${account.email}`
          : 'Local account — sign in to keep these with you',
      );
    });
    return () => {
      alive = false;
    };
  }, []);

  const updateSelected = (patch: Partial<Automation>) => {
    if (!selected) return;
    const next = rules.map((r) =>
      r.id === selected.id ? { ...r, ...patch, updatedAt: new Date().toISOString() } : r,
    );
    setRules(next);
  };

  const commit = () => {
    sfx('select', 0.35);
    void persist(rules);
  };

  const addRule = () => {
    const created = blankAutomation();
    created.trigger = '';
    const next = [created, ...rules];
    setRules(next);
    setSelectedId(created.id);
    sfx('click', 0.4);
  };

  const removeRule = (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    setRules(next);
    setSelectedId(next[0]?.id ?? null);
    void persist(next);
    sfx('app_close', 0.45);
  };

  const importScript = () => {
    const incoming = scriptAutomations();
    const next = [...incoming, ...rules];
    const seeds = appliedSeeds.includes(AUTOMATION_SEED_ID)
      ? appliedSeeds
      : [...appliedSeeds, AUTOMATION_SEED_ID];
    setRules(next);
    setSelectedId(incoming[0]?.id ?? selectedId);
    void persist(next, seeds);
    sfx('select_confirm', 0.6);
  };

  const addAction = (fn: FunctionOption) => {
    if (!selected) return;
    const args: Record<string, unknown> = {};
    if (fn.name === 'navigate_to_page') args.page = 'home';
    if (fn.name === 'home_assistant_command') {
      args.command = 'turn_off';
      args.domain = 'light';
    }
    if (fn.name === 'control_hud') {
      args.command = 'open';
      args.widget = 'clock';
    }
    if (fn.name === 'add_home_widget') {
      args.action = 'add';
      args.widget_type = 'headlines';
    }
    if (fn.name === 'show_hud_text') args.content = '';
    const action: AutomationAction = { id: newAutomationId(), functionName: fn.name, args };
    updateSelected({ actions: [...selected.actions, action] });
    sfx('click', 0.3);
  };

  const updateAction = (actionId: string, args: Record<string, unknown>) => {
    if (!selected) return;
    updateSelected({
      actions: selected.actions.map((a) => (a.id === actionId ? { ...a, args } : a)),
    });
  };

  const dropAction = (actionId: string) => {
    if (!selected) return;
    updateSelected({ actions: selected.actions.filter((a) => a.id !== actionId) });
  };

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <PageHeader
        title="Automations"
        onNavigateHome={onNavigateHome}
        right={
          <div className="flex items-center gap-2">
            <span className="font-mono text-[9px] uppercase tracking-widest text-white/30">
              {status}
            </span>
            <button
              type="button"
              onClick={importScript}
              className="px-3 py-1 font-mono text-[9px] uppercase tracking-widest text-white/50 hover:text-cyan-300 border border-white/10 hover:border-cyan-400/40"
            >
              Import script
            </button>
            <button
              type="button"
              onClick={addRule}
              className="px-3 py-1 font-mono text-[9px] uppercase tracking-widest"
              style={{ color: ACCENT, border: `1px solid ${ACCENT}66` }}
            >
              New rule
            </button>
          </div>
        }
      />

      <div className="flex min-h-0 flex-1">
        <aside
          className="w-[340px] shrink-0 overflow-y-auto border-r"
          style={{ borderColor: 'rgba(34,211,238,0.1)' }}
        >
          {rules.length === 0 && status !== 'Loading…' && (
            <p className="px-5 py-8 font-mono text-[11px] leading-relaxed text-white/35">
              If you say X, Jarvis does Y. These stay with
              {email ? ` ${email}` : ' this signed-in account'}
              {owner ? ' — your scripted lines load here.' : '.'}
            </p>
          )}
          {rules.map((rule) => (
            <button
              key={rule.id}
              type="button"
              onClick={() => setSelectedId(rule.id)}
              className="block w-full px-5 py-4 text-left transition-colors"
              style={{
                background: rule.id === selectedId ? 'rgba(34,211,238,0.08)' : 'transparent',
                borderBottom: '1px solid rgba(255,255,255,0.04)',
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-[10px] uppercase tracking-widest text-cyan-300/80">
                  If I say
                </p>
                <span
                  className="font-mono text-[8px] uppercase tracking-widest"
                  style={{ color: rule.enabled ? '#34d399' : 'rgba(255,255,255,0.25)' }}
                >
                  {rule.enabled ? 'On' : 'Off'}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 text-[13px] text-white/85">
                {rule.trigger || 'Untitled trigger'}
              </p>
              <p className="mt-2 line-clamp-1 font-mono text-[10px] text-white/35">
                {rule.reply.trim() ? `Say: ${rule.reply}` : 'No spoken reply'}
                {rule.actions.length ? ` · ${rule.actions.length} action${rule.actions.length === 1 ? '' : 's'}` : ''}
              </p>
            </button>
          ))}
        </aside>

        <section className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
          {!selected ? (
            <p className="font-mono text-[11px] text-white/30">
              {status === 'Loading…'
                ? 'Loading…'
                : 'Add a rule, or import the Casino Night / boots script into this account.'}
            </p>
          ) : (
            <Editor
              rule={selected}
              functions={functions}
              saving={saving}
              onChange={updateSelected}
              onSave={commit}
              onDelete={() => removeRule(selected.id)}
              onTest={() => {
                sfx('select', 0.4);
                void fireAutomation(selected);
              }}
              onAddAction={addAction}
              onUpdateAction={updateAction}
              onDropAction={dropAction}
            />
          )}
          <p className="mt-10 font-mono text-[9px] uppercase tracking-widest text-white/20">
            Account {accountId}
            {email ? ` · ${email}` : ''}
          </p>
        </section>
      </div>
    </motion.div>
  );
}

function Editor({
  rule,
  functions,
  saving,
  onChange,
  onSave,
  onDelete,
  onTest,
  onAddAction,
  onUpdateAction,
  onDropAction,
}: {
  rule: Automation;
  functions: FunctionOption[];
  saving: boolean;
  onChange: (patch: Partial<Automation>) => void;
  onSave: () => void;
  onDelete: () => void;
  onTest: () => void;
  onAddAction: (fn: FunctionOption) => void;
  onUpdateAction: (id: string, args: Record<string, unknown>) => void;
  onDropAction: (id: string) => void;
}) {
  const [picker, setPicker] = useState('');

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-widest text-white/45">
          <input
            type="checkbox"
            checked={rule.enabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
          />
          Enabled
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onTest}
            className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest text-white/60 border border-white/15 hover:text-white"
          >
            Test
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest"
            style={{ color: ACCENT, border: `1px solid ${ACCENT}` }}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest text-red-300/70 border border-red-400/20 hover:text-red-200"
          >
            Delete
          </button>
        </div>
      </div>

      <Field label="If I say">
        <textarea
          value={rule.trigger}
          onChange={(e) => onChange({ trigger: e.target.value })}
          rows={3}
          placeholder="The exact line, or close enough for speech-to-text"
          className={inputClass}
        />
      </Field>

      <Field label="Also fire on (optional, one per line)">
        <textarea
          value={rule.aliases.join('\n')}
          onChange={(e) =>
            onChange({
              aliases: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean),
            })
          }
          rows={2}
          className={inputClass}
        />
      </Field>

      <Field label="Then say (leave blank to stay silent)">
        <textarea
          value={rule.reply}
          onChange={(e) => onChange({ reply: e.target.value })}
          rows={3}
          placeholder="Spoken exactly in Jarvis's voice"
          className={inputClass}
        />
      </Field>

      <div>
        <p className="mb-3 font-mono text-[10px] uppercase tracking-widest text-white/40">
          Then do
        </p>
        <div className="space-y-3">
          {rule.actions.map((action) => {
            const meta = functions.find((f) => f.name === action.functionName);
            return (
              <ActionCard
                key={action.id}
                action={action}
                meta={meta}
                onChange={(args) => onUpdateAction(action.id, args)}
                onRemove={() => onDropAction(action.id)}
              />
            );
          })}
        </div>
        <div className="mt-3 flex gap-2">
          <select
            value={picker}
            onChange={(e) => setPicker(e.target.value)}
            className={inputClass}
          >
            <option value="">Add an ability…</option>
            {functions.map((fn) => (
              <option key={fn.name} value={fn.name}>
                {fn.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!picker}
            onClick={() => {
              const fn = functions.find((f) => f.name === picker);
              if (!fn) return;
              onAddAction(fn);
              setPicker('');
            }}
            className="shrink-0 px-4 font-mono text-[9px] uppercase tracking-widest"
            style={{ color: ACCENT, border: `1px solid ${ACCENT}66` }}
          >
            Add
          </button>
        </div>
      </div>
    </div>
  );
}

function ActionCard({
  action,
  meta,
  onChange,
  onRemove,
}: {
  action: AutomationAction;
  meta?: FunctionOption;
  onChange: (args: Record<string, unknown>) => void;
  onRemove: () => void;
}) {
  const keys = Object.keys(meta?.properties ?? {});
  return (
    <div className="rounded border border-white/10 bg-white/[0.03] p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="font-mono text-[11px] uppercase tracking-widest text-cyan-300/80">
          {meta?.label ?? action.functionName}
        </p>
        <button
          type="button"
          onClick={onRemove}
          className="font-mono text-[9px] uppercase tracking-widest text-white/30 hover:text-white"
        >
          Remove
        </button>
      </div>
      {keys.length === 0 && (
        <p className="font-mono text-[10px] text-white/30">No arguments — fires as-is.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {keys.map((key) => {
          const spec = meta?.properties[key];
          const value = action.args[key];
          const str = value === undefined || value === null ? '' : String(value);
          if (action.functionName === 'navigate_to_page' && key === 'page') {
            return (
              <label key={key} className="block">
                <span className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-white/35">
                  Page
                </span>
                <select
                  value={str}
                  onChange={(e) => onChange({ ...action.args, page: e.target.value })}
                  className={inputClass}
                >
                  {PAGE_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </label>
            );
          }
          if (spec?.enum?.length) {
            return (
              <label key={key} className="block">
                <span className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-white/35">
                  {key}
                </span>
                <select
                  value={str}
                  onChange={(e) => onChange({ ...action.args, [key]: e.target.value })}
                  className={inputClass}
                >
                  <option value="">—</option>
                  {spec.enum.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </label>
            );
          }
          return (
            <label key={key} className="block sm:col-span-2">
              <span className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-white/35">
                {key}
                {meta?.required.includes(key) ? ' *' : ''}
              </span>
              <input
                value={str}
                onChange={(e) => {
                  const raw = e.target.value;
                  const next = spec?.type === 'number' ? Number(raw) : raw;
                  onChange({ ...action.args, [key]: next });
                }}
                placeholder={spec?.description ?? key}
                className={inputClass}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-2 block font-mono text-[10px] uppercase tracking-widest text-white/40">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputClass =
  'w-full bg-white/[0.04] border border-white/10 px-3 py-2 text-[13px] text-white/90 outline-none focus:border-cyan-400/50';
