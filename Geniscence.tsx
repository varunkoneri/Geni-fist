










































































































































































































































































































































































































































































































































































































































import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export type GenieSceneProps = {
  /** Genie is out of the lamp (session active). */
  awake: boolean;
  /** Waiting for the oracle to answer. */
  thinking: boolean;
  /** Increment to play a smoke burst from the lamp spout. */
  burstKey: number;
  /** Clicking the lamp summons the genie. */
  onSummon: () => void;
};

const SPIRIT_COLOR = 0x7ff3ff;
const GOLD_COLOR = 0xe6b055;

/** Small procedural sky so the metal lamp has something to reflect (no network). */
function makeEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture | null {
  const width = 64;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1); // 0 = zenith, 1 = nadir
    let r: number;
    let g: number;
    let b: number;
    if (t < 0.45) {
      const k = t / 0.45;
      r = 10 + k * 60;
      g = 16 + k * 70;
      b = 42 + k * 110;
    } else if (t < 0.62) {
      const k = (t - 0.45) / 0.17;
      r = 70 + k * 150;
      g = 86 + k * 110;
      b = 152 - k * 40;
    } else {
      const k = (t - 0.62) / 0.38;
      r = 220 - k * 200;
      g = 196 - k * 180;
      b = 112 - k * 100;
    }
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.max(0, Math.min(255, r));
      data[i + 1] = Math.max(0, Math.min(255, g));
      data[i + 2] = Math.max(0, Math.min(255, b));
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromEquirectangular(texture).texture;
    pmrem.dispose();
    texture.dispose();
    return env;
  } catch {
    texture.dispose();
    return null;
  }
}

function softDotTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(160,240,255,0.75)');
    gradient.addColorStop(1, 'rgba(60,180,220,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function lathePoints(pairs: ReadonlyArray<[number, number]>): THREE.Vector2[] {
  return pairs.map(([x, y]) => new THREE.Vector2(x, y));
}

export function GenieScene({ awake, thinking, burstKey, onSummon }: GenieSceneProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ awake, thinking, onSummon });
  const burstRef = useRef(0);

  useEffect(() => {
    stateRef.current = { awake, thinking, onSummon };
  }, [awake, thinking, onSummon]);

  useEffect(() => {
    if (burstKey > 0) burstRef.current = 1;
  }, [burstKey]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 120);
    camera.position.set(0, 2.55, 7.1);
    camera.lookAt(0, 1.55, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    mount.appendChild(renderer.domElement);

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    /* ------------------------------------------------------------ lights */
    scene.add(new THREE.HemisphereLight(0x4d6bff, 0x0a1024, 0.85));
    const key = new THREE.DirectionalLight(0xffd9a8, 1.6);
    key.position.set(4.5, 6.5, 4.5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x4fc3ff, 1.1);
    rim.position.set(-5, 3.5, -4);
    scene.add(rim);
    const lampGlow = new THREE.PointLight(0x63f5e0, 2.2, 7, 2);
    lampGlow.position.set(0.16, 1.05, 0);
    scene.add(lampGlow);

    /* ------------------------------------------------------------- floor */
    const floorGeo = track(new THREE.CircleGeometry(7, 64));
    const floorMat = track(
      new THREE.MeshStandardMaterial({ color: 0x0a1630, roughness: 0.85, metalness: 0.25 }),
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    scene.add(floor);

    const ringGeo = track(new THREE.RingGeometry(1.35, 1.5, 72));
    const ringMat = track(
      new THREE.MeshBasicMaterial({ color: 0x2fd8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }),
    );
    const floorRing = new THREE.Mesh(ringGeo, ringMat);
    floorRing.rotation.x = -Math.PI / 2;
    floorRing.position.y = 0.012;
    scene.add(floorRing);

    /* -------------------------------------------------------------- world */
    const world = new THREE.Group();
    scene.add(world);

    /* --------------------------------------------------------------- lamp */
    const lamp = new THREE.Group();
    world.add(lamp);

    const goldMat = track(
      new THREE.MeshStandardMaterial({
        color: GOLD_COLOR,
        metalness: 0.92,
        roughness: 0.28,
        emissive: 0x2a1a03,
        emissiveIntensity: 0.6,
      }),
    );
    const darkGoldMat = track(
      new THREE.MeshStandardMaterial({ color: 0x8a5f22, metalness: 0.85, roughness: 0.45 }),
    );

    const bodyProfile = lathePoints([
      [0.02, 0.0],
      [0.32, 0.0],
      [0.46, 0.05],
      [0.5, 0.14],
      [0.42, 0.27],
      [0.33, 0.39],
      [0.3, 0.52],
      [0.35, 0.65],
      [0.28, 0.76],
      [0.15, 0.82],
      [0.11, 0.88],
      [0.13, 0.94],
      [0.16, 0.99],
    ]);
    const body = new THREE.Mesh(track(new THREE.LatheGeometry(bodyProfile, 48)), goldMat);
    lamp.add(body);

    const rimMesh = new THREE.Mesh(track(new THREE.TorusGeometry(0.16, 0.035, 12, 40)), goldMat);
    rimMesh.rotation.x = Math.PI / 2;
    rimMesh.position.y = 0.99;
    lamp.add(rimMesh);

    const spout = new THREE.Mesh(track(new THREE.CylinderGeometry(0.055, 0.15, 0.62, 20, 1, true)), goldMat);
    spout.position.set(0.62, 0.78, 0);
    spout.rotation.z = -1.02;
    lamp.add(spout);

    const spoutTip = new THREE.Mesh(track(new THREE.TorusGeometry(0.06, 0.022, 10, 24)), darkGoldMat);
    spoutTip.position.set(0.87, 0.98, 0);
    spoutTip.rotation.y = Math.PI / 2;
    lamp.add(spoutTip);

    const handle = new THREE.Mesh(track(new THREE.TorusGeometry(0.3, 0.048, 12, 40, Math.PI * 1.15)), goldMat);
    handle.position.set(-0.52, 0.62, 0);
    handle.rotation.z = Math.PI * 0.42;
    lamp.add(handle);

    const pedestal = new THREE.Mesh(track(new THREE.CylinderGeometry(0.5, 0.62, 0.1, 36)), darkGoldMat);
    pedestal.position.y = -0.05;
    lamp.add(pedestal);

    const basePlate = new THREE.Mesh(track(new THREE.CylinderGeometry(0.72, 0.78, 0.06, 36)), darkGoldMat);
    basePlate.position.y = -0.13;
    lamp.add(basePlate);

    const emberMat = track(
      new THREE.MeshBasicMaterial({ color: SPIRIT_COLOR, transparent: true, opacity: 0.55 }),
    );
    const ember = new THREE.Mesh(track(new THREE.SphereGeometry(0.1, 20, 16)), emberMat);
    ember.position.set(0.16, 1.0, 0);
    lamp.add(ember);

    /* -------------------------------------------------------------- genie */
    const genie = new THREE.Group();
    world.add(genie);

    const spiritMat = track(
      new THREE.MeshStandardMaterial({
        color: SPIRIT_COLOR,
        emissive: 0x1fb6c9,
        emissiveIntensity: 0.85,
        metalness: 0.15,
        roughness: 0.35,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      }),
    );
    const spiritFadeParts: THREE.MeshStandardMaterial[] = [spiritMat];

    const tailProfile = lathePoints([
      [0.03, 0.0],
      [0.1, 0.18],
      [0.2, 0.42],
      [0.3, 0.68],
      [0.38, 0.94],
      [0.42, 1.18],
      [0.4, 1.38],
      [0.32, 1.52],
      [0.26, 1.6],
    ]);
    const tail = new THREE.Mesh(track(new THREE.LatheGeometry(tailProfile, 40)), spiritMat);
    genie.add(tail);

    const torso = new THREE.Mesh(track(new THREE.SphereGeometry(0.44, 32, 24)), spiritMat);
    torso.scale.set(1, 1.05, 0.82);
    torso.position.y = 1.5;
    genie.add(torso);

    const sashMat = track(
      new THREE.MeshStandardMaterial({ color: GOLD_COLOR, metalness: 0.9, roughness: 0.3 }),
    );
    const sash = new THREE.Mesh(track(new THREE.TorusGeometry(0.4, 0.05, 12, 40)), sashMat);
    sash.rotation.x = Math.PI / 2;
    sash.position.y = 1.2;
    sash.scale.set(1, 1, 0.9);
    genie.add(sash);

    const head = new THREE.Mesh(track(new THREE.SphereGeometry(0.33, 32, 24)), spiritMat);
    head.position.y = 2.06;
    head.scale.set(1, 1.04, 0.95);
    genie.add(head);

    const turban = new THREE.Mesh(track(new THREE.SphereGeometry(0.36, 32, 20)), spiritMat);
    turban.scale.set(1.05, 0.78, 1.05);
    turban.position.y = 2.27;
    genie.add(turban);

    const turbanBand = new THREE.Mesh(track(new THREE.TorusGeometry(0.31, 0.055, 12, 36)), sashMat);
    turbanBand.rotation.x = Math.PI / 2;
    turbanBand.position.y = 2.16;
    genie.add(turbanBand);

    const jewel = new THREE.Mesh(track(new THREE.SphereGeometry(0.07, 16, 12)), sashMat);
    jewel.position.set(0, 2.16, 0.33);
    genie.add(jewel);

    const plume = new THREE.Mesh(track(new THREE.ConeGeometry(0.06, 0.3, 12)), sashMat);
    plume.position.set(0, 2.56, 0);
    plume.rotation.z = 0.22;
    genie.add(plume);

    const eyeMat = track(new THREE.MeshBasicMaterial({ color: 0xfff3b0 }));
    const eyeGeo = track(new THREE.SphereGeometry(0.052, 16, 12));
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.13, 2.08, 0.28);
    genie.add(eyeL);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.13, 2.08, 0.28);
    genie.add(eyeR);

    const smile = new THREE.Mesh(
      track(new THREE.TorusGeometry(0.11, 0.022, 8, 28, Math.PI)),
      track(new THREE.MeshBasicMaterial({ color: 0x9ff7ff })),
    );
    smile.position.set(0, 1.94, 0.29);
    smile.rotation.z = Math.PI;
    genie.add(smile);

    const armGeo = track(new THREE.CapsuleGeometry(0.085, 0.42, 8, 16));
    const armL = new THREE.Mesh(armGeo, spiritMat);
    armL.position.set(-0.42, 1.42, 0.12);
    armL.rotation.set(0.3, 0, -0.85);
    genie.add(armL);
    const armR = new THREE.Mesh(armGeo, spiritMat);
    armR.position.set(0.42, 1.42, 0.12);
    armR.rotation.set(0.3, 0, 0.85);
    genie.add(armR);

    const handGeo = track(new THREE.SphereGeometry(0.1, 16, 12));
    const handL = new THREE.Mesh(handGeo, spiritMat);
    handL.position.set(-0.16, 1.34, 0.34);
    genie.add(handL);
    const handR = new THREE.Mesh(handGeo, spiritMat);
    handR.position.set(0.16, 1.34, 0.34);
    genie.add(handR);

    genie.position.set(0, 0.5, 0);
    genie.scale.setScalar(0.86);
    genie.visible = false;

    /* ---------------------------------------------------------- particles */
    const dotTexture = track(softDotTexture());
    const PARTICLE_COUNT = 240;
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const speeds = new Float32Array(PARTICLE_COUNT);
    const phases = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const radius = 0.25 + Math.random() * 1.5;
      const angle = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = 0.9 + Math.random() * 3.2;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
      speeds[i] = 0.12 + Math.random() * 0.4;
      phases[i] = Math.random() * Math.PI * 2;
    }
    const particleGeo = track(new THREE.BufferGeometry());
    particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const particleMat = track(
      new THREE.PointsMaterial({
        size: 0.11,
        map: dotTexture,
        color: 0xa8f6ff,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      }),
    );
    const particles = new THREE.Points(particleGeo, particleMat);
    world.add(particles);

    // Smoke burst layer: particles that shoot up from the spout on summon.
    const BURST_COUNT = 90;
    const burstPositions = new Float32Array(BURST_COUNT * 3);
    const burstVelocity = new Float32Array(BURST_COUNT * 3);
    const burstGeo = track(new THREE.BufferGeometry());
    burstGeo.setAttribute('position', new THREE.BufferAttribute(burstPositions, 3));
    const burstMat = track(
      new THREE.PointsMaterial({
        size: 0.2,
        map: dotTexture,
        color: 0xd6fbff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    const burst = new THREE.Points(burstGeo, burstMat);
    world.add(burst);

    const spawnBurst = () => {
      for (let i = 0; i < BURST_COUNT; i++) {
        burstPositions[i * 3] = 0.16 + (Math.random() - 0.5) * 0.12;
        burstPositions[i * 3 + 1] = 0.98;
        burstPositions[i * 3 + 2] = (Math.random() - 0.5) * 0.12;
        const spread = Math.random() * Math.PI * 2;
        const radial = 0.35 + Math.random() * 0.85;
        burstVelocity[i * 3] = Math.cos(spread) * radial * 0.55;
        burstVelocity[i * 3 + 1] = 0.9 + Math.random() * 1.9;
        burstVelocity[i * 3 + 2] = Math.sin(spread) * radial * 0.55;
      }
      burstMat.opacity = 0.95;
      burstGeo.attributes.position.needsUpdate = true;
    };

    /* ----------------------------------------------------------- controls */
    let dragging = false;
    let dragMoved = 0;
    let lastX = 0;
    let manualAngle = 0;
    let spinVelocity = 0;
    const pointer = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const lampHitTargets: THREE.Object3D[] = [body, rimMesh, spout, handle, pedestal, basePlate];

    const domElement = renderer.domElement;

    const onPointerDown = (event: PointerEvent) => {
      dragging = true;
      dragMoved = 0;
      lastX = event.clientX;
      domElement.setPointerCapture?.(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      lastX = event.clientX;
      dragMoved += Math.abs(dx);
      manualAngle += dx * 0.006;
      spinVelocity = dx * 0.0009;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      domElement.releasePointerCapture?.(event.pointerId);
      if (dragMoved > 6) return;

      const rect = domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(lampHitTargets, false);
      if (hits.length > 0) {
        spawnBurst();
        stateRef.current.onSummon();
      }
    };

    domElement.style.touchAction = 'pan-y';
    domElement.style.cursor = 'grab';
    domElement.addEventListener('pointerdown', onPointerDown);
    domElement.addEventListener('pointermove', onPointerMove);
    domElement.addEventListener('pointerup', onPointerUp);
    domElement.addEventListener('pointercancel', onPointerUp);

    /* -------------------------------------------------------------- resize */
    const resize = () => {
      const width = mount.clientWidth || 1;
      const height = mount.clientHeight || 1;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.fov = width < 520 ? 46 : 38;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(mount);
    window.addEventListener('resize', resize);

    /* ------------------------------------------------------------- animate */
    const clock = new THREE.Clock();
    let raf = 0;
    let rise = 0; // 0 = inside lamp, 1 = fully out
    let energy = 0; // speaking/thinking pulse
    let elapsed = 0;
    let running = true;

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(clock.getDelta(), 0.05);
      elapsed += dt;
      const { awake: isAwake, thinking: isThinking } = stateRef.current;

      const targetRise = isAwake ? 1 : 0;
      const riseSpeed = isAwake ? 2.4 : 1.6;
      rise += (targetRise - rise) * Math.min(1, dt * riseSpeed * 2.2);

      energy += ((isThinking ? 1 : 0) - energy) * Math.min(1, dt * 5);

      // gentle idle motion
      if (!prefersReducedMotion) {
        manualAngle += spinVelocity;
        spinVelocity *= 0.94;
        world.rotation.y = manualAngle * 0.6 + Math.sin(elapsed * 0.28) * 0.22;
        lamp.position.y = Math.sin(elapsed * 1.1) * 0.012;
      } else {
        world.rotation.y = manualAngle * 0.6;
      }

      // genie emerges from the spout
      const visible = rise > 0.02;
      genie.visible = visible;
      if (visible) {
        const bob = prefersReducedMotion ? 0 : Math.sin(elapsed * 1.7) * 0.05;
        genie.position.y = 0.5 + rise * 0.62 + bob;
        genie.position.x = -0.02;
        const scale = 0.45 + rise * 0.42 + energy * 0.03;
        genie.scale.setScalar(scale);
        genie.rotation.y = Math.sin(elapsed * 0.9) * 0.12;
        genie.rotation.z = Math.sin(elapsed * 1.3) * 0.02;
        spiritMat.opacity = 0.25 + rise * 0.68;
        spiritMat.emissiveIntensity = 0.5 + rise * 0.5 + energy * 0.9;
        armL.rotation.z = -0.85 + Math.sin(elapsed * 2.1) * 0.08 + energy * 0.25;
        armR.rotation.z = 0.85 - Math.sin(elapsed * 2.1) * 0.08 - energy * 0.25;
        handL.position.y = 1.34 + Math.sin(elapsed * 2.6) * 0.03;
        handR.position.y = 1.34 - Math.sin(elapsed * 2.6) * 0.03;
      }

      // lamp glow follows the genie state
      const glowTarget = isAwake ? 3.4 : 1.5;
      lampGlow.intensity += (glowTarget - lampGlow.intensity) * Math.min(1, dt * 3);
      emberMat.opacity = 0.35 + rise * 0.45 + Math.sin(elapsed * 4) * 0.06;
      ringMat.opacity = 0.2 + rise * 0.35 + Math.sin(elapsed * 1.5) * 0.05;
      floorRing.scale.setScalar(1 + rise * 0.08 + Math.sin(elapsed * 1.2) * 0.01);
      eyeMat.color.setRGB(1, 0.92 + energy * 0.08, 0.65 + energy * 0.35);

      // drifting sparkles
      if (!prefersReducedMotion) {
        const posAttr = particleGeo.attributes.position as THREE.BufferAttribute;
        const array = posAttr.array as Float32Array;
        for (let i = 0; i < PARTICLE_COUNT; i++) {
          const iy = i * 3 + 1;
          array[iy] += speeds[i] * dt * (0.35 + rise * 0.85);
          if (array[iy] > 4.4) {
            array[iy] = 0.85;
          }
          const ix = i * 3;
          const iz = i * 3 + 2;
          const wobble = Math.sin(elapsed * 0.9 + phases[i]) * 0.0016;
          array[ix] += wobble;
          array[iz] += Math.cos(elapsed * 0.7 + phases[i]) * 0.0016;
        }
        posAttr.needsUpdate = true;
        particleMat.opacity = 0.35 + rise * 0.5;
      }

      // burst smoke
      if (burstRef.current > 0) {
        const attr = burstGeo.attributes.position as THREE.BufferAttribute;
        const array = attr.array as Float32Array;
        for (let i = 0; i < BURST_COUNT; i++) {
          const ix = i * 3;
          array[ix] += burstVelocity[ix] * dt;
          array[ix + 1] += burstVelocity[ix + 1] * dt;
          array[ix + 2] += burstVelocity[ix + 2] * dt;
          burstVelocity[ix + 1] -= 1.35 * dt;
        }
        attr.needsUpdate = true;
        burstMat.opacity = Math.max(0, burstMat.opacity - dt * 0.62);
        if (burstMat.opacity <= 0.01) burstRef.current = 0;
      }

      renderer.render(scene, camera);
    };

    tick();

    const onVisibility = () => {
      if (document.hidden) {
        if (running) {
          cancelAnimationFrame(raf);
          running = false;
        }
      } else if (!running) {
        running = true;
        clock.getDelta();
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    /* ------------------------------------------------------------- cleanup */
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
      observer?.disconnect();
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', onPointerUp);
      domElement.removeEventListener('pointercancel', onPointerUp);
      cancelAnimationFrame(raf);
      for (const item of disposables) {
        try {
          item.dispose();
        } catch {
          /* ignore */
        }
      }
      renderer.dispose();
      if (domElement.parentNode === mount) mount.removeChild(domElement);
    };
  }, []);

  return <div className="genie-scene" ref={mountRef} role="img" aria-label="3D magic lamp with a genie" />;
}
