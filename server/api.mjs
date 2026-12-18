// The HTTP side: the canvas, the screens' images, and notes. Local only: a request from another
// site, or to a host name that isn't this machine, is refused, so no page can send notes into a
// session.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { CLAUDE_PROJECTS, HOME, IMG } from "./paths.mjs";
import { CODEX_SESSIONS } from "./codex.mjs";
import { buildInfo } from "./local.mjs";
import { materialize } from "./transcripts.mjs";
import { canvas } from "./sessions.mjs";
import { addNote, addStudyNote, feedback, handOff, keep, notes, remove, retry, sessionNotes, startSweep, studyNotes } from "./notes.mjs";
import { claimStudy, ownerOf, studyKey, studyRecord } from "./studies.mjs";
import { sessionEvents } from "./session-events.mjs";
import { addPointer, markSeen, pointer, pointersOf, screensOf } from "./pointers.mjs";
import {
  materializeRuntimeScreen,
  observedShowById,
  observedShowBytes,
  observedSurfaces,
  showById,
  showBytes,
  showsFor,
  viewOf,
} from "./runtime.mjs";
import { localShowById, localShowBytes } from "./artifacts.mjs";
import { viewResponse } from "./show-view.mjs";
import { events } from "./live.mjs";

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_IP = /^(?:127\.\d+\.\d+\.\d+|::1|\[::1\]|::ffff:127\.\d+\.\d+\.\d+)$/i;

function headerString(v) {
  return Array.isArray(v) ? v.join(",") : typeof v === "string" ? v : "";
}

function truthyHeader(v) {
  const s = headerString(v).trim().toLowerCase();
  return Boolean(s && s !== "0" && s !== "false" && s !== "no");
}

/**
 * A page served from this machine's loopback, on any port: Scout's design Studio (127.0.0.1:43144)
 * posting comments on a study. Only http, only a loopback host, nothing else.
 */
export function loopbackOrigin(origin) {
  if (!origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" || u.username || u.password || u.pathname !== "/") return null;
    return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname) ? u.origin : null;
  } catch { return null; }
}

/** Routes a loopback page on another port may call: study comments in and their trail out. */
const STUDY_ROUTES = /^\/api\/studies\/notes$/;

function corsFor(req, res, p) {
  const origin = loopbackOrigin(headerString(req.headers?.origin).trim());
  if (!origin || !STUDY_ROUTES.test(p)) return null;
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("vary", "Origin");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type");
  res.setHeader("access-control-max-age", "600");
  if (truthyHeader(req.headers["access-control-request-private-network"])) res.setHeader("access-control-allow-private-network", "true");
  return origin;
}

function local(req, { loopbackPage = false } = {}) {
  const h = req.headers || {};
  if (!LOCAL.test(headerString(h.host))) return false;

  const remoteAddr = req.socket?.remoteAddress;
  if (remoteAddr && !LOOPBACK_IP.test(remoteAddr)) return false;

  const tc = req.transportContext;
  if (tc && ((tc.transport && tc.transport !== "local" && tc.transport !== "loopback") || tc.peer || tc.guest || tc.scoped)) {
    return false;
  }

  if (headerString(h.forwarded).trim()) return false;
  if (headerString(h["x-openscout-forwarded-node-id"]).trim()) return false;

  const xff = headerString(h["x-forwarded-for"]).trim();
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim());
    if (!hops.length || hops.some((ip) => !ip || !LOOPBACK_IP.test(ip))) return false;
  }

  const realIp = headerString(h["x-real-ip"]).trim();
  if (realIp && !LOOPBACK_IP.test(realIp)) return false;

  const transport = headerString(h["x-openscout-transport"]).trim().toLowerCase();
  if (transport && transport !== "local" && transport !== "loopback") return false;

  if (truthyHeader(h["x-openscout-peer"]) || truthyHeader(h["x-openscout-guest"]) || truthyHeader(h["x-openscout-scoped"])) {
    return false;
  }

  const origin = headerString(h.origin).trim();
  // a loopback page on another port, on a route that allows it (localhost and 127.0.0.1 are
  // different sites to a browser, so Sec-Fetch-Site can say cross-site here)
  if (loopbackPage && loopbackOrigin(origin)) return true;

  const method = String(req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    if (headerString(h["sec-fetch-site"]).trim().toLowerCase() === "cross-site") return false;
  }

  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === headerString(h.host).toLowerCase(); } catch { return false; }
}

const send = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function body(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
  });
}

/**
 * A smaller JPEG of a screen, made once with sips. Null if it can't be made. "t" is card-sized;
 * "m" is the size a view in an agent's thread shows one screen at, sharp without the whole PNG.
 */
const SIZES = { t: 520, m: 1600 };
const making = new Map();
const queue = [];
let running = 0;
/** four sips at a time, however many cards come into view at once */
function next() {
  while (running < 4 && queue.length) {
    const job = queue.shift();
    running++;
    execFile("sips", ["-Z", String(SIZES[job.size]), "-s", "format", "jpeg", "-s", "formatOptions", "80", job.src, "--out", job.out], { timeout: 20e3 }, (e) => {
      running--;
      making.delete(job.out);
      job.ok(e ? null : job.out);
      next();
    });
  }
}
function thumb(src, hash, size = "t") {
  const out = path.join(IMG, size, `${hash}.jpg`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!making.has(out)) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    making.set(out, new Promise((ok) => { queue.push({ src, out, size, ok }); next(); }));
  }
  return making.get(out);
}

const TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const STARTED_AT = Date.now();

/** Handles /api/* and /img/*; returns false for anything else. */
export async function handle(req, res) {
  const url = new URL(req.url, "http://local");
  const p = url.pathname;
  if (!p.startsWith("/api/") && !p.startsWith("/img/")) return false;
  const cors = corsFor(req, res, p);
  if (!local(req, { loopbackPage: !!cors })) { send(res, 403, { error: "local only" }); return true; }
  if (req.method === "OPTIONS") {
    if (!cors) { send(res, 403, { error: "local only" }); return true; }
    res.writeHead(204, { "cache-control": "no-store" });
    res.end();
    return true;
  }
  startSweep();

  const img = p.match(/^\/img\/(?:([tm])\/)?([0-9a-f]{16})\.(png|jpg|webp|gif)$/);
  if (img) {
    let file = materialize(img[2], img[3]) || path.join(IMG, `${img[2]}.${img[3]}`);
    if (!fs.existsSync(file)) file = (await materializeRuntimeScreen(img[2], img[3])) || file;
    if (img[1] && fs.existsSync(file)) file = (await thumb(file, img[2], img[1])) || file;
    if (!fs.existsSync(file)) { send(res, 404, { error: "no such screen" }); return true; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file).slice(1)], "cache-control": "max-age=31536000, immutable" });
    fs.createReadStream(file).pipe(res);
    return true;
  }
  try {
    if (p === "/api/status" && req.method === "GET") {
      const { version, buildId } = buildInfo();
      return send(res, 200, {
        ok: true,
        product: "scout-studio",
        version,
        buildId,
        pid: process.pid,
        startedAt: STARTED_AT,
        uptimeMs: Date.now() - STARTED_AT,
        home: HOME,
        claudeProjects: CLAUDE_PROJECTS,
        codexSessions: CODEX_SESSIONS,
      }), true;
    }
    if (p === "/api/stop" && req.method === "POST") {
      if (req.headers.origin || req.headers["x-scout-studio"] !== "cli") {
        return send(res, 403, { error: "cli only" }), true;
      }
      const srv = req.studioServer || req.socket?.server;
      res.once("finish", () => {
        if (srv) {
          srv.close();
          setImmediate(() => srv.closeAllConnections?.());
        }
      });
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
      res.end(JSON.stringify({ ok: true, pid: process.pid }));
      return true;
    }
    if (p === "/api/events" && req.method === "GET") {
      const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get("hours")) || 4));
      return await events(req, res, hours), true;
    }
    if (p === "/api/canvas" && req.method === "GET") {
      const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get("hours")) || 4));
      return send(res, 200, await canvas(hours)), true;
    }
    // a surface or shown file, from `/v1/observed-surfaces`, `/v1/shows`, or local fallback, framed safely
    const sv = p.match(/^\/api\/shows\/([A-Za-z0-9_-]{1,128})\/view$/);
    if (sv && req.method === "GET") {
      const id = sv[1];
      const localShow = localShowById(id);
      if (localShow) {
        const bytes = localShowBytes(localShow.id);
        if (!bytes) return send(res, 404, { error: "file is no longer available" }), true;
        const out = viewResponse({ ...localShow, view: viewOf(localShow), name: path.basename(localShow.sourcePath) }, bytes);
        res.writeHead(out.status, out.headers);
        res.end(out.body);
        return true;
      }
      let obsShow = observedShowById(id);
      if (!obsShow) {
        await observedSurfaces(72 * 3600e3);
        obsShow = observedShowById(id);
      }
      if (obsShow) {
        let bytes;
        try { bytes = await observedShowBytes(obsShow.id); } catch { return send(res, 404, { error: "surface bytes are no longer available" }), true; }
        const out = viewResponse({ ...obsShow, view: viewOf(obsShow), name: path.basename(obsShow.sourcePath) }, bytes);
        res.writeHead(out.status, out.headers);
        res.end(out.body);
        return true;
      }
      let show = showById(id);
      if (!show && url.searchParams.get("root")) { await showsFor([url.searchParams.get("root")]); show = showById(id); }
      if (!show) return send(res, 404, { error: "Scout's runtime has no such shown file" }), true;
      const out = viewResponse({ ...show, view: viewOf(show), name: path.basename(show.sourcePath) }, await showBytes(show.id));
      res.writeHead(out.status, out.headers);
      res.end(out.body);
      return true;
    }
    if (p === "/api/notes" && req.method === "GET") return send(res, 200, { notes: await notes() }), true;
    if (p === "/api/notes" && req.method === "POST") {
      const n = addNote(await body(req));
      return send(res, n ? 200 : 400, n ? { note: n } : { error: "a note needs a session, a screen and some words" }), true;
    }
    // studies: a session claims the study it built; Studio's comments on it go to that session
    if (p === "/api/studies" && req.method === "POST") {
      if (req.headers.origin) return send(res, 403, { error: "tools only" }), true;
      try { return send(res, 200, claimStudy(await body(req))), true; }
      catch (e) { return send(res, 400, { error: e.message }), true; }
    }
    if (p === "/api/studies/owner" && req.method === "GET") {
      const key = studyKey(url.searchParams.get("study") || "");
      if (!key) return send(res, 400, { error: "Give the study's name or its Studio URL." }), true;
      const o = ownerOf(key);
      return send(res, 200, { study: key, owner: o, history: studyRecord(key)?.owners || [] }), true;
    }
    if (p === "/api/studies/notes" && req.method === "POST") {
      const r = addStudyNote(await body(req));
      if (r.error) return send(res, r.code === "no_owner" ? 404 : 400, r), true;
      const o = r.owner;
      return send(res, 200, {
        note: (await studyNotes(r.note.study.key, [r.note.id]))[0],
        owner: { label: o.label, session: o.session, harness: o.harness, source: o.source, viaSubagent: !!o.viaSubagent, link: o.link },
      }), true;
    }
    if (p === "/api/studies/notes" && req.method === "GET") {
      const key = studyKey(url.searchParams.get("study") || "");
      if (!key) return send(res, 400, { error: "Give the study's name or its Studio URL." }), true;
      const ids = (url.searchParams.get("ids") || "").split(",").filter((x) => /^n_[a-z0-9]+$/.test(x));
      return send(res, 200, { notes: await studyNotes(key, ids.length ? ids : null) }), true;
    }
    // a Studio MCP process listening for its own session's notes
    if (p === "/api/session-events" && req.method === "GET") {
      const sid = url.searchParams.get("session") || "";
      if (req.headers.origin || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,160}$/.test(sid)) return send(res, 403, { error: "tools only" }), true;
      return sessionEvents(req, res, sid, url.searchParams.get("host") || ""), true;
    }
    if (p === "/api/session-notes" && req.method === "GET") {
      const sid = url.searchParams.get("session") || "";
      if (req.headers.origin) return send(res, 403, { error: "tools only" }), true;
      return send(res, 200, { notes: sessionNotes(sid) }), true;
    }
    if (p === "/api/feedback" && req.method === "POST") {
      const { session, note, reply } = await body(req);
      try { return send(res, 200, { notes: feedback(session, note, reply) }), true; }
      catch (e) { return send(res, 400, { error: e.message }), true; }
    }
    const m = p.match(/^\/api\/notes\/(n_[a-z0-9]+)(?:\/(handoff|retry|keep))?$/);
    if (m && req.method === "POST" && m[2] === "handoff") return send(res, 200, { note: await handOff(m[1]) }), true;
    if (m && req.method === "POST" && m[2] === "retry") return await retry(m[1]), send(res, 200, { ok: true }), true;
    if (m && req.method === "POST" && m[2] === "keep") return send(res, 200, { note: keep(m[1], (await body(req)).kept !== false) }), true;
    if (m && req.method === "DELETE" && !m[2]) return remove(m[1]), send(res, 200, { ok: true }), true;
    // pointers: an agent shows a person a spot on its screen
    const sid = url.searchParams.get("session") || "";
    if (p === "/api/screens" && req.method === "GET") {
      const list = await screensOf(sid, Math.min(50, Number(url.searchParams.get("limit")) || 12));
      return send(res, list ? 200 : 404, list ? { screens: list } : { error: `no transcript for session ${sid}` }), true;
    }
    if (p === "/api/pointers" && req.method === "GET") return send(res, 200, { pointers: await pointersOf(sid) }), true;
    if (p === "/api/pointers" && req.method === "POST") {
      try {
        const ptr = await addPointer(await body(req));
        return send(res, 200, { pointer: ptr, url: `http://${req.headers.host}/p/${ptr.id}` }), true;
      } catch (e) { return send(res, 400, { error: String(e.message || e) }), true; }
    }
    const pm = p.match(/^\/api\/pointers\/(p_[a-z0-9]+)(\/seen)?$/);
    if (pm && req.method === "GET" && !pm[2]) { const ptr = await pointer(pm[1]); return send(res, ptr ? 200 : 404, ptr ? { pointer: ptr } : { error: "no such pointer" }), true; }
    if (pm && req.method === "POST" && pm[2]) return send(res, 200, { pointer: markSeen(pm[1]) }), true;
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 500, { error: String(e?.message || e) });
  }
  return true;
}
