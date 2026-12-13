/**
 * The page a code-built widget runs in: a sandboxed iframe (no same-origin,
 * so it cannot read the app's storage, cookies or call its APIs directly),
 * a base stylesheet that matches the HUD, and the `jarvis` bridge, which
 * talks to the parent over postMessage. Pure strings — safe to import from
 * the server for the builder's prompt.
 */

export const WIDGET_BASE_CSS = String.raw`
/* Touch and drag, not a document: no text highlighting or image dragging, except in fields. */
*{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
img,svg,a{-webkit-user-drag:none}
input,textarea,select,[contenteditable]:not([contenteditable="false"]),[contenteditable]:not([contenteditable="false"]) *{-webkit-user-select:text;user-select:text;-webkit-touch-callout:default}
:root{
  color-scheme:dark;
  --accent-rgb:34,211,238;
  --accent: rgb(var(--accent-rgb));
  --ink:#e8f6ff; --ink-dim:rgba(200,230,245,.56); --ink-faint:rgba(200,230,245,.28);
  --amber:#ffb547; --secondary:var(--amber); --red:#ff5a6e; --mint:#7cf5c4;
  --line:rgba(var(--accent-rgb),.18);
  --hud-font:'Oxanium',system-ui,sans-serif;
}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:transparent;color:var(--ink);font:13px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
body{padding:14px 16px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(var(--accent-rgb),.25) transparent}
button,input,select,textarea{font:inherit;color:inherit}
svg{color:var(--ink);overflow:visible}
svg text{fill:var(--ink-dim);font-family:var(--hud-font);font-size:10px}
a{color:var(--accent)}
select,option{background:#03121a;color:var(--ink)}
h1,h2,h3{font-family:var(--hud-font);font-weight:600;margin:0;line-height:1.15}
h1{font-size:22px} h2{font-size:17px} h3{font-size:14px}
p{margin:0}
.j-num{font-family:var(--hud-font);font-variant-numeric:tabular-nums}
.j-label{font-size:10.5px;letter-spacing:.08em;color:var(--ink-dim)}
.j-dim{color:var(--ink-dim)} .j-faint{color:var(--ink-faint)} .j-accent{color:var(--accent)}
.j-up{color:var(--mint)} .j-down{color:var(--red)} .j-warn{color:var(--amber)}
.j-stack{display:flex;flex-direction:column;gap:12px}
.j-row{display:flex;align-items:center;gap:10px}
.j-between{display:flex;align-items:center;justify-content:space-between;gap:10px}
.j-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.j-grid.c3{grid-template-columns:repeat(3,minmax(0,1fr))} .j-grid.c4{grid-template-columns:repeat(4,minmax(0,1fr))}
.j-stat-value{font-family:var(--hud-font);font-size:28px;font-weight:500;line-height:1;font-variant-numeric:tabular-nums;text-shadow:0 0 18px rgba(var(--accent-rgb),.35)}
.j-stat-value.lg{font-size:40px} .j-stat-value.sm{font-size:20px}
.j-stat-unit{font-family:var(--hud-font);font-size:12px;color:var(--ink-dim);margin-left:4px}
.j-section{border-top:1px solid var(--line);padding-top:10px}
.j-divider{height:1px;background:linear-gradient(90deg,rgba(var(--accent-rgb),.4),transparent);border:0;margin:2px 0}
.j-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 14px;font-family:var(--hud-font);font-size:12px;font-weight:600;letter-spacing:.06em;background:rgba(var(--accent-rgb),.08);border:1px solid rgba(var(--accent-rgb),.35);color:var(--ink);cursor:pointer;clip-path:polygon(0 0,calc(100% - 8px) 0,100% 8px,100% 100%,8px 100%,0 calc(100% - 8px));transition:background .15s,border-color .15s,transform .1s}
.j-btn:hover{background:rgba(var(--accent-rgb),.2);border-color:rgba(var(--accent-rgb),.8)}
.j-btn:active{transform:scale(.97)}
.j-btn.primary{background:rgba(var(--accent-rgb),.85);color:#001018;border-color:transparent}
.j-btn.primary:hover{background:var(--accent);box-shadow:0 0 18px rgba(var(--accent-rgb),.5)}
.j-btn.danger{background:rgba(255,90,110,.1);border-color:rgba(255,90,110,.45);color:#ffd6dc}
.j-btn:disabled{opacity:.45;pointer-events:none}
.j-btn:focus-visible,.j-chip:focus-visible,.j-input:focus-visible{outline:1px solid var(--accent);outline-offset:2px}
.j-chip{padding:6px 12px;font-size:12.5px;border:1px solid rgba(var(--accent-rgb),.3);background:rgba(var(--accent-rgb),.05);border-radius:999px;cursor:pointer;transition:background .15s,border-color .15s}
.j-chip:hover{border-color:rgba(var(--accent-rgb),.8);background:rgba(var(--accent-rgb),.16)}
.j-chip.on{background:rgba(var(--accent-rgb),.85);color:#001018;border-color:transparent}
.j-input{width:100%;height:32px;padding:0 10px;background:rgba(0,0,0,.35);border:1px solid rgba(var(--accent-rgb),.3);color:var(--ink);outline:none}
.j-input:focus{border-color:var(--accent)}
.j-toggle{appearance:none;-webkit-appearance:none;position:relative;width:38px;height:18px;margin:0;flex-shrink:0;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.18);cursor:pointer;clip-path:polygon(0 0,calc(100% - 5px) 0,100% 5px,100% 100%,5px 100%,0 calc(100% - 5px));transition:background .2s,border-color .2s}
.j-toggle::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:12px;background:rgba(255,255,255,.45);transition:left .2s,background .2s,box-shadow .2s}
.j-toggle:checked{background:rgba(var(--accent-rgb),.25);border-color:var(--accent)}
.j-toggle:checked::after{left:20px;background:var(--accent);box-shadow:0 0 10px rgba(var(--accent-rgb),.8)}
.j-range{-webkit-appearance:none;appearance:none;width:100%;height:22px;background:transparent;cursor:pointer}
.j-range::-webkit-slider-runnable-track{height:3px;background:rgba(255,255,255,.12)}
.j-range::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;margin-top:-5.5px;background:#001018;border:2px solid var(--accent);transform:rotate(45deg);box-shadow:0 0 10px rgba(var(--accent-rgb),.7)}
.j-bar{position:relative;height:5px;background:rgba(255,255,255,.08);overflow:hidden}
.j-bar>i{position:absolute;inset:0 auto 0 0;background:var(--accent);box-shadow:0 0 10px rgba(var(--accent-rgb),.6);transition:width .6s cubic-bezier(.2,.8,.2,1)}
.j-list{list-style:none;margin:0;padding:0}
.j-list>li{display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.05)}
.j-list>li:last-child{border-bottom:0}
.j-list>li::before{content:'';width:2px;height:14px;background:rgba(var(--accent-rgb),.6);flex-shrink:0}
.j-table{width:100%;border-collapse:collapse;font-size:12px}
.j-table th{font-weight:400;font-size:10.5px;letter-spacing:.08em;color:var(--ink-dim);text-align:left;padding:6px 8px;border-bottom:1px solid rgba(var(--accent-rgb),.25)}
.j-table td{padding:6px 8px;border-bottom:1px solid rgba(255,255,255,.04)}
.j-card{padding:10px 12px;background:rgba(var(--accent-rgb),.04);border:1px solid var(--line)}
.j-pip{display:inline-block;width:6px;height:6px;background:var(--accent);box-shadow:0 0 8px rgba(var(--accent-rgb),.9);transform:rotate(45deg)}
.j-spin{width:14px;height:14px;border:1.5px solid rgba(var(--accent-rgb),.25);border-top-color:var(--accent);border-radius:50%;animation:j-spin .8s linear infinite}
@keyframes j-spin{to{transform:rotate(360deg)}}
.j-in{animation:j-in .35s cubic-bezier(.2,.8,.2,1) both}
@keyframes j-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.j-glow{text-shadow:0 0 18px rgba(var(--accent-rgb),.45)}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

/** The bridge. __ID__, __STATE__ and __DATA__ are replaced per widget. */
const SDK_TEMPLATE = String.raw`
(function(){
  var pending = {}, seq = 0, dataFns = [], themeFns = [];
  var lastData = __DATA__;
  var state = __STATE__ || {};
  function rpc(type, payload){
    return new Promise(function(resolve, reject){
      var id = ++seq;
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ __jw: 1, id: id, type: type, payload: payload || {} }, '*');
      setTimeout(function(){ if (pending[id]) { delete pending[id]; reject(new Error('Jarvis did not answer "' + type + '"')); } }, 60000);
    });
  }
  window.addEventListener('message', function(e){
    if (e.source !== parent) return;
    var m = e.data; if (!m || !m.__jw) return;
    if (m.reply) {
      var p = pending[m.reply]; if (!p) return; delete pending[m.reply];
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
      return;
    }
    // Jarvis asked what this widget says (manage_widgets read).
    if (m.type === 'read') {
      try { parent.postMessage({ __jw: 1, type: 'read-result', payload: { nonce: m.payload && m.payload.nonce, text: String(document.body.innerText || '').slice(0, 8000) } }, '*'); } catch (_) {}
      return;
    }
    if (m.type === 'data') { lastData = m.payload; dataFns.forEach(function(f){ try { f(m.payload); } catch (err) { report(err); } }); }
    if (m.type === 'theme') {
      document.documentElement.style.setProperty('--accent-rgb', m.payload.accent);
      themeFns.forEach(function(f){ try { f(m.payload); } catch (err) { report(err); } });
    }
  });
  function report(err){
    try { parent.postMessage({ __jw: 1, type: 'error', payload: { message: String(err && err.message || err), stack: String(err && err.stack || '').slice(0, 800) } }, '*'); } catch (_) {}
  }
  window.addEventListener('error', function(e){ report(e.error || e.message); });
  window.addEventListener('unhandledrejection', function(e){ report(e.reason); });
  // ── Keep everything on the HUD palette, whatever the widget code does ──
  function rgbOf(c){ var m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; var p = m[1].split(/[ ,/]+/).map(parseFloat); return p; }
  function isDark(c){ var p = rgbOf(c); if (!p) return false; if (p.length > 3 && p[3] < 0.15) return false; return (0.2126*p[0] + 0.7152*p[1] + 0.0722*p[2]) / 255 < 0.32; }
  var SHAPES = { path:1, line:1, polyline:1, polygon:1, circle:1, rect:1, ellipse:1 };
  function fixInk(){
    var els = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < els.length && i < 3000; i++) {
      var el = els[i], tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'canvas' || tag === 'img') continue;
      if (el.closest && el.closest('.j-btn.primary,.j-chip.on,[data-keep-color]')) continue;
      var cs = getComputedStyle(el);
      if (el instanceof SVGElement) {
        if (tag === 'text' || tag === 'tspan') { if (isDark(cs.fill)) el.style.fill = 'var(--ink-dim)'; continue; }
        if (SHAPES[tag]) {
          var lineLike = tag === 'path' || tag === 'polyline' || tag === 'line';
          if (cs.stroke !== 'none' && isDark(cs.stroke)) el.style.stroke = 'rgba(var(--accent-rgb),.9)';
          if (cs.fill !== 'none' && isDark(cs.fill)) {
            if (lineLike) {
              // An unstyled path is meant to be a line, not a black blob.
              el.style.fill = 'none';
              if (cs.stroke === 'none') { el.style.stroke = 'rgb(var(--accent-rgb))'; el.style.strokeWidth = '1.75'; }
            } else {
              el.style.fill = 'rgba(var(--accent-rgb),.14)';
            }
          }
        }
        continue;
      }
      var hasText = false;
      for (var n = el.firstChild; n; n = n.nextSibling) { if (n.nodeType === 3 && n.nodeValue.trim()) { hasText = true; break; } }
      if (hasText && isDark(cs.color)) el.style.color = 'var(--ink)';
      // Opaque dark fills hide the glass; translucent ones (inputs, overlays) are fine.
      var bg = rgbOf(cs.backgroundColor);
      if (bg && (bg.length < 4 || bg[3] > 0.85) && isDark(cs.backgroundColor) && tag !== 'select' && tag !== 'option' && tag !== 'input') {
        el.style.backgroundColor = 'rgba(var(--accent-rgb),.05)';
      }
    }
  }
  var inkTimer = null;
  function scheduleInk(){ clearTimeout(inkTimer); inkTimer = setTimeout(fixInk, 120); }
  document.addEventListener('DOMContentLoaded', function(){
    fixInk();
    new MutationObserver(scheduleInk).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  window.addEventListener('load', function(){ fixInk(); setTimeout(fixInk, 800); setTimeout(fixInk, 3000); });

  // Chart.js draws in black by default. Theme it the moment the library loads.
  function themeChart(C){
    try {
      var cs = getComputedStyle(document.documentElement);
      var acc = cs.getPropertyValue('--accent-rgb').trim();
      C.defaults.color = 'rgba(200,230,245,0.6)';
      C.defaults.borderColor = 'rgba(255,255,255,0.08)';
      C.defaults.font.family = "'Oxanium', system-ui, sans-serif";
      C.defaults.backgroundColor = 'rgba(' + acc + ',0.25)';
      if (C.defaults.elements) {
        if (C.defaults.elements.line) { C.defaults.elements.line.borderColor = 'rgb(' + acc + ')'; C.defaults.elements.line.borderWidth = 1.75; }
        if (C.defaults.elements.point) { C.defaults.elements.point.backgroundColor = 'rgb(' + acc + ')'; C.defaults.elements.point.borderColor = 'rgb(' + acc + ')'; }
        if (C.defaults.elements.bar) C.defaults.elements.bar.backgroundColor = 'rgba(' + acc + ',0.6)';
        if (C.defaults.elements.arc) C.defaults.elements.arc.borderColor = 'transparent';
      }
      if (C.defaults.plugins && C.defaults.plugins.legend) C.defaults.plugins.legend.labels.color = 'rgba(200,230,245,0.7)';
      // Chart.js 4's automatic palette is blue/pink/purple — replace it with ours.
      if (C.defaults.plugins) C.defaults.plugins.colors = { enabled: false };
      var palette = ['rgb(' + acc + ')', '#ffb547', 'rgba(' + acc + ',0.5)', 'rgba(255,181,71,0.5)', 'rgba(' + acc + ',0.3)'];
      var fills = ['rgba(' + acc + ',0.22)', 'rgba(255,181,71,0.22)', 'rgba(' + acc + ',0.12)', 'rgba(255,181,71,0.12)', 'rgba(' + acc + ',0.08)'];
      if (C.register) C.register({
        id: 'jarvisPalette',
        beforeUpdate: function(chart){
          var sets = (chart.data && chart.data.datasets) || [];
          var arcs = /pie|doughnut|polarArea/.test(chart.config.type);
          sets.forEach(function(ds, i){
            if (arcs) {
              if (!ds.backgroundColor) ds.backgroundColor = (ds.data || []).map(function(_, j){ return palette[j % palette.length]; });
              return;
            }
            if (!ds.borderColor) ds.borderColor = palette[i % palette.length];
            if (!ds.backgroundColor) ds.backgroundColor = chart.config.type === 'bar' ? palette[i % palette.length] : fills[i % fills.length];
            if (!ds.pointBackgroundColor) ds.pointBackgroundColor = ds.borderColor;
          });
        }
      });
      if (C.defaults.plugins && C.defaults.plugins.tooltip) { C.defaults.plugins.tooltip.backgroundColor = 'rgba(0,12,18,0.92)'; C.defaults.plugins.tooltip.borderColor = 'rgba(' + acc + ',0.4)'; C.defaults.plugins.tooltip.borderWidth = 1; }
    } catch (_) {}
  }
  var chartLib;
  try {
    Object.defineProperty(window, 'Chart', { configurable: true, get: function(){ return chartLib; }, set: function(v){ chartLib = v; if (v && v.defaults) themeChart(v); } });
  } catch (_) {}

  var saveTimer = null;
  window.jarvis = {
    widgetId: __ID__,
    call: function(tool, args){ return rpc('call', { tool: tool, args: args || {} }); },
    ask: function(text, images){ return rpc('ask', { text: String(text == null ? '' : text), images: Array.isArray(images) ? images : undefined }); },
    tell: function(text){ return rpc('tell', { text: String(text) }); },
    notify: function(title, message, level){ return rpc('notify', { title: title, message: message, level: level }); },
    openUrl: function(url){ return rpc('url', { url: url }); },
    openWidget: function(name){ return rpc('widget', { name: name }); },
    setTitle: function(title){ return rpc('title', { title: String(title) }); },
    resize: function(w, h){ return rpc('resize', { width: w, height: h }); },
    close: function(){ return rpc('close', {}); },
    api: function(name, params){ return rpc('api', { name: name, params: params || {} }); },
    ha: {
      states: function(filter){ return rpc('ha_states', { filter: filter || '' }); },
      call: function(domain, service, data){ return rpc('ha_call', { domain: domain, service: service, data: data || {} }); }
    },
    storage: {
      get: function(key, fallback){ return Object.prototype.hasOwnProperty.call(state, key) ? state[key] : fallback; },
      set: function(key, value){
        state[key] = value;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function(){ rpc('store', { state: state }).catch(function(){}); }, 250);
        return value;
      },
      all: function(){ return JSON.parse(JSON.stringify(state)); }
    },
    onData: function(fn){ dataFns.push(fn); if (lastData !== null && lastData !== undefined) { try { fn(lastData); } catch (err) { report(err); } } },
    onTheme: function(fn){ themeFns.push(fn); },
    accent: function(alpha){ var v = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim(); return alpha == null ? 'rgb(' + v + ')' : 'rgba(' + v + ',' + alpha + ')'; }
  };
})();
`;

function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function buildWidgetDocument(opts: {
  id: string;
  html: string;
  accent: string;
  state: Record<string, unknown>;
  data?: unknown;
  /** The frame the widget sits in. Edge-to-edge and floating widgets get no body padding. */
  frame?: 'panel' | 'card' | 'bare' | 'media';
}): string {
  const sdk = SDK_TEMPLATE
    .replace('__ID__', jsonForScript(opts.id))
    .replace('__STATE__', jsonForScript(opts.state))
    .replace('__DATA__', jsonForScript(opts.data ?? null));
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Oxanium:wght@300;400;500;600;700&display=swap" rel="stylesheet">
<style>${WIDGET_BASE_CSS}:root{--accent-rgb:${opts.accent}}${opts.frame === 'media' ? 'body{padding:0}' : opts.frame === 'bare' ? 'body{padding:6px 8px;text-shadow:0 1px 10px rgba(0,0,0,.75)}' : ''}</style>
<script>${sdk}</script>
</head><body>${opts.html}</body></html>`;
}
