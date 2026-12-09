// Three.js scenes for the docs site. All of them are illustrations of text
// that is already on the page, so the page reads the same without WebGL.
//
//  - hero:     ambient field of package-version "gems" behind the headline
//  - story:    scroll-linked walkthrough of the problem Piper fixes
//  - packages: the five packages and how they depend on each other
import * as THREE from 'three';

const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const cssVar = (name) => getComputedStyle(root).getPropertyValue(name).trim();
const color = (name) => new THREE.Color(cssVar(name) || '#888888');
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------- helpers

// Text sprite. A new texture is made only when the text actually changes.
// anchor: 0 = left edge at position, 0.5 = centred, 1 = right edge.
function makeLabel(text, { size = 0.34, colorVar = '--text', weight = 600, anchor = 0.5 } = {}) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
  sprite.center.set(anchor, 0.5);
  sprite.renderOrder = 10;
  let current = '';
  let currentVar = colorVar;
  const draw = () => {
    const r = 3;
    const font = `${weight} ${24 * r}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(current).width) + 12 * r;
    const h = 36 * r;
    canvas.width = w;
    canvas.height = h;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = cssVar(currentVar);
    ctx.fillText(current, w / 2, h / 2 + r);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    sprite.material.map?.dispose();
    sprite.material.map = tex;
    sprite.material.needsUpdate = true;
    sprite.scale.set((size * w) / h, size, 1);
  };
  sprite.userData.set = (t, v = currentVar) => {
    if (t === current && v === currentVar) return;
    current = t;
    currentVar = v;
    draw();
  };
  sprite.userData.redraw = draw;
  sprite.userData.set(text);
  return sprite;
}

// A curve drawn as a line whose buffer is allocated once and updated in place.
function makeCurveLine(material, segments = 40) {
  const positions = new Float32Array((segments + 1) * 3);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const line = new THREE.Line(geom, material);
  const tmp = new THREE.Vector3();
  line.userData.update = (curve) => {
    for (let i = 0; i <= segments; i++) {
      curve.getPoint(i / segments, tmp);
      positions[i * 3] = tmp.x;
      positions[i * 3 + 1] = tmp.y;
      positions[i * 3 + 2] = tmp.z;
    }
    geom.attributes.position.needsUpdate = true;
    geom.computeBoundingSphere();
    if (material.isLineDashedMaterial) line.computeLineDistances();
  };
  return line;
}

// Shared plumbing: renderer, resize, visibility, theme and reduced motion.
// Renders continuously only while on screen and motion is allowed; otherwise
// it draws a single frame whenever something changes.
function createView(host, build, { fov = 36 } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch (err) {
    host.classList.add('no-webgl');
    console.warn('WebGL unavailable:', err);
    return null;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 100);
  const state = { reduced: motionQuery.matches, time: 0, visible: false, width: 1, height: 1 };
  let looping = false;
  let pending = false;
  let last = performance.now();

  const view = { renderer, scene, camera, host, state, invalidate };
  const api = build(view);

  function tick(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (!state.reduced) state.time += dt;
    api.frame(dt);
    renderer.render(scene, camera);
  }
  function invalidate() {
    if (looping || pending) return;
    pending = true;
    requestAnimationFrame((now) => { pending = false; last = now; tick(now); });
  }
  function sync() {
    const shouldLoop = state.visible && !state.reduced;
    if (shouldLoop === looping) return invalidate();
    looping = shouldLoop;
    last = performance.now();
    renderer.setAnimationLoop(looping ? tick : null);
    invalidate();
  }

  new ResizeObserver(() => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    state.width = w;
    state.height = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    api.resize?.(w, h);
    camera.updateProjectionMatrix();
    invalidate();
  }).observe(host);

  new IntersectionObserver(([e]) => { state.visible = e.isIntersecting; sync(); }).observe(host);
  motionQuery.addEventListener('change', (e) => { state.reduced = e.matches; sync(); });
  new MutationObserver(() => { api.theme(); invalidate(); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  api.theme();
  host.classList.add('ready');
  return view;
}

function addLights(scene) {
  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(3, 5, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, 0.6);
  rim.position.set(-4, -2, -3);
  scene.add(rim);
}

function trackPointer(el) {
  const p = { x: 0, y: 0 };
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    p.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    p.y = ((e.clientY - r.top) / r.height) * 2 - 1;
  });
  el.addEventListener('pointerleave', () => { p.x = 0; p.y = 0; });
  return p;
}

// ---------------------------------------------------------------- hero

function heroScene(host) {
  return createView(host, ({ scene, camera, state }) => {
    camera.position.set(0, 0, 12);
    addLights(scene);
    scene.fog = new THREE.Fog(0x000000, 9, 24);

    const COUNT = 64;
    const gems = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.34, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.25, flatShading: true }),
      COUNT,
    );
    scene.add(gems);

    // Deterministic pseudo-random layout so every load looks the same.
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const items = Array.from({ length: COUNT }, (_, i) => ({
      x: lerp(1.5, 11, Math.sqrt(rand())), // kept right of the headline
      y: lerp(-6, 6, rand()),
      z: lerp(-9, 2.5, rand()),
      s: lerp(0.45, 1.25, rand()),
      speed: lerp(0.12, 0.35, rand()),
      spin: lerp(0.2, 0.7, rand()) * (rand() > 0.5 ? 1 : -1),
      tone: i % 5 === 0 ? 2 : i % 3 === 0 ? 1 : 0,
    }));

    const pointer = trackPointer(host.closest('.hero') || host);
    const m = new THREE.Object3D();

    return {
      theme() {
        scene.fog.color.copy(color('--bg'));
        const tones = [color('--accent'), color('--accent-2'), color('--muted')];
        items.forEach((it, i) => gems.setColorAt(i, tones[it.tone]));
        gems.instanceColor.needsUpdate = true;
      },
      resize(w, h) {
        // On phones the field sits behind the text; push it back a little.
        camera.position.z = w / h < 1 ? 15 : 12;
      },
      frame() {
        const t = state.time;
        items.forEach((it, i) => {
          const y = ((it.y + t * it.speed + 6) % 12 + 12) % 12 - 6;
          m.position.set(it.x, y, it.z);
          m.rotation.set(t * it.spin, t * it.spin * 0.7, 0);
          m.scale.setScalar(it.s);
          m.updateMatrix();
          gems.setMatrixAt(i, m.matrix);
        });
        gems.instanceMatrix.needsUpdate = true;
        camera.position.x += (pointer.x * 0.6 - camera.position.x) * 0.04;
        camera.position.y += (-pointer.y * 0.4 - camera.position.y) * 0.04;
        camera.lookAt(2, 0, 0);
      },
    };
  });
}

// ---------------------------------------------------------------- story
//
// Progress p runs 0..5, one unit per step in the text:
//   0 apps link to packages/ui source      3 ui@3.0.0 released, nobody moves
//   1 a breaking change hits every app     4 app-c upgrades to 2.4.0
//   2 releases become immutable versions   5 app-c rolls back to 2.3.1
// Every transition finishes between two whole numbers, so each step is a
// clean state on its own (reduced motion jumps straight between them).

const VERSIONS = ['3.0.0', '2.4.0', '2.3.1'];
const APPS = ['app-a', 'app-b', 'app-c'];
const ROW_Y = [1.8, 0, -1.8];
const PKG_X = -1.9;
const APP_X = 1.5;

function storyScene(host, getProgress) {
  return createView(host, ({ scene, camera, state }) => {
    addLights(scene);
    const world = new THREE.Group();
    scene.add(world);
    const pointer = trackPointer(host);

    const std = (o = {}) => new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.15, transparent: true, ...o });

    // Before Piper: one node standing for "whatever is on main".
    const sourceMat = std();
    const source = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.05, 1.05), sourceMat);
    source.position.set(PKG_X, 0, 0);
    world.add(source);
    const sourceLabel = makeLabel('packages/ui');
    sourceLabel.position.set(PKG_X, 0.95, 0);
    world.add(sourceLabel);

    // With Piper: immutable versions.
    const gemGeo = new THREE.IcosahedronGeometry(0.46, 0);
    const versions = VERSIONS.map((v, i) => {
      const mat = std({ flatShading: true });
      const mesh = new THREE.Mesh(gemGeo, mat);
      mesh.position.set(PKG_X, ROW_Y[i], 0);
      world.add(mesh);
      const label = makeLabel(`ui@${v}`, { anchor: 1 });
      world.add(label);
      return { mesh, mat, label };
    });

    const ringMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.66, 48), ringMat);
    ring.position.set(PKG_X, ROW_Y[0], 0);
    world.add(ring);

    const appGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
    const apps = APPS.map((name, i) => {
      const mat = std();
      const mesh = new THREE.Mesh(appGeo, mat);
      mesh.position.set(APP_X, ROW_Y[i], 0);
      world.add(mesh);
      const label = makeLabel(name, { anchor: 0 });
      label.position.set(APP_X + 0.6, ROW_Y[i] + 0.17, 0);
      world.add(label);
      const uses = makeLabel('ui@main', { size: 0.27, colorVar: '--muted', weight: 500, anchor: 0 });
      uses.position.set(APP_X + 0.6, ROW_Y[i] - 0.2, 0);
      world.add(uses);
      const lineMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.85 });
      const line = makeCurveLine(lineMat);
      world.add(line);
      const dotMat = new THREE.MeshBasicMaterial();
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 12), dotMat);
      world.add(dot);
      return { name, mesh, mat, label, uses, line, lineMat, dot, dotMat, phase: i * 0.31 };
    });

    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
    const pal = {};
    const tmpColor = new THREE.Color();
    let p = getProgress();
    let lastStep = -1;

    // Which version each app has pinned, as a y position, at progress p.
    function pinnedY(i, p) {
      if (i === 0) return ROW_Y[1];
      if (i === 1) return ROW_Y[2];
      const up = smooth((p - 3.2) / 0.7);
      const back = smooth((p - 4.2) / 0.7);
      return lerp(lerp(ROW_Y[2], ROW_Y[1], up), ROW_Y[2], back);
    }

    function setUsesText(step) {
      apps.forEach((a, i) => {
        let text = 'ui@main';
        let v = '--muted';
        if (step === 1) { text = 'ui@main · broken'; v = '--warn'; }
        if (step >= 2) text = `ui@${i === 0 ? '2.4.0' : i === 1 ? '2.3.1' : step === 4 ? '2.4.0' : '2.3.1'}`;
        if (step >= 4 && i === 2) v = '--accent-2';
        a.uses.userData.set(text, v);
      });
    }

    return {
      theme() {
        Object.assign(pal, {
          accent: color('--accent'), accent2: color('--accent-2'), warn: color('--warn'),
          muted: color('--muted'), surface: color('--surface-2'),
        });
        pal.app = pal.surface.clone().lerp(pal.muted, 0.45);
        ringMat.color.copy(pal.warn);
        [sourceLabel, ...versions.map((v) => v.label), ...apps.flatMap((a) => [a.label, a.uses])].forEach((l) => l.userData.redraw());
      },
      resize(w, h) {
        const aspect = w / h;
        camera.position.set(0, 0, aspect < 0.9 ? 15.5 : aspect < 1.25 ? 12.5 : 10.5);
      },
      frame() {
        const target = getProgress();
        p = state.reduced ? Math.round(target) : p + (target - p) * 0.12;
        if (Math.abs(target - p) < 0.001) p = target;
        const t = state.time;

        const breakAmt = clamp01(1 - Math.abs(p - 1) * 1.7);
        const spread = smooth((p - 1.25) / 0.7);
        const released = smooth((p - 2.3) / 0.6);
        const focusC = smooth((p - 3.2) / 0.7);

        // Source node fades out as versions take over.
        sourceMat.color.copy(pal.app).lerp(pal.warn, breakAmt);
        sourceMat.emissive.copy(pal.warn).multiplyScalar(breakAmt * 0.35);
        sourceMat.opacity = 1 - spread;
        source.visible = sourceLabel.visible = spread < 0.99;
        source.scale.setScalar(1 - spread * 0.5);
        source.rotation.set(0.4, 0.6 + t * 0.2, 0);
        sourceLabel.material.opacity = 1 - spread;

        versions.forEach((v, i) => {
          const show = i === 0 ? spread * released : spread;
          v.mesh.visible = v.label.visible = show > 0.01;
          v.mesh.scale.setScalar(Math.max(show, 0.001));
          v.mesh.position.y = ROW_Y[i] * spread;
          v.mesh.rotation.y = t * 0.45 + i;
          v.mat.color.copy(i === 0 ? pal.warn : pal.accent);
          v.mat.emissive.copy(v.mat.color).multiplyScalar(0.22);
          v.label.position.set(PKG_X - 0.62, ROW_Y[i] * spread, 0);
          v.label.material.opacity = show;
        });

        // Release pulse around ui@3.0.0, driven by scroll (and time when idle).
        const k = clamp01((p - 2.3) / 0.7);
        const idle = state.reduced ? 0 : (t % 2.4) / 2.4;
        const pulse = k < 1 ? k : (Math.round(p) === 3 ? idle : 1);
        ring.visible = released > 0.01;
        ring.scale.setScalar(1 + pulse * 0.55);
        ringMat.opacity = (1 - pulse) * 0.8 * released;
        ring.quaternion.copy(camera.quaternion);

        apps.forEach((a, i) => {
          const shake = state.reduced ? 0 : Math.sin(t * 38 + i) * 0.035 * breakAmt;
          a.mesh.position.x = APP_X + shake;
          a.mesh.rotation.set(0.35 + Math.sin(t * 0.6 + i) * 0.08, 0.6 + Math.cos(t * 0.5 + i) * 0.08, 0);
          a.mat.color.copy(pal.app).lerp(pal.warn, breakAmt);
          if (i === 2) a.mat.color.lerp(pal.accent2, focusC * 0.7);
          a.mat.emissive.copy(pal.warn).multiplyScalar(breakAmt * 0.3);

          const verY = lerp(0, pinnedY(i, p), spread);
          curve.v0.set(APP_X - 0.48, ROW_Y[i], 0);
          curve.v1.set((APP_X + PKG_X) / 2, (ROW_Y[i] + verY) / 2, 0.7);
          curve.v2.set(PKG_X + (spread > 0.5 ? 0.5 : 0.58), verY, 0);
          a.line.userData.update(curve);

          tmpColor.copy(pal.muted).lerp(pal.accent, spread).lerp(pal.warn, breakAmt);
          if (i === 2) tmpColor.lerp(pal.accent2, focusC);
          a.lineMat.color.copy(tmpColor);
          a.dotMat.color.copy(tmpColor);
          a.dot.visible = !state.reduced;
          a.dot.position.copy(curve.getPoint((t * 0.32 + a.phase) % 1));
        });

        const step = Math.round(p);
        if (step !== lastStep) { lastStep = step; setUsesText(step); }

        const sway = state.reduced ? 0 : Math.sin(t * 0.25) * 0.12;
        world.rotation.y += (sway + pointer.x * 0.22 - world.rotation.y) * 0.05;
        world.rotation.x += (pointer.y * 0.12 - world.rotation.x) * 0.05;
      },
    };
  });
}

// ---------------------------------------------------------------- packages

const PACKAGES = {
  core: { label: 'core', pos: [0, 0, 0] },
  nx: { label: 'nx', pos: [-2.25, 1.45, -0.3] },
  cli: { label: 'cli', pos: [2.25, 1.45, -0.3] },
  npm: { label: 'adapter-npm', pos: [-2.25, -1.45, 0.3] },
  pnpm: { label: 'adapter-pnpm', pos: [2.25, -1.45, 0.3] },
};
// [dependent, dependency, optional]
const EDGES = [
  ['nx', 'core'], ['cli', 'core'], ['npm', 'core'], ['pnpm', 'core'],
  ['pnpm', 'npm'], ['nx', 'npm'], ['nx', 'pnpm'], ['cli', 'npm'], ['cli', 'pnpm'],
  ['cli', 'nx', true],
];

function packagesScene(host, onHover) {
  let setActive = () => {};
  const view = createView(host, ({ scene, camera, state, invalidate, renderer }) => {
    addLights(scene);
    const world = new THREE.Group();
    scene.add(world);
    const pointer = trackPointer(host);

    const geos = {
      core: new THREE.IcosahedronGeometry(0.85, 1),
      nx: new THREE.OctahedronGeometry(0.6, 0),
      cli: new THREE.BoxGeometry(0.85, 0.85, 0.85),
      npm: new THREE.CylinderGeometry(0.48, 0.48, 0.55, 6),
      pnpm: new THREE.CylinderGeometry(0.48, 0.48, 0.55, 6),
    };

    const nodes = Object.entries(PACKAGES).map(([key, def]) => {
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.1, flatShading: true });
      const mesh = new THREE.Mesh(geos[key], mat);
      mesh.position.set(...def.pos);
      mesh.userData.key = key;
      world.add(mesh);
      const label = makeLabel(def.label, { size: 0.32 });
      label.position.set(def.pos[0], def.pos[1] - (key === 'core' ? 1.2 : 0.85), def.pos[2]);
      world.add(label);
      return { key, mesh, mat, label, glow: 0 };
    });
    const byKey = Object.fromEntries(nodes.map((n) => [n.key, n]));

    const edges = EDGES.map(([from, to, optional]) => {
      const a = new THREE.Vector3(...PACKAGES[from].pos);
      const b = new THREE.Vector3(...PACKAGES[to].pos);
      const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, 0, 0.8));
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const mat = optional
        ? new THREE.LineDashedMaterial({ dashSize: 0.14, gapSize: 0.1, transparent: true })
        : new THREE.LineBasicMaterial({ transparent: true });
      const line = makeCurveLine(mat, 24);
      line.userData.update(curve);
      world.add(line);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 10), new THREE.MeshBasicMaterial({ transparent: true }));
      world.add(dot);
      return { from, to, curve, mat, dot, phase: Math.random(), w: 0 };
    });

    let active = null;
    setActive = (key) => { active = key; invalidate(); };

    // Hover a node in 3D to highlight its card.
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let hovered = null;
    renderer.domElement.addEventListener('pointermove', (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(nodes.map((n) => n.mesh))[0];
      const key = hit ? hit.object.userData.key : null;
      if (key !== hovered) { hovered = key; host.style.cursor = key ? 'pointer' : ''; onHover(key, false); }
    });
    renderer.domElement.addEventListener('pointerleave', () => { if (hovered) { hovered = null; onHover(null, false); } });
    renderer.domElement.addEventListener('click', () => hovered && onHover(hovered, true));

    const pal = {};
    return {
      theme() {
        Object.assign(pal, {
          accent: color('--accent'), accent2: color('--accent-2'), muted: color('--muted'),
          surface: color('--surface-2'), text: color('--text'),
        });
        pal.node = pal.surface.clone().lerp(pal.muted, 0.5);
        nodes.forEach((n) => n.label.userData.redraw());
      },
      resize(w, h) {
        const aspect = w / h;
        camera.position.set(0, 0.2, aspect < 0.9 ? 15 : aspect < 1.2 ? 12 : 10);
      },
      frame() {
        const t = state.time;
        const ease = state.reduced ? 1 : 0.12;
        nodes.forEach((n) => {
          const on = active === n.key;
          const related = active && EDGES.some(([f, to]) => (f === active && to === n.key) || (to === active && f === n.key));
          const targetGlow = !active ? (n.key === 'core' ? 0.6 : 0.3) : on ? 1 : related ? 0.45 : 0.08;
          n.glow += (targetGlow - n.glow) * ease;
          const base = n.key === 'core' ? pal.accent : pal.node;
          n.mat.color.copy(base);
          if (on) n.mat.color.lerp(pal.accent2, 0.6);
          n.mat.emissive.copy(on ? pal.accent2 : base).multiplyScalar(0.08 + n.glow * 0.3);
          const s = on ? 1.18 : 1;
          n.mesh.scale.setScalar(n.mesh.scale.x + (s - n.mesh.scale.x) * ease);
          n.mesh.rotation.set(0.3 + Math.sin(t * 0.4 + n.mesh.position.x) * 0.1, t * (n.key === 'core' ? 0.25 : 0.4), 0);
          n.label.material.opacity = 0.35 + n.glow * 0.65;
        });

        edges.forEach((e) => {
          const on = !active || e.from === active || e.to === active;
          e.w += ((on ? 1 : 0.12) - e.w) * ease;
          const c = active && on ? pal.accent2 : pal.accent;
          e.mat.color.copy(c);
          e.mat.opacity = 0.2 + e.w * 0.6;
          e.dot.material.color.copy(c);
          e.dot.material.opacity = e.w;
          e.dot.visible = !state.reduced;
          e.dot.position.copy(e.curve.getPoint((t * 0.28 + e.phase) % 1));
        });

        const sway = state.reduced ? 0 : Math.sin(t * 0.2) * 0.15;
        world.rotation.y += (sway + pointer.x * 0.25 - world.rotation.y) * 0.05;
        world.rotation.x += (pointer.y * 0.12 - world.rotation.x) * 0.05;
      },
    };
  });
  return view && { setActive: (k) => setActive(k) };
}

// ---------------------------------------------------------------- boot

const hero = document.getElementById('hero-3d');
if (hero) heroScene(hero);

const storyHost = document.getElementById('story-3d');
if (storyHost) {
  const story = window.piperStory; // progress source set up by the page script
  const view = storyScene(storyHost, () => story.progress);
  if (view) story.onChange = view.invalidate;
}

const pkgHost = document.getElementById('packages-3d');
if (pkgHost) {
  const bridge = window.piperPackages;
  const pkgs = packagesScene(pkgHost, (key, clicked) => bridge.fromScene(key, clicked));
  if (pkgs) bridge.toScene = pkgs.setActive;
}
