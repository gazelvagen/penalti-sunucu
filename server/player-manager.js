/**
 * player-manager.js — Penaltı Oyunu v1.0.0
 * Benzersiz oyuncu ID oluşturma, profil istatistikleri ve JSON kalıcı depolama.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { sanitizePlayerName } from "./validation.js";

export class PlayerManager {
  constructor(dataFile = path.resolve("server/data/players.json")) {
    this.dataFile = dataFile;
    this.players = new Map();
    this._load();
  }

  _load() {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      if (fs.existsSync(this.dataFile)) {
        const raw = JSON.parse(fs.readFileSync(this.dataFile, "utf-8"));
        for (const p of Object.values(raw)) {
          if (p && p.id) this.players.set(p.id, p);
        }
      }
    } catch (err) {
      console.warn("[PlayerManager] Veri yükleme uyarısı:", err.message);
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      const obj = Object.fromEntries(this.players.entries());
      const tmp = `${this.dataFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf-8");
      fs.renameSync(tmp, this.dataFile);
    } catch (err) {
      console.warn("[PlayerManager] Veri kaydetme uyarısı:", err.message);
    }
  }

  getOrCreate({ playerId = null, name = "Oyuncu" } = {}) {
    const safeName = sanitizePlayerName(name);
    if (playerId && this.players.has(playerId)) {
      const existing = this.players.get(playerId);
      existing.name = safeName;
      existing.lastSeen = new Date().toISOString();
      this._save();
      return { ...existing };
    }
    const id = playerId && /^PLY-[A-Z0-9-]{8,40}$/.test(playerId)
      ? playerId
      : `PLY-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    const profile = {
      id,
      name: safeName,
      totalMatches: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      totalGoals: 0,
      totalSaves: 0,
      currentStreak: 0,
      bestStreak: 0,
      createdAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
    };
    this.players.set(id, profile);
    this._save();
    return { ...profile };
  }

  get(playerId) {
    const p = this.players.get(playerId);
    return p ? { ...p } : null;
  }

  recordMatchResult(playerId, { outcome, goalsScored = 0, savesMade = 0 }) {
    const p = this.players.get(playerId);
    if (!p) return null;
    p.totalMatches += 1;
    p.totalGoals += Math.max(0, Number(goalsScored) || 0);
    p.totalSaves += Math.max(0, Number(savesMade) || 0);
    if (outcome === "win") {
      p.wins += 1;
      p.currentStreak += 1;
      p.bestStreak = Math.max(p.bestStreak, p.currentStreak);
    } else if (outcome === "loss") {
      p.losses += 1;
      p.currentStreak = 0;
    } else {
      p.draws += 1;
    }
    p.lastSeen = new Date().toISOString();
    this._save();
    return { ...p };
  }

  getLeaderboard(limit = 15) {
    return [...this.players.values()]
      .sort((a, b) => (b.wins - a.wins) || (b.totalGoals - a.totalGoals) || (b.totalSaves - a.totalSaves))
      .slice(0, limit)
      .map(({ id, name, totalMatches, wins, losses, draws, totalGoals, totalSaves, bestStreak }) => ({
        id, name, totalMatches, wins, losses, draws, totalGoals, totalSaves, bestStreak,
      }));
  }
}
