// The landing page's background: one circuit board carrying a TinyML device, a
// phone and a server, wired together. The camera moves between them as the
// page scrolls past each [data-stop] element, in page order:
// overview, device, phone, server, overview.
//
// three.js comes from a CDN at a pinned version. If it cannot load, or the
// browser has no WebGL, the page keeps its plain blue background.
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

const canvas = document.getElementById('scene');
const holder = canvas?.parentElement;
const stops = [...document.querySelectorAll('[data-stop]')];
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// World layout, in board units. x runs left to right, z toward the viewer.
const BOARD = { w: 56, d: 28 };
const DEVICE = { x: -10, z: 1 };
const PHONE = { x: 0, z: -0.3 };
const SERVER = { x: 10, z: 0.6 };

// Camera stops: position, look-at point, and how far the picture is pushed
// off-centre (as a share of the viewport) to leave room for the text.
const WIDE = [
  { p: [-3.6, 12.8, 30.5], t: [0, 0.6, 0], o: [0, -0.285] },
  { p: [-14.2, 6.4, 9.6], t: [-10, 0.5, 1], o: [0.22, 0] },
  { p: [3.2, 5.6, 13.6], t: [0, 2, -0.3], o: [0.22, 0] },
  { p: [5.2, 6.8, 14.6], t: [10, 2, 0.6], o: [0.22, 0] },
  { p: [6.5, 11.5, 30], t: [0, 0.6, 0], o: [0, -0.24] },
];
const TALL = [
  { p: [-28, 13.5, 17], t: [-1, 0, 0.4], o: [0, -0.31] },
  { p: [-14.5, 8, 12], t: [-10, 0.5, 1], o: [0, 0.2] },
  { p: [3, 6.4, 15.5], t: [0, 2, -0.3], o: [0, 0.2] },
  { p: [5, 8, 17.5], t: [10, 2, 0.6], o: [0, 0.16] },
  { p: [27, 14, 17], t: [1, 0, 0.4], o: [0, -0.3] },
];

const BLUE = {
  sky: 0x06183a, mask: '#0a2759', copper: '#18469a', trace: 0x8fc0ff, glow: 0x2f7bea,
  gold: 0xe9c46a, out: 0xffd27a, back: 0xcfe8ff,
};

// A small seeded random source, so the board looks the same on every visit.
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (v) => v * v * (3 - 2 * v);
const mix = (a, b, t) => a + (b - a) * t;

async function start() {
  if (!canvas || !stops.length) return;
  let THREE;
  let renderer;
  try {
    THREE = await import(THREE_URL);
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch {
    return; // no network or no WebGL: the CSS background stays
  }
  try { await document.fonts.load('500 60px "JetBrains Mono"'); } catch { /* the silkscreen falls back to monospace */ }

  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BLUE.sky);
  scene.fog = new THREE.Fog(BLUE.sky, 26, 64);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);

  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x0a2050, 1.05));
  const sun = new THREE.DirectionalLight(0xffffff, 2.1);
  sun.position.set(-9, 22, 13);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 14, bottom: -14, near: 1, far: 60 });
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 5;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x5aa0ff, 1.4);
  rim.position.set(14, 8, -16);
  scene.add(rim);

  const solid = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1, ...extra });
  const metal = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.9, ...extra });
  const lit = (color) => new THREE.MeshBasicMaterial({ color });
  const M = {
    gold: metal(BLUE.gold, { roughness: 0.35 }),
    steel: metal(0xc6d2e6),
    chip: solid(0x0b1226, { roughness: 0.4 }),
    trace: solid(BLUE.trace, { emissive: BLUE.glow, emissiveIntensity: 0.55, metalness: 0.4, roughness: 0.35 }),
  };
  const box = (w, h, d, material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  };
  const cylinder = (r, h, material, x = 0, y = 0, z = 0, sides = 20) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, sides), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  };
  const painted = (width, height, draw) => {
    const sheet = document.createElement('canvas');
    sheet.width = width;
    sheet.height = height;
    draw(sheet.getContext('2d'), width, height);
    const texture = new THREE.CanvasTexture(sheet);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return texture;
  };
  const roundedRect = (w, h, r) => {
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2 + r, -h / 2);
    shape.lineTo(w / 2 - r, -h / 2);
    shape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
    shape.lineTo(w / 2, h / 2 - r);
    shape.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
    shape.lineTo(-w / 2 + r, h / 2);
    shape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
    shape.lineTo(-w / 2, -h / 2 + r);
    shape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
    return shape;
  };

  // Copper runs: straight stretches joined by 45 degree bends, ending in a via.
  // `shifts` repeats each run, so a tile can carry runs across its own edges.
  const copper = (g, random, count, w, d, at, shifts) => {
    g.lineCap = g.lineJoin = 'round';
    for (let run = 0; run < count; run++) {
      let x = Math.round((random() - 0.5) * w * 2) / 2;
      let z = Math.round((random() - 0.5) * d * 2) / 2;
      let heading = Math.floor(random() * 8);
      const lanes = random() < 0.25 ? 3 : 1;
      const alpha = 0.5 + random() * 0.35;
      const points = [[x, z]];
      for (let leg = 0, legs = 2 + Math.floor(random() * 4); leg < legs; leg++) {
        const length = 1 + Math.floor(random() * 5);
        x += Math.round(Math.cos(heading * Math.PI / 4)) * length;
        z += Math.round(Math.sin(heading * Math.PI / 4)) * length;
        points.push([x, z]);
        heading = (heading + (random() < 0.5 ? 1 : 7)) % 8;
      }
      for (const [sx, sz] of shifts) {
        for (let lane = 0; lane < lanes; lane++) {
          g.strokeStyle = BLUE.copper;
          g.globalAlpha = alpha;
          g.lineWidth = 7;
          g.beginPath();
          points.forEach(([px, pz], i) => {
            const [cx, cy] = at(px + sx + lane * 0.3, pz + sz + lane * 0.3);
            if (i) g.lineTo(cx, cy); else g.moveTo(cx, cy);
          });
          g.stroke();
        }
        g.globalAlpha = 1;
        for (const [px, pz] of [points[0], points[points.length - 1]]) {
          const [cx, cy] = at(px + sx, pz + sz);
          g.fillStyle = '#b89a55';
          g.beginPath(); g.arc(cx, cy, 12, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#061c45';
          g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
        }
      }
    }
  };

  // ---- The board: solder mask, faint copper under it, white silkscreen ----
  const PX = 4096 / BOARD.w; // texture pixels per board unit
  const boardTexture = painted(4096, 2048, (g, W, H) => {
    const at = (x, z) => [(x + BOARD.w / 2) * PX, (z + BOARD.d / 2) * PX];
    const random = seeded(7);
    g.fillStyle = BLUE.mask;
    g.fillRect(0, 0, W, H);
    copper(g, random, 260, BOARD.w, BOARD.d, at, [[0, 0]]);
    // Silkscreen: an outline and a name by each part, and the two links.
    g.lineJoin = 'miter';
    const ink = 'rgba(232, 241, 255, 0.92)';
    const outline = (x, z, w, d) => {
      const [cx, cy] = at(x - w / 2, z - d / 2);
      g.strokeStyle = ink;
      g.lineWidth = 5;
      g.setLineDash([26, 14]);
      g.strokeRect(cx, cy, w * PX, d * PX);
      g.setLineDash([]);
    };
    const print = (text, x, z, size = 58) => {
      const [cx, cy] = at(x, z);
      g.font = `500 ${size}px "JetBrains Mono", ui-monospace, monospace`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const width = g.measureText(text).width + 36;
      g.fillStyle = BLUE.mask;
      g.fillRect(cx - width / 2, cy - size * 0.62, width, size * 1.24);
      g.fillStyle = ink;
      g.fillText(text, cx, cy);
    };
    outline(DEVICE.x, DEVICE.z, 4.4, 7.4);
    outline(PHONE.x, PHONE.z + 0.2, 5.2, 3.6);
    outline(SERVER.x, SERVER.z, 5.4, 5);
    print('DEVICE', DEVICE.x, DEVICE.z + 4.5);
    print('PHONE', PHONE.x, PHONE.z + 2.8);
    print('SERVER', SERVER.x, SERVER.z + 3.3);
    print('BLUETOOTH LE', -5.2, 1.9, 40);
    print('HTTPS', 5.2, 1.7, 40);
    print('TINYFED R1', -16.5, 6.2, 40);
    print('U1', DEVICE.x - 3, DEVICE.z - 3.2, 36);
    print('J2', PHONE.x - 3.3, PHONE.z - 1.2, 36);
    print('U3', SERVER.x + 3.4, SERVER.z - 2, 36);
  });
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(BOARD.w, BOARD.d),
    new THREE.MeshStandardMaterial({ map: boardTexture, roughness: 0.5, metalness: 0.25 }),
  );
  board.rotation.x = -Math.PI / 2;
  board.receiveShadow = true;
  scene.add(board);

  // The same board carries on to the horizon: one square of copper, repeated.
  const TILE = 14;
  const tile = painted(1024, 1024, (g, W) => {
    g.fillStyle = BLUE.mask;
    g.fillRect(0, 0, W, W);
    const shifts = [-TILE, 0, TILE].flatMap((sx) => [-TILE, 0, TILE].map((sz) => [sx, sz]));
    copper(g, seeded(3), 64, TILE, TILE, (x, z) => [(x + TILE / 2) * PX, (z + TILE / 2) * PX], shifts);
  });
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.repeat.set(280 / TILE, 280 / TILE);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(280, 280), new THREE.MeshStandardMaterial({ map: tile, roughness: 0.5, metalness: 0.25 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.012;
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- The wiring between the three parts, and what travels along it ----
  const lanes = [];
  const wire = (points, forward) => {
    const lengths = [];
    points.forEach(([x, z], i) => {
      scene.add(cylinder(0.1, 0.035, M.trace, x, 0.02, z, 12));
      if (!i) return;
      const [px, pz] = points[i - 1];
      const length = Math.hypot(x - px, z - pz);
      const segment = box(length, 0.03, 0.13, M.trace, (x + px) / 2, 0.02, (z + pz) / 2);
      segment.rotation.y = -Math.atan2(z - pz, x - px);
      segment.castShadow = false;
      scene.add(segment);
      lengths.push(length);
    });
    for (const [x, z] of [points[0], points[points.length - 1]]) {
      scene.add(cylinder(0.2, 0.05, M.gold, x, 0.03, z, 20));
    }
    lanes.push({ points, lengths, total: lengths.reduce((a, b) => a + b, 0), forward });
  };
  for (let i = 0; i < 3; i++) { // Bluetooth: two lanes of events out, one lane of models back
    const z = DEVICE.z - 0.6 + i * 0.4;
    const bend = -6.6 + i * 0.166;
    wire([[DEVICE.x + 1.35, z], [bend, z], [bend + 1.6, z - 1.6], [PHONE.x - 2.1, z - 1.6]], i < 2);
  }
  for (let i = 0; i < 4; i++) { // HTTPS: two lanes of weights out, two of models back
    const z = PHONE.z - 0.9 + i * 0.4;
    const bend = 4.4 - i * 0.166;
    wire([[PHONE.x + 2.1, z], [bend, z], [bend + 1.3, z + 1.3], [SERVER.x - 2.2, z + 1.3]], i < 2);
  }
  const halo = painted(64, 64, (g) => {
    const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    fade.addColorStop(0, 'rgba(255,255,255,1)');
    fade.addColorStop(0.3, 'rgba(255,255,255,.45)');
    fade.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = fade;
    g.fillRect(0, 0, 64, 64);
  });
  const packets = [];
  lanes.forEach((lane, index) => {
    const color = lane.forward ? BLUE.out : BLUE.back;
    const count = Math.max(1, Math.round(lane.total / 5));
    for (let k = 0; k < count; k++) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.085, 12, 8), lit(color));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: halo, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      glow.scale.setScalar(0.9);
      dot.add(glow);
      scene.add(dot);
      packets.push({ dot, lane, offset: (k + ((index * 0.37) % 1)) / count });
    }
  });
  const place = ({ dot, lane, offset }, time) => {
    const travelled = (time * 0.11 + offset) % 1;
    let along = (lane.forward ? travelled : 1 - travelled) * lane.total;
    let i = 0;
    while (i < lane.lengths.length - 1 && along > lane.lengths[i]) along -= lane.lengths[i++];
    const [ax, az] = lane.points[i];
    const [bx, bz] = lane.points[i + 1];
    const t = along / lane.lengths[i];
    dot.position.set(mix(ax, bx, t), 0.1, mix(az, bz, t));
    dot.scale.setScalar(0.4 + 0.6 * Math.sin(Math.PI * travelled) ** 0.5);
  };

  // ---- Small parts that make it a board, kept clear of the three main ones ----
  const random = seeded(21);
  const tan = solid(0xc9a877);
  for (const [x, z, turn] of [[-18, -5, 0], [-4.5, -6.5, 0.2], [5.5, -7.5, 0], [17, -4.5, 0.4], [-15, 7.5, 0], [16.5, 7, 0.1], [-21, 2, 0]]) {
    const part = new THREE.Group();
    part.add(box(1.7, 0.28, 1.7, M.chip, 0, 0.16, 0));
    part.add(box(2.1, 0.07, 1.3, M.steel, 0, 0.04, 0), box(1.3, 0.07, 2.1, M.steel, 0, 0.04, 0));
    part.position.set(x, 0, z);
    part.rotation.y = turn;
    scene.add(part);
  }
  for (const [x, z] of [[-6.5, -4.5], [7.5, -4.2], [14.5, 3.5], [-17.5, -1], [3, 6.5], [-3.5, 7.5]]) {
    scene.add(cylinder(0.5, 1, M.steel, x, 0.5, z, 24), cylinder(0.42, 0.02, M.chip, x, 1.01, z, 24));
  }
  for (let i = 0; i < 46; i++) {
    const x = (random() - 0.5) * 44;
    const z = (random() - 0.5) * 20;
    const clear = [DEVICE, PHONE, SERVER].every((part) => Math.abs(x - part.x) > 3.4 || Math.abs(z - part.z) > 4.6);
    if (!clear || (Math.abs(z) < 2.6 && Math.abs(x) < 9)) continue;
    const part = box(0.5, 0.2, 0.26, random() < 0.5 ? tan : M.chip, x, 0.1, z);
    part.rotation.y = random() < 0.5 ? 0 : Math.PI / 2;
    scene.add(part);
  }

  // A ring on the board that lights up under the part the page is talking about.
  const rings = [DEVICE, PHONE, SERVER].map((part, i) => {
    const size = [[4.4, 7.4], [5.2, 3.6], [5.4, 5]][i];
    const outer = roundedRect(size[0] + 0.5, size[1] + 0.5, 0.5);
    outer.holes.push(roundedRect(size[0] + 0.36, size[1] + 0.36, 0.44));
    const ring = new THREE.Mesh(new THREE.ShapeGeometry(outer), new THREE.MeshBasicMaterial({ color: BLUE.out, transparent: true, opacity: 0 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(part.x, 0.015, part.z + (i === 1 ? 0.2 : 0));
    scene.add(ring);
    return ring;
  });

  // ---- The device: a Nano-sized board on two rows of header pins ----
  const device = new THREE.Group();
  device.position.set(DEVICE.x, 0, DEVICE.z);
  device.add(box(2.2, 0.12, 5.6, solid(0x0c6f86, { roughness: 0.45, metalness: 0.2 }), 0, 0.62, 0));
  const pin = new THREE.CylinderGeometry(0.055, 0.055, 0.7, 8);
  const pad = new THREE.BoxGeometry(0.2, 0.03, 0.2);
  const pins = new THREE.InstancedMesh(pin, M.gold, 30);
  const pads = new THREE.InstancedMesh(pad, M.gold, 30);
  const spot = new THREE.Object3D();
  for (let i = 0; i < 30; i++) {
    const x = i < 15 ? -0.92 : 0.92;
    const z = -2.45 + (i % 15) * 0.35;
    spot.position.set(x, 0.33, z); spot.updateMatrix(); pins.setMatrixAt(i, spot.matrix);
    spot.position.set(x, 0.69, z); spot.updateMatrix(); pads.setMatrixAt(i, spot.matrix);
  }
  pins.castShadow = true;
  device.add(pins, pads);
  device.add(box(1.25, 0.3, 1.7, M.steel, 0, 0.83, -1.35));            // the radio, under its shield
  device.add(box(1.5, 0.02, 0.55, solid(0x083f52), 0, 0.69, -2.5));     // antenna keep-out
  device.add(box(0.85, 0.34, 0.8, M.steel, 0, 0.85, 2.55));             // USB socket
  device.add(box(0.62, 0.14, 0.62, M.chip, 0, 0.75, 0.35));             // the processor
  device.add(box(0.36, 0.1, 0.36, M.chip, -0.35, 0.73, 1.35));          // motion sensor
  device.add(box(0.3, 0.16, 0.3, solid(0xdfe6f2), 0.45, 0.76, 1.4));    // reset button
  const deviceLed = box(0.14, 0.08, 0.2, lit(0xffb347), 0.55, 0.72, 2.05);
  device.add(deviceLed, box(0.14, 0.08, 0.2, lit(0x6dffa8), -0.55, 0.72, 2.05));
  device.rotation.y = 0.12;
  scene.add(device);

  // ---- The phone, leaning in a dock that is soldered to the board ----
  const phone = new THREE.Group();
  phone.position.set(PHONE.x, 0, PHONE.z);
  phone.add(box(4.2, 0.5, 2.4, solid(0x1b3f86, { roughness: 0.4, metalness: 0.5 }), 0, 0.25, 0.2));
  const handset = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(2.9, 5.8, 0.42), { depth: 0.2, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 10 }),
    metal(0x101a36, { roughness: 0.3, metalness: 0.7 }),
  );
  body.castShadow = true;
  const screenTexture = painted(512, 1024, (g, W, H) => {
    const bar = (x, y, w, h, r, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
    g.fillStyle = '#071a3d';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#eaf2ff';
    g.font = '600 44px Poppins, system-ui, sans-serif';
    g.fillText('Round 12', 44, 130);
    g.font = '400 26px Inter, system-ui, sans-serif';
    g.fillStyle = '#8fb0e6';
    g.fillText('Training on this phone', 44, 176);
    bar(44, 230, W - 88, 300, 28, '#0f2d66');
    g.strokeStyle = '#ffd27a';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.beginPath();
    const wave = [0, 2, -3, 4, -2, 60, -80, 30, -12, 6, -3, 2, 0, 1, -1, 0];
    wave.forEach((v, i) => g[i ? 'lineTo' : 'moveTo'](76 + i * 24, 350 - v));
    g.stroke();
    g.fillStyle = '#eaf2ff';
    g.font = '500 28px Inter, system-ui, sans-serif';
    g.fillText('New event', 76, 480);
    bar(44, 566, 200, 84, 42, '#eaf2ff');
    bar(268, 566, 200, 84, 42, '#173b80');
    g.textAlign = 'center';
    g.font = '600 30px Inter, system-ui, sans-serif';
    g.fillStyle = '#071a3d'; g.fillText('Yes', 144, 618);
    g.fillStyle = '#eaf2ff'; g.fillText('No', 368, 618);
    g.textAlign = 'left';
    g.font = '400 26px Inter, system-ui, sans-serif';
    g.fillStyle = '#8fb0e6';
    ['Labelled', 'Trained', 'Uploaded'].forEach((label, i) => {
      g.fillStyle = '#8fb0e6';
      g.fillText(label, 44, 748 + i * 84);
      bar(200, 730 + i * 84, 268, 16, 8, '#0f2d66');
      bar(200, 730 + i * 84, 268 * [1, 0.72, 0.3][i], 16, 8, i ? '#6fb1ff' : '#ffd27a');
    });
  });
  const screen = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(2.68, 5.56, 0.32)), new THREE.MeshBasicMaterial({ map: screenTexture }));
  // ShapeGeometry's texture coordinates are the shape's own x and y: map them onto the picture.
  const uv = screen.geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 2.68 + 0.5, uv.getY(i) / 5.56 + 0.5);
  screen.position.z = 0.26;
  handset.add(body, screen);
  handset.scale.setScalar(0.84);
  handset.position.set(0, 2.72, 0.1);
  handset.rotation.x = -0.3;
  phone.add(handset);
  phone.rotation.y = -0.1;
  scene.add(phone);

  // ---- The server: four rack units with status lights ----
  const server = new THREE.Group();
  server.position.set(SERVER.x, 0, SERVER.z);
  server.add(box(4.4, 4.5, 3.6, solid(0x2a55ad, { roughness: 0.35, metalness: 0.55 }), 0, 2.25, 0));
  const faceTexture = painted(512, 128, (g, W, H) => {
    g.fillStyle = '#0c2253';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#3f74d6';
    for (let x = 150; x < 470; x += 14) g.fillRect(x, 30, 6, 68);
    g.fillStyle = '#1a3c86';
    g.fillRect(18, 28, 96, 72);
  });
  const lamps = [];
  for (let unit = 0; unit < 4; unit++) {
    const y = 0.72 + unit * 1.02;
    const face = box(4.1, 0.86, 0.1, new THREE.MeshStandardMaterial({ map: faceTexture, roughness: 0.5, metalness: 0.4 }), 0, y, 1.8);
    server.add(face);
    for (let k = 0; k < 2; k++) {
      const lamp = box(0.12, 0.12, 0.04, lit(k ? 0x6fb1ff : 0x6dffa8), -1.72 + k * 0.26, y + 0.22, 1.87);
      lamp.castShadow = false;
      const shine = new THREE.Sprite(new THREE.SpriteMaterial({ map: halo, color: lamp.material.color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      shine.scale.setScalar(0.7);
      lamp.add(shine);
      server.add(lamp);
      lamps.push({ lamp, phase: unit * 1.7 + k * 2.9, colour: lamp.material.color.clone() });
    }
  }
  server.rotation.y = -0.34;
  scene.add(server);

  // ---- Camera: follows the page ----
  const view = { p: new THREE.Vector3(), t: new THREE.Vector3(), o: new THREE.Vector2() };
  const goal = { p: new THREE.Vector3(), t: new THREE.Vector3(), o: new THREE.Vector2() };
  let width = 1;
  let height = 1;
  let keys = WIDE;
  let reach = 1; // how much further back the camera stands on a narrow window

  // Where the page is, as a number from 0 (first stop) to stops.length - 1.
  const progress = () => {
    const middle = innerHeight / 2;
    const marks = stops.map((el, i) => {
      const rect = el.getBoundingClientRect();
      const inner = i === 0 || i === stops.length - 1;
      return rect.top + (inner ? rect.height / 2 : Math.min(rect.height / 2, innerHeight * 0.18));
    });
    if (middle <= marks[0]) return 0;
    for (let i = 0; i < marks.length - 1; i++) {
      if (middle < marks[i + 1]) {
        // Rest at each stop, then move during the later part of the gap.
        const part = (middle - marks[i]) / (marks[i + 1] - marks[i]);
        return i + smooth(clamp((part - 0.42) / 0.5));
      }
    }
    return marks.length - 1;
  };
  const aim = (u) => {
    const i = Math.min(Math.floor(u), keys.length - 2);
    const t = u - i;
    const a = keys[i];
    const b = keys[i + 1];
    goal.t.set(mix(a.t[0], b.t[0], t), mix(a.t[1], b.t[1], t), mix(a.t[2], b.t[2], t));
    goal.p.set(mix(a.p[0], b.p[0], t), mix(a.p[1], b.p[1], t) + Math.sin(Math.PI * t) * 1.6, mix(a.p[2], b.p[2], t));
    goal.p.sub(goal.t).multiplyScalar(reach).add(goal.t);
    goal.o.set(mix(a.o[0], b.o[0], t), mix(a.o[1], b.o[1], t));
    rings.forEach((ring, k) => { ring.material.opacity = 0.85 * clamp(1 - Math.abs(u - (k + 1)) * 1.6); });
  };
  const draw = () => {
    camera.position.copy(view.p);
    camera.lookAt(view.t);
    camera.setViewOffset(width, height, view.o.x * width, view.o.y * height, width, height);
    renderer.render(scene, camera);
  };
  const resize = () => {
    width = holder.clientWidth;
    height = holder.clientHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    keys = camera.aspect < 0.85 ? TALL : WIDE;
    reach = keys === TALL ? clamp(0.62 / camera.aspect, 1, 1.5) : clamp(1.55 / camera.aspect, 1, 1.9);
    if (still) { aim(0); snap(); packets.forEach((packet) => place(packet, 0)); draw(); }
  };
  const snap = () => { view.p.copy(goal.p); view.t.copy(goal.t); view.o.copy(goal.o); };

  new ResizeObserver(resize).observe(holder);
  resize();
  aim(progress());
  snap();
  if (!still) view.p.sub(view.t).multiplyScalar(1.22).add(view.t); // the opening move: settle in from further out

  const amber = new THREE.Color(0xffb347);
  let last = performance.now();
  const frame = (now) => {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const time = now / 1000;
    aim(progress());
    const ease = 1 - Math.exp(-dt * 4.5);
    view.p.lerp(goal.p, ease);
    view.t.lerp(goal.t, ease);
    view.o.lerp(goal.o, ease);
    packets.forEach((packet) => place(packet, time));
    deviceLed.material.color.copy(amber).multiplyScalar(Math.sin(time * 5) > 0.6 ? 1 : 0.3);
    for (const { lamp, phase, colour } of lamps) {
      lamp.material.color.copy(colour).multiplyScalar(Math.sin(time * 3 + phase) + Math.sin(time * 7.3 + phase * 2) > 0.2 ? 1 : 0.25);
    }
    draw();
  };
  if (still) draw();
  else requestAnimationFrame(frame);
  document.documentElement.classList.add('scene-on');
}

start();
