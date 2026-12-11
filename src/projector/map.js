// Three.js 3D map: city, lighting, cars (instanced), jam decals, consequence effects, camera.
import * as THREE from 'three';
import { toScene } from './layout.js';
import { skyState } from './sky.js';
import { makeFacadeTextures, buildBuildings, buildCapitol, buildRoads, buildLake, glowTexture, findHQ, extrudeMerged } from './city.js';

const D2R = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (p) => 1 - (1 - p) ** 3;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const UP = new THREE.Vector3(0, 1, 0);

const CAR = { sx: 10, sy: 5, sz: 8.5 };       // capsule scale: 14 m x 4 m x 6.5 m (exaggerated so cars read from afar)
const BEACON_H = 110;

function cssColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new THREE.Color(v || fallback);
}
function cssRamp() {
  const cs = getComputedStyle(document.documentElement);
  return [1, 2, 3, 4, 5].map((i) => {
    const m = (cs.getPropertyValue(`--jam-${i}`).match(/[\d.]+/g) ?? [251, 191, 36, 0.4]).map(Number);
    return { c: new THREE.Color().setRGB(m[0] / 255, m[1] / 255, m[2] / 255, THREE.SRGBColorSpace), a: m[3] ?? 1 };
  });
}

export function createMap(canvas, { city, layout, labelsEl, streets, reduced, timeMode }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 10, 10000);
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };

  const C = {
    driving: cssColor('--driving', '#38BDF8'), stuck: cssColor('--stuck', '#FBBF24'),
    jammed: cssColor('--jammed', '#F43F5E'), recovering: cssColor('--recovering', '#34D399'),
    fix: cssColor('--fix', '#34D399'), worse: cssColor('--worse', '#FBBF24'), cascade: cssColor('--cascade', '#F43F5E'),
    water: cssColor('--water', '#0E2233'),
  };
  const ramp = cssRamp();
  const { COLS, ROWS } = layout;
  const sc = (x, y, h = 0) => new THREE.Vector3(...toScene(x, y, h));

  // ---- lights ----
  const hemi = new THREE.HemisphereLight(0xffffff, 0x445066, 0.8); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 1.5;
  scene.add(sun, sun.target);
  const moon = new THREE.DirectionalLight(0x7f9cff, 0.2); moon.position.set(-600, 900, -500); scene.add(moon);
  scene.fog = new THREE.Fog(0x000000, 1000, 5000);

  // ---- bounds / center ----
  const gx0 = city.cols[0], gx1 = city.cols.at(-1), gy0 = city.rows[0], gy1 = city.rows.at(-1);
  const center = new THREE.Vector3((gx0 + gx1) / 2, 0, -(gy0 + gy1) / 2 - 20);
  const span = Math.hypot(gx1 - gx0, gy1 - gy0);

  // ---- static city ----
  const tex = makeFacadeTextures(renderer); disposables.push(tex.map, tex.emissiveMap);
  const bMat = track(new THREE.MeshLambertMaterial({ map: tex.map, emissiveMap: tex.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true }));
  const searchlights = [];
  const hq = city.synthetic ? null : findHQ(city);
  const bGeo = track(buildBuildings(city, hq ? hq.i : -1));
  const buildings = new THREE.Mesh(bGeo, bMat); buildings.castShadow = buildings.receiveShadow = true; scene.add(buildings);
  // Help Me Human HQ, 800 Brazos St: its own glowing tower + a roof beacon
  if (hq) {
    const hqColor = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--driving').trim() || '#38BDF8');
    const hqMat = new THREE.MeshLambertMaterial({ color: hqColor, emissive: hqColor, emissiveIntensity: 0.55 });
    const hqMesh = new THREE.Mesh(track(extrudeMerged([{ ring: hq.ring, h: hq.h, tint: [1, 1, 1] }], 9)), hqMat);
    hqMesh.castShadow = hqMesh.receiveShadow = true; scene.add(hqMesh);
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 60, 10, 1, true),
      new THREE.MeshBasicMaterial({ color: hqColor, transparent: true, opacity: 0.45, depthWrite: false }));
    beacon.position.set(hq.center[0], hq.h + 30, -hq.center[1]); scene.add(beacon);
    // two searchlights sweeping the sky from the HQ roof at night
    for (let k = 0; k < 2; k++) {
      const g = new THREE.ConeGeometry(38, 700, 24, 1, true); g.translate(0, -350, 0); g.rotateX(Math.PI);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      m.position.set(hq.center[0], hq.h, -hq.center[1]); m.renderOrder = 3; scene.add(m);
      searchlights.push({ m, phase: k * Math.PI });
    }
  }

  const groundMat = track(new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.085, 0.1, 0.125) }));
  const ground = new THREE.Mesh(track(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2)), groundMat);
  ground.position.set(center.x, 0, center.z); ground.receiveShadow = true; scene.add(ground);

  const lakeMat = track(new THREE.MeshLambertMaterial({ color: C.water.clone().multiplyScalar(1.6) }));
  const lake = new THREE.Mesh(track(buildLake(city)), lakeMat); lake.position.y = 0.1; lake.receiveShadow = true; scene.add(lake);

  const roads = buildRoads(city, streets);
  const roadMesh = new THREE.Mesh(track(roads.geometry), track(new THREE.MeshLambertMaterial({ vertexColors: true })));
  roadMesh.receiveShadow = true; scene.add(roadMesh);

  // bridge rails
  const railMat = track(new THREE.MeshLambertMaterial({ color: 0x6a7686 }));

  // Congress Avenue bridge bats: a stream rises off the bridge at dusk and night and drifts east
  const BATS = 260;
  const batTex = (() => { const c = document.createElement('canvas'); c.width = 64; c.height = 32; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(32, 12); g.quadraticCurveTo(20, 0, 2, 6); g.quadraticCurveTo(10, 12, 8, 20); g.quadraticCurveTo(20, 14, 32, 24);
    g.quadraticCurveTo(44, 14, 56, 20); g.quadraticCurveTo(54, 12, 62, 6); g.quadraticCurveTo(44, 0, 32, 12); g.fill(); return new THREE.CanvasTexture(c); })();
  const batGeo = new THREE.BufferGeometry(); batGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(BATS * 3), 3));
  const batMat = new THREE.PointsMaterial({ map: batTex, size: 60, sizeAttenuation: true, transparent: true, opacity: 0, depthWrite: false, alphaTest: 0.2, color: 0x1a1230 });
  const bats = new THREE.Points(batGeo, batMat); bats.frustumCulled = false; bats.renderOrder = 4; scene.add(bats);
  const batSeed = Array.from({ length: BATS }, (_, i) => [Math.random(), (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, 0.6 + Math.random() * 0.8]);
  const bl = roads.bridge.north - roads.bridge.south;
  for (const s of [-1, 1]) {
    const rail = new THREE.Mesh(track(new THREE.BoxGeometry(1.4, 2.4, bl)), railMat);
    rail.position.set(roads.bridge.x + s * 15.5, 2.0, -(roads.bridge.south + bl / 2)); rail.castShadow = true; scene.add(rail);
  }

  const capitol = buildCapitol(city);
  let lawn = null;
  if (capitol) {
    scene.add(capitol.group);
    const [a, b, c, d] = capitol.bbox, m = 70;
    lawn = new THREE.Mesh(track(new THREE.PlaneGeometry(c - a + m * 2, d - b + m * 2).rotateX(-Math.PI / 2)), track(new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.04, 0.12, 0.06) })));
    lawn.position.set((a + c) / 2, 0.12, -(b + d) / 2); lawn.receiveShadow = true; scene.add(lawn);
  }

  // ---- shared glow geometry/textures ----
  const radialTex = track(glowTexture('radial')), beamTex = track(glowTexture('beam'));
  const flatPlane = track(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const ringGeo = track(new THREE.RingGeometry(0.86, 1, 64).rotateX(-Math.PI / 2));
  const additive = (o) => new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, ...o });

  // night street glows at intersections
  const nodeCount = COLS * ROWS;
  const glowMat = track(additive({ map: radialTex, color: 0xffb25e, opacity: 0 }));
  const nodeGlow = new THREE.InstancedMesh(flatPlane, glowMat, nodeCount);
  const lampPts = [];
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(), tmpC = new THREE.Color();
  for (let id = 0; id < nodeCount; id++) {
    const w = layout.nodeToWorld(id);
    tmpM.compose(new THREE.Vector3(w.x, 0.6, -w.y), tmpQ.identity(), tmpS.set(95, 1, 95)); nodeGlow.setMatrixAt(id, tmpM);
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) lampPts.push(w.x + sx * 20, 9, -(w.y + sy * 20));
  }
  nodeGlow.frustumCulled = false; scene.add(nodeGlow);
  const lampGeo = track(new THREE.BufferGeometry()); lampGeo.setAttribute('position', new THREE.Float32BufferAttribute(lampPts, 3));
  const lampMat = track(new THREE.PointsMaterial({ map: radialTex, size: 26, color: 0xffd08a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0, sizeAttenuation: true }));
  const lamps = new THREE.Points(lampGeo, lampMat); lamps.frustumCulled = false; scene.add(lamps);

  // ---- jam decals ----
  const jamMat = track(additive({ map: radialTex, depthTest: false, opacity: 1 }));
  const jamMesh = new THREE.InstancedMesh(flatPlane, jamMat, nodeCount); jamMesh.frustumCulled = false; jamMesh.renderOrder = 5;
  jamMesh.setColorAt(0, tmpC.set(0)); scene.add(jamMesh);
  const jamNow = new Float32Array(nodeCount), jamTarget = new Float32Array(nodeCount);

  // ---- cars ----
  const CAP = 400;
  const capGeo = track(new THREE.CapsuleGeometry(0.5, 1, 4, 12).rotateZ(Math.PI / 2));
  const body = new THREE.InstancedMesh(capGeo, track(new THREE.MeshBasicMaterial({ toneMapped: false })), CAP);
  body.setColorAt(0, tmpC.set(1, 1, 1)); body.frustumCulled = false; body.count = 0; scene.add(body);
  const ghost = new THREE.InstancedMesh(capGeo, track(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false, depthFunc: THREE.GreaterDepth, toneMapped: false })), CAP);
  ghost.instanceMatrix = body.instanceMatrix; ghost.instanceColor = body.instanceColor; ghost.frustumCulled = false; ghost.count = 0; ghost.renderOrder = 6; scene.add(ghost);
  const lampMesh = new THREE.InstancedMesh(track(new THREE.SphereGeometry(1, 6, 4)), track(new THREE.MeshBasicMaterial({ toneMapped: false })), CAP * 4);
  lampMesh.setColorAt(0, tmpC.set(1, 1, 1)); lampMesh.frustumCulled = false; lampMesh.count = 0; lampMesh.renderOrder = 7; scene.add(lampMesh);
  const coneGeo = track(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0));
  const cones = new THREE.InstancedMesh(coneGeo, track(additive({ map: beamTex, opacity: 1 })), CAP);
  cones.setColorAt(0, tmpC.set(0)); cones.frustumCulled = false; cones.count = 0; scene.add(cones);
  const beaconGeo = track(new THREE.CylinderGeometry(1, 1.6, 1, 10, 1, false).translate(0, 0.5, 0));
  const beacons = new THREE.InstancedMesh(beaconGeo, track(additive({ color: C.stuck, opacity: 0.85, depthTest: false })), 128);
  beacons.frustumCulled = false; beacons.count = 0; beacons.renderOrder = 12; scene.add(beacons);
  const pings = new THREE.InstancedMesh(ringGeo, track(additive({ depthTest: false, opacity: 1 })), 128);
  pings.setColorAt(0, tmpC.set(0)); pings.frustumCulled = false; pings.count = 0; pings.renderOrder = 11; scene.add(pings);
  const heading = new Map(), lastStatus = new Map(), tags = new Map();
  const white = new THREE.Color(1, 1, 1), red = new THREE.Color(1, 0.08, 0.05), amber = C.stuck;

  // ---- sky / lighting ----
  let sky = skyState(timeMode), skyAt = 0;
  function applySky() {
    sky = skyState(timeMode); skyAt = performance.now();
    const { lum, night, warm, alt } = sky;
    const horizon = mix3(mix3([0.025, 0.04, 0.075], [0.62, 0.74, 0.88], lum), [0.95, 0.5, 0.25], warm * 0.75);
    scene.fog.color.setRGB(...horizon); scene.background = scene.fog.color;
    hemi.color.setRGB(...mix3([0.3, 0.38, 0.65], [0.85, 0.92, 1], lum));
    hemi.groundColor.setRGB(...mix3([0.1, 0.12, 0.2], [0.4, 0.38, 0.35], lum));
    hemi.intensity = 0.55 + 0.55 * lum;
    const sunK = clamp((alt + 3) / 28, 0, 1);
    sun.intensity = 1.55 * sunK; sun.color.setRGB(...mix3([1, 0.97, 0.9], [1, 0.62, 0.32], warm));
    const el = sky.sunElev * D2R, az = 215 * D2R, R = 2500;
    sun.position.set(center.x + Math.sin(az) * Math.cos(el) * R, Math.sin(el) * R, center.z - Math.cos(az) * Math.cos(el) * R);
    sun.target.position.copy(center);
    const e = span * 0.62; Object.assign(sun.shadow.camera, { left: -e, right: e, top: e, bottom: -e, near: 100, far: R * 2.2 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.castShadow = sunK > 0.1;
    moon.intensity = 0.1 + 0.4 * night;
    bMat.emissiveIntensity = night * 0.8;
    if (capitol) capitol.stone.emissiveIntensity = night * 0.3;
    groundMat.color.setRGB(...mix3([0.08, 0.095, 0.12], [0.2, 0.22, 0.25], lum));
    glowMat.opacity = night * 0.42; lampMat.opacity = night * 0.9;
    glowMat.visible = lampMat.visible = night > 0.03;
    renderer.shadowMap.needsUpdate = true;
  }

  // ---- camera ----
  const EL = 54 * D2R;
  let dist = 2000, W = 1, H = 1, shakeUntil = 0, shakeAmp = 0;
  const place = (d, az = 0, jx = 0, jy = 0) => {
    camera.position.set(center.x + Math.sin(az) * Math.cos(EL) * d + jx, Math.sin(EL) * d + jy, center.z + Math.cos(az) * Math.cos(EL) * d);
    camera.lookAt(center.x + jx, 0, center.z);
    camera.updateMatrixWorld(true);
  };
  function fit() {
    const pad = 80, pts = [
      [gx0 - pad, 0, -(gy0 - 110)], [gx1 + pad, 0, -(gy0 - 110)],
      [gx0 - pad, 110, -(gy1 + 190)], [gx1 + pad, 110, -(gy1 + 190)],
    ].map((p) => new THREE.Vector3(...p));
    let lo = 200, hi = 12000;
    const v = new THREE.Vector3();
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      camera.near = mid * 0.05; camera.far = mid * 8; camera.updateProjectionMatrix(); place(mid);
      const ok = pts.every((p) => { v.copy(p).project(camera); return Math.abs(v.x) < 0.94 && v.y > -0.92 && v.y < 0.86; });
      ok ? (hi = mid) : (lo = mid);
    }
    dist = hi;
    camera.near = dist * 0.05; camera.far = dist * 8; camera.updateProjectionMatrix();
    scene.fog.near = dist * 1.25; scene.fog.far = dist * 3.2;
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    W = w; H = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    fit();
  }

  // ---- effects ----
  const fx = [];
  const fxLabels = new Set();
  function ringFx(w, r1, color, dur, { delay = 0, depth = false, op = 0.9 } = {}) {
    const mat = additive({ color, opacity: 0, depthTest: depth });
    const m = new THREE.Mesh(ringGeo, mat); m.position.set(w.x, 1.2, -w.y); m.renderOrder = 20; m.visible = false; scene.add(m);
    fx.push({ m, mat, t0: performance.now() + delay, dur, upd(p) { const k = reduced ? 0.6 : easeOut(p); m.scale.set(r1 * k + 1, 1, r1 * k + 1); mat.opacity = (1 - p) * op; } });
  }
  function flashFx(w, r, color, dur, delay = 0, op = 0.8) {
    const mat = additive({ map: radialTex, color, opacity: 0, depthTest: false });
    const m = new THREE.Mesh(flatPlane, mat); m.position.set(w.x, 1.3, -w.y); m.scale.set(r * 2, 1, r * 2); m.renderOrder = 19; m.visible = false; scene.add(m);
    fx.push({ m, mat, t0: performance.now() + delay, dur, upd(p) { mat.opacity = (1 - p) ** 1.5 * op; } });
  }
  function barFx(a, b, color, dur, delay) {
    const mat = additive({ map: beamTex, color, opacity: 0, depthTest: false });
    const m = new THREE.Mesh(coneGeo, mat); m.renderOrder = 21; m.visible = false; scene.add(m);
    const ang = Math.atan2(b.y - a.y, b.x - a.x), len = Math.hypot(b.x - a.x, b.y - a.y);
    m.rotation.y = ang; m.scale.set(110, 1, 26);
    fx.push({ m, mat, t0: performance.now() + delay, dur, upd(p) {
      const k = easeOut(p), x = lerp(a.x, b.x, k), y = lerp(a.y, b.y, k);
      m.position.set(x - Math.cos(ang) * 95 * 0, 1.4, -y); m.scale.x = 60 + len * 0.5 * (1 - p); mat.opacity = Math.sin(Math.PI * p) * 1.2;
      m.position.x = x - Math.cos(ang) * 60; m.position.z = -(y - Math.sin(ang) * 60);
    } });
  }
  function labelFx(w, text, color, dur = 2200) {
    const d = document.createElement('div'); d.className = 'fxlabel mono'; d.textContent = text; d.style.color = color;
    labelsEl.append(d);
    const item = { d, w, t0: performance.now(), dur };
    fxLabels.add(item);
  }
  const cssOf = (c) => `#${c.getHexString(THREE.SRGBColorSpace)}`;
  function shake(ms, amp) { if (reduced) return; shakeUntil = performance.now() + ms; shakeAmp = amp; shakeMs = ms; }
  let shakeMs = 450;

  function addEffect(kind, nodeId, o = {}) {
    const w = layout.nodeToWorld(nodeId);
    if (kind === 'fix') {
      ringFx(w, 110, C.fix, 1400, { depth: false }); ringFx(w, 65, C.fix, 1000, { delay: 150 }); flashFx(w, 70, C.fix, 800);
      if (o.text) labelFx(w, o.text, cssOf(C.fix));
    } else if (kind === 'worse') {
      flashFx(w, 90, C.worse, 700); ringFx(w, 100, C.worse, 800); ringFx(w, 60, C.worse, 600, { delay: 120 });
      shake(450, 1);
      if (o.text) labelFx(w, o.text, cssOf(C.worse));
    } else if (kind === 'cascade') {
      flashFx(w, 170, C.cascade, 1000, 0, 1); ringFx(w, 300, C.cascade, 1200, { depth: false, op: 1 }); ringFx(w, 200, C.cascade, 1000, { delay: 120 });
      const ox = nodeId % COLS, oy = Math.floor(nodeId / COLS), R = 3;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const d = Math.abs(dx) + Math.abs(dy), nx = ox + dx, ny = oy + dy;
        if (!d || d > R || nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const q = layout.gridToWorld(nx, ny), delay = reduced ? 0 : d * 260;
        ringFx(q, 120 - d * 15, C.cascade, 800, { delay, depth: false }); flashFx(q, 75, C.cascade, 700, delay, 0.7);
        for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { // outward along the street
          const mx = nx + sx, my = ny + sy;
          if (mx < 0 || my < 0 || mx >= COLS || my >= ROWS || Math.abs(mx - ox) + Math.abs(my - oy) <= d) continue;
          if (d < R) barFx(q, layout.gridToWorld(mx, my), C.cascade, 280, reduced ? 0 : delay);
        }
      }
      for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const mx = ox + sx, my = oy + sy; if (mx >= 0 && my >= 0 && mx < COLS && my < ROWS) barFx(w, layout.gridToWorld(mx, my), C.cascade, 280, 0); }
      shake(650, 2);
      labelFx(w, o.text || 'CASCADE', cssOf(C.cascade), 2600);
    } else if (kind === 'stuck') {
      ringFx(w, 90, C.stuck, 1000); ringFx(w, 90, C.stuck, 1000, { delay: 350 });
      labelFx(w, '!', cssOf(C.stuck), 1400);
    }
  }

  // ---- per-frame ----
  const proj = new THREE.Vector3();
  const screen = (x, y, h) => { proj.set(x, h, -y).project(camera); return [(proj.x * 0.5 + 0.5) * W, (-proj.y * 0.5 + 0.5) * H, proj.z < 1]; };
  const streetTags = [];
  for (const s of streets) if (s.major) {
    const ns = s.axis === 'x';
    const d = document.createElement('div'); d.className = ns ? 'tag tag-ns mono' : 'tag mono'; d.textContent = s.name; labelsEl.append(d);
    const x = ns ? city.cols[s.idx] : gx0 - 70, y = ns ? gy1 + 25 : city.rows[s.idx];
    // north-south names run vertically, bottom-anchored just past the north end of their street
    streetTags.push({ d, x, y, h: 0, anchor: ns ? 'translate(-50%, -100%) rotate(180deg)' : 'translate(-50%, -50%)' });
  }
  if (hq) {
    const d = document.createElement('div'); d.className = 'tag hq-tag mono'; d.textContent = 'HQ · 800 BRAZOS'; labelsEl.append(d);
    streetTags.push({ d, x: hq.center[0], y: hq.center[1], h: hq.h + 66 });
  }
  for (const [text, x, y] of [['LADY BIRD LAKE', (gx0 + gx1) / 2 - 300, gy0 - 120], ['CONGRESS AVE BRIDGE', gx0 + (gx1 - gx0) * 0.5 + 170, gy0 - 100], ['TEXAS STATE CAPITOL', capitol ? capitol.center[0] : city.cols[8], capitol ? capitol.bbox[3] + 70 : gy1 + 250]]) {
    const d = document.createElement('div'); d.className = 'tag mono'; d.textContent = text; labelsEl.append(d); streetTags.push({ d, x, y, h: 0 });
  }

  let lastFrame = performance.now();
  const rampAt = (l) => { // l 0..5 -> color + alpha
    const i = clamp(Math.floor(l), 0, 4), f = l - i, a = i === 0 ? { c: ramp[0].c, a: 0 } : ramp[i - 1], b = ramp[i];
    return [tmpC.copy(a.c).lerp(b.c, f), lerp(a.a, b.a, f)];
  };
  const lampSpot = [[8.8, -2.8], [8.8, 2.8], [-8.8, -2.8], [-8.8, 2.8]]; // fl, fr, rl, rr (forward, lateral)

  function frame(now, cars) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
    if (now - skyAt > 5000) applySky();
    const night = sky.night, lampsOn = night > 0.12;

    // bats: visible from dusk on; dark silhouettes against a dusk sky, pale against night
    const batK = reduced ? 0 : clamp(Math.max(sky.warm, night) * 1.4, 0, 1);
    batMat.opacity = batK * 0.95; bats.visible = batK > 0.02;
    if (bats.visible) {
      batMat.color.setRGB(0.78, 0.74, 1);
      const a = batGeo.attributes.position.array, bx = roads.bridge.x, bz = -(roads.bridge.south + (roads.bridge.north - roads.bridge.south) / 2);
      for (let i = 0; i < BATS; i++) {
        const [ph, ox, oz, sp] = batSeed[i];
        const t = (now / 1000 * 0.045 * sp + ph) % 1;               // 0 = leaving the bridge, 1 = gone east
        const flap = Math.sin(now / 90 + i) * 2;
        a[i * 3] = bx + t * 700 + ox * (20 + t * 120) + Math.sin(t * 9 + i) * 25;
        a[i * 3 + 1] = 10 + t * 320 + flap + oz * 18 * t;
        a[i * 3 + 2] = bz + oz * (14 + t * 120) - t * 140;
      }
      batGeo.attributes.position.needsUpdate = true;
    }

    // HQ searchlights at night
    for (const l of searchlights) {
      l.m.material.opacity = reduced ? night * 0.05 : night * 0.09;
      l.m.visible = night > 0.15;
      const ang = now / 2600 + l.phase;
      l.m.rotation.set(Math.cos(ang) * 0.42, 0, Math.sin(ang) * 0.42);
    }

    // camera (slow drift, shake)
    const az = reduced ? 0 : Math.sin(now / 41000) * 2.5 * D2R;
    let jx = 0, jy = 0;
    if (now < shakeUntil) { const k = ((shakeUntil - now) / shakeMs) * shakeAmp * dist * 0.0035; jx = (Math.random() - 0.5) * k; jy = (Math.random() - 0.5) * k; }
    place(dist, az, jx, jy);

    // jam decals
    for (let id = 0; id < nodeCount; id++) {
      jamNow[id] += (jamTarget[id] - jamNow[id]) * Math.min(1, dt * 2.5);
      const l = jamNow[id], w = layout.nodeToWorld(id);
      if (l < 0.03) { tmpM.makeScale(0, 0, 0); jamMesh.setMatrixAt(id, tmpM); continue; }
      const pulse = l >= 3 && !reduced ? 0.88 + 0.12 * Math.sin(now / 350 + id) : 1;
      const r = (55 + 20 * l) * pulse;
      tmpM.compose(tmpP.set(w.x, 0.8, -w.y), tmpQ.identity(), tmpS.set(r * 2, 1, r * 2)); jamMesh.setMatrixAt(id, tmpM);
      const [c, a] = rampAt(Math.min(5, l)); jamMesh.setColorAt(id, c.multiplyScalar(Math.min(1.2, a * 1.9 * pulse)));
    }
    jamMesh.instanceMatrix.needsUpdate = true; jamMesh.instanceColor.needsUpdate = true;

    // cars
    let n = 0, nl = 0, nb = 0, nc = 0;
    const blink = reduced ? 1 : (Math.floor(now / 200) % 2);
    const seen = new Set();
    for (const car of cars) {
      if (n >= CAP) break;
      seen.add(car.id);
      let h = heading.get(car.id) ?? car.heading;
      let dh = car.heading - h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); h += dh * Math.min(1, dt * 9); heading.set(car.id, h);
      const g = layout.gridToWorld(car.x, car.y), fx_ = Math.cos(h), fy_ = Math.sin(h), rx = Math.sin(h), ry = -Math.cos(h);
      const px = g.x + rx * 2.6, py = g.y + ry * 2.6;
      const st = car.status;
      if (st === 'recovering' && lastStatus.get(car.id) !== 'recovering') ringFx({ x: px, y: py }, 85, C.recovering, 2000, { depth: false });
      lastStatus.set(car.id, st);
      tmpQ.setFromAxisAngle(UP, h);
      tmpM.compose(tmpP.set(px, CAR.sy / 2 + 0.5, -py), tmpQ, tmpS.set(CAR.sx, CAR.sy, CAR.sz)); body.setMatrixAt(n, tmpM);
      tmpC.copy(C[st] ?? C.driving); if (st === 'jammed') tmpC.multiplyScalar(0.45);
      body.setColorAt(n, tmpC);
      // lamps
      const hazard = st === 'stuck' ? blink : 0;
      for (let k = 0; k < 4; k++) {
        const [lf, ll] = lampSpot[k], front = k < 2;
        const lx = px + fx_ * lf + rx * ll, ly = py + fy_ * lf + ry * ll;
        let s = 1, col = white;
        if (st === 'stuck') { col = amber; s = hazard ? 2.4 : 0.0; }
        else if (front) { col = white; s = st === 'jammed' ? 0.7 : 0.9 + 1.7 * night; if (st === 'jammed') s *= 0.6; }
        else { col = red; s = st === 'jammed' ? 2.6 : 1.1 + 0.5 * night; }
        tmpM.compose(tmpP.set(lx, 3, -ly), tmpQ.identity(), tmpS.set(s, s, s)); lampMesh.setMatrixAt(nl, tmpM);
        lampMesh.setColorAt(nl, col); nl++;
      }
      // headlight cone
      if (lampsOn) {
        const k = night * (st === 'jammed' ? 0.3 : st === 'stuck' ? 0.5 : 1);
        tmpM.compose(tmpP.set(px + fx_ * 9, 0.7, -(py + fy_ * 9)), tmpQ, tmpS.set(85, 1, 46)); cones.setMatrixAt(nc, tmpM);
        cones.setColorAt(nc, tmpC.set(1, 0.96, 0.85).multiplyScalar(k * 0.85)); nc++;
      }
      // stuck overlays
      if (st === 'stuck' && nb < 128) {
        const pulse = reduced ? 1 : 0.85 + 0.15 * Math.sin(now / 240);
        tmpM.compose(tmpP.set(px, 0, -py), tmpQ.identity(), tmpS.set(5, BEACON_H * pulse, 5)); beacons.setMatrixAt(nb, tmpM);
        const ph = reduced ? 0.5 : (now % 1200) / 1200;
        tmpM.compose(tmpP.set(px, 1.5, -py), tmpQ.identity(), tmpS.set(25 + ph * 80, 1, 25 + ph * 80)); pings.setMatrixAt(nb, tmpM);
        pings.setColorAt(nb, tmpC.copy(C.stuck).multiplyScalar(1 - ph));
        nb++;
        let tag = tags.get(car.id);
        if (!tag) { tag = document.createElement('div'); tag.className = 'tag stuck-tag mono'; tag.textContent = car.name ?? ''; labelsEl.append(tag); tags.set(car.id, tag); }
        const [sx, sy, vis] = screen(px, py, BEACON_H + 8);
        tag.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`; tag.style.display = vis ? '' : 'none'; tag.dataset.on = '1';
      }
      n++;
    }
    for (const [id, tag] of tags) if (!seen.has(id) || tag.dataset.on !== '1') { tag.remove(); tags.delete(id); } else tag.dataset.on = '';
    body.count = ghost.count = n; lampMesh.count = nl; cones.count = nc; beacons.count = pings.count = nb;
    body.instanceMatrix.needsUpdate = true; if (body.instanceColor) body.instanceColor.needsUpdate = true;
    lampMesh.instanceMatrix.needsUpdate = true; lampMesh.instanceColor.needsUpdate = true;
    cones.instanceMatrix.needsUpdate = true; if (cones.instanceColor) cones.instanceColor.needsUpdate = true; cones.visible = nc > 0;
    beacons.instanceMatrix.needsUpdate = true; pings.instanceMatrix.needsUpdate = true; if (pings.instanceColor) pings.instanceColor.needsUpdate = true;

    // effects
    for (let i = fx.length - 1; i >= 0; i--) {
      const e = fx[i], p = (now - e.t0) / e.dur;
      if (p >= 1) { scene.remove(e.m); e.mat.dispose(); fx.splice(i, 1); continue; }
      if (p < 0) continue;
      e.m.visible = true; e.upd(p);
    }
    for (const it of fxLabels) {
      const p = (now - it.t0) / it.dur;
      if (p >= 1) { it.d.remove(); fxLabels.delete(it); continue; }
      const [sx, sy, vis] = screen(it.w.x, it.w.y, 35 + (reduced ? 0 : easeOut(p) * 90));
      it.d.style.transform = `translate(${clamp(sx, 40, W - 40).toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
      it.d.style.opacity = vis ? (p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3) : 0;
    }
    for (const t of streetTags) {
      const [sx, sy, vis] = screen(t.x, t.y, t.h || 0);
      t.d.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) ${t.anchor || 'translate(-50%, -50%)'}`; t.d.style.display = vis ? '' : 'none';
    }
    renderer.render(scene, camera);
  }

  const ray = new THREE.Raycaster(), plane = new THREE.Plane(UP, 0), hitP = new THREE.Vector3(), ndc = new THREE.Vector2();
  function hit(cx, cy, cars) { // client coords -> {car} | {node} | null
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(plane, hitP)) return null;
    const x = hitP.x, y = -hitP.z;
    let best = null, bd = 25;
    for (const c of cars) { const g = layout.gridToWorld(c.x, c.y), d = Math.hypot(g.x - x, g.y - y); if (d < bd) { bd = d; best = { car: c.id }; } }
    if (best) return best;
    const nn = layout.nearestNode(x, y);
    return nn.dist < 90 ? { node: nn.id } : null;
  }

  function setJam(list, instant = false) {
    jamTarget.fill(0); for (const [id, j] of list) jamTarget[id] = j;
    if (instant) jamNow.set(jamTarget);
  }

  function dispose() {
    for (const e of fx) e.mat.dispose();
    for (const o of disposables) o.dispose?.();
    for (const t of tags.values()) t.remove();
    for (const it of fxLabels) it.d.remove();
    for (const t of streetTags) t.d.remove();
    [body, ghost, lampMesh, cones, beacons, pings, jamMesh, nodeGlow].forEach((m) => m.dispose?.());
    renderer.dispose(); renderer.forceContextLoss();
  }

  applySky(); resize();
  return { resize, frame, addEffect, setJam, hit, dispose, get sky() { return sky; } };
}
