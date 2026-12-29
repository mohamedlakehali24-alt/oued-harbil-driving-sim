(function () {
  "use strict";

  const api = window.__OH_API__;
  if (!api) return;

  const { scene, camera, DATA, getTerrainHeight, getTerrainNormal, carState, carRoot, paintMat, input } = api;

  // ---------------------------------------------------------------------------
  // 1. Car Color Swatch Selector & Subtle Ground Contact Shadow
  // ---------------------------------------------------------------------------
  document.querySelectorAll(".color-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      document.querySelectorAll(".color-swatch").forEach((x) => x.classList.remove("active"));
      sw.classList.add("active");
      paintMat.color.set(sw.dataset.color);
    });
  });

  // Soft contact shadow directly under player car (dramatic grounding on Low/Med/High!)
  (function addCarContactShadow() {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(64, 128, 12, 64, 128, 108);
    g.addColorStop(0, "rgba(0,0,0,0.58)");
    g.addColorStop(0.55, "rgba(0,0,0,0.28)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 256);
    const tex = new THREE.CanvasTexture(c);
    const blob = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 5.2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6 })
    );
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.04;
    carRoot.add(blob);
  })();

  // ---------------------------------------------------------------------------
  // 2. Procedural Web Audio Engine (100% Offline: Engine, Screech, Horn, Bump)
  // ---------------------------------------------------------------------------
  let audioCtx = null;
  let soundEnabled = true;
  let engOsc1 = null, engOsc2 = null, engGain = null, engFilter = null;
  let screechGain = null;
  let hornOsc1 = null, hornOsc2 = null, hornGain = null;
  let hornActive = false;

  const soundBtn = document.getElementById("btn-sound");

  function initAudio() {
    if (audioCtx) {
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      audioCtx = new AC();

      // Engine harmonic synth (triangle fundamental + soft sawtooth octave)
      engFilter = audioCtx.createBiquadFilter();
      engFilter.type = "lowpass";
      engFilter.frequency.value = 260;

      engGain = audioCtx.createGain();
      engGain.gain.value = 0.0;

      engOsc1 = audioCtx.createOscillator();
      engOsc1.type = "triangle";
      engOsc1.frequency.value = 54;

      engOsc2 = audioCtx.createOscillator();
      engOsc2.type = "sawtooth";
      engOsc2.frequency.value = 108;
      const g2 = audioCtx.createGain();
      g2.gain.value = 0.25;

      engOsc1.connect(engFilter);
      engOsc2.connect(g2);
      g2.connect(engFilter);
      engFilter.connect(engGain);
      engGain.connect(audioCtx.destination);
      engOsc1.start();
      engOsc2.start();

      // Tire screech noise loop (filtered white noise)
      const bufLen = audioCtx.sampleRate * 1.2;
      const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
      const noise = audioCtx.createBufferSource();
      noise.buffer = buf;
      noise.loop = true;

      const bp = audioCtx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1650;
      bp.Q.value = 5.5;

      screechGain = audioCtx.createGain();
      screechGain.gain.value = 0;
      noise.connect(bp);
      bp.connect(screechGain);
      screechGain.connect(audioCtx.destination);
      noise.start();

      // Dual-tone car horn (F4 + A4 classic warm horn)
      hornGain = audioCtx.createGain();
      hornGain.gain.value = 0;
      const hFilter = audioCtx.createBiquadFilter();
      hFilter.type = "lowpass";
      hFilter.frequency.value = 1800;

      hornOsc1 = audioCtx.createOscillator();
      hornOsc1.type = "sawtooth";
      hornOsc1.frequency.value = 349;
      hornOsc2 = audioCtx.createOscillator();
      hornOsc2.type = "sawtooth";
      hornOsc2.frequency.value = 440;
      hornOsc1.connect(hFilter);
      hornOsc2.connect(hFilter);
      hFilter.connect(hornGain);
      hornGain.connect(audioCtx.destination);
      hornOsc1.start();
      hornOsc2.start();
    } catch (e) {
      audioCtx = null;
    }
  }

  function playThump(vol, freq) {
    if (!audioCtx || !soundEnabled) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq || 95, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.14);
    g.gain.setValueAtTime(Math.min(0.28, vol), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  function setHorn(on) {
    hornActive = on;
    if (on) initAudio();
    const btn = document.getElementById("btn-horn");
    if (btn) btn.classList.toggle("pressed", on);
  }

  const hornBtn = document.getElementById("btn-horn");
  if (hornBtn) {
    hornBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); hornBtn.setPointerCapture?.(e.pointerId); setHorn(true); });
    hornBtn.addEventListener("pointerup", (e) => { e.preventDefault(); setHorn(false); });
    hornBtn.addEventListener("pointercancel", (e) => { e.preventDefault(); setHorn(false); });
    hornBtn.addEventListener("lostpointercapture", () => setHorn(false));
  }
  window.addEventListener("keydown", (e) => { if (e.code === "KeyH") setHorn(true); });
  window.addEventListener("keyup", (e) => { if (e.code === "KeyH") setHorn(false); });

  const startBtn = document.getElementById("btn-start");
  if (startBtn) startBtn.addEventListener("click", () => initAudio());

  if (soundBtn) {
    soundBtn.addEventListener("click", () => {
      initAudio();
      soundEnabled = !soundEnabled;
      soundBtn.classList.toggle("muted", !soundEnabled);
      soundBtn.textContent = soundEnabled ? "صوت" : "مكتوم";
    });
  }

  function updateAudio(started) {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    if (!soundEnabled || !started) {
      engGain.gain.setTargetAtTime(0, now, 0.08);
      screechGain.gain.setTargetAtTime(0, now, 0.06);
      hornGain.gain.setTargetAtTime(0, now, 0.04);
      return;
    }
    const spd = Math.abs(carState.speed);
    const rpmNorm = Math.min(1, spd / 34);
    const gasBoost = input.gas ? 0.2 : 0;
    const baseFreq = 50 + ((spd * 3.6) % 34) * 1.4 + rpmNorm * 42 + gasBoost * 24;
    engOsc1.frequency.setTargetAtTime(baseFreq, now, 0.08);
    engOsc2.frequency.setTargetAtTime(baseFreq * 2.02, now, 0.08);
    engFilter.frequency.setTargetAtTime(220 + rpmNorm * 620 + gasBoost * 280, now, 0.09);
    engGain.gain.setTargetAtTime(0.032 + rpmNorm * 0.04 + gasBoost * 0.025, now, 0.1);

    const brakingHard = (input.handbrake || (input.brake && carState.speed > 4)) && spd > 6;
    screechGain.gain.setTargetAtTime(brakingHard ? 0.055 : 0, now, 0.05);
    hornGain.gain.setTargetAtTime(hornActive ? 0.09 : 0, now, 0.025);
  }

  // ---------------------------------------------------------------------------
  // 3. Authentic Algerian Road Signs (RN 18, Mosque, Fuel Station, Speed Bumps)
  // ---------------------------------------------------------------------------
  function makeSignTexture(bg, border, title, sub, textColor) {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext("2d");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 256);
    ctx.strokeStyle = border;
    ctx.lineWidth = 14;
    ctx.strokeRect(10, 10, 492, 236);

    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 62px 'Segoe UI', Tahoma, Arial, sans-serif";
    ctx.fillText(title, 256, sub ? 96 : 128);
    if (sub) {
      ctx.font = "bold 40px 'Segoe UI', Tahoma, Arial, sans-serif";
      ctx.fillText(sub, 256, 174);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeWarningTriangleTexture() {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, 256, 256);
    ctx.beginPath();
    ctx.moveTo(128, 18);
    ctx.lineTo(238, 224);
    ctx.lineTo(18, 224);
    ctx.closePath();
    ctx.fillStyle = "#facc15";
    ctx.fill();
    ctx.lineWidth = 22;
    ctx.strokeStyle = "#dc2626";
    ctx.lineJoin = "round";
    ctx.stroke();
    // Bump icon inside
    ctx.fillStyle = "#111827";
    ctx.beginPath();
    ctx.arc(128, 198, 44, Math.PI, 0);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  const signPoleMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.7, roughness: 0.4 });

  function addRoadSign(x, z, yaw, tex, width, height, poleH) {
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, poleH, 8), signPoleMat);
    pole.position.y = poleH / 2;
    g.add(pole);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, 0.1),
      [
        signPoleMat, signPoleMat, signPoleMat, signPoleMat,
        new THREE.MeshBasicMaterial({ map: tex }),
        new THREE.MeshBasicMaterial({ map: tex })
      ]
    );
    board.position.y = poleH;
    board.castShadow = true;
    g.add(board);
    scene.add(g);
  }

  // RN 18 green highway entrance sign (facing eastbound drivers)
  addRoadSign(-215, -79, Math.atan2(0.84, 0.54) + Math.PI,
    makeSignTexture("#065f46", "#ffffff", "N 18  وادي حربيل", "المدية ←", "#ffffff"), 4.6, 2.3, 4.2);

  // RN 18 green sign east side (facing westbound drivers)
  addRoadSign(235, 80, Math.atan2(-0.98, -0.17) + Math.PI,
    makeSignTexture("#065f46", "#ffffff", "N 18  وادي حربيل", "→ وامري", "#ffffff"), 4.6, 2.3, 4.2);

  // Mosque directional sign (green/white)
  addRoadSign(-102, -48, Math.atan2(-0.7, 0.7),
    makeSignTexture("#0f766e", "#f8fafc", "مسجد", "عمر بن عبد العزيز", "#ffffff"), 3.4, 1.8, 3.6);

  // Unbranded Fuel station blue & yellow service sign (NO logo/brand!)
  addRoadSign(94, 62, Math.atan2(0.95, 0.31) + Math.PI,
    makeSignTexture("#0b4da2", "#facc15", "محطة وقود", "⛽  RN 18", "#facc15"), 3.4, 1.8, 3.8);

  // Speed-bump warning triangles near real OSM bump nodes
  const bumpTex = makeWarningTriangleTexture();
  const bumpMat = new THREE.MeshBasicMaterial({ map: bumpTex, transparent: true, side: THREE.DoubleSide });
  const bumpSpots = DATA.pois.filter((p) => p.kind === "bump");
  bumpSpots.forEach((p) => {
    const wx = p.x - p.tx * 16 - p.tz * 7.2;
    const wz = p.z - p.tz * 16 + p.tx * 7.2;
    const g = new THREE.Group();
    g.position.set(wx, getTerrainHeight(wx, wz), wz);
    g.rotation.y = Math.atan2(p.tx, p.tz);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.8, 6), signPoleMat);
    pole.position.y = 1.4;
    g.add(pole);
    const tri = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), bumpMat);
    tri.position.y = 2.95;
    g.add(tri);
    scene.add(g);
  });

  // ---------------------------------------------------------------------------
  // 4. Landmark Micro-Details (Mosque fountain/cypresses, Fuel bay lines, Nursery trees)
  // ---------------------------------------------------------------------------
  (function enrichLandmarks() {
    const m = DATA.mosque;
    const my = getTerrainHeight(m.cx, m.cz);
    const plasterMat = new THREE.MeshStandardMaterial({ color: 0xf7f2e7, roughness: 0.85 });
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x0d9488, roughness: 0.4 });
    const waterMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.15, metalness: 0.35 });

    // Octagonal ablution fountain in mosque courtyard front-side
    const ftn = new THREE.Group();
    ftn.position.set(m.cx - 8, my + 0.3, m.cz + 14);
    const basin = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.4, 0.75, 8), plasterMat);
    basin.position.y = 0.38;
    ftn.add(basin);
    const water = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 0.15, 8), waterMat);
    water.position.y = 0.72;
    ftn.add(water);
    const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 1.4, 8), greenMat);
    spout.position.y = 1.05;
    ftn.add(spout);
    scene.add(ftn);

    // Tall Mediterranean cypress trees framing Mosque courtyard
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5d4632, roughness: 0.95 });
    const cypMat = new THREE.MeshStandardMaterial({ color: 0x1f4d2e, roughness: 0.9 });
    [[-16, 12], [-18, -6], [16, -8], [14, 16]].forEach(([ox, oz]) => {
      const tx = m.cx + ox, tz = m.cz + oz;
      const ty = getTerrainHeight(tx, tz);
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.25, 2.4, 6), trunkMat);
      t.position.set(tx, ty + 1.2, tz);
      scene.add(t);
      const crown = new THREE.Mesh(new THREE.ConeGeometry(1.25, 7.2, 7), cypMat);
      crown.position.set(tx, ty + 5.2, tz);
      crown.castShadow = true;
      scene.add(crown);
    });

    // Neat olive tree rows inside real OSM plant_nursery (مشتلة وادي حربيل) & orchard
    const oliveMat = new THREE.MeshStandardMaterial({ color: 0x4f7139, roughness: 0.88 });
    DATA.areas.forEach((a) => {
      if (a.kind !== "plant_nursery" && a.kind !== "orchard") return;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      a.poly.forEach(([x, z]) => {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      });
      const step = a.kind === "plant_nursery" ? 11 : 16;
      for (let x = minX + 6; x < maxX - 6; x += step) {
        for (let z = minZ + 6; z < maxZ - 6; z += step) {
          const y = getTerrainHeight(x, z);
          const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 1.8, 5), trunkMat);
          tr.position.set(x, y + 0.9, z);
          scene.add(tr);
          const cr = new THREE.Mesh(new THREE.DodecahedronGeometry(1.65, 0), oliveMat);
          cr.scale.set(1.15, 0.8, 1.15);
          cr.position.set(x, y + 2.3, z);
          scene.add(cr);
        }
      }
    });
  })();

  // ---------------------------------------------------------------------------
  // 5. Living AI Traffic System on Real Dual-Lane RN 18
  // ---------------------------------------------------------------------------
  const trafficVehicles = [];
  const laneData = DATA.traffic_lanes;

  function buildTrafficPath(pts) {
    const cum = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    return { pts, cum, total };
  }

  function samplePath(path, s, rightOffset) {
    const clamped = ((s % path.total) + path.total) % path.total;
    const { pts, cum } = path;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < clamped) i++;
    const segLen = Math.max(0.01, cum[i + 1] - cum[i]);
    const t = (clamped - cum[i]) / segLen;
    const x0 = pts[i][0], z0 = pts[i][1];
    const x1 = pts[i + 1][0], z1 = pts[i + 1][1];
    const tx = (x1 - x0) / segLen;
    const tz = (z1 - z0) / segLen;
    // Right-hand side vector for heading (tx, tz) is (-tz, tx)
    const rx = -tz, rz = tx;
    return {
      x: x0 + (x1 - x0) * t + rx * rightOffset,
      z: z0 + (z1 - z0) * t + rz * rightOffset,
      tx, tz,
      yaw: Math.atan2(tx, tz)
    };
  }

  function createAICarMesh(colorHex, isVan) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.3, metalness: 0.55 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.15, metalness: 0.8 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.92 });
    const hlMat = new THREE.MeshBasicMaterial({ color: 0xfffde7 });
    const tlMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

    const len = isVan ? 4.55 : 4.15;
    const bodyH = isVan ? 1.25 : 0.62;
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.82, bodyH, len), bodyMat);
    chassis.position.y = isVan ? 0.95 : 0.64;
    chassis.castShadow = true;
    g.add(chassis);

    if (!isVan) {
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.52, 2.05), glassMat);
      cab.position.set(0, 1.15, -0.15);
      g.add(cab);
      const rf = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.1, 1.55), bodyMat);
      rf.position.set(0, 1.44, -0.18);
      g.add(rf);
    } else {
      const wind = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.52, 0.12), glassMat);
      wind.position.set(0, 1.26, len * 0.5 - 0.12);
      g.add(wind);
    }

    [-0.62, 0.62].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.15, 0.08), hlMat);
      hl.position.set(hx, 0.72, len * 0.5 + 0.02);
      g.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.15, 0.08), tlMat);
      tl.position.set(hx, 0.72, -len * 0.5 - 0.02);
      g.add(tl);
    });

    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheels = [];
    [[0.88, 1.28], [-0.88, 1.28], [0.88, -1.28], [-0.88, -1.28]].forEach(([wx, wz]) => {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      w.position.set(wx, 0.34, wz);
      g.add(w);
      wheels.push(w);
    });
    g.userData.wheels = wheels;
    return g;
  }

  if (laneData && laneData.east && laneData.west) {
    const eastPath = buildTrafficPath(laneData.east);
    const westPath = buildTrafficPath(laneData.west);
    const palette = [
      { c: 0xf1f5f9, van: false, speed: 12.5 }, // White sedan
      { c: 0x0284c7, van: false, speed: 11.2 }, // Blue sedan
      { c: 0xf8fafc, van: true,  speed: 9.8 },  // White delivery van
      { c: 0x94a3b8, van: false, speed: 13.4 }, // Silver sedan
      { c: 0xeab308, van: false, speed: 11.8 }, // Yellow taxi-style sedan (no logo)
      { c: 0x334155, van: false, speed: 12.2 }, // Dark grey sedan
      { c: 0xe2e8f0, van: true,  speed: 10.2 }, // Utility van
      { c: 0xd97706, van: false, speed: 10.8 }  // Amber sedan
    ];

    palette.forEach((spec, idx) => {
      const isEast = idx % 2 === 0;
      const path = isEast ? eastPath : westPath;
      const mesh = createAICarMesh(spec.c, spec.van);
      scene.add(mesh);
      let startS = ((idx * 135) + 95) % path.total;
      const testP = samplePath(path, startS, 2.35);
      if (Math.hypot(testP.x - DATA.spawn.x, testP.z - DATA.spawn.z) < 55) {
        startS = (startS + 85) % path.total;
      }
      trafficVehicles.push({
        mesh,
        path,
        s: startS,
        baseSpeed: spec.speed,
        speed: spec.speed,
        offset: 2.35, // Right-hand Algerian lane offset!
        wheelRot: 0,
        x: 0, z: 0
      });
    });
  }

  function updateTraffic(dt) {
    for (let i = 0; i < trafficVehicles.length; i++) {
      const v = trafficVehicles[i];
      const sp = samplePath(v.path, v.s, v.offset);
      v.x = sp.x;
      v.z = sp.z;

      // Gently slow down if player car is directly ahead
      const dxP = carState.x - v.x;
      const dzP = carState.z - v.z;
      const dP = Math.hypot(dxP, dzP);
      const aheadDot = (dxP * sp.tx + dzP * sp.tz) / (dP || 1);
      const targetSpd = (dP < 12 && aheadDot > 0.7) ? 0 : (dP < 22 && aheadDot > 0.75 ? v.baseSpeed * 0.45 : v.baseSpeed);
      v.speed += (targetSpd - v.speed) * Math.min(1, dt * 4.5);

      v.s += v.speed * dt;
      v.wheelRot += (v.speed * dt) / 0.34;

      const y = getTerrainHeight(sp.x, sp.z) + 0.24;
      v.mesh.position.set(sp.x, y, sp.z);
      const n = getTerrainNormal(sp.x, sp.z);
      const fwd = new THREE.Vector3(sp.tx, 0, sp.tz).normalize();
      const right = new THREE.Vector3().crossVectors(n, fwd).normalize();
      const realFwd = new THREE.Vector3().crossVectors(right, n).normalize();
      const mat = new THREE.Matrix4().makeBasis(right, n, realFwd);
      v.mesh.quaternion.setFromRotationMatrix(mat);
      v.mesh.userData.wheels.forEach((w) => { w.rotation.x = v.wheelRot; });

      // Gentle collision push with player car
      if (dP < 3.4 && dP > 0.05) {
        const push = 3.4 - dP;
        carState.x += (dxP / dP) * push * 0.85;
        carState.z += (dzP / dP) * push * 0.85;
        if (Math.abs(carState.speed) > 3) {
          carState.speed *= 0.55;
          playThump(0.2, 80);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Per-Frame Hook (Speed-Bump Hop, Dynamic FOV, Audio, Traffic)
  // ---------------------------------------------------------------------------
  let lastBumpCooldown = 0;

  api.addFrameHook(function (dt, started) {
    updateTraffic(dt);
    updateAudio(started);

    if (!started) return;

    // Subtle dynamic FOV kick for crisp sense of speed on RN 18
    const targetFov = 60 + Math.min(12, Math.abs(carState.speed) * 0.36);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4.5);
      camera.updateProjectionMatrix();
    }

    // Physical suspension hop when crossing real OSM speed bumps
    lastBumpCooldown = Math.max(0, lastBumpCooldown - dt);
    if (lastBumpCooldown <= 0 && Math.abs(carState.speed) > 3.5) {
      for (let i = 0; i < bumpSpots.length; i++) {
        const bp = bumpSpots[i];
        if (Math.hypot(carState.x - bp.x, carState.z - bp.z) < 5.2) {
          carState.y += 0.22;
          carState.bodyPitch -= 0.07;
          playThump(0.16, 115);
          lastBumpCooldown = 0.65;
          break;
        }
      }
    }
  });

  // Expose quick inspection helper for v1.1 verification
  window.__OUED_HARBIL_V11__ = {
    trafficCount: () => trafficVehicles.length,
    getTrafficPositions: () => trafficVehicles.map((v) => ({ x: +v.x.toFixed(1), z: +v.z.toFixed(1), speed: +v.speed.toFixed(1) })),
    triggerHorn: (on) => setHorn(on),
    lookAtTraffic: () => {
      const v = trafficVehicles[0];
      if (!v) return;
      const ty = getTerrainHeight(v.x, v.z);
      camera.position.set(v.x - 16, ty + 7.5, v.z + 18);
      camera.lookAt(v.x, ty + 1.2, v.z);
      api.lockCamera();
    }
  };
})();
