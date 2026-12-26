import * as THREE from 'three';

export interface LoftSection {
  center: THREE.Vector3;
  rx: number; // half-width (local X)
  ryTop: number; // height above center (local +Y)
  ryBot: number; // depth below center (local -Y)
  /** Optional custom radial modulation: theta in [0..2PI], 0 = +X, PI/2 = +Y (top), PI = -X, 3PI/2 = -Y (bottom) */
  shapeMod?: (theta: number) => number;
  /** Optional dorsal / ventral color blend override */
  dorsalColor?: THREE.Color;
  ventralColor?: THREE.Color;
}

export interface OrganicLoftOptions {
  sections: LoftSection[];
  radialSegments?: number;
  curveSubdivisions?: number;
  closeStart?: boolean;
  closeEnd?: boolean;
  defaultDorsal?: THREE.Color;
  defaultLateral?: THREE.Color;
  defaultVentral?: THREE.Color;
  /** Smoothly bend color band upward or downward (-1..1) */
  bellyHeight?: number;
  /** Subtle organic muscle/rib variation */
  vertexMod?: (
    u: number, // 0..1 along length
    theta: number, // angle around cross section
    p: THREE.Vector3,
    normalOut: THREE.Vector3,
  ) => void;
  colorMod?: (u: number, theta: number, color: THREE.Color) => void;
  uvRepeatU?: number;
  uvRepeatV?: number;
}

/**
 * High-polygon organic lofted BufferGeometry builder with Catmull-Rom interpolation
 * across elliptical/sculpted cross-sections and smooth anatomical vertex coloring.
 * Produces seamless, muscle-sculpted dinosaur anatomy with ZERO boxy primitive seams.
 */
export function buildOrganicLoft(opts: OrganicLoftOptions): THREE.BufferGeometry {
  const {
    sections,
    radialSegments = 28,
    curveSubdivisions = 28,
    closeStart = true,
    closeEnd = true,
    defaultDorsal = new THREE.Color('#7ca828'),
    defaultLateral = new THREE.Color('#92bf3a'),
    defaultVentral = new THREE.Color('#d2e674'),
    bellyHeight = -0.15,
    uvRepeatU = 1,
    uvRepeatV = 1,
  } = opts;

  const n = sections.length;
  const centers = sections.map((s) => s.center);
  const curve = new THREE.CatmullRomCurve3(centers, false, 'centripetal', 0.5);

  const rxArr = sections.map((s) => s.rx);
  const ryTopArr = sections.map((s) => s.ryTop);
  const ryBotArr = sections.map((s) => s.ryBot);

  const sampleLinear = (arr: number[], u: number) => {
    const f = u * (arr.length - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(arr.length - 1, i0 + 1);
    const t = f - i0;
    // Smooth cosine blend for softer anatomical transitions
    const st = (1 - Math.cos(t * Math.PI)) * 0.5;
    return arr[i0] * (1 - st) + arr[i1] * st;
  };

  const sampleShapeMod = (u: number, theta: number) => {
    const f = u * (n - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(n - 1, i0 + 1);
    const t = f - i0;
    const m0 = sections[i0].shapeMod ? sections[i0].shapeMod!(theta) : 1;
    const m1 = sections[i1].shapeMod ? sections[i1].shapeMod!(theta) : 1;
    return m0 * (1 - t) + m1 * t;
  };

  const rings = curveSubdivisions;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const worldUp = new THREE.Vector3(0, 1, 0);
  const fallbackRight = new THREE.Vector3(1, 0, 0);
  const tangent = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const p = new THREE.Vector3();
  const radialDir = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  let hasPrevFrame = false;
  const prevRight = new THREE.Vector3();

  for (let i = 0; i <= rings; i++) {
    const u = i / rings;
    const center = curve.getPointAt(u);
    curve.getTangentAt(u, tangent).normalize();

    // Stabilized frame aligned with worldUp without abrupt flips on near-vertical limbs
    if (Math.abs(tangent.dot(worldUp)) > 0.94) {
      if (hasPrevFrame) {
        right.copy(prevRight).addScaledVector(tangent, -prevRight.dot(tangent));
        if (right.lengthSq() < 1e-6) right.copy(fallbackRight);
        right.normalize();
      } else {
        right.copy(fallbackRight).addScaledVector(tangent, -fallbackRight.dot(tangent)).normalize();
      }
    } else {
      right.crossVectors(tangent, worldUp).normalize();
    }
    up.crossVectors(right, tangent).normalize();
    if (up.y < 0 && Math.abs(tangent.y) < 0.85) {
      up.negate();
      right.negate();
    }
    prevRight.copy(right);
    hasPrevFrame = true;

    const rx = sampleLinear(rxArr, u);
    const ryTop = sampleLinear(ryTopArr, u);
    const ryBot = sampleLinear(ryBotArr, u);

    for (let j = 0; j <= radialSegments; j++) {
      const v = j / radialSegments;
      const theta = v * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const sMod = sampleShapeMod(u, theta);
      const ry = sinT >= 0 ? ryTop : ryBot;

      const lx = cosT * rx * sMod;
      const ly = sinT * ry * sMod;

      p.copy(center).addScaledVector(right, lx).addScaledVector(up, ly);
      radialDir.copy(right).multiplyScalar(cosT).addScaledVector(up, sinT).normalize();

      if (opts.vertexMod) {
        opts.vertexMod(u, theta, p, radialDir);
      }

      positions.push(p.x, p.y, p.z);
      uvs.push(u * uvRepeatU, v * uvRepeatV);

      // Smooth dorsal -> lateral -> ventral anatomical color gradient
      if (sinT > bellyHeight) {
        const t = Math.min(1, (sinT - bellyHeight) / (1 - bellyHeight));
        tmpColor.copy(defaultLateral).lerp(defaultDorsal, Math.pow(t, 0.85));
      } else {
        const t = Math.min(1, (bellyHeight - sinT) / (bellyHeight + 1));
        tmpColor.copy(defaultLateral).lerp(defaultVentral, Math.pow(t, 0.72));
      }

      if (opts.colorMod) {
        opts.colorMod(u, theta, tmpColor);
      }
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  // (right, up, tangent) is left-handed (right x up = -tangent), so (a, b, d) produces
  // tangent x up = +right (outward-facing CCW triangles).
  const stride = radialSegments + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  // Smooth rounded caps for organic closed tips/shoulders
  if (closeStart) {
    const startCenter = curve.getPointAt(0);
    const startIdx = positions.length / 3;
    positions.push(startCenter.x, startCenter.y, startCenter.z);
    uvs.push(0, 0.5);
    colors.push(defaultLateral.r, defaultLateral.g, defaultLateral.b);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(startIdx, j, j + 1);
    }
  }

  if (closeEnd) {
    const endCenter = curve.getPointAt(1);
    const endIdx = positions.length / 3;
    positions.push(endCenter.x, endCenter.y, endCenter.z);
    uvs.push(1, 0.5);
    colors.push(defaultLateral.r, defaultLateral.g, defaultLateral.b);
    const ringOffset = rings * stride;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(endIdx, ringOffset + j + 1, ringOffset + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Helper to create a curved conical tooth or talon claw with smooth normals.
 */
export function buildCurvedCone(
  baseRadius: number,
  length: number,
  curveAmount: number,
  radialSegs = 12,
  lengthSegs = 10,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs;
    const r = baseRadius * Math.pow(1 - t, 0.88) + (t === 1 ? 0 : 0.002);
    const y = t * length;
    const zCurve = -t * t * curveAmount;
    for (let j = 0; j <= radialSegs; j++) {
      const a = (j / radialSegs) * Math.PI * 2;
      // Slightly oval cross section for realistic theropod blade teeth/claws
      positions.push(Math.cos(a) * r * 0.78, y, Math.sin(a) * r * 1.12 + zCurve);
      uvs.push(j / radialSegs, t);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < lengthSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
