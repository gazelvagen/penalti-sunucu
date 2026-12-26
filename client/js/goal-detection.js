/**
 * goal-detection.js — Penaltı Oyunu v1.0.0
 * Standart FIFA / IFAB (Kural 1 & Kural 10) ölçülerine göre
 * 3D koordinat tabanlı, görsel tahminden bağımsız kesin gol tespit modülü.
 *
 * Koordinat Sistemi (metre):
 *  - X: Yatay eksen (-3.66 sol iç direk, +3.66 sağ iç direk)
 *  - Y: Dikey eksen (0.0 çim yüzeyi, +2.44 üst direk alt kenarı)
 *  - Z: Derinlik ekseni (0.0 kale çizgisi merkezi, +11.0 penaltı noktası, -2.0 kale ağı arkası)
 */

export const FIELD_CONSTANTS = Object.freeze({
  GOAL_INNER_WIDTH: 7.32,       // İki direğin iç yüzleri arası (m)
  GOAL_HALF_WIDTH: 3.66,        // 7.32 / 2
  GOAL_INNER_HEIGHT: 2.44,      // Çim ile üst direk alt yüzü arası (m)
  POST_DIAMETER: 0.12,          // Direk & üst direk kalınlığı (12 cm)
  POST_RADIUS: 0.06,            // 0.12 / 2
  LEFT_POST_X: -3.72,           // -3.66 - 0.06 (silindir merkezi)
  RIGHT_POST_X: 3.72,           // +3.66 + 0.06 (silindir merkezi)
  CROSSBAR_Y: 2.50,             // +2.44 + 0.06 (silindir merkezi)
  GOAL_LINE_Z: 0.0,             // Kale çizgisi merkezi
  GOAL_LINE_WIDTH: 0.12,        // Çizgi kalınlığı (12 cm)
  GOAL_LINE_BACK_Z: -0.06,      // Çizginin kale içi kenarı
  GOAL_NET_DEPTH: 2.00,         // Ağ derinliği (m)
  PENALTY_SPOT_Z: 11.00,        // Penaltı noktası uzaklığı (m)
  BALL_RADIUS: 0.11,            // Standart 5 numara futbol topu yarıçapı (çevre ~69.1 cm)
  BALL_MASS: 0.43,              // Standart ağırlık (kg)
});

/**
 * Topun tamamının kale çizgisinin arka kenarını geçip geçmediğini kontrol eder.
 * (FIFA Kural 10: Topun TAMAMI kale çizgisini geçmeden gol verilmez.)
 */
export function isBallFullyPastGoalLine(ballZ, ballRadius = FIELD_CONSTANTS.BALL_RADIUS) {
  return (ballZ + ballRadius) < FIELD_CONSTANTS.GOAL_LINE_BACK_Z;
}

/**
 * Verilen (x, y) koordinatının kale ağız açıklığı (iç direkler ve üst direk altı)
 * içinde olup olmadığını kontrol eder.
 */
export function isInsideGoalMouth(x, y, ballRadius = FIELD_CONSTANTS.BALL_RADIUS, tolerance = 0.0) {
  const maxX = FIELD_CONSTANTS.GOAL_HALF_WIDTH - ballRadius + tolerance;
  const maxY = FIELD_CONSTANTS.GOAL_INNER_HEIGHT - ballRadius + tolerance;
  return (
    Math.abs(x) <= maxX &&
    y >= -0.02 &&
    y <= maxY
  );
}

/**
 * İki ardışık fizik adımı (prevPos -> currPos) arasında topun
 * gol çizgisi geçiş düzlemini (z = GOAL_LINE_BACK_Z - ballRadius) kesip kesmediğini
 * doğrusal interpolasyon (swept test) ile kesin hesaplar.
 */
export function checkGoalCrossing(prevPos, currPos, ballRadius = FIELD_CONSTANTS.BALL_RADIUS) {
  const planeZ = FIELD_CONSTANTS.GOAL_LINE_BACK_Z - ballRadius;
  const prevPast = prevPos.z < planeZ;
  const currPast = currPos.z < planeZ;

  // İleriye doğru tam çizgi geçişi
  if (!prevPast && currPast) {
    const dz = currPos.z - prevPos.z;
    if (Math.abs(dz) < 1e-9) return { crossed: false, inside: false };
    const t = (planeZ - prevPos.z) / dz;
    const crossX = prevPos.x + (currPos.x - prevPos.x) * t;
    const crossY = prevPos.y + (currPos.y - prevPos.y) * t;

    // Direk içinden geçiş toleransı (silindirik temas sonrası hafif sıkışma için 0.005m)
    const inside = isInsideGoalMouth(crossX, crossY, ballRadius, 0.005);
    return {
      crossed: true,
      inside,
      t,
      point: { x: crossX, y: crossY, z: planeZ },
    };
  }

  // Nadiren top zaten çok gerideyse ve kale kutusu içindeyse (güvenlik kontrolü)
  if (currPast && isInsideGoalMouth(currPos.x, currPos.y, ballRadius, 0.005) && currPos.z > -FIELD_CONSTANTS.GOAL_NET_DEPTH - 0.1) {
    return {
      crossed: true,
      inside: true,
      t: 1,
      point: { x: currPos.x, y: currPos.y, z: currPos.z },
    };
  }

  return { crossed: false, inside: false };
}

/**
 * Bir şutun fizik simülasyonu boyunca toplanan çarpışma ve konum olaylarını
 * değerlendirerek kesin futbol sonucunu üretir.
 *
 * Olası sonuç kodları:
 *  - 'goal'      : Direğe çarpmadan temiz gol
 *  - 'post_goal' : Direk/üst direğe çarptıktan sonra çizgiyi tamamen geçip gol oldu
 *  - 'save_goal' : Kaleci eline değdi ancak top yine de çizgiyi tamamen geçti -> GOL
 *  - 'save'      : Kaleci kurtardı, top kaleye girmedi
 *  - 'post_out'  : Direk veya üst direkten geri döndü / dışarı gitti
 *  - 'miss_high' : Üstten dışarı (aut)
 *  - 'miss_wide' : Yandan dışarı (aut)
 */
export function evaluateShotOutcome(state) {
  const {
    goalCrossed = false,
    crossPoint = null,
    postHit = false,
    crossbarHit = false,
    keeperHit = false,
    netHit = false,
    finalPos = { x: 0, y: 0, z: 0 },
    ballRadius = FIELD_CONSTANTS.BALL_RADIUS,
    maxCrossPointY = null,
  } = state;

  // 1) Topun tamamı çizgiyi kale ağzı içinden geçtiyse her halükârda GOL!
  //    (Kalecinin eline değse veya direkten dönse bile son karar topun çizgiyi geçmesine bağlıdır.)
  if (goalCrossed) {
    let outcome = "goal";
    if (keeperHit) outcome = "save_goal";
    else if (postHit || crossbarHit) outcome = "post_goal";
    return {
      outcome,
      isGoal: true,
      isSave: false,
      isOut: false,
      hitPost: postHit,
      hitCrossbar: crossbarHit,
      touchedKeeper: keeperHit,
      hitNet: netHit,
      crossPoint,
      labelTr: outcome === "save_goal" ? "GOL! (Kalecinin elinden ağlara!)" : outcome === "post_goal" ? "GOL! (Direkten içeri!)" : "GOL!",
    };
  }

  // 2) Güvenlik: Çarpışma sonrası son konum kale çizgisi tamamen gerisinde ve kale ağzı içindeyse
  if (
    isBallFullyPastGoalLine(finalPos.z, ballRadius) &&
    finalPos.z > -FIELD_CONSTANTS.GOAL_NET_DEPTH - 0.15 &&
    isInsideGoalMouth(finalPos.x, finalPos.y, ballRadius, 0.005)
  ) {
    return {
      outcome: keeperHit ? "save_goal" : (postHit || crossbarHit ? "post_goal" : "goal"),
      isGoal: true,
      isSave: false,
      isOut: false,
      hitPost: postHit,
      hitCrossbar: crossbarHit,
      touchedKeeper: keeperHit,
      hitNet: netHit,
      crossPoint: { ...finalPos },
      labelTr: "GOL!",
    };
  }

  // 3) Kaleci değdi ve top çizgiyi geçmedi -> KURTARIŞ
  if (keeperHit) {
    return {
      outcome: "save",
      isGoal: false,
      isSave: true,
      isOut: false,
      hitPost: postHit,
      hitCrossbar: crossbarHit,
      touchedKeeper: true,
      hitNet: false,
      crossPoint: null,
      labelTr: "KURTARIŞ!",
    };
  }

  // 4) Direk / üst direkten geri döndü (çizgi geçilmedi)
  if (postHit || crossbarHit) {
    return {
      outcome: "post_out",
      isGoal: false,
      isSave: false,
      isOut: true,
      hitPost: postHit,
      hitCrossbar: crossbarHit,
      touchedKeeper: false,
      hitNet: false,
      crossPoint: null,
      labelTr: crossbarHit ? "ÜST DİREKTEN DÖNDÜ!" : "DİREKTEN DÖNDÜ!",
    };
  }

  // 5) Yandan veya üstten aut
  const testY = maxCrossPointY !== null ? maxCrossPointY : finalPos.y;
  const isHigh = testY >= FIELD_CONSTANTS.GOAL_INNER_HEIGHT - ballRadius && Math.abs(finalPos.x) <= FIELD_CONSTANTS.GOAL_HALF_WIDTH + 1.2;
  return {
    outcome: isHigh ? "miss_high" : "miss_wide",
    isGoal: false,
    isSave: false,
    isOut: true,
    hitPost: false,
    hitCrossbar: false,
    touchedKeeper: false,
    hitNet: false,
    crossPoint: null,
    labelTr: isHigh ? "ÜSTTEN AUT!" : "YANDAN AUT!",
  };
}
