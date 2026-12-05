// Live notes for one session. Each Studio MCP process (one per conversation) holds
// GET /api/session-events?session=<id>&host=<harness> open. When a note for that session
// arrives, the server writes it here, and the MCP process pushes it into the conversation:
// a Claude Code channel event, or a resource update for hosts that subscribe to resources.
//
// Delivery through Scout stays the guaranteed path; this only makes the note arrive sooner.
const subs = new Map(); // session -> Set of { res, host }

/** GET /api/session-events: an event stream of this session's new notes. */
export function sessionEvents(req, res, session, host) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
  res.write("retry: 5000\n\n");
  const sub = { res, host: /^[a-z][a-z0-9-]{0,39}$/.test(host || "") ? host : "" };
  if (!subs.has(session)) subs.set(session, new Set());
  subs.get(session).add(sub);
  const keepalive = setInterval(() => res.write(": keepalive\n\n"), 20e3);
  keepalive.unref?.();
  req.on("close", () => {
    clearInterval(keepalive);
    const set = subs.get(session);
    set?.delete(sub);
    if (set && !set.size) subs.delete(session);
  });
}

/** The harnesses listening live for this session right now. */
export function listening(session) {
  return [...(subs.get(session) || [])].map((s) => s.host);
}

/** A Claude Code process is listening, so a channel event can carry the note. */
export const channelLive = (session) => listening(session).includes("claude");

/** Send one event to every listener of this session. Returns how many got it. */
export function publish(session, event, data) {
  const set = subs.get(session);
  if (!set?.size) return 0;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  let n = 0;
  for (const s of set) { try { s.res.write(frame); n++; } catch {} }
  return n;
}
