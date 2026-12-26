/**
 * match-manager.js — Penaltı Oyunu v1.0.0
 * Sunucu otoriter (server-authoritative) sıralı penaltı maç yöneticisi.
 * İstemciden gelen skorlara ASLA güvenilmez; şut fiziği ve gol kararı burada hesaplanır.
 */
import { simulateFullShot } from "../client/js/physics.js";
import { buildManualDivePlan, sampleKeeperPose } from "../client/js/goalkeeper-ai.js";

export class PenaltyMatch {
  constructor(players, { penaltiesPerPlayer = 5 } = {}) {
    this.p1 = players[0];
    this.p2 = players[1];
    this.penaltiesPerPlayer = penaltiesPerPlayer;
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.turnIndex = 0; // 0: p1 vurur / p2 kaleci, 1: p2 vurur / p1 kaleci ...
    this.scores = { [this.p1.id]: 0, [this.p2.id]: 0 };
    this.kicks = { [this.p1.id]: 0, [this.p2.id]: 0 };
    this.saves = { [this.p1.id]: 0, [this.p2.id]: 0 };
    this.outs = { [this.p1.id]: 0, [this.p2.id]: 0 };
    this.history = [];
    this.pendingShot = null;
    this.pendingDive = null;
    this.status = "playing"; // playing | finished
    this.winnerId = null;
    this.suddenDeath = false;
  }

  getCurrentRoles() {
    const p1Shoots = this.turnIndex % 2 === 0;
    return {
      kicker: p1Shoots ? this.p1 : this.p2,
      keeper: p1Shoots ? this.p2 : this.p1,
      round: Math.floor(this.turnIndex / 2) + 1,
    };
  }

  submitShot(playerId, shotData) {
    if (this.status !== "playing") return { ok: false, error: "Maç sona erdi." };
    const { kicker } = this.getCurrentRoles();
    if (playerId !== kicker.id) return { ok: false, error: "Şu an şut sırası sizde değil." };
    if (this.pendingShot) return { ok: false, error: "Bu tur için şut zaten gönderildi." };
    this.pendingShot = { ...shotData, submittedAt: Date.now() };
    return { ok: true, readyToResolve: Boolean(this.pendingShot && this.pendingDive) };
  }

  submitDive(playerId, diveData) {
    if (this.status !== "playing") return { ok: false, error: "Maç sona erdi." };
    const { keeper } = this.getCurrentRoles();
    if (playerId !== keeper.id) return { ok: false, error: "Şu an kalecilik sırası sizde değil." };
    if (this.pendingDive) return { ok: false, error: "Kurtarış yönü zaten seçildi." };
    this.pendingDive = { ...diveData, submittedAt: Date.now() };
    return { ok: true, readyToResolve: Boolean(this.pendingShot && this.pendingDive) };
  }

  resolveTurnIfReady() {
    if (!this.pendingShot || !this.pendingDive) return null;
    const { kicker, keeper, round } = this.getCurrentRoles();

    const divePlan = buildManualDivePlan(this.pendingDive.side, this.pendingDive.height);
    const sim = simulateFullShot(this.pendingShot, (t) => sampleKeeperPose(divePlan, t));

    this.kicks[kicker.id] += 1;
    if (sim.result.isGoal) {
      this.scores[kicker.id] += 1;
    } else if (sim.result.isSave) {
      this.saves[keeper.id] += 1;
    } else {
      this.outs[kicker.id] += 1;
    }

    const record = {
      turnIndex: this.turnIndex,
      round,
      kickerId: kicker.id,
      kickerName: kicker.name,
      keeperId: keeper.id,
      keeperName: keeper.name,
      shot: this.pendingShot,
      dive: this.pendingDive,
      divePlan,
      result: sim.result,
      netImpactPoint: sim.netImpactPoint,
      events: sim.events,
      frames: sim.frames,
    };
    this.history.push(record);

    this.pendingShot = null;
    this.pendingDive = null;
    this.turnIndex += 1;

    this._checkMatchEnd();
    return { record, state: this.getPublicState() };
  }

  _checkMatchEnd() {
    const k1 = this.kicks[this.p1.id];
    const k2 = this.kicks[this.p2.id];
    const s1 = this.scores[this.p1.id];
    const s2 = this.scores[this.p2.id];
    const N = this.penaltiesPerPlayer;

    // Standart 5'er penaltı sırasında erken matematiksel galibiyet kontrolü
    if (k1 <= N && k2 <= N) {
      const rem1 = N - k1;
      const rem2 = N - k2;
      if (s1 > s2 + rem2) {
        this._finish(this.p1.id);
        return;
      }
      if (s2 > s1 + rem1) {
        this._finish(this.p2.id);
        return;
      }
      if (k1 === N && k2 === N) {
        if (s1 !== s2) {
          this._finish(s1 > s2 ? this.p1.id : this.p2.id);
        } else {
          this.suddenDeath = true;
        }
      }
      return;
    }

    // Seri penaltı (sudden death) — eşit sayıda atış sonunda fark varsa bitir
    if (k1 === k2 && s1 !== s2) {
      this._finish(s1 > s2 ? this.p1.id : this.p2.id);
    }
  }

  forfeit(disconnectedPlayerId) {
    if (this.status !== "playing") return;
    const winner = disconnectedPlayerId === this.p1.id ? this.p2.id : this.p1.id;
    this._finish(winner, "opponent_disconnect");
  }

  _finish(winnerId, reason = "completed") {
    this.status = "finished";
    this.winnerId = winnerId;
    this.finishReason = reason;
    this.finishedAt = Date.now();
  }

  getPublicState() {
    const { kicker, keeper, round } = this.getCurrentRoles();
    return {
      status: this.status,
      round,
      suddenDeath: this.suddenDeath,
      penaltiesPerPlayer: this.penaltiesPerPlayer,
      turnIndex: this.turnIndex,
      kickerId: kicker.id,
      kickerName: kicker.name,
      keeperId: keeper.id,
      keeperName: keeper.name,
      pendingShotReady: Boolean(this.pendingShot),
      pendingDiveReady: Boolean(this.pendingDive),
      players: [
        {
          id: this.p1.id,
          name: this.p1.name,
          score: this.scores[this.p1.id],
          kicks: this.kicks[this.p1.id],
          saves: this.saves[this.p1.id],
          outs: this.outs[this.p1.id],
        },
        {
          id: this.p2.id,
          name: this.p2.name,
          score: this.scores[this.p2.id],
          kicks: this.kicks[this.p2.id],
          saves: this.saves[this.p2.id],
          outs: this.outs[this.p2.id],
        },
      ],
      winnerId: this.winnerId,
      finishReason: this.finishReason || null,
      durationSec: Math.round(((this.finishedAt || Date.now()) - this.startedAt) / 1000),
      historySummary: this.history.map((h) => ({
        round: h.round,
        kickerId: h.kickerId,
        outcome: h.result.outcome,
        isGoal: h.result.isGoal,
        isSave: h.result.isSave,
      })),
    };
  }
}
