import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createRealisticEarthTextures } from '../utils/earthTexture';
import {
  buildGreatCirclePoints,
  computeLivePackageProgress,
  latLngToVector3,
  resolveCityHubCoords,
  sampleGreatCircleArc,
} from '../utils/globeMath';

interface ThreeEarthFallbackProps {
  originCity?: string;
  destinationCity?: string;
  currentHub?: string;
  status?: string;
  updatedAtIso?: string;
}

const EARTH_AXIAL_TILT_RAD = THREE.MathUtils.degToRad(-23.44);

const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _normal = new THREE.Vector3();

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.06,
    size / 2,
    size / 2,
    size * 0.5,
  );
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.22)');
  grad.addColorStop(0.45, 'rgba(15, 23, 42, 0.09)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTrackedArcMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uBaseColor: { value: new THREE.Color(0x0284c7) },
      uPulseColor: { value: new THREE.Color(0x10b981) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uBaseColor;
      uniform vec3 uPulseColor;
      varying vec2 vUv;

      void main() {
        float flow = fract(vUv.x - uTime * 0.28);
        float head = smoothstep(0.72, 0.98, flow) * (1.0 - smoothstep(0.98, 1.0, flow));
        float endFade = smoothstep(0.0, 0.05, vUv.x) * (1.0 - smoothstep(0.95, 1.0, vUv.x));
        vec3 col = mix(uBaseColor, uPulseColor, clamp(head * 1.4, 0.0, 1.0));
        float alpha = (0.58 + head * 0.42) * endFade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export const ThreeEarthFallback: React.FC<ThreeEarthFallbackProps> = ({
  originCity,
  destinationCity,
  currentHub,
  status,
  updatedAtIso,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const routeGroupRef = useRef<THREE.Group | null>(null);
  const activePulseDotRef = useRef<{
    from: { lat: number; lng: number };
    to: { lat: number; lng: number };
    mesh: THREE.Mesh;
    baseT: number;
  } | null>(null);
  const activeShaderRef = useRef<THREE.ShaderMaterial | null>(null);
  const requestRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || 460;
    const height = container.clientHeight || 420;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xffffff);

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 100);
    camera.position.set(0.0, 0.96, 3.86);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    container.appendChild(renderer.domElement);

    const sunDir = new THREE.Vector3(-4.5, 1.4, 0.45).normalize();

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x060d1f, 0.08);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfffdf6, 2.9);
    sunLight.position.copy(sunDir).multiplyScalar(6);
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.16);
    rimLight.position.set(3.5, 1.2, -3.5);
    scene.add(rimLight);

    const axialTiltGroup = new THREE.Group();
    axialTiltGroup.rotation.z = EARTH_AXIAL_TILT_RAD;
    scene.add(axialTiltGroup);

    const axisGroup = new THREE.Group();
    const axisMat = new THREE.MeshBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.42,
    });
    const axisNorthGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.14, 10);
    const axisNorth = new THREE.Mesh(axisNorthGeo, axisMat);
    axisNorth.position.y = 1.07;
    axisGroup.add(axisNorth);

    const axisSouthGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.14, 10);
    const axisSouth = new THREE.Mesh(axisSouthGeo, axisMat);
    axisSouth.position.y = -1.07;
    axisGroup.add(axisSouth);

    const poleCapGeo = new THREE.SphereGeometry(0.0075, 10, 10);
    const poleCapMat = new THREE.MeshBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.65,
    });
    const northCap = new THREE.Mesh(poleCapGeo, poleCapMat);
    northCap.position.y = 1.14;
    const southCap = new THREE.Mesh(poleCapGeo, poleCapMat);
    southCap.position.y = -1.14;
    axisGroup.add(northCap, southCap);
    axialTiltGroup.add(axisGroup);

    const earthGroup = new THREE.Group();
    earthGroup.rotation.y = -0.26;
    axialTiltGroup.add(earthGroup);

    const maxAnisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
    const textures = createRealisticEarthTextures(maxAnisotropy);

    const earthGeo = new THREE.SphereGeometry(1, 128, 96);
    const earthMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: textures.albedoMap,
      normalMap: textures.normalMap,
      normalScale: new THREE.Vector2(1.5, 1.5),
      roughnessMap: textures.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.0,
    });

    earthMat.onBeforeCompile = (shader) => {
      shader.uniforms.uNightLightsMap = { value: textures.nightLightsMap };
      shader.uniforms.uSunDir = { value: sunDir };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vEarthWorldNormal;`,
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
           vEarthWorldNormal = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uNightLightsMap;
           uniform vec3 uSunDir;
           varying vec3 vEarthWorldNormal;`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           vec3 nightCityTex = texture2D(uNightLightsMap, vMapUv).rgb;
           float terminatorDot = dot(normalize(vEarthWorldNormal), normalize(uSunDir));
           float nightSideMask = smoothstep(0.12, -0.18, terminatorDot);
           totalEmissiveRadiance += nightCityTex * nightSideMask * 3.1;`,
        );
    };

    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthGroup.add(earthMesh);

    const cloudGeo = new THREE.SphereGeometry(1.012, 96, 64);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.cloudsMap,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      roughness: 0.98,
      metalness: 0,
    });
    cloudMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSunDir = { value: sunDir };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vCloudWorldNormal;`,
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
           vCloudWorldNormal = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uSunDir;
           varying vec3 vCloudWorldNormal;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `float cDayFactor = 0.03 + 0.97 * smoothstep(-0.16, 0.34, dot(normalize(vCloudWorldNormal), normalize(uSunDir)));
           outgoingLight *= cDayFactor;
           #include <opaque_fragment>`,
        );
    };
    const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    earthGroup.add(cloudMesh);

    const innerAtmosGeo = new THREE.SphereGeometry(1.005, 64, 64);
    const innerAtmosMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uDayColor: { value: new THREE.Color(0x7dd3fc) },
        uNightColor: { value: new THREE.Color(0x1e3a8a) },
        uSunDir: { value: sunDir },
      },
      vertexShader: `
        varying vec3 vViewNormal;
        varying vec3 vWorldNormal;
        void main() {
          vViewNormal = normalize(normalMatrix * normal);
          vWorldNormal = normalize((modelMatrix * vec4(normal, 0.0)).xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uDayColor;
        uniform vec3 uNightColor;
        uniform vec3 uSunDir;
        varying vec3 vViewNormal;
        varying vec3 vWorldNormal;
        void main() {
          float viewDot = clamp(dot(vViewNormal, vec3(0.0, 0.0, 1.0)), 0.0, 1.0);
          float fresnel = pow(1.0 - viewDot, 3.6);
          float dayFactor = smoothstep(-0.25, 0.5, dot(normalize(vWorldNormal), normalize(uSunDir)));
          vec3 col = mix(uNightColor, uDayColor, dayFactor);
          float alpha = fresnel * (0.28 + 0.36 * dayFactor);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const innerAtmosMesh = new THREE.Mesh(innerAtmosGeo, innerAtmosMat);
    scene.add(innerAtmosMesh);

    const outerAtmosGeo = new THREE.SphereGeometry(1.046, 64, 64);
    const outerAtmosMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0x93c5fd) },
        uSunDir: { value: sunDir },
      },
      vertexShader: `
        varying vec3 vViewNormal;
        varying vec3 vWorldNormal;
        void main() {
          vViewNormal = normalize(normalMatrix * normal);
          vWorldNormal = normalize((modelMatrix * vec4(normal, 0.0)).xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform vec3 uSunDir;
        varying vec3 vViewNormal;
        varying vec3 vWorldNormal;
        void main() {
          float rim = pow(clamp(0.54 - dot(vViewNormal, vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 2.6);
          float sunScatter = 0.25 + 0.75 * smoothstep(-0.2, 0.6, dot(normalize(vWorldNormal), normalize(uSunDir)));
          float alpha = clamp(rim * 0.72 * sunScatter, 0.0, 0.42);
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    const outerAtmosMesh = new THREE.Mesh(outerAtmosGeo, outerAtmosMat);
    scene.add(outerAtmosMesh);

    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(2.35, 2.35);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -1.19;
    scene.add(shadowPlane);

    const routeGroup = new THREE.Group();
    earthGroup.add(routeGroup);
    routeGroupRef.current = routeGroup;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableZoom = false;
    controls.enablePan = false;
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.rotateSpeed = 0.65;

    let frameId = 0;
    let disposed = false;
    let contextLost = false;
    let elapsed = 0;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed || contextLost) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 75);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed || contextLost) return;
      const now = performance.now();
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += isSoftwareGl ? 0.045 : dt;

      earthGroup.rotation.y += isSoftwareGl ? 0.008 : dt * 0.095;
      cloudMesh.rotation.y += isSoftwareGl ? 0.0025 : dt * 0.028;

      if (activeShaderRef.current) {
        activeShaderRef.current.uniforms.uTime.value = elapsed;
      }

      const activePulse = activePulseDotRef.current;
      if (activePulse) {
        const pulseScale = 1 + 0.28 * Math.sin(elapsed * 4.5);
        activePulse.mesh.scale.setScalar(pulseScale);
        const span = Math.max(0.1, activePulse.baseT);
        const t = activePulse.baseT >= 0.99 ? 1 : (elapsed * 0.22) % span;
        const [ax, ay, az] = sampleGreatCircleArc(
          activePulse.from,
          activePulse.to,
          1.014,
          t,
          0.22,
        );
        activePulse.mesh.position.set(ax, ay, az);
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
    };

    const handleContextRestored = () => {
      if (disposed) return;
      contextLost = false;
      lastTime = performance.now();
      tick();
    };

    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    requestRenderRef.current = () => {
      if (!disposed && !contextLost) {
        renderer.render(scene, camera);
      }
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    tick();

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || disposed) return;
      const w = Math.max(240, Math.round(entry.contentRect.width));
      const h = Math.max(240, Math.round(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      resizeObserver.disconnect();
      controls.dispose();
      axisNorthGeo.dispose();
      axisSouthGeo.dispose();
      axisMat.dispose();
      poleCapGeo.dispose();
      poleCapMat.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      cloudGeo.dispose();
      cloudMat.dispose();
      innerAtmosGeo.dispose();
      innerAtmosMat.dispose();
      outerAtmosGeo.dispose();
      outerAtmosMat.dispose();
      shadowGeo.dispose();
      shadowMat.dispose();
      shadowTex.dispose();
      textures.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  useEffect(() => {
    const routeGroup = routeGroupRef.current;
    if (!routeGroup) return;

    while (routeGroup.children.length > 0) {
      const child = routeGroup.children[0];
      routeGroup.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
    }
    activeShaderRef.current = null;
    activePulseDotRef.current = null;

    if (!originCity || !destinationCity) {
      requestRenderRef.current?.();
      return;
    }

    const origin = resolveCityHubCoords(originCity, 0);
    const dest = resolveCityHubCoords(destinationCity, 4);
    const current = currentHub ? resolveCityHubCoords(currentHub, 2) : null;

    const baseT = computeLivePackageProgress(
      current ? [origin, current, dest] : [origin, dest],
      status || 'In Transit at Hub',
      current,
      Date.now(),
      updatedAtIso,
    );

    // Traveled glowing emerald arc up to live package position
    const traveledSteps = Math.max(8, Math.round(48 * baseT));
    const traveledPts: THREE.Vector3[] = [];
    for (let i = 0; i <= traveledSteps; i += 1) {
      const frac = (i / traveledSteps) * Math.max(0.03, baseT);
      const [x, y, z] = sampleGreatCircleArc(origin, dest, 1.015, frac, 0.22);
      traveledPts.push(new THREE.Vector3(x, y, z));
    }
    const traveledCurve = new THREE.CatmullRomCurve3(traveledPts);
    const activeCoreGeo = new THREE.TubeGeometry(traveledCurve, 48, 0.0074, 8, false);
    const activeCoreMat = createTrackedArcMaterial();
    routeGroup.add(new THREE.Mesh(activeCoreGeo, activeCoreMat));
    activeShaderRef.current = activeCoreMat;

    // Outer translucent glow halo wrapping the traveled corridor arc
    const glowHaloGeo = new THREE.TubeGeometry(traveledCurve, 48, 0.019, 8, false);
    const glowHaloMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    routeGroup.add(new THREE.Mesh(glowHaloGeo, glowHaloMat));

    // Remaining sky-blue corridor ahead of the live package
    if (baseT < 0.98) {
      const remSteps = Math.max(6, Math.round(48 * (1 - baseT)));
      const remPts: THREE.Vector3[] = [];
      for (let i = 0; i <= remSteps; i += 1) {
        const frac = baseT + (i / remSteps) * (1 - baseT);
        const [x, y, z] = sampleGreatCircleArc(origin, dest, 1.014, frac, 0.22);
        remPts.push(new THREE.Vector3(x, y, z));
      }
      const remCurve = new THREE.CatmullRomCurve3(remPts);
      const remGeo = new THREE.TubeGeometry(remCurve, 32, 0.0046, 8, false);
      const remMat = new THREE.MeshBasicMaterial({
        color: 0x0ea5e9,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      });
      routeGroup.add(new THREE.Mesh(remGeo, remMat));
    } else {
      // Subtle full arc reference when delivered
      const fullArc = buildGreatCirclePoints(origin, dest, 1.013, 48, 0.22).map(
        ([x, y, z]) => new THREE.Vector3(x, y, z),
      );
      const fullCurve = new THREE.CatmullRomCurve3(fullArc);
      routeGroup.add(
        new THREE.Mesh(
          new THREE.TubeGeometry(fullCurve, 48, 0.004, 8, false),
          new THREE.MeshBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.25 }),
        ),
      );
    }

    const placeSurfaceMarker = (lat: number, lng: number, colorHex: number) => {
      const [px, py, pz] = latLngToVector3(lat, lng, 1.006);
      _pos.set(px, py, pz);
      _normal.copy(_pos).normalize();

      const discGeo = new THREE.CylinderGeometry(0.019, 0.019, 0.004, 24);
      const discMat = new THREE.MeshBasicMaterial({ color: colorHex });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.copy(_pos);
      disc.quaternion.setFromUnitVectors(_up, _normal);
      routeGroup.add(disc);
    };

    placeSurfaceMarker(origin.lat, origin.lng, 0x0284c7);
    placeSurfaceMarker(dest.lat, dest.lng, 0x059669);
    if (current) {
      placeSurfaceMarker(current.lat, current.lng, 0xf59e0b);
    }

    // Live package location beacon anchored at current corridor progress
    const liveDotGeo = new THREE.SphereGeometry(0.022, 16, 16);
    const liveDotMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    const liveDotMesh = new THREE.Mesh(liveDotGeo, liveDotMat);
    const [lx, ly, lz] = sampleGreatCircleArc(origin, dest, 1.015, baseT, 0.22);
    liveDotMesh.position.set(lx, ly, lz);
    routeGroup.add(liveDotMesh);

    const dotGeo = new THREE.SphereGeometry(0.015, 14, 14);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xa7f3d0 });
    const dotMesh = new THREE.Mesh(dotGeo, dotMat);
    const [sx, sy, sz] = sampleGreatCircleArc(origin, dest, 1.014, baseT * 0.5, 0.22);
    dotMesh.position.set(sx, sy, sz);
    routeGroup.add(dotMesh);

    activePulseDotRef.current = {
      from: origin,
      to: dest,
      mesh: dotMesh,
      baseT,
    };

    requestRenderRef.current?.();
  }, [originCity, destinationCity, currentHub, status, updatedAtIso]);

  return (
    <div
      ref={containerRef}
      data-testid="three-earth-fallback"
      aria-label="Interactive rotating 3D Earth on a 23.4 degree axial tilt"
      className="w-full h-full cursor-grab active:cursor-grabbing"
    />
  );
};
