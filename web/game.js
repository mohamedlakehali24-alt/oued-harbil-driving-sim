(function () {
  "use strict";

  const DATA = window.OUED_HARBIL_DATA;
  if (!DATA) {
    console.error("Missing OUED_HARBIL_DATA");
    return;
  }

  const ORIGIN_LAT = DATA.meta.origin_lat;
  const ORIGIN_LON = DATA.meta.origin_lon;
  const BASE_ELEV = DATA.meta.base_elev_m;
  const M_PER_LAT = 111132.92 - 559.82 * Math.cos(2 * ORIGIN_LAT * Math.PI / 180);
  const M_PER_LON = 111412.84 * Math.cos(ORIGIN_LAT * Math.PI / 180);

  // Quality presets (MobileQualityManager)
  const QUALITY_PRESETS = {
    low: {
      label: "منخفضة",
      pixelRatio: 1.0,
      shadows: false,
      shadowSize: 512,
      terrainSegs: 48,
      fogDensity: 0.0022,
      far: 950,
      trees: 110,
      streetLights: false
    },
    medium: {
      label: "متوسطة",
      pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
      shadows: true,
      shadowSize: 1024,
      terrainSegs: 76,
      fogDensity: 0.00145,
      far: 1350,
      trees: 280,
      streetLights: true
    },
    high: {
      label: "عالية",
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2.0),
      shadows: true,
      shadowSize: 2048,
      terrainSegs: 100,
      fogDensity: 0.00105,
      far: 1800,
      trees: 420,
      streetLights: true
    }
  };

  let currentQuality = "medium";
  let started = false;
  let camMode = 0; // 0: chase, 1: hood, 2: drone overview

  // DOM refs
  const canvas = document.getElementById("game-canvas");
  const splashEl = document.getElementById("splash");
  const hudEl = document.getElementById("hud");
  const speedNumEl = document.getElementById("speed-num");
  const gearLabelEl = document.getElementById("gear-label");
  const coordsLabelEl = document.getElementById("coords-label");
  const landmarkToastEl = document.getElementById("landmark-toast");
  const boundaryToastEl = document.getElementById("boundary-toast");
  const qualityBtn = document.getElementById("btn-quality");
  const minimapCanvas = document.getElementById("minimap");
  const mctx = minimapCanvas.getContext("2d");

  // ---------------------------------------------------------------------------
  // Terrain Height Field (Real Open-Meteo Elevation + Road Smoothing)
  // ---------------------------------------------------------------------------
  const T_HALF = DATA.terrain.half_m;
  const T_N = DATA.terrain.grid_n;
  const T_STEP = DATA.terrain.step_m;
  const T_HEIGHTS = DATA.terrain.heights;

  function rawHeightAt(x, z) {
    let fx = (x + T_HALF) / T_STEP;
    let fz = (z + T_HALF) / T_STEP;
    fx = Math.max(0, Math.min(T_N - 1.0001, fx));
    fz = Math.max(0, Math.min(T_N - 1.0001, fz));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const sx = tx * tx * (3 - 2 * tx);
    const sz = tz * tz * (3 - 2 * tz);
    const e00 = T_HEIGHTS[iz * T_N + ix];
    const e10 = T_HEIGHTS[iz * T_N + ix + 1];
    const e01 = T_HEIGHTS[(iz + 1) * T_N + ix];
    const e11 = T_HEIGHTS[(iz + 1) * T_N + ix + 1];
    const e0 = e00 + (e10 - e00) * sx;
    const e1 = e01 + (e11 - e01) * sx;
    return e0 + (e1 - e0) * sz;
  }

  // Smooth high-res height cache (101x101 over 1200x1200 -> 12m cells)
  const HC_N = 101;
  const HC_STEP = (T_HALF * 2) / (HC_N - 1);
  const HC_DATA = new Float32Array(HC_N * HC_N);
  for (let iz = 0; iz < HC_N; iz++) {
    const z = -T_HALF + iz * HC_STEP;
    for (let ix = 0; ix < HC_N; ix++) {
      const x = -T_HALF + ix * HC_STEP;
      HC_DATA[iz * HC_N + ix] = rawHeightAt(x, z);
    }
  }

  // Gently flatten terrain pad around Fuel Station & Mosque so plazas sit level
  function flattenPad(cx, cz, innerR, outerR, targetY) {
    const minIx = Math.max(0, Math.floor((cx - outerR + T_HALF) / HC_STEP));
    const maxIx = Math.min(HC_N - 1, Math.ceil((cx + outerR + T_HALF) / HC_STEP));
    const minIz = Math.max(0, Math.floor((cz - outerR + T_HALF) / HC_STEP));
    const maxIz = Math.min(HC_N - 1, Math.ceil((cz + outerR + T_HALF) / HC_STEP));
    for (let iz = minIz; iz <= maxIz; iz++) {
      const z = -T_HALF + iz * HC_STEP;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const x = -T_HALF + ix * HC_STEP;
        const d = Math.hypot(x - cx, z - cz);
        if (d < outerR) {
          let w = d <= innerR ? 1 : 1 - (d - innerR) / (outerR - innerR);
          w = w * w * (3 - 2 * w);
          const idx = iz * HC_N + ix;
          HC_DATA[idx] = HC_DATA[idx] * (1 - w) + targetY * w;
        }
      }
    }
  }

  // Flatten mosque courtyard gently
  const mosqueY = rawHeightAt(DATA.mosque.cx, DATA.mosque.cz);
  flattenPad(DATA.mosque.cx, DATA.mosque.cz, 24, 42, mosqueY);

  // Flatten fuel station forecourt gently to match RN 18 elevation at access point
  const fuelRoadY = rawHeightAt(DATA.fuel.road_x, DATA.fuel.road_z);
  flattenPad(DATA.fuel.x, DATA.fuel.z, 20, 38, fuelRoadY + 0.15);

  function getTerrainHeight(x, z) {
    let fx = (x + T_HALF) / HC_STEP;
    let fz = (z + T_HALF) / HC_STEP;
    fx = Math.max(0, Math.min(HC_N - 1.0001, fx));
    fz = Math.max(0, Math.min(HC_N - 1.0001, fz));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const e00 = HC_DATA[iz * HC_N + ix];
    const e10 = HC_DATA[iz * HC_N + ix + 1];
    const e01 = HC_DATA[(iz + 1) * HC_N + ix];
    const e11 = HC_DATA[(iz + 1) * HC_N + ix + 1];
    const e0 = e00 + (e10 - e00) * tx;
    const e1 = e01 + (e11 - e01) * tx;
    return e0 + (e1 - e0) * tz;
  }

  function getTerrainNormal(x, z) {
    const e = 1.6;
    const hL = getTerrainHeight(x - e, z);
    const hR = getTerrainHeight(x + e, z);
    const hD = getTerrainHeight(x, z - e);
    const hU = getTerrainHeight(x, z + e);
    return new THREE.Vector3(hL - hR, 2 * e, hD - hU).normalize();
  }

  // Deterministic pseudo-random helper
  function hash2(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  // ---------------------------------------------------------------------------
  // Procedural Canvas Textures (Offline, Fast, Crisp)
  // ---------------------------------------------------------------------------
  function makeAsphaltTexture(isHighway) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 512;
    const ctx = c.getContext("2d");

    ctx.fillStyle = isHighway ? "#343942" : "#44484f";
    ctx.fillRect(0, 0, c.width, c.height);

    // Aggregate mineral speckle
    for (let i = 0; i < 6500; i++) {
      const x = Math.random() * 256;
      const y = Math.random() * 512;
      const v = 35 + Math.floor(Math.random() * 45);
      ctx.fillStyle = `rgb(${v},${v},${v + 2})`;
      ctx.fillRect(x, y, 2, 2);
    }

    if (isHighway) {
      // Gravel shoulders
      ctx.fillStyle = "#6e6556";
      ctx.fillRect(0, 0, 14, 512);
      ctx.fillRect(242, 0, 14, 512);

      // Subtle tire wear tracks
      ctx.fillStyle = "rgba(18,22,28,0.28)";
      ctx.fillRect(58, 0, 32, 512);
      ctx.fillRect(166, 0, 32, 512);

      // Crisp white edge lines
      ctx.fillStyle = "#e5e7eb";
      ctx.fillRect(20, 0, 7, 512);
      ctx.fillRect(229, 0, 7, 512);

      // Algerian RN 18 center dashed line (amber-yellow/white crisp dashes)
      ctx.fillStyle = "#f4d35e";
      for (let y = 18; y < 512; y += 128) {
        ctx.fillRect(124, y, 8, 66);
      }
    } else {
      // Local street worn edges
      ctx.fillStyle = "#5c574d";
      ctx.fillRect(0, 0, 10, 512);
      ctx.fillRect(246, 0, 10, 512);
      ctx.fillStyle = "rgba(220,225,230,0.28)";
      for (let y = 24; y < 512; y += 128) {
        ctx.fillRect(126, y, 4, 48);
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeTerrainTexture() {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#c8b89a";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 4500; i++) {
      const x = Math.random() * 256;
      const y = Math.random() * 256;
      const sz = 1 + Math.random() * 3;
      const t = Math.random();
      if (t < 0.35) ctx.fillStyle = "rgba(110,120,76,0.22)";
      else if (t < 0.7) ctx.fillStyle = "rgba(155,130,96,0.20)";
      else ctx.fillStyle = "rgba(220,205,175,0.18)";
      ctx.fillRect(x, y, sz, sz);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(36, 36);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeFacadeTexture(baseHex, trimHex, rows, cols) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext("2d");

    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, 256, 256);

    // Subtle plaster grain
    for (let i = 0; i < 2200; i++) {
      const a = 0.03 + Math.random() * 0.05;
      ctx.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(80,60,40,${a})`;
      ctx.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
    }

    // Horizontal floor slab bands
    for (let r = 0; r <= rows; r++) {
      const y = Math.floor((r / rows) * 240) + 8;
      ctx.fillStyle = trimHex;
      ctx.fillRect(0, y - 3, 256, 6);
    }

    // Windows with Algerian-style frames/shutters
    const cellW = 256 / cols;
    const cellH = 224 / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const wx = col * cellW + cellW * 0.28;
        const wy = 16 + r * cellH + cellH * 0.2;
        const ww = cellW * 0.44;
        const wh = cellH * 0.52;
        // Shutter shadow
        ctx.fillStyle = "rgba(30,41,59,0.25)";
        ctx.fillRect(wx - 4, wy - 2, ww + 8, wh + 6);
        // Dark reflective glass
        ctx.fillStyle = "#2b3b4e";
        ctx.fillRect(wx, wy, ww, wh);
        // Diagonal subtle glint
        ctx.fillStyle = "rgba(180,210,235,0.22)";
        ctx.beginPath();
        ctx.moveTo(wx, wy + wh);
        ctx.lineTo(wx + ww * 0.55, wy);
        ctx.lineTo(wx + ww * 0.8, wy);
        ctx.lineTo(wx + ww * 0.25, wy + wh);
        ctx.closePath();
        ctx.fill();
        // Frame crossbars
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 2;
        ctx.strokeRect(wx, wy, ww, wh);
      }
    }

    // Ground plinth darkening
    const grad = ctx.createLinearGradient(0, 224, 0, 256);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(40,35,28,0.25)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 224, 256, 32);

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeSkyTexture() {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 256;
    const ctx = c.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, "#1c5d99");
    g.addColorStop(0.32, "#4a90c2");
    g.addColorStop(0.55, "#9ec8e2");
    g.addColorStop(0.68, "#e8dfd0");
    g.addColorStop(0.76, "#e6c99e");
    g.addColorStop(1.0, "#b7a182");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeSoccerPitchTexture() {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 512;
    const ctx = c.getContext("2d");
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#2d8a4e" : "#277b45";
      ctx.fillRect(0, (i * 512) / 12, 256, 512 / 12 + 1);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 4;
    ctx.strokeRect(12, 12, 232, 488);
    ctx.beginPath();
    ctx.moveTo(12, 256);
    ctx.lineTo(244, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(128, 256, 36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeRect(64, 12, 128, 66);
    ctx.strokeRect(64, 434, 128, 66);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  // ---------------------------------------------------------------------------
  // Renderer, Scene, Lights, Sky
  // ---------------------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#b8cfe0");
  scene.fog = new THREE.FogExp2("#d5d8d2", QUALITY_PRESETS[currentQuality].fogDensity);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.35, 1600);

  // Sky dome
  const skyGeo = new THREE.SphereGeometry(1250, 24, 16);
  const skyMat = new THREE.MeshBasicMaterial({ map: makeSkyTexture(), side: THREE.BackSide, fog: false });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  scene.add(skyDome);

  // Sun disk glow
  const sunDir = new THREE.Vector3(0.58, 0.62, -0.52).normalize();
  const sunMesh = new THREE.Mesh(
    new THREE.SphereGeometry(24, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xfff3cc, fog: false })
  );
  sunMesh.position.copy(sunDir).multiplyScalar(920);
  scene.add(sunMesh);

  // Lights (warm Algerian afternoon sun)
  const hemiLight = new THREE.HemisphereLight(0xc2e2ff, 0x8b7355, 0.85);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff0d4, 1.35);
  sunLight.position.set(160, 210, -140);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  const sc = sunLight.shadow.camera;
  sc.near = 20;
  sc.far = 520;
  sc.left = -160;
  sc.right = 160;
  sc.top = 160;
  sc.bottom = -160;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Fill bounce light (no shadow)
  const fillLight = new THREE.DirectionalLight(0xa3c9f0, 0.32);
  fillLight.position.set(-180, 90, 140);
  scene.add(fillLight);

  // ---------------------------------------------------------------------------
  // Collision list (buildings, mosque, fuel pillars)
  // ---------------------------------------------------------------------------
  const colliders = []; // { x, z, r } or { minX, maxX, minZ, maxZ }

  function addBoxCollider(cx, cz, hx, hz) {
    colliders.push({ type: "box", cx, cz, hx, hz });
  }
  function addCircleCollider(cx, cz, r) {
    colliders.push({ type: "circle", cx, cz, r });
  }

  // ---------------------------------------------------------------------------
  // Build Terrain Mesh
  // ---------------------------------------------------------------------------
  const terrainTex = makeTerrainTexture();
  let terrainMesh = null;

  function buildTerrain(segs) {
    if (terrainMesh) {
      scene.remove(terrainMesh);
      terrainMesh.geometry.dispose();
    }
    const size = T_HALF * 2;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const col = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = getTerrainHeight(x, z);
      pos.setY(i, y);

      const n = getTerrainNormal(x, z);
      const slope = 1 - n.y;
      const distCenter = Math.hypot(x, z);
      const noise = hash2(x * 0.03 + z * 0.017) * 0.1 - 0.05;

      // Médéa Tell Atlas palette: rich Mediterranean olive-grass, ochre earth, limestone hillsides
      if (slope > 0.08) {
        // Steep limestone/rocky slope
        col.setRGB(0.54 + noise * 0.5, 0.47 + noise * 0.4, 0.36 + noise * 0.35);
      } else if (y > 16) {
        // Upper hills: Mediterranean scrub olive green + warm earth
        col.setRGB(0.36 + noise * 0.4, 0.45 + noise * 0.45, 0.24 + noise * 0.3);
      } else if (distCenter < 240) {
        // Village floor: warm compacted earth + muted olive grass
        col.setRGB(0.52 + noise * 0.35, 0.50 + noise * 0.35, 0.36 + noise * 0.3);
      } else {
        // Surrounding agricultural valley
        col.setRGB(0.39 + noise * 0.4, 0.48 + noise * 0.45, 0.26 + noise * 0.3);
      }
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }

    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: terrainTex,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02
    });
    terrainMesh = new THREE.Mesh(geo, mat);
    terrainMesh.receiveShadow = true;
    scene.add(terrainMesh);
  }
  buildTerrain(QUALITY_PRESETS[currentQuality].terrainSegs);

  // ---------------------------------------------------------------------------
  // Build Landuse / Leisure Areas (Real OSM pitches, nursery, orchard)
  // ---------------------------------------------------------------------------
  const pitchTex = makeSoccerPitchTexture();
  DATA.areas.forEach((a) => {
    if (a.poly.length < 3) return;
    let cx = 0, cz = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    a.poly.forEach(([x, z]) => {
      cx += x; cz += z;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    });
    cx /= a.poly.length;
    cz /= a.poly.length;
    const baseY = getTerrainHeight(cx, cz) + 0.1;

    if (a.kind === "pitch") {
      // Oriented bounding box using longest edge
      let bestLen = 0, ang = 0;
      for (let i = 0; i < a.poly.length; i++) {
        const p1 = a.poly[i];
        const p2 = a.poly[(i + 1) % a.poly.length];
        const l = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        if (l > bestLen) { bestLen = l; ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]); }
      }
      const w = Math.max(20, Math.min(maxX - minX, maxZ - minZ));
      const h = Math.max(36, Math.max(maxX - minX, maxZ - minZ));
      const geo = new THREE.PlaneGeometry(Math.min(w, 60), Math.min(h, 90));
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        map: pitchTex, roughness: 0.88, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3
      }));
      mesh.position.set(cx, baseY + 0.16, cz);
      mesh.rotation.y = -ang + Math.PI / 2;
      mesh.receiveShadow = true;
      scene.add(mesh);
    } else {
      const shape = new THREE.Shape();
      a.poly.forEach(([x, z], idx) => {
        if (idx === 0) shape.moveTo(x - cx, -(z - cz));
        else shape.lineTo(x - cx, -(z - cz));
      });
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      let color = 0x5c7241;
      if (a.kind === "retail") color = 0x8f8b84;
      else if (a.kind === "plant_nursery") color = 0x4b6e35;
      else if (a.kind === "orchard") color = 0x526b36;
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color, roughness: 0.94, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      }));
      mesh.position.set(cx, baseY + 0.05, cz);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
  });

  // ---------------------------------------------------------------------------
  // Build Road Network (RN 18 + Local OSM Roads Draped on Terrain)
  // ---------------------------------------------------------------------------
  const rn18Tex = makeAsphaltTexture(true);
  const localRoadTex = makeAsphaltTexture(false);
  const rn18Mat = new THREE.MeshStandardMaterial({
    map: rn18Tex, roughness: 0.86, metalness: 0.04, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4
  });
  const localRoadMat = new THREE.MeshStandardMaterial({
    map: localRoadTex, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });

  function buildRoadRibbon(pts, width, mat, yOffset) {
    // Subdivide long segments every ~6m so road follows real terrain smoothly
    const dense = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const segLen = Math.hypot(x1 - x0, z1 - z0);
      if (segLen < 0.1) continue;
      const steps = Math.max(1, Math.ceil(segLen / 6));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        dense.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
      }
    }
    dense.push(pts[pts.length - 1]);
    if (dense.length < 2) return;

    const verts = [];
    const uvs = [];
    const idx = [];
    let dist = 0;

    for (let i = 0; i < dense.length; i++) {
      const [x, z] = dense[i];
      if (i > 0) dist += Math.hypot(x - dense[i - 1][0], z - dense[i - 1][1]);
      let tx = 0, tz = 0;
      if (i > 0) { tx += x - dense[i - 1][0]; tz += z - dense[i - 1][1]; }
      if (i < dense.length - 1) { tx += dense[i + 1][0] - x; tz += dense[i + 1][1] - z; }
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const nx = -tz, nz = tx;
      const hw = width * 0.5;
      const lx = x + nx * hw, lz = z + nz * hw;
      const rx = x - nx * hw, rz = z - nz * hw;
      const cy = getTerrainHeight(x, z) + yOffset;
      const ly = Math.max(cy, getTerrainHeight(lx, lz) + yOffset * 0.72);
      const ry = Math.max(cy, getTerrainHeight(rx, rz) + yOffset * 0.72);
      verts.push(lx, ly, lz, rx, ry, rz);
      uvs.push(0, dist / 14, 1, dist / 14);
      if (i < dense.length - 1) {
        const b = i * 2;
        // CCW upward-facing (+Y) winding order!
        idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // Sort so RN 18 draws on top cleanly
  const sortedRoads = [...DATA.roads].sort((a, b) => (a.kind === "rn18" ? 1 : 0) - (b.kind === "rn18" ? 1 : 0));
  sortedRoads.forEach((r) => {
    const isHwy = r.kind === "rn18" || r.kind === "primary";
    buildRoadRibbon(r.pts, r.width, isHwy ? rn18Mat : localRoadMat, isHwy ? 0.24 : 0.16);
  });

  // ---------------------------------------------------------------------------
  // Real OSM Street Furniture (Speed bumps, Zebra crossings, Bus stops)
  // ---------------------------------------------------------------------------
  const bumpMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.7 });
  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9, polygonOffset: true, polygonOffsetFactor: -5 });
  const streetLightGroup = new THREE.Group();
  scene.add(streetLightGroup);

  DATA.pois.forEach((p) => {
    const y = getTerrainHeight(p.x, p.z) + 0.25;
    const ang = Math.atan2(p.tx, p.tz);
    if (p.kind === "bump") {
      const g = new THREE.Group();
      g.position.set(p.x, y, p.z);
      g.rotation.y = ang;
      const bump = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.18, 1.3), bumpMat);
      bump.position.y = 0.04;
      g.add(bump);
      const blkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8 });
      for (let sx = -3.6; sx <= 3.6; sx += 1.8) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.2, 1.34), blkMat);
        s.position.set(sx, 0.045, 0);
        g.add(s);
      }
      scene.add(g);
    } else if (p.kind === "crossing") {
      const g = new THREE.Group();
      g.position.set(p.x, y + 0.03, p.z);
      g.rotation.y = ang;
      for (let sx = -4.0; sx <= 4.0; sx += 1.0) {
        const zStripe = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 3.0), stripeMat);
        zStripe.rotation.x = -Math.PI / 2;
        zStripe.position.set(sx, 0, 0);
        g.add(zStripe);
      }
      scene.add(g);
    } else if (p.kind === "bus_stop") {
      const g = new THREE.Group();
      g.position.set(p.x, y - 0.1, p.z);
      g.rotation.y = ang;
      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(4.2, 0.16, 1.8),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.5 })
      );
      roof.position.y = 2.6;
      roof.castShadow = true;
      g.add(roof);
      const back = new THREE.Mesh(
        new THREE.BoxGeometry(4.0, 2.2, 0.12),
        new THREE.MeshStandardMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.55 })
      );
      back.position.set(0, 1.4, -0.78);
      g.add(back);
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 });
      [-1.9, 1.9].forEach((px) => {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8), poleMat);
        pole.position.set(px, 1.3, -0.75);
        g.add(pole);
      });
      scene.add(g);
    }
  });

  // Streetlights along RN 18 hero section
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.45 });
  const lampHeadMat = new THREE.MeshBasicMaterial({ color: 0xfff8dc });
  DATA.roads.filter((r) => r.kind === "rn18").forEach((r) => {
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [x0, z0] = r.pts[i];
      const [x1, z1] = r.pts[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 10) continue;
      const steps = Math.max(1, Math.floor(len / 34));
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const x = x0 + (x1 - x0) * t;
        const z = z0 + (z1 - z0) * t;
        if (Math.abs(x) > 360 || Math.abs(z) > 260) continue;
        const tx = (x1 - x0) / len, tz = (z1 - z0) / len;
        if (Math.hypot(x - DATA.fuel.road_x, z - DATA.fuel.road_z) < 24) continue;
        const side = ((i + s) % 2 === 0 ? 1 : -1) * 8.2;
        const px = x - tz * side, pz = z + tx * side;
        if (pointNearAnyRoad(px, pz, 6.4)) continue;
        const py = getTerrainHeight(px, pz);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 7.2, 6), poleMat);
        pole.position.set(px, py + 3.6, pz);
        streetLightGroup.add(pole);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 2.0), poleMat);
        arm.position.set(px + tz * (side > 0 ? 0.9 : -0.9), py + 7.1, pz - tx * (side > 0 ? 0.9 : -0.9));
        arm.rotation.y = Math.atan2(tx, tz) + Math.PI / 2;
        streetLightGroup.add(arm);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.65), lampHeadMat);
        head.position.set(px + tz * (side > 0 ? 1.7 : -1.7), py + 7.0, pz - tx * (side > 0 ? 1.7 : -1.7));
        streetLightGroup.add(head);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Hero Landmark #1: مسجد عمر بن عبد العزيز (Real OSM Footprint)
  // ---------------------------------------------------------------------------
  function buildMosque() {
    const m = DATA.mosque;
    const cx = m.cx, cz = m.cz;
    const baseY = getTerrainHeight(cx, cz);

    // Find main orientation from longest edge of real OSM polygon
    let bestLen = 0, axisX = 1, axisZ = 0;
    for (let i = 0; i < m.poly.length; i++) {
      const p1 = m.poly[i], p2 = m.poly[(i + 1) % m.poly.length];
      const dx = p2[0] - p1[0], dz = p2[1] - p1[1];
      const l = Math.hypot(dx, dz);
      if (l > bestLen) { bestLen = l; axisX = dx / l; axisZ = dz / l; }
    }
    const yaw = Math.atan2(axisX, axisZ);
    const group = new THREE.Group();
    group.position.set(cx, baseY, cz);
    group.rotation.y = yaw;

    const plasterMat = new THREE.MeshStandardMaterial({ color: 0xf7f2e7, roughness: 0.85, metalness: 0.02 });
    const trimGreenMat = new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.5, metalness: 0.1 });
    const domeMat = new THREE.MeshStandardMaterial({ color: 0x0d9488, roughness: 0.32, metalness: 0.18 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.25, metalness: 0.85 });
    const archGlassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a4c, roughness: 0.25, metalness: 0.45 });
    const courtyardMat = new THREE.MeshStandardMaterial({ color: 0xe6dfd1, roughness: 0.9 });

    // Paved courtyard terrace sitting firmly in terrain
    const terrace = new THREE.Mesh(new THREE.BoxGeometry(30, 1.4, 42), courtyardMat);
    terrace.position.set(0, -0.45, 0);
    terrace.receiveShadow = true;
    group.add(terrace);

    // Low decorative perimeter courtyard wall
    const wallH = 1.25;
    const makeWall = (w, d, x, z) => {
      const wm = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), plasterMat);
      wm.position.set(x, 0.25 + wallH / 2, z);
      wm.castShadow = true;
      wm.receiveShadow = true;
      group.add(wm);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, 0.18, d + 0.14), trimGreenMat);
      cap.position.set(x, 0.25 + wallH + 0.09, z);
      group.add(cap);
    };
    makeWall(0.5, 42, -14.7, 0);
    makeWall(0.5, 42, 14.7, 0);
    makeWall(30, 0.5, 0, -20.7);
    // Front wall split for grand entrance
    makeWall(10, 0.5, -10, 20.7);
    makeWall(10, 0.5, 10, 20.7);

    // Main Prayer Hall
    const hallW = 22, hallD = 26, hallH = 8.4;
    const hall = new THREE.Mesh(new THREE.BoxGeometry(hallW, hallH, hallD), plasterMat);
    hall.position.set(0, 0.25 + hallH / 2, -2.5);
    hall.castShadow = true;
    hall.receiveShadow = true;
    group.add(hall);

    // Green cornice band & parapet merlons
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(hallW + 0.6, 0.9, hallD + 0.6), trimGreenMat);
    cornice.position.set(0, 0.25 + hallH - 0.15, -2.5);
    group.add(cornice);

    const parapet = new THREE.Mesh(new THREE.BoxGeometry(hallW + 0.2, 0.95, hallD + 0.2), plasterMat);
    parapet.position.set(0, 0.25 + hallH + 0.65, -2.5);
    group.add(parapet);

    // Octagonal drum + ribbed main emerald/turquoise dome
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 6.2, 2.8, 8), plasterMat);
    drum.position.set(0, 0.25 + hallH + 2.0, -2.5);
    drum.castShadow = true;
    group.add(drum);

    const drumBand = new THREE.Mesh(new THREE.CylinderGeometry(6.05, 6.05, 0.45, 8), trimGreenMat);
    drumBand.position.set(0, 0.25 + hallH + 3.25, -2.5);
    group.add(drumBand);

    const dome = new THREE.Mesh(new THREE.SphereGeometry(5.6, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.52), domeMat);
    dome.position.set(0, 0.25 + hallH + 3.3, -2.5);
    dome.castShadow = true;
    group.add(dome);

    // Secondary corner domes
    [[-7.5, -11], [7.5, -11], [-7.5, 6], [7.5, 6]].forEach(([dx, dz]) => {
      const sDrum = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.1, 1.1, 8), plasterMat);
      sDrum.position.set(dx, 0.25 + hallH + 1.15, dz);
      group.add(sDrum);
      const sDome = new THREE.Mesh(new THREE.SphereGeometry(1.95, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), domeMat);
      sDome.position.set(dx, 0.25 + hallH + 1.65, dz);
      group.add(sDome);
    });

    // Golden finial + crescent on main dome
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 2.6, 8), goldMat);
    spire.position.set(0, 0.25 + hallH + 9.7, -2.5);
    group.add(spire);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), goldMat);
    orb.position.set(0, 0.25 + hallH + 9.8, -2.5);
    group.add(orb);
    const cres = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.1, 8, 16, Math.PI * 1.45), goldMat);
    cres.position.set(0, 0.25 + hallH + 11.2, -2.5);
    cres.rotation.z = Math.PI * 0.3;
    group.add(cres);

    // Arched windows along both sides
    [-1, 1].forEach((side) => {
      for (let wz = -10.5; wz <= 5.5; wz += 4.0) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.35, 3.6, 2.0), trimGreenMat);
        frame.position.set(side * (hallW / 2 + 0.08), 4.4, wz);
        group.add(frame);
        const glass = new THREE.Mesh(new THREE.BoxGeometry(0.42, 2.9, 1.4), archGlassMat);
        glass.position.set(side * (hallW / 2 + 0.1), 4.3, wz);
        group.add(glass);
      }
    });

    // Front arched entrance portico
    const portico = new THREE.Mesh(new THREE.BoxGeometry(10.5, 6.2, 4.2), plasterMat);
    portico.position.set(0, 0.25 + 3.1, 12.2);
    portico.castShadow = true;
    group.add(portico);
    const door = new THREE.Mesh(new THREE.BoxGeometry(3.8, 4.6, 0.4), archGlassMat);
    door.position.set(0, 2.6, 14.2);
    group.add(door);
    const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(5.0, 5.2, 0.28), trimGreenMat);
    doorFrame.position.set(0, 2.8, 14.25);
    group.add(doorFrame);

    // Tall Authentic Maghrebi Square Minaret (southeast corner facing RN 18)
    const mx = 10.6, mz = 14.0;
    const minShaft = new THREE.Mesh(new THREE.BoxGeometry(4.6, 24.5, 4.6), plasterMat);
    minShaft.position.set(mx, 0.25 + 12.25, mz);
    minShaft.castShadow = true;
    group.add(minShaft);

    // Green mosaic vertical stripes on minaret faces
    const minStripe = new THREE.Mesh(new THREE.BoxGeometry(4.72, 1.1, 4.72), trimGreenMat);
    minStripe.position.set(mx, 23.4, mz);
    group.add(minStripe);
    const minLowerStripe = new THREE.Mesh(new THREE.BoxGeometry(4.72, 0.7, 4.72), trimGreenMat);
    minLowerStripe.position.set(mx, 14.0, mz);
    group.add(minLowerStripe);

    // Minaret balcony gallery
    const balcony = new THREE.Mesh(new THREE.BoxGeometry(6.0, 1.35, 6.0), plasterMat);
    balcony.position.set(mx, 24.6, mz);
    balcony.castShadow = true;
    group.add(balcony);
    const balTrim = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.35, 6.2), trimGreenMat);
    balTrim.position.set(mx, 25.3, mz);
    group.add(balTrim);

    // Lantern turret + green mini dome + golden crescent
    const lantern = new THREE.Mesh(new THREE.BoxGeometry(2.8, 5.0, 2.8), plasterMat);
    lantern.position.set(mx, 27.5, mz);
    lantern.castShadow = true;
    group.add(lantern);
    const minDome = new THREE.Mesh(new THREE.SphereGeometry(1.45, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), domeMat);
    minDome.position.set(mx, 30.0, mz);
    group.add(minDome);
    const minSpire = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 2.4, 8), goldMat);
    minSpire.position.set(mx, 32.1, mz);
    group.add(minSpire);
    const minCres = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.08, 8, 14, Math.PI * 1.45), goldMat);
    minCres.position.set(mx, 33.4, mz);
    minCres.rotation.z = Math.PI * 0.3;
    group.add(minCres);

    scene.add(group);
    addBoxCollider(cx, cz, 14, 17);
  }
  buildMosque();

  // ---------------------------------------------------------------------------
  // Hero Landmark #2: Unbranded Blue & Yellow Fuel Station (NO LOGO / NO BRAND)
  // ---------------------------------------------------------------------------
  function buildFuelStation() {
    const f = DATA.fuel;
    const fx = f.x, fz = f.z;
    const baseY = getTerrainHeight(fx, fz);
    const roadYaw = Math.atan2(f.tx, f.tz);

    const group = new THREE.Group();
    group.position.set(fx, baseY, fz);
    // With rotation.y = atan2(tx, tz):
    //   local +Z = (tx, tz) -> East along RN 18
    //   local +X = (tz, -tx) -> North (TOWARD RN 18!)
    //   local -X = (-tz, tx) -> South (away from RN 18!)
    group.rotation.y = roadYaw;

    const royalBlueMat = new THREE.MeshStandardMaterial({ color: 0x0b4da2, roughness: 0.34, metalness: 0.25 });
    const brightYellowMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3, metalness: 0.14 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.55 });
    const roofDeckMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.85 });
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.92 });
    const apronMat = new THREE.MeshStandardMaterial({ color: 0x454b54, roughness: 0.9 });
    const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.7 });
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xfefce8 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.16, metalness: 0.55 });

    // Paved asphalt forecourt connecting cleanly up to RN 18 without poking over the curb
    const forecourt = new THREE.Mesh(new THREE.BoxGeometry(28, 0.28, 30), apronMat);
    forecourt.position.set(2.5, -0.02, 0);
    forecourt.receiveShadow = true;
    group.add(forecourt);

    // Concrete raised canopy slab
    const slab = new THREE.Mesh(new THREE.BoxGeometry(17.5, 0.48, 25), concreteMat);
    slab.position.set(0, 0.08, 0);
    slab.receiveShadow = true;
    group.add(slab);

    // High Unbranded Blue & Yellow Canopy (ZERO logos, ZERO text!)
    const canopyH = 5.6;
    const canopyW = 14.5;
    const canopyL = 22.0;

    // White soffit underside + main structural roof
    const canopyCore = new THREE.Mesh(new THREE.BoxGeometry(canopyW, 0.55, canopyL), whiteMat);
    canopyCore.position.set(0, canopyH, 0);
    canopyCore.castShadow = true;
    canopyCore.receiveShadow = true;
    group.add(canopyCore);

    // Royal Blue outer fascia band
    const fasciaBlue = new THREE.Mesh(new THREE.BoxGeometry(canopyW + 0.38, 1.05, canopyL + 0.38), royalBlueMat);
    fasciaBlue.position.set(0, canopyH + 0.45, 0);
    fasciaBlue.castShadow = true;
    group.add(fasciaBlue);

    // Crisp Golden-Yellow accent stripe along bottom of fascia
    const fasciaYellow = new THREE.Mesh(new THREE.BoxGeometry(canopyW + 0.48, 0.34, canopyL + 0.48), brightYellowMat);
    fasciaYellow.position.set(0, canopyH - 0.18, 0);
    group.add(fasciaYellow);

    // Cool grey flat canopy roof deck on top (prevents solid yellow flood from aerial view)
    const roofDeck = new THREE.Mesh(new THREE.BoxGeometry(canopyW - 0.2, 0.14, canopyL - 0.2), roofDeckMat);
    roofDeck.position.set(0, canopyH + 0.99, 0);
    group.add(roofDeck);

    // Recessed soffit LED panels
    for (let lx = -4; lx <= 4; lx += 4) {
      for (let lz = -7; lz <= 7; lz += 7) {
        const led = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 2.2), ledMat);
        led.rotation.x = Math.PI / 2;
        led.position.set(lx, canopyH - 0.3, lz);
        group.add(led);
      }
    }

    // 4 Sturdy Blue & Yellow Columns
    const colOffsets = [[-4.2, -7.2], [-4.2, 7.2], [4.2, -7.2], [4.2, 7.2]];
    colOffsets.forEach(([cx, cz]) => {
      const colMesh = new THREE.Mesh(new THREE.BoxGeometry(0.62, canopyH, 0.62), whiteMat);
      colMesh.position.set(cx, canopyH / 2, cz);
      colMesh.castShadow = true;
      group.add(colMesh);

      const baseSleeve = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.35, 0.76), royalBlueMat);
      baseSleeve.position.set(cx, 0.7, cz);
      group.add(baseSleeve);

      const ringY = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.22, 0.8), brightYellowMat);
      ringY.position.set(cx, 1.45, cz);
      group.add(ringY);

      const wx = fx + cx * Math.cos(roadYaw) + cz * Math.sin(roadYaw);
      const wz = fz - cx * Math.sin(roadYaw) + cz * Math.cos(roadYaw);
      addCircleCollider(wx, wz, 0.85);
    });

    // 3 Fuel Pump Islands with 6 unbranded blue & yellow dispensers
    [-6.0, 0, 6.0].forEach((iz) => {
      const island = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.28, 1.5), concreteMat);
      island.position.set(0, 0.26, iz);
      island.receiveShadow = true;
      group.add(island);

      [-3.5, 3.5].forEach((bx) => {
        const bollard = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.85, 8), brightYellowMat);
        bollard.position.set(bx, 0.62, iz);
        group.add(bollard);
      });

      [-1.9, 1.9].forEach((px) => {
        const pump = new THREE.Group();
        pump.position.set(px, 0.4, iz);
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.85, 0.56), whiteMat);
        body.position.y = 0.92;
        body.castShadow = true;
        pump.add(body);
        const sideB = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.5, 0.58), royalBlueMat);
        sideB.position.y = 1.68;
        pump.add(sideB);
        const bandY = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.24, 0.6), brightYellowMat);
        bandY.position.y = 0.5;
        pump.add(bandY);
        const screen = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.6), darkMetalMat);
        screen.position.y = 1.25;
        pump.add(screen);
        group.add(pump);
      });
    });

    // Unbranded station service shop BEHIND canopy (-X = South, facing RN 18!)
    const shop = new THREE.Group();
    shop.position.set(-12.2, 0.1, -1.0);
    const sBody = new THREE.Mesh(new THREE.BoxGeometry(7.0, 4.1, 14.0), whiteMat);
    sBody.position.y = 2.05;
    sBody.castShadow = true;
    sBody.receiveShadow = true;
    shop.add(sBody);
    const sBlue = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.9, 14.2), royalBlueMat);
    sBlue.position.y = 3.85;
    shop.add(sBlue);
    const sYel = new THREE.Mesh(new THREE.BoxGeometry(7.26, 0.24, 14.26), brightYellowMat);
    sYel.position.y = 3.35;
    shop.add(sYel);
    // Glass storefront facing NORTH (+X, toward pumps & RN 18)
    const sGlass = new THREE.Mesh(new THREE.BoxGeometry(0.25, 2.3, 8.6), glassMat);
    sGlass.position.set(3.48, 1.35, 0);
    shop.add(sGlass);
    group.add(shop);

    const swx = fx + (-12.2) * Math.cos(roadYaw) + (-1.0) * Math.sin(roadYaw);
    const swz = fz - (-12.2) * Math.sin(roadYaw) + (-1.0) * Math.cos(roadYaw);
    addCircleCollider(swx, swz, 5.2);

    // White LPG storage tank (matches real OSM fuel:lpg=yes)
    if (f.has_lpg) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 4.6, 14), whiteMat);
      tank.rotation.x = Math.PI / 2;
      tank.position.set(-10.5, 1.25, 11.2);
      tank.castShadow = true;
      group.add(tank);
      const tBand = new THREE.Mesh(new THREE.CylinderGeometry(0.98, 0.98, 0.35, 14), brightYellowMat);
      tBand.rotation.x = Math.PI / 2;
      tBand.position.set(-10.5, 1.25, 11.2);
      group.add(tBand);
    }

    // Tall unbranded roadside totem at RN 18 frontage (+X = North, West corner)
    const totem = new THREE.Group();
    totem.position.set(13.8, 0.05, -11.5);
    const tBase = new THREE.Mesh(new THREE.BoxGeometry(1.3, 7.6, 2.4), royalBlueMat);
    tBase.position.y = 3.8;
    tBase.castShadow = true;
    totem.add(tBase);
    [5.8, 4.8, 3.8].forEach((hy, idx) => {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.56, 2.0), idx === 0 ? brightYellowMat : whiteMat);
      panel.position.y = hy;
      totem.add(panel);
    });
    const tTopY = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.85, 2.5), brightYellowMat);
    tTopY.position.y = 7.4;
    totem.add(tTopY);
    group.add(totem);

    scene.add(group);
  }
  buildFuelStation();

  // ---------------------------------------------------------------------------
  // Build 237 Real Surrounding OSM Buildings & Houses
  // ---------------------------------------------------------------------------
  const facadeMats = [
    new THREE.MeshStandardMaterial({ map: makeFacadeTexture("#ece4d6", "#d2c5b0", 2, 3), roughness: 0.86 }),
    new THREE.MeshStandardMaterial({ map: makeFacadeTexture("#e3d2bc", "#c6b196", 2, 4), roughness: 0.88 }),
    new THREE.MeshStandardMaterial({ map: makeFacadeTexture("#dcd9d2", "#b7b3ab", 3, 4), roughness: 0.88 }),
    new THREE.MeshStandardMaterial({ map: makeFacadeTexture("#e6c9b3", "#c9a68b", 2, 3), roughness: 0.88 }),
    new THREE.MeshStandardMaterial({ map: makeFacadeTexture("#e8e4dc", "#b8b4aa", 1, 3), roughness: 0.85 })
  ];
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x8d867c, roughness: 0.94 });
  const roofTerraMat = new THREE.MeshStandardMaterial({ color: 0xa45d42, roughness: 0.88 });
  const waterTankMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.4 });

  // Skip OSM roof polygon 1210790893 because our custom Blue & Yellow Fuel Canopy sits there
  // Skip 1210790837 which overlaps our fuel forecourt entrance side
  const SKIP_BLDG_IDS = new Set(["1210790893", "1210790837"]);

  const bldgGroup = new THREE.Group();
  DATA.buildings.forEach((b, idx) => {
    if (SKIP_BLDG_IDS.has(b.id)) return;
    if (b.poly.length < 3) return;
    // Also skip any tiny duplicate inside fuel station canopy zone
    if (Math.hypot(b.cx - DATA.fuel.x, b.cz - DATA.fuel.z) < 16) return;

    const baseY = getTerrainHeight(b.cx, b.cz);
    const shape = new THREE.Shape();
    let maxR = 0;
    b.poly.forEach(([x, z], i) => {
      const lx = x - b.cx;
      const lz = z - b.cz;
      maxR = Math.max(maxR, Math.hypot(lx, lz));
      if (i === 0) shape.moveTo(lx, -lz);
      else shape.lineTo(lx, -lz);
    });
    shape.closePath();

    const depth = b.h + 3.2; // Skirt underground so hillsides never show gaps
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);

    // Fix UVs so facade textures tile nicely along meters
    const uv = geo.attributes.uv;
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, uv.getX(k) * 0.08, uv.getY(k) * 0.14);
    }

    const wallMat = facadeMats[idx % facadeMats.length];
    const rMat = idx % 5 === 0 ? roofTerraMat : roofMat;
    const mesh = new THREE.Mesh(geo, [rMat, wallMat]);
    mesh.position.set(b.cx, baseY - 3.0, b.cz);
    mesh.castShadow = Math.abs(b.cx) < 280 && Math.abs(b.cz) < 220;
    mesh.receiveShadow = true;
    bldgGroup.add(mesh);

    // Occasional blue rooftop water tank (authentic Algerian touch!)
    if (b.h > 5.5 && idx % 4 === 0) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 1.3, 8), waterTankMat);
      tank.position.set(b.cx + 1.1, baseY + b.h + 0.8, b.cz);
      bldgGroup.add(tank);
    }

    // Simple fast circle collider for nearby village buildings
    if (Math.abs(b.cx) < 380 && Math.abs(b.cz) < 320) {
      addCircleCollider(b.cx, b.cz, Math.min(maxR * 0.72, 12));
    }
  });
  scene.add(bldgGroup);

  // ---------------------------------------------------------------------------
  // Mediterranean Olive & Cypress Trees (InstancedMesh for Blazing FPS)
  // ---------------------------------------------------------------------------
  let treeGroup = new THREE.Group();
  scene.add(treeGroup);

  function pointNearAnyRoad(x, z, minD) {
    const minD2 = minD * minD;
    for (let i = 0; i < DATA.roads.length; i++) {
      const pts = DATA.roads[i].pts;
      for (let j = 0; j < pts.length - 1; j++) {
        const x0 = pts[j][0], z0 = pts[j][1];
        const x1 = pts[j + 1][0], z1 = pts[j + 1][1];
        const dx = x1 - x0, dz = z1 - z0;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-4) continue;
        const t = Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / l2));
        const px = x0 + t * dx, pz = z0 + t * dz;
        const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (d2 < minD2) return true;
      }
    }
    return false;
  }

  function pointNearLandmark(x, z) {
    if (Math.hypot(x - DATA.mosque.cx, z - DATA.mosque.cz) < 28) return true;
    if (Math.hypot(x - DATA.fuel.x, z - DATA.fuel.z) < 32) return true;
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      if (Math.hypot(x - b.cx, z - b.cz) < 11) return true;
    }
    return false;
  }

  function buildTrees(count) {
    scene.remove(treeGroup);
    treeGroup = new THREE.Group();
    const spots = [];
    for (let i = 0; i < count * 5 && spots.length < count; i++) {
      const x = (hash2(i * 1.13 + 7) - 0.5) * 900;
      const z = (hash2(i * 2.41 + 19) - 0.5) * 840;
      if (pointNearAnyRoad(x, z, 9.5)) continue;
      if (pointNearLandmark(x, z)) continue;
      const s = 0.75 + hash2(i * 3.7) * 0.65;
      spots.push({ x, z, y: getTerrainHeight(x, z), s, cypress: i % 3 === 0 });
    }
    if (!spots.length) return;

    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.6, 5);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5d4632, roughness: 0.95 });
    const oliveGeo = new THREE.DodecahedronGeometry(2.1, 0);
    const oliveMat = new THREE.MeshStandardMaterial({ color: 0x597343, roughness: 0.88 });
    const cypressGeo = new THREE.ConeGeometry(1.15, 6.2, 6);
    const cypressMat = new THREE.MeshStandardMaterial({ color: 0x2f5a32, roughness: 0.9 });

    const oliveSpots = spots.filter((p) => !p.cypress);
    const cypressSpots = spots.filter((p) => p.cypress);

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
    const olives = new THREE.InstancedMesh(oliveGeo, oliveMat, Math.max(1, oliveSpots.length));
    const cypresses = new THREE.InstancedMesh(cypressGeo, cypressMat, Math.max(1, cypressSpots.length));
    const dummy = new THREE.Object3D();

    spots.forEach((p, idx) => {
      dummy.position.set(p.x, p.y + 1.1 * p.s, p.z);
      dummy.scale.set(p.s, p.s, p.s);
      dummy.rotation.set(0, idx * 1.3, 0);
      dummy.updateMatrix();
      trunks.setMatrixAt(idx, dummy.matrix);
    });
    oliveSpots.forEach((p, idx) => {
      dummy.position.set(p.x, p.y + 3.0 * p.s, p.z);
      dummy.scale.set(p.s * 1.15, p.s * 0.85, p.s * 1.15);
      dummy.rotation.set(0, idx * 0.9, 0);
      dummy.updateMatrix();
      olives.setMatrixAt(idx, dummy.matrix);
    });
    cypressSpots.forEach((p, idx) => {
      dummy.position.set(p.x, p.y + 4.4 * p.s, p.z);
      dummy.scale.set(p.s, p.s * 1.1, p.s);
      dummy.rotation.set(0, idx * 0.7, 0);
      dummy.updateMatrix();
      cypresses.setMatrixAt(idx, dummy.matrix);
    });

    treeGroup.add(trunks);
    if (oliveSpots.length) treeGroup.add(olives);
    if (cypressSpots.length) treeGroup.add(cypresses);
    scene.add(treeGroup);
  }
  buildTrees(QUALITY_PRESETS[currentQuality].trees);

  // ---------------------------------------------------------------------------
  // Drivable Car Model (Front = +Z, Rear = -Z)
  // ---------------------------------------------------------------------------
  const carRoot = new THREE.Group();
  const carBody = new THREE.Group();
  carRoot.add(carBody);

  const paintMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.25, metalness: 0.65 });
  const darkTrimMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.25 });
  const glassCarMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.85 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.92 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.28, metalness: 0.85 });
  const headLightMat = new THREE.MeshBasicMaterial({ color: 0xfffde7 });
  const tailLightMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, emissive: 0x7f1d1d, emissiveIntensity: 0.5 });

  // Lower chassis
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.58, 4.32), paintMat);
  chassis.position.y = 0.64;
  chassis.castShadow = true;
  carBody.add(chassis);

  // Hood slope / bumper detail
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.28, 0.28), darkTrimMat);
  frontBumper.position.set(0, 0.42, 2.1);
  carBody.add(frontBumper);
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.28, 0.28), darkTrimMat);
  rearBumper.position.set(0, 0.42, -2.1);
  carBody.add(rearBumper);

  // Cabin greenhouse
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.54, 2.15), glassCarMat);
  cabin.position.set(0, 1.16, -0.18);
  cabin.castShadow = true;
  carBody.add(cabin);

  // Roof cap
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.11, 1.65), paintMat);
  roof.position.set(0, 1.46, -0.22);
  roof.castShadow = true;
  carBody.add(roof);

  // Side mirrors
  [-0.98, 0.98].forEach((mx) => {
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.11, 0.18), paintMat);
    mirror.position.set(mx, 0.98, 0.62);
    carBody.add(mirror);
  });

  // Headlights (+Z front)
  [-0.64, 0.64].forEach((hx) => {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.08), headLightMat);
    hl.position.set(hx, 0.72, 2.16);
    carBody.add(hl);
  });
  // Grille
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.22, 0.07), darkTrimMat);
  grille.position.set(0, 0.63, 2.16);
  carBody.add(grille);

  // Tail/Brake lights (-Z rear)
  const brakeLights = [];
  [-0.64, 0.64].forEach((tx) => {
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.08), tailLightMat);
    tl.position.set(tx, 0.75, -2.16);
    carBody.add(tl);
    brakeLights.push(tl);
  });

  // Subtle neutral rear license strip
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.12, 0.05), new THREE.MeshBasicMaterial({ color: 0xe5e7eb }));
  plate.position.set(0, 0.56, -2.17);
  carBody.add(plate);

  // 4 Steerable & Rotating Wheels
  const wheelMeshes = [];
  const frontWheelPivots = [];
  const wheelPositions = [
    { x: 0.92, z: 1.32, front: true },
    { x: -0.92, z: 1.32, front: true },
    { x: 0.92, z: -1.32, front: false },
    { x: -0.92, z: -1.32, front: false }
  ];
  const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 16);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.28, 12);
  rimGeo.rotateZ(Math.PI / 2);

  wheelPositions.forEach((wp) => {
    const pivot = new THREE.Group();
    pivot.position.set(wp.x, 0.36, wp.z);
    const wSpin = new THREE.Group();
    wSpin.add(new THREE.Mesh(tireGeo, tireMat));
    wSpin.add(new THREE.Mesh(rimGeo, rimMat));
    pivot.add(wSpin);
    carRoot.add(pivot);
    wheelMeshes.push(wSpin);
    if (wp.front) frontWheelPivots.push(pivot);
  });

  scene.add(carRoot);

  // ---------------------------------------------------------------------------
  // Vehicle State & Physics (Smooth Arcade Driving)
  // ---------------------------------------------------------------------------
  const carState = {
    x: DATA.spawn.x,
    z: DATA.spawn.z,
    y: getTerrainHeight(DATA.spawn.x, DATA.spawn.z) + 0.24,
    yaw: DATA.spawn.yaw,
    speed: 0, // m/s (+ forward, - reverse)
    steerAngle: 0,
    wheelRot: 0,
    bodyPitch: 0,
    bodyRoll: 0
  };

  function placeCar(x, z, yaw) {
    carState.x = x;
    carState.z = z;
    carState.y = getTerrainHeight(x, z) + 0.24;
    carState.yaw = yaw;
    carState.speed = 0;
    carState.steerAngle = 0;
    carState.bodyPitch = 0;
    carState.bodyRoll = 0;
    updateCarTransform(0.016);
    snapCamera();
  }

  // Input state (multi-touch + keyboard unified)
  const input = { left: false, right: false, gas: false, brake: false, handbrake: false };

  function bindTouchButton(id, key) {
    const btn = document.getElementById(id);
    if (!btn) return;
    const set = (val) => {
      input[key] = val;
      btn.classList.toggle("pressed", val);
    };
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      set(true);
    });
    btn.addEventListener("pointerup", (e) => { e.preventDefault(); set(false); });
    btn.addEventListener("pointercancel", (e) => { e.preventDefault(); set(false); });
    btn.addEventListener("lostpointercapture", () => set(false));
  }
  bindTouchButton("btn-left", "left");
  bindTouchButton("btn-right", "right");
  bindTouchButton("btn-gas", "gas");
  bindTouchButton("btn-brake", "brake");
  bindTouchButton("btn-handbrake", "handbrake");

  window.addEventListener("keydown", (e) => {
    const k = e.code;
    if (k === "KeyA" || k === "ArrowLeft") input.left = true;
    if (k === "KeyD" || k === "ArrowRight") input.right = true;
    if (k === "KeyW" || k === "ArrowUp") input.gas = true;
    if (k === "KeyS" || k === "ArrowDown") input.brake = true;
    if (k === "Space") { input.handbrake = true; e.preventDefault(); }
    if (k === "KeyC") toggleCamera();
    if (k === "KeyR") placeCar(DATA.spawn.x, DATA.spawn.z, DATA.spawn.yaw);
  });
  window.addEventListener("keyup", (e) => {
    const k = e.code;
    if (k === "KeyA" || k === "ArrowLeft") input.left = false;
    if (k === "KeyD" || k === "ArrowRight") input.right = false;
    if (k === "KeyW" || k === "ArrowUp") input.gas = false;
    if (k === "KeyS" || k === "ArrowDown") input.brake = false;
    if (k === "Space") input.handbrake = false;
  });

  // ---------------------------------------------------------------------------
  // Camera Controller (Chase behind car by default, Hood, Drone)
  // ---------------------------------------------------------------------------
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();

  function getDesiredCamera() {
    const fx = Math.sin(carState.yaw);
    const fz = Math.cos(carState.yaw);
    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();

    if (camMode === 0) {
      // Smooth rear chase camera showing RN 18 & landmarks ahead
      const dist = 9.4 + Math.min(2.2, Math.abs(carState.speed) * 0.06);
      const cx = carState.x - fx * dist;
      const cz = carState.z - fz * dist;
      const groundAtCam = getTerrainHeight(cx, cz);
      const cy = Math.max(carState.y + 4.1, groundAtCam + 2.5);
      pos.set(cx, cy, cz);
      look.set(carState.x + fx * 8.0, carState.y + 1.55, carState.z + fz * 8.0);
    } else if (camMode === 1) {
      // Close hood view
      pos.set(carState.x + fx * 1.15, carState.y + 1.65, carState.z + fz * 1.15);
      look.set(carState.x + fx * 28.0, carState.y + 1.4, carState.z + fz * 28.0);
    } else {
      // Elevated drone overview of Oued Harbil
      const cx = carState.x - fx * 34;
      const cz = carState.z - fz * 34;
      pos.set(cx, Math.max(carState.y + 38, getTerrainHeight(cx, cz) + 22), cz);
      look.set(carState.x + fx * 10, carState.y + 1.0, carState.z + fz * 10);
    }
    return { pos, look };
  }

  function snapCamera() {
    const d = getDesiredCamera();
    camPos.copy(d.pos);
    camLook.copy(d.look);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
  }

  function toggleCamera() {
    camMode = (camMode + 1) % 3;
    snapCamera();
  }

  // ---------------------------------------------------------------------------
  // Quality Manager
  // ---------------------------------------------------------------------------
  function applyQuality(qKey) {
    currentQuality = qKey;
    const q = QUALITY_PRESETS[qKey];
    renderer.setPixelRatio(q.pixelRatio);
    renderer.shadowMap.enabled = q.shadows;
    sunLight.castShadow = q.shadows;
    if (q.shadows) {
      sunLight.shadow.mapSize.set(q.shadowSize, q.shadowSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
    }
    scene.fog.density = q.fogDensity;
    camera.far = q.far;
    camera.updateProjectionMatrix();
    streetLightGroup.visible = q.streetLights;
    buildTerrain(q.terrainSegs);
    buildTrees(q.trees);
    if (qualityBtn) qualityBtn.textContent = q.label;
    document.querySelectorAll(".q-chip").forEach((el) => {
      el.classList.toggle("active", el.dataset.q === qKey);
    });
  }

  document.querySelectorAll(".q-chip").forEach((el) => {
    el.addEventListener("click", () => applyQuality(el.dataset.q));
  });
  qualityBtn.addEventListener("click", () => {
    const order = ["low", "medium", "high"];
    const next = order[(order.indexOf(currentQuality) + 1) % order.length];
    applyQuality(next);
  });

  // Landmark quick jump buttons (guaranteed on RN 18 facing the landmark)
  document.getElementById("btn-jump-mosque").addEventListener("click", () => {
    // Place on RN 18 slightly southeast of Mosque, facing northwest toward Mosque
    placeCar(-85, -18, Math.atan2(-0.82, -0.57));
  });
  document.getElementById("btn-jump-fuel").addEventListener("click", () => {
    // Place on RN 18 just west of Fuel Station, facing east-southeast toward Fuel Station
    placeCar(72, 45, Math.atan2(0.95, 0.31));
  });
  document.getElementById("btn-reset").addEventListener("click", () => {
    placeCar(DATA.spawn.x, DATA.spawn.z, DATA.spawn.yaw);
  });
  document.getElementById("btn-cam").addEventListener("click", toggleCamera);

  document.getElementById("btn-start").addEventListener("click", () => {
    started = true;
    splashEl.classList.add("hidden");
    hudEl.classList.remove("hidden");
    // Try fullscreen politely on mobile devices
    if (document.documentElement.requestFullscreen && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  });

  // Expose debug handle for automated verification testing
  window.__OUED_HARBIL__ = {
    start: () => {
      started = true;
      splashEl.classList.add("hidden");
      hudEl.classList.remove("hidden");
    },
    placeCar,
    setCamMode: (m) => { camMode = m; snapCamera(); },
    setInput: (k, v) => { input[k] = v; },
    getState: () => ({
      x: carState.x,
      y: carState.y,
      z: carState.z,
      yaw: carState.yaw,
      speedKmh: Math.abs(carState.speed * 3.6),
      camMode,
      quality: currentQuality,
      buildings: DATA.buildings.length,
      roads: DATA.roads.length,
      mosque: DATA.mosque,
      fuel: DATA.fuel
    }),
    lookAtHeroOverview: () => {
      camera.position.set(-40, 95, 195);
      camera.lookAt(10, 0, 10);
      camPos.copy(camera.position);
      camLook.set(10, 0, 10);
      camMode = 99; // manual inspect lock
    },
    lookAtMosque: () => {
      const m = DATA.mosque;
      const my = getTerrainHeight(m.cx, m.cz);
      camera.position.set(m.cx + 38, my + 17, m.cz + 46);
      camera.lookAt(m.cx, my + 8, m.cz);
      camMode = 99;
    },
    lookAtFuel: () => {
      const f = DATA.fuel;
      const fy = getTerrainHeight(f.x, f.z);
      camera.position.set(f.x - 32, fy + 10, f.z - 28);
      camera.lookAt(f.x + 2, fy + 3, f.z + 2);
      camMode = 99;
    }
  };

  // ---------------------------------------------------------------------------
  // Physics Step & Collision Resolution
  // ---------------------------------------------------------------------------
  function stepPhysics(dt) {
    const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const targetSteer = steerInput * 0.46;
    carState.steerAngle += (targetSteer - carState.steerAngle) * Math.min(1, dt * 11);

    const maxFwd = 34; // ~122 km/h
    const maxRev = -11; // ~40 km/h
    const accel = 14.5;
    const brakeDecel = 24.0;

    if (input.gas) {
      carState.speed += accel * dt;
    } else if (input.brake) {
      if (carState.speed > 0.8) {
        carState.speed -= brakeDecel * dt;
      } else {
        carState.speed -= 9.0 * dt;
      }
    } else {
      // Natural rolling + aero drag
      const drag = Math.abs(carState.speed) * 0.14 + 2.4;
      if (Math.abs(carState.speed) <= drag * dt) carState.speed = 0;
      else carState.speed -= Math.sign(carState.speed) * drag * dt;
    }

    if (input.handbrake) {
      const hb = 28 * dt;
      if (Math.abs(carState.speed) <= hb) carState.speed = 0;
      else carState.speed -= Math.sign(carState.speed) * hb;
    }

    carState.speed = Math.max(maxRev, Math.min(maxFwd, carState.speed));

    // Speed-sensitive steering yaw rate
    const speedFactor = Math.min(1, Math.abs(carState.speed) / 4.2);
    const highSpeedDamp = 1 / (1 + Math.abs(carState.speed) * 0.025);
    const dirSign = carState.speed >= -0.05 ? 1 : -1;
    const turnRate = carState.steerAngle * 2.55 * speedFactor * highSpeedDamp * dirSign;
    carState.yaw += turnRate * dt;

    // Move along forward vector (+Z local)
    const fx = Math.sin(carState.yaw);
    const fz = Math.cos(carState.yaw);
    carState.x += fx * carState.speed * dt;
    carState.z += fz * carState.speed * dt;

    // Soft world clamp (±460m keeps player smoothly inside extended valley)
    const LIMIT = 460;
    let outOfBounds = false;
    if (carState.x < -LIMIT) { carState.x = -LIMIT; carState.speed *= 0.4; outOfBounds = true; }
    if (carState.x > LIMIT) { carState.x = LIMIT; carState.speed *= 0.4; outOfBounds = true; }
    if (carState.z < -LIMIT) { carState.z = -LIMIT; carState.speed *= 0.4; outOfBounds = true; }
    if (carState.z > LIMIT) { carState.z = LIMIT; carState.speed *= 0.4; outOfBounds = true; }
    boundaryToastEl.classList.toggle("hidden", !outOfBounds);

    // Simple smooth collision resolution against buildings, mosque, fuel pillars
    const carR = 1.65;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.type === "circle") {
        const dx = carState.x - c.cx;
        const dz = carState.z - c.cz;
        const minD = carR + c.r;
        const d2 = dx * dx + dz * dz;
        if (d2 < minD * minD && d2 > 1e-4) {
          const d = Math.sqrt(d2);
          const push = minD - d;
          carState.x += (dx / d) * push;
          carState.z += (dz / d) * push;
          carState.speed *= 0.45;
        }
      } else {
        const dx = Math.max(-c.hx, Math.min(c.hx, carState.x - c.cx));
        const dz = Math.max(-c.hz, Math.min(c.hz, carState.z - c.cz));
        const px = c.cx + dx;
        const pz = c.cz + dz;
        const rx = carState.x - px;
        const rz = carState.z - pz;
        const d2 = rx * rx + rz * rz;
        if (d2 < carR * carR && d2 > 1e-5) {
          const d = Math.sqrt(d2);
          const push = carR - d;
          carState.x += (rx / d) * push;
          carState.z += (rz / d) * push;
          carState.speed *= 0.45;
        }
      }
    }

    // Suspension pitch & roll feel
    const targetPitch = (input.brake && carState.speed > 1 ? 0.045 : input.gas ? -0.025 : 0);
    const targetRoll = -steerInput * Math.min(1, Math.abs(carState.speed) / 14) * 0.055;
    carState.bodyPitch += (targetPitch - carState.bodyPitch) * Math.min(1, dt * 8);
    carState.bodyRoll += (targetRoll - carState.bodyRoll) * Math.min(1, dt * 8);

    // Wheel spin
    carState.wheelRot += (carState.speed * dt) / 0.36;

    // Brake light glow intensity
    const braking = input.brake || input.handbrake;
    tailLightMat.emissiveIntensity = braking ? 2.6 : 0.45;
    tailLightMat.color.setHex(braking ? 0xff2222 : 0x991b1b);

    updateCarTransform(dt);
  }

  const _up = new THREE.Vector3(0, 1, 0);
  const _targetPos = new THREE.Vector3();

  function updateCarTransform(dt) {
    const gy = getTerrainHeight(carState.x, carState.z) + 0.22;
    carState.y += (gy - carState.y) * Math.min(1, dt * 18);

    const n = getTerrainNormal(carState.x, carState.z);
    carRoot.position.set(carState.x, carState.y, carState.z);

    // Align up vector to terrain normal while keeping heading yaw
    const fwd = new THREE.Vector3(Math.sin(carState.yaw), 0, Math.cos(carState.yaw));
    const right = new THREE.Vector3().crossVectors(n, fwd).normalize();
    const realFwd = new THREE.Vector3().crossVectors(right, n).normalize();
    const m = new THREE.Matrix4().makeBasis(right, n, realFwd);
    carRoot.quaternion.setFromRotationMatrix(m);

    carBody.rotation.x = carState.bodyPitch;
    carBody.rotation.z = carState.bodyRoll;

    frontWheelPivots.forEach((p) => { p.rotation.y = carState.steerAngle; });
    wheelMeshes.forEach((w) => { w.rotation.x = carState.wheelRot; });

    // Move shadow frustum with car for razor-sharp shadows everywhere!
    sunLight.position.set(carState.x + 115, carState.y + 165, carState.z - 105);
    sunLight.target.position.set(carState.x, carState.y, carState.z);
  }

  // ---------------------------------------------------------------------------
  // Minimap Renderer (Real OSM Roads, Mosque, Fuel Station, Player Arrow)
  // ---------------------------------------------------------------------------
  const MAP_RANGE = 290; // meters half-width shown on minimap
  function drawMinimap() {
    const w = minimapCanvas.width;
    const h = minimapCanvas.height;
    const cx = w / 2, cy = h / 2;
    const sc = (w * 0.48) / MAP_RANGE;

    mctx.fillStyle = "#182433";
    mctx.fillRect(0, 0, w, h);

    // Helper: world -> minimap centered on player
    const toMap = (wx, wz) => [cx + (wx - carState.x) * sc, cy + (wz - carState.z) * sc];

    // Local roads
    mctx.strokeStyle = "#4b5c70";
    mctx.lineWidth = 1.6;
    DATA.roads.forEach((r) => {
      if (r.kind === "rn18") return;
      mctx.beginPath();
      r.pts.forEach(([x, z], i) => {
        const [mx, my] = toMap(x, z);
        if (i === 0) mctx.moveTo(mx, my);
        else mctx.lineTo(mx, my);
      });
      mctx.stroke();
    });

    // RN 18 highlighted in amber/white
    mctx.strokeStyle = "#facc15";
    mctx.lineWidth = 3.2;
    DATA.roads.forEach((r) => {
      if (r.kind !== "rn18") return;
      mctx.beginPath();
      r.pts.forEach(([x, z], i) => {
        const [mx, my] = toMap(x, z);
        if (i === 0) mctx.moveTo(mx, my);
        else mctx.lineTo(mx, my);
      });
      mctx.stroke();
    });

    // Buildings dots
    mctx.fillStyle = "rgba(203,213,225,0.45)";
    DATA.buildings.forEach((b) => {
      const [mx, my] = toMap(b.cx, b.cz);
      if (mx > -4 && mx < w + 4 && my > -4 && my < h + 4) {
        mctx.fillRect(mx - 1.5, my - 1.5, 3, 3);
      }
    });

    // Mosque marker (emerald)
    const [mmx, mmy] = toMap(DATA.mosque.cx, DATA.mosque.cz);
    mctx.fillStyle = "#10b981";
    mctx.beginPath();
    mctx.arc(Math.max(6, Math.min(w - 6, mmx)), Math.max(6, Math.min(h - 6, mmy)), 4.5, 0, Math.PI * 2);
    mctx.fill();

    // Fuel station marker (blue ring + yellow center, unbranded)
    const [fmx, fmy] = toMap(DATA.fuel.x, DATA.fuel.z);
    const fxC = Math.max(6, Math.min(w - 6, fmx));
    const fyC = Math.max(6, Math.min(h - 6, fmy));
    mctx.fillStyle = "#2563eb";
    mctx.beginPath();
    mctx.arc(fxC, fyC, 5.2, 0, Math.PI * 2);
    mctx.fill();
    mctx.fillStyle = "#facc15";
    mctx.beginPath();
    mctx.arc(fxC, fyC, 2.8, 0, Math.PI * 2);
    mctx.fill();

    // Player car directional arrow at center
    mctx.save();
    mctx.translate(cx, cy);
    // Screen +Y is South (+Z), screen +X is East (+X) -> heading (sin(yaw), cos(yaw))
    mctx.rotate(Math.atan2(Math.sin(carState.yaw), -Math.cos(carState.yaw)));
    mctx.fillStyle = "#f43f5e";
    mctx.strokeStyle = "#ffffff";
    mctx.lineWidth = 1.4;
    mctx.beginPath();
    mctx.moveTo(0, -7);
    mctx.lineTo(5, 5.5);
    mctx.lineTo(0, 2.5);
    mctx.lineTo(-5, 5.5);
    mctx.closePath();
    mctx.fill();
    mctx.stroke();
    mctx.restore();
  }

  // ---------------------------------------------------------------------------
  // HUD Telemetry Update
  // ---------------------------------------------------------------------------
  function updateHud() {
    const kmh = Math.round(Math.abs(carState.speed * 3.6));
    speedNumEl.textContent = kmh;
    if (Math.abs(carState.speed) < 0.4) gearLabelEl.textContent = input.handbrake ? "P" : "N";
    else if (carState.speed < 0) gearLabelEl.textContent = "R";
    else gearLabelEl.textContent = kmh < 22 ? "D1" : kmh < 48 ? "D2" : kmh < 80 ? "D3" : "D4";

    const lat = ORIGIN_LAT - carState.z / M_PER_LAT;
    const lon = ORIGIN_LON + carState.x / M_PER_LON;
    const alt = Math.round(BASE_ELEV + carState.y);
    coordsLabelEl.textContent = `${lat.toFixed(5)}°N ${lon.toFixed(5)}°E • ${alt}م`;

    // Landmark proximity toast
    const dMosque = Math.hypot(carState.x - DATA.mosque.cx, carState.z - DATA.mosque.cz);
    const dFuel = Math.hypot(carState.x - DATA.fuel.x, carState.z - DATA.fuel.z);
    if (dMosque < 55) {
      landmarkToastEl.textContent = `مسجد عمر بن عبد العزيز (${Math.round(dMosque)}م)`;
      landmarkToastEl.classList.remove("hidden");
    } else if (dFuel < 45) {
      landmarkToastEl.textContent = `محطة الوقود — الطريق الوطني RN 18 (${Math.round(dFuel)}م)`;
      landmarkToastEl.classList.remove("hidden");
    } else {
      landmarkToastEl.classList.add("hidden");
    }

    drawMinimap();
  }

  // ---------------------------------------------------------------------------
  // Resize & Main Loop
  // ---------------------------------------------------------------------------
  function handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    renderer.setPixelRatio(QUALITY_PRESETS[currentQuality].pixelRatio);
  }
  window.addEventListener("resize", handleResize);
  handleResize();

  // Initialize hero car on RN 18
  placeCar(DATA.spawn.x, DATA.spawn.z, DATA.spawn.yaw);

  // Clean modular extension hook for v1.1 features
  const frameHooks = [];
  window.__OH_API__ = {
    scene,
    camera,
    DATA,
    getTerrainHeight,
    getTerrainNormal,
    carState,
    carRoot,
    paintMat,
    input,
    addFrameHook: (fn) => frameHooks.push(fn),
    lockCamera: () => { camMode = 99; }
  };

  let lastT = performance.now();
  let hudAccum = 0;

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
    lastT = now;

    if (started) {
      stepPhysics(dt);
      if (camMode !== 99) {
        const d = getDesiredCamera();
        const lerp = camMode === 1 ? 1.0 : Math.min(1, dt * 7.5);
        camPos.lerp(d.pos, lerp);
        camLook.lerp(d.look, Math.min(1, dt * 10));
        camera.position.copy(camPos);
        camera.lookAt(camLook);
      }
      hudAccum += dt;
      if (hudAccum >= 0.08) {
        hudAccum = 0;
        updateHud();
      }
    } else {
      // Gentle scenic orbit preview behind splash screen showing Mosque + RN 18 + Fuel Station
      const t = now * 0.00018;
      const rx = Math.sin(t) * 145;
      const rz = 90 + Math.cos(t) * 65;
      camera.position.set(rx, 52, rz);
      camera.lookAt(0, 2, -5);
    }

    for (let i = 0; i < frameHooks.length; i++) {
      frameHooks[i](dt, started);
    }

    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
})();
