/**
 * rooms.js — Penaltı Oyunu v1.0.0
 * Oda oluşturma, kodla katılma, rastgele eşleştirme (matchmaking) ve bağlantı kopma takibi.
 */
import crypto from "node:crypto";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeCode() {
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return out;
}

export class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.socketToRoom = new Map();
    this.matchmakingQueue = [];
  }

  createRoom(hostPlayer, socketId) {
    let code = makeCode();
    while (this.rooms.has(code)) code = makeCode();
    const room = {
      code,
      createdAt: Date.now(),
      status: "waiting", // waiting | playing | finished
      players: [
        {
          id: hostPlayer.id,
          name: hostPlayer.name,
          socketId,
          ready: false,
          connected: true,
          disconnectedAt: null,
        },
      ],
      match: null,
    };
    this.rooms.set(code, room);
    this.socketToRoom.set(socketId, code);
    return room;
  }

  joinRoom(code, player, socketId) {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: "Oda bulunamadı." };
    // Yeniden bağlanma kontrolü
    const existing = room.players.find((p) => p.id === player.id);
    if (existing) {
      existing.socketId = socketId;
      existing.connected = true;
      existing.disconnectedAt = null;
      this.socketToRoom.set(socketId, code);
      return { ok: true, room, rejoined: true };
    }
    if (room.players.length >= 2) return { ok: false, error: "Oda dolu." };
    if (room.status === "playing") return { ok: false, error: "Maç devam ediyor." };
    room.players.push({
      id: player.id,
      name: player.name,
      socketId,
      ready: false,
      connected: true,
      disconnectedAt: null,
    });
    this.socketToRoom.set(socketId, code);
    return { ok: true, room, rejoined: false };
  }

  getRoom(code) {
    return this.rooms.get(code) || null;
  }

  getRoomBySocket(socketId) {
    const code = this.socketToRoom.get(socketId);
    return code ? this.rooms.get(code) || null : null;
  }

  enqueueMatchmaking(player, socketId) {
    this.dequeueMatchmaking(socketId);
    // Aynı oyuncunun kuyruktaki eski kaydını temizle
    this.matchmakingQueue = this.matchmakingQueue.filter((q) => q.player.id !== player.id);

    if (this.matchmakingQueue.length > 0) {
      const opp = this.matchmakingQueue.shift();
      const room = this.createRoom(opp.player, opp.socketId);
      this.joinRoom(room.code, player, socketId);
      // Eşleştirme maçları otomatik hazır
      room.players[0].ready = true;
      room.players[1].ready = true;
      return { matched: true, room };
    }
    this.matchmakingQueue.push({ player, socketId, joinedAt: Date.now() });
    return { matched: false, queueSize: this.matchmakingQueue.length };
  }

  dequeueMatchmaking(socketId) {
    this.matchmakingQueue = this.matchmakingQueue.filter((q) => q.socketId !== socketId);
  }

  setReady(code, playerId, ready = true) {
    const room = this.rooms.get(code);
    if (!room) return null;
    const p = room.players.find((pl) => pl.id === playerId);
    if (!p) return null;
    p.ready = Boolean(ready);
    return room;
  }

  markDisconnected(socketId) {
    this.dequeueMatchmaking(socketId);
    const code = this.socketToRoom.get(socketId);
    this.socketToRoom.delete(socketId);
    if (!code) return null;
    const room = this.rooms.get(code);
    if (!room) return null;
    const p = room.players.find((pl) => pl.socketId === socketId);
    if (p) {
      p.connected = false;
      p.disconnectedAt = Date.now();
    }
    if (room.players.every((pl) => !pl.connected) && room.status !== "playing") {
      this.rooms.delete(code);
      return null;
    }
    return { room, player: p };
  }

  leaveRoom(socketId) {
    this.dequeueMatchmaking(socketId);
    const code = this.socketToRoom.get(socketId);
    this.socketToRoom.delete(socketId);
    if (!code) return null;
    const room = this.rooms.get(code);
    if (!room) return null;
    const removed = room.players.find((p) => p.socketId === socketId);
    room.players = room.players.filter((p) => p.socketId !== socketId);
    if (room.players.length === 0) {
      this.rooms.delete(code);
      return { room: null, code, removed };
    }
    room.status = "waiting";
    room.match = null;
    return { room, code, removed };
  }

  serializeRoom(room) {
    if (!room) return null;
    return {
      code: room.code,
      status: room.status,
      players: room.players.map(({ id, name, ready, connected }) => ({ id, name, ready, connected })),
      match: room.match ? room.match.getPublicState() : null,
    };
  }
}
