/**
 * Hologram rendering for 3D files in a project.
 *
 * A blueprint can hold many models, and a browser only allows a handful of
 * WebGL contexts. So every card shares ONE offscreen renderer: each frame it
 * draws each visible model and copies the result into that card's ordinary 2D
 * canvas. The full-screen viewer gets a renderer of its own (see ModelViewer).
 */

import * as THREE from 'three';
import { GLTFLoader, MeshoptDecoder, OBJLoader, STLLoader, ThreeMFLoader } from 'three-stdlib';
import { unzipSync } from 'fflate';

export interface ModelStats {
  /** Bounding box in the file's own units (millimetres for STL and 3MF). */
  size: [number, number, number];
  /** Which of the three is the height: 1 for Y-up files (GLB, OBJ), 2 for Z-up ones (STL, 3MF). */
  upAxis?: 1 | 2;
  triangles: number;
  /** Null when the mesh is too large to measure or is not a closed solid. */
  volume: number | null;
  area: number | null;
}

export interface LoadedModel {
  /** Centred, Y-up, scaled so its bounding sphere has radius 1. Clone before use. */
  template: THREE.Group;
  stats: ModelStats;
  /** True when the file brought its own materials (GLB/GLTF, coloured 3MF). */
  hasMaterials: boolean;
}

export type ModelResult =
  | { ok: true; model: LoadedModel }
  /** The mesh could not be read, but the file carried a preview picture. */
  | { ok: false; thumbnail: string | null; error: string };

const cache = new Map<string, Promise<ModelResult>>();

function measure(root: THREE.Object3D): { triangles: number; volume: number | null; area: number | null } {
  let triangles = 0;
  let volume = 0;
  let area = 0;
  let measurable = true;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const index = mesh.geometry.getIndex();
    const count = (index ? index.count : pos.count) / 3;
    triangles += count;
    if (triangles > 2_500_000) { measurable = false; return; }
    for (let i = 0; i < count; i++) {
      const i0 = index ? index.getX(i * 3) : i * 3;
      const i1 = index ? index.getX(i * 3 + 1) : i * 3 + 1;
      const i2 = index ? index.getX(i * 3 + 2) : i * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      // Signed volume of the tetrahedron from the origin; sums to the solid's volume.
      volume += a.dot(ab.copy(b).cross(c)) / 6;
      area += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2;
    }
  });
  return {
    triangles: Math.round(triangles),
    volume: measurable && Math.abs(volume) > 1e-9 ? Math.abs(volume) : null,
    area: measurable && area > 0 ? area : null,
  };
}

function thumbnailFrom3mf(buffer: ArrayBuffer): string | null {
  try {
    const files = unzipSync(new Uint8Array(buffer), {
      filter: (f) => /^Metadata\/.*\.png$/i.test(f.name) || /thumbnail.*\.png$/i.test(f.name),
    });
    const names = Object.keys(files);
    const pick =
      names.find((n) => /plate_1\.png$/i.test(n)) ??
      names.find((n) => /thumbnail/i.test(n)) ??
      names[0];
    if (!pick) return null;
    const blob = new Blob([files[pick].slice().buffer as ArrayBuffer], { type: 'image/png' });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

async function parse(ext: string, buffer: ArrayBuffer): Promise<{ object: THREE.Object3D; zUp: boolean; hasMaterials: boolean }> {
  if (ext === 'stl') {
    const geometry = new STLLoader().parse(buffer);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    return { object: new THREE.Mesh(geometry), zUp: true, hasMaterials: false };
  }
  if (ext === 'obj') {
    const object = new OBJLoader().parse(new TextDecoder().decode(buffer));
    return { object, zUp: false, hasMaterials: false };
  }
  if (ext === '3mf') {
    return { object: new ThreeMFLoader().parse(buffer), zUp: true, hasMaterials: true };
  }
  if (ext === 'glb' || ext === 'gltf') {
    const gltf = await new Promise<{ scene: THREE.Object3D }>((resolve, reject) => {
      const loader = new GLTFLoader();
      // Most exported GLBs are meshopt-compressed; without a decoder they fail to load.
      loader.setMeshoptDecoder(typeof MeshoptDecoder === 'function' ? MeshoptDecoder() : MeshoptDecoder);
      loader.parse(buffer, '', (g) => resolve(g as unknown as { scene: THREE.Object3D }), (e) => reject(e));
    });
    return { object: gltf.scene, zUp: false, hasMaterials: true };
  }
  throw new Error(`.${ext} files cannot be previewed in 3D yet.`);
}

async function load(url: string, ext: string): Promise<ModelResult> {
  let buffer: ArrayBuffer;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`The file could not be read (${res.status}).`);
    buffer = await res.arrayBuffer();
  } catch (err) {
    return { ok: false, thumbnail: null, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const { object, zUp, hasMaterials } = await parse(ext, buffer);
    const measured = measure(object);
    if (measured.triangles === 0) throw new Error('The file has no geometry Jarvis can show.');

    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    // glTF files are in metres by definition; the readouts are in millimetres.
    const unit = ext === 'glb' || ext === 'gltf' ? 1000 : 1;
    size.multiplyScalar(unit);
    if (measured.volume !== null) measured.volume *= unit ** 3;
    if (measured.area !== null) measured.area *= unit ** 2;
    const oriented = new THREE.Group();
    oriented.add(object);
    if (zUp) oriented.rotation.x = -Math.PI / 2;

    const template = new THREE.Group();
    template.add(oriented);
    template.updateMatrixWorld(true);
    const fitted = new THREE.Box3().setFromObject(template);
    const sphere = fitted.getBoundingSphere(new THREE.Sphere());
    const scale = sphere.radius > 0 ? 1 / sphere.radius : 1;
    oriented.position.copy(sphere.center).multiplyScalar(-1);
    template.scale.setScalar(scale);
    // How far below centre the part's underside sits, for the projector ring.
    template.userData.floor = (fitted.min.y - sphere.center.y) * scale;
    template.userData.top = (fitted.max.y - sphere.center.y) * scale;

    return {
      ok: true,
      model: {
        template,
        hasMaterials,
        stats: { size: [size.x, size.y, size.z], upAxis: zUp ? 2 : 1, ...measured },
      },
    };
  } catch (err) {
    return {
      ok: false,
      thumbnail: ext === '3mf' ? thumbnailFrom3mf(buffer) : null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function loadModel(url: string, ext: string): Promise<ModelResult> {
  let hit = cache.get(url);
  if (!hit) {
    hit = load(url, ext);
    cache.set(url, hit);
    // Keep the cache from growing without bound as files change.
    if (cache.size > 40) cache.delete(cache.keys().next().value as string);
  }
  return hit;
}

// ── Hologram look ───────────────────────────────────────────────────────────

const shared = {
  uTime: { value: 0 },
  uColor: { value: new THREE.Color(0x22d3ee) },
};

export function accentColor(): THREE.Color {
  if (typeof window === 'undefined') return new THREE.Color(0x22d3ee);
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb');
  const [r, g, b] = raw.split(',').map((n) => Number(n.trim()));
  if ([r, g, b].some((n) => !Number.isFinite(n))) return new THREE.Color(0x22d3ee);
  return new THREE.Color(r / 255, g / 255, b / 255);
}

let holoMaterial: THREE.ShaderMaterial | null = null;
let edgeMaterial: THREE.LineBasicMaterial | null = null;

/**
 * A moving window on the model's height: only what lies between `lo` and `hi`
 * is drawn, with a bright band at each cut. The file viewer uses it to build a
 * model up from the floor and to print a hologram into a solid.
 */
export interface HoloWindow {
  lo: { value: number };
  hi: { value: number };
}

function makeHoloMaterial(win?: HoloWindow): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uColor: shared.uColor,
      uLo: win?.lo ?? { value: -1e3 },
      uHi: win?.hi ?? { value: 1e3 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    premultipliedAlpha: true,
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vY;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * world;
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        vY = world.y;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uLo;
      uniform float uHi;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vY;
      void main() {
        if (vY < uLo || vY > uHi) discard;
        float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
        float lines = 0.5 + 0.5 * sin(vY * 70.0 - uTime * 2.4);
        float sweepY = mod(uTime * 0.45, 3.2) - 1.6;
        float sweep = smoothstep(0.09, 0.0, abs(vY - sweepY));
        // The cut edge of a model that is still being drawn glows white-hot.
        float cut = smoothstep(0.07, 0.0, min(vY - uLo, uHi - vY));
        vec3 color = uColor * (0.16 + 1.15 * rim + 0.07 * lines + 0.9 * cut) + vec3(1.0) * (0.35 * sweep + 0.25 * rim * rim + 0.75 * cut);
        float alpha = clamp(0.12 + 0.85 * rim + 0.05 * lines + 0.4 * sweep + 0.8 * cut, 0.0, 1.0);
        gl_FragColor = vec4(color * alpha, alpha);
      }
    `,
  });
}

function getHoloMaterial(): THREE.ShaderMaterial {
  holoMaterial ??= makeHoloMaterial();
  return holoMaterial;
}

function getEdgeMaterial(): THREE.LineBasicMaterial {
  edgeMaterial ??= new THREE.LineBasicMaterial({
    color: shared.uColor.value,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return edgeMaterial;
}

/** Keeps the hologram's colour on the theme accent and its animation moving. */
export function tickHolo(seconds: number): void {
  shared.uTime.value = seconds;
  if (edgeMaterial) edgeMaterial.color.copy(shared.uColor.value);
  for (const material of windowedEdges) material.color.copy(shared.uColor.value);
}

export function refreshHoloColor(): void {
  shared.uColor.value.copy(accentColor());
}

const edgeCache = new WeakMap<THREE.BufferGeometry, THREE.EdgesGeometry>();
/** Edge materials that belong to one viewer's height window (see hologramWindowOf). */
const windowedEdges = new Set<THREE.LineBasicMaterial>();

/** A hologram copy of a loaded model: glowing rim-lit surfaces plus feature edges. */
export function hologramOf(
  model: LoadedModel,
  own?: { surface: THREE.ShaderMaterial; edge: THREE.LineBasicMaterial },
): THREE.Group {
  const copy = model.template.clone(true);
  const material = own?.surface ?? getHoloMaterial();
  const withEdges = model.stats.triangles <= 160_000;
  const meshes: THREE.Mesh[] = [];
  copy.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) meshes.push(node as THREE.Mesh);
  });
  for (const mesh of meshes) {
    mesh.material = material;
    if (!withEdges) continue;
    let edges = edgeCache.get(mesh.geometry);
    if (!edges) {
      edges = new THREE.EdgesGeometry(mesh.geometry, 28);
      edgeCache.set(mesh.geometry, edges);
    }
    mesh.add(new THREE.LineSegments(edges, own?.edge ?? getEdgeMaterial()));
  }
  return copy;
}

/** The lowest and highest point of a loaded model, in the unit-sphere space it is drawn in. */
export function heightOf(model: LoadedModel): { floor: number; top: number } {
  return {
    floor: (model.template.userData.floor as number | undefined) ?? -1,
    top: (model.template.userData.top as number | undefined) ?? 1,
  };
}

export interface WindowedHologram {
  group: THREE.Group;
  /** Draw only the part of the model between these two heights. */
  set: (lo: number, hi: number) => void;
  dispose: () => void;
}

/**
 * A hologram with its own height window, for the full-screen viewer. Needs
 * `renderer.localClippingEnabled = true` so the edge lines are cut as well.
 */
export function hologramWindowOf(model: LoadedModel): WindowedHologram {
  const win: HoloWindow = { lo: { value: -1e3 }, hi: { value: 1e3 } };
  const below = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e3);
  const above = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e3);
  const surface = makeHoloMaterial(win);
  const edge = getEdgeMaterial().clone();
  edge.clippingPlanes = [below, above];
  windowedEdges.add(edge);
  return {
    group: hologramOf(model, { surface, edge }),
    set: (lo, hi) => {
      win.lo.value = lo;
      win.hi.value = hi;
      below.constant = hi;
      above.constant = -lo;
    },
    dispose: () => {
      windowedEdges.delete(edge);
      surface.dispose();
      edge.dispose();
    },
  };
}

export interface ClippedSolid {
  group: THREE.Group;
  /** Draw only what lies below this height. */
  setTop: (y: number) => void;
  dispose: () => void;
}

/** A shaded copy that can be revealed from the floor up (see hologramWindowOf). */
export function solidWindowOf(model: LoadedModel): ClippedSolid {
  const group = solidOf(model);
  const below = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e3);
  const made = new Map<THREE.Material, THREE.Material>();
  const own = (material: THREE.Material): THREE.Material => {
    let copy = made.get(material);
    if (!copy) {
      copy = material.clone();
      copy.clippingPlanes = [below];
      made.set(material, copy);
    }
    return copy;
  };
  group.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  });
  return {
    group,
    setTop: (y) => { below.constant = y; },
    dispose: () => { for (const copy of made.values()) copy.dispose(); },
  };
}

/** One glowing circle at a given height: the "print head" that travels with a cut. */
export function scanRing(): { line: THREE.Line; material: THREE.LineBasicMaterial; dispose: () => void } {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 128; i++) {
    const t = (i / 128) * Math.PI * 2;
    points.push(new THREE.Vector3(Math.cos(t), 0, Math.sin(t)));
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({
    color: shared.uColor.value.clone().lerp(new THREE.Color(0xffffff), 0.55),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return { line: new THREE.Line(geometry, material), material, dispose: () => { geometry.dispose(); material.dispose(); } };
}

/** A plain shaded copy, for judging the real shape. Files with their own materials keep them. */
export function solidOf(model: LoadedModel): THREE.Group {
  const copy = model.template.clone(true);
  if (model.hasMaterials) return copy;
  const material = new THREE.MeshStandardMaterial({ color: 0xa9bccd, metalness: 0.3, roughness: 0.5 });
  copy.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).material = material;
  });
  return copy;
}

/** The projector ring a hologram stands on: two circles and a ring of tick marks. */
export function projectorRing(y: number): THREE.Group {
  const group = new THREE.Group();
  const material = getEdgeMaterial();
  const circle = (radius: number) => {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= 96; i++) {
      const t = (i / 96) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(t) * radius, 0, Math.sin(t) * radius));
    }
    return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
  };
  group.add(circle(1.0), circle(0.72));
  const ticks: THREE.Vector3[] = [];
  for (let i = 0; i < 48; i++) {
    const t = (i / 48) * Math.PI * 2;
    const inner = i % 4 === 0 ? 1.04 : 1.07;
    ticks.push(new THREE.Vector3(Math.cos(t) * inner, 0, Math.sin(t) * inner));
    ticks.push(new THREE.Vector3(Math.cos(t) * 1.13, 0, Math.sin(t) * 1.13));
  }
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(ticks), material));
  group.position.y = y - 0.04;
  return group;
}

// ── One renderer for every card ─────────────────────────────────────────────

interface Stage {
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  spinner: THREE.Group;
  ring: THREE.Group;
  speed: number;
}

const RENDER_SIZE = 448;

class HoloStages {
  private renderer: THREE.WebGLRenderer | null = null;
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  private stages = new Map<HTMLCanvasElement, Stage>();
  private raf = 0;
  private lastColor = 0;

  constructor() {
    this.camera.position.set(0, 1.15, 4.6);
    this.camera.lookAt(0, -0.08, 0);
  }

  private ensureRenderer(): THREE.WebGLRenderer | null {
    if (this.renderer) return this.renderer;
    try {
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true });
      renderer.setPixelRatio(1);
      renderer.setSize(RENDER_SIZE, RENDER_SIZE, false);
      renderer.setClearColor(0x000000, 0);
      this.renderer = renderer;
    } catch {
      this.renderer = null;
    }
    return this.renderer;
  }

  add(canvas: HTMLCanvasElement, model: LoadedModel): () => void {
    const scene = new THREE.Scene();
    const spinner = new THREE.Group();
    spinner.add(hologramOf(model));
    spinner.rotation.y = Math.random() * Math.PI * 2;
    const ring = projectorRing((model.template.userData.floor as number | undefined) ?? -1);
    scene.add(spinner, ring);
    this.stages.set(canvas, { canvas, scene, spinner, ring, speed: 0.5 });
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
    return () => {
      this.stages.delete(canvas);
    };
  }

  /** Faster while the pointer is over a card, so it reads as "live". */
  setSpeed(canvas: HTMLCanvasElement, speed: number): void {
    const stage = this.stages.get(canvas);
    if (stage) stage.speed = speed;
  }

  private last = 0;
  private frame = (ms: number) => {
    this.raf = 0;
    if (this.stages.size === 0) return;
    this.raf = requestAnimationFrame(this.frame);
    const renderer = this.ensureRenderer();
    if (!renderer) return;

    const dt = Math.min(0.05, this.last ? (ms - this.last) / 1000 : 0.016);
    this.last = ms;
    tickHolo(ms / 1000);
    if (ms - this.lastColor > 1500) {
      refreshHoloColor();
      this.lastColor = ms;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const stage of this.stages.values()) {
      const { canvas } = stage;
      if (!canvas.isConnected) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 8 || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;

      stage.spinner.rotation.y += dt * stage.speed;
      stage.ring.rotation.y -= dt * 0.25;
      renderer.render(stage.scene, this.camera);

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.clearRect(0, 0, w, h);
      const side = Math.min(w, h);
      ctx.drawImage(renderer.domElement, (w - side) / 2, (h - side) / 2, side, side);
    }
  };
}

let stages: HoloStages | null = null;
export function holoStages(): HoloStages {
  stages ??= new HoloStages();
  return stages;
}

// ── Pictures for the organizer ──────────────────────────────────────────────
// Drawn here in the browser, so looking at a file costs nothing until the
// finished picture is sent to the model.

const SHEET_VIEWS: Array<{ label: string; from: [number, number, number] }> = [
  { label: 'FRONT-LEFT', from: [1, 0.62, 1] },
  { label: 'BACK-RIGHT', from: [-1, 0.62, -1] },
  { label: 'TOP', from: [0.001, 1, 0.02] },
  { label: 'SIDE', from: [1, 0.08, 0] },
];

/**
 * One picture of a 3D model seen from four sides, as a 2×2 grid: plain shaded
 * views on a light background, which a vision model reads far better than a
 * glowing hologram. Returns a JPEG data URL, or null if 3D is unavailable.
 */
export function renderContactSheet(model: LoadedModel, cell = 384): string | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(cell, cell, false);
    renderer.setClearColor(0xf1f3f6, 1);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x7c8796, 1.3));
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    scene.add(key);
    const object = model.template.clone(true);
    if (!model.hasMaterials) {
      const material = new THREE.MeshStandardMaterial({ color: 0x4a78b0, metalness: 0.1, roughness: 0.62 });
      object.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).material = material;
      });
    }
    scene.add(object);

    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    const sheet = document.createElement('canvas');
    sheet.width = cell * 2;
    sheet.height = cell * 2;
    const ctx = sheet.getContext('2d');
    if (!ctx) return null;

    SHEET_VIEWS.forEach((view, i) => {
      // The model fits a sphere of radius 1; this distance keeps all of it in frame.
      camera.position.set(...view.from).normalize().multiplyScalar(4.3);
      camera.lookAt(0, 0, 0);
      key.position.copy(camera.position).add(new THREE.Vector3(1.5, 3, 1));
      renderer.render(scene, camera);
      const x = (i % 2) * cell;
      const y = Math.floor(i / 2) * cell;
      ctx.drawImage(renderer.domElement, x, y);
      ctx.fillStyle = '#39424e';
      ctx.font = '600 15px system-ui, sans-serif';
      ctx.fillText(view.label, x + 12, y + 24);
    });
    ctx.strokeStyle = '#c3cad4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cell, 0); ctx.lineTo(cell, cell * 2);
    ctx.moveTo(0, cell); ctx.lineTo(cell * 2, cell);
    ctx.stroke();
    return sheet.toDataURL('image/jpeg', 0.82);
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** A small copy of a picture (longest side `max` pixels) as a JPEG data URL. */
export function shrinkImage(url: string, max = 512): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)) || max;
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale)) || max;
      const ctx = canvas.getContext('2d');
      if (!ctx) { resolve(null); return; }
      // Transparent art would otherwise turn black as a JPEG.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      try { resolve(canvas.toDataURL('image/jpeg', 0.8)); } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// ── Print estimate ──────────────────────────────────────────────────────────

export const MATERIALS: Record<string, { density: number; label: string }> = {
  PLA: { density: 1.24, label: 'PLA' },
  PETG: { density: 1.27, label: 'PETG' },
  ABS: { density: 1.04, label: 'ABS' },
  TPU: { density: 1.21, label: 'TPU' },
};

export interface PrintEstimate {
  grams: number;
  minutes: number;
}

/**
 * A rough filament and time figure from the mesh itself: a shell of `walls`
 * lines around the surface plus the inside filled to `infill`. It is a
 * ballpark for comparing settings; the slicer's number is the real one.
 */
export function estimatePrint(
  stats: ModelStats,
  s: { infill: number; walls: number; supports: boolean; layerHeight: number; material: string; copies: number },
): PrintEstimate | null {
  if (!stats.volume || !stats.area) return null;
  const lineWidth = 0.42;
  const shell = Math.min(stats.volume, stats.area * s.walls * lineWidth);
  const inside = Math.max(0, stats.volume - shell);
  let plastic = shell + inside * (s.infill / 100);
  if (s.supports) plastic *= 1.15;
  const density = (MATERIALS[s.material] ?? MATERIALS.PLA).density;
  const grams = (plastic / 1000) * density * s.copies;
  // Volumetric flow scales with layer height; ~11 mm³/s at 0.2 mm on a fast printer.
  const flow = 11 * (s.layerHeight / 0.2);
  const minutes = ((plastic * s.copies) / flow / 60) * 1.35 + 6;
  return { grams, minutes };
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}
