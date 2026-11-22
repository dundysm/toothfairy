#!/usr/bin/env node
/*
 * Toothfairy imaging bridge — runs on an operatory PC next to the X-ray software.
 *
 *   node toothfairy-bridge.mjs [--config bridge.config.json] [--backfill]
 *
 * What it does
 *   1. Toothfairy (in the browser on this PC) asks it to open the imaging
 *      software on the current patient. The request is a ticket signed by the
 *      Toothfairy server for this computer's token and good for 60 seconds, so
 *      no other web page can drive it. The program and its arguments come from
 *      this file's config, never from the web page; it runs without a shell.
 *   2. It watches the imaging software's export folder(s) and uploads new
 *      images to the patient last opened on this PC.
 *
 * Needs Node 18 or newer. No other dependencies.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "1.0.0";
export const IMAGE_EXT = new Set([".dcm", ".dicom", ".jpg", ".jpeg", ".png", ".tif", ".tiff"]);

// ------------------------------------------------------------------ pure helpers (tested)

/** Check a launch ticket from Toothfairy: signature (HMAC-SHA256 keyed with sha256(token)), expiry, shape. */
export function verifyTicket(ticket, token, nowMs = Date.now()) {
  if (!ticket || typeof ticket.payload !== "string" || typeof ticket.sig !== "string") return { ok: false, error: "Malformed request" };
  if (ticket.payload.length > 4096 || !/^[0-9a-f]{64}$/.test(ticket.sig)) return { ok: false, error: "Malformed request" };
  const key = createHash("sha256").update(token).digest();
  const want = createHmac("sha256", key).update(ticket.payload).digest();
  const got = Buffer.from(ticket.sig, "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, error: "This request wasn't signed for this computer" };
  let body;
  try {
    body = JSON.parse(Buffer.from(ticket.payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: "Malformed request" };
  }
  if (body.v !== 1 || !body.patient || typeof body.patient.id !== "number") return { ok: false, error: "Unsupported request" };
  if (typeof body.exp !== "number" || body.exp * 1000 < nowMs) return { ok: false, error: "This request has expired; click again" };
  return { ok: true, body };
}

const clean = (v) => String(v ?? "").replace(/[\u0000-\u001f"]/g, "").slice(0, 120);

function fmtDate(iso, fmt) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "";
  const [y, m, d] = iso.split("-");
  return fmt.replace("YYYY", y).replace("MM", m).replace("DD", d);
}

/** Fill {tokens} in an argument template with patient fields. Unknown tokens become empty. */
export function renderTemplate(tpl, patient) {
  return String(tpl).replace(/\{(\w+)(?::([^}]+))?\}/g, (_, name, fmt) => {
    if (name === "birthDate") return fmtDate(patient.birthDate, fmt || "YYYY-MM-DD");
    const v = { id: patient.id, chartNo: patient.chartNo, firstName: patient.firstName, lastName: patient.lastName, sex: patient.sex }[name];
    return clean(v);
  });
}

export function renderArgs(args, patient) {
  return (args || []).map((a) => renderTemplate(a, patient));
}

export function isImageFile(name) {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

/** The patient new images belong to: the last one opened here, if recent enough. */
export function currentPatient(state, nowMs, sessionMinutes) {
  if (!state.current) return null;
  return nowMs - state.current.at <= sessionMinutes * 60_000 ? state.current.patient : null;
}

// ------------------------------------------------------------------ runtime

function log(...a) {
  console.log(new Date().toISOString().replace("T", " ").slice(0, 19), ...a);
}

function loadConfig(file) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const cfg = { port: 47123, sessionMinutes: 240, pollSeconds: 3, watch: [], ...raw };
  if (!cfg.server || !/^https?:\/\//.test(cfg.server)) throw new Error("config.server must be your Toothfairy address, e.g. https://office.example.com");
  if (!/^tfb_[A-Za-z0-9_-]{20,}$/.test(cfg.token || "")) throw new Error("config.token is missing — copy it from Practice → Imaging computers");
  cfg.origin = new URL(cfg.server).origin;
  return cfg;
}

async function main() {
  const argv = process.argv.slice(2);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const configPath = argv.includes("--config") ? argv[argv.indexOf("--config") + 1] : path.join(here, "bridge.config.json");
  const cfg = loadConfig(configPath);
  const statePath = path.join(path.dirname(configPath), ".bridge-state.json");
  const state = { current: null, seen: {} };
  try {
    Object.assign(state, JSON.parse(fs.readFileSync(statePath, "utf8")), { current: null });
  } catch {
    /* first run */
  }
  const save = () => fs.writeFileSync(statePath, JSON.stringify({ seen: state.seen }, null, 1));
  const auth = { Authorization: `Bearer ${cfg.token}` };

  const ping = await fetch(`${cfg.server}/api/bridge/ping`, { headers: auth }).catch((e) => ({ ok: false, status: 0, statusText: e.message }));
  if (!ping.ok) {
    if (ping.status === 401) throw new Error("Toothfairy doesn't recognize this token (removed?). Set this computer up again.");
    log(`Can't reach ${cfg.server} right now (${ping.status || ping.statusText}); will keep trying uploads.`);
  } else {
    const info = await ping.json();
    log(`Connected to ${info.practice} as "${info.device}".`);
  }

  // ---- launch requests from the browser
  const nonces = new Map();
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const cors = {
      "Access-Control-Allow-Origin": cfg.origin,
      "Access-Control-Allow-Methods": "GET, POST",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Private-Network": "true", // Chrome: public site -> localhost
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    };
    const send = (code, obj) => {
      res.writeHead(code, { ...cors, "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (origin && origin !== cfg.origin) return send(403, { error: "Not allowed from this site" });
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }
    if (req.method === "GET" && req.url === "/health") return send(200, { ok: true, version: VERSION });
    if (req.method !== "POST" || req.url !== "/launch") return send(404, { error: "Not found" });
    if (!origin) return send(403, { error: "Not allowed" });
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 16384) req.destroy();
    });
    req.on("end", () => {
      let ticket;
      try {
        ticket = JSON.parse(raw);
      } catch {
        return send(400, { error: "Malformed request" });
      }
      const v = verifyTicket(ticket, cfg.token);
      if (!v.ok) return send(401, { error: v.error });
      const { body } = v;
      for (const [n, exp] of nonces) if (exp < Date.now()) nonces.delete(n);
      if (nonces.has(body.nonce)) return send(409, { error: "Already used; click again" });
      nonces.set(body.nonce, body.exp * 1000);
      state.current = { patient: body.patient, at: Date.now() };
      const p = body.patient;
      if (!cfg.launch?.program) {
        log(`Now taking images for ${p.firstName} ${p.lastName} (#${p.chartNo}); no program configured to open.`);
        return send(200, { ok: true, message: `Ready: new images will go to ${p.firstName} ${p.lastName}` });
      }
      try {
        if (cfg.launch.patientFile?.path) {
          // some imaging software reads the patient from a file instead of the command line
          fs.writeFileSync(cfg.launch.patientFile.path, renderTemplate(cfg.launch.patientFile.content || "", p).replace(/\\n/g, "\n").replace(/\r?\n/g, "\r\n"));
        }
        const child = spawn(cfg.launch.program, renderArgs(cfg.launch.args, p), { cwd: cfg.launch.cwd || undefined, detached: true, stdio: "ignore", shell: false });
        child.on("error", (e) => log(`Couldn't start ${cfg.launch.program}: ${e.message}`));
        child.unref();
        log(`Opened imaging software for ${p.firstName} ${p.lastName} (#${p.chartNo}).`);
        return send(200, { ok: true, message: `Opened in the imaging software. New images will go to ${p.firstName} ${p.lastName}.` });
      } catch (e) {
        return send(500, { error: `Couldn't start the imaging software: ${e.message}` });
      }
    });
  });
  server.listen(cfg.port, "127.0.0.1", () => log(`Listening on http://127.0.0.1:${cfg.port} for ${cfg.origin}`));

  // ---- export folder watcher (polling: reliable on network drives, unlike fs.watch)
  const pending = new Map(); // path -> last size, to wait until the imaging software finishes writing
  const backfill = argv.includes("--backfill");
  const scan = async (first) => {
    for (const w of cfg.watch) {
      let names = [];
      try {
        names = fs.readdirSync(w.folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!isImageFile(name)) continue;
        const full = path.join(w.folder, name);
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        const id = `${full}|${st.size}|${st.mtimeMs}`;
        if (state.seen[id]) continue;
        if (first && !backfill) {
          state.seen[id] = "existing";
          continue;
        }
        if (pending.get(full) !== st.size) {
          pending.set(full, st.size);
          continue; // still being written; look again next scan
        }
        pending.delete(full);
        const patient = currentPatient(state, Date.now(), cfg.sessionMinutes);
        if (!patient) {
          log(`New image ${name}, but no patient is open in Toothfairy on this computer; not uploaded.`);
          state.seen[id] = "no patient";
          continue;
        }
        try {
          const form = new FormData();
          form.set("file", new Blob([fs.readFileSync(full)]), name);
          form.set("patientId", String(patient.id));
          if (w.kind) form.set("kind", w.kind);
          const res = await fetch(`${cfg.server}/api/bridge/images`, { method: "POST", headers: auth, body: form });
          const out = await res.json().catch(() => ({}));
          if (res.ok) {
            log(`Uploaded ${name} to ${patient.firstName} ${patient.lastName} (#${patient.chartNo}).`);
            state.seen[id] = `image ${out.id}`;
          } else if (res.status >= 500 || res.status === 0) {
            log(`Upload of ${name} failed (${res.status}); will retry.`);
            continue;
          } else {
            log(`Toothfairy refused ${name}: ${out.error ?? res.status}`);
            state.seen[id] = `refused: ${out.error ?? res.status}`;
          }
        } catch (e) {
          log(`Upload of ${name} failed (${e.message}); will retry.`);
          continue;
        }
      }
    }
    save();
  };
  await scan(true);
  if (cfg.watch.length) log(`Watching ${cfg.watch.map((w) => w.folder).join(", ")}`);
  setInterval(() => scan(false).catch((e) => log(`Scan error: ${e.message}`)), cfg.pollSeconds * 1000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(`Toothfairy bridge: ${e.message}`);
    process.exit(1);
  });
}
