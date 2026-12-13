'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import * as THREE from 'three';
import { GLTFLoader, OrbitControls } from 'three-stdlib';
import { fileUrl } from '../../lib/projects';
import { BOOT_PARTS, BOOT_PROJECT_ID, sendScene } from '../../lib/workshopScene';
import { PCBWAY_GREEN, PcbwayLogo } from './PcbwayLogo';
import { sfx } from '../../lib/sfx';

/**
 * The Emag boot, projected as one hologram. The five parts share the CAD
 * file's own coordinates, so they sit assembled until they drift apart.
 * Dragging takes over from the slow turn and leaves the boot where it is let go.
 */

/** How far each part travels when the boot opens up, in the model's millimetres. */
const SPREAD: [number, number, number][] = [
  [0, 120, 190],   // shin
  [0, 120, -190],  // calf
  [250, 10, 0],    // actuators
  [0, -120, -170], // heel
  [0, -120, 190],  // toe
];

const VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vec4 mv = viewMatrix * world;
    vView = normalize(-mv.xyz);
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uGlow;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    float rim = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
    rim = pow(rim, 2.2);
    float scan = 0.55 + 0.45 * sin(vWorld.y * 70.0 - uTime * 2.4);
    float sweep = smoothstep(0.06, 0.0, abs(fract(vWorld.y * 0.22 - uTime * 0.16) - 0.5));
    float a = (0.07 + rim * 0.85) * (0.72 + 0.28 * scan) + sweep * 0.35;
    vec3 c = uColor * (0.55 + rim * 1.1 + sweep * 1.4) * uGlow;
    gl_FragColor = vec4(c, clamp(a, 0.0, 1.0));
  }
`;

function accent(): THREE.Color {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
  const [r, g, b] = raw.split(',').map((v) => Number(v.trim()) / 255);
  return Number.isFinite(r + g + b) ? new THREE.Color(r, g, b) : new THREE.Color(0.13, 0.83, 0.93);
}

const READOUTS: [string, string][] = [
  ['Flux density', '1.6 T'],
  ['Hold force', '400 lb'],
  ['Core', 'Ferromagnetic · stable'],
  ['Coil draw', '38 A peak'],
  ['Mass', '2.1 kg'],
];

export function BootHologram({ onClose }: { onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState(false);
  const [spin, setSpin] = useState(true);
  const [open, setOpen] = useState(false);
  const live = useRef({ spin: true, open: false });

  useEffect(() => { live.current.spin = spin; }, [spin]);
  useEffect(() => { live.current.open = open; }, [open]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    let raf = 0;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      queueMicrotask(() => setFailed(true));
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;outline:none;cursor:grab';

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    camera.position.set(6.6, 2.0, 6.2);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.5;
    controls.minDistance = 4;
    controls.maxDistance = 16;
    // Taking hold of it stops the turn, and it stays stopped when let go.
    const onGrab = () => { setSpin(false); };
    controls.addEventListener('start', onGrab);

    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uColor: { value: accent() }, uTime: { value: 0 }, uGlow: { value: 1 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const root = new THREE.Group();
    scene.add(root);

    // Projector: rings on the floor under the boot.
    const rings = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color: accent(), transparent: true, opacity: 0.4, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    for (const [inner, outer, o] of [[1.5, 1.53, 0.5], [1.15, 1.16, 0.3], [0.5, 0.56, 0.22]] as const) {
      const m = ringMat.clone();
      m.opacity = o;
      const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 96), m);
      ring.rotation.x = -Math.PI / 2;
      rings.add(ring);
    }
    const ticks = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.68, 96, 1, 0, Math.PI * 0.35), ringMat.clone());
    ticks.rotation.x = -Math.PI / 2;
    rings.add(ticks);
    rings.position.y = -1.45;
    scene.add(rings);

    interface Part { pivot: THREE.Group; home: THREE.Vector3; away: THREE.Vector3 }
    const parts: (Part | null)[] = BOOT_PARTS.map(() => null);
    const loader = new GLTFLoader();

    void Promise.all(
      BOOT_PARTS.map(async (part, i) => {
        const gltf = await loader.loadAsync(fileUrl(BOOT_PROJECT_ID, part.file));
        if (!alive) return null;
        gltf.scene.traverse((node) => {
          const mesh = node as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
          mesh.material = material;
        });
        setLoaded((n) => n + 1);
        return { i, object: gltf.scene };
      }),
    ).then((results) => {
      if (!alive) return;
      const whole = new THREE.Box3();
      const boxes = results.map((r) => {
        if (!r) return null;
        const box = new THREE.Box3().setFromObject(r.object);
        whole.union(box);
        return box;
      });
      const centre = whole.getCenter(new THREE.Vector3());
      const size = whole.getSize(new THREE.Vector3());
      const scale = 2.5 / Math.max(size.x, size.y, size.z, 1);
      root.scale.setScalar(scale);
      results.forEach((r, n) => {
        const box = boxes[n];
        if (!r || !box) return;
        const c = box.getCenter(new THREE.Vector3());
        const pivot = new THREE.Group();
        r.object.position.copy(c).multiplyScalar(-1);
        pivot.add(r.object);
        const home = c.clone().sub(centre);
        pivot.position.copy(home);
        root.add(pivot);
        const s = SPREAD[r.i] ?? [0, 0, 0];
        parts[r.i] = { pivot, home, away: home.clone().add(new THREE.Vector3(s[0], s[1], s[2])) };
      });
      rings.position.y = -(size.y * scale) / 2 - 0.25;
      sfx('hologram', 0.8);
      // Let it be seen whole for a beat, then open it up.
      window.setTimeout(() => { if (alive) setOpen(true); }, 1400);
    }).catch(() => { if (alive) setFailed(true); });

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let spread = 0;
    let last = performance.now();
    const v = new THREE.Vector3();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      material.uniforms.uTime.value = t;
      controls.autoRotate = live.current.spin;
      const target = live.current.open ? 1 : 0;
      spread += (target - spread) * Math.min(1, dt * 3.2);
      const eased = spread * spread * (3 - 2 * spread);
      parts.forEach((p, i) => {
        if (!p) return;
        p.pivot.position.lerpVectors(p.home, p.away, eased);
        // Each loose part drifts and turns a little on its own.
        p.pivot.position.y += Math.sin(t * 0.9 + i * 1.7) * 9 * eased;
        p.pivot.rotation.y = Math.sin(t * 0.45 + i * 1.3) * 0.22 * eased;
        p.pivot.rotation.x = Math.sin(t * 0.37 + i * 2.1) * 0.06 * eased;
      });
      rings.rotation.y = t * 0.25;
      ticks.rotation.z = -t * 0.9;
      controls.update();
      renderer.render(scene, camera);

      const w = host.clientWidth;
      const h = host.clientHeight;
      parts.forEach((p, i) => {
        const el = labelRefs.current[i];
        if (!el) return;
        if (!p) { el.style.opacity = '0'; return; }
        p.pivot.getWorldPosition(v).project(camera);
        const x = (v.x * 0.5 + 0.5) * w;
        const y = (-v.y * 0.5 + 0.5) * h;
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        el.style.opacity = String(Math.max(0, eased * 1.4 - 0.4));
      });
    };
    raf = requestAnimationFrame(frame);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.removeEventListener('start', onGrab);
      controls.dispose();
      material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  const ready = loaded >= BOOT_PARTS.length;

  return (
    <motion.div
      className="hud-font fixed inset-0 z-[55]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.03 }}
      transition={{ duration: 0.45 }}
      // Solid, so nothing from the project page shows through. It sits above the
      // page but under the small Jarvis in the bottom right corner.
      style={{ background: 'radial-gradient(ellipse at 50% 55%, #062130 0%, #020a11 55%, #010508 100%)' }}
    >
      <div ref={hostRef} className="absolute inset-0" />

      {/* Part call-outs, moved every frame to sit on their part */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {BOOT_PARTS.map((part, i) => (
          <div
            key={part.file}
            ref={(el) => { labelRefs.current[i] = el; }}
            className="absolute left-0 top-0"
            style={{ opacity: 0, willChange: 'transform' }}
          >
            <div className="flex items-center" style={{ transform: i % 2 ? 'translate(-100%, -50%)' : 'translateY(-50%)', flexDirection: i % 2 ? 'row-reverse' : 'row' }}>
              <span style={{ width: 7, height: 7, borderRadius: 7, background: 'var(--accent-hex)', boxShadow: '0 0 12px var(--accent-hex)' }} />
              <span style={{ width: 'clamp(40px, 6vw, 110px)', height: 1, background: 'linear-gradient(90deg, var(--accent-hex), rgba(var(--accent-rgb),0.15))', transform: i % 2 ? 'scaleX(-1)' : undefined }} />
              <div style={{ padding: '0 10px', textAlign: i % 2 ? 'right' : 'left' }}>
                <div style={{ fontSize: 'clamp(13px, 1.25vw, 20px)', letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--hud-ink)' }}>{part.label}</div>
                <div style={{ fontSize: 'clamp(10px, 0.85vw, 13px)', letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--hud-ink-dim)' }}>{part.note}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Title and numbers, top left, no box */}
      <div className="pointer-events-none absolute" style={{ left: '4vw', top: '7vh' }}>
        <div style={{ fontSize: 'clamp(11px, 0.9vw, 14px)', letterSpacing: '0.42em', color: 'var(--accent-hex)' }}>EMAG-BOOTS · ASSEMBLY</div>
        <div style={{ fontSize: 'clamp(30px, 4vw, 68px)', letterSpacing: '0.08em', color: 'var(--hud-ink)', lineHeight: 1.05, marginTop: 6 }}>EMAG BOOT</div>
        <div style={{ marginTop: '3vh', display: 'grid', rowGap: '1.3vh' }}>
          {READOUTS.map(([k, val], i) => (
            <motion.div key={k} initial={{ opacity: 0, x: -14 }} animate={{ opacity: ready ? 1 : 0, x: ready ? 0 : -14 }} transition={{ delay: 0.5 + i * 0.12 }}>
              <div style={{ fontSize: 'clamp(9px, 0.75vw, 12px)', letterSpacing: '0.3em', textTransform: 'uppercase', color: 'var(--hud-ink-dim)' }}>{k}</div>
              <div className="hud-num" style={{ fontSize: 'clamp(16px, 1.7vw, 28px)', color: 'var(--hud-ink)' }}>{val}</div>
            </motion.div>
          ))}
        </div>
      </div>

      {!ready && !failed && (
        <div className="pointer-events-none absolute inset-x-0 text-center" style={{ bottom: '18vh', letterSpacing: '0.4em', fontSize: 13, color: 'var(--hud-ink-dim)' }}>
          PROJECTING {loaded} / {BOOT_PARTS.length}
        </div>
      )}
      {failed && (
        <div className="pointer-events-none absolute inset-x-0 text-center" style={{ top: '48vh', letterSpacing: '0.2em', fontSize: 15, color: 'var(--hud-red)' }}>
          The boot model could not be projected.
        </div>
      )}

      <div className="absolute flex items-center gap-2" style={{ left: '50%', bottom: '4vh', transform: 'translateX(-50%)' }}>
        <button className="jv-btn sm" onClick={() => { sfx('click'); setOpen((o) => !o); }}>{open ? 'Assemble' : 'Explode'}</button>
        <button
          onClick={() => { sfx('select_confirm'); sendScene({ step: 'order', say: true }); }}
          className="flex items-center gap-2"
          style={{ height: 38, padding: '0 8px 0 14px', borderRadius: 9, background: PCBWAY_GREEN, color: '#fff', cursor: 'pointer', boxShadow: `0 0 22px -6px ${PCBWAY_GREEN}` }}
        >
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em' }}>SEND TO</span>
          <PcbwayLogo height="26px" />
        </button>
        <button className="jv-btn sm" onClick={() => { sfx('click'); setSpin((s) => !s); }}>{spin ? 'Hold' : 'Spin'}</button>
        <button className="jv-btn sm" onClick={() => { sfx('app_close'); onClose(); }}>Close</button>
      </div>
    </motion.div>
  );
}
