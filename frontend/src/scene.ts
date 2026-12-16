// Blind Vault — Three.js hero scene.
// A wireframe FHE vault core with orbiting sealed-bid cubes. The cubes are
// the bids: visible as objects, unreadable as values. On seal, a cube dives
// into the core; on reveal, the core flares. Nothing here fakes chain data —
// it is a living metaphor wired to real UI events via burst()/flare().
import * as THREE from "three";

let burstEnergy = 0;
let flareEnergy = 0;

/** A bid was sealed: cubes dive + core pulses. */
export function vaultBurst() {
  burstEnergy = 1;
}
/** Winner revealed: core flares yellow. */
export function vaultFlare() {
  flareEnergy = 1;
}

export function initVaultScene(canvas: HTMLCanvasElement) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0.4, 9.2);

  const vault = new THREE.Group();
  scene.add(vault);

  // Outer cage — the vault that computes without opening.
  const cage = new THREE.Mesh(
    new THREE.IcosahedronGeometry(2.15, 1),
    new THREE.MeshBasicMaterial({ color: 0xffd209, wireframe: true, transparent: true, opacity: 0.55 }),
  );
  vault.add(cage);
  const cageInner = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.72, 0),
    new THREE.MeshBasicMaterial({ color: 0xfff3b0, wireframe: true, transparent: true, opacity: 0.28 }),
  );
  vault.add(cageInner);

  // Core — the ciphertext heart, breathing.
  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.76, 0),
    new THREE.MeshStandardMaterial({
      color: 0x1a1602, emissive: 0xffd209, emissiveIntensity: 0.55,
      metalness: 0.65, roughness: 0.25, flatShading: true,
    }),
  );
  vault.add(core);

  // Orbit rings on three axes.
  const ringColors = [0xffd209, 0x37e0ff, 0xff8a3d];
  const rings = ringColors.map((color, i) => {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.85 + i * 0.34, 0.012, 8, 160),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5 - i * 0.1 }),
    );
    ring.rotation.set(Math.PI / 2.4 + i * 0.55, i * 0.8, i * 0.35);
    vault.add(ring);
    return ring;
  });

  // Sealed bids — glowing cubes orbiting the vault, values unreadable.
  const bidColors = [0x37e0ff, 0xff8a3d, 0xffd209, 0x37e0ff, 0xff8a3d, 0xfff3b0];
  const bids = bidColors.map((color, i) => {
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(0.29, 0.29, 0.29),
      new THREE.MeshStandardMaterial({
        color: 0x0b0b0b, emissive: color, emissiveIntensity: 0.9,
        metalness: 0.4, roughness: 0.3, flatShading: true,
      }),
    );
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(cube.geometry),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }),
    );
    cube.add(edge);
    vault.add(cube);
    return { cube, phase: (i / bidColors.length) * Math.PI * 2, radius: 3.1 + (i % 3) * 0.42, speed: 0.32 + (i % 3) * 0.09, tilt: 0.35 + (i % 4) * 0.16 };
  });

  // Cipher dust.
  const dustCount = 420;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    const r = 3.4 + Math.random() * 3.6;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    dustPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    dustPos[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.72;
    dustPos[i * 3 + 2] = r * Math.cos(phi) - 1.4;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ color: 0xffd209, size: 0.035, transparent: true, opacity: 0.65, depthWrite: false }),
  );
  scene.add(dust);

  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const key = new THREE.PointLight(0xffd209, 60, 30);
  key.position.set(4, 3, 5);
  scene.add(key);
  const rim = new THREE.PointLight(0x37e0ff, 34, 30);
  rim.position.set(-5, -2, 3);
  scene.add(rim);

  let mouseX = 0, mouseY = 0, targetX = 0, targetY = 0;
  window.addEventListener("pointermove", (e) => {
    targetX = (e.clientX / window.innerWidth - 0.5) * 2;
    targetY = (e.clientY / window.innerHeight - 0.5) * 2;
  }, { passive: true });

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth, h = parent.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.position.z = w < 520 ? 11.4 : 9.2;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  let visible = true;
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(canvas);

  const clock = new THREE.Clock();
  function frame() {
    requestAnimationFrame(frame);
    if (!visible) return;
    const t = clock.getElapsedTime();
    const speed = reduced ? 0.12 : 1;

    burstEnergy = Math.max(0, burstEnergy - 0.012);
    flareEnergy = Math.max(0, flareEnergy - 0.008);
    const dive = Math.sin(Math.min(1, burstEnergy) * Math.PI); // 0→1→0

    mouseX += (targetX - mouseX) * 0.045;
    mouseY += (targetY - mouseY) * 0.045;

    vault.rotation.y = t * 0.14 * speed + mouseX * 0.42;
    vault.rotation.x = Math.sin(t * 0.22 * speed) * 0.1 + mouseY * 0.26;
    vault.position.y = Math.sin(t * 0.8 * speed) * 0.14;

    cage.rotation.y = -t * 0.2 * speed;
    cage.rotation.z = t * 0.07 * speed;
    cageInner.rotation.y = t * 0.3 * speed;
    cageInner.rotation.x = -t * 0.12 * speed;

    const breathe = 1 + Math.sin(t * 2.1 * speed) * 0.07 + dive * 0.34 + flareEnergy * 0.5;
    core.scale.setScalar(breathe);
    core.rotation.y = t * 0.55 * speed;
    core.rotation.x = t * 0.23 * speed;
    (core.material as THREE.MeshStandardMaterial).emissiveIntensity =
      0.55 + Math.sin(t * 2.1 * speed) * 0.16 + dive * 1.5 + flareEnergy * 2.4;

    rings.forEach((ring, i) => {
      ring.rotation.z = t * (0.1 + i * 0.045) * speed * (i % 2 ? -1 : 1);
      ring.rotation.x += 0.0009 * speed * (i + 1);
    });

    for (const bid of bids) {
      const a = bid.phase + t * bid.speed * speed;
      const r = bid.radius * (1 - dive * 0.62);
      bid.cube.position.set(
        Math.cos(a) * r,
        Math.sin(a * 1.7 + bid.phase) * bid.tilt * 2.1 * (1 - dive * 0.7),
        Math.sin(a) * r * 0.62,
      );
      bid.cube.rotation.x = t * 0.9 * speed + bid.phase;
      bid.cube.rotation.y = t * 1.2 * speed;
      const s = 1 + dive * 0.5;
      bid.cube.scale.setScalar(s);
    }

    dust.rotation.y = t * 0.02 * speed;
    key.intensity = 60 + dive * 130 + flareEnergy * 220;

    renderer.render(scene, camera);
  }
  frame();
}
