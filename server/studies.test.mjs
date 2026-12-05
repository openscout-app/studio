// Comments on a Studio study reach the session that built it: ownership, intake from a loopback
// page, delivery through Scout, the live push to the session's own MCP process, and replies.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-studies-"));
process.env.SCOUT_STUDIO_HOME = path.join(dir, "studio");
process.env.SCOUT_STUDIO_CLAUDE_PROJECTS = path.join(dir, "claude");
process.env.CODEX_HOME = path.join(dir, "codex");
process.env.SCOUT_STUDIO_ANTIGRAVITY_BRAIN = path.join(dir, "brain");
process.env.SCOUT_STUDIO_KIMI_SESSIONS = path.join(dir, "kimi");
process.env.SCOUT_RUNTIME_URL = "http://127.0.0.1:1";
process.env.SCOUT_STUDIO_PUSH_GRACE_MS = "1";
const scout = path.join(dir, "scout");
process.env.SCOUT_BIN = scout;
fs.mkdirSync(process.env.SCOUT_STUDIO_HOME, { recursive: true });
fs.writeFileSync(scout, `#!/bin/sh
printf '%s\\n' "$@" > "$SCOUT_STUDIO_HOME/send-args"
echo '{"ok":true}'
`, { mode: 0o700 });
delete process.env.CODEX_THREAD_ID;
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.OPENSCOUT_SESSION_ID;

const { serve } = await import("./serve.mjs");
const server = await serve(0);
const port = server.address().port;
process.env.SCOUT_STUDIO_PORT = String(port);
const base = `http://localhost:${port}`;
const { answer, listen } = await import("./mcp.mjs");
const { studyKey } = await import("./studies.mjs");
const stops = [];
after(async () => {
  for (const s of stops) s.stopped = true;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function tool(name, args) {
  const { result } = await answer({ id: 1, method: "tools/call", params: { name, arguments: args } });
  assert.ok(!result.isError, result.content[0]?.text);
  return result;
}
const studio = "http://127.0.0.1:43144";
const post = (p, body, origin = studio) => fetch(base + p, {
  method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body),
});
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 50)); }
};

test("a study is named by its Studio URL, a path in its folder, or its name", () => {
  assert.equal(studyKey("http://127.0.0.1:43144/studies/for-you-turbo?d=abc"), "for-you-turbo");
  assert.equal(studyKey("/Users/me/repo/design/studio/studies/for-you-turbo/index.tsx"), "for-you-turbo");
  assert.equal(studyKey("design/studio/app/studies/agents-home-feed/page.tsx"), "agents-home-feed");
  assert.equal(studyKey("for-you-turbo"), "for-you-turbo");
  assert.equal(studyKey("/pages"), null);
  assert.equal(studyKey("../../etc"), null);
  assert.equal(studyKey(""), null);
});

test("only a loopback page may post a comment, and only on the study routes", async () => {
  const pre = await fetch(base + "/api/studies/notes", { method: "OPTIONS", headers: { origin: studio, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), studio);
  assert.match(pre.headers.get("access-control-allow-headers"), /content-type/);
  const evil = await fetch(base + "/api/studies/notes", { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "POST" } });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  const evilPost = await post("/api/studies/notes", { study: "x", text: "hi" }, "http://evil.example");
  assert.equal(evilPost.status, 403);
  const httpsLoop = await post("/api/studies/notes", { study: "x", text: "hi" }, "https://127.0.0.1:43144");
  assert.equal(httpsLoop.status, 403);
  // the other routes stay same-origin only
  const other = await post("/api/feedback", { session: "s" }, studio);
  assert.equal(other.status, 403);
  // claiming a study is for tools, never a page
  const claim = await post("/api/studies", { study: "x", session: "s1" }, studio);
  assert.equal(claim.status, 403);
});

test("a comment on a study nobody owns says so, so Studio can fall back", async () => {
  const r = await post("/api/studies/notes", { study: "nobody-owns-this", url: `${studio}/studies/nobody-owns-this`, text: "Hello" });
  assert.equal(r.status, 404);
  const j = await r.json();
  assert.equal(j.code, "no_owner");
  assert.equal(r.headers.get("access-control-allow-origin"), studio);
});

test("show_study claims a study; a comment goes to that session through Scout; its reply comes back", async () => {
  const session = randomUUID();
  const r = await tool("show_study", { study: "/repo/design/studio/studies/turbo-bar/index.tsx", say: "Moved Turbo", harness: "codex", session, label: "Codex on turbo" });
  assert.equal(r.structuredContent.key, "turbo-bar");
  assert.equal(r.structuredContent.link, "http://127.0.0.1:43144/studies/turbo-bar");
  assert.match(r.content[0].text, /^http:\/\/127\.0\.0\.1:43144\/studies\/turbo-bar\n/);

  const res = await post("/api/studies/notes", {
    study: "turbo-bar", url: `${studio}/studies/turbo-bar?d=1`, text: "Make the button quieter",
    element: "figure._figure_x > header._dHead_y > button._dTurbo_z > span", quote: "Turbo", point: { x: 0.25, y: 0.5 },
  });
  assert.equal(res.status, 200);
  const { note, owner } = await res.json();
  assert.equal(owner.session, session);
  assert.equal(owner.source, "explicit");
  assert.equal(owner.label, "Codex on turbo");

  const sent = await until(async () => {
    const { notes } = await (await fetch(`${base}/api/studies/notes?study=turbo-bar&ids=${note.id}`)).json();
    return notes[0]?.state === "sent" ? notes[0] : null;
  });
  assert.ok(sent, "Scout delivered it");
  const args = fs.readFileSync(path.join(process.env.SCOUT_STUDIO_HOME, "send-args"), "utf8").split("\n");
  assert.deepEqual(args.slice(0, 3), ["--json", "session", "send"]);
  assert.equal(args[3], session);
  assert.match(args.slice(4).join("\n"), /study "turbo-bar"[\s\S]*Make the button quieter[\s\S]*Element: figure\._figure_x > header\._dHead_y > button\._dTurbo_z > span/);
  assert.ok(args.includes("--harness") && args.includes("codex"));

  // the canvas, which draws notes on screens, doesn't get a study comment
  const canvasNotes = (await (await fetch(base + "/api/notes")).json()).notes;
  assert.equal(canvasNotes.some((n) => n.id === note.id), false);

  // the session answers with the feedback tool; Studio's panel shows the answer
  const fb = await tool("feedback", { session, harness: "codex", note: note.id, reply: "Done: it uses the muted tone now." });
  assert.equal(fb.structuredContent.notes[0].study.key, "turbo-bar");
  const { notes } = await (await fetch(`${base}/api/studies/notes?study=turbo-bar`, { headers: { origin: studio } })).json();
  assert.deepEqual(notes[0].answers.map((a) => a.text), ["Done: it uses the muted tone now."]);
  assert.ok(notes[0].readAt);

  // a later session to claim it owns it; the first stays in its history
  const second = randomUUID();
  const r2 = await tool("show_study", { study: "turbo-bar", harness: "codex", session: second });
  assert.equal(r2.structuredContent.owner.session, second);
  assert.equal(r2.structuredContent.history[0].session, session);
});

test("with no claim, the session whose transcript wrote the study owns it, a subagent's write counting for its parent", async () => {
  const parent = randomUUID();
  const proj = path.join(process.env.SCOUT_STUDIO_CLAUDE_PROJECTS, "-repo");
  fs.mkdirSync(path.join(proj, parent, "subagents"), { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(proj, `${parent}.jsonl`), JSON.stringify({ type: "user", timestamp: now, cwd: "/repo", message: { content: "Build the ink study" } }) + "\n");
  const write = { type: "assistant", timestamp: now, cwd: "/repo", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "/repo/design/studio/studies/ink-wash/index.tsx", content: "x" } }] } };
  const read = { type: "assistant", timestamp: now, cwd: "/elsewhere", message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/repo/design/studio/studies/ink-wash/index.tsx" } }] } };
  fs.writeFileSync(path.join(proj, parent, "subagents", "agent-a1.jsonl"), [read, write].map((e) => JSON.stringify(e)).join("\n") + "\n");
  // another session only read it, later: reading doesn't make an owner
  const reader = randomUUID();
  fs.writeFileSync(path.join(proj, `${reader}.jsonl`), JSON.stringify({ ...read, timestamp: new Date(Date.now() + 1000).toISOString() }) + "\n");

  const { owner } = await (await fetch(`${base}/api/studies/owner?study=ink-wash`)).json();
  assert.equal(owner.session, parent);
  assert.equal(owner.harness, "claude");
  assert.equal(owner.source, "inferred");
  assert.equal(owner.viaSubagent, true);
  assert.equal(owner.cwd, "/repo");
});

test("a Claude Code session listening live gets the comment as a channel event first", async () => {
  const session = randomUUID();
  await tool("show_study", { study: "live-study", harness: "claude", session });
  const got = [];
  const stop = { stopped: false };
  stops.push(stop);
  listen({ session, host: "claude", send: (m) => got.push(m), find: async () => port, stop });
  await new Promise((r) => setTimeout(r, 300));

  const res = await post("/api/studies/notes", { study: "live-study", text: "Tighten the header" });
  assert.equal(res.status, 200);
  const { note } = await res.json();
  const msg = await until(() => got.find((m) => m.method === "notifications/claude/channel"));
  assert.ok(msg, "the MCP process pushed a channel event");
  assert.equal(msg.params.meta.note_id, note.id);
  assert.equal(msg.params.meta.study, "live-study");
  assert.match(msg.params.content, new RegExp(`\\[scout-studio:${note.id}\\][\\s\\S]*Tighten the header`));

  const pushed = await until(async () => {
    const { notes } = await (await fetch(`${base}/api/studies/notes?study=live-study`)).json();
    return notes[0]?.trail.some((t) => t.what === "pushed") ? notes[0] : null;
  });
  assert.ok(pushed);
  // after the grace, with no sign it arrived, Scout's delivery takes over (here: session not open)
  await fetch(`${base}/api/notes/${note.id}/retry`, { method: "POST" });
  const after = await until(async () => {
    const { notes } = await (await fetch(`${base}/api/studies/notes?study=live-study`)).json();
    return notes[0]?.state === "waiting" ? notes[0] : null;
  });
  assert.deepEqual(after.trail.map((t) => t.what), ["pushed", "waiting"]);
  stop.stopped = true;
});
