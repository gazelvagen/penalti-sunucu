/**
 * goalkeeper-ai.js — Penaltı Oyunu v1.0.0
 * Gelişmiş kaleci yapay zekâsı:
 *  - Şutun yönünü, hızını, yüksekliğini ve falsosunu analiz eder
 *  - Ulaşamayacağı çok sert / köşe toplara yanlışlıkla atlamamaya çalışır
 *  - Zorluk seviyesine göre reaksiyon gecikmesi & tahmin hatası uygular
 *  - Doğal animasyon durumları (idle, ready, dive_left, dive_right, reach_high, catch, punch, get_up, concede)
 */

import { FIELD_CONSTANTS } from "./goal-detection.js";

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export const DIFFICULTY_PRESETS = Object.freeze({
  easy:   { reactionDelay: 0.28, predictionNoise: 1.55, maxDiveSpeed: 5.2, reachScale: 0.92, labelTr: "Kolay" },
  normal: { reactionDelay: 0.19, predictionNoise: 0.85, maxDiveSpeed: 6.4, reachScale: 1.00, labelTr: "Orta" },
  hard:   { reactionDelay: 0.12, predictionNoise: 0.42, maxDiveSpeed: 7.4, reachScale: 1.05, labelTr: "Zor" },
  legend: { reactionDelay: 0.08, predictionNoise: 0.20, maxDiveSpeed: 8.1, reachScale: 1.09, labelTr: "Efsane" },
});

/**
 * Topun kale çizgisine (z=0.25) tahmini varış noktasını ve süresini hesaplar.
 */
export function predictBallAtGoalLine(kinematics, keeperZ = 0.25) {
  const { position, velocity, spin } = kinematics;
  const dz = keeperZ - position.z; // negatif
  if (velocity.z >= -0.5) {
    return { tArrive: 2.0, x: position.x, y: position.y, speed: 0 };
  }
  const tArrive = Math.max(0.18, dz / velocity.z);
  // Magnus falso yaklaşık yanal sapma
  const curveShift = 0.5 * (spin.y * velocity.z * 0.0175) * tArrive * tArrive * 0.65;
  const predX = position.x + velocity.x * tArrive * 0.95 + curveShift;
  const predY = position.y + velocity.y * tArrive - 0.5 * 9.81 * tArrive * tArrive;
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  return { tArrive, x: predX, y: Math.max(0.12, predY), speed };
}

/**
 * Yapay zekâ kalecinin şut anında karar vermesini sağlar.
 * seededRandom: Sunucu tarafında deterministik test için isteğe bağlı [0..1) üreteç.
 */
export function decideGoalkeeperAction(kinematics, difficulty = "normal", rng = Math.random) {
  const cfg = DIFFICULTY_PRESETS[difficulty] || DIFFICULTY_PRESETS.normal;
  const pred = predictBallAtGoalLine(kinematics, 0.25);

  // Dışarı gideceği kesin çok alakasız şutları izle (yanlışlıkla uçma!)
  const clearlyWide = Math.abs(pred.x) > FIELD_CONSTANTS.GOAL_HALF_WIDTH + 1.35;
  const clearlyHigh = pred.y > FIELD_CONSTANTS.GOAL_INNER_HEIGHT + 1.15;
  if (clearlyWide || clearlyHigh) {
    return {
      action: "watch",
      targetX: clamp(pred.x * 0.15, -0.6, 0.6),
      targetY: 1.55,
      delay: cfg.reactionDelay,
      diveSpeed: 2.5,
      isCatch: false,
      predicted: pred,
    };
  }

  // Tahmin hatası (insansı belirsizlik)
  const noiseX = (rng() - 0.5) * 2 * cfg.predictionNoise;
  const noiseY = (rng() - 0.5) * 0.65 * cfg.predictionNoise;
  const aimX = clamp(pred.x + noiseX, -3.55, 3.55);
  const aimY = clamp(pred.y + noiseY, 0.25, 2.55);

  // Kaleci maksimum erişim mesafesini aşan imkansız şutta sadece makul uzanma yap
  const availableTime = Math.max(0.08, pred.tArrive - cfg.reactionDelay);
  const maxTravel = availableTime * cfg.maxDiveSpeed;
  const reachX = clamp(aimX, -Math.min(3.55, maxTravel + 0.85), Math.min(3.55, maxTravel + 0.85));

  let action = "ready";
  let isCatch = false;
  if (Math.abs(aimX) < 0.72) {
    if (aimY > 1.95) {
      action = "reach_high";
      isCatch = pred.speed < 25;
    } else {
      action = pred.speed < 23 ? "catch" : "punch";
      isCatch = pred.speed < 23;
    }
  } else {
    action = aimX < 0 ? "dive_left" : "dive_right";
    isCatch = pred.speed < 21 && Math.abs(aimX) < 2.2;
  }

  return {
    action,
    targetX: reachX,
    targetY: aimY,
    delay: cfg.reactionDelay,
    diveSpeed: cfg.maxDiveSpeed,
    isCatch,
    widthScale: cfg.reachScale,
    predicted: pred,
  };
}

/**
 * Manuel (Kaleci Antrenmanı veya Online 1v1 kaleci) seçiminden aksiyon planı oluşturur.
 */
export function buildManualDivePlan(diveSide = "center", diveHeight = "mid") {
  let targetX = 0;
  let action = "catch";
  if (diveSide === "left") { targetX = -2.45; action = "dive_left"; }
  else if (diveSide === "right") { targetX = 2.45; action = "dive_right"; }
  else if (diveSide === "far_left") { targetX = -3.15; action = "dive_left"; }
  else if (diveSide === "far_right") { targetX = 3.15; action = "dive_right"; }

  let targetY = 1.25;
  if (diveHeight === "low") targetY = 0.45;
  else if (diveHeight === "high") {
    targetY = 2.10;
    if (diveSide === "center") action = "reach_high";
  }
  return {
    action,
    targetX,
    targetY,
    delay: 0.08,
    diveSpeed: 7.2,
    isCatch: diveSide === "center" && diveHeight !== "high",
    widthScale: 1.04,
  };
}

/**
 * Verilen zamandaki kalecinin fiziksel pozunu (ve Three.js rig hedeflerini) döndürür.
 */
export function sampleKeeperPose(plan, t) {
  if (!plan || plan.action === "watch") {
    return { x: plan ? plan.targetX * Math.min(1, t) : 0, y: 0, z: 0.25, leanX: 0, reachX: 0, reachY: 1.4, widthScale: 1.0, active: true, animState: "ready", isCatch: false };
  }
  const activeT = Math.max(0, t - plan.delay);
  const ramp = clamp(activeT / 0.34, 0, 1);
  // Ease-out quad
  const eased = 1 - (1 - ramp) * (1 - ramp);

  const isDive = plan.action === "dive_left" || plan.action === "dive_right";
  const dir = plan.targetX >= 0 ? 1 : -1;
  const bodyX = isDive ? plan.targetX * 0.72 * eased : plan.targetX * 0.85 * eased;
  const handOffsetX = isDive ? dir * 0.88 * eased : (plan.targetX - bodyX);
  const jumpY = plan.action === "reach_high" ? 0.58 * Math.sin(clamp(activeT / 0.52, 0, 1) * Math.PI) : (isDive ? Math.min(0.42, Math.max(0, plan.targetY - 1.1) * 0.55) * eased : 0);

  return {
    x: bodyX,
    y: jumpY,
    z: 0.25,
    leanX: isDive ? dir * 1.15 * eased : 0,
    reachX: handOffsetX,
    reachY: isDive ? 0.45 + (plan.targetY - 0.45) * eased : (plan.action === "reach_high" ? 1.85 + 0.65 * eased : plan.targetY),
    widthScale: plan.widthScale || 1.0,
    active: true,
    animState: activeT <= 0 ? "ready" : plan.action,
    diveProgress: eased,
    isCatch: !!plan.isCatch,
  };
}
