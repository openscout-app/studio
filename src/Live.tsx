import { useEffect, useMemo, useRef, useState } from "react";
import { ago, api, img, type Beat, type Present } from "./api";

/**
 * /live/<id>: a session presenting the work it drives. The newest beat fills the page, with its
 * screen and the spot marked when it has one; the beats run down the side. Picking an older beat
 * holds it until "Follow" goes back to the newest. A reply on a beat goes to the session as a note.
 */
export function Live({ id }: { id: string }) {
  const [p, setP] = useState<Present | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    let stop = false, timer = 0;
    const poll = () => api.present(id).then(
      ({ present }) => { if (stop) return; setP(present); setError(null); if (!present.endedAt) timer = window.setTimeout(poll, 2e3); },
      (e) => { if (stop) return; setError(String(e.message || e)); },
    );
    let es: EventSource | null = null;
    if (typeof EventSource === "function") {
      es = new EventSource(`/api/presents/${id}/events`);
      es.addEventListener("present", (e) => { if (!stop) { setP(JSON.parse((e as MessageEvent).data)); setError(null); } });
      es.onerror = () => { if (!stop && !timer) timer = window.setTimeout(poll, 2e3); };
    } else poll();
    return () => { stop = true; es?.close(); clearTimeout(timer); };
  }, [id]);

  const beats = p?.beats || [];
  const beat: Beat | undefined = (held && beats.find((b) => b.id === held)) || beats.at(-1);
  const following = !held || held === beats.at(-1)?.id;
  const replies = useMemo(() => (p?.replies || []).filter((r) => r.beat === beat?.id), [p, beat?.id]);

  // the newest beat stays in view while following
  useEffect(() => {
    if (following) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
  }, [beats.length, following]);

  if (error && !p) return <div className="live-empty">{error === "no such presentation" ? "That link is to a presentation this Scout Studio doesn't have. It may come from another host." : error}</div>;
  if (!p) return <div className="live-empty">Opening…</div>;

  const box = beat?.box;
  const area = !!box && box.w > 0 && box.h > 0;
  const send = async () => {
    if (!beat?.screen || !draft.trim()) return;
    setSending(true);
    try {
      await api.add({
        session: p.session, project: "", cwd: p.cwd, screen: beat.screen,
        x: box ? box.x + box.w / 2 : 0.5, y: box ? box.y + box.h / 2 : 0.5,
        text: draft, re: p.id, reSay: beat.say, reBeat: beat.id,
      });
      setDraft("");
    } finally { setSending(false); }
  };

  return (
    <div className="live">
      <header className="live-bar">
        <span className={`live-state${p.endedAt ? " ended" : ""}`}>{p.endedAt ? "Ended" : "Live"}</span>
        <span className="title">{p.title}</span>
        <span className="where">{p.cwd}</span>
        {!following && <button className="s-ds-btn" onClick={() => setHeld(null)}>Follow</button>}
      </header>
      <section className="live-main">
        {beat?.screen ? (
          <figure className="live-shot">
            <div className="live-frame" style={{ aspectRatio: `${beat.screen.w} / ${beat.screen.h}` }}>
              <img src={img(beat.screen)} alt={beat.screen.url || beat.screen.file || "screen"} />
              {box && area && <span className="pointer-area" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }} />}
              {box && !area && <span className="pointer" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%` }} />}
            </div>
            <figcaption>{beat.say}</figcaption>
          </figure>
        ) : (
          <div className="live-words">{beat ? beat.say : "Waiting for the first beat."}</div>
        )}
      </section>
      <aside className="side live-side">
        <h3>Beats</h3>
        <ol className="live-beats" ref={list}>
          {beats.map((b, i) => (
            <li key={b.id} aria-current={b.id === beat?.id}>
              <button onClick={() => setHeld(i === beats.length - 1 ? null : b.id)}>
                <span className="n">{i + 1}</span>
                <span className="say">{b.say}</span>
                <span className="at">{ago(b.at)}</span>
              </button>
            </li>
          ))}
        </ol>
        {p.endedAt && <div className="live-result"><h3>Result</h3><p>{p.result || "Done."}</p></div>}
        {beat?.screen && (
          <div className="live-reply">
            {replies.map((r) => <p key={r.note} className="replied">You replied {ago(r.at)}: {r.text}</p>)}
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Reply on this beat"
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }} />
            <button className="s-ds-btn" disabled={sending || !draft.trim()} onClick={send}>Send to the session</button>
          </div>
        )}
      </aside>
    </div>
  );
}
