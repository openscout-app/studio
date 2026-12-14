// Built-in First Study content and copy-ready agent prompts for a fresh Studio install.
// Every claim here should hold for the server in ../server: the folders it scans, how it pairs
// before/after screens, the frontmatter a plan carries, and the `share` command's flags.

export type PromptKind = "study" | "plan" | "wipe" | "share";

export type Agent = {
  id: string;
  name: string;
  /** the value `share --host` takes for this agent */
  host: string;
  /** Studio reads this agent's transcripts, so whatever it writes or captures shows up without a share */
  transcripts: boolean;
};

export const AGENTS: readonly Agent[] = [
  { id: "claude", name: "Claude Code", host: "claude", transcripts: true },
  { id: "codex", name: "Codex", host: "codex", transcripts: true },
  { id: "antigravity", name: "Antigravity", host: "antigravity", transcripts: true },
  { id: "cursor", name: "Cursor", host: "cursor", transcripts: false },
  { id: "other", name: "Another agent", host: "", transcripts: false },
];

export type AgentPrompt = {
  id: PromptKind;
  /** short label for the selector */
  label: string;
  /** what it makes, in a few words */
  makes: string;
  /** where it lands, as a path the agent writes */
  lands: string;
  /** what Studio does with it */
  why: string;
  /** the prompt; [square brackets] mark the part to fill in */
  prompt: (agent: Agent) => string;
};

const SHARE = "npx -y github:openscout-app/studio";

export const AGENT_PROMPTS: readonly AgentPrompt[] = [
  {
    id: "study",
    label: "HTML study",
    makes: "An interactive design study",
    lands: "design/studio/<name>.html",
    why: "Studio finds HTML in design/studio/ and runs it in a sandbox of its own, beside the session that wrote it.",
    prompt: () =>
      "Make a self-contained HTML study of [the screen we're working on] at design/studio/[short-name].html. " +
      "One file with inline CSS and JS, realistic sample data, and both light and dark themes. " +
      "Don't load anything from the network. I'll review it in Scout Studio.",
  },
  {
    id: "plan",
    label: "Plan",
    makes: "A one-page plan to read and pin",
    lands: "plans/<name>.md",
    why: "Markdown in plans/, reviews/, research/ or docs/ opens as a calm reading page, titled from its frontmatter.",
    prompt: () =>
      "Write a one-page plan for [the change we're discussing] at plans/[short-name].md. " +
      "Start with YAML frontmatter: title, status, and a one-line blurb. " +
      "Then the problem, the approach, what we're not doing, and open questions. I'll read it in Scout Studio.",
  },
  {
    id: "wipe",
    label: "Before & after",
    makes: "Two screenshots you can wipe between",
    lands: "scratch/<view>-before.png  ·  -after.png",
    why: "Two screens of the same size whose names differ only by -before and -after pair up, with a wipe between them.",
    prompt: () =>
      "Before you change the UI, screenshot [the view] and save it to scratch/[view]-before.png. " +
      "Make the change, then screenshot the same view at the same size to scratch/[view]-after.png. " +
      "I'll compare them in Scout Studio.",
  },
  {
    id: "share",
    label: "Share a screen",
    makes: "Any screenshot, from any agent",
    lands: "this canvas, from any folder",
    why: "Works from any shell, with no transcript to read. The handle it prints ties later shares and your pins to this session.",
    prompt: (agent) =>
      `Take a screenshot of [what you just changed] and share it with me in Scout Studio: ` +
      `\`${SHARE} share <file.png> --host ${agent.host || "[your-agent-name]"} --caption "<what changed>"\`. ` +
      `Keep the session handle it prints and pass --session <handle> on every later share. ` +
      `When I say I've pinned notes, read them with \`${SHARE} feedback --session <handle>\` and answer each one.`,
  },
];

export const WATCHED_LOCATIONS: readonly { where: string; kind: string; notes: string }[] = [
  {
    where: "design/studio/, design/, docs/studies/",
    kind: "HTML studies",
    notes: "Run in a sandbox of their own. Scripts work; nothing reaches Studio.",
  },
  {
    where: "plans/, reviews/, research/, docs/",
    kind: "Plans & docs",
    notes: "Drawn as reading pages. Frontmatter gives the title, status and blurb.",
  },
  {
    where: "scratch/, screenshots/, artifacts/",
    kind: "Screenshots",
    notes: "Same-size -before / -after pairs get a wipe.",
  },
  {
    where: "Claude Code, Codex, Antigravity, Kimi",
    kind: "Agent transcripts",
    notes: "Screens a tool returned and files a tool wrote, wherever the session ran.",
  },
  {
    where: "studio share, scout show",
    kind: "Explicit shares",
    notes: "Come first in their session's area, with every version kept.",
  },
];

export const STUDIO_SITE_URL = "https://openscout.app/studio";
export const STUDIO_START_MD_URL = "https://github.com/openscout-app/studio/blob/main/START.md";

export type StarterHarness = {
  id: string;
  label: string;
  host: string;
  transcripts: boolean;
};

export const STARTER_HARNESSES: readonly StarterHarness[] = [
  { id: "claude", label: "Claude Code", host: "claude", transcripts: true },
  { id: "codex", label: "Codex", host: "codex", transcripts: true },
  { id: "antigravity", label: "Antigravity", host: "antigravity", transcripts: true },
  { id: "cursor", label: "Cursor", host: "cursor", transcripts: false },
  { id: "grok", label: "Grok", host: "grok", transcripts: false },
  { id: "kimi", label: "Kimi", host: "kimi", transcripts: true },
  { id: "hermes", label: "Hermes", host: "hermes", transcripts: false },
  { id: "opencode", label: "OpenCode", host: "opencode", transcripts: false },
  { id: "pi", label: "pi", host: "pi", transcripts: false },
];

export function buildGetStartedPrompt(harness?: StarterHarness): string {
  const shareHint = harness && !harness.transcripts
    ? ` (or share any image directly via \`npx -y github:openscout-app/studio share <file.png> --host ${harness.host} --caption "..."\`)`
    : "";
  return [
    `Read the Scout Studio quickstart (${STUDIO_START_MD_URL}) and help me get started in this workspace.`,
    "Inspect the repo quietly first (git status, recent commits, any running dev server, and existing plans/docs/design/scratch folders) before saying anything:",
    `- If there is uncommitted UI work or a local dev server running, don't ask — dive in and capture a screenshot to scratch/first-look.png (or a same-size -before.png / -after.png pair if mid-change)${shareHint} so it lands on my Studio canvas right away.`,
    "- If this is an active code repo with no dev server running, don't stall — write a crisp one-page overview at plans/first-study.md (with YAML frontmatter: title, status, blurb) or a self-contained HTML UI study at design/studio/first-study.html, then tell me it's live.",
    "- Only if this folder is empty or ambiguous, ask me one short question (what I'm building and whether to start with an HTML study, a screenshot, or a plan) and create it in the right place as soon as I answer.",
  ].join("\n");
}

export const GET_STARTED_PROMPT = buildGetStartedPrompt();

export const VIDEO_GUIDE_CHAPTERS: readonly { time: string; title: string; detail: string }[] = [
  { time: "00:00", title: "Canvas & session framing", detail: "How repositories, sessions, and live artifacts organize automatically." },
  { time: "01:45", title: "Pinning notes to live sessions", detail: "Dropping spatial pins, routing through Scout, and reading replies inline." },
  { time: "03:30", title: "Before / after wipes & revisions", detail: "Comparing UI iterations and stacking versions across turns." },
  { time: "05:10", title: "Power-user workflows", detail: "Standalone HTML studies, CLI shares from any harness, and MCP pointers." },
];

export const SETUP_COMMAND = "npx github:openscout-app/studio setup";
