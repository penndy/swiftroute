import * as THREE from 'three';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlas50m from 'world-atlas/countries-50m.json';
import { SWIFTROUTE_HUB_COORDS } from './globeMath';

export interface EarthTextureBundle {
  albedoMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  cloudsMap: THREE.CanvasTexture;
  nightLightsMap: THREE.CanvasTexture;
  dispose: () => void;
}

// Fast deterministic integer-hash value noise for 2048x1024 procedural geography
function hash2(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm4(x: number, y: number): number {
  return (
    0.52 * smoothNoise(x, y) +
    0.26 * smoothNoise(x * 2.07 + 7.1, y * 2.07 + 3.4) +
    0.14 * smoothNoise(x * 4.21 + 19.7, y * 4.21 + 11.2) +
    0.08 * smoothNoise(x * 8.43 + 31.3, y * 8.43 + 23.8)
  );
}

function ridgedNoise(x: number, y: number): number {
  const n1 = 1 - Math.abs(smoothNoise(x, y) * 2 - 1);
  const n2 = 1 - Math.abs(smoothNoise(x * 2.15 + 4.3, y * 2.15 + 9.1) * 2 - 1);
  const n3 = 1 - Math.abs(smoothNoise(x * 4.41 + 15.2, y * 4.41 + 6.7) * 2 - 1);
  const base = n1 * 0.56 + n2 * 0.29 + n3 * 0.15;
  return base * base;
}

function tracePolygonRings(
  ctx: CanvasRenderingContext2D,
  rings: number[][][],
  width: number,
  height: number,
) {
  for (const ring of rings) {
    if (ring.length === 0) continue;
    let prevLng = ring[0][0];
    for (let i = 0; i < ring.length; i += 1) {
      const [lng, lat] = ring[i];
      const x = ((lng + 180) / 360) * width;
      const y = ((90 - lat) / 180) * height;
      if (i === 0 || Math.abs(lng - prevLng) > 180) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      prevLng = lng;
    }
    ctx.closePath();
  }
}

export function createRealisticEarthTextures(
  maxAnisotropy = 16,
): EarthTextureBundle {
  const width = 2048;
  const height = 1024;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = width;
  albedoCanvas.height = height;
  const albedoCtx = albedoCanvas.getContext('2d')!;

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskCtx = maskCanvas.getContext('2d')!;

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = width;
  normalCanvas.height = height;
  const normalCtx = normalCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = width;
  roughCanvas.height = height;
  const roughCtx = roughCanvas.getContext('2d')!;

  const cloudsCanvas = document.createElement('canvas');
  cloudsCanvas.width = width;
  cloudsCanvas.height = height;
  const cloudsCtx = cloudsCanvas.getContext('2d')!;

  const nightCanvas = document.createElement('canvas');
  nightCanvas.width = width;
  nightCanvas.height = height;
  const nightCtx = nightCanvas.getContext('2d')!;

  // 1. Render 1:50m TopoJSON cartographic land, continental shelves & country boundaries
  maskCtx.fillStyle = '#000000';
  maskCtx.fillRect(0, 0, width, height);

  const topology = worldAtlas50m as unknown as Topology<{
    countries: GeometryCollection;
    land: GeometryCollection;
  }>;
  const landGeo = feature(topology, topology.objects.land);
  const countriesGeo = feature(topology, topology.objects.countries);

  maskCtx.beginPath();
  for (const feat of landGeo.features) {
    const geom = feat.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon') {
      tracePolygonRings(maskCtx, geom.coordinates, width, height);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        tracePolygonRings(maskCtx, poly, width, height);
      }
    }
  }

  // Outer shallow shelf gradient (green channel)
  maskCtx.lineJoin = 'round';
  maskCtx.strokeStyle = 'rgb(0, 125, 0)';
  maskCtx.lineWidth = 14;
  maskCtx.stroke();

  maskCtx.strokeStyle = 'rgb(0, 225, 0)';
  maskCtx.lineWidth = 5;
  maskCtx.stroke();

  // Solid land fill (red channel = 255)
  maskCtx.fillStyle = 'rgb(255, 255, 0)';
  maskCtx.fill();

  // Subtle inland country borders in blue channel
  maskCtx.beginPath();
  for (const feat of countriesGeo.features) {
    const geom = feat.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon') {
      tracePolygonRings(maskCtx, geom.coordinates, width, height);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        tracePolygonRings(maskCtx, poly, width, height);
      }
    }
  }
  maskCtx.strokeStyle = 'rgb(255, 255, 190)';
  maskCtx.lineWidth = 1.1;
  maskCtx.stroke();

  const maskData = maskCtx.getImageData(0, 0, width, height).data;
  const albedoImg = albedoCtx.createImageData(width, height);
  const normalImg = normalCtx.createImageData(width, height);
  const roughImg = roughCtx.createImageData(width, height);
  const cloudsImg = cloudsCtx.createImageData(width, height);
  const nightImg = nightCtx.createImageData(width, height);

  const heightField = new Float32Array(width * height);

  // 2. High-detail biomes, mountain cordilleras, ocean bathymetry, city lights & swirling clouds
  for (let y = 0; y < height; y += 1) {
    const lat = 90 - (y / height) * 180;
    const absLat = Math.abs(lat);
    const ny = (y / height) * 20;

    for (let x = 0; x < width; x += 1) {
      const pIdx = y * width + x;
      const idx = pIdx * 4;
      const landChannel = maskData[idx];
      const shelfChannel = maskData[idx + 1];
      const borderChannel = maskData[idx + 2];

      const isLand = landChannel > 128;
      const isBorder = isLand && borderChannel > 100;

      const nx = (x / width) * 40;
      const n1 = fbm4(nx, ny);
      const n2 = fbm4(nx * 2.1 + 14.3, ny * 2.1 + 7.9);
      const ridge = ridgedNoise(nx * 1.45 + 3.2, ny * 1.45 + 8.6);

      let r = 0;
      let g = 0;
      let b = 0;
      let elevVal = 0;
      let roughVal = 110;

      let nightR = 0;
      let nightG = 0;
      let nightB = 0;

      if (!isLand) {
        const depthNoise = n1 * 0.65 + n2 * 0.35;
        const shelfFactor = Math.min(1, shelfChannel / 220);

        if (absLat > 78 + n1 * 4.0) {
          // Arctic & Antarctic sea ice
          r = 236;
          g = 245;
          b = 252;
          elevVal = 0.08 + depthNoise * 0.08;
          roughVal = 200;
        } else {
          // Rich satellite deep cobalt-navy ocean -> turquoise coastal shelf
          const deepR = 4 + depthNoise * 7;
          const deepG = 24 + depthNoise * 18;
          const deepB = 78 + depthNoise * 36;

          const shelfR = 20 + depthNoise * 18;
          const shelfG = 104 + depthNoise * 28;
          const shelfB = 166 + depthNoise * 26;

          r = Math.round(deepR * (1 - shelfFactor) + shelfR * shelfFactor);
          g = Math.round(deepG * (1 - shelfFactor) + shelfG * shelfFactor);
          b = Math.round(deepB * (1 - shelfFactor) + shelfB * shelfFactor);
          elevVal = shelfFactor * 0.05 + depthNoise * 0.025;
          roughVal = Math.round(86 + shelfFactor * 36);
        }
      } else {
        const rawElev = n1 * 0.44 + n2 * 0.24 + ridge * 0.42;
        const elev = Math.min(1, Math.max(0, rawElev));
        elevVal = 0.22 + elev * 0.78;
        roughVal = Math.round(188 + elev * 52);

        const latWarp = absLat + (n2 - 0.5) * 16;
        const moisture = fbm4(nx * 0.85 + 42.1, ny * 0.85 + 19.4);

        if (latWarp > 68 || elev > 0.75) {
          // High polar ice sheets (Greenland, Arctic) & alpine peaks
          const rockMix = Math.max(0, Math.min(1, (elev - 0.65) * 5));
          r = Math.round(196 + rockMix * 52);
          g = Math.round(206 + rockMix * 44);
          b = Math.round(216 + rockMix * 36);
        } else if (elev > 0.58) {
          // Alpine rocky cordilleras
          const t = (elev - 0.58) / 0.17;
          r = Math.round(108 + t * 56);
          g = Math.round(112 + t * 50);
          b = Math.round(90 + t * 54);
        } else {
          const aridZone =
            latWarp >= 14 && latWarp <= 41
              ? Math.max(0, 1 - Math.abs(latWarp - 27) / 14)
              : 0;
          const aridWeight = Math.max(0, Math.min(1, aridZone * (1.18 - moisture * 1.4)));
          const tropicalWeight = Math.max(0, Math.min(1, 1 - latWarp / 22));

          // Deep lush forest
          const tropR = 24 + elev * 24;
          const tropG = 94 + elev * 34;
          const tropB = 48 + elev * 18;

          // Temperate forests & fertile valleys
          const tempR = 56 + elev * 48 + (1 - moisture) * 26;
          const tempG = 114 + elev * 40;
          const tempB = 60 + elev * 24;

          const greenR = tempR * (1 - tropicalWeight) + tropR * tropicalWeight;
          const greenG = tempG * (1 - tropicalWeight) + tropG * tropicalWeight;
          const greenB = tempB * (1 - tropicalWeight) + tropB * tropicalWeight;

          // Warm western plateaus & desert sandstone
          const aridR = 172 + elev * 46;
          const aridG = 152 + elev * 38;
          const aridB = 110 + elev * 28;

          r = Math.round(greenR * (1 - aridWeight) + aridR * aridWeight);
          g = Math.round(greenG * (1 - aridWeight) + aridG * aridWeight);
          b = Math.round(greenB * (1 - aridWeight) + aridB * aridWeight);
        }

        if (isBorder) {
          r = Math.max(0, r - 5);
          g = Math.max(0, g - 4);
          b = Math.max(0, b - 4);
        }

        // Procedural night-side urban corridor & coastal city lights (realistic satellite night view)
        if (absLat < 62 && elev < 0.62) {
          const coastalProximity = Math.min(1, shelfChannel / 195);
          const urbanCorridor = fbm4(nx * 1.45 + 88.2, ny * 1.45 + 41.9);
          const citySpark = hash2(x * 3 + 17, y * 3 + 53);
          const density =
            urbanCorridor * 0.62 + coastalProximity * 0.38 - Math.max(0, elev - 0.34) * 0.5;
          if (density > 0.58 && citySpark > 0.62) {
            const lum = Math.min(1, (citySpark - 0.62) * 3.2 * ((density - 0.58) * 2.9 + 0.38));
            nightR = Math.round(255 * lum);
            nightG = Math.round((202 + citySpark * 42) * lum);
            nightB = Math.round(108 * lum);
          }
        }
      }

      heightField[pIdx] = elevVal;

      albedoImg.data[idx] = r;
      albedoImg.data[idx + 1] = g;
      albedoImg.data[idx + 2] = b;
      albedoImg.data[idx + 3] = 255;

      roughImg.data[idx] = roughVal;
      roughImg.data[idx + 1] = roughVal;
      roughImg.data[idx + 2] = roughVal;
      roughImg.data[idx + 3] = 255;

      nightImg.data[idx] = nightR;
      nightImg.data[idx + 1] = nightG;
      nightImg.data[idx + 2] = nightB;
      nightImg.data[idx + 3] = 255;

      // Swirling cyclonic clouds on the globe
      const warpX = fbm4(nx * 0.45 + 11.2, ny * 0.55 + 5.7) * 3.8;
      const warpY = fbm4(nx * 0.45 + 27.9, ny * 0.55 + 19.3) * 2.4;
      const cNoise = fbm4(nx * 0.88 + warpX + 31.7, ny * 1.18 + warpY + 14.2);
      const cloudDetail = smoothNoise(nx * 3.4 + warpX, ny * 3.8 + warpY);
      const combinedCloud = cNoise * 0.76 + cloudDetail * 0.24;
      const cloudAlpha =
        combinedCloud > 0.535
          ? Math.min(242, Math.round((combinedCloud - 0.535) * 560))
          : 0;
      cloudsImg.data[idx] = 255;
      cloudsImg.data[idx + 1] = 255;
      cloudsImg.data[idx + 2] = 255;
      cloudsImg.data[idx + 3] = cloudAlpha;
    }
  }

  // 3. Compute Tangent-Space Normal Map
  const strength = 5.5;
  for (let y = 0; y < height; y += 1) {
    const yUp = Math.max(0, y - 1);
    const yDown = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const xLeft = (x - 1 + width) % width;
      const xRight = (x + 1) % width;

      const hL = heightField[y * width + xLeft];
      const hR = heightField[y * width + xRight];
      const hU = heightField[yUp * width + x];
      const hD = heightField[yDown * width + x];

      const dx = (hL - hR) * strength;
      const dy = (hU - hD) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * width + x) * 4;
      normalImg.data[idx] = Math.round((dx * invLen * 0.5 + 0.5) * 255);
      normalImg.data[idx + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      normalImg.data[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      normalImg.data[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(albedoImg, 0, 0);
  normalCtx.putImageData(normalImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  cloudsCtx.putImageData(cloudsImg, 0, 0);
  nightCtx.putImageData(nightImg, 0, 0);

  // Paint golden-amber metropolitan & SwiftRoute hub glow clusters on nightLightsMap
  const nightHubNodes: Array<{ lat: number; lng: number; radius: number }> = [
    ...SWIFTROUTE_HUB_COORDS.map((h) => ({ lat: h.lat, lng: h.lng, radius: 14 })),
    { lat: 48.8566, lng: 2.3522, radius: 18 }, // Paris
    { lat: 40.4168, lng: -3.7038, radius: 15 }, // Madrid
    { lat: 41.9028, lng: 12.4964, radius: 16 }, // Rome
    { lat: 55.7558, lng: 37.6173, radius: 17 }, // Moscow
    { lat: 30.0444, lng: 31.2357, radius: 17 }, // Cairo
    { lat: -23.5505, lng: -46.6333, radius: 18 }, // Sao Paulo
    { lat: -22.9068, lng: -43.1729, radius: 15 }, // Rio
    { lat: -34.6037, lng: -58.3816, radius: 15 }, // Buenos Aires
    { lat: 19.4326, lng: -99.1332, radius: 17 }, // Mexico City
    { lat: 31.2304, lng: 121.4737, radius: 18 }, // Shanghai
    { lat: 39.9042, lng: 116.4074, radius: 18 }, // Beijing
    { lat: 22.3193, lng: 114.1694, radius: 16 }, // Hong Kong
    { lat: 19.076, lng: 72.8777, radius: 17 }, // Mumbai
    { lat: 28.6139, lng: 77.209, radius: 17 }, // Delhi
    { lat: 25.2048, lng: 55.2708, radius: 15 }, // Dubai
    { lat: 33.5731, lng: -7.5898, radius: 14 }, // Casablanca
    { lat: 6.5244, lng: 3.3792, radius: 14 }, // Lagos
    { lat: 37.5665, lng: 126.978, radius: 16 }, // Seoul
    { lat: -33.8688, lng: 151.2093, radius: 15 }, // Sydney
  ];

  nightCtx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < nightHubNodes.length; i += 1) {
    const node = nightHubNodes[i];
    const cx = ((node.lng + 180) / 360) * width;
    const cy = ((90 - node.lat) / 180) * height;
    const grad = nightCtx.createRadialGradient(cx, cy, 0.5, cx, cy, node.radius);
    grad.addColorStop(0, 'rgba(255, 243, 176, 1.0)');
    grad.addColorStop(0.32, 'rgba(245, 158, 11, 0.72)');
    grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    nightCtx.fillStyle = grad;
    nightCtx.beginPath();
    nightCtx.arc(cx, cy, node.radius, 0, Math.PI * 2);
    nightCtx.fill();
  }
  nightCtx.globalCompositeOperation = 'source-over';

  const albedoMap = new THREE.CanvasTexture(albedoCanvas);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.anisotropy = maxAnisotropy;

  const normalMap = new THREE.CanvasTexture(normalCanvas);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  const cloudsMap = new THREE.CanvasTexture(cloudsCanvas);
  cloudsMap.colorSpace = THREE.SRGBColorSpace;
  cloudsMap.wrapS = THREE.RepeatWrapping;
  cloudsMap.anisotropy = maxAnisotropy;

  const nightLightsMap = new THREE.CanvasTexture(nightCanvas);
  nightLightsMap.colorSpace = THREE.SRGBColorSpace;
  nightLightsMap.wrapS = THREE.RepeatWrapping;
  nightLightsMap.anisotropy = maxAnisotropy;

  return {
    albedoMap,
    normalMap,
    roughnessMap,
    cloudsMap,
    nightLightsMap,
    dispose: () => {
      albedoMap.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      cloudsMap.dispose();
      nightLightsMap.dispose();
    },
  };
}
