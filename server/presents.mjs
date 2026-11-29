// Live presentations: a session narrates the work it is driving, one beat at a time, and anyone
// with the link follows along at /live/<id>. A beat is what the agent is about to do or just did,
// optionally on one of its screens with a spot marked, the same way a pointer marks one. The
// screen is pinned to disk when the beat is made, so the live page keeps showing it as it was.
// A reply on a beat is a note that carries the presentation's id, so the session hears what it
// answers.
import fs from "node:fs";
import crypto from "node:crypto";
import { HOME, PRESENTS } from "./paths.mjs";
import { findSession, screensFor, pickScreen } from "./link.mjs";
import { materialize, stateOf as parsed } from "./transcripts.mjs";
import { notes } from "./notes.mjs";
import { boxOf } from "./pointers.mjs";

const MAX_BEATS = 400;

function load() {
  try { return JSON.parse(fs.readFileSync(PRESENTS, "utf8")); } catch { return []; }
}
function save(list) {
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = `${PRESENTS}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1));
  fs.renameSync(tmp, PRESENTS);
}

// pages following a presentation, by id
const watchers = new Map();
function push(p) {
  const set = watchers.get(p.id);
  if (!set?.size) return;
  const msg = `event: present\ndata: ${JSON.stringify(p)}\n\n`;
  for (const res of set) res.write(msg);
}

const words = (s, n = 2000) => (typeof s === "string" ? s.trim().slice(0, n) : "");

/** Start a presentation for a session. Throws with a reason a caller can act on. */
export function startPresent({ session, title }) {
  if (!session) throw new Error("a presentation needs the session it comes from");
  const s = findSession({ session });
  if (!s) throw new Error("Invalid session.");
  const p = {
    id: `l_${crypto.randomBytes(5).toString("hex")}`,
    session: s.id, cwd: (s.file && parsed(s.file)?.cwd) || "",
    title: words(title, 200) || "Live", at: Date.now(), endedAt: null, result: "", beats: [],
  };
  // one presentation at a time per session: starting one ends what it left going
  const list = load();
  for (const x of list) if (x.session === p.session && !x.endedAt) x.endedAt = p.at;
  save([...list, p]);
  return p;
}

/** The screen and spot a beat shows, or null when it shows none. */
async function placed(s, screen, at) {
  if (!screen && !at) return null;
  const screens = await screensFor(s);
  if (!screens.length) throw new Error("this session has no screens yet; take a screenshot first, or leave out screen and at");
  const sc = pickScreen(screens, screen || "latest");
  if (!sc) throw new Error(`no screen "${screen}" in this session; list them with the screens tool`);
  if (!materialize(sc.hash, sc.ext)) throw new Error("couldn't keep a copy of that screen");
  return {
    screen: { hash: sc.hash, ext: sc.ext, w: sc.w, h: sc.h, at: sc.at, url: sc.url || null, file: sc.file || null, tool: sc.tool },
    box: at ? boxOf(at, sc) : null,
  };
}

function owned(id, session) {
  const list = load();
  // "current": the session's newest presentation that hasn't ended
  const sid = session ? findSession({ session })?.id || session : null;
  const p = id === "current"
    ? list.filter((x) => x.session === sid && !x.endedAt).reverse().sort((a, b) => b.at - a.at)[0]
    : list.find((x) => x.id === id);
  if (!p) throw new Error(id === "current" ? "this session has no presentation going; start one with present_start" : `no presentation ${id}`);
  if (session && p.session !== session && findSession({ session })?.id !== p.session) {
    throw new Error("that presentation belongs to another session");
  }
  return { list, p };
}

/** Add a beat: what is happening now, maybe on a screen. Throws with what is wrong. */
export async function addBeat(id, { session, say, screen, at }) {
  const text = words(say);
  if (!text) throw new Error("a beat needs words: say what is happening");
  if (id === "current" && !session) throw new Error("say which session is presenting");
  const { p: found } = owned(id, session);
  id = found.id;
  if (found.endedAt) throw new Error("that presentation has ended; start a new one");
  const where = await placed(findSession({ session: found.session }), screen, at);
  // read again: the screen lookup can take a while, and another beat may have landed meanwhile
  const { list, p } = owned(id, session);
  const beat = { id: `b_${crypto.randomBytes(4).toString("hex")}`, at: Date.now(), say: text, ...(where || {}) };
  p.beats = [...p.beats, beat].slice(-MAX_BEATS);
  save(list);
  push(await withReplies(p));
  return { present: p, beat };
}

/** End a presentation with what came of it. Ending twice keeps the first result. */
export async function endPresent(id, { session, result }) {
  if (id === "current" && !session) throw new Error("say which session is presenting");
  const { list, p } = owned(id, session);
  if (!p.endedAt) {
    p.endedAt = Date.now();
    p.result = words(result);
    save(list);
  }
  push(await withReplies(p));
  return p;
}

async function withReplies(p) {
  const replies = (await notes()).filter((n) => n.re === p.id)
    .map((n) => ({ at: n.at, text: n.text, note: n.id, beat: n.reBeat || null, answers: n.answers || [] }));
  return { ...p, replies };
}

/** A presentation, with the replies to its beats. */
export async function present(id) {
  const p = load().find((x) => x.id === id);
  return p ? withReplies(p) : null;
}

/** A session's presentations, newest first. */
export async function presentsOf(session) {
  const s = session ? findSession({ session }) : null;
  const sid = s?.id || session;
  return Promise.all(load().filter((p) => p.session === sid).reverse().sort((a, b) => b.at - a.at).map(withReplies));
}

/** GET /api/presents/<id>/events: the presentation now, then again on each beat. */
export async function follow(req, res, id) {
  const p = await present(id);
  if (!p) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "no such presentation" }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
  res.write("retry: 2000\n\n");
  if (!watchers.has(id)) watchers.set(id, new Set());
  watchers.get(id).add(res);
  const keepalive = setInterval(() => res.write(": keepalive\n\n"), 20e3);
  req.on("close", () => {
    clearInterval(keepalive);
    const set = watchers.get(id);
    set?.delete(res);
    if (!set?.size) watchers.delete(id);
  });
  res.write(`event: present\ndata: ${JSON.stringify(p)}\n\n`);
}

/** A reply landed on a presentation: tell the pages following it. */
export async function replied(id) {
  const p = await present(id);
  if (p) push(p);
}
