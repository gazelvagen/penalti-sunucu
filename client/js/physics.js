/**
 * physics.js — Penaltı Oyunu v1.0.0
 * Deterministik 3D futbol fiziği motoru (hem tarayıcı hem Node.js sunucu doğrulaması için ortak modül).
 * - Yerçekimi, hava sürtünmesi (drag), Magnus falso kuvveti (ω × v)
 * - Silindirik kale direkleri ve üst direk (12 cm çap) çarpışması
 * - Kaleci kapsül gövde / kol / el çarpışma modelleri (hız + yön + spin değişimi)
 * - Damped kale ağı (top, arka, yan ağ) etkileşimi ve ağ dalgalanma noktası
 * - Zemin sekmesi, çim sürtünmesi ve dönme coupling
 */

import { FIELD_CONSTANTS, checkGoalCrossing, evaluateShotOutcome } from "./goal-detection.js";

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const BALL_AREA = Math.PI * FIELD_CONSTANTS.BALL_RADIUS * FIELD_CONSTANTS.BALL_RADIUS;
const DRAG_COEFF = 0.25;
const MAGNUS_SCALE = 0.0175;   // Falso şiddet katsayısı
const SPIN_DECAY = 0.35;       // Saniyelik açısal hız sönümü
const TURF_RESTITUTION = 0.56;
const POST_RESTITUTION = 0.78;
const KEEPER_RESTITUTION = 0.62;
const FIXED_DT = 1 / 240;

function vAdd(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
function vSub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function vScale(a, s) { return { x: a.x * s, y: a.y * s, z: a.z * s }; }
function vDot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
function vCross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}
function vLenSq(a) { return a.x * a.x + a.y * a.y + a.z * a.z; }
function vLen(a) { return Math.sqrt(vLenSq(a)); }
function vNorm(a) {
  const l = vLen(a);
  return l > 1e-8 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 1, z: 0 };
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/**
 * Bir noktanın A->B doğru parçasına en yakın noktasını döndürür.
 */
function closestPointOnSegment(p, a, b) {
  const ab = vSub(b, a);
  const lenSq = vLenSq(ab);
  if (lenSq < 1e-9) return { ...a };
  const t = clamp(vDot(vSub(p, a), ab) / lenSq, 0, 1);
  return vAdd(a, vScale(ab, t));
}

/**
 * Oyuncunun hedef / güç / falso parametrelerinden gerçekçi başlangıç hız vektörü üretir.
 * targetX: -5.5..+5.5 m (kalenin hedef X konumu)
 * targetY: 0.1..3.8 m (hedef yükseklik)
 * power: 0..1 (şut gücü -> 16 m/s ile 34 m/s arası)
 * curve: -1..+1 (sol/sağ falso -> ω_y spin rad/s)
 * loft: -0.5..+1.0 (ekstra yükseklik/topspin)
 */
export function buildInitialShotKinematics({ targetX = 0, targetY = 1.2, power = 0.72, curve = 0, loft = 0 }) {
  const p = clamp(Number(power) || 0.72, 0.08, 1.0);
  const c = clamp(Number(curve) || 0, -1.0, 1.0);
  const tx = clamp(Number(targetX) || 0, -6.5, 6.5);
  const ty = clamp(Number(targetY) || 1.1, 0.11, 4.6);

  const speed = 16.0 + p * 18.0; // 16–34 m/s (57–122 km/h gerçekçi penaltı hız aralığı)
  const start = { x: 0, y: FIELD_CONSTANTS.BALL_RADIUS, z: FIELD_CONSTANTS.PENALTY_SPOT_Z };

  // Falso kompanzasyonu (nişanlanan yere doğru kavisi başlat, hedefi makul kaçırmasın)
  const spinY = -c * (6.0 + p * 14.0); // pozitif c -> sağa doğru kavis (-ω_y? sağ el kuralı aşağıda)
  // Uçuş süresi tahmini
  const horizDist = Math.hypot(tx - start.x, 0 - start.z);
  const flightT = clamp(horizDist / Math.max(speed * 0.90, 10.0), 0.30, 0.90);

  // Yerçekimi düşüş telafisi (kaba analitik balistik çözüm)
  const desiredVy = (ty - start.y + 0.5 * GRAVITY * flightT * flightT * 1.04) / flightT + clamp(Number(loft) || 0, -0.5, 1.0) * 1.8;
  // Hava sürtünmesini telafi etmek için ileri hızı biraz artır
  const dirZ = -1.0;
  const dx = tx - start.x - c * 0.22; // dengeli falso açısı ofseti
  const dz = -FIELD_CONSTANTS.PENALTY_SPOT_Z;
  const baseHoriz = Math.hypot(dx, dz);
  const horizSpeed = Math.sqrt(Math.max(speed * speed - desiredVy * desiredVy * 0.35, 144));

  const vx = (dx / baseHoriz) * horizSpeed;
  const vz = (dz / baseHoriz) * horizSpeed;
  const vy = clamp(desiredVy, -1.5, 15.5);

  // spinX: topspin (öne dönme -> hafif aşağı bastırır) / backspin
  const spinX = -2.2 * p;
  return {
    position: start,
    velocity: { x: vx, y: vy, z: vz },
    spin: { x: spinX, y: spinY, z: c * 2.5 },
    speedMps: vLen({ x: vx, y: vy, z: vz }),
    speedKmh: vLen({ x: vx, y: vy, z: vz }) * 3.6,
    estimatedFlightTime: flightT,
  };
}

/**
 * Kalecinin anlık kapsül çarpışma gövdesini (gövde, kollar ve eller) oluşturur.
 */
export function buildKeeperColliders(keeperPose) {
  if (!keeperPose) return [];
  const { x = 0, y = 0, z = 0.25, leanX = 0, reachX = 0, reachY = 1.65, widthScale = 1.0, active = true } = keeperPose;
  if (!active) return [];
  const cx = x;
  const hipY = y + 0.88;
  const headX = cx + leanX * 0.45;
  const headY = y + Math.max(0.55, 1.72 - Math.abs(leanX) * 0.55);

  const torso = { a: { x: cx, y: hipY, z }, b: { x: headX, y: headY, z }, r: 0.25 * widthScale, part: "body" };
  const reachArm = {
    a: { x: cx + leanX * 0.25, y: hipY + 0.42, z },
    b: { x: cx + reachX, y: reachY, z: z + 0.08 },
    r: 0.16 * widthScale,
    part: "arm",
  };
  const hand = {
    a: { x: cx + reachX, y: reachY, z: z + 0.10 },
    b: { x: cx + reachX, y: reachY, z: z + 0.14 },
    r: 0.21 * widthScale,
    part: "hand",
  };
  const oppArm = {
    a: { x: cx + leanX * 0.25, y: hipY + 0.42, z },
    b: { x: cx - reachX * 0.45, y: Math.max(0.35, hipY + 0.15), z: z + 0.06 },
    r: 0.15 * widthScale,
    part: "arm",
  };
  return [hand, reachArm, torso, oppArm];
}

export class SoccerPhysicsWorld {
  constructor() {
    this.R = FIELD_CONSTANTS.BALL_RADIUS;
    this.postR = FIELD_CONSTANTS.POST_RADIUS;
    this.postSegments = [
      { name: "left_post", a: { x: FIELD_CONSTANTS.LEFT_POST_X, y: 0, z: 0 }, b: { x: FIELD_CONSTANTS.LEFT_POST_X, y: FIELD_CONSTANTS.CROSSBAR_Y, z: 0 }, r: this.postR },
      { name: "right_post", a: { x: FIELD_CONSTANTS.RIGHT_POST_X, y: 0, z: 0 }, b: { x: FIELD_CONSTANTS.RIGHT_POST_X, y: FIELD_CONSTANTS.CROSSBAR_Y, z: 0 }, r: this.postR },
      { name: "crossbar", a: { x: FIELD_CONSTANTS.LEFT_POST_X, y: FIELD_CONSTANTS.CROSSBAR_Y, z: 0 }, b: { x: FIELD_CONSTANTS.RIGHT_POST_X, y: FIELD_CONSTANTS.CROSSBAR_Y, z: 0 }, r: this.postR },
    ];
    this.resetBall();
  }

  resetBall() {
    this.pos = { x: 0, y: this.R, z: FIELD_CONSTANTS.PENALTY_SPOT_Z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.spin = { x: 0, y: 0, z: 0 };
    this.time = 0;
    this.inFlight = false;
    this.goalCrossed = false;
    this.crossPoint = null;
    this.postHit = false;
    this.crossbarHit = false;
    this.keeperHit = false;
    this.keeperHitPart = null;
    this.netHit = false;
    this.netImpactPoint = null;
    this.bounceCount = 0;
    this.events = [];
    this.maxCrossY = null;
    this.keeperCooldown = 0;
    this.postCooldown = 0;
    this.trail = [];
    this._passedZ0 = false;
  }

  launch(kinematics) {
    this.resetBall();
    this.pos = { ...kinematics.position };
    this.vel = { ...kinematics.velocity };
    this.spin = { ...kinematics.spin };
    this.inFlight = true;
    this.trail.push({ t: 0, x: this.pos.x, y: this.pos.y, z: this.pos.z });
    this.events.push({ type: "kick", t: 0, pos: { ...this.pos }, speed: vLen(this.vel) });
  }

  stepSub(dt, keeperPose) {
    if (!this.inFlight) return;
    const prevPos = { ...this.pos };
    this.time += dt;
    if (this.keeperCooldown > 0) this.keeperCooldown -= dt;
    if (this.postCooldown > 0) this.postCooldown -= dt;

    // 1) Aerodinamik kuvvetler: Yerçekimi + Drag + Magnus Falso
    const speed = vLen(this.vel);
    const dragMag = 0.5 * AIR_DENSITY * DRAG_COEFF * BALL_AREA * speed * speed / FIELD_CONSTANTS.BALL_MASS;
    const dragAcc = speed > 1e-4 ? vScale(this.vel, -dragMag / speed) : { x: 0, y: 0, z: 0 };
    const magnusAcc = vScale(vCross(this.spin, this.vel), MAGNUS_SCALE);
    const acc = {
      x: dragAcc.x + magnusAcc.x,
      y: -GRAVITY + dragAcc.y + magnusAcc.y,
      z: dragAcc.z + magnusAcc.z,
    };

    this.vel = vAdd(this.vel, vScale(acc, dt));
    this.pos = vAdd(this.pos, vScale(this.vel, dt));
    this.spin = vScale(this.spin, Math.exp(-SPIN_DECAY * dt));

    // Z=0 düzlemi geçiş yüksekliği kaydı (aut yüksekliği sınıflandırması için)
    if (!this._passedZ0 && prevPos.z >= 0 && this.pos.z < 0) {
      const t = prevPos.z / Math.max(prevPos.z - this.pos.z, 1e-6);
      this.maxCrossY = prevPos.y + (this.pos.y - prevPos.y) * t;
      this._passedZ0 = true;
    }

    // 2) Kale direkleri & üst direk silindirik çarpışma kontrolü
    if (this.postCooldown <= 0) {
      for (const seg of this.postSegments) {
        const cp = closestPointOnSegment(this.pos, seg.a, seg.b);
        const delta = vSub(this.pos, cp);
        const dist = vLen(delta);
        const minDist = this.R + seg.r;
        if (dist < minDist) {
          const n = dist > 1e-6 ? vScale(delta, 1 / dist) : { x: 0, y: 0, z: 1 };
          // Topu direğin dışına it
          this.pos = vAdd(cp, vScale(n, minDist + 0.001));
          const vn = vDot(this.vel, n);
          if (vn < 0) {
            this.vel = vSub(this.vel, vScale(n, (1 + POST_RESTITUTION) * vn));
            this.spin = vScale(this.spin, 0.72);
            if (seg.name === "crossbar") this.crossbarHit = true;
            else this.postHit = true;
            this.postCooldown = 0.04;
            this.events.push({ type: seg.name === "crossbar" ? "crossbar" : "post", t: this.time, pos: { ...cp }, speed: Math.abs(vn) });
          }
        }
      }
    }

    // 3) Kaleci kapsül / el çarpışma kontrolü
    if (keeperPose && this.keeperCooldown <= 0) {
      const colliders = buildKeeperColliders(keeperPose);
      for (const col of colliders) {
        const cp = closestPointOnSegment(this.pos, col.a, col.b);
        const delta = vSub(this.pos, cp);
        const dist = vLen(delta);
        const minDist = this.R + col.r;
        if (dist < minDist) {
          const n = dist > 1e-6 ? vScale(delta, 1 / dist) : { x: 0, y: 0.2, z: 1 };
          this.pos = vAdd(cp, vScale(n, minDist + 0.002));
          const vn = vDot(this.vel, n);
          if (vn < 0) {
            const rest = col.part === "hand" ? 0.50 : KEEPER_RESTITUTION;
            this.vel = vSub(this.vel, vScale(n, (1 + rest) * vn));
            // Hafif yana yönlendirme ve spin sönümü
            if (col.part === "hand") {
              this.vel.x += (n.x >= 0 ? 1 : -1) * 1.4;
              this.vel.z = Math.max(this.vel.z, 2.2) * (keeperPose.isCatch ? 0.15 : 1.0);
            }
            this.spin = vScale(this.spin, 0.45);
            this.keeperHit = true;
            this.keeperHitPart = col.part;
            this.keeperCooldown = 0.08;
            this.events.push({ type: "keeper_touch", part: col.part, t: this.time, pos: { ...cp }, speed: Math.abs(vn) });
            break;
          }
        }
      }
    }

    // 4) Gol çizgisi geçiş kontrolü (her alt adımda swept test)
    if (!this.goalCrossed) {
      const check = checkGoalCrossing(prevPos, this.pos, this.R);
      if (check.crossed && check.inside) {
        this.goalCrossed = true;
        this.crossPoint = check.point;
        this.events.push({ type: "goal_line_crossed", t: this.time, pos: { ...check.point } });
      }
    }

    // 5) Kale ağı (damped cloth box) etkileşimi: top sadece çizgiyi geçtikten veya direk arkasına girdikten sonra
    if (this.pos.z < -0.14 && Math.abs(this.pos.x) <= FIELD_CONSTANTS.RIGHT_POST_X + 0.10 && this.pos.y <= FIELD_CONSTANTS.CROSSBAR_Y + 0.15) {
      const backLimit = -FIELD_CONSTANTS.GOAL_NET_DEPTH + this.R;
      const sideLimit = FIELD_CONSTANTS.RIGHT_POST_X - this.R;
      const topLimit = FIELD_CONSTANTS.CROSSBAR_Y - this.R;
      let hitNet = false;

      if (this.pos.z < backLimit) {
        this.pos.z = backLimit;
        if (this.vel.z < 0) this.vel.z *= -0.16;
        this.vel.x *= 0.45;
        this.vel.y *= 0.55;
        this.spin = vScale(this.spin, 0.25);
        hitNet = true;
      }
      if (this.pos.x < -sideLimit && this.pos.z < -0.18) {
        this.pos.x = -sideLimit;
        if (this.vel.x < 0) this.vel.x *= -0.18;
        this.vel.z *= 0.5;
        hitNet = true;
      } else if (this.pos.x > sideLimit && this.pos.z < -0.18) {
        this.pos.x = sideLimit;
        if (this.vel.x > 0) this.vel.x *= -0.18;
        this.vel.z *= 0.5;
        hitNet = true;
      }
      if (this.pos.y > topLimit && this.pos.z < -0.18) {
        this.pos.y = topLimit;
        if (this.vel.y > 0) this.vel.y *= -0.16;
        this.vel.z *= 0.55;
        hitNet = true;
      }

      if (hitNet && !this.netHit) {
        this.netHit = true;
        this.netImpactPoint = { ...this.pos };
        this.events.push({ type: "net", t: this.time, pos: { ...this.pos } });
      }
    }

    // 6) Çim zemin sekmesi ve yuvarlanma sürtünmesi
    if (this.pos.y < this.R) {
      this.pos.y = this.R;
      if (this.vel.y < -0.5) {
        this.vel.y = -this.vel.y * TURF_RESTITUTION;
        this.vel.x *= 0.84;
        this.vel.z *= 0.84;
        this.bounceCount += 1;
        this.events.push({ type: "bounce", t: this.time, pos: { ...this.pos } });
      } else {
        this.vel.y = 0;
        const fric = Math.exp(-2.8 * dt);
        this.vel.x *= fric;
        this.vel.z *= fric;
        this.spin = vScale(this.spin, fric);
      }
    }
  }

  step(deltaSeconds, keeperPoseFn = null) {
    if (!this.inFlight) return;
    const steps = Math.max(1, Math.ceil(deltaSeconds / FIXED_DT));
    const subDt = deltaSeconds / steps;
    for (let i = 0; i < steps; i++) {
      const kPose = typeof keeperPoseFn === "function" ? keeperPoseFn(this.time) : keeperPoseFn;
      this.stepSub(subDt, kPose);
    }
    if (this.trail.length === 0 || this.time - this.trail[this.trail.length - 1].t >= 0.025) {
      this.trail.push({ t: this.time, x: this.pos.x, y: this.pos.y, z: this.pos.z });
    }
  }

  getOutcome() {
    return evaluateShotOutcome({
      goalCrossed: this.goalCrossed,
      crossPoint: this.crossPoint,
      postHit: this.postHit,
      crossbarHit: this.crossbarHit,
      keeperHit: this.keeperHit,
      netHit: this.netHit,
      finalPos: this.pos,
      ballRadius: this.R,
      maxCrossPointY: this.maxCrossY,
    });
  }
}

/**
 * Baştan sona deterministik şut simülasyonu (sunucu doğrulaması & otomatik testler için).
 * İki tarafın da aynı yörünge karelerini oynatmasını sağlar.
 */
export function simulateFullShot(shotParams, keeperPoseAtTime = null, maxDuration = 2.8) {
  const world = new SoccerPhysicsWorld();
  const kin = shotParams.velocity ? shotParams : buildInitialShotKinematics(shotParams);
  world.launch(kin);

  const frames = [];
  const sampleDt = 1 / 60;
  let t = 0;
  while (t < maxDuration) {
    world.step(sampleDt, keeperPoseAtTime);
    t += sampleDt;
    frames.push({
      t: Number(world.time.toFixed(4)),
      x: Number(world.pos.x.toFixed(4)),
      y: Number(world.pos.y.toFixed(4)),
      z: Number(world.pos.z.toFixed(4)),
      vx: Number(world.vel.x.toFixed(3)),
      vy: Number(world.vel.y.toFixed(3)),
      vz: Number(world.vel.z.toFixed(3)),
    });
    // Top yeterince yavaşladıysa veya saha dışına iyice uzaklaştıysa erken dur
    if (world.time > 0.7 && vLen(world.vel) < 0.35 && world.pos.y <= world.R + 0.02) break;
    if (Math.abs(world.pos.x) > 16 || world.pos.z < -8 || world.pos.y > 14) break;
    if (world.goalCrossed && world.time > 1.3 && vLen(world.vel) < 1.2) break;
  }

  return {
    kinematics: kin,
    frames,
    events: world.events,
    netImpactPoint: world.netImpactPoint,
    result: world.getOutcome(),
  };
}
