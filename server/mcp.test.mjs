import test from "node:test";
import assert from "node:assert/strict";
import { answer, NOTES_URI, notificationsFor, readEvents, subscribed, TOOLS } from "./mcp.mjs";
import { VIEW_HTML, VIEW_MIME, VIEW_URI } from "./mcp-view.mjs";

const ask = (method, params, tools) => answer({ jsonrpc: "2.0", id: 1, method, params }, tools);

test("initialize offers tools, subscribable resources and a Claude Code channel", async () => {
  const { result } = await ask("initialize", { protocolVersion: "2025-06-18" });
  assert.deepEqual(result.capabilities, { tools: {}, resources: { subscribe: true }, experimental: { "claude/channel": {} } });
  assert.equal(result.serverInfo.name, "scout-studio");
  assert.match(result.instructions, /show_study/);
  assert.match(result.instructions, /<channel source="scout-studio"/);
});

test("show_study is offered", async () => {
  const { result } = await ask("tools/list");
  const t = result.tools.find((x) => x.name === "show_study");
  assert.ok(t);
  assert.ok(t.inputSchema.properties.study && t.inputSchema.properties.url);
});

test("a note becomes a channel event for Claude Code, and a resource update when subscribed", () => {
  const note = { id: "n_abc", kind: "study", study: "turbo", text: "Make it smaller [scout-studio:n_abc]" };
  const claude = notificationsFor(note, { host: "claude", subs: new Set() });
  assert.deepEqual(claude, [{ method: "notifications/claude/channel", params: { content: note.text, meta: { note_id: "n_abc", kind: "study", study: "turbo" } } }]);
  for (const k of Object.keys(claude[0].params.meta)) assert.match(k, /^[A-Za-z0-9_]+$/, "channel meta keys are identifiers");
  assert.deepEqual(notificationsFor(note, { host: "codex", subs: new Set() }), []);
  assert.deepEqual(notificationsFor(note, { host: "codex", subs: new Set([NOTES_URI]) }), [{ method: "notifications/resources/updated", params: { uri: NOTES_URI } }]);
});

test("the notes resource can be subscribed and read", async () => {
  const sub = await ask("resources/subscribe", { uri: NOTES_URI });
  assert.deepEqual(sub.result, {});
  assert.ok(subscribed.has(NOTES_URI));
  const read = await answer({ id: 2, method: "resources/read", params: { uri: NOTES_URI } }, undefined, async () => [{ id: "n_1" }]);
  assert.deepEqual(JSON.parse(read.result.contents[0].text), [{ id: "n_1" }]);
  await ask("resources/unsubscribe", { uri: NOTES_URI });
  assert.ok(!subscribed.has(NOTES_URI));
  const bad = await ask("resources/subscribe", { uri: "scout-studio://nope" });
  assert.equal(bad.error.code, -32002);
});

test("an event stream is read into events", async () => {
  const enc = new TextEncoder();
  async function* body() {
    yield enc.encode("retry: 5000\n\n: keepalive\n\nevent: note\ndata: {\"id\":\"n_1\"");
    yield enc.encode("}\n\nevent: note\ndata: {\"id\":\"n_2\"}\n\n");
  }
  const got = [];
  await readEvents(body(), (name, data) => got.push([name, data.id]));
  assert.deepEqual(got, [["note", "n_1"], ["note", "n_2"]]);
});

test("a notification gets no answer", async () => {
  assert.equal(await answer({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined);
});

test("screens and point carry the view; screen_image is for the view only", async () => {
  const { result } = await ask("tools/list");
  const by = Object.fromEntries(result.tools.map((t) => [t.name, t]));
  assert.equal(by.screens._meta.ui.resourceUri, VIEW_URI);
  assert.equal(by.point._meta.ui.resourceUri, VIEW_URI);
  assert.equal(by.pointers._meta, undefined);
  assert.deepEqual(by.screen_image._meta.ui.visibility, ["app"]);
  assert.ok(VIEW_URI.startsWith("ui://"));
  assert.ok(by.share_screen && by.feedback);
});

test("the view is listed and read as an MCP App page", async () => {
  const list = await ask("resources/list");
  assert.deepEqual(list.result.resources.map((r) => [r.uri, r.mimeType]), [[VIEW_URI, VIEW_MIME], [NOTES_URI, "application/json"]]);
  assert.equal(VIEW_MIME, "text/html;profile=mcp-app");
  const read = await ask("resources/read", { uri: VIEW_URI });
  const [c] = read.result.contents;
  assert.equal(c.uri, VIEW_URI);
  assert.equal(c.mimeType, VIEW_MIME);
  assert.match(c.text, /^<!doctype html>/);
  const missing = await ask("resources/read", { uri: "ui://scout-studio/nope.html" });
  assert.equal(missing.error.code, -32002);
});

test("the view's script compiles and sets text, not HTML", () => {
  const script = VIEW_HTML.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(script, /"ui\/initialize"/);
  assert.match(script, /"ui\/notifications\/initialized"/);
});

test("tools/call passes the tool's result through, and a failure as isError", async () => {
  const ok = await ask("tools/call", { name: "screens", arguments: {} }, async (name) => ({ content: [{ type: "text", text: name }], structuredContent: { kind: "screens" } }));
  assert.deepEqual(ok.result, { content: [{ type: "text", text: "screens" }], structuredContent: { kind: "screens" } });
  const bad = await ask("tools/call", { name: "point", arguments: {} }, async () => { throw new Error("no screens yet"); });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.content[0].text, "no screens yet");
});

test("screen_image refuses anything but a screen id and type", async () => {
  const r = await ask("tools/call", { name: "screen_image", arguments: { id: "../../etc/passwd", ext: "png" } });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /screen id/);
});
