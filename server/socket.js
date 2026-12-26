/**
 * socket.js — Penaltı Oyunu v1.0.0
 * Socket.IO gerçek zamanlı oda, eşleştirme ve sunucu otoriter maç olayları.
 */
import { validateRoomCode, validateShotPayload, validateDivePayload } from "./validation.js";
import { PenaltyMatch } from "./match-manager.js";

export function attachSocketHandlers(io, { roomManager, playerManager, penaltiesPerPlayer = 5, disconnectGraceMs = 15000 }) {
  const disconnectTimers = new Map();

  function startMatchIfReady(room) {
    if (!room || room.players.length < 2 || room.status === "playing") return;
    if (room.players.every((p) => p.ready && p.connected)) {
      room.status = "playing";
      room.match = new PenaltyMatch(room.players, { penaltiesPerPlayer });
      io.to(room.code).emit("match:started", {
        room: roomManager.serializeRoom(room),
        match: room.match.getPublicState(),
      });
    }
  }

  function finalizeMatchStats(room) {
    if (!room || !room.match || room.match.status !== "finished") return;
    const state = room.match.getPublicState();
    for (const pl of state.players) {
      const outcome = state.winnerId === pl.id ? "win" : (state.winnerId ? "loss" : "draw");
      playerManager.recordMatchResult(pl.id, {
        outcome,
        goalsScored: pl.score,
        savesMade: pl.saves,
      });
    }
    io.to(room.code).emit("match:finished", { match: state });
    room.status = "finished";
  }

  io.on("connection", (socket) => {
    let activePlayer = null;

    socket.emit("server:welcome", {
      version: "1.0.0",
      timestamp: Date.now(),
      socketId: socket.id,
    });

    socket.on("player:auth", (payload, ack) => {
      const profile = playerManager.getOrCreate({
        playerId: payload?.playerId || null,
        name: payload?.name || "Oyuncu",
      });
      activePlayer = profile;
      if (disconnectTimers.has(profile.id)) {
        clearTimeout(disconnectTimers.get(profile.id));
        disconnectTimers.delete(profile.id);
      }
      if (typeof ack === "function") ack({ ok: true, profile });
    });

    socket.on("ping:check", (ts, ack) => {
      if (typeof ack === "function") ack({ ok: true, serverTime: Date.now(), clientTs: ts });
    });

    socket.on("room:create", (ack) => {
      if (!activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Önce profil doğrulanmalı." });
      roomManager.leaveRoom(socket.id);
      const room = roomManager.createRoom(activePlayer, socket.id);
      socket.join(room.code);
      if (typeof ack === "function") ack({ ok: true, room: roomManager.serializeRoom(room) });
    });

    socket.on("room:join", (rawCode, ack) => {
      if (!activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Önce profil doğrulanmalı." });
      const code = validateRoomCode(rawCode);
      if (!code) return typeof ack === "function" && ack({ ok: false, error: "Geçersiz oda kodu (6 karakter)." });
      roomManager.leaveRoom(socket.id);
      const res = roomManager.joinRoom(code, activePlayer, socket.id);
      if (!res.ok) return typeof ack === "function" && ack(res);
      socket.join(code);
      io.to(code).emit("room:updated", { room: roomManager.serializeRoom(res.room), rejoined: res.rejoined });
      if (typeof ack === "function") ack({ ok: true, room: roomManager.serializeRoom(res.room), rejoined: res.rejoined });
    });

    socket.on("room:leave", (ack) => {
      const prev = roomManager.getRoomBySocket(socket.id);
      if (prev) socket.leave(prev.code);
      const out = roomManager.leaveRoom(socket.id);
      if (out?.room) {
        io.to(out.room.code).emit("room:updated", { room: roomManager.serializeRoom(out.room) });
      }
      if (typeof ack === "function") ack({ ok: true });
    });

    socket.on("matchmaking:join", (ack) => {
      if (!activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Önce profil doğrulanmalı." });
      roomManager.leaveRoom(socket.id);
      const res = roomManager.enqueueMatchmaking(activePlayer, socket.id);
      if (res.matched) {
        const { room } = res;
        // Her iki oyuncunun soketini odaya al
        for (const p of room.players) {
          const s = io.sockets.sockets.get(p.socketId);
          if (s) s.join(room.code);
        }
        io.to(room.code).emit("matchmaking:matched", { room: roomManager.serializeRoom(room) });
        startMatchIfReady(room);
      }
      if (typeof ack === "function") ack({ ok: true, ...res, room: res.room ? roomManager.serializeRoom(res.room) : null });
    });

    socket.on("matchmaking:cancel", (ack) => {
      roomManager.dequeueMatchmaking(socket.id);
      if (typeof ack === "function") ack({ ok: true });
    });

    socket.on("player:ready", (ready, ack) => {
      const room = roomManager.getRoomBySocket(socket.id);
      if (!room || !activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Oda bulunamadı." });
      roomManager.setReady(room.code, activePlayer.id, ready);
      io.to(room.code).emit("room:updated", { room: roomManager.serializeRoom(room) });
      startMatchIfReady(room);
      if (typeof ack === "function") ack({ ok: true, room: roomManager.serializeRoom(room) });
    });

    socket.on("match:submit_shot", (payload, ack) => {
      const room = roomManager.getRoomBySocket(socket.id);
      if (!room?.match || !activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Aktif maç yok." });
      const v = validateShotPayload(payload);
      if (!v.ok) return typeof ack === "function" && ack(v);
      const res = room.match.submitShot(activePlayer.id, v.data);
      if (!res.ok) return typeof ack === "function" && ack(res);

      io.to(room.code).emit("match:turn_status", { match: room.match.getPublicState() });
      const resolved = room.match.resolveTurnIfReady();
      if (resolved) {
        io.to(room.code).emit("shot:resolved", resolved);
        if (resolved.state.status === "finished") finalizeMatchStats(room);
      }
      if (typeof ack === "function") ack({ ok: true });
    });

    socket.on("match:submit_dive", (payload, ack) => {
      const room = roomManager.getRoomBySocket(socket.id);
      if (!room?.match || !activePlayer) return typeof ack === "function" && ack({ ok: false, error: "Aktif maç yok." });
      const v = validateDivePayload(payload);
      if (!v.ok) return typeof ack === "function" && ack(v);
      const res = room.match.submitDive(activePlayer.id, v.data);
      if (!res.ok) return typeof ack === "function" && ack(res);

      io.to(room.code).emit("match:turn_status", { match: room.match.getPublicState() });
      const resolved = room.match.resolveTurnIfReady();
      if (resolved) {
        io.to(room.code).emit("shot:resolved", resolved);
        if (resolved.state.status === "finished") finalizeMatchStats(room);
      }
      if (typeof ack === "function") ack({ ok: true });
    });

    socket.on("disconnect", () => {
      const info = roomManager.markDisconnected(socket.id);
      if (!info || !info.room) return;
      const { room, player } = info;
      io.to(room.code).emit("player:disconnected", {
        playerId: player?.id,
        graceMs: disconnectGraceMs,
        room: roomManager.serializeRoom(room),
      });
      if (room.status === "playing" && player) {
        const timer = setTimeout(() => {
          const curRoom = roomManager.getRoom(room.code);
          const curP = curRoom?.players.find((x) => x.id === player.id);
          if (curRoom && curP && !curP.connected && curRoom.match?.status === "playing") {
            curRoom.match.forfeit(player.id);
            finalizeMatchStats(curRoom);
          }
          disconnectTimers.delete(player.id);
        }, disconnectGraceMs);
        disconnectTimers.set(player.id, timer);
      }
    });
  });
}
