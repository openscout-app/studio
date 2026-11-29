// A session presenting the work it drives: start, beats, the current one, the end, and replies.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "scout-studio-test-"));
const projects = path.join(home, "projects");
process.env.SCOUT_STUDIO_HOME = home;
process.env.SCOUT_STUDIO_CLAUDE_PROJECTS = projects;
fs.mkdirSync(path.join(projects, "-tmp-app"), { recursive: true });
const line = (sid) => JSON.stringify({ type: "user", sessionId: sid, cwd: "/tmp/app", timestamp: new Date().toISOString(), message: { role: "user", content: "check the sign-in flow" } });
for (const sid of ["sess-a", "sess-b"]) fs.writeFileSync(path.join(projects, "-tmp-app", `${sid}.jsonl`), line(sid) + "\n");

const { startPresent, addBeat, endPresent, present, presentsOf } = await import("./presents.mjs");
const { message } = await import("./notes.mjs");
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test("a presentation takes beats in order and ends with its result", async () => {
  const p = startPresent({ session: "sess-a", title: "Checking the sign-in flow" });
  assert.match(p.id, /^l_[0-9a-f]{10}$/);
  await addBeat(p.id, { session: "sess-a", say: "Opening the sign-in page" });
  await addBeat("current", { session: "sess-a", say: "Typing a wrong password" });
  const ended = await endPresent("current", { session: "sess-a", result: "The error message shows under the field." });
  assert.equal(ended.id, p.id);
  const got = await present(p.id);
  assert.deepEqual(got.beats.map((b) => b.say), ["Opening the sign-in page", "Typing a wrong password"]);
  assert.equal(got.result, "The error message shows under the field.");
  assert.ok(got.endedAt);
  await assert.rejects(addBeat(p.id, { session: "sess-a", say: "one more" }), /has ended/);
  const again = await endPresent(p.id, { session: "sess-a", result: "something else" });
  assert.equal(again.result, "The error message shows under the field.", "ending twice keeps the first result");
});

test("starting again ends the one left going, and current follows the new one", async () => {
  const first = startPresent({ session: "sess-a", title: "First" });
  const second = startPresent({ session: "sess-a", title: "Second" });
  assert.ok((await present(first.id)).endedAt);
  const { present: p } = await addBeat("current", { session: "sess-a", say: "On the second one" });
  assert.equal(p.id, second.id);
  assert.equal((await presentsOf("sess-a"))[0].id, second.id);
});

test("a beat is refused without words, from another session, or on a screen the session never took", async () => {
  const p = startPresent({ session: "sess-a", title: "Guarded" });
  await assert.rejects(addBeat(p.id, { session: "sess-a", say: "  " }), /needs words/);
  await assert.rejects(addBeat(p.id, { session: "sess-b", say: "not mine" }), /another session/);
  await assert.rejects(addBeat("current", { session: "sess-b", say: "nothing going" }), /no presentation going/);
  await assert.rejects(addBeat(p.id, { session: "sess-a", say: "here", screen: "latest", at: { x: 1, y: 1 } }), /no screens yet/);
  assert.throws(() => startPresent({ session: "../etc" }), /Invalid session/);
});

test("a reply on a beat tells the session which presentation it answers", () => {
  const m = message({ id: "n_abc", re: "l_123", reSay: "Typing a wrong password", text: "The message is too small",
    screen: { hash: "aaaa111122223333", ext: "png", url: "http://localhost:3000/sign-in", file: null }, x: 0.5, y: 0.25 });
  assert.match(m, /A reply from Scout Studio to your live presentation l_123/);
  assert.match(m, /\[scout-studio:n_abc\]/);
  assert.match(m, /Your beat said: Typing a wrong password/);
  assert.match(m, /They answered: The message is too small/);
});
