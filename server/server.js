/**
 * server.js — Penaltı Oyunu v1.0.0 Backend Sunucusu
 * Node.js + Express + Socket.IO + Gerçek /api/health + Statik istemci sunumu
 */
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { Server } from "socket.io";

import { PlayerManager } from "./player-manager.js";
import { RoomManager } from "./rooms.js";
import { attachSocketHandlers } from "./socket.js";
import { sanitizePlayerName } from "./validation.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLIENT_DIR = path.join(ROOT_DIR, "client");

export function createPenaltyServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const corsOrigin = options.corsOrigin ?? process.env.CORS_ORIGIN ?? "*";
  const dataFile = options.dataFile ?? process.env.DATA_FILE ?? path.join(__dirname, "data", "players.json");
  const penaltiesPerPlayer = Number(options.penaltiesPerPlayer ?? process.env.PENALTIES_PER_PLAYER ?? 5);
  const disconnectGraceMs = Number(options.disconnectGraceMs ?? process.env.DISCONNECT_GRACE_MS ?? 15000);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: corsOrigin === "*" ? true : corsOrigin.split(",").map((s) => s.trim()), methods: ["GET", "POST"] },
    pingInterval: 10000,
    pingTimeout: 8000,
  });

  const playerManager = new PlayerManager(dataFile);
  const roomManager = new RoomManager();
  attachSocketHandlers(io, { roomManager, playerManager, penaltiesPerPlayer, disconnectGraceMs });

  app.use(cors({ origin: corsOrigin === "*" ? true : corsOrigin.split(",").map((s) => s.trim()) }));
  app.use(express.json({ limit: "64kb" }));

  // Güvenlik başlıkları
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Gerçek sağlık kontrolü endpoint'i
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "penalti-oyunu",
      version: "1.0.0",
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      connectedSockets: io.engine.clientsCount,
      activeRooms: roomManager.rooms.size,
      matchmakingQueue: roomManager.matchmakingQueue.length,
    });
  });

  app.get("/api/config", (_req, res) => {
    res.json({
      version: "1.0.0",
      penaltiesPerPlayer,
      publicServerUrl: process.env.PUBLIC_SERVER_URL || null,
    });
  });

  app.get("/api/leaderboard", (_req, res) => {
    res.json({ ok: true, leaderboard: playerManager.getLeaderboard(15) });
  });

  app.get("/api/profile/:playerId", (req, res) => {
    const p = playerManager.get(req.params.playerId);
    if (!p) return res.status(404).json({ ok: false, error: "Oyuncu bulunamadı." });
    res.json({ ok: true, profile: p });
  });

  app.post("/api/profile", (req, res) => {
    const name = sanitizePlayerName(req.body?.name || "Oyuncu");
    const profile = playerManager.getOrCreate({ playerId: req.body?.playerId || null, name });
    res.json({ ok: true, profile });
  });

  // Three.js ve Cannon-es node_modules üzerinden yerel sunum
  const threeBuild = path.join(ROOT_DIR, "node_modules", "three", "build");
  const threeJsm = path.join(ROOT_DIR, "node_modules", "three", "examples", "jsm");
  const cannonDist = path.join(ROOT_DIR, "node_modules", "cannon-es", "dist");
  if (fs.existsSync(threeBuild)) app.use("/vendor/three/build", express.static(threeBuild));
  if (fs.existsSync(threeJsm)) app.use("/vendor/three/jsm", express.static(threeJsm));
  if (fs.existsSync(cannonDist)) app.use("/vendor/cannon-es", express.static(cannonDist));

  // İstemci dosyaları
  app.use(express.static(CLIENT_DIR));
  app.get("/", (_req, res) => res.sendFile(path.join(CLIENT_DIR, "index.html")));
  app.get("/game", (_req, res) => res.sendFile(path.join(CLIENT_DIR, "game.html")));

  return {
    app,
    server,
    io,
    roomManager,
    playerManager,
    start: () => new Promise((resolve) => server.listen(port, host, () => resolve(server.address()))),
    stop: () => new Promise((resolve) => {
      io.close(() => server.close(() => resolve()));
    }),
  };
}

// Doğrudan çalıştırıldığında sunucuyu başlat
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const srv = createPenaltyServer();
  srv.start().then((addr) => {
    const p = typeof addr === "object" ? addr.port : 3000;
    console.log(`Penaltı Oyunu v1.0.0 sunucusu çalışıyor: http://localhost:${p}`);
    console.log(`Sağlık kontrolü: http://localhost:${p}/api/health`);
  });
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, async () => {
      console.log(`\n${sig} alındı, sunucu kapatılıyor...`);
      await srv.stop();
      process.exit(0);
    });
  }
}
