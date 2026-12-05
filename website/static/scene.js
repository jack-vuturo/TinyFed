// The landing page's background: one circuit board with a TinyML device, a
// phone and a server lying flat on it in a row, wired together. The board is
// white with blue copper. Everything is
// square to everything else, and the camera only ever looks straight down the
// board, never across it at an angle. The camera moves between them as the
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
// Each part: where its centre is, and its footprint (w along x, d along z).
const DEVICE = { x: -11, z: 0, w: 2.8, d: 6.4 };
const PHONE = { x: 0, z: 0, w: 4.2, d: 8.6 };
const SERVER = { x: 11, z: 0, w: 6.6, d: 7.4 };

// Camera stops: position, look-at point, and how far the picture is pushed
// off-centre (as a share of the viewport) to leave room for the text.
const WIDE = [
  { p: [0, 17, 27], t: [0, 0, 0.6], o: [0, -0.27] },
  { p: [DEVICE.x, 14, 11.5], t: [DEVICE.x, 0, 0.4], o: [0.3, 0.03] },
  { p: [PHONE.x, 18.5, 14], t: [PHONE.x, 0, 0.5], o: [0.3, 0.03] },
  { p: [SERVER.x, 19.5, 15], t: [SERVER.x, 0, 0.5], o: [0.3, 0.03] },
  { p: [0, 22, 23], t: [0, 0, 0.6], o: [0, -0.25] },
];
// On a tall screen the row cannot fit side to side, so the overview looks along it.
const TALL = [
  { p: [-31, 26, 0], t: [-1, 0, 0], o: [0, -0.25] },
  { p: [DEVICE.x, 13, 10], t: [DEVICE.x, 0, 0], o: [0, 0.2] },
  { p: [PHONE.x, 19, 12], t: [PHONE.x, 0, 0.3], o: [0, 0.19] },
  { p: [SERVER.x, 19, 12.5], t: [SERVER.x, 0, 0.4], o: [0, 0.19] },
  { p: [31, 26, 0], t: [1, 0, 0], o: [0, -0.22] },
];

const BLUE = {
  sky: 0xf2f6ff, mask: '#f4f7ff', copper: '#a9c4f5', via: '#6f9bf0', ink: 'rgba(29, 78, 196, 0.9)', line: 0x9fbdf5,
  gold: 0xe9c46a, out: '24, 84, 240', back: '0, 168, 255', quiet: '70, 130, 245',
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
    renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BLUE.sky);
  scene.fog = new THREE.Fog(BLUE.sky, 30, 66);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xdfe9ff, 2.3));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(-9, 22, 13);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 14, bottom: -14, near: 1, far: 60 });
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 5;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x9cc2ff, 0.6);
  rim.position.set(14, 8, -16);
  scene.add(rim);

  const solid = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1, ...extra });
  const metal = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.9, ...extra });
  const lit = (color) => new THREE.MeshBasicMaterial({ color });
  const M = {
    gold: metal(BLUE.gold, { roughness: 0.35 }),
    steel: metal(0xc6d2e6),
    chip: solid(0x16306e, { roughness: 0.4 }),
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

  // Copper runs: straight stretches joined by right-angle bends, ending in a via.
  // `shifts` repeats each run, so a tile can carry runs across its own edges.
  const copper = (g, random, count, w, d, at, shifts) => {
    g.lineCap = g.lineJoin = 'round';
    for (let run = 0; run < count; run++) {
      let x = Math.round((random() - 0.5) * w * 2) / 2;
      let z = Math.round((random() - 0.5) * d * 2) / 2;
      let heading = Math.floor(random() * 4);
      const lanes = random() < 0.25 ? 3 : 1;
      const alpha = 0.5 + random() * 0.35;
      const points = [[x, z]];
      for (let leg = 0, legs = 2 + Math.floor(random() * 4); leg < legs; leg++) {
        const length = 1 + Math.floor(random() * 5);
        x += Math.round(Math.cos(heading * Math.PI / 2)) * length;
        z += Math.round(Math.sin(heading * Math.PI / 2)) * length;
        points.push([x, z]);
        heading = (heading + (random() < 0.5 ? 1 : 3)) % 4;
      }
      for (const [sx, sz] of shifts) {
        for (let lane = 0; lane < lanes; lane++) {
          g.strokeStyle = BLUE.copper;
          g.globalAlpha = alpha;
          g.lineWidth = 7;
          g.beginPath();
          points.forEach(([px, pz], i) => {
            const [cx, cy] = at(px + sx + lane * 0.3, pz + sz - lane * 0.3);
            if (i) g.lineTo(cx, cy); else g.moveTo(cx, cy);
          });
          g.stroke();
        }
        g.globalAlpha = 1;
        for (const [px, pz] of [points[0], points[points.length - 1]]) {
          const [cx, cy] = at(px + sx, pz + sz);
          g.fillStyle = BLUE.via;
          g.beginPath(); g.arc(cx, cy, 12, 0, Math.PI * 2); g.fill();
          g.fillStyle = BLUE.mask;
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
    const ink = BLUE.ink;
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
    for (const part of [DEVICE, PHONE, SERVER]) outline(part.x, part.z, part.w + 1, part.d + 1);
    print('DEVICE', DEVICE.x, DEVICE.d / 2 + 1.4);
    print('PHONE', PHONE.x, PHONE.d / 2 + 1.4);
    print('SERVER', SERVER.x, SERVER.d / 2 + 1.4);
    print('BLUETOOTH LE', (DEVICE.x + PHONE.x) / 2 - 0.5, 1.6, 40);
    print('HTTPS', (PHONE.x + SERVER.x) / 2 - 0.6, 1.9, 40);
    print('TINYFED R1', -21, 7.5, 40);
  });
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(BOARD.w, BOARD.d),
    new THREE.MeshStandardMaterial({ map: boardTexture, roughness: 0.9, metalness: 0 }),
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
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(280, 280), new THREE.MeshStandardMaterial({ map: tile, roughness: 0.9, metalness: 0 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.012;
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- The wiring: flat lines on the board, with light running along them ----
  // Each lane is a strip whose picture slides along it: a dim line with one
  // soft bright stretch, so the movement reads as signal and not as an object.
  const halo = painted(64, 64, (g) => {
    const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    fade.addColorStop(0, 'rgba(255,255,255,1)');
    fade.addColorStop(0.3, 'rgba(255,255,255,.45)');
    fade.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = fade;
    g.fillRect(0, 0, 64, 64);
  });
  const streak = (rgb) => {
    const texture = painted(512, 16, (g, W, H) => {
      // Brightest at the leading edge, trailing off behind it; soft across the line's width.
      const along = g.createLinearGradient(0, 0, W, 0);
      along.addColorStop(0, `rgba(${rgb}, 0)`);
      along.addColorStop(0.55, `rgba(${rgb}, 0.12)`);
      along.addColorStop(0.9, `rgba(${rgb}, 0.9)`);
      along.addColorStop(0.97, `rgba(${rgb}, 1)`);
      along.addColorStop(1, `rgba(${rgb}, 0)`);
      g.fillStyle = along;
      g.fillRect(0, 0, W, H);
      const across = g.createLinearGradient(0, 0, 0, H);
      across.addColorStop(0, 'rgba(0,0,0,1)');
      across.addColorStop(0.35, 'rgba(0,0,0,0)');
      across.addColorStop(0.65, 'rgba(0,0,0,0)');
      across.addColorStop(1, 'rgba(0,0,0,1)');
      g.globalCompositeOperation = 'destination-out';
      g.fillStyle = across;
      g.fillRect(0, 0, W, H);
    });
    texture.wrapS = THREE.RepeatWrapping;
    return texture;
  };
  const base = new THREE.MeshBasicMaterial({ color: BLUE.line });
  const flows = [];
  const glowing = (texture, opacity = 1) => new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity, depthWrite: false });
  const bus = (from, to, count, pitch, outward) => {
    const x0 = from.x + from.w / 2;
    const x1 = to.x - to.w / 2;
    const length = x1 - x0;
    for (let i = 0; i < count; i++) {
      const z = (i - (count - 1) / 2) * pitch;
      const forward = i < outward;
      const line = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.07), base);
      line.rotation.x = -Math.PI / 2;
      line.position.set((x0 + x1) / 2, 0.012, z);
      const texture = streak(forward ? BLUE.out : BLUE.back);
      texture.repeat.x = (forward ? 1 : -1) * length / 9;   // one bright stretch every 9 units
      const light = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.3), glowing(texture));
      light.rotation.x = -Math.PI / 2;
      light.position.set((x0 + x1) / 2, 0.02, z);
      scene.add(line, light);
      flows.push({ texture, phase: (i * 0.618) % 1, speed: 0.16 + (i % 3) * 0.02 });
      for (const x of [x0 + 0.12, x1 - 0.12]) {
        const pad = box(0.3, 0.02, 0.2, M.gold, x, 0.012, z);
        pad.castShadow = false;
        scene.add(pad);
      }
    }
  };
  bus(DEVICE, PHONE, 5, 0.34, 3);   // Bluetooth: events out, models back
  bus(PHONE, SERVER, 7, 0.34, 4);   // HTTPS: weights out, models back
  const flow = (time) => {
    for (const { texture, phase, speed } of flows) texture.offset.x = -(time * speed + phase);
  };

  // ---- The rest of the board is live too, only quieter: faint light on lines
  // running across and along it, away from the three parts ----
  const quiet = new THREE.MeshBasicMaterial({ color: 0xbdd2f8 });
  const pick = seeded(11);
  for (let i = 0; i < 46; i++) {
    const across = i % 2 === 0;
    const length = 8 + Math.floor(pick() * 16);
    const x = Math.round((pick() - 0.5) * 68);
    const z = Math.round((pick() - 0.5) * 34) + 0.5;
    const nearRow = across ? Math.abs(z) < 6.5 && Math.abs(x) < 16 + length / 2 : Math.abs(x) < 16 && Math.abs(z) < 6.5 + length / 2;
    if (nearRow) continue;
    const texture = streak(BLUE.quiet);
    texture.repeat.x = (pick() < 0.5 ? 1 : -1) * length / 14;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.06), quiet);
    const light = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.24), glowing(texture, 0.8));
    for (const mesh of [line, light]) {
      mesh.rotation.x = -Math.PI / 2;
      if (!across) mesh.rotation.z = Math.PI / 2;
      mesh.position.set(x, mesh === line ? 0.006 : 0.01, z);
      scene.add(mesh);
    }
    flows.push({ texture, phase: pick(), speed: 0.06 + pick() * 0.05 });
  }

  // ---- A few flat chips further out, so the board is not bare ----
  const pale = solid(0xd3e0fa, { roughness: 0.6 });
  for (const [x, z] of [[-21, -5], [21, -5], [-21, 5], [21, 5]]) {
    scene.add(box(2.4, 0.06, 1.6, pale, x, 0.03, z), box(1.8, 0.2, 1.8, pale, x, 0.1, z));
  }

  // An outline on the board that lights up under the part the page is talking about.
  const rings = [DEVICE, PHONE, SERVER].map((part) => {
    const outer = roundedRect(part.w + 1.24, part.d + 1.24, 0.2);
    outer.holes.push(roundedRect(part.w + 1.08, part.d + 1.08, 0.14));
    const ring = new THREE.Mesh(new THREE.ShapeGeometry(outer), new THREE.MeshBasicMaterial({ color: 0x1f5ff0, transparent: true, opacity: 0 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(part.x, 0.015, part.z);
    scene.add(ring);
    return ring;
  });

  // ---- The device: a small module soldered flat to the board by its edge pads ----
  const device = new THREE.Group();
  device.position.set(DEVICE.x, 0, DEVICE.z);
  device.add(box(DEVICE.w, 0.14, DEVICE.d, solid(0x1f63d8, { roughness: 0.45, metalness: 0.2 }), 0, 0.07, 0));
  const pads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.03, 0.2), M.gold, 30);
  const spot = new THREE.Object3D();
  for (let i = 0; i < 30; i++) {
    spot.position.set(i < 15 ? -1.26 : 1.26, 0.145, -2.66 + (i % 15) * 0.38);
    spot.updateMatrix();
    pads.setMatrixAt(i, spot.matrix);
  }
  device.add(pads);
  device.add(box(1.4, 0.26, 1.9, M.steel, 0, 0.27, -1.55));                // the radio, under its shield
  device.add(box(2.0, 0.02, 0.5, solid(0x1a4fb0), 0, 0.15, -2.9));         // antenna keep-out
  device.add(box(1.0, 0.3, 0.9, M.steel, 0, 0.29, 2.8));                   // USB socket
  device.add(box(0.8, 0.12, 0.8, M.chip, 0, 0.2, 0.4));                    // the processor
  device.add(box(0.42, 0.08, 0.42, M.chip, -0.45, 0.18, 1.55));            // motion sensor
  device.add(box(0.34, 0.14, 0.34, solid(0xdfe6f2), 0.45, 0.21, 1.55));    // reset button
  const deviceLed = box(0.14, 0.06, 0.2, lit(0xffb347), 0.75, 0.17, 2.1);
  device.add(deviceLed, box(0.14, 0.06, 0.2, lit(0x6dffa8), -0.75, 0.17, 2.1));
  scene.add(device);

  // ---- The phone, lying face up on the board ----
  const phone = new THREE.Group();
  phone.position.set(PHONE.x, 0, PHONE.z);
  const body = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(PHONE.w - 0.1, PHONE.d - 0.1, 0.6), { depth: 0.2, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 12 }),
    metal(0x101a36, { roughness: 0.3, metalness: 0.7 }),
  );
  body.castShadow = true;
  body.position.z = 0.05;
  const screenTexture = painted(512, 1064, (g, W, H) => {
    const bar = (x, y, w, h, r, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
    g.fillStyle = '#071a3d';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#eaf2ff';
    g.font = '600 44px Poppins, system-ui, sans-serif';
    g.fillText('Round 12', 44, 140);
    g.font = '400 26px Inter, system-ui, sans-serif';
    g.fillStyle = '#8fb0e6';
    g.fillText('Training on this phone', 44, 186);
    bar(44, 240, W - 88, 300, 28, '#0f2d66');
    g.strokeStyle = '#ffd27a';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.beginPath();
    const wave = [0, 2, -3, 4, -2, 60, -80, 30, -12, 6, -3, 2, 0, 1, -1, 0];
    wave.forEach((v, i) => g[i ? 'lineTo' : 'moveTo'](76 + i * 24, 360 - v));
    g.stroke();
    g.fillStyle = '#eaf2ff';
    g.font = '500 28px Inter, system-ui, sans-serif';
    g.fillText('New event', 76, 490);
    bar(44, 576, 200, 84, 42, '#eaf2ff');
    bar(268, 576, 200, 84, 42, '#173b80');
    g.textAlign = 'center';
    g.font = '600 30px Inter, system-ui, sans-serif';
    g.fillStyle = '#071a3d'; g.fillText('Yes', 144, 628);
    g.fillStyle = '#eaf2ff'; g.fillText('No', 368, 628);
    g.textAlign = 'left';
    g.font = '400 26px Inter, system-ui, sans-serif';
    ['Labelled', 'Trained', 'Uploaded'].forEach((label, i) => {
      g.fillStyle = '#8fb0e6';
      g.fillText(label, 44, 768 + i * 84);
      bar(200, 750 + i * 84, 268, 16, 8, '#0f2d66');
      bar(200, 750 + i * 84, 268 * [1, 0.72, 0.3][i], 16, 8, i ? '#6fb1ff' : '#ffd27a');
    });
  });
  const glassW = PHONE.w - 0.36;
  const glassD = PHONE.d - 0.36;
  const screen = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(glassW, glassD, 0.48)), new THREE.MeshBasicMaterial({ map: screenTexture }));
  // ShapeGeometry's texture coordinates are the shape's own x and y: map them onto the picture.
  const uv = screen.geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / glassW + 0.5, uv.getY(i) / glassD + 0.5);
  screen.position.z = 0.31;
  const handset = new THREE.Group();
  handset.add(body, screen);
  handset.rotation.x = -Math.PI / 2;   // lay it down, top edge away from the viewer
  phone.add(handset);
  scene.add(phone);

  // ---- The server: one low machine, lid up, front panel toward the viewer ----
  const server = new THREE.Group();
  server.position.set(SERVER.x, 0, SERVER.z);
  const lid = painted(660, 740, (g, W, H) => {
    g.fillStyle = '#2757b3';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(8, 26, 70, .55)';
    g.lineWidth = 3;
    g.strokeRect(14, 14, W - 28, H - 28);
    g.beginPath(); g.moveTo(14, H * 0.62); g.lineTo(W - 14, H * 0.62); g.stroke();
    g.fillStyle = 'rgba(8, 26, 70, .6)';   // vent slots over the fans, at the back
    for (let row = 0; row < 3; row++) for (let x = 60; x < W - 60; x += 22) g.fillRect(x, 60 + row * 86, 10, 62);
    g.fillStyle = 'rgba(234, 242, 255, .85)';
    g.font = '500 22px "JetBrains Mono", ui-monospace, monospace';
    g.textAlign = 'right';
    g.fillText('fedtiny', W - 44, H - 50);
  });
  const front = painted(660, 72, (g, W, H) => {
    g.fillStyle = '#0c2253';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c4190';
    for (let bay = 0; bay < 4; bay++) g.fillRect(150 + bay * 124, 12, 112, 48);
    g.fillStyle = '#3f74d6';
    for (let bay = 0; bay < 4; bay++) g.fillRect(160 + bay * 124, 50, 60, 4);
  });
  const shell = solid(0x2452a8, { roughness: 0.35, metalness: 0.55 });
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(SERVER.w, 0.8, SERVER.d), [
    shell, shell,
    new THREE.MeshStandardMaterial({ map: lid, roughness: 0.4, metalness: 0.5 }), shell,
    new THREE.MeshStandardMaterial({ map: front, roughness: 0.5, metalness: 0.4 }), shell,
  ]);
  chassis.position.y = 0.4;
  chassis.castShadow = chassis.receiveShadow = true;
  server.add(chassis);
  const lamps = [];
  for (let k = 0; k < 4; k++) {   // status lights on the lid's front edge, where they can be seen from above
    const lamp = box(0.16, 0.03, 0.16, lit(k % 2 ? 0x6fb1ff : 0x6dffa8), -SERVER.w / 2 + 0.5 + k * 0.34, 0.815, SERVER.d / 2 - 0.4);
    lamp.castShadow = false;
    const shine = new THREE.Sprite(new THREE.SpriteMaterial({ map: halo, color: lamp.material.color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    shine.scale.setScalar(0.8);
    lamp.add(shine);
    server.add(lamp);
    lamps.push({ lamp, phase: k * 1.9, colour: lamp.material.color.clone() });
  }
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
    goal.p.set(mix(a.p[0], b.p[0], t), mix(a.p[1], b.p[1], t) + Math.sin(Math.PI * t) * 1.2, mix(a.p[2], b.p[2], t));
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
    reach = keys === TALL ? clamp(0.5 / camera.aspect, 1, 1.15) : clamp(1.55 / camera.aspect, 1, 1.9);
    if (still) { aim(0); snap(); flow(0); draw(); }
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
    flow(time);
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
