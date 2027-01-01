// Which session owns a Studio study, so a comment left on the study reaches the agent that built it.
//
// Ownership, strongest first:
//   explicit  a session called the `show_study` tool for the study. The latest caller wins; earlier
//             callers stay in the study's history.
//   inferred  no session claimed it, so the newest transcript that wrote, edited or committed files
//             under the study's folder (design/studio/studies/<name>/, app/studies/<name>/ or
//             views/<name>) owns it. A Claude subagent's write counts for its parent session, the
//             one the operator talks to.
import fs from "node:fs";
import path from "node:path";
import { HOME } from "./paths.mjs";
import { classifyTranscriptFile } from "./harnesses.mjs";
import { transcriptsSince } from "./sessions.mjs";

export const STUDIES = path.join(HOME, "studies.json");
const HISTORY = 20;
const SHELL = () => (process.env.SCOUT_STUDIO_SHELL_URL || "http://127.0.0.1:43144").replace(/\/+$/, "");
const KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/;
const SESSION = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,160}$/;

function load() {
  try { return JSON.parse(fs.readFileSync(STUDIES, "utf8")) || {}; } catch { return {}; }
}
function save(all) {
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = `${STUDIES}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
  fs.renameSync(tmp, STUDIES);
}

/**
 * The study's key from a Studio URL (/studies/<name>?d=…), a path in the repo
 * (design/studio/studies/<name>/index.tsx), or a bare name. Null if none of those.
 */
export function studyKey(input) {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!s) return null;
  let p = s;
  if (/^https?:\/\//i.test(s)) {
    try { p = new URL(s).pathname; } catch { return null; }
  }
  const m = p.match(/(?:^|\/)(?:app\/)?studies\/([^/?#]+)/) || p.match(/(?:^|\/)design\/studio\/views\/([^/?#.]+)/);
  const key = m ? decodeURIComponent(m[1]) : (!p.includes("/") ? p : null);
  return key && KEY.test(key) && key !== "[slug]" ? key : null;
}

/** Studio's link for a study: the URL given when it is a loopback page, else the shell's address. */
export function studyLink(key, url) {
  if (typeof url === "string") {
    try {
      const u = new URL(url);
      if (/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname) && studyKey(u.pathname) === key) return u.toString();
    } catch {}
  }
  return `${SHELL()}/studies/${encodeURIComponent(key)}`;
}

const label = (o) => o.label || [o.harness || "agent", o.cwd ? path.basename(o.cwd) : "", o.session.slice(0, 8)].filter(Boolean).join(" · ");

/** A session claims a study (the show_study tool). Returns the study's record and link. */
export function claimStudy({ study, url, say, session, harness, cwd, label: name }) {
  const key = studyKey(study) || studyKey(url);
  if (!key) throw Error("Give the study's name, its Studio URL, or a path inside its folder.");
  if (!SESSION.test(session || "")) throw Error("Pass this conversation's session ID.");
  const all = load();
  const rec = all[key] || { key, owners: [] };
  const owner = {
    session, harness: /^[a-z][a-z0-9-]{0,39}$/.test(harness || "") ? harness : "agent",
    cwd: typeof cwd === "string" ? cwd.slice(0, 1000) : "",
    label: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : "",
    say: typeof say === "string" ? say.trim().slice(0, 2000) : "",
    at: Date.now(), source: "explicit",
  };
  owner.label ||= label(owner);
  rec.url = studyLink(key, url);
  rec.owners = [owner, ...rec.owners.filter((o) => o.session !== session)].slice(0, HISTORY);
  all[key] = rec;
  save(all);
  return { key, link: rec.url, owner, history: rec.owners.slice(1) };
}

/** A study's explicit record, or null. */
export const studyRecord = (key) => load()[key] || null;

// ---- inference from transcripts
const INFER_DAYS = 14;
const INFER_FILES = 400;
const INFER_TTL = 60e3;
const INFER_BYTES = 768e6; // read no more than this many transcript bytes per lookup
const inferred = new Map(); // key -> { at, result }

/** Lines in a transcript that are a tool call writing or committing under the study's folder. */
function touches(text, key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^A-Za-z0-9_-])(?:design/studio/)?(?:app/)?(?:studies/${k}/|views/${k}(?:[./]))`);
  let last = null;
  let from = 0;
  for (;;) {
    const i = text.indexOf(key, from);
    if (i < 0) break;
    const start = text.lastIndexOf("\n", i) + 1;
    let end = text.indexOf("\n", i);
    if (end < 0) end = text.length;
    from = end + 1;
    const line = text.slice(start, end);
    if (!re.test(line)) continue;
    // A tool call by the agent, not a prompt, a tool result or a file it only read.
    const call = /"type":"tool_use"/.test(line) || /"type":"(?:function_call|custom_tool_call|local_shell_call)"/.test(line);
    if (!call) continue;
    const writes = /"name":"(?:Write|Edit|MultiEdit|NotebookEdit|apply_patch|write_file|edit_file|create_file|str_replace_based_edit_tool)"/.test(line) ||
      /apply_patch|\*\*\* (?:Add|Update) File/.test(line) ||
      /"(?:Bash|shell|exec_command|local_shell)"/.test(line) && /\b(?:git (?:add|commit|push|mv)|mkdir|cp |mv |cat >|tee |touch )/.test(line);
    if (!writes) continue;
    let at = 0, cwd = "";
    try { const e = JSON.parse(line); at = Date.parse(e.timestamp || "") || 0; cwd = e.cwd || ""; } catch {}
    if (!last || at >= last.at) last = { at, cwd };
  }
  return last;
}

/** The session whose transcript last wrote the study, or null. Results are cached for a minute. */
export function inferOwner(key, { now = Date.now() } = {}) {
  const hit = inferred.get(key);
  if (hit && now - hit.at < INFER_TTL) return hit.result;
  const files = transcriptsSince(now - INFER_DAYS * 864e5)
    .filter((f) => f.harness === "claude" || f.harness === "codex")
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, INFER_FILES);
  let best = null;
  let budget = INFER_BYTES;
  for (const f of files) {
    if (best && f.mtime < best.at) break; // nothing older can be newer than what we have
    if ((budget -= f.size) < 0) break;
    let text;
    try {
      if (f.size > 256e6) continue;
      text = fs.readFileSync(f.file, "utf8");
    } catch { continue; }
    if (!text.includes(key)) continue;
    const t = touches(text, key);
    if (!t) continue;
    const meta = classifyTranscriptFile(f.file) || { session: f.session, harness: f.harness, subagent: !!f.subagent };
    const at = t.at || f.mtime;
    if (best && at <= best.at) continue;
    let cwd = t.cwd;
    if (!cwd && f.harness === "codex") cwd = text.match(/"cwd":"([^"]+)"/)?.[1] || "";
    best = {
      session: meta.session, harness: meta.harness, cwd, at, source: "inferred",
      viaSubagent: !!meta.subagent, evidence: path.basename(f.file),
    };
  }
  if (best) best.label = label(best);
  inferred.set(key, { at: now, result: best });
  return best;
}

/** Who owns a study now, and how that was decided. Explicit beats inferred. */
export function ownerOf(key, opts = {}) {
  const rec = studyRecord(key);
  if (rec?.owners?.length) return { ...rec.owners[0], link: rec.url };
  const o = opts.infer === false ? null : inferOwner(key, opts);
  return o ? { ...o, link: studyLink(key) } : null;
}

export function clearInferred() { inferred.clear(); }
