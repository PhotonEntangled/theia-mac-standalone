/**
 * Styles for the Projects page. Kept beside the page rather than in
 * globals.css because nothing else uses them; they build on the shared
 * `--accent-rgb` / `--jv-*` tokens so every theme carries through.
 */
export const PROJECTS_CSS = /* css */ `
/* ── Folder vault ─────────────────────────────────────────────────────── */
.pj-folder {
  position: relative; display: block; width: 100%; height: 218px;
  text-align: left; perspective: 900px;
  --tint: rgb(var(--accent-rgb));
  animation: pj-rise .5s cubic-bezier(.2,.7,.2,1) both;
}
.pj-folder-back {
  position: absolute; inset: 0;
  background: linear-gradient(180deg, rgba(var(--accent-rgb), 0.22), rgba(var(--accent-rgb), 0.06));
  clip-path: polygon(0 14px, 12px 0, 38% 0, calc(38% + 18px) 22px, calc(100% - 12px) 22px, 100% 34px, 100% 100%, 0 100%);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.4);
}
.pj-folder-back::after {
  content: ''; position: absolute; left: 14px; top: 8px; width: 26%; height: 3px;
  background: var(--tint); box-shadow: 0 0 10px var(--tint);
}
.pj-folder-papers { position: absolute; left: 18px; right: 18px; top: 30px; height: 120px; pointer-events: none; }
.pj-folder-paper {
  position: absolute; bottom: 0; width: 46%; height: 104px;
  background: rgba(6, 18, 32, 0.92);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.35), 0 6px 18px rgba(0,0,0,0.5);
  overflow: hidden; display: grid; place-items: center;
  color: rgba(var(--accent-rgb), 0.8);
  transition: transform .45s cubic-bezier(.2,.7,.2,1);
}
.pj-folder-paper img { width: 100%; height: 100%; object-fit: cover; }
.pj-folder-paper:nth-child(1) { left: 2%;  transform: rotate(-5deg) translateY(10px); }
.pj-folder-paper:nth-child(2) { left: 27%; transform: rotate(1deg)  translateY(2px); z-index: 1; }
.pj-folder-paper:nth-child(3) { left: 52%; transform: rotate(6deg)  translateY(12px); }
.pj-folder:hover .pj-folder-paper:nth-child(1) { transform: rotate(-9deg) translate(-6px, -16px); }
.pj-folder:hover .pj-folder-paper:nth-child(2) { transform: rotate(1deg)  translateY(-26px); }
.pj-folder:hover .pj-folder-paper:nth-child(3) { transform: rotate(10deg) translate(6px, -14px); }
.pj-folder-front {
  position: absolute; left: 0; right: 0; bottom: 0; height: 132px; z-index: 2;
  padding: 14px 16px 12px;
  display: flex; flex-direction: column; justify-content: flex-end; gap: 6px;
  background:
    repeating-linear-gradient(180deg, rgba(255,255,255,0.02) 0 1px, transparent 1px 3px),
    linear-gradient(170deg, rgba(var(--accent-rgb), 0.2), rgba(4, 14, 26, 0.9) 55%);
  backdrop-filter: blur(14px) saturate(160%); -webkit-backdrop-filter: blur(14px) saturate(160%);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.55), inset 0 1px 0 rgba(255,255,255,0.25), 0 -8px 24px -10px rgba(var(--accent-rgb), 0.5);
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%);
  transform-origin: 50% 100%;
  transition: transform .45s cubic-bezier(.2,.7,.2,1), box-shadow .3s;
}
.pj-folder:hover .pj-folder-front { transform: rotateX(-24deg); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.95), inset 0 1px 0 rgba(255,255,255,0.4), 0 -10px 34px -8px rgba(var(--accent-rgb), 0.8); }
.pj-folder:focus-visible { outline: 2px solid rgb(var(--accent-rgb)); outline-offset: 4px; }
.pj-folder.is-new .pj-folder-back, .pj-folder.is-new .pj-folder-front { background: rgba(var(--accent-rgb), 0.04); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.25); backdrop-filter: none; }
.pj-folder.is-new:hover .pj-folder-front { transform: none; background: rgba(var(--accent-rgb), 0.1); }

@keyframes pj-rise { from { opacity: 0; transform: translateY(18px) scale(.96); } to { opacity: 1; transform: none; } }

/* ── Blueprint ────────────────────────────────────────────────────────── */
.pj-blueprint { position: absolute; inset: 0; overflow: hidden; background: #030d1c; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
.pj-blueprint.is-panning { cursor: grabbing; }
.pj-blueprint-vignette {
  position: absolute; inset: 0; pointer-events: none;
  background:
    radial-gradient(70% 60% at 50% 45%, transparent 40%, rgba(1, 5, 12, 0.75) 100%),
    radial-gradient(40% 35% at 20% 10%, rgba(var(--accent-rgb), 0.12), transparent 70%);
}
.pj-blueprint-scan {
  position: absolute; left: 0; right: 0; top: 0; height: 140px; pointer-events: none;
  background: linear-gradient(180deg, transparent, rgba(var(--accent-rgb), 0.16) 80%, rgba(var(--accent-rgb), 0.7) 99%, transparent);
  animation: pj-scan 1.1s cubic-bezier(.4,0,.2,1) both; animation-delay: var(--pj-intro, 0ms);
}
@keyframes pj-scan { from { transform: translateY(-140px); opacity: 1; } to { transform: translateY(110vh); opacity: 0; } }
.pj-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }

.pj-item {
  position: absolute; display: flex; flex-direction: column;
  cursor: grab; touch-action: none;
  animation: pj-materialize .62s cubic-bezier(.3,0,.2,1) both;
  transition: filter .2s;
}
@keyframes pj-materialize {
  0% { opacity: 0; clip-path: inset(0 0 100% 0); transform: translateY(8px); filter: brightness(2.8) saturate(1.5); }
  12% { opacity: 1; }
  62% { clip-path: inset(0 0 0% 0); transform: none; filter: brightness(1.7) saturate(1.2); }
  /* clip-path cannot blend into "none", so it is dropped in one step once nothing is hidden. */
  63%, 100% { opacity: 1; clip-path: none; transform: none; filter: none; }
}
/* The line of light that prints each item. */
.pj-item::before {
  content: ''; position: absolute; left: -6px; right: -6px; top: 0; height: 2px; z-index: 6; pointer-events: none; opacity: 0;
  background: linear-gradient(90deg, transparent, rgba(var(--accent-rgb), 1) 18%, #fff 50%, rgba(var(--accent-rgb), 1) 82%, transparent);
  box-shadow: 0 0 14px 2px rgba(var(--accent-rgb), 0.9);
  animation: pj-print-line .62s cubic-bezier(.3,0,.2,1) both; animation-delay: inherit;
}
@keyframes pj-print-line {
  0% { top: 0; opacity: 0; }
  10% { opacity: 1; }
  58% { top: 100%; opacity: 1; }
  75%, 100% { top: 100%; opacity: 0; }
}
.pj-item.is-dragging::before { display: none; }
.pj-item:hover { z-index: 5; }
.pj-item.is-dragging { z-index: 20; cursor: grabbing; animation: none; filter: drop-shadow(0 18px 30px rgba(0,0,0,0.6)) drop-shadow(0 0 22px rgba(var(--accent-rgb), 0.5)); }
.pj-item.is-over-machine { opacity: .35; }

.pj-frame {
  position: relative; flex: 1; min-height: 0; overflow: hidden;
  background: rgba(4, 14, 28, 0.55);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.28);
  transition: box-shadow .2s, background .2s;
}
.pj-frame.is-model {
  background:
    radial-gradient(60% 50% at 50% 62%, rgba(var(--accent-rgb), 0.16), transparent 72%),
    repeating-linear-gradient(180deg, rgba(var(--accent-rgb), 0.035) 0 1px, transparent 1px 4px),
    rgba(3, 12, 24, 0.5);
}
.pj-item:hover .pj-frame, .pj-item.is-dragging .pj-frame { box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.9), 0 0 26px -6px rgba(var(--accent-rgb), 0.7); }
.pj-corner { position: absolute; width: 12px; height: 12px; pointer-events: none; border: 0 solid rgb(var(--accent-rgb)); filter: drop-shadow(0 0 4px rgba(var(--accent-rgb), 0.9)); }
.pj-corner.tl { left: -1px; top: -1px; border-left-width: 2px; border-top-width: 2px; }
.pj-corner.tr { right: -1px; top: -1px; border-right-width: 2px; border-top-width: 2px; }
.pj-corner.bl { left: -1px; bottom: -1px; border-left-width: 2px; border-bottom-width: 2px; }
.pj-corner.br { right: -1px; bottom: -1px; border-right-width: 2px; border-bottom-width: 2px; }
.pj-dims {
  position: absolute; left: 8px; top: 7px; pointer-events: none;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 9.5px; letter-spacing: .14em; text-transform: uppercase;
  color: rgba(var(--accent-rgb), 0.95); text-shadow: 0 0 8px rgba(var(--accent-rgb), 0.7);
}
.pj-play {
  position: absolute; left: 50%; top: 50%; width: 38px; height: 38px; margin: -19px 0 0 -19px;
  display: grid; place-items: center; border-radius: 50%; color: #fff;
  background: rgba(2, 10, 20, 0.6); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.8); transition: opacity .2s; pointer-events: none;
}
.pj-caption {
  display: flex; align-items: center; gap: 7px; flex-shrink: 0;
  height: 26px; padding: 0 2px;
  font-size: 11.5px; color: var(--jv-mist); white-space: nowrap;
}
.pj-caption-dot { width: 5px; height: 5px; flex-shrink: 0; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); }
.pj-item-x {
  position: absolute; right: -8px; top: -8px; width: 22px; height: 22px;
  display: grid; place-items: center; border-radius: 50%;
  color: var(--jv-ink); background: rgba(10, 20, 34, 0.95);
  box-shadow: inset 0 0 0 1px rgba(255, 138, 154, 0.7);
  opacity: 0; transform: scale(.7); transition: opacity .15s, transform .15s, background .15s; cursor: pointer;
}
.pj-item:hover .pj-item-x { opacity: 1; transform: none; }
.pj-item-x:hover { background: rgba(255, 90, 110, 0.5); }
.pj-item.is-dragging .pj-item-x, .pj-item.is-dragging .pj-item-resize { display: none; }
.pj-item-resize {
  position: absolute; right: -3px; bottom: 23px; width: 16px; height: 16px; cursor: nwse-resize; opacity: 0; transition: opacity .15s;
  background: linear-gradient(135deg, transparent 50%, rgb(var(--accent-rgb)) 50% 60%, transparent 60% 70%, rgb(var(--accent-rgb)) 70% 80%, transparent 80%);
}
.pj-item:hover .pj-item-resize { opacity: .9; }

/* A file as a sheet of paper */
.pj-sheet {
  position: relative; flex: 1; min-height: 0; --tint: rgb(var(--accent-rgb));
  background: linear-gradient(165deg, rgba(190, 220, 255, 0.11), rgba(120, 170, 230, 0.04));
  box-shadow: inset 0 0 0 1px rgba(200, 228, 255, 0.3);
  clip-path: polygon(0 0, calc(100% - 26px) 0, 100% 26px, 100% 100%, 0 100%);
  transition: box-shadow .2s, background .2s;
}
.pj-item:hover .pj-sheet { background: linear-gradient(165deg, rgba(190, 220, 255, 0.18), rgba(120, 170, 230, 0.07)); box-shadow: inset 0 0 0 1px var(--tint); }
.pj-sheet-fold {
  position: absolute; right: 0; top: 0; width: 26px; height: 26px;
  background: linear-gradient(225deg, transparent 50%, rgba(200, 228, 255, 0.34) 50%);
}
.pj-sheet-ext {
  position: absolute; left: 10px; top: 10px; padding: 2px 7px;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 10px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase;
  color: #02101c; background: var(--tint); box-shadow: 0 0 12px -2px var(--tint);
}
.pj-sheet-body { position: absolute; inset: 36px 10px 10px 10px; overflow: hidden; }
.pj-sheet-text {
  margin: 0; font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: 7.5px; line-height: 1.5;
  color: rgba(214, 236, 255, 0.62); white-space: pre-wrap; word-break: break-word;
  -webkit-mask-image: linear-gradient(180deg, #000 70%, transparent); mask-image: linear-gradient(180deg, #000 70%, transparent);
  height: 100%;
}

.pj-loader {
  width: 30px; height: 30px; border-radius: 50%;
  border: 2px solid rgba(var(--accent-rgb), 0.2); border-top-color: rgb(var(--accent-rgb));
  animation: pj-spin .8s linear infinite;
}
@keyframes pj-spin { to { transform: rotate(360deg); } }

/* Drawing title block, top right */
/* Drawing title block, top right */
.pj-titleblock {
  position: absolute; right: 16px; top: 14px; z-index: 12; margin: 0;
  display: grid; grid-template-columns: auto auto; min-width: 250px; max-width: 320px;
  background: rgba(2, 9, 18, 0.9); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.6), 0 0 24px -8px rgba(var(--accent-rgb), 0.6);
}
.pj-titleblock > div { padding: 7px 11px; box-shadow: inset 0 0 0 0.5px rgba(var(--accent-rgb), 0.35); min-width: 0; }
.pj-titleblock .wide { grid-column: 1 / -1; }
.pj-titleblock dt { font-family: var(--font-hud), system-ui, sans-serif; font-size: 9px; letter-spacing: .2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.85); }
.pj-titleblock dd { margin: 2px 0 0; font-family: var(--font-hud), system-ui, sans-serif; font-size: 13.5px; color: var(--jv-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Tools along the bottom edge, between the settings cog and the Jarvis core */
.pj-toolbar { position: absolute; right: 204px; bottom: 12px; z-index: 15; display: flex; justify-content: center; pointer-events: none; }
.pj-toolbar-bar {
  pointer-events: auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: center; padding: 8px 10px;
  background: rgba(2, 9, 18, 0.88); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.45), 0 0 26px -8px rgba(var(--accent-rgb), 0.6);
  clip-path: polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px);
}
.pj-toolbar-sep { width: 1px; height: 22px; background: rgba(var(--accent-rgb), 0.3); margin: 0 4px; }
.pj-kbd {
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 10px; padding: 1px 5px;
  color: rgb(var(--accent-rgb)); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.5);
}

/* Where you are inside the project */
.pj-crumbs { position: absolute; top: 14px; z-index: 12; display: flex; align-items: center; gap: 4px; flex-wrap: wrap; max-width: 46%; }
.pj-crumb {
  display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 12px; letter-spacing: .06em; color: var(--jv-mist);
  background: rgba(2, 9, 18, 0.85); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.4);
  clip-path: polygon(7px 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%, 0 7px);
  transition: background .15s, color .15s, box-shadow .15s;
}
.pj-crumb:hover { color: var(--jv-ink); background: rgba(var(--accent-rgb), 0.2); }
.pj-crumb.is-here { color: var(--jv-ink); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.9); cursor: default; }
.pj-crumb.is-drop { color: #02101c; background: rgb(var(--accent-rgb)); box-shadow: 0 0 22px rgba(var(--accent-rgb), 0.9); }
.pj-crumb-sep { color: var(--jv-ghost); font-size: 12px; }

/* A subfolder on the blueprint */
.pj-fcard-body { position: relative; flex: 1; min-height: 0; }
.pj-fcard-back {
  position: absolute; inset: 0;
  background: linear-gradient(180deg, rgba(var(--accent-rgb), 0.26), rgba(var(--accent-rgb), 0.07));
  clip-path: polygon(0 12px, 10px 0, 40% 0, calc(40% + 16px) 20px, calc(100% - 10px) 20px, 100% 30px, 100% 100%, 0 100%);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.45);
  transition: background .2s;
}
.pj-fcard-papers { position: absolute; left: 12px; right: 12px; top: 26px; bottom: 40%; pointer-events: none; }
.pj-fcard-paper {
  position: absolute; bottom: -18px; width: 44%; height: 100%; overflow: hidden;
  background: rgba(6, 18, 32, 0.95); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.4), 0 4px 12px rgba(0,0,0,0.5);
  transition: transform .35s cubic-bezier(.2,.7,.2,1);
}
.pj-fcard-paper img { width: 100%; height: 100%; object-fit: cover; }
.pj-fcard-paper:nth-child(1) { left: 2%; transform: rotate(-5deg); }
.pj-fcard-paper:nth-child(2) { left: 28%; transform: rotate(1deg) translateY(-5px); z-index: 1; }
.pj-fcard-paper:nth-child(3) { left: 54%; transform: rotate(6deg); }
.pj-fcard:hover .pj-fcard-paper:nth-child(1) { transform: rotate(-9deg) translate(-4px, -12px); }
.pj-fcard:hover .pj-fcard-paper:nth-child(2) { transform: rotate(1deg) translateY(-20px); }
.pj-fcard:hover .pj-fcard-paper:nth-child(3) { transform: rotate(10deg) translate(4px, -11px); }
.pj-fcard-front {
  position: absolute; left: 0; right: 0; bottom: 0; height: 48%; z-index: 2; padding: 10px 12px;
  display: flex; flex-direction: column; justify-content: flex-end; gap: 2px;
  background: linear-gradient(170deg, rgba(var(--accent-rgb), 0.24), rgba(4, 14, 26, 0.94) 60%);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.6), inset 0 1px 0 rgba(255,255,255,0.25);
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%);
  transition: box-shadow .2s, background .2s;
}
.pj-fcard:hover .pj-fcard-front { box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb)), inset 0 1px 0 rgba(255,255,255,0.4), 0 0 26px -6px rgba(var(--accent-rgb), 0.8); }
.pj-fcard.is-drop .pj-fcard-front { background: linear-gradient(170deg, rgba(var(--accent-rgb), 0.75), rgba(var(--accent-rgb), 0.3)); box-shadow: inset 0 0 0 2px #fff, 0 0 40px rgba(var(--accent-rgb), 0.9); }
.pj-fcard.is-drop .pj-fcard-back { background: rgba(var(--accent-rgb), 0.5); }
.pj-item.is-over-folder { opacity: .55; }

/* While Jarvis is organizing */
.pj-organizing { position: absolute; inset: 0; z-index: 11; pointer-events: none; overflow: hidden; }
.pj-organizing::before {
  content: ''; position: absolute; left: 0; right: 0; top: 0; height: 160px;
  background: linear-gradient(180deg, transparent, rgba(var(--accent-rgb), 0.14) 80%, rgba(var(--accent-rgb), 0.75) 99%, transparent);
  animation: pj-scan 1.8s cubic-bezier(.4,0,.2,1) infinite;
}
.pj-organizing-pill {
  position: absolute; left: 50%; top: 18px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 10px; padding: 8px 16px; white-space: nowrap;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 12.5px; letter-spacing: .08em; color: var(--jv-ink);
  background: rgba(2, 9, 18, 0.92); box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb)), 0 0 30px -4px rgba(var(--accent-rgb), 0.8);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
}

.pj-drop {
  position: absolute; inset: 14px; z-index: 30; pointer-events: none;
  display: grid; place-items: center;
  background: rgba(var(--accent-rgb), 0.08);
  box-shadow: inset 0 0 0 2px rgba(var(--accent-rgb), 0.9), inset 0 0 80px -10px rgba(var(--accent-rgb), 0.6);
}
.pj-empty {
  position: absolute; left: 50%; top: 46%; transform: translate(-50%, -50%);
  width: min(520px, 80%); padding: 34px 30px; text-align: center; pointer-events: auto; cursor: default;
  background: rgba(var(--accent-rgb), 0.03);
  outline: 1px dashed rgba(var(--accent-rgb), 0.45); outline-offset: -1px;
}
.pj-ghost {
  position: absolute; z-index: 50; pointer-events: none; transform: translate(-50%, -130%);
  padding: 6px 12px; font-size: 12px; color: #02101c; font-weight: 600; white-space: nowrap;
  background: rgb(var(--accent-rgb)); box-shadow: 0 0 24px rgba(var(--accent-rgb), 0.9);
  clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px);
}

/* ── Mission panel ────────────────────────────────────────────────────── */
.pj-mission {
  position: absolute; left: 14px; top: 14px; bottom: 92px; width: 312px; z-index: 14;
  display: flex; flex-direction: column;
}
.pj-mission-tab {
  position: absolute; left: 14px; top: 14px; z-index: 14;
}
.pj-name-input {
  background: transparent; outline: none; border: 0; padding: 2px 4px; margin-left: -4px;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 16px; font-weight: 600; letter-spacing: .03em; color: var(--jv-ink);
  box-shadow: inset 0 -1px 0 transparent; transition: box-shadow .15s, background .15s;
}
.pj-name-input:hover { box-shadow: inset 0 -1px 0 rgba(var(--accent-rgb), 0.4); }
.pj-name-input:focus { background: rgba(0,0,0,0.35); box-shadow: inset 0 -1px 0 rgb(var(--accent-rgb)); }
.pj-action {
  display: flex; align-items: center; gap: 12px; width: 100%; padding: 9px 11px; text-align: left;
  background: rgba(var(--accent-rgb), 0.06);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.3);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
  transition: background .18s, box-shadow .18s;
}
.pj-action:hover:not(:disabled) { background: rgba(var(--accent-rgb), 0.18); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.9), inset 0 0 22px -8px rgba(var(--accent-rgb), 0.7); }
.pj-action:disabled { cursor: progress; }
.pj-action-icon {
  flex-shrink: 0; width: 34px; height: 34px; display: grid; place-items: center;
  color: rgb(var(--accent-rgb)); background: rgba(var(--accent-rgb), 0.12);
  clip-path: polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0 50%);
  filter: drop-shadow(0 0 5px rgba(var(--accent-rgb), 0.7));
}
.pj-status {
  flex-shrink: 0; height: 26px; padding: 0 6px; outline: none; border: 0; cursor: pointer;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 11px; letter-spacing: .1em; text-transform: uppercase;
  background: rgba(0, 0, 0, 0.4); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.35);
}
.pj-status option { color: #e8f6ff; background: #06111f; }
.pj-details summary {
  cursor: pointer; list-style: none; display: flex; align-items: center; gap: 8px;
  font-family: var(--font-hud), system-ui, sans-serif; font-size: 11px; font-weight: 600; letter-spacing: .22em; text-transform: uppercase;
  color: var(--jv-faint);
}
.pj-details summary::-webkit-details-marker { display: none; }
.pj-details summary::before { content: '▸'; font-size: 10px; transition: transform .15s; }
.pj-details[open] summary::before { transform: rotate(90deg); }
.pj-details summary:hover { color: var(--jv-ink); }
.pj-task { display: flex; align-items: flex-start; gap: 10px; padding: 6px 4px; }
.pj-task:hover { background: rgba(var(--accent-rgb), 0.05); }
.pj-check {
  display: inline-block; flex-shrink: 0; width: 15px; height: 15px; margin-top: 2px; cursor: pointer;
  box-shadow: inset 0 0 0 1.5px rgba(var(--accent-rgb), 0.7);
  clip-path: polygon(3px 0, 100% 0, 100% calc(100% - 3px), calc(100% - 3px) 100%, 0 100%, 0 3px);
  transition: background .15s;
}
.pj-check:hover { background: rgba(var(--accent-rgb), 0.3); }
.pj-check.is-done { background: var(--jv-ok); box-shadow: 0 0 10px var(--jv-ok); }

/* ── Machines dock ────────────────────────────────────────────────────── */
.pj-dock { position: absolute; right: 204px; bottom: 12px; z-index: 16; display: flex; justify-content: center; pointer-events: none; }
.pj-dock-bar { pointer-events: auto; max-width: 100%; background: linear-gradient(160deg, rgba(var(--accent-rgb), 0.12), rgba(4, 14, 26, 0.86) 45%); }
.pj-dock-row { display: flex; gap: 6px; padding: 8px 12px 10px; overflow-x: auto; }
.pj-machine {
  position: relative; flex-shrink: 0; width: 90px; padding: 6px 4px 7px;
  display: flex; flex-direction: column; align-items: center; gap: 1px;
  background: rgba(var(--accent-rgb), 0.03);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.14);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
  transition: transform .18s, background .18s, box-shadow .18s, opacity .18s; cursor: default;
}
.pj-machine img { width: 58px; height: 58px; object-fit: contain; pointer-events: none; transition: transform .2s, filter .2s; }
.pj-machine-name { font-family: var(--font-hud), system-ui, sans-serif; font-size: 11.5px; font-weight: 600; color: var(--jv-ink); white-space: nowrap; }
.pj-machine-type { font-size: 9.5px; letter-spacing: .12em; text-transform: uppercase; color: var(--jv-ghost); white-space: nowrap; }
.pj-machine:hover { background: rgba(var(--accent-rgb), 0.08); }
.pj-machine.is-ready { box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.6); animation: pj-ready 1.6s ease-in-out infinite; cursor: pointer; }
@keyframes pj-ready { 0%, 100% { background: rgba(var(--accent-rgb), 0.05); } 50% { background: rgba(var(--accent-rgb), 0.16); } }
.pj-machine.is-off { opacity: .28; filter: grayscale(1); }
.pj-machine.is-hot {
  transform: translateY(-8px) scale(1.08); animation: none; z-index: 2;
  background: rgba(var(--accent-rgb), 0.3);
  box-shadow: inset 0 0 0 2px rgb(var(--accent-rgb)), inset 0 0 30px -4px rgba(var(--accent-rgb), 0.9);
}
.pj-machine.is-hot img { transform: scale(1.1); filter: drop-shadow(0 0 12px rgb(var(--accent-rgb))); }

.pj-settings {
  position: absolute; left: 50%; bottom: 168px; z-index: 26; width: min(470px, calc(100% - 32px)); margin-left: max(-235px, calc(-50% + 16px));
  max-height: calc(100% - 190px); overflow-y: auto;
  background: linear-gradient(165deg, rgba(var(--accent-rgb), 0.14), rgba(3, 10, 20, 0.97) 34%);
  box-shadow: 0 30px 80px rgba(0,0,0,0.7), 0 0 60px -10px rgba(var(--accent-rgb), 0.6);
}
.pj-settings-preview {
  width: 84px; height: 84px; flex-shrink: 0; display: grid; place-items: center; overflow: hidden;
  background: radial-gradient(60% 55% at 50% 60%, rgba(var(--accent-rgb), 0.2), transparent 75%);
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.35);
}
.pj-flow { animation: pj-flow .7s linear infinite; }
@keyframes pj-flow { to { stroke-dashoffset: -16; } }

.pj-editor {
  width: 100%; resize: none; outline: none; border: 0; padding: 18px 22px;
  font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: 13px; line-height: 1.6;
  color: var(--jv-ink); background: rgba(0, 0, 0, 0.35); caret-color: rgb(var(--accent-rgb));
  white-space: pre; overflow: auto; tab-size: 2;
}

/* ── Reading views: Markdown and CSV ─────────────────────────────────── */
.pj-reader-switch { position: absolute; right: 18px; top: 7px; z-index: 3; }
.pj-reader-switch .jv-seg button { height: 24px; }
.md-toc {
  width: 240px; flex-shrink: 0; overflow-y: auto; padding: 18px 10px 24px 16px;
  border-right: 1px solid var(--jv-rim-soft);
  background: linear-gradient(180deg, rgba(var(--accent-rgb), 0.05), transparent 40%);
}
.md-toc-item {
  display: block; width: 100%; text-align: left; padding: 4px 8px; margin: 1px 0;
  font-size: 12.5px; line-height: 1.35; color: var(--jv-faint);
  border-left: 2px solid transparent; transition: color .12s, background .12s, border-color .12s;
}
.md-toc-item:hover { color: var(--jv-ink); background: rgba(var(--accent-rgb), 0.06); }
.md-toc-item.is-active { color: var(--jv-ink); border-left-color: rgb(var(--accent-rgb)); background: rgba(var(--accent-rgb), 0.1); text-shadow: 0 0 8px rgba(var(--accent-rgb), 0.5); }

.md-body { max-width: 860px; margin: 0 auto; padding: 26px 40px 80px; color: var(--jv-mist); font-size: 14.5px; line-height: 1.68; }
.md-body > :first-child { margin-top: 0; }
.md-h { color: var(--jv-ink); font-family: var(--font-hud), var(--font-geist-sans), system-ui, sans-serif; line-height: 1.25; scroll-margin-top: 12px; }
.md-h1 { font-size: 30px; font-weight: 700; letter-spacing: .02em; margin: 0 0 18px; padding-bottom: 14px; text-shadow: 0 0 22px rgba(var(--accent-rgb), 0.45);
  background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.9), rgba(var(--accent-rgb), 0.1)) 0 100% / 100% 1px no-repeat; }
.md-h2 { font-size: 21px; font-weight: 650; margin: 40px 0 14px; padding: 10px 14px;
  background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.2), rgba(var(--accent-rgb), 0.02) 70%);
  box-shadow: inset 3px 0 0 rgb(var(--accent-rgb)); }
.md-h3 { font-size: 13px; font-weight: 600; letter-spacing: .18em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.95); margin: 28px 0 10px; }
.md-h4 { font-size: 16px; font-weight: 600; margin: 26px 0 8px; padding-top: 16px; border-top: 1px solid var(--jv-rim-soft); }
.md-h5, .md-h6 { font-size: 14px; font-weight: 600; margin: 18px 0 6px; }
.md-p { margin: 0 0 12px; }
.md-body strong { color: var(--jv-ink); font-weight: 600; }
.md-body em { color: var(--jv-ink); }
.md-body del { opacity: .6; }
.md-field { display: grid; grid-template-columns: 74px 1fr; gap: 12px; margin-bottom: 8px; font-size: 13.5px; }
.md-field-label { padding-top: 3px; font-family: var(--font-hud), system-ui, sans-serif; font-size: 10px; letter-spacing: .18em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.85); }
.md-field-body { min-width: 0; }
.md-link { color: rgb(var(--accent-rgb)); text-decoration: underline; text-decoration-color: rgba(var(--accent-rgb), 0.4); text-underline-offset: 3px; }
.md-link:hover { text-decoration-color: rgb(var(--accent-rgb)); text-shadow: 0 0 8px rgba(var(--accent-rgb), 0.6); }
.md-ext { display: inline-block; margin-left: 3px; vertical-align: 1px; opacity: .7; }
.md-chip {
  display: inline-flex; align-items: center; gap: 6px; max-width: 100%; vertical-align: middle; margin: 1px 2px;
  padding: 2px 9px; font-size: 12.5px; line-height: 1.5; color: var(--jv-ink);
  background: rgba(var(--accent-rgb), 0.1); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.4);
  clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
  transition: background .15s, box-shadow .15s;
}
.md-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.md-chip svg { flex-shrink: 0; color: rgb(var(--accent-rgb)); }
.md-chip:hover { background: rgba(var(--accent-rgb), 0.26); box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb)); }
.md-chip.is-pdf svg { color: #ff8a9a; }
.md-chip.is-image svg { color: #7cf5c4; }
.md-missing { color: var(--jv-ghost); text-decoration: line-through dotted; }
.md-code { padding: 1px 6px; font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: .88em; color: var(--jv-ink); background: rgba(var(--accent-rgb), 0.1); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.2); }
.md-pre { margin: 0 0 16px; padding: 14px 16px; overflow-x: auto; font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: 12.5px; line-height: 1.55; color: var(--jv-ink); background: rgba(0, 0, 0, 0.45); box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.22); }
.md-quote { margin: 0 0 14px; padding: 8px 14px; border-left: 3px solid rgba(var(--accent-rgb), 0.6); background: rgba(var(--accent-rgb), 0.05); }
.md-quote > :last-child { margin-bottom: 0; }
.md-alert-label { display: block; margin-bottom: 4px; font-family: var(--font-hud), system-ui, sans-serif; font-size: 10.5px; font-weight: 600; letter-spacing: .2em; text-transform: uppercase; color: rgb(var(--accent-rgb)); }
.md-quote.is-tip { border-left-color: var(--jv-ok); background: rgba(94, 242, 192, 0.06); }
.md-quote.is-tip .md-alert-label { color: var(--jv-ok); }
.md-quote.is-important { border-left-color: #b79cff; background: rgba(183, 156, 255, 0.07); }
.md-quote.is-important .md-alert-label { color: #b79cff; }
.md-quote.is-warn .md-alert-label { color: var(--jv-warn); }
.md-quote.is-caution { border-left-color: var(--jv-bad); background: rgba(255, 138, 154, 0.08); color: #ffd6dc; }
.md-quote.is-caution .md-alert-label { color: var(--jv-bad); }
.md-quote.is-warn { border-left-color: var(--jv-warn); background: rgba(255, 201, 92, 0.08); color: #ffe7b3; }
.md-list { margin: 0 0 14px; padding-left: 22px; }
ul.md-list { list-style: none; }
ul.md-list > li { position: relative; }
ul.md-list > li:not(.md-task)::before { content: ''; position: absolute; left: -15px; top: .72em; width: 5px; height: 5px; background: rgb(var(--accent-rgb)); box-shadow: 0 0 6px rgb(var(--accent-rgb)); clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); }
ol.md-list { list-style: decimal; }
ol.md-list > li::marker { color: rgba(var(--accent-rgb), 0.9); font-family: var(--font-hud), system-ui, sans-serif; }
.md-list li { margin: 3px 0; }
.md-list .md-list { margin: 4px 0 4px; }
.md-task { list-style: none; margin-left: -20px; }
.md-box { display: inline-block; width: 13px; height: 13px; margin-right: 8px; vertical-align: -1px; box-shadow: inset 0 0 0 1.5px rgba(var(--accent-rgb), 0.7); }
.md-box.is-on { background: var(--jv-ok); box-shadow: 0 0 8px var(--jv-ok); }
.md-hr { border: 0; height: 1px; margin: 28px 0; background: linear-gradient(90deg, transparent, rgba(var(--accent-rgb), 0.6), transparent); }
.md-figure { display: block; margin: 8px 0 14px; }
.md-figure img {
  /* A fixed frame, so pictures loading lazily never shift the text or the Contents jumps. */
  display: block; width: 100%; height: 380px; object-fit: contain;
  background: rgba(230, 236, 244, 0.96); padding: 8px;
  box-shadow: 0 0 0 1px rgba(var(--accent-rgb), 0.35), 0 10px 30px -10px rgba(0, 0, 0, 0.7);
  transition: box-shadow .2s;
}
.md-figure.is-html { display: inline-block; margin: 6px 6px 10px 0; max-width: 100%; vertical-align: top; }
.md-figure.is-html img { height: auto; max-height: 560px; width: auto; max-width: 100%; }
.md-figure img:hover { box-shadow: 0 0 0 1px rgb(var(--accent-rgb)), 0 0 28px -4px rgba(var(--accent-rgb), 0.6); }
.md-caption { display: block; margin-top: 6px; font-size: 12px; color: var(--jv-faint); }
.md-table-wrap { margin: 0 0 16px; overflow-x: auto; }
.md-table { border-collapse: collapse; font-size: 13px; min-width: 50%; }
.md-table th { text-align: left; padding: 7px 12px; color: var(--jv-ink); font-weight: 600; background: rgba(var(--accent-rgb), 0.14); border-bottom: 1px solid rgba(var(--accent-rgb), 0.5); }
.md-table td { padding: 6px 12px; border-bottom: 1px solid var(--jv-rim-soft); }
.md-table tr:nth-child(even) td { background: rgba(var(--accent-rgb), 0.03); }
mark.md-hit { color: #02101c; background: rgb(var(--accent-rgb)); box-shadow: 0 0 10px rgba(var(--accent-rgb), 0.8); padding: 0 1px; }

.csv-grid { border-collapse: separate; border-spacing: 0; font-size: 12.5px; min-width: 100%; }
.csv-grid th, .csv-grid td { padding: 6px 12px; text-align: left; white-space: nowrap; max-width: 340px; overflow: hidden; text-overflow: ellipsis; border-bottom: 1px solid var(--jv-rim-soft); border-right: 1px solid rgba(var(--accent-rgb), 0.06); }
.csv-grid.is-wrap th, .csv-grid.is-wrap td { white-space: normal; overflow-wrap: anywhere; }
.csv-grid thead th {
  position: sticky; top: 0; z-index: 2; padding: 0;
  color: var(--jv-ink); font-weight: 600; background: rgb(8, 22, 38);
  box-shadow: inset 0 -1px 0 rgba(var(--accent-rgb), 0.55);
}
.csv-th { display: flex; align-items: center; }
.csv-sort { flex: 1; display: flex; align-items: center; gap: 6px; padding: 8px 4px 8px 12px; text-align: left; color: inherit; font: inherit; white-space: nowrap; }
.csv-sort:hover { color: rgb(var(--accent-rgb)); }
.csv-arrow { font-size: 9px; color: rgb(var(--accent-rgb)); min-width: 9px; }
.csv-hide { padding: 0 8px; color: var(--jv-ghost); opacity: 0; transition: opacity .15s; }
.csv-grid th:hover .csv-hide { opacity: 1; }
.csv-hide:hover { color: var(--jv-bad); }
.csv-grid th.is-num .csv-sort { justify-content: flex-end; }
.csv-grid td.is-num { text-align: right; font-variant-numeric: tabular-nums; }
.csv-grid tbody tr:nth-child(even) td { background: rgba(var(--accent-rgb), 0.025); }
.csv-grid tbody tr:hover td { background: rgba(var(--accent-rgb), 0.1); color: var(--jv-ink); }
.csv-rownum { position: sticky; left: 0; z-index: 1; width: 1%; text-align: right !important; color: var(--jv-ghost); font-variant-numeric: tabular-nums; background: rgb(5, 15, 27); }
.csv-grid thead .csv-rownum { z-index: 3; padding: 8px 12px; }
.csv-grid tfoot td { position: sticky; bottom: 0; background: rgb(8, 22, 38); color: rgb(var(--accent-rgb)); font-weight: 600; box-shadow: inset 0 1px 0 rgba(var(--accent-rgb), 0.55); }
.csv-grid .md-chip { margin: 0; }

/* ── Opening a project ────────────────────────────────────────────────── */
/* A line of light widens across the page, then unfolds into the blueprint.
   Everything inside waits for it (--pj-intro) before sliding or printing in. */
.pj-unfold { --pj-intro: 560ms; animation: pj-unfold .78s cubic-bezier(.3,0,.15,1) both, pj-intro-done 0s 1.9s forwards; }
@keyframes pj-unfold {
  0% { clip-path: inset(49.8% 50% 49.8% 50%); filter: brightness(3.2) saturate(1.4); }
  42% { clip-path: inset(49.8% 0% 49.8% 0%); filter: brightness(3.2) saturate(1.4); }
  100% { clip-path: inset(0% 0% 0% 0%); filter: none; }
}
/* After the opening, files added later or shown on entering a folder appear at once. */
@keyframes pj-intro-done { to { --pj-intro: 0ms; } }
.pj-unfold-beam {
  position: absolute; left: 0; right: 0; top: 50%; height: 2px; margin-top: -1px; z-index: 60; pointer-events: none;
  background: linear-gradient(90deg, transparent, rgb(var(--accent-rgb)) 12%, #fff 50%, rgb(var(--accent-rgb)) 88%, transparent);
  box-shadow: 0 0 28px 5px rgba(var(--accent-rgb), 0.85), 0 0 90px 18px rgba(var(--accent-rgb), 0.35);
  animation: pj-unfold-beam .78s cubic-bezier(.3,0,.15,1) both;
}
@keyframes pj-unfold-beam {
  0% { transform: scaleX(0); opacity: 1; }
  42% { transform: scaleX(1); opacity: 1; }
  100% { transform: scaleX(1) scaleY(60); opacity: 0; }
}
.pj-unfold .pj-mission, .pj-unfold .pj-mission-tab { animation: pj-slide-right .55s cubic-bezier(.2,.75,.2,1) both; animation-delay: calc(var(--pj-intro) - 120ms); }
.pj-unfold .pj-titleblock { animation: pj-slide-left .55s cubic-bezier(.2,.75,.2,1) both; animation-delay: calc(var(--pj-intro) - 60ms); }
.pj-unfold .pj-toolbar { animation: pj-slide-up .5s cubic-bezier(.2,.75,.2,1) both; animation-delay: var(--pj-intro); }
@keyframes pj-slide-right { from { opacity: 0; transform: translateX(-46px); filter: brightness(2); } to { opacity: 1; transform: none; filter: none; } }
@keyframes pj-slide-left { from { opacity: 0; transform: translateX(46px); filter: brightness(2); } to { opacity: 1; transform: none; filter: none; } }
@keyframes pj-slide-up { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: none; } }

/* ── Opening a file ───────────────────────────────────────────────────── */
.pj-viewer-panel { animation: pj-viewer-open .56s cubic-bezier(.3,0,.15,1) both; }
@keyframes pj-viewer-open {
  0% { clip-path: inset(49.7% 46% 49.7% 46%); filter: brightness(3); }
  40% { clip-path: inset(49.7% -2% 49.7% -2%); filter: brightness(3); }
  100% { clip-path: inset(-2% -2% -2% -2%); filter: none; }
}
.pj-viewer-beam {
  position: absolute; left: -2%; right: -2%; top: 50%; height: 2px; margin-top: -1px; z-index: 5; pointer-events: none;
  background: linear-gradient(90deg, transparent, rgb(var(--accent-rgb)) 14%, #fff 50%, rgb(var(--accent-rgb)) 86%, transparent);
  box-shadow: 0 0 24px 4px rgba(var(--accent-rgb), 0.85);
  animation: pj-unfold-beam .56s cubic-bezier(.3,0,.15,1) both;
}
/* Corner brackets lock on once the panel is open. */
.pj-vcorner {
  position: absolute; width: 26px; height: 26px; z-index: 4; pointer-events: none;
  border: 0 solid rgb(var(--accent-rgb)); filter: drop-shadow(0 0 6px rgba(var(--accent-rgb), 0.9));
  animation: pj-lock .5s cubic-bezier(.2,.8,.2,1) .42s both;
}
.pj-vcorner.tl { left: -7px; top: -7px; border-left-width: 2px; border-top-width: 2px; --lx: -18px; --ly: -18px; }
.pj-vcorner.tr { right: -7px; top: -7px; border-right-width: 2px; border-top-width: 2px; --lx: 18px; --ly: -18px; }
.pj-vcorner.bl { left: -7px; bottom: -7px; border-left-width: 2px; border-bottom-width: 2px; --lx: -18px; --ly: 18px; }
.pj-vcorner.br { right: -7px; bottom: -7px; border-right-width: 2px; border-bottom-width: 2px; --lx: 18px; --ly: 18px; }
@keyframes pj-lock {
  0% { opacity: 0; transform: translate(var(--lx), var(--ly)); }
  60% { opacity: 1; transform: translate(0, 0); }
  75% { opacity: .35; }
  100% { opacity: 1; transform: none; }
}

/* ── 3D model viewer ──────────────────────────────────────────────────── */
.pj-model-stage {
  background:
    radial-gradient(60% 55% at 50% 55%, rgba(var(--accent-rgb), 0.12), transparent 70%),
    repeating-linear-gradient(180deg, rgba(var(--accent-rgb), 0.03) 0 1px, transparent 1px 4px);
}
.pj-spec { position: absolute; left: 22px; top: 20px; margin: 0; display: grid; gap: 9px; pointer-events: none; }
.pj-spec > div {
  display: grid; grid-template-columns: 78px auto; align-items: baseline; gap: 10px; padding-left: 10px;
  border-left: 2px solid rgba(var(--accent-rgb), 0.85);
  animation: pj-spec-in .45s cubic-bezier(.2,.75,.2,1) both;
}
.pj-spec dt { font-family: var(--font-hud), system-ui, sans-serif; font-size: 9.5px; letter-spacing: .2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); }
.pj-spec dd { margin: 0; font-family: var(--font-hud), system-ui, sans-serif; font-size: 17px; font-variant-numeric: tabular-nums; color: var(--jv-ink); text-shadow: 0 0 12px rgba(var(--accent-rgb), 0.55); }
.pj-spec dd i { font-style: normal; font-size: 10.5px; letter-spacing: .12em; margin-left: 5px; color: var(--jv-faint); text-transform: uppercase; }
@keyframes pj-spec-in { from { opacity: 0; transform: translateX(-16px); border-left-color: #fff; } to { opacity: 1; transform: none; } }

/* ── Code view ────────────────────────────────────────────────────────── */
.cv { display: flex; height: 100%; min-height: 0; }
.cv-body {
  position: relative; flex: 1; min-width: 0; overflow: auto; padding: 16px 0 28px;
  font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: 13px; line-height: 1.62; tab-size: 2;
  background: repeating-linear-gradient(180deg, rgba(var(--accent-rgb), 0.022) 0 1px, transparent 1px 4px), rgba(0, 0, 0, 0.35);
  user-select: text; -webkit-user-select: text; cursor: text;
}
.cv-line { display: flex; white-space: pre; padding-right: 28px; animation: cv-in .42s cubic-bezier(.2,.75,.2,1) both; }
.cv-line:hover { background: rgba(var(--accent-rgb), 0.07); }
.cv-line.is-hit { animation: cv-hit 1.4s ease-out both; }
.cv-no {
  flex-shrink: 0; width: calc(var(--cv-digits) * 1ch + 30px); padding-right: 14px; margin-right: 16px; text-align: right;
  color: rgba(var(--accent-rgb), 0.42); border-right: 1px solid rgba(var(--accent-rgb), 0.16);
  user-select: none; -webkit-user-select: none; position: sticky; left: 0; background: rgba(2, 8, 16, 0.92);
}
.cv-code { color: #d6e6f7; }
.cv-c { color: rgba(150, 178, 204, 0.55); font-style: italic; }
.cv-s { color: #9be8b0; }
.cv-n { color: #ffc978; }
.cv-k { color: rgb(var(--accent-rgb)); text-shadow: 0 0 10px rgba(var(--accent-rgb), 0.45); }
.cv-f { color: #a9c7ff; }
.cv-p { color: rgba(214, 230, 247, 0.6); }
@keyframes cv-in { from { opacity: 0; transform: translateX(-14px); filter: brightness(2.6); } to { opacity: 1; transform: none; filter: none; } }
@keyframes cv-hit { 0% { background: rgba(var(--accent-rgb), 0.45); } 100% { background: transparent; } }
/* One pass of light down the first screen of code as it arrives. */
.cv-scan {
  position: absolute; left: 0; right: 0; top: 0; height: 90px; pointer-events: none; z-index: 2;
  background: linear-gradient(180deg, transparent, rgba(var(--accent-rgb), 0.1) 70%, rgba(var(--accent-rgb), 0.55) 98%, transparent);
  animation: cv-scan 1.15s cubic-bezier(.4,0,.2,1) both;
}
@keyframes cv-scan { from { transform: translateY(-90px); opacity: 1; } to { transform: translateY(860px); opacity: 0; } }
.cv-more { margin: 18px 0 0 22px; font-family: var(--font-hud), system-ui, sans-serif; font-size: 12px; color: var(--jv-faint); white-space: normal; }
.cv-rail {
  width: 232px; flex-shrink: 0; overflow-y: auto; padding: 46px 12px 22px 14px;
  border-left: 1px solid var(--jv-rim-soft);
  background: linear-gradient(180deg, rgba(var(--accent-rgb), 0.06), transparent 45%);
}
.cv-facts { margin: 0 0 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.cv-facts > div { padding: 7px 9px; box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.3); }
.cv-facts dt, .cv-rail-title { font-family: var(--font-hud), system-ui, sans-serif; font-size: 9px; letter-spacing: .2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.85); }
.cv-facts dd { margin: 2px 0 0; font-family: var(--font-hud), system-ui, sans-serif; font-size: 13.5px; color: var(--jv-ink); }
.cv-rail-title { margin: 0 0 6px; }
.cv-outline {
  display: flex; width: 100%; align-items: baseline; justify-content: space-between; gap: 8px; padding: 4px 6px; text-align: left;
  font-family: var(--font-geist-mono), ui-monospace, monospace; font-size: 12px; color: var(--jv-mist);
  border-left: 1px solid rgba(var(--accent-rgb), 0.25);
  animation: pj-spec-in .4s cubic-bezier(.2,.75,.2,1) both;
}
.cv-outline:hover { color: var(--jv-ink); background: rgba(var(--accent-rgb), 0.12); border-left-color: rgb(var(--accent-rgb)); }
.cv-outline-no { flex-shrink: 0; font-size: 10.5px; color: rgba(var(--accent-rgb), 0.6); }
@media (max-width: 900px) { .cv-rail { display: none; } }

@media (prefers-reduced-motion: reduce) {
  .pj-item, .pj-item::before, .pj-folder, .pj-blueprint-scan, .pj-machine.is-ready, .pj-flow, .pj-organizing::before,
  .pj-unfold, .pj-unfold-beam, .pj-unfold .pj-mission, .pj-unfold .pj-mission-tab, .pj-unfold .pj-titleblock, .pj-unfold .pj-toolbar,
  .pj-viewer-panel, .pj-viewer-beam, .pj-vcorner, .pj-spec > div, .cv-line, .cv-scan, .cv-outline { animation: none; }
  .pj-item::before, .pj-unfold-beam, .pj-viewer-beam, .cv-scan { display: none; }
  .pj-unfold { --pj-intro: 0ms; }
}
`;
