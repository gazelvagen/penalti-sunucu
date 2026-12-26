/**
 * validation.js — Penaltı Oyunu v1.0.0
 * Sunucu tarafı güvenli veri doğrulama ve hile önleme kontrolleri.
 */

const ROOM_CODE_RE = /^[A-Z0-9]{6}$/;
const NAME_ALLOWED_RE = /^[\p{L}\p{N}_\- ]{2,20}$/u;

export function sanitizePlayerName(raw) {
  if (typeof raw !== "string") return "Oyuncu";
  const cleaned = raw
    .replace(/[<>"'`\\/\x00-\x1F\x7F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2) return "Oyuncu";
  const sliced = cleaned.slice(0, 20);
  return NAME_ALLOWED_RE.test(sliced) ? sliced : sliced.replace(/[^\p{L}\p{N}_\- ]/gu, "").trim().slice(0, 20) || "Oyuncu";
}

export function validateRoomCode(code) {
  if (typeof code !== "string") return null;
  const upper = code.trim().toUpperCase();
  return ROOM_CODE_RE.test(upper) ? upper : null;
}

export function validateShotPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Geçersiz şut verisi." };
  }
  const num = (v, lo, hi, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
  };
  return {
    ok: true,
    data: {
      targetX: num(payload.targetX, -5.8, 5.8, 0),
      targetY: num(payload.targetY, 0.15, 4.2, 1.2),
      power: num(payload.power, 0.15, 1.0, 0.72),
      curve: num(payload.curve, -1.0, 1.0, 0),
      loft: num(payload.loft, -0.4, 0.9, 0),
    },
  };
}

export function validateDivePayload(payload) {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Geçersiz kurtarış verisi." };
  }
  const validSides = new Set(["left", "right", "center", "far_left", "far_right"]);
  const validHeights = new Set(["low", "mid", "high"]);
  const side = validSides.has(payload.side) ? payload.side : "center";
  const height = validHeights.has(payload.height) ? payload.height : "mid";
  return { ok: true, data: { side, height } };
}
