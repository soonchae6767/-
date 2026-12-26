import * as THREE from 'three';
import { groundHeightAt } from './terrain';

interface BloodParticle {
  active: boolean;
  life: number;
  maxLife: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
  canSpawnPuddle: boolean;
}

interface BloodPuddle {
  active: boolean;
  x: number;
  z: number;
  y: number;
  radius: number;
  targetRadius: number;
  rotY: number;
  age: number;
}

/**
 * Lightweight zero-GC instanced crimson blood splatter + persistent ground blood puddle system.
 */
export class BloodSplatterSystem {
  public readonly mesh: THREE.InstancedMesh;
  public readonly puddleMesh: THREE.InstancedMesh;

  private readonly particles: BloodParticle[] = [];
  private readonly maxParticles = 280;
  private cursor = 0;

  private readonly puddles: BloodPuddle[] = [];
  private readonly maxPuddles = 160;
  private puddleCursor = 0;

  private readonly geo: THREE.IcosahedronGeometry;
  private readonly mat: THREE.MeshPhysicalMaterial;
  private readonly puddleGeo: THREE.BufferGeometry;
  private readonly puddleMat: THREE.MeshPhysicalMaterial;
  private readonly dummy = new THREE.Object3D();

  constructor() {
    this.geo = new THREE.IcosahedronGeometry(0.11, 0);
    this.mat = new THREE.MeshPhysicalMaterial({
      color: '#a30816',
      emissive: new THREE.Color('#3b0206'),
      emissiveIntensity: 0.45,
      roughness: 0.16,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.12,
    });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, this.maxParticles);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    // Organic irregular blood pool silhouette (flat disc deformed with multi-lobed splash outline)
    const puddleShape = new THREE.Shape();
    const lobes = 18;
    for (let i = 0; i < lobes; i++) {
      const a = (i / lobes) * Math.PI * 2;
      const r =
        1.0 +
        Math.sin(a * 3 + 0.4) * 0.16 +
        Math.cos(a * 5 - 0.7) * 0.11 +
        Math.sin(a * 7 + 1.2) * 0.06;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) puddleShape.moveTo(px, py);
      else puddleShape.lineTo(px, py);
    }
    puddleShape.closePath();
    this.puddleGeo = new THREE.ShapeGeometry(puddleShape, 12);
    this.puddleGeo.rotateX(-Math.PI / 2);

    this.puddleMat = new THREE.MeshPhysicalMaterial({
      color: '#6b040e',
      emissive: new THREE.Color('#220105'),
      emissiveIntensity: 0.3,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.puddleMesh = new THREE.InstancedMesh(this.puddleGeo, this.puddleMat, this.maxPuddles);
    this.puddleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puddleMesh.frustumCulled = false;
    this.puddleMesh.receiveShadow = true;

    const palette = [
      new THREE.Color('#8f0713'),
      new THREE.Color('#bd0f20'),
      new THREE.Color('#5e040c'),
      new THREE.Color('#d61b2d'),
    ];
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        life: 0,
        maxLife: 1,
        pos: new THREE.Vector3(0, -999, 0),
        vel: new THREE.Vector3(),
        size: 1,
        canSpawnPuddle: false,
      });
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.setScalar(0.0001);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, palette[i % palette.length]);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    const puddlePalette = [
      new THREE.Color('#5a030b'),
      new THREE.Color('#730510'),
      new THREE.Color('#470208'),
      new THREE.Color('#820714'),
    ];
    for (let i = 0; i < this.maxPuddles; i++) {
      this.puddles.push({
        active: false,
        x: 0,
        z: 0,
        y: -999,
        radius: 0.001,
        targetRadius: 0.001,
        rotY: 0,
        age: 0,
      });
      this.dummy.position.set(0, -999, 0);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(0.0001);
      this.dummy.updateMatrix();
      this.puddleMesh.setMatrixAt(i, this.dummy.matrix);
      this.puddleMesh.setColorAt(i, puddlePalette[i % puddlePalette.length]);
    }
    this.puddleMesh.instanceMatrix.needsUpdate = true;
    if (this.puddleMesh.instanceColor) this.puddleMesh.instanceColor.needsUpdate = true;
  }

  public spawnBurst(
    x: number,
    y: number,
    z: number,
    count = 16,
    spreadSpeed = 7.5,
    sizeScale = 1.0,
  ) {
    // Drop 1–2 immediate splatter puddles below the impact point
    const puddleDrops = count >= 24 ? 2 : 1;
    for (let k = 0; k < puddleDrops; k++) {
      this.spawnPuddle(
        x + (Math.random() - 0.5) * 1.6,
        z + (Math.random() - 0.5) * 1.6,
        (0.55 + Math.random() * 0.65) * sizeScale,
      );
    }

    for (let i = 0; i < count; i++) {
      const p = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % this.maxParticles;

      const angle = Math.random() * Math.PI * 2;
      const elev = (Math.random() - 0.18) * 1.15;
      const spd = spreadSpeed * (0.35 + Math.random() * 0.9);
      p.active = true;
      p.maxLife = 0.62 + Math.random() * 0.78;
      p.life = p.maxLife;
      p.canSpawnPuddle = i % 5 === 0;
      p.pos.set(
        x + (Math.random() - 0.5) * 0.7,
        y + (Math.random() - 0.5) * 0.65,
        z + (Math.random() - 0.5) * 0.7,
      );
      p.vel.set(
        Math.cos(angle) * spd * Math.cos(elev),
        Math.abs(Math.sin(elev)) * spd + 2.2 + Math.random() * 2.5,
        Math.sin(angle) * spd * Math.cos(elev),
      );
      p.size = sizeScale * (0.7 + Math.random() * 1.15);
    }
  }

  public spawnPuddle(x: number, z: number, targetRadius = 1.1) {
    const gY = groundHeightAt(x, z);
    // Avoid overwriting another recent puddle right on top unless pool wraps
    for (let i = 0; i < this.maxPuddles; i++) {
      const ex = this.puddles[i];
      if (!ex.active) continue;
      if (Math.abs(ex.x - x) < 1.15 && Math.abs(ex.z - z) < 1.15) {
        ex.targetRadius = Math.min(4.2, Math.max(ex.targetRadius, targetRadius) + 0.22);
        return;
      }
    }

    const slot = this.puddles[this.puddleCursor];
    this.puddleCursor = (this.puddleCursor + 1) % this.maxPuddles;
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.y = gY + 0.032;
    slot.radius = Math.max(0.18, targetRadius * 0.28);
    slot.targetRadius = Math.min(4.4, targetRadius);
    slot.rotY = Math.random() * Math.PI * 2;
    slot.age = 0;
  }

  public update(dt: number) {
    let dirty = false;
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      dirty = true;
      p.life -= dt;

      p.vel.y -= 17.5 * dt;
      p.vel.x *= Math.exp(-1.15 * dt);
      p.vel.z *= Math.exp(-1.15 * dt);
      p.pos.addScaledVector(p.vel, dt);

      const gY = groundHeightAt(p.pos.x, p.pos.z);
      if (p.pos.y <= gY + 0.04) {
        if (p.canSpawnPuddle) {
          this.spawnPuddle(p.pos.x, p.pos.z, 0.42 + p.size * 0.48);
        }
        p.active = false;
        this.dummy.position.set(0, -999, 0);
        this.dummy.scale.setScalar(0.0001);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      if (p.life <= 0) {
        p.active = false;
        this.dummy.position.set(0, -999, 0);
        this.dummy.scale.setScalar(0.0001);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const lifeT = p.life / p.maxLife;
      const sc = p.size * Math.max(0.01, Math.min(1, lifeT * 1.65));
      this.dummy.position.copy(p.pos);
      this.dummy.scale.set(sc * 0.9, sc * 1.45, sc * 0.9);
      this.dummy.rotation.set(p.vel.x * 0.25, p.vel.y * 0.25, p.vel.z * 0.25);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }

    // Smoothly spread blood puddles outward on the ground & settle to terrain slope
    let puddleDirty = false;
    for (let i = 0; i < this.maxPuddles; i++) {
      const pd = this.puddles[i];
      if (!pd.active) continue;
      pd.age += dt;
      if (Math.abs(pd.radius - pd.targetRadius) > 0.01) {
        pd.radius = THREE.MathUtils.damp(pd.radius, pd.targetRadius, 2.4, dt);
        puddleDirty = true;
      } else if (pd.age < 0.1) {
        puddleDirty = true;
      }
      if (pd.age > 75) {
        // Slowly shrink very old puddles so pool recycles organically
        pd.targetRadius = Math.max(0, pd.targetRadius - dt * 0.15);
        if (pd.radius <= 0.03) {
          pd.active = false;
          this.dummy.position.set(0, -999, 0);
          this.dummy.scale.setScalar(0.0001);
          this.dummy.updateMatrix();
          this.puddleMesh.setMatrixAt(i, this.dummy.matrix);
          puddleDirty = true;
          continue;
        }
      }

      if (puddleDirty || pd.age < 0.25) {
        // Match subtle local terrain tilt without per-frame allocation
        const hR = groundHeightAt(pd.x + 0.6, pd.z);
        const hL = groundHeightAt(pd.x - 0.6, pd.z);
        const hF = groundHeightAt(pd.x, pd.z + 0.6);
        const hB = groundHeightAt(pd.x, pd.z - 0.6);
        this.dummy.position.set(pd.x, pd.y, pd.z);
        this.dummy.rotation.set((hB - hF) * 0.55, pd.rotY, (hL - hR) * 0.55);
        this.dummy.scale.set(pd.radius, 1, pd.radius * 0.88);
        this.dummy.updateMatrix();
        this.puddleMesh.setMatrixAt(i, this.dummy.matrix);
        puddleDirty = true;
      }
    }
    if (puddleDirty) {
      this.puddleMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public clear() {
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles[i].active = false;
      this.dummy.position.set(0, -999, 0);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(0.0001);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.maxPuddles; i++) {
      this.puddles[i].active = false;
      this.dummy.position.set(0, -999, 0);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(0.0001);
      this.dummy.updateMatrix();
      this.puddleMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.puddleMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.puddleGeo.dispose();
    this.puddleMat.dispose();
  }
}
