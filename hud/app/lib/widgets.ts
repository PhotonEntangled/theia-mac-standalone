/**
 * Generative widgets.
 *
 * Two ways Jarvis can put something new on the HUD:
 *
 *  - show_widget: he describes it as a small JSON spec of kit blocks (charts,
 *    stats, buttons, sliders…) and it renders instantly. Good for data he
 *    already has and for interactive choices, like ChatGPT's inline UI.
 *
 *  - build_widget: nothing in the kit fits, so a dedicated builder model writes
 *    a self-contained HTML/JS widget against the Jarvis widget SDK. It runs in
 *    a sandboxed iframe and is saved to a library so it can be reopened,
 *    edited, and fed live data.
 *
 * This module is imported by functions.ts, so it must not import it back.
 */

import { notify } from './notify';

// ── Spec (show_widget) ─────────────────────────────────────────────────────

export type WidgetAction =
  | { type: 'ask'; text: string }
  | { type: 'tell'; text: string }
  | { type: 'tool'; name: string; args?: Record<string, unknown> }
  | { type: 'url'; url: string }
  | { type: 'widget'; name: string }
  | { type: 'close' };

export type WidgetBlock =
  | { type: 'heading'; text: string; subtitle?: string }
  | { type: 'text'; text: string; tone?: 'normal' | 'dim' | 'accent' | 'warn' }
  | { type: 'stat'; label?: string; value: number | string; unit?: string; delta?: string; trend?: 'up' | 'down' | 'flat'; caption?: string; size?: 'sm' | 'md' | 'lg' }
  | { type: 'stats'; items: Array<{ label?: string; value: number | string; unit?: string; delta?: string; trend?: 'up' | 'down' | 'flat' }> }
  | { type: 'chart'; kind?: 'line' | 'area' | 'bar' | 'hbar' | 'donut'; labels?: string[]; series?: Array<{ name?: string; values: number[]; color?: string }>; values?: number[]; unit?: string; height?: number }
  | { type: 'gauge'; label?: string; value: number; min?: number; max?: number; unit?: string }
  | { type: 'gauges'; items: Array<{ label?: string; value: number; min?: number; max?: number; unit?: string }> }
  | { type: 'progress'; label?: string; value: number; max?: number }
  | { type: 'list'; items: Array<{ title: string; subtitle?: string; meta?: string; accent?: boolean; action?: WidgetAction }> }
  | { type: 'table'; columns: string[]; rows: Array<Array<string | number>> }
  | { type: 'buttons'; items: Array<{ label: string; action: WidgetAction; style?: 'default' | 'primary' | 'danger' }> }
  | { type: 'choices'; prompt?: string; options: string[]; multi?: boolean; ask?: string }
  | { type: 'toggle'; label: string; value?: boolean; on?: WidgetAction; off?: WidgetAction }
  | { type: 'slider'; label: string; value?: number; min?: number; max?: number; step?: number; unit?: string; action?: WidgetAction }
  | { type: 'countdown'; to: string | number; label?: string }
  | { type: 'image'; src: string; alt?: string }
  | { type: 'gallery'; images: Array<{ src: string; caption?: string; link?: string }> }
  | { type: 'video'; videos: Array<{ id: string; title: string; channel?: string; duration?: string }> }
  | { type: 'row'; blocks: WidgetBlock[] }
  | { type: 'divider' };

export interface WidgetSpec {
  title?: string;
  /** How the widget is dressed. Left out, it is chosen from what the widget shows. */
  frame?: 'panel' | 'card' | 'bare' | 'media';
  size?: 'sm' | 'md' | 'lg' | 'wide' | 'tall';
  blocks: WidgetBlock[];
}

export const SPEC_SIZES: Record<NonNullable<WidgetSpec['size']>, { width: number; height: number }> = {
  sm:   { width: 280, height: 220 },
  md:   { width: 340, height: 320 },
  lg:   { width: 460, height: 420 },
  wide: { width: 560, height: 300 },
  tall: { width: 320, height: 480 },
};

const BLOCK_TYPES = new Set([
  'heading', 'text', 'stat', 'stats', 'chart', 'gauge', 'gauges', 'progress', 'list', 'table',
  'buttons', 'choices', 'toggle', 'slider', 'countdown', 'image', 'gallery', 'video', 'row', 'divider',
]);

/** Accepts a spec as an object or a JSON string; tolerates a bare block array. */
export function parseSpec(raw: unknown): { spec?: WidgetSpec; error?: string } {
  let value = raw;
  if (typeof value === 'string') {
    const text = value.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    try {
      value = JSON.parse(text);
    } catch (e) {
      return { error: `spec is not valid JSON: ${(e as Error).message}` };
    }
  }
  if (Array.isArray(value)) value = { blocks: value };
  if (!value || typeof value !== 'object') return { error: 'spec must be an object with a blocks array.' };
  const spec = value as WidgetSpec;
  if (!Array.isArray(spec.blocks) || spec.blocks.length === 0) {
    return { error: 'spec.blocks must be a non-empty array.' };
  }
  const walk = (blocks: WidgetBlock[]): WidgetBlock[] =>
    blocks
      .filter((b) => b && typeof b === 'object' && BLOCK_TYPES.has((b as { type: string }).type))
      .map((b) => (b.type === 'row' ? { ...b, blocks: walk(Array.isArray(b.blocks) ? b.blocks : []) } : b));
  const blocks = walk(spec.blocks);
  if (blocks.length === 0) return { error: `No known block types. Use: ${[...BLOCK_TYPES].join(', ')}.` };
  return { spec: { ...spec, blocks } };
}

/** Rough height estimate so a generated panel opens big enough for its content. */
export function estimateSpecSize(spec: WidgetSpec): { width: number; height: number } {
  const h = (b: WidgetBlock): number => {
    switch (b.type) {
      case 'heading': return 44;
      case 'text': return 22 + Math.ceil((b.text?.length ?? 0) / 42) * 18;
      case 'stat': return b.size === 'lg' ? 82 : 66;
      case 'stats': return 70;
      case 'chart': return (b.kind === 'donut' ? 130 : b.kind === 'hbar' ? 36 * (b.labels?.length ?? 4) : (b.height ?? 150)) + ((b.series?.length ?? 0) > 1 ? 40 : 16);
      case 'gauge': case 'gauges': return 160;
      case 'progress': return 34;
      case 'list': return Math.min(6, b.items?.length ?? 1) * 46;
      case 'table': return 34 + Math.min(8, b.rows?.length ?? 1) * 28;
      case 'buttons': return 44;
      case 'choices': return (b.prompt ? 30 : 0) + 44;
      case 'toggle': return 34;
      case 'slider': return 50;
      case 'countdown': return 64;
      case 'image': return 200;
      case 'gallery': return 380;
      case 'video': return 360;
      case 'row': return Math.max(0, ...(b.blocks ?? []).map(h));
      case 'divider': return 18;
      default: return 40;
    }
  };
  const wide = spec.blocks.some((b) => b.type === 'row' || b.type === 'table' || (b.type === 'stats' && (b.items?.length ?? 0) > 2));
  const contentH = spec.blocks.reduce((sum, b) => sum + h(b) + 14, 0);
  const height = Math.max(160, Math.min(640, contentH + 30 + 32));
  // An explicit size sets the width and a minimum height; content can grow it.
  if (spec.size && SPEC_SIZES[spec.size]) {
    const s = SPEC_SIZES[spec.size];
    return { width: s.width, height: Math.max(s.height, height) };
  }
  return { width: wide ? 440 : 340, height };
}

// ── Library (build_widget) ─────────────────────────────────────────────────

export interface SavedWidget {
  id: string;
  name: string;
  description: string;
  html: string;
  width: number;
  height: number;
  createdAt: number;
  updatedAt: number;
  /** The frame the builder chose for it. Older widgets have none and sit on a card. */
  frame?: 'panel' | 'card' | 'bare' | 'media';
}

const LIBRARY_KEY = 'jarvis_widget_library';
const STATE_PREFIX = 'jarvis_widget_state:';
const ALETHEIA_SEED_TS = 1796446258000;
const ALETHEIA_SEED_VERSION_KEY = 'jarvis_aletheia_widget_seed_v';
const ALETHEIA_SEED_VERSION = '8';

const ALETHEIA_WIDGET_THEME_CSS = `<style>
:root {
  --al-bg: rgba(6, 12, 23, 0.72);
  --al-surface: rgba(10, 19, 36, 0.68);
  --al-border: rgba(var(--accent-rgb, 34, 211, 238), 0.24);
  --al-silver: var(--jv-ink, #e2e8f0);
  --al-muted: var(--jv-faint, #94a3b8);
  --al-crimson: var(--accent-hex, #22d3ee);
  --al-crimson-soft: rgba(var(--accent-rgb, 34, 211, 238), 0.16);
}
html, body { background: var(--al-bg) !important; color: var(--al-silver); }
.al-shell { background: var(--al-bg); color: var(--al-silver); font-size: 11px; }
.al-card { background: var(--al-surface); border: 1px solid var(--al-border); border-radius: 6px; padding: 8px 10px; }
.al-label { font-size: 9px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--al-muted); }
.al-val { font-size: 14px; font-weight: 600; color: var(--al-silver); font-variant-numeric: tabular-nums; }
.al-accent { color: var(--al-crimson); }
.al-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 999px; font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid var(--al-border); color: var(--al-silver); background: rgba(203, 213, 225, 0.06); }
.al-badge.crimson { border-color: rgba(var(--accent-rgb, 34, 211, 238), 0.55); background: var(--al-crimson-soft); color: #fca5a5; }
.al-badge.ok { border-color: rgba(203, 213, 225, 0.4); color: #e2e8f0; }
.al-bar { height: 4px; width: 100%; border-radius: 999px; background: rgba(203, 213, 225, 0.12); overflow: hidden; margin-top: 5px; }
.al-bar > i { display: block; height: 100%; background: var(--al-crimson); transition: width 220ms ease; }
.al-btn { background: rgba(203, 213, 225, 0.08); border: 1px solid var(--al-border); color: var(--al-silver); border-radius: 5px; padding: 4px 8px; font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; }
.al-btn:hover { border-color: rgba(203, 213, 225, 0.45); color: #ffffff; }
.al-btn.primary { background: var(--al-crimson); border-color: var(--al-crimson); color: #ffffff; }
.al-btn.primary:hover { filter: brightness(1.1); }
.al-btn.danger { background: var(--al-crimson-soft); border-color: rgba(var(--accent-rgb, 34, 211, 238), 0.55); color: #fecaca; }
.al-input { flex: 1; min-width: 0; background: #07080b; border: 1px solid var(--al-border); color: var(--al-silver); border-radius: 5px; padding: 5px 8px; font-size: 11px; outline: none; }
.al-input:focus { border-color: var(--al-crimson); }
.al-table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
.al-table th { text-align: left; font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--al-muted); padding: 4px 6px; border-bottom: 1px solid var(--al-border); }
.al-table td { padding: 5px 6px; border-bottom: 1px solid rgba(203, 213, 225, 0.08); vertical-align: middle; }
.al-scroll { max-height: 112px; overflow-y: auto; }
.al-err { color: #fca5a5; font-size: 10px; }
</style>`;

const DARK_FACTORY_WIDGET_HTML = `${ALETHEIA_WIDGET_THEME_CSS}
<div class="j-stack al-shell">
  <div class="j-between">
    <div class="j-row" style="gap:6px;align-items:center">
      <span class="j-pip" style="background:var(--accent-hex, #22d3ee)"></span>
      <strong style="letter-spacing:0.1em;font-size:11px;color:#cbd5e1">ALETHEIA DARK FACTORY</strong>
    </div>
    <span id="df-sync" class="al-badge">SYNCING</span>
  </div>

  <div class="j-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:6px">
    <div class="al-card">
      <div class="al-label">Daily Spend</div>
      <div id="df-spend" class="al-val">--</div>
      <div class="al-bar"><i id="df-spend-bar" style="width:0%"></i></div>
    </div>
    <div class="al-card">
      <div class="al-label">Security Level</div>
      <div id="df-sec" class="al-val">--</div>
      <div id="df-shell" class="al-label" style="margin-top:3px">SHELL --</div>
    </div>
    <div class="al-card">
      <div class="al-label">Writer Leases</div>
      <div id="df-leases" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">DLQ &amp; Services</div>
      <div id="df-dlq" class="al-val">--</div>
      <div id="df-services" class="al-label" style="margin-top:3px">DPI -- | GPU --</div>
    </div>
  </div>

  <div class="al-card">
    <div class="j-between" style="margin-bottom:5px">
      <span class="al-label">Factory Tasks (aletheia-dpi)</span>
      <span id="df-task-count" class="al-badge">0</span>
    </div>
    <div class="al-scroll">
      <table class="j-table al-table">
        <thead><tr><th>Task</th><th>Status</th><th style="text-align:right">Action</th></tr></thead>
        <tbody id="df-tasks"><tr><td colspan="3" style="color:#94a3b8">Loading tasks...</td></tr></tbody>
      </table>
    </div>
  </div>

  <div class="al-card">
    <div class="j-between" style="margin-bottom:5px">
      <span class="al-label">Pending Stop-Briefings</span>
      <span id="df-brief-count" class="al-badge crimson">0</span>
    </div>
    <div id="df-briefings" class="j-list al-scroll" style="gap:5px;max-height:76px">
      <div style="color:#94a3b8;font-size:10.5px">No pending briefings.</div>
    </div>
  </div>

  <form id="df-form" class="j-row" style="gap:6px">
    <input id="df-input" class="j-input al-input" type="text" placeholder="Dispatch dark-factory task title..." />
    <button type="submit" class="j-btn primary al-btn primary">Dispatch</button>
  </form>
  <div id="df-err" class="al-err"></div>
</div>
<script>
(function(){
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
  function parseMcp(res){
    if (!res) return {};
    if (typeof res === 'string') { try { return JSON.parse(res); } catch { return { raw: res }; } }
    if (typeof res.result === 'string') { try { return JSON.parse(res.result); } catch { return { raw: res.result }; } }
    return res;
  }
  function fmtUsd(v){ return typeof v === 'number' && isFinite(v) ? '$' + v.toFixed(2) : '--'; }
  var syncEl = document.getElementById('df-sync');
  var errEl = document.getElementById('df-err');

  async function refresh(){
    try {
      errEl.textContent = '';
      var [rawStatus, rawTasks, rawBriefs] = await Promise.all([
        window.jarvis.call('aletheia_status', {}),
        window.jarvis.call('aletheia_dispatch_factory', { action: 'list', limit: 8 }),
        window.jarvis.call('aletheia_briefings_list', { status: 'pending' })
      ]);
      var st = parseMcp(rawStatus);
      var b = st.budget || {};
      var spent = typeof b.dailySpentUsd === 'number' ? b.dailySpentUsd : (typeof b.spentUsd === 'number' ? b.spentUsd : null);
      var cap = typeof b.dailyCapUsd === 'number' ? b.dailyCapUsd : (typeof b.capUsd === 'number' ? b.capUsd : null);
      document.getElementById('df-spend').textContent = fmtUsd(spent) + ' / ' + fmtUsd(cap);
      var pct = (spent != null && cap && cap > 0) ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
      document.getElementById('df-spend-bar').style.width = pct + '%';

      document.getElementById('df-sec').textContent = st.securityLevel || 'UNKNOWN';
      document.getElementById('df-shell').textContent = 'SHELL ' + (st.shellEnabled === true ? 'ENABLED' : st.shellEnabled === false ? 'LOCKED' : '--');

      var leases = st.leases || {};
      var activeL = leases.activeCount != null ? leases.activeCount : 0;
      var maxL = leases.max != null ? leases.max : (leases.maxLeases != null ? leases.maxLeases : '--');
      document.getElementById('df-leases').textContent = activeL + ' / ' + maxL;

      var dlqCount = (st.dlq && st.dlq.count != null) ? st.dlq.count : 0;
      var svcs = st.services || {};
      var dpi = svcs.durablePi ? (typeof svcs.durablePi === 'object' ? (svcs.durablePi.status || (svcs.durablePi.ok ? 'OK' : 'DOWN')) : svcs.durablePi) : '--';
      var gpu = svcs.voiceGpu ? (typeof svcs.voiceGpu === 'object' ? (svcs.voiceGpu.status || (svcs.voiceGpu.ok ? 'OK' : 'DOWN')) : svcs.voiceGpu) : '--';
      document.getElementById('df-dlq').textContent = 'DLQ ' + dlqCount;
      document.getElementById('df-services').textContent = 'DPI ' + String(dpi).toUpperCase() + ' | GPU ' + String(gpu).toUpperCase();

      var taskData = parseMcp(rawTasks);
      var tasks = Array.isArray(taskData) ? taskData : (Array.isArray(taskData.tasks) ? taskData.tasks : (Array.isArray(taskData.items) ? taskData.items : []));
      document.getElementById('df-task-count').textContent = String(tasks.length);
      var tbody = document.getElementById('df-tasks');
      if (!tasks.length) {
        tbody.innerHTML = '<tr><td colspan="3" style="color:#94a3b8">No active or recent factory tasks.</td></tr>';
      } else {
        tbody.innerHTML = tasks.slice(0, 8).map(function(t){
          var tid = t.id || t.taskId || '';
          var status = String(t.status || 'unknown');
          var running = /progress|run|queue|todo|active/i.test(status);
          return '<tr>' +
            '<td style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(t.title || tid) + '">' + esc(t.title || tid) + '</td>' +
            '<td><span class="al-badge ' + (running ? 'crimson' : '') + '">' + esc(status) + '</span></td>' +
            '<td style="text-align:right">' + (tid ? '<button class="al-btn danger" data-abort="' + esc(tid) + '">Abort</button>' : '') + '</td>' +
          '</tr>';
        }).join('');
      }

      var briefData = parseMcp(rawBriefs);
      var briefs = Array.isArray(briefData.briefings) ? briefData.briefings : [];
      document.getElementById('df-brief-count').textContent = String(briefs.length);
      var bBox = document.getElementById('df-briefings');
      if (!briefs.length) {
        bBox.innerHTML = '<div style="color:#94a3b8;font-size:10.5px">No pending Stop-Briefings.</div>';
      } else {
        bBox.innerHTML = briefs.map(function(br){
          var bid = br.id || '';
          var title = br.title || br.summary || bid;
          return '<div class="j-between" style="gap:6px;padding:4px 0;border-bottom:1px solid rgba(203,213,225,0.08)">' +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1" title="' + esc(title) + '">' + esc(title) + '</span>' +
            '<span class="j-row" style="gap:4px">' +
              '<button class="al-btn primary" data-brief="' + esc(bid) + '" data-act="approve">Approve</button>' +
              '<button class="al-btn danger" data-brief="' + esc(bid) + '" data-act="reject">Reject</button>' +
            '</span>' +
          '</div>';
        }).join('');
      }

      syncEl.textContent = 'LIVE ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      syncEl.className = 'al-badge ok';
    } catch (e) {
      syncEl.textContent = 'OFFLINE';
      syncEl.className = 'al-badge crimson';
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  }

  document.addEventListener('click', async function(ev){
    var target = ev.target;
    if (!(target instanceof HTMLElement)) return;
    var abortId = target.getAttribute('data-abort');
    if (abortId) {
      target.setAttribute('disabled', 'true');
      try {
        await window.jarvis.call('aletheia_dispatch_factory', { action: 'abort', taskId: abortId });
        await refresh();
      } catch (e) { errEl.textContent = e.message || String(e); }
      return;
    }
    var briefId = target.getAttribute('data-brief');
    var act = target.getAttribute('data-act');
    if (briefId && (act === 'approve' || act === 'reject')) {
      target.setAttribute('disabled', 'true');
      try {
        await window.jarvis.call('aletheia_briefing_decide', { id: briefId, action: act });
        await refresh();
      } catch (e) { errEl.textContent = e.message || String(e); }
    }
  });

  document.getElementById('df-form').addEventListener('submit', async function(ev){
    ev.preventDefault();
    var input = document.getElementById('df-input');
    var title = (input.value || '').trim();
    if (!title) return;
    input.value = '';
    try {
      await window.jarvis.call('aletheia_dispatch_factory', { action: 'dispatch', title: title, executeNow: true });
      await refresh();
    } catch (e) { errEl.textContent = e.message || String(e); }
  });

  refresh();
  setInterval(refresh, 10000);
})();
</script>`;

const KURZGESAGT_STUDIO_WIDGET_HTML = `${ALETHEIA_WIDGET_THEME_CSS}
<div class="j-stack al-shell">
  <div class="j-between">
    <div class="j-row" style="gap:6px;align-items:center">
      <span class="j-pip" style="background:var(--accent-hex, #22d3ee)"></span>
      <strong style="letter-spacing:0.1em;font-size:11px;color:#cbd5e1">KURZGESAGT VIDEO STUDIO</strong>
    </div>
    <span id="kv-remote" class="al-badge">REMOTE --</span>
  </div>

  <div class="j-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:6px">
    <div class="al-card">
      <div class="al-label">Resolution</div>
      <div id="kv-res" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">Duration</div>
      <div id="kv-dur" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">Render Time</div>
      <div id="kv-rtime" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">Codec</div>
      <div id="kv-codec" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">File Size</div>
      <div id="kv-size" class="al-val">--</div>
    </div>
    <div class="al-card">
      <div class="al-label">Loudness</div>
      <div id="kv-loud" class="al-val">--</div>
    </div>
  </div>

  <div class="al-card">
    <div class="j-between" style="margin-bottom:4px">
      <span class="al-label">Local Artifacts (render-report.json)</span>
      <span id="kv-sync" class="al-badge">SYNCING</span>
    </div>
    <div class="j-row" style="gap:6px;flex-wrap:wrap">
      <span id="kv-mp4" class="al-badge">MP4 --</span>
      <span id="kv-png" class="al-badge">PNG --</span>
    </div>
    <div id="kv-path" style="margin-top:6px;font-size:9.5px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>
  </div>

  <div class="j-row" style="gap:6px;flex-wrap:wrap">
    <button id="kv-refresh" type="button" class="j-btn al-btn">Refresh</button>
    <button id="kv-script" type="button" class="j-btn al-btn">Script New Short</button>
    <button id="kv-dispatch" type="button" class="j-btn primary al-btn primary">Dispatch Render Task</button>
  </div>
  <div id="kv-err" class="al-err"></div>
</div>
<script>
(function(){
  function parseMcp(res){
    if (!res) return {};
    if (typeof res === 'string') { try { return JSON.parse(res); } catch { return { raw: res }; } }
    if (typeof res.result === 'string') { try { return JSON.parse(res.result); } catch { return { raw: res.result }; } }
    return res;
  }
  function fmtBytes(n){
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '--';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return Math.round(n / 1024) + ' KB';
  }
  var errEl = document.getElementById('kv-err');
  var syncEl = document.getElementById('kv-sync');
  var remoteEl = document.getElementById('kv-remote');

  async function refresh(){
    try {
      errEl.textContent = '';
      var raw = await window.jarvis.call('aletheia_video_status', {});
      var data = parseMcp(raw);
      var local = data.local || {};
      var rep = local.report || {};
      var artifacts = local.artifacts || {};

      var res = rep.resolution || (rep.width && rep.height ? rep.width + 'x' + rep.height : '--');
      document.getElementById('kv-res').textContent = String(res);
      var dur = rep.durationSec != null ? Number(rep.durationSec).toFixed(1) + 's' : (rep.duration != null ? String(rep.duration) : '--');
      document.getElementById('kv-dur').textContent = dur;
      var rt = rep.renderTimeSec != null ? Number(rep.renderTimeSec).toFixed(1) + 's' : (rep.renderTimeMs != null ? (Number(rep.renderTimeMs) / 1000).toFixed(1) + 's' : '--');
      document.getElementById('kv-rtime').textContent = rt;

      var vCodec = rep.videoCodec || rep.codec || '';
      var aCodec = rep.audioCodec || '';
      document.getElementById('kv-codec').textContent = vCodec ? (aCodec ? vCodec + '/' + aCodec : vCodec) : '--';

      var sizeBytes = rep.fileSizeBytes || (artifacts.localMp4 && artifacts.localMp4.sizeBytes) || null;
      document.getElementById('kv-size').textContent = fmtBytes(sizeBytes);

      var meanDb = rep.meanVolumeDb != null ? rep.meanVolumeDb : (rep.loudness && rep.loudness.meanVolumeDb);
      var maxDb = rep.maxVolumeDb != null ? rep.maxVolumeDb : (rep.loudness && rep.loudness.maxVolumeDb);
      document.getElementById('kv-loud').textContent = (meanDb != null || maxDb != null)
        ? (meanDb != null ? Number(meanDb).toFixed(1) : '--') + ' / ' + (maxDb != null ? Number(maxDb).toFixed(1) : '--') + ' dB'
        : '--';

      var mp4Ok = Boolean(artifacts.localMp4 && artifacts.localMp4.exists);
      var pngOk = Boolean(artifacts.localPng && artifacts.localPng.exists);
      var mp4El = document.getElementById('kv-mp4');
      var pngEl = document.getElementById('kv-png');
      mp4El.textContent = 'MP4 ' + (mp4Ok ? 'READY' : 'MISSING');
      mp4El.className = 'al-badge ' + (mp4Ok ? 'ok' : 'crimson');
      pngEl.textContent = 'PNG ' + (pngOk ? 'READY' : 'MISSING');
      pngEl.className = 'al-badge ' + (pngOk ? 'ok' : 'crimson');
      document.getElementById('kv-path').textContent = local.reportPath || '';

      var rem = data.remote || {};
      remoteEl.textContent = rem.available ? 'REMOTE ONLINE' : 'REMOTE OFFLINE';
      remoteEl.className = 'al-badge ' + (rem.available ? 'ok' : 'crimson');

      syncEl.textContent = local.exists ? 'REPORT OK' : 'NO REPORT';
      syncEl.className = 'al-badge ' + (local.exists ? 'ok' : 'crimson');
    } catch (e) {
      syncEl.textContent = 'ERROR';
      syncEl.className = 'al-badge crimson';
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  }

  document.getElementById('kv-refresh').addEventListener('click', refresh);
  document.getElementById('kv-script').addEventListener('click', function(){
    window.jarvis.ask('Script a new Kurzgesagt-style vertical short for Aletheia Video Studio and outline its visual scenes and voiceover.');
  });
  document.getElementById('kv-dispatch').addEventListener('click', async function(ev){
    var btn = ev.currentTarget;
    btn.disabled = true;
    try {
      await window.jarvis.call('aletheia_dispatch_factory', {
        action: 'dispatch',
        title: 'Kurzgesagt Studio Render Pipeline',
        description: 'Render the latest Kurzgesagt vertical short and refresh render-report.json.',
        labels: ['kurzgesagt-video'],
        executeNow: true
      });
      await window.jarvis.notify('Video Studio', 'Render task dispatched to Aletheia Dark Factory.', 'info');
      await refresh();
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : String(e);
    } finally {
      btn.disabled = false;
    }
  });

  refresh();
  setInterval(refresh, 15000);
})();
</script>`;

const KANBAN_BOARD_WIDGET_HTML = `${ALETHEIA_WIDGET_THEME_CSS}
<style>
.kb-cols { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.kb-col { background: var(--al-surface); border: 1px solid var(--al-border); border-radius: 6px; padding: 7px; display: flex; flex-direction: column; gap: 6px; min-height: 230px; }
.kb-list { display: flex; flex-direction: column; gap: 5px; max-height: 200px; overflow-y: auto; }
.kb-item { background: #0b0c10; border: 1px solid rgba(203, 213, 225, 0.14); border-radius: 5px; padding: 6px; display: flex; flex-direction: column; gap: 4px; }
.kb-item.running { border-color: rgba(var(--accent-rgb, 34, 211, 238), 0.55); }
.kb-title { font-size: 10.5px; color: #e2e8f0; line-height: 1.3; word-break: break-word; }
.kb-meta { display: flex; align-items: center; justify-content: space-between; gap: 4px; font-size: 9px; color: var(--al-muted); }
</style>
<div class="j-stack al-shell">
  <div class="j-between">
    <div class="j-row" style="gap:6px;align-items:center">
      <span class="j-pip" style="background:var(--accent-hex, #22d3ee)"></span>
      <strong style="letter-spacing:0.1em;font-size:11px;color:#cbd5e1">ALETHEIA KANBAN BOARD</strong>
    </div>
    <div class="j-row" style="gap:5px;align-items:center">
      <span id="kb-sync" class="al-badge">SYNCING</span>
      <button id="kb-clear-done" type="button" class="j-btn al-btn">Clear Done</button>
      <button id="kb-refresh" type="button" class="j-btn al-btn">Refresh</button>
    </div>
  </div>

  <form id="kb-form" class="j-row" style="gap:6px">
    <input id="kb-input" class="j-input al-input" type="text" placeholder="Quick-dispatch task to Aletheia factory..." />
    <button type="submit" class="j-btn primary al-btn primary">Dispatch</button>
  </form>

  <div class="kb-cols">
    <div class="kb-col">
      <div class="j-between">
        <span class="al-label">Queued / Blocked</span>
        <span id="kb-c-queued" class="al-badge">0</span>
      </div>
      <div id="kb-queued" class="kb-list"></div>
    </div>
    <div class="kb-col">
      <div class="j-between">
        <span class="al-label" style="color:var(--accent-hex, #22d3ee)">Running</span>
        <span id="kb-c-running" class="al-badge crimson">0</span>
      </div>
      <div id="kb-running" class="kb-list"></div>
    </div>
    <div class="kb-col">
      <div class="j-between">
        <span class="al-label">Review / Done</span>
        <span id="kb-c-done" class="al-badge">0</span>
      </div>
      <div id="kb-done" class="kb-list"></div>
    </div>
  </div>

  <div id="kb-err" class="al-err"></div>
</div>
<script>
(function(){
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
  function parseMcp(res){
    if (!res) return {};
    if (typeof res === 'string') { try { return JSON.parse(res); } catch { return { raw: res }; } }
    if (typeof res.result === 'string') { try { return JSON.parse(res.result); } catch { return { raw: res.result }; } }
    return res;
  }
  function bucketOf(status){
    var s = String(status || '').toLowerCase();
    // Only genuinely active execution counts as Running; 'review' is finished work awaiting Gate A.
    if (/in[-_]?progress|^running$|^active$|exec/.test(s)) return 'running';
    if (/review|done|complet|fail|abort|error|cancel/.test(s)) return 'done';
    return 'queued';
  }
  var syncEl = document.getElementById('kb-sync');
  var errEl = document.getElementById('kb-err');

  function renderCol(elId, countId, items, showAbort, maxCards){
    document.getElementById(countId).textContent = String(items.length);
    var box = document.getElementById(elId);
    if (!items.length) {
      box.innerHTML = '<div style="color:#64748b;font-size:10px;padding:4px 2px">Empty</div>';
      return;
    }
    var visible = maxCards ? items.slice(0, maxCards) : items;
    box.innerHTML = visible.map(function(t){
      var tid = t.id || t.taskId || '';
      var st = String(t.status || 'queued');
      var isFail = /fail|abort|error|block/i.test(st);
      var isReview = /review/i.test(st);
      var isRun = bucketOf(st) === 'running';
      var badgeLabel = isReview ? 'review · Gate A' : st;
      var badgeCls = isRun ? 'ok' : (isFail ? 'crimson' : '');
      var badgeStyle = isReview ? ' style="border-color:rgba(251,191,36,0.45);color:#fbbf24"' : '';
      return '<div class="kb-item ' + (isRun ? 'running' : '') + '">' +
        '<div class="kb-title" title="' + esc(t.title || tid) + '">' + esc(t.title || tid) + '</div>' +
        '<div class="kb-meta">' +
          '<span class="al-badge ' + badgeCls + '"' + badgeStyle + '>' + esc(badgeLabel) + '</span>' +
          (showAbort && tid ? '<button type="button" class="al-btn danger" style="padding:2px 6px;font-size:9px" data-kb-abort="' + esc(tid) + '">Abort</button>' : '') +
        '</div>' +
      '</div>';
    }).join('');
  }

  async function refresh(){
    try {
      errEl.textContent = '';
      var raw = await window.jarvis.call('aletheia_dispatch_factory', { action: 'list', limit: 30 });
      var data = parseMcp(raw);
      var tasks = Array.isArray(data) ? data : (Array.isArray(data.tasks) ? data.tasks : (Array.isArray(data.items) ? data.items : []));
      var queued = [], running = [], done = [];
      tasks.forEach(function(t){
        var b = bucketOf(t.status);
        if (b === 'running') running.push(t);
        else if (b === 'done') done.push(t);
        else queued.push(t);
      });
      done.sort(function(a, b){
        var ar = /review/i.test(String(a.status || '')) ? 0 : 1;
        var br = /review/i.test(String(b.status || '')) ? 0 : 1;
        return ar - br;
      });
      renderCol('kb-queued', 'kb-c-queued', queued, true, 20);
      renderCol('kb-running', 'kb-c-running', running, true, 20);
      renderCol('kb-done', 'kb-c-done', done, false, 20);
      syncEl.textContent = 'LIVE ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      syncEl.className = 'al-badge ok';
    } catch (e) {
      syncEl.textContent = 'OFFLINE';
      syncEl.className = 'al-badge crimson';
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  }

  document.addEventListener('click', async function(ev){
    var target = ev.target;
    if (!(target instanceof HTMLElement)) return;
    var abortId = target.getAttribute('data-kb-abort');
    if (!abortId) return;
    target.setAttribute('disabled', 'true');
    try {
      await window.jarvis.call('aletheia_dispatch_factory', { action: 'abort', taskId: abortId });
      await refresh();
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  });

  document.getElementById('kb-refresh').addEventListener('click', refresh);
  document.getElementById('kb-clear-done').addEventListener('click', async function(ev){
    var btn = ev.currentTarget;
    btn.disabled = true;
    try {
      await window.jarvis.call('aletheia_dispatch_factory', { action: 'clear_stale' });
      await refresh();
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : String(e);
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('kb-form').addEventListener('submit', async function(ev){
    ev.preventDefault();
    var input = document.getElementById('kb-input');
    var title = (input.value || '').trim();
    if (!title) return;
    input.value = '';
    try {
      await window.jarvis.call('aletheia_dispatch_factory', { action: 'dispatch', title: title, executeNow: true });
      await refresh();
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  });

  refresh();
  setInterval(refresh, 10000);
})();
</script>`;

const TODO_LIST_WIDGET_HTML = `${ALETHEIA_WIDGET_THEME_CSS}
<style>
.td-list { display: flex; flex-direction: column; gap: 6px; max-height: 250px; overflow-y: auto; }
.td-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--al-border); background: var(--al-surface); }
.td-check { width: 16px; height: 16px; border-radius: 4px; border: 1px solid rgba(203,213,225,0.4); background: #0b0c10; color: transparent; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; flex-shrink: 0; }
.td-check.done { background: var(--al-crimson); border-color: var(--al-crimson); color: #ffffff; }
.td-title { flex: 1; min-width: 0; font-size: 11px; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.td-title.done { color: var(--al-muted); text-decoration: line-through; }
.td-input { flex: 1; min-width: 0; background: #0b0c10; border: 1px solid var(--al-border); color: var(--al-silver); border-radius: 5px; padding: 5px 8px; font-size: 11px; }
.td-select { background: #0b0c10; border: 1px solid var(--al-border); color: var(--al-silver); border-radius: 5px; padding: 5px 6px; font-size: 10px; text-transform: uppercase; }
</style>
<div class="al-shell" style="display:flex;flex-direction:column;gap:8px;padding:2px">
  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
    <div>
      <div class="al-label">THEIA SHARED MEMORY</div>
      <div style="font-size:13px;font-weight:600;color:#f8fafc">To-Do List</div>
    </div>
    <div style="display:flex;align-items:center;gap:6px">
      <span id="td-count" class="al-badge">0 OPEN</span>
      <button id="td-refresh" type="button" class="al-btn">Sync</button>
    </div>
  </div>
  <form id="td-form" style="display:flex;gap:6px">
    <input id="td-input" class="td-input" placeholder="Add shared to-do..." />
    <select id="td-prio" class="td-select" aria-label="Priority">
      <option value="high">High</option>
      <option value="medium" selected>Med</option>
      <option value="low">Low</option>
    </select>
    <button type="submit" class="al-btn primary">Add</button>
  </form>
  <div id="td-err" style="color:#fca5a5;font-size:10px;min-height:12px"></div>
  <div id="td-list" class="td-list"><div style="color:#64748b;font-size:10px">Loading...</div></div>
</div>
<script>
(function(){
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function parseMcp(raw){
    if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
    if (raw && typeof raw === 'object') {
      if (typeof raw.result === 'string') {
        try { return JSON.parse(raw.result); } catch { return {}; }
      }
      if (Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === 'string') {
        try { return JSON.parse(raw.content[0].text); } catch { return raw; }
      }
      return raw;
    }
    return {};
  }
  var listEl = document.getElementById('td-list');
  var countEl = document.getElementById('td-count');
  var errEl = document.getElementById('td-err');

  function render(items){
    var open = items.filter(function(i){ return !i.completed; }).length;
    countEl.textContent = open + ' OPEN / ' + items.length;
    countEl.className = 'al-badge ' + (open > 0 ? 'crimson' : 'ok');
    if (!items.length) {
      listEl.innerHTML = '<div style="color:#64748b;font-size:10px;padding:6px 2px">No to-dos yet.</div>';
      return;
    }
    listEl.innerHTML = items.map(function(t){
      var badgeCls = t.priority === 'high' ? 'crimson' : (t.priority === 'medium' ? 'ok' : '');
      return '<div class="td-item">' +
        '<button type="button" class="td-check ' + (t.completed ? 'done' : '') + '" data-td-toggle="' + esc(t.id) + '" data-td-done="' + (t.completed ? '1' : '0') + '">' + (t.completed ? '&#10003;' : '') + '</button>' +
        '<div class="td-title ' + (t.completed ? 'done' : '') + '" title="' + esc(t.title) + '">' + esc(t.title) + '</div>' +
        '<span class="al-badge ' + badgeCls + '">' + esc(t.priority || 'medium') + '</span>' +
        '<button type="button" class="al-btn" style="padding:2px 6px;font-size:9px" data-td-del="' + esc(t.id) + '">&times;</button>' +
      '</div>';
    }).join('');
  }

  async function refresh(){
    try {
      errEl.textContent = '';
      var raw = await window.jarvis.call('aletheia_todos_list', { includeCompleted: true });
      var data = parseMcp(raw);
      render(Array.isArray(data.items) ? data.items : []);
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : String(e);
    }
  }

  document.addEventListener('click', async function(ev){
    var target = ev.target;
    if (!(target instanceof HTMLElement)) return;
    var toggleId = target.getAttribute('data-td-toggle');
    if (toggleId) {
      var wasDone = target.getAttribute('data-td-done') === '1';
      try {
        await window.jarvis.call('aletheia_todo_toggle', { id: toggleId, completed: !wasDone });
        await refresh();
      } catch (e) { errEl.textContent = (e && e.message) ? e.message : String(e); }
      return;
    }
    var delId = target.getAttribute('data-td-del');
    if (delId) {
      try {
        await window.jarvis.call('aletheia_todo_toggle', { id: delId, delete: true });
        await refresh();
      } catch (e) { errEl.textContent = (e && e.message) ? e.message : String(e); }
    }
  });

  document.getElementById('td-refresh').addEventListener('click', refresh);
  document.getElementById('td-form').addEventListener('submit', async function(ev){
    ev.preventDefault();
    var input = document.getElementById('td-input');
    var prio = document.getElementById('td-prio');
    var title = (input.value || '').trim();
    if (!title) return;
    input.value = '';
    try {
      await window.jarvis.call('aletheia_todo_add', { title: title, priority: prio.value });
      await refresh();
    } catch (e) { errEl.textContent = (e && e.message) ? e.message : String(e); }
  });

  refresh();
  setInterval(refresh, 15000);
})();
</script>`;

const VOICE_JOURNAL_WIDGET_HTML = `${ALETHEIA_WIDGET_THEME_CSS}
<style>
.jn-box { width: 100%; box-sizing: border-box; resize: none; background: #0b0c10; border: 1px solid var(--al-border); color: #f8fafc; border-radius: 6px; padding: 7px 8px; font-size: 11px; font-family: inherit; }
.jn-list { display: flex; flex-direction: column; gap: 6px; max-height: 215px; overflow-y: auto; }
.jn-card { background: var(--al-surface); border: 1px solid var(--al-border); border-radius: 6px; padding: 7px 9px; }
.jn-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; cursor: pointer; }
.jn-body { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--al-border); font-size: 11px; line-height: 1.45; color: #e2e8f0; white-space: pre-wrap; }
</style>
<div class="al-shell" style="display:flex;flex-direction:column;gap:8px;padding:2px">
  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
    <div>
      <div class="al-label">OBSIDIAN · PACIFIC/AUCKLAND</div>
      <div style="font-size:13px;font-weight:600;color:#f8fafc">Voice Journal</div>
    </div>
    <div style="display:flex;align-items:center;gap:6px">
      <span id="jn-count" class="al-badge ok">0 ENTRIES</span>
      <button id="jn-refresh" type="button" class="al-btn">Sync</button>
    </div>
  </div>
  <form id="jn-form" style="display:flex;flex-direction:column;gap:6px">
    <textarea id="jn-input" class="jn-box" rows="3" placeholder="Dictate or write raw thoughts — DeepSeek V4.1 Flash structures & appends to THEIA-Vault/Journal/YYYY-MM-DD.md..."></textarea>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
      <span id="jn-status" style="color:var(--al-muted);font-size:10px"></span>
      <button id="jn-submit" type="submit" class="al-btn primary">Log Entry</button>
    </div>
  </form>
  <div id="jn-list" class="jn-list"><div style="color:#64748b;font-size:10px">Loading...</div></div>
</div>
<script>
(function(){
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function parseMcp(raw){
    if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === 'string') {
        try { return JSON.parse(raw.content[0].text); } catch { return raw; }
      }
      return raw;
    }
    return {};
  }
  var listEl = document.getElementById('jn-list');
  var countEl = document.getElementById('jn-count');
  var statusEl = document.getElementById('jn-status');
  var expandedId = null;
  var lastEntries = [];

  function render(){
    countEl.textContent = lastEntries.length + ' RECENT';
    if (!lastEntries.length) {
      listEl.innerHTML = '<div style="color:#64748b;font-size:10px;padding:6px 2px">No journal entries yet.</div>';
      return;
    }
    listEl.innerHTML = lastEntries.map(function(e){
      var open = expandedId === e.id;
      var tags = Array.isArray(e.tags) ? e.tags.map(function(t){ return '<span class="al-badge">#' + esc(t) + '</span>'; }).join(' ') : '';
      var acts = Array.isArray(e.actionItems) && e.actionItems.length
        ? '<div style="margin-top:6px;padding:5px 7px;border-radius:5px;border:1px solid rgba(var(--accent-rgb, 34, 211, 238), 0.35);background:rgba(var(--accent-rgb, 34, 211, 238), 0.12)"><div class="al-label" style="color:var(--accent-hex, #22d3ee)">Action Items</div>' +
          e.actionItems.map(function(a){ return '<div style="font-size:10px;color:#cbd5e1;margin-top:2px">&bull; ' + esc(a) + '</div>'; }).join('') + '</div>'
        : '';
      return '<div class="jn-card">' +
        '<div class="jn-head" data-jn-open="' + esc(e.id) + '">' +
          '<div style="min-width:0;flex:1">' +
            '<div style="font-weight:600;color:#f8fafc;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(e.title) + '</div>' +
            '<div style="font-size:9px;color:var(--al-muted);margin-top:2px">' + esc(e.dateKey) + ' &middot; ' + esc(e.timeLabel) + (e.mood ? ' &middot; ' + esc(e.mood) : '') + '</div>' +
          '</div>' +
          '<span style="color:var(--al-muted);font-size:10px">' + (open ? '&#9650;' : '&#9660;') + '</span>' +
        '</div>' +
        (open ? '<div class="jn-body">' + esc(e.content) + acts + '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px">' + tags + '</div></div>' : '') +
      '</div>';
    }).join('');
  }

  async function refresh(){
    try {
      var raw = await window.jarvis.call('aletheia_journal_list', { limit: 15 });
      var data = parseMcp(raw);
      lastEntries = Array.isArray(data.entries) ? data.entries : [];
      render();
    } catch (e) {
      statusEl.textContent = (e && e.message) ? e.message : String(e);
    }
  }

  document.addEventListener('click', function(ev){
    var el = ev.target;
    while (el && el instanceof HTMLElement) {
      var oid = el.getAttribute('data-jn-open');
      if (oid) {
        expandedId = expandedId === oid ? null : oid;
        render();
        return;
      }
      el = el.parentElement;
    }
  });

  document.getElementById('jn-refresh').addEventListener('click', refresh);
  document.getElementById('jn-form').addEventListener('submit', async function(ev){
    ev.preventDefault();
    var input = document.getElementById('jn-input');
    var btn = document.getElementById('jn-submit');
    var rawText = (input.value || '').trim();
    if (!rawText) return;
    btn.setAttribute('disabled', 'true');
    statusEl.textContent = 'Structuring & writing to Obsidian...';
    try {
      var raw = await window.jarvis.call('aletheia_journal_add', { rawText: rawText });
      var data = parseMcp(raw);
      input.value = '';
      expandedId = data && data.entry ? data.entry.id : null;
      statusEl.textContent = data && data.entry ? ('Saved to ' + data.entry.vaultRelativePath) : 'Saved';
      await refresh();
    } catch (e) {
      statusEl.textContent = (e && e.message) ? e.message : String(e);
    } finally {
      btn.removeAttribute('disabled');
    }
  });

  refresh();
  setInterval(refresh, 20000);
})();
</script>`;

export const ALETHEIA_BUILTIN_WIDGETS: readonly SavedWidget[] = [
  {
    id: 'aletheia-dark-factory',
    name: 'Dark Factory & Swarm Monitor',
    description:
      'Live aletheia-server USD spend, L3/L4/L5 security, writer leases, Stop-Briefings, and durable-pi factory tasks.',
    width: 460,
    height: 420,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: DARK_FACTORY_WIDGET_HTML,
  },
  {
    id: 'aletheia-kanban-board',
    name: 'Aletheia Kanban Board',
    description:
      'Three-column dark-factory Kanban board (Queued, Running, Done/Failed) with one-tap dispatch and abort controls.',
    width: 520,
    height: 400,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: KANBAN_BOARD_WIDGET_HTML,
  },
  {
    id: 'aletheia-kurzgesagt-studio',
    name: 'Kurzgesagt Video Studio',
    description:
      'Live Kurzgesagt Studio render-report.json metrics, remote video status, scripting shortcut, and render task dispatch.',
    width: 440,
    height: 360,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: KURZGESAGT_STUDIO_WIDGET_HTML,
  },
  {
    id: 'aletheia-todo-list',
    name: 'Aletheia To-Do List',
    description:
      'Shared To-Do List synced with aletheia-server, Mobile HUD, and Talk voice tools with priority badges and one-tap completion.',
    width: 380,
    height: 400,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: TODO_LIST_WIDGET_HTML,
  },
  {
    id: 'aletheia-voice-journal',
    name: 'Aletheia Voice Journal',
    description:
      'Shared Voice Journal / Diary synced to Obsidian (THEIA-Vault/Journal/YYYY-MM-DD.md in Pacific/Auckland time) with DeepSeek V4.1 Flash structuring.',
    width: 440,
    height: 430,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: VOICE_JOURNAL_WIDGET_HTML,
  },
  {
    id: 'aletheia-paste-receiver',
    name: 'Paste Receiver',
    description:
      'Send pasted API keys, text, images, videos, and files straight to THEIA.',
    width: 420,
    height: 380,
    frame: 'panel',
    createdAt: ALETHEIA_SEED_TS,
    updatedAt: ALETHEIA_SEED_TS,
    html: `${ALETHEIA_WIDGET_THEME_CSS}
<style>
.pr-thumbs { display: flex; flex-wrap: wrap; gap: 6px; max-height: 112px; overflow-y: auto; }
.pr-thumb { position: relative; width: 64px; height: 64px; border-radius: 6px; overflow: hidden; border: 1px solid rgba(var(--accent-rgb, 34, 211, 238), 0.45); background: #0b0c10; }
.pr-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pr-thumb .pr-badge { position: absolute; left: 3px; bottom: 3px; font-size: 8.5px; font-weight: 700; letter-spacing: 0.06em; padding: 1px 4px; border-radius: 3px; background: rgba(0,0,0,0.78); color: #22d3ee; }
.pr-chip { display: inline-flex; align-items: center; gap: 6px; max-width: 190px; padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(var(--accent-rgb, 34, 211, 238), 0.38); background: rgba(15, 23, 42, 0.88); color: #e2e8f0; font-size: 10.5px; }
.pr-chip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-chip-size { color: #94a3b8; font-size: 9.5px; flex-shrink: 0; }
.pr-thumb button, .pr-chip button { width: 16px; height: 16px; border: 0; border-radius: 999px; background: rgba(0,0,0,0.75); color: #f87171; font-size: 11px; line-height: 16px; cursor: pointer; padding: 0; flex-shrink: 0; }
.pr-thumb button { position: absolute; top: 2px; right: 2px; }
.pr-drop { border: 1px dashed rgba(203, 213, 225, 0.25); border-radius: 6px; padding: 6px; transition: border-color .15s; }
.pr-drop.over { border-color: var(--accent-hex, #22d3ee); background: rgba(var(--accent-rgb, 34, 211, 238), 0.08); }
.pr-banner { font-size: 10.5px; line-height: 1.4; padding: 6px 8px; border-radius: 6px; border: 1px solid rgba(var(--accent-rgb, 34, 211, 238), 0.35); background: rgba(var(--accent-rgb, 34, 211, 238), 0.08); color: #cffafe; }
.pr-banner.ok { border-color: rgba(52, 211, 153, 0.45); background: rgba(16, 185, 129, 0.12); color: #a7f3d0; }
</style>
<div class="j-stack al-shell" id="pr-root">
  <div class="j-between">
    <div class="j-row" style="gap:6px;align-items:center">
      <span class="j-pip" style="background:var(--accent-hex, #22d3ee)"></span>
      <strong style="letter-spacing:0.1em;font-size:11px;color:#cbd5e1">PASTE RECEIVER</strong>
    </div>
    <span id="pr-status" class="al-badge">READY</span>
  </div>
  <div id="pr-onboard" class="pr-banner" style="display:none">
    SETUP: Paste your OpenRouter key (<code>sk-or-v1-...</code>) below and click <strong>Send to THEIA</strong>. Any API key pasted here is filed automatically.
  </div>
  <div id="pr-ok" class="pr-banner ok" style="display:none"></div>
  <form id="pr-form" class="j-stack pr-drop" style="gap:7px">
    <textarea id="pr-text" class="j-input al-input" rows="4" placeholder="Paste any API key, text, image, video, or drop files here... (Cmd/Ctrl+Enter to send)" style="resize:vertical;min-height:76px;font-family:inherit;font-size:11px"></textarea>
    <div id="pr-thumbs" class="pr-thumbs" style="display:none"></div>
    <div class="j-between" style="gap:6px">
      <label class="j-btn al-btn" style="cursor:pointer;display:inline-flex;align-items:center;gap:4px">
        <span>+ Attach</span>
        <input id="pr-files" type="file" multiple style="display:none" />
      </label>
      <div class="j-row" style="gap:5px">
        <button id="pr-clear" type="button" class="j-btn al-btn">Clear</button>
        <button id="pr-send" type="submit" class="j-btn primary al-btn primary">Send to THEIA</button>
      </div>
    </div>
  </form>
  <div id="pr-err" class="al-err"></div>
</div>
<script>
(function(){
  var attachments = [];
  var pendingJobs = 0;
  var form = document.getElementById('pr-form');
  var textEl = document.getElementById('pr-text');
  var filesEl = document.getElementById('pr-files');
  var thumbsEl = document.getElementById('pr-thumbs');
  var statusEl = document.getElementById('pr-status');
  var onboardEl = document.getElementById('pr-onboard');
  var okEl = document.getElementById('pr-ok');
  var errEl = document.getElementById('pr-err');
  var sendBtn = document.getElementById('pr-send');

  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
  function fmtSize(b){ if (!b || b <= 0) return '0 B'; if (b < 1024) return Math.round(b) + ' B'; if (b < 1048576) return (b / 1024).toFixed(1) + ' KB'; return (b / 1048576).toFixed(1) + ' MB'; }

  fetch('/api/aletheia/setup-intake').then(function(r){ return r.ok ? r.json() : null; }).then(function(d){
    if (d && d.ok && !d.openRouterConfigured) {
      onboardEl.style.display = 'block';
    }
  }).catch(function(){});

  function renderThumbs(){
    if (!attachments.length) {
      thumbsEl.style.display = 'none';
      thumbsEl.innerHTML = '';
      return;
    }
    thumbsEl.style.display = 'flex';
    thumbsEl.innerHTML = attachments.map(function(a, i){
      if (a.previewUrl) {
        var badge = a.kind === 'video' ? '<span class="pr-badge">VID</span>' : '';
        return '<div class="pr-thumb" title="' + esc(a.name) + '"><img src="' + esc(a.previewUrl) + '" alt="' + esc(a.name) + '" />' + badge + '<button type="button" data-rm="' + i + '">&times;</button></div>';
      }
      return '<div class="pr-chip" title="' + esc(a.name) + '"><span class="pr-chip-name">' + esc(a.name) + '</span><span class="pr-chip-size">' + esc(fmtSize(a.size)) + '</span><button type="button" data-rm="' + i + '">&times;</button></div>';
    }).join('');
  }

  function compressImage(file){
    return new Promise(function(resolve){
      var reader = new FileReader();
      reader.onload = function(){
        var raw = typeof reader.result === 'string' ? reader.result : '';
        if (!raw) return resolve('');
        var img = new Image();
        img.onload = function(){
          try {
            var w = img.naturalWidth || img.width;
            var h = img.naturalHeight || img.height;
            var scale = Math.min(1, 1280 / Math.max(w, h));
            var c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w * scale));
            c.height = Math.max(1, Math.round(h * scale));
            var ctx = c.getContext('2d');
            if (!ctx) return resolve(raw);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            resolve(c.toDataURL('image/jpeg', 0.82));
          } catch (e) { resolve(raw); }
        };
        img.onerror = function(){ resolve(raw); };
        img.src = raw;
      };
      reader.onerror = function(){ resolve(''); };
      reader.readAsDataURL(file);
    });
  }

  function extractVideoFrames(file){
    return new Promise(function(resolve){
      var url = URL.createObjectURL(file);
      var video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      var done = false;
      function finish(frames){
        if (done) return;
        done = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve(frames);
      }
      var timer = setTimeout(function(){ finish([]); }, 4000);
      video.onerror = function(){ finish([]); };
      video.onloadedmetadata = async function(){
        var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        var vw = video.videoWidth || 640, vh = video.videoHeight || 360;
        var scale = Math.min(1, 960 / Math.max(vw, vh));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(vw * scale));
        c.height = Math.max(1, Math.round(vh * scale));
        var ctx = c.getContext('2d');
        if (!ctx) return finish([]);
        var ratios = dur > 0.2 ? [0.1, 0.35, 0.65, 0.9] : [0];
        var frames = [];
        for (var r = 0; r < ratios.length; r++) {
          if (done) return;
          await new Promise(function(seekRes){
            function onSeeked(){
              video.removeEventListener('seeked', onSeeked);
              try { ctx.drawImage(video, 0, 0, c.width, c.height); frames.push(c.toDataURL('image/jpeg', 0.78)); } catch (e) {}
              seekRes();
            }
            video.addEventListener('seeked', onSeeked);
            try { video.currentTime = dur * ratios[r]; } catch (e) { video.removeEventListener('seeked', onSeeked); seekRes(); }
          });
        }
        finish(frames);
      };
      video.src = url;
    });
  }

  async function uploadToMemory(file){
    try {
      var fd = new FormData();
      fd.append('file', file);
      var res = await fetch('/api/memory/files', { method: 'POST', body: fd });
      if (!res.ok) return null;
      var data = await res.json();
      return (data && data.files && data.files[0]) || null;
    } catch (e) { return null; }
  }

  function addFiles(fileList){
    if (!fileList || !fileList.length) return;
    Array.prototype.slice.call(fileList).forEach(async function(file){
      if (!file || attachments.length >= 8) return;
      pendingJobs += 1;
      statusEl.textContent = 'ATTACHING';
      try {
        var mime = String(file.type || '');
        if (mime.indexOf('image/') === 0) {
          var dataUrl = await compressImage(file);
          if (dataUrl && dataUrl.indexOf('data:image/') === 0) {
            attachments.push({ kind: 'image', name: file.name || ('image-' + (attachments.length + 1) + '.jpg'), mime: mime, size: file.size || 0, previewUrl: dataUrl, dataUrls: [dataUrl] });
          }
        } else if (mime.indexOf('video/') === 0) {
          var res = await Promise.all([uploadToMemory(file), extractVideoFrames(file)]);
          var up = res[0], frames = res[1] || [];
          attachments.push({ kind: 'video', name: (up && up.name) || file.name || 'video.mp4', mime: mime, size: file.size || 0, previewUrl: frames[0] || '', dataUrls: frames, memoryFileId: up && up.id });
        } else {
          var uploaded = await uploadToMemory(file);
          var inlineText = '';
          if ((mime.indexOf('text/') === 0 || mime === 'application/json' || /\.(txt|md|json|csv|ts|tsx|js|py|sh|ps1|yaml|yml|log)$/i.test(file.name || '')) && (file.size || 0) <= 6000) {
            try { inlineText = await file.text(); } catch (e) {}
          }
          attachments.push({ kind: 'file', name: (uploaded && uploaded.name) || file.name || 'file', mime: mime || 'application/octet-stream', size: file.size || 0, memoryFileId: uploaded && uploaded.id, inlineText: inlineText });
        }
        renderThumbs();
      } finally {
        pendingJobs = Math.max(0, pendingJobs - 1);
        if (pendingJobs === 0) statusEl.textContent = 'READY';
      }
    });
  }

  filesEl.addEventListener('change', function(){ addFiles(filesEl.files); filesEl.value = ''; });
  textEl.addEventListener('paste', function(ev){
    var items = ev.clipboardData && ev.clipboardData.items;
    var files = [];
    if (items) {
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (!files.length && ev.clipboardData && ev.clipboardData.files && ev.clipboardData.files.length) {
      files = Array.prototype.slice.call(ev.clipboardData.files);
    }
    if (files.length) addFiles(files);
  });
  form.addEventListener('dragover', function(ev){ ev.preventDefault(); form.classList.add('over'); });
  form.addEventListener('dragleave', function(){ form.classList.remove('over'); });
  form.addEventListener('drop', function(ev){
    ev.preventDefault();
    form.classList.remove('over');
    if (ev.dataTransfer && ev.dataTransfer.files) addFiles(ev.dataTransfer.files);
  });
  thumbsEl.addEventListener('click', function(ev){
    var t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    var idx = t.getAttribute('data-rm');
    if (idx == null) return;
    attachments.splice(Number(idx), 1);
    renderThumbs();
  });
  document.getElementById('pr-clear').addEventListener('click', function(){
    textEl.value = '';
    attachments = [];
    errEl.textContent = '';
    okEl.style.display = 'none';
    renderThumbs();
  });
  textEl.addEventListener('keydown', function(ev){
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      form.requestSubmit();
    }
  });

  function buildPayload(baseText){
    var imgs = [];
    var notes = [];
    attachments.forEach(function(a){
      if (a.kind === 'image' && a.dataUrls) {
        a.dataUrls.forEach(function(u){ if (imgs.length < 6) imgs.push({ name: a.name, type: a.mime, dataUrl: u }); });
      }
    });
    attachments.forEach(function(a){
      if (a.kind === 'video') {
        var added = 0;
        (a.dataUrls || []).forEach(function(u){ if (imgs.length < 6) { imgs.push({ name: a.name + ' [frame ' + (added + 1) + ']', type: 'image/jpeg', dataUrl: u }); added += 1; } });
        notes.push('[Attached video: "' + a.name + '" (' + fmtSize(a.size) + ') — ' + (a.memoryFileId ? 'memory_files id="' + a.memoryFileId + '"' : 'uploaded') + '; ' + (added ? added + ' keyframes attached' : 'no keyframes extracted') + ']');
      } else if (a.kind === 'file') {
        var n = '[Attached file: "' + a.name + '" (' + a.mime + ', ' + fmtSize(a.size) + ') — ' + (a.memoryFileId ? 'memory_files id="' + a.memoryFileId + '" (use memory_files read/search)' : 'uploaded') + ']';
        if (a.inlineText) n += '\\n\`\`\`\\n' + a.inlineText + '\\n\`\`\`';
        notes.push(n);
      }
    });
    var t = (baseText || '').trim() || 'Please inspect the attached image(s)/file(s).';
    return { text: notes.length ? (t + '\\n\\n' + notes.join('\\n')) : t, images: imgs };
  }

  form.addEventListener('submit', async function(ev){
    ev.preventDefault();
    errEl.textContent = '';
    okEl.style.display = 'none';
    var text = textEl.value.trim();
    if (pendingJobs > 0) return;
    if (!text && !attachments.length) return;
    sendBtn.disabled = true;
    statusEl.textContent = 'SAVING';
    try {
      var intake = null;
      if (text) {
        try {
          var ir = await fetch('/api/aletheia/setup-intake', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text }),
          });
          if (ir.ok) intake = await ir.json();
        } catch (e) { intake = null; }
      }

      if (intake && intake.detected) {
        textEl.value = '';
        var saved = Array.isArray(intake.saved) ? intake.saved : [];
        if (saved.length > 0) {
          okEl.innerHTML = saved.map(function(s){
            return '<div><strong>Saved:</strong> ' + esc(s.label) + ' (<code>' + esc(s.masked) + '</code>) — ' + esc(s.detail) + '</div>';
          }).join('');
          okEl.style.display = 'block';
          if (saved.some(function(s){ return s.key === 'OPENROUTER_API_KEY' && s.verified; })) {
            onboardEl.style.display = 'none';
          }
        }
        if (Array.isArray(intake.errors) && intake.errors.length) {
          errEl.textContent = intake.errors.join(' ');
        }
        if (intake.remainingText || attachments.length) {
          var p1 = buildPayload(intake.remainingText || '');
          await window.jarvis.ask(p1.text, p1.images);
        } else if (saved.some(function(s){ return s.key === 'OPENROUTER_API_KEY' && s.verified; })) {
          try {
            await window.jarvis.ask('[System setup event: The user just connected their OpenRouter API key via Paste Receiver. Greet them warmly in 1-2 short sentences and confirm you are online and ready.]', []);
          } catch (e) {}
        }
        attachments = [];
        renderThumbs();
        statusEl.textContent = 'SAVED';
        statusEl.className = 'al-badge ok';
        setTimeout(function(){ statusEl.textContent = 'READY'; statusEl.className = 'al-badge'; }, 2500);
        return;
      }

      statusEl.textContent = 'SENDING';
      var p2 = buildPayload(text);
      await window.jarvis.ask(p2.text, p2.images);
      textEl.value = '';
      attachments = [];
      renderThumbs();
      statusEl.textContent = 'SENT';
      statusEl.className = 'al-badge ok';
      setTimeout(function(){ statusEl.textContent = 'READY'; statusEl.className = 'al-badge'; }, 2000);
    } catch (e) {
      statusEl.textContent = 'ERROR';
      statusEl.className = 'al-badge crimson';
      errEl.textContent = (e && e.message) ? e.message : String(e);
    } finally {
      sendBtn.disabled = false;
    }
  });
})();
</script>`,
  },
];

/**
 * Idempotently registers built-in Aletheia widgets without overwriting any
 * user-edited copy already present in the library.
 */
export function seedAletheiaWidgets(
  lib: Record<string, SavedWidget> = {},
  refreshUnmodified = false,
): { library: Record<string, SavedWidget>; changed: boolean } {
  let changed = false;
  for (const widget of ALETHEIA_BUILTIN_WIDGETS) {
    const existing = lib[widget.id];
    if (!existing) {
      lib[widget.id] = { ...widget };
      changed = true;
    } else if (
      refreshUnmodified &&
      (existing.updatedAt === ALETHEIA_SEED_TS || widget.id === 'aletheia-paste-receiver') &&
      existing.html !== widget.html
    ) {
      lib[widget.id] = { ...widget };
      changed = true;
    }
  }
  return { library: lib, changed };
}

export function loadLibrary(): Record<string, SavedWidget> {
  if (typeof window === 'undefined') {
    return seedAletheiaWidgets({}).library;
  }
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const base = parsed && typeof parsed === 'object' ? (parsed as Record<string, SavedWidget>) : {};
    const prevVersion = localStorage.getItem(ALETHEIA_SEED_VERSION_KEY);
    const needsRefresh = prevVersion !== ALETHEIA_SEED_VERSION;
    const { library, changed } = seedAletheiaWidgets(base, needsRefresh);
    if (changed) saveLibrary(library);
    if (needsRefresh) {
      try { localStorage.setItem(ALETHEIA_SEED_VERSION_KEY, ALETHEIA_SEED_VERSION); } catch { /* ignore */ }
    }
    return library;
  } catch {
    const { library } = seedAletheiaWidgets({});
    return library;
  }
}

function saveLibrary(lib: Record<string, SavedWidget>) {
  try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(lib)); } catch { /* storage full */ }
}

export function getSavedWidget(id: string): SavedWidget | undefined {
  return loadLibrary()[id];
}

export function putSavedWidget(w: SavedWidget) {
  const lib = loadLibrary();
  lib[w.id] = w;
  saveLibrary(lib);
}

export function removeSavedWidget(id: string) {
  const lib = loadLibrary();
  delete lib[id];
  saveLibrary(lib);
  try { localStorage.removeItem(STATE_PREFIX + id); } catch { /* ignore */ }
}

export function loadWidgetState(id: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(STATE_PREFIX + id);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveWidgetState(id: string, state: Record<string, unknown>) {
  try { localStorage.setItem(STATE_PREFIX + id, JSON.stringify(state).slice(0, 200_000)); } catch { /* ignore */ }
}

const STOP_WORDS = new Set(['the', 'my', 'a', 'an', 'widget', 'panel', 'show', 'open', 'of', 'for', 'and', 'with', 'me', 'that', 'this', 'to', 'up', 'please', 'jarvis', 'one']);
const SYNONYMS: Record<string, string> = {
  btc: 'bitcoin', eth: 'ethereum', crypto: 'coin', coins: 'coin', cryptocurrency: 'coin',
  stocks: 'stock', shares: 'stock', market: 'stock', markets: 'stock',
  news: 'headline', headlines: 'headline', stories: 'headline',
  prices: 'price', pricing: 'price', cost: 'price', tracker: 'track', tracking: 'track', watch: 'track', monitor: 'track',
  timer: 'timer', pomodoro: 'timer', focus: 'timer', gpu: 'gpu', graphics: 'gpu', lights: 'light', lamps: 'light',
};

function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t))
    .map((t) => SYNONYMS[t] ?? t.replace(/s$/, ''));
}

/** Finds a saved widget by id, exact name, or the closest name/description match. */
export function findSavedWidget(query: string, minScore = 0.5): SavedWidget | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const all = Object.values(loadLibrary());
  const exact = all.find((w) => w.id === q) ?? all.find((w) => w.name.toLowerCase() === q);
  if (exact) return exact;
  const qt = new Set(tokens(q));
  if (!qt.size) return undefined;
  let best: { w: SavedWidget; score: number } | undefined;
  for (const w of all) {
    const nameT = new Set(tokens(w.name));
    const descT = new Set(tokens(w.description));
    let score = 0;
    for (const t of qt) score += nameT.has(t) ? 1 : descT.has(t) ? 0.5 : 0;
    score /= qt.size;
    if (!best || score > best.score || (score === best.score && w.updatedAt > best.w.updatedAt)) best = { w, score };
  }
  return best && best.score >= minScore ? best.w : undefined;
}

/** One line per saved widget, for Jarvis's prompt and context updates. */
export function savedWidgetBrief(): string {
  const all = Object.values(loadLibrary()).sort((a, b) => b.updatedAt - a.updatedAt);
  if (!all.length) return '(none yet)';
  return all.slice(0, 40).map((w) => `- ${w.name}: ${w.description.replace(/\s+/g, ' ').slice(0, 90)}`).join('\n');
}

function announceLibrary() {
  tellAgent(`Saved custom widgets (reopen with build_widget action "open" and the name):\n${savedWidgetBrief()}`);
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'widget';
}

// ── HUD event helpers ──────────────────────────────────────────────────────

function hud(detail: Record<string, unknown>) {
  window.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));
}

function tellAgent(text: string) {
  window.dispatchEvent(new CustomEvent('jarvis:agent-context', { detail: { text } }));
}

/** Pushes data into a running code-built widget (its jarvis.onData handlers). */
export function sendWidgetData(id: string, data: unknown) {
  window.dispatchEvent(new CustomEvent('jarvis:widget-data', { detail: { id, data } }));
}

/** Compact catalogue of Jarvis's tools for the builder, so widgets can call them. */
export type ToolCatalogue = Array<{ name: string; description: string; parameters?: unknown }>;
let toolCatalogue: () => ToolCatalogue = () => [];
export function setToolCatalogueProvider(fn: () => ToolCatalogue) {
  toolCatalogue = fn;
}

async function runBuilder(body: Record<string, unknown>): Promise<{ name: string; width: number; height: number; html: string; frame?: SavedWidget['frame'] }> {
  const res = await fetch('/api/widget-builder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, tools: toolCatalogue() }),
  });
  const data = await res.json().catch(() => null) as { error?: string; name?: string; width?: number; height?: number; html?: string } | null;
  if (!res.ok || !data?.html) throw new Error(data?.error ?? `The widget builder failed (HTTP ${res.status}).`);
  return {
    name: data.name?.trim() || 'Custom widget',
    width: Math.max(220, Math.min(900, Number(data.width) || 340)),
    height: Math.max(160, Math.min(800, Number(data.height) || 300)),
    html: data.html,
  };
}

const building = new Set<string>();

/** Writes (or rewrites) a widget in the background and swaps it into its panel. */
export function buildInBackground(opts: {
  id: string;
  description: string;
  name?: string;
  previous?: SavedWidget;
  change?: string;
  announce?: boolean;
}) {
  const { id, description, name, previous, change, announce = true } = opts;
  if (building.has(id)) return;
  building.add(id);

  hud({
    command: 'open', widget: 'custom', module_id: id,
    title: (name ?? previous?.name ?? 'Building widget').toUpperCase(),
    widget_config: { building: true, widgetId: id, label: change ? `Updating: ${change}` : description },
  });

  void runBuilder({
    description,
    name: name ?? previous?.name,
    previous_html: previous?.html,
    change,
  })
    .then((out) => {
      const now = Date.now();
      const saved: SavedWidget = {
        id,
        name: name ?? previous?.name ?? out.name,
        description,
        html: out.html,
        width: previous ? previous.width : out.width,
        height: previous ? previous.height : out.height,
        frame: out.frame ?? previous?.frame,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      putSavedWidget(saved);
      hud({ command: 'set_custom', id, title: saved.name.toUpperCase(), width: saved.width, height: saved.height });
      if (announce) tellAgent(`The "${saved.name}" widget is ${previous ? 'updated' : 'built and on screen'}. Mention it briefly if relevant.`);
      if (!previous) announceLibrary();
    })
    .catch((err: Error) => {
      hud({ command: 'set_custom', id, error: err.message });
      notify('Widget build failed', err.message, 'error', 8000);
      if (announce) tellAgent(`Building the widget failed: ${err.message}. Tell the user briefly.`);
    })
    .finally(() => building.delete(id));
}

// ── Tool handlers ──────────────────────────────────────────────────────────

// ── show_widget guard ──────────────────────────────────────────────────────

const PLACEHOLDER_RE = /\b(goes here|lorem ipsum|placeholder|sample (text|data|headline|item)|example (text|data|headline)|tbd|coming soon|insert (text|data|here)|your (text|data) here|headline \d|item \d|story \d)\b|\.\.\.$|…$/i;
const LIVE_RE = /\b(track(er|ing)?|monitor(ing)?|live|real[- ]?time|feed|ticker|watch(er|list)?|dashboard|headlines?|news|prices?|stocks?|crypto|bitcoin|weather|scores?|status)\b/i;

function blockText(b: WidgetBlock): string {
  switch (b.type) {
    case 'heading': return `${b.text} ${b.subtitle ?? ''}`;
    case 'text': return b.text ?? '';
    case 'list': return (b.items ?? []).map((i) => `${i.title} ${i.subtitle ?? ''} ${i.meta ?? ''}`).join(' ');
    case 'row': return (b.blocks ?? []).map(blockText).join(' ');
    case 'table': return (b.rows ?? []).flat().join(' ');
    default: return '';
  }
}

/**
 * Why a spec should go to the builder instead: it has placeholder text, or it
 * is meant to stay live (a tracker, a feed) — which a static spec cannot do,
 * so the voice model ends up inventing the contents.
 */
function needsBuilder(spec: WidgetSpec, title: string): string | null {
  const texts = spec.blocks.flatMap((b) => (b.type === 'row' ? b.blocks : [b])).map(blockText);
  if (texts.some((t) => PLACEHOLDER_RE.test(t.trim()))) return 'it contained placeholder text instead of real data';
  const listsOfItems = spec.blocks.flatMap((b) => (b.type === 'list' ? b.items ?? [] : []));
  if (listsOfItems.length >= 2 && listsOfItems.every((i, n) => new RegExp(`\\b${n + 1}\\b`).test(i.title))) {
    return 'its list items were numbered stand-ins';
  }
  const kinds = new Set(spec.blocks.map((b) => b.type));
  const hasData = ['stat', 'stats', 'chart', 'gauge', 'gauges', 'table', 'progress', 'countdown', 'image'].some((k) => kinds.has(k as WidgetBlock['type']));
  const interactive = ['buttons', 'choices', 'toggle', 'slider'].some((k) => kinds.has(k as WidgetBlock['type']));
  if (LIVE_RE.test(title) && !hasData && !interactive) return 'it is meant to show live data but had none';
  if (/\b(track(er|ing)?|monitor|live|real[- ]?time|feed|ticker)\b/i.test(title)) return 'a tracker has to keep updating, which a one-off display cannot do';
  return null;
}

export function handleShowWidget(args: Record<string, unknown>) {
  const { spec, error } = parseSpec(args.spec ?? args.blocks);
  if (!spec) return { error };
  const title = String(args.title ?? spec.title ?? 'Display').trim();

  const reason = needsBuilder(spec, title);
  if (reason) {
    // A saved widget for this already exists — bring it back rather than fake one.
    const saved = findSavedWidget(title, 0.6);
    if (saved) {
      hud({ command: 'open', widget: 'custom', module_id: saved.id, title: saved.name.toUpperCase(), widget_config: { widgetId: saved.id } });
      return {
        success: true,
        redirected: 'opened_saved_widget',
        message: `Opened the saved "${saved.name}" widget instead. Next time use build_widget action "open" for saved widgets.`,
      };
    }
    const hints = spec.blocks.map(blockText).filter((t) => t && !PLACEHOLDER_RE.test(t)).join(' ').slice(0, 400);
    const result = handleBuildWidget({
      action: 'create',
      name: title.replace(/\b\w/g, (c) => c.toUpperCase()),
      description: `${title}. ${hints} Show real, live data and keep it updating.`.trim(),
    });
    return {
      ...result,
      redirected: 'sent_to_widget_builder',
      message: `This was handed to the widget builder because ${reason}. It will appear with real data in about 20–40 seconds — tell the user it is on its way. For live or tracking widgets call build_widget yourself next time.`,
    };
  }

  const id = String(args.widget_id ?? '').trim() || `gen-${slug(title)}`;
  hud({
    command: 'open', widget: 'dynamic', module_id: id, title: title.toUpperCase(),
    widget_config: { spec: { ...spec, title } },
  });
  return {
    success: true,
    widget_id: id,
    message: 'Widget is on screen. Reuse the same widget_id to update it in place. Do not read the widget contents aloud unless asked.',
  };
}

export function handleBuildWidget(args: Record<string, unknown>) {
  const action = String(args.action ?? 'create');
  const query = String(args.widget ?? args.name ?? '').trim();

  if (action === 'list') {
    const all = Object.values(loadLibrary()).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!all.length) return { success: true, widgets: [], message: 'No custom widgets have been built yet.' };
    return { success: true, widgets: all.map((w) => ({ name: w.name, id: w.id, description: w.description.slice(0, 120) })) };
  }

  if (action === 'create') {
    const description = String(args.description ?? '').trim();
    if (!description) return { error: 'Describe what the widget should show and do.' };
    const name = String(args.name ?? '').trim() || undefined;
    // Asked for something that is already saved: reopen it instead of rebuilding.
    const existing = name ? findSavedWidget(name, 0.75) : undefined;
    if (existing && !args.force_new) {
      hud({ command: 'open', widget: 'custom', module_id: existing.id, title: existing.name.toUpperCase(), widget_config: { widgetId: existing.id } });
      return {
        success: true,
        widget_id: existing.id,
        message: `A saved "${existing.name}" widget already exists, so it was reopened. To change it, use action "edit". To build a separate one anyway, call create again with force_new "true".`,
      };
    }
    const id = `cw-${slug(name ?? description.split(/\s+/).slice(0, 4).join(' '))}-${Date.now().toString(36).slice(-4)}`;
    buildInBackground({ id, description, name });
    return {
      success: true,
      widget_id: id,
      message: 'Building it now — it appears on the HUD in about 10–30 seconds and you will get a note when it is ready. Tell the user it is on its way; do not wait.',
    };
  }

  const found = query ? findSavedWidget(query) : undefined;
  if (!found) {
    const names = Object.values(loadLibrary()).map((w) => w.name);
    return {
      error: query ? `No saved widget matches "${query}".` : 'Say which widget.',
      saved_widgets: names,
      hint: action === 'open'
        ? 'If it does not exist yet, use action "create".'
        : 'If it is an instant panel you made with show_widget (its id starts with "gen-"), change it by calling show_widget again with that same widget_id and the full updated spec. ' +
          'Never hand a widget change to jarvis_execute_task or computer_use.',
    };
  }

  switch (action) {
    case 'open':
      hud({ command: 'open', widget: 'custom', module_id: found.id, title: found.name.toUpperCase(), widget_config: { widgetId: found.id } });
      return { success: true, widget_id: found.id, message: `Opened "${found.name}".` };
    case 'edit': {
      const change = String(args.change ?? args.description ?? '').trim();
      if (!change) return { error: 'Say what to change.' };
      buildInBackground({ id: found.id, description: found.description, previous: found, change });
      return { success: true, widget_id: found.id, message: `Updating "${found.name}" now; it refreshes in place in a few seconds.` };
    }
    case 'send_data': {
      let data: unknown = args.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { /* plain string is fine */ }
      }
      hud({ command: 'open', widget: 'custom', module_id: found.id, title: found.name.toUpperCase(), widget_config: { widgetId: found.id } });
      sendWidgetData(found.id, data);
      return { success: true, message: `Sent data to "${found.name}".` };
    }
    case 'close':
      hud({ command: 'close_id', id: found.id });
      return { success: true, message: `Closed "${found.name}".` };
    case 'delete':
      hud({ command: 'close_id', id: found.id });
      removeSavedWidget(found.id);
      return { success: true, message: `Deleted "${found.name}" from the widget library.` };
    default:
      return { error: `Unknown action "${action}". Use create, edit, open, send_data, close, delete or list.` };
  }
}
