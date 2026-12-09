// Hero visual: one package with three immutable versions on the left, three
// apps on the right, each app wired to the version it has pinned. A short
// story loops: app-c upgrades to 2.4.0 while the others stay put, then rolls
// back. Pure decoration — the page works the same without WebGL.
import * as THREE from 'three';

const host = document.getElementById('hero-3d');
const caption = document.getElementById('hero-caption');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const VERSIONS = ['3.0.0', '2.4.0', '2.3.1'];
const APPS = ['app-a', 'app-b', 'app-c'];
const ROW_Y = [1.9, 0, -1.9];
const PKG_X = -2.6;
const APP_X = 2.6;

// Each app's pinned version (index into VERSIONS).
const pinned = { 'app-a': 1, 'app-b': 2, 'app-c': 2 };

const STORY = [
  { at: 0, text: 'Each app is pinned to its own version of ui.' },
  { at: 3.5, text: 'ui@3.0.0 is released. No app changes.', pulse: 0 },
  { at: 7, text: 'app-c upgrades to ui@2.4.0. app-a and app-b stay put.', move: ['app-c', 1] },
  { at: 11, text: 'Something broke? app-c rolls back to ui@2.3.1.', move: ['app-c', 2] },
  { at: 15, text: null },
];
const STORY_LENGTH = 15;

function cssColor(name) {
  return new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888');
}

function makeLabel(text) {
  const canvas = document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
  sprite.userData.draw = () => {
    const ratio = 2;
    const font = `600 ${26 * ratio}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 28 * ratio;
    const h = 46 * ratio;
    canvas.width = w;
    canvas.height = h;
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
    ctx.fillText(text, w / 2, h / 2 + 2);
    tex.needsUpdate = true;
    sprite.scale.set((w / h) * 0.42, 0.42, 1);
  };
  sprite.renderOrder = 10;
  sprite.userData.draw();
  return sprite;
}

function init() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0, 11.5);

  scene.add(new THREE.AmbientLight(0xffffff, 0.75));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(3, 5, 6);
  scene.add(key);

  const world = new THREE.Group();
  scene.add(world);

  const accentMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.15 });
  const newMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.15 });
  const appMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
  const lineMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.75 });
  const dotMat = new THREE.MeshBasicMaterial();
  const ringMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });

  // Package versions: faceted gems, stacked like a release history.
  const versionNodes = VERSIONS.map((v, i) => {
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 0), i === 0 ? newMat : accentMat);
    mesh.position.set(PKG_X, ROW_Y[i], 0);
    world.add(mesh);
    const label = makeLabel(`ui@${v}`);
    label.position.set(PKG_X - 1.55, ROW_Y[i], 0);
    world.add(label);
    return mesh;
  });

  // Spine connecting versions: it's one package with a history.
  const spine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(PKG_X, ROW_Y[0], -0.01), new THREE.Vector3(PKG_X, ROW_Y[2], -0.01)]),
    new THREE.LineDashedMaterial({ dashSize: 0.12, gapSize: 0.1, transparent: true, opacity: 0.5 }),
  );
  spine.computeLineDistances();
  world.add(spine);

  // Release pulse ring around the newest version.
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.68, 48), ringMat);
  ring.position.copy(versionNodes[0].position);
  world.add(ring);

  // Apps: rounded-looking boxes.
  const appNodes = APPS.map((name, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85, 2, 2, 2), appMat);
    mesh.position.set(APP_X, ROW_Y[i], 0);
    world.add(mesh);
    const label = makeLabel(name);
    label.position.set(APP_X + 1.3, ROW_Y[i], 0);
    world.add(label);
    return mesh;
  });

  // Links with a travelling dot, each tweenable between versions.
  const links = APPS.map((name, i) => {
    const geom = new THREE.BufferGeometry();
    const line = new THREE.Line(geom, lineMat);
    world.add(line);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 12), dotMat);
    world.add(dot);
    return { name, line, dot, fromY: ROW_Y[pinned[name]], toY: ROW_Y[pinned[name]], t: 1, phase: i * 0.33 };
  });

  const curveFor = (appY, verY, z) =>
    new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(APP_X - 0.5, appY, 0),
      new THREE.Vector3(0, (appY + verY) / 2, z),
      new THREE.Vector3(PKG_X + 0.55, verY, 0),
    );

  function applyTheme() {
    const accent = cssColor('--accent');
    const warn = cssColor('--warn');
    const muted = cssColor('--muted');
    accentMat.color.copy(accent);
    accentMat.emissive.copy(accent).multiplyScalar(0.25);
    newMat.color.copy(warn);
    newMat.emissive.copy(warn).multiplyScalar(0.2);
    appMat.color.copy(cssColor('--surface-2')).lerp(muted, 0.25);
    lineMat.color.copy(accent);
    dotMat.color.copy(accent);
    ringMat.color.copy(warn);
    spine.material.color.copy(muted);
    world.traverse((o) => o.isSprite && o.userData.draw());
  }
  applyTheme();
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    // Keep the whole diagram in frame on narrow screens.
    camera.position.z = w / h < 1.15 ? 15 : 11.5;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(host);
  resize();

  const pointer = { x: 0, y: 0 };
  host.addEventListener('pointermove', (e) => {
    const r = host.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = ((e.clientY - r.top) / r.height) * 2 - 1;
  });
  host.addEventListener('pointerleave', () => Object.assign(pointer, { x: 0, y: 0 }));

  let storyIndex = -1;
  let pulseStart = -10;
  function runStory(elapsed) {
    const local = elapsed % STORY_LENGTH;
    let idx = 0;
    for (let i = 0; i < STORY.length; i++) if (local >= STORY[i].at) idx = i;
    if (idx === storyIndex) return;
    storyIndex = idx;
    const beat = STORY[idx];
    if (beat.text === null) {
      storyIndex = -1;
      return;
    }
    if (caption) caption.textContent = beat.text;
    if (beat.pulse !== undefined) pulseStart = elapsed;
    if (beat.move) {
      const link = links.find((l) => l.name === beat.move[0]);
      link.fromY = link.fromY + (link.toY - link.fromY) * ease(link.t);
      link.toY = ROW_Y[beat.move[1]];
      link.t = 0;
    }
  }
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

  const clock = new THREE.Clock();
  let visible = true;
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(host);

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.elapsedTime;
    runStory(elapsed);

    world.rotation.y += ((reduceMotion ? 0 : Math.sin(elapsed * 0.25) * 0.18) + pointer.x * 0.25 - world.rotation.y) * 0.05;
    world.rotation.x += (pointer.y * 0.15 - world.rotation.x) * 0.05;

    versionNodes.forEach((m, i) => (m.rotation.y = elapsed * 0.4 + i));
    appNodes.forEach((m, i) => {
      m.rotation.x = 0.35 + Math.sin(elapsed * 0.6 + i) * 0.08;
      m.rotation.y = 0.6 + Math.cos(elapsed * 0.5 + i) * 0.08;
    });

    const pulseAge = elapsed - pulseStart;
    ringMat.opacity = pulseAge < 2.5 ? (1 - pulseAge / 2.5) * 0.9 : 0;
    ring.scale.setScalar(1 + Math.min(pulseAge, 2.5) * 0.6);
    ring.lookAt(camera.position);

    for (const l of links) {
      l.t = Math.min(1, l.t + dt / 1.2);
      const verY = l.fromY + (l.toY - l.fromY) * ease(l.t);
      const appY = ROW_Y[APPS.indexOf(l.name)];
      const curve = curveFor(appY, verY, 0.6);
      l.line.geometry.setFromPoints(curve.getPoints(40));
      l.dot.position.copy(curve.getPoint((elapsed * 0.35 + l.phase) % 1));
    }

    renderer.render(scene, camera);
  }

  if (reduceMotion) {
    // One calm frame per beat instead of continuous animation.
    frame();
    setInterval(frame, 1000);
  } else {
    renderer.setAnimationLoop(() => visible && frame());
  }
  host.classList.add('ready');
}

try {
  if (host) init();
} catch (e) {
  host?.classList.add('no-webgl');
  console.warn('Hero scene disabled:', e);
}
