// Local Studio tools over stdio. The host ID or an explicit share handle identifies the session.
// `screens` and `point` also carry a view (an MCP App, ./mcp-view.mjs). A host that draws MCP Apps
// shows it under the tool call; every other host reads the same text it always did.
//
// Plain JSON-RPC over stdio, one message per line; no dependencies.
import readline from "node:readline";
import { callerSession, shareScreen } from "./shared-screens.mjs";
import { call, ensure, running } from "./local.mjs";
import { VIEW_HTML, VIEW_MIME, VIEW_URI } from "./mcp-view.mjs";

const VERSION = "0.2.0";
const EXTS = ["png", "jpg", "webp", "gif"];
const view = { ui: { resourceUri: VIEW_URI } };

const sessionInput = { type: "string", description: "This conversation's native ID or the handle returned by share_screen." };
export const TOOLS = [
  {
    name: "share_screen",
    description: "Share a local screenshot. Keep the returned session handle for later shares, pointers and feedback in this conversation.",
    inputSchema: { type: "object", required: ["file"], properties: {
      file: { type: "string", description: "Absolute path to the screenshot." }, caption: { type: "string" },
      harness: { type: "string", description: "Name of your harness if the server was registered manually." }, session: sessionInput } },
  },
  {
    name: "feedback",
    description: "Read this session's pinned notes, or answer one with its note ID and a reply.",
    inputSchema: { type: "object", properties: { session: sessionInput, note: { type: "string" }, reply: { type: "string" } } },
  },
  {
    name: "show_study",
    description: "Call this when you build or update a study in Scout's design Studio. It records this conversation as the study's owner, so comments the person leaves on the study in Studio come to you, and returns the Studio link to give them. The latest session to call it for a study owns it.",
    inputSchema: {
      type: "object",
      properties: {
        study: { type: "string", description: "The study's name (its folder under design/studio/studies), a path inside that folder, or its Studio URL." },
        url: { type: "string", description: "The study's Studio URL, if you opened it at a particular address." },
        say: { type: "string", description: "What changed, in a sentence, for the person." },
        label: { type: "string", description: "A short name for you that Studio shows beside sent comments. Default: harness, folder and session." },
        session: sessionInput,
      },
    },
  },
  {
    name: "screens",
    description: "List the screenshots this session has taken, newest first, as Scout Studio shows them to the person. Each has an id to pass to `point`, its size in pixels, the page or file it shows, and what you said around it.",
    inputSchema: { type: "object", properties: { session: sessionInput, limit: { type: "number", description: "How many, newest first. Default 12." } } },
    annotations: { readOnlyHint: true },
    _meta: view,
  },
  {
    name: "point",
    description: "Show the person one spot or area on a screenshot you took, with what you want to say about it. Returns a short link to give them; it opens Scout Studio on that screen with the spot marked and your words beside it, and they can reply there. Use feedback to read their reply. Give x and y in pixels of the screenshot as you saw it (or unit \"fraction\"); add w and h to mark an area instead of a point.",
    inputSchema: {
      type: "object",
      required: ["x", "y", "say"],
      properties: {
        session: sessionInput,
        screen: { type: "string", description: "A screen id from `screens`, or \"latest\" (the default)." },
        x: { type: "number", description: "Left of the spot or area." },
        y: { type: "number", description: "Top of the spot or area." },
        w: { type: "number", description: "Width of the area. Leave out for a point." },
        h: { type: "number", description: "Height of the area. Leave out for a point." },
        unit: { type: "string", enum: ["px", "fraction"], description: "px (default): pixels of the screenshot. fraction: 0 to 1 of its width and height." },
        say: { type: "string", description: "What the person should know about this spot: one or two sentences." },
      },
    },
    _meta: view,
  },
  {
    name: "pointers",
    description: "List what this session has pointed the person at, newest first: the link, whether they opened it, and their replies.",
    inputSchema: { type: "object", properties: { session: sessionInput } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "screen_image",
    description: "One of this session's screens as a JPEG, for Scout Studio's view in the thread. Use `screens` to find screens.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "A screen id from `screens`." },
        ext: { type: "string", enum: ["png", "jpg", "webp", "gif"], description: "The screen's file type, as `screens` gives it, if it does." },
        size: { type: "string", enum: ["t", "m"], description: "t: card-sized (520 px). m: 1600 px, the default." },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ["app"] } },
  },
];

export const NOTES_URI = "scout-studio://notes";
export const RESOURCES = [
  { uri: VIEW_URI, name: "Scout Studio view", description: "This session's screens, or one screen with a spot marked.", mimeType: VIEW_MIME },
  { uri: NOTES_URI, name: "Scout Studio notes", description: "Notes and study comments the person left for this session. Subscribe to hear when one arrives; reading does not mark them read.", mimeType: "application/json" },
];

export const INSTRUCTIONS = [
  "Scout Studio shows the person the screenshots this session took. To show them something precise, call `point` with the spot and what to say, and give them the link it returns, instead of describing where to look.",
  "When you build or update a study in Scout's design Studio, call `show_study` so the person's comments on it come back to this session, and give them the link it returns.",
  "A comment the person leaves can arrive as <channel source=\"scout-studio\" note_id=\"…\">. Act on it, then answer with `feedback` (note and reply) so the answer shows beside the comment in Studio.",
].join(" ");

const hostArg = process.argv.indexOf("--host");
const configuredHost = hostArg >= 0 ? process.argv[hostArg + 1] : undefined;

const when = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

const text = (t, structuredContent) => ({ content: [{ type: "text", text: t }], ...(structuredContent ? { structuredContent } : {}) });

async function run(name, args = {}) {
  if (name === "screen_image") {
    if (!/^[0-9a-f]{16}$/.test(String(args.id)) || (args.ext !== undefined && !EXTS.includes(args.ext))) throw new Error("screen_image needs a screen id from `screens`");
    const base = await ensure();
    const size = args.size === "t" ? "t" : "m";
    const get = (p, ext) => fetch(`${base}/img/${p}${args.id}.${ext}`, { signal: AbortSignal.timeout(30e3) });
    // A Scout Studio from before this view gives no file type and has no 1600 px size: try each
    // type, and fall back to the whole screen.
    let res;
    for (const ext of args.ext ? [args.ext] : EXTS) {
      res = await get(`${size}/`, ext);
      if (res.status === 404 && size === "m") res = await get("", ext);
      if (res.status !== 404) break;
    }
    if (!res.ok) throw new Error(res.status === 404 ? "Scout Studio has no such screen" : `Scout Studio answered ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer()).toString("base64");
    return { content: [{ type: "image", data, mimeType: res.headers.get("content-type") || "image/jpeg" }] };
  }
  const host = configuredHost || args.harness || (process.env.CODEX_THREAD_ID ? "codex" : process.env.CLAUDE_CODE_SESSION_ID ? "claude" : "");
  const sid = callerSession(args.session, process.env, host);
  if (name === "share_screen") {
    const receipt = shareScreen({ file: args.file, caption: args.caption, session: sid, host: host || "agent" });
    return text(JSON.stringify(receipt), receipt);
  }
  if (!sid) throw Error("Pass this conversation's session ID, or use share_screen first and keep its returned handle.");
  const base = await ensure();
  if (name === "show_study") {
    const r = await call(base, "POST", "/api/studies", {
      study: args.study || args.url, url: args.url, say: args.say, label: args.label,
      session: sid, harness: host || "agent", cwd: process.cwd(),
    });
    const before = r.history?.[0];
    return text([
      r.link,
      "",
      `Give the person this link. Comments they leave on the study "${r.key}" in Studio now come to this session (${r.owner.label}).`,
      before ? `It was ${before.label}'s before.` : null,
      host === "claude" ? "They arrive live if Claude Code loaded scout-studio as a channel; otherwise Scout delivers them here, and `feedback` always lists them." : "Scout delivers them here, and `feedback` always lists them.",
    ].filter((x) => x !== null).join("\n"), { kind: "study", base, session: sid, ...r });
  }
  if (name === "feedback") {
    const data = await call(base, "POST", "/api/feedback", { session: sid, note: args.note, reply: args.reply });    return text(JSON.stringify(data.notes), data);
  }
  if (name === "screens") {
    const { screens } = await call(base, "GET", `/api/screens?session=${encodeURIComponent(sid)}&limit=${Number(args.limit) || 12}`);
    const typed = screens.map((s) => ({ ...s, ext: s.ext || EXTS.find((e) => s.file?.toLowerCase().endsWith(`.${e}`)) }));
    const data = { kind: "screens", base, session: sid, screens: typed };
    if (!screens.length) return text("This session has no screenshots yet.", data);
    return text(screens.map((s, i) => [
      `${i + 1}. ${s.id}  ${s.w}×${s.h}  ${when(Date.parse(s.at))}${s.settled ? "" : " (this turn)"}`,
      `   ${s.page || s.file || s.tool}`,
      s.said ? `   you said: ${s.said.replace(/\s+/g, " ").slice(0, 120)}` : null,
    ].filter(Boolean).join("\n")).join("\n"), data);
  }
  if (name === "point") {
    const { pointer: p, url } = await call(base, "POST", "/api/pointers", {
      session: sid, screen: args.screen || "latest", say: args.say,
      at: { x: args.x, y: args.y, w: args.w || 0, h: args.h || 0, unit: args.unit || "px" },
    });
    const what = p.box.w || p.box.h ? "an area" : "a point";
    return text([
      url,
      "",
      `Give the person this link. It opens screen ${p.screen.hash} (${p.screen.w}×${p.screen.h}, ${p.screen.url || p.screen.file || p.screen.tool}) with ${what} marked at ${Math.round(p.box.x * 100)}% across, ${Math.round(p.box.y * 100)}% down, and your words beside it.`,
      "Use feedback to read their reply, or pointers to see whether they opened the link.",
    ].join("\n"), {
      kind: "pointer", base, session: sid, url,
      pointer: { id: p.id, box: p.box, say: p.say, screen: { hash: p.screen.hash, ext: p.screen.ext, w: p.screen.w, h: p.screen.h, url: p.screen.url, file: p.screen.file, tool: p.screen.tool } },
    });
  }
  if (name === "pointers") {
    const { pointers } = await call(base, "GET", `/api/pointers?session=${encodeURIComponent(sid)}`);
    if (!pointers.length) return text("Nothing pointed at yet.");
    return text(pointers.map((p) => [
      `${base}/p/${p.id}  ${when(p.at)}  ${p.seenAt ? `opened ${when(p.seenAt)}` : "not opened yet"}`,
      `   you said: ${p.say}`,
      ...p.replies.map((r) => `   they replied ${when(r.at)}: ${r.text}`),
    ].join("\n")).join("\n"));
  }
  throw new Error(`no tool ${name}`);
}

/** This process's own conversation and harness, from what the host put in its environment. */
function own(env = process.env) {
  const host = configuredHost || (env.CODEX_THREAD_ID ? "codex" : env.CLAUDE_CODE_SESSION_ID ? "claude" : "");
  let session = null;
  try { session = callerSession(undefined, env, host); } catch {}
  return { host, session };
}

/** Resource URIs the host subscribed to. */
export const subscribed = new Set();

async function readNotes() {
  const { session } = own();
  if (!session) return [];
  const base = await ensure();
  return (await call(base, "GET", `/api/session-notes?session=${encodeURIComponent(session)}`)).notes;
}

/** The answer to one JSON-RPC request (an object to send), or undefined for a notification. */
export async function answer(m, tools = run, notes = readNotes) {
  if (!m || m.id === undefined) return undefined;
  try {
    if (m.method === "initialize") {
      return { id: m.id, result: {
        protocolVersion: m.params?.protocolVersion || "2025-06-18",
        // claude/channel: Claude Code, when started with this server as a channel, puts each
        // pushed note into the conversation. Every other host ignores it.
        capabilities: { tools: {}, resources: { subscribe: true }, experimental: { "claude/channel": {} } },
        serverInfo: { name: "scout-studio", version: VERSION },
        instructions: INSTRUCTIONS,
      } };
    }
    if (m.method === "ping") return { id: m.id, result: {} };
    if (m.method === "tools/list") return { id: m.id, result: { tools: TOOLS } };
    if (m.method === "resources/list") return { id: m.id, result: { resources: RESOURCES } };
    if (m.method === "resources/templates/list") return { id: m.id, result: { resourceTemplates: [] } };
    if (m.method === "resources/subscribe" || m.method === "resources/unsubscribe") {
      const uri = m.params?.uri;
      if (uri !== NOTES_URI) return { id: m.id, error: { code: -32002, message: `no resource ${uri} to subscribe to` } };
      if (m.method === "resources/subscribe") subscribed.add(uri); else subscribed.delete(uri);
      return { id: m.id, result: {} };
    }
    if (m.method === "resources/read") {
      if (m.params?.uri === NOTES_URI) {
        return { id: m.id, result: { contents: [{ uri: NOTES_URI, mimeType: "application/json", text: JSON.stringify(await notes()) }] } };
      }
      if (m.params?.uri !== VIEW_URI) return { id: m.id, error: { code: -32002, message: `no resource ${m.params?.uri}` } };
      return { id: m.id, result: { contents: [{ uri: VIEW_URI, mimeType: VIEW_MIME, text: VIEW_HTML, _meta: { ui: { prefersBorder: true } } }] } };
    }
    if (m.method === "tools/call") {
      try {
        return { id: m.id, result: await tools(m.params?.name, m.params?.arguments) };
      } catch (e) {
        return { id: m.id, result: { content: [{ type: "text", text: String(e.message || e) }], isError: true } };
      }
    }
    return { id: m.id, error: { code: -32601, message: `no method ${m.method}` } };
  } catch (e) {
    return { id: m.id, error: { code: -32603, message: String(e.message || e) } };
  }
}

const out = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

/**
 * The MCP notifications for one note that arrived for this session: a Claude Code channel event
 * (Claude Code only), and a resource update when the host subscribed to the notes resource.
 */
export function notificationsFor(note, { host, subs = subscribed }) {
  const msgs = [];
  if (host === "claude") {
    const meta = { note_id: note.id, kind: note.kind || "screen" };
    if (note.study) meta.study = note.study;
    msgs.push({ method: "notifications/claude/channel", params: { content: note.text, meta } });
  }
  if (subs.has(NOTES_URI)) msgs.push({ method: "notifications/resources/updated", params: { uri: NOTES_URI } });
  return msgs;
}

/** Read an event stream; calls onEvent(name, data) for each event. Resolves when it ends. */
export async function readEvents(body, onEvent) {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let name = "message", data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (data) { try { onEvent(name, JSON.parse(data)); } catch {} }
    }
  }
}

/**
 * Hold the running Scout Studio's event stream for this session open, and turn each new note into
 * MCP notifications. Doesn't start a Studio: with none running, no note can arrive. Reconnects.
 */
export function listen({ session, host, send = out, find = running, stop = { stopped: false } }) {
  if (!session) return stop;
  let wait = 2e3;
  const loop = async () => {
    while (!stop.stopped) {
      try {
        const port = await find();
        if (port) {
          const res = await fetch(`http://localhost:${port}/api/session-events?session=${encodeURIComponent(session)}&host=${encodeURIComponent(host || "")}`);
          if (res.ok && res.body) {
            wait = 2e3;
            await readEvents(res.body, (name, data) => {
              if (name === "note") for (const msg of notificationsFor(data, { host })) send(msg);
            });
          }
        }
      } catch {}
      if (stop.stopped) break;
      await new Promise((r) => setTimeout(r, wait).unref?.());
      wait = Math.min(60e3, wait * 2);
    }
  };
  loop();
  return stop;
}

export function serveMcp() {
  const rl = readline.createInterface({ input: process.stdin });
  let listening = false, pending = 0, closed = false;
  const stop = { stopped: false };
  const done = () => { if (closed && !pending) process.exit(0); };
  // the host closed stdin: it is gone, so the open event stream mustn't keep this process alive
  rl.on("close", () => { closed = true; stop.stopped = true; done(); });
  rl.on("line", async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m?.method === "notifications/initialized" && !listening) {
      listening = true;
      listen({ ...own(), stop });
    }
    pending++;
    try {
      const reply = await answer(m);
      if (reply) out(reply);
    } finally { pending--; done(); }
  });
}
