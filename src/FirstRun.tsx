// First-run landing page and built-in First Study reader, shown when Studio finds no local artifacts yet.
import { Fragment, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { HarnessGlyph, harnessTint } from "./Harness";
import {
  AGENTS,
  AGENT_PROMPTS,
  buildGetStartedPrompt,
  SETUP_COMMAND,
  STARTER_HARNESSES,
  STUDIO_SITE_URL,
  STUDIO_START_MD_URL,
  VIDEO_GUIDE_CHAPTERS,
  WATCHED_LOCATIONS,
  type Agent,
  type PromptKind,
} from "./first-study";

const tilde = (p?: string) => (p ? p.replace(/^\/(?:Users|home)\/[^/]+/, "~") : null);
const AGENT_KEY = "studio.firstRun.agent";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // http://localhost without clipboard permission: fall back to a hidden selection
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      return document.execCommand("copy");
    } finally {
      document.body.removeChild(ta);
    }
  }
}

function CopyButton({ text, label = "Copy", variant = "quiet" }: { text: string; label?: string; variant?: "quiet" | "solid" }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const onCopy = async () => {
    if (await copyText(text)) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    }
  };
  return (
    <button type="button" className={`fr-copy fr-copy--${variant}${copied ? " copied" : ""}`} onClick={() => void onCopy()}>
      <span className="fr-copy-icon" aria-hidden="true">{copied ? "✓" : "⧉"}</span>
      <span>{copied ? "Copied" : label}</span>
      <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : ""}</span>
    </button>
  );
}

/** A prompt with [fill-in] parts marked and `commands` set in mono. */
function PromptText({ text }: { text: string }) {
  const parts = text.split(/(\[[^\]]+\]|`[^`]+`)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("[") && part.endsWith("]") ? (
          <mark key={i} className="fr-fill">{part.slice(1, -1)}</mark>
        ) : part.startsWith("`") && part.endsWith("`") ? (
          <code key={i} className="fr-cmd">{part.slice(1, -1)}</code>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function useAgent(): [Agent, (id: string) => void] {
  const [id, setId] = useState(() => {
    try {
      return localStorage.getItem(AGENT_KEY) || "claude";
    } catch {
      return "claude";
    }
  });
  const choose = (next: string) => {
    setId(next);
    try {
      localStorage.setItem(AGENT_KEY, next);
    } catch {}
  };
  return [AGENTS.find((a) => a.id === id) ?? AGENTS[0], choose];
}

/** Arrow keys move between options in a radio-style group, as the WAI pattern expects. */
function arrowNav(e: ReactKeyboardEvent<HTMLElement>) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
  const next = items[(at + step + items.length) % items.length];
  next.focus();
  next.click();
}

export function PromptComposer({
  kind,
  onKind,
  idPrefix = "fr",
}: {
  kind: PromptKind;
  onKind: (k: PromptKind) => void;
  idPrefix?: string;
}) {
  const [agent, setAgent] = useAgent();
  const item = AGENT_PROMPTS.find((p) => p.id === kind) ?? AGENT_PROMPTS[0];
  const text = item.prompt(agent);
  const plain = text.replace(/`/g, "");
  const panelId = `${idPrefix}-prompt-panel`;

  return (
    <div className="fr-composer">
      <div className="fr-composer-row">
        <span className="fr-step">What to make</span>
        <div className="fr-kinds" role="tablist" aria-label="What to make" onKeyDown={arrowNav}>
          {AGENT_PROMPTS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === kind}
              aria-controls={panelId}
              tabIndex={p.id === kind ? 0 : -1}
              className="fr-kind"
              onClick={() => onKind(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="fr-composer-row">
        <span className="fr-step">Your agent</span>
        <div className="fr-agents" role="radiogroup" aria-label="Your agent" onKeyDown={arrowNav}>
          {AGENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={a.id === agent.id}
              tabIndex={a.id === agent.id ? 0 : -1}
              className="fr-agent"
              onClick={() => setAgent(a.id)}
            >
              {a.name}
            </button>
          ))}
        </div>
      </div>

      <div className="fr-prompt" id={panelId} role="tabpanel" aria-label={`${item.label} prompt for ${agent.name}`}>
        <div className="fr-prompt-head">
          <span className="fr-prompt-say">Say to {agent.id === "other" ? "your agent" : agent.name}</span>
          <CopyButton text={plain} label="Copy prompt" variant="solid" />
        </div>
        <p className="fr-prompt-text" key={`${kind}:${agent.id}`}>
          <PromptText text={text} />
        </p>
        <div className="fr-prompt-foot">
          <span className="fr-lands">
            <span className="fr-lands-label">Lands at</span>
            <code>{item.lands}</code>
          </span>
          <span className="fr-why">{item.why}</span>
        </div>
      </div>
      <p className="fr-hint">
        {agent.transcripts ? (
          <>Studio reads {agent.name}'s transcripts, so what it writes or captures shows up wherever the session runs. Fill in the <mark className="fr-fill">highlighted</mark> parts first.</>
        ) : (
          <>Studio can't read {agent.id === "other" ? "every agent's" : `${agent.name}'s`} transcripts, so it looks in the folder it started in and the repositories beside it. For a screenshot from anywhere, use <button type="button" className="fr-link" onClick={() => onKind("share")}>Share a screen</button>.</>
        )}
      </p>
    </div>
  );
}

type Pin = { x: number; y: number; n: number };

/** The First Study as the frame's one card. Click the cover to drop a pin, the way you would on a real screen. */
function FirstStudyCard({ onOpen }: { onOpen: () => void }) {
  const [pins, setPins] = useState<Pin[]>([]);
  const count = useRef(0);
  const drop = (x: number, y: number) => {
    count.current += 1;
    setPins((prev) => [...prev, { x, y, n: count.current }].slice(-3));
  };
  const onClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    // a click with no pointer (assistive tech, el.click()) pins near the middle
    if (e.detail === 0) return drop(45 + Math.random() * 20, 45 + Math.random() * 15);
    const r = e.currentTarget.getBoundingClientRect();
    drop(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
  };
  const last = pins[pins.length - 1];

  return (
    <article className="fr-card">
      <div
        className="fr-cover"
        role="button"
        tabIndex={0}
        aria-label="Drop a pin on the First Study cover"
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            drop(50 + (Math.random() - 0.5) * 30, 55 + (Math.random() - 0.5) * 20);
          }
        }}
      >
        <div className="fr-cover-page" aria-hidden="true">
          <span className="fr-cover-kicker">First Study</span>
          <span className="fr-cover-title">How Studio works</span>
          <ol className="fr-cover-steps">
            <li><b>1</b>Keep designs, docs, and specs in one place</li>
            <li><b>2</b>Pin feedback right on the screen</li>
            <li><b>3</b>Get replies back from the session</li>
          </ol>
        </div>
        {pins.map((p) => (
          <span key={p.n} className="fr-pin" style={{ left: `${p.x}%`, top: `${p.y}%` }} aria-hidden="true">{p.n}</span>
        ))}
        {last && (
          <span
            className={`fr-pin-note${last.x > 42 ? " left" : ""}${last.y > 60 ? " up" : ""}`}
            style={{ left: `${last.x}%`, top: `${last.y}%` }}
            role="status"
          >
            Pinned. On a real screen, Scout carries this note to the session that made it, and its answer shows here.
          </span>
        )}
      </div>
      <button type="button" className="fr-card-foot" onClick={onOpen}>
        <span className="fr-card-title">How Studio works</span>
        <span className="fr-card-meta">
          Guide · 3 min
          <span className="fr-card-open">Read →</span>
        </span>
      </button>
    </article>
  );
}

export function FirstRun({
  onOpenFirstStudy,
}: {
  launchCwd?: string;
  detectedHarnesses?: string[];
  scoutUp: boolean;
  onOpenFirstStudy: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string>("claude");
  const activeHarness = STARTER_HARNESSES.find((h) => h.id === selectedId) ?? STARTER_HARNESSES[0];
  const promptText = buildGetStartedPrompt(activeHarness);

  return (
    <div className="fr">
      <div className="fr-grid">
        <section className="fr-stage" aria-label="First study">
          <FirstStudyCard onOpen={onOpenFirstStudy} />
        </section>

        <section className="fr-intro" aria-labelledby="fr-title">
          <h1 id="fr-title" className="fr-title">
            Collaborate on designs,
            <span> docs, and specs.</span>
          </h1>
          <p className="fr-lede">
            Keep everything easy to find, review it cleanly, and pin notes right on the spot.
          </p>

          <div className="fr-prompt" role="region" aria-label="Get your agent started">
            <div className="fr-prompt-head">
              <div className="fr-prompt-meta">
                <span className="fr-prompt-say">Get your agent started</span>
                <span className="fr-prompt-desc">
                  Paste into {activeHarness.label} — it checks your repo and creates your first study.
                </span>
              </div>
              <CopyButton text={promptText} label="Copy prompt" variant="solid" />
            </div>

            <div className="fr-coins" role="radiogroup" aria-label="Choose your coding agent" onKeyDown={arrowNav}>
              {STARTER_HARNESSES.map((item) => {
                const active = item.id === activeHarness.id;
                const tint = harnessTint(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={item.label}
                    title={item.label}
                    tabIndex={active ? 0 : -1}
                    className={`fr-coin${active ? " active" : ""}`}
                    style={tint ? { ["--coin-tint" as string]: tint } : undefined}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <HarnessGlyph harness={item.id} size={17} />
                  </button>
                );
              })}
            </div>

            <details className="fr-prompt-peek">
              <summary>Preview prompt</summary>
              <pre>{promptText}</pre>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
}

export function FirstStudyDocument({ launchCwd }: { launchCwd?: string }) {
  const [kind, setKind] = useState<PromptKind>("study");
  const where = tilde(launchCwd);
  return (
    <article className="fs-doc">
      <header className="fs-head">
        <p className="fs-meta">
          <span className="fr-badge">First Study</span>
          <span>Built in</span>
          <span>3 min read</span>
        </p>
        <h1>How Studio works</h1>
        <p className="fs-lede">
          Studio is a local canvas and reading room for what your coding agents make. Screenshots, HTML
          studies and plans arrive on their own, grouped by repository and session. You answer by pinning a
          note on the exact spot, and Scout carries it to the session that made the thing.
        </p>
      </header>

      <section className="fs-section" aria-labelledby="fs-loop">
        <h2 id="fs-loop">The loop</h2>
        <ol className="fs-loop">
          <li>
            <span className="fs-num">1</span>
            <strong>An agent makes something.</strong>
            <span>A screenshot it took, a study it wrote to <code>design/studio/</code>, a plan in <code>plans/</code>. Each lands in its session's area, newest first.</span>
          </li>
          <li>
            <span className="fs-num">2</span>
            <strong>You pin a note on it.</strong>
            <span>Open a screen full size and click the spot. When the session took the same view earlier, a wipe lays the before over the after.</span>
          </li>
          <li>
            <span className="fs-num">3</span>
            <strong>The session answers.</strong>
            <span>With Scout's runtime running, the note goes into that live session, and its reply shows beside your pin as a thread.</span>
          </li>
        </ol>
      </section>

      <section className="fs-section" aria-labelledby="fs-tell">
        <h2 id="fs-tell">Tell your agent</h2>
        <p>
          You don't need to learn where things go. Pick what you want and the agent you use, copy the prompt,
          and paste it into the session. It names the folder, so the result lands on your canvas.
        </p>
        <PromptComposer kind={kind} onKind={setKind} idPrefix="fs" />
      </section>

      <section className="fs-section" aria-labelledby="fs-where">
        <h2 id="fs-where">Where Studio looks</h2>
        <p>
          Studio reads agent transcripts, and scans the repository it started in{where ? <> (<code>{where}</code>)</> : null} and
          the repositories beside it. Anything recent in these places shows up live:
        </p>
        <dl className="fs-where">
          {WATCHED_LOCATIONS.map((row) => (
            <div key={row.kind} className="fs-where-row">
              <dt>{row.kind}</dt>
              <dd>
                <code>{row.where}</code>
                <span>{row.notes}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="fs-section" aria-labelledby="fs-video">
        <h2 id="fs-video">Power-user video guide</h2>
        <p>
          A full walkthrough covering live pinning, before/after wipes, standalone HTML studies, and
          multi-harness workflows will live right here.
        </p>
        <div className="fs-video-placeholder" aria-label="Video guide placeholder">
          <div className="fs-video-stage">
            <span className="fs-video-play" aria-hidden="true">▶</span>
            <span className="fs-video-label">Walkthrough video · Coming soon</span>
            <span className="fs-video-duration">~7 min · Power-user guide</span>
          </div>
          <ol className="fs-video-chapters">
            {VIDEO_GUIDE_CHAPTERS.map((ch) => (
              <li key={ch.time}>
                <code>{ch.time}</code>
                <div>
                  <strong>{ch.title}</strong>
                  <span>{ch.detail}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="fs-section" aria-labelledby="fs-runtime">
        <h2 id="fs-runtime">Pins that reach the session</h2>
        <p>
          The canvas works on its own. Delivering a note into a live Claude Code or Codex session takes Scout's
          local runtime, and setup registers Studio's tools with every agent it finds on this Mac:
        </p>
        <div className="fs-command">
          <code>{SETUP_COMMAND}</code>
          <CopyButton text={SETUP_COMMAND} />
        </div>
        <p className="fs-aside">
          This study steps aside as soon as your first screen or page arrives.
        </p>
      </section>
    </article>
  );
}

export function FirstStudyModal({ launchCwd, onClose }: { launchCwd?: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="reader" role="dialog" aria-modal="true" aria-label="First Study: How Studio works">
      <div className="reader-bar">
        <button type="button" className="s-ds-btn s-ds-btn--secondary" onClick={onClose} autoFocus>Close</button>
        <span className="title">How Studio works</span>
        <span className="surface-prov-badge" data-provenance="workspace">First Study</span>
        <span className="where">Built in · Esc to close</span>
      </div>
      <div className="reader-body">
        <div className="fs-scroll">
          <FirstStudyDocument launchCwd={launchCwd} />
        </div>
      </div>
    </div>
  );
}
