// Safe discovery of file-backed screens, agent-written HTML/Markdown documents, and workspace
// visual studies. Every file read from disk is verified with O_NOFOLLOW, nlink === 1, secret-path
// denial, and realpath containment against the session's project root (or Studio's own local
// capture roots), so transcripts cannot point Studio at arbitrary host files.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, IMG } from "./paths.mjs";
import { imageSize } from "./image-size.mjs";
import { deriveSurfaceSubject } from "./runtime.mjs";
import { frontmatter } from "./show-view.mjs";

const MIN_W = 320, MIN_H = 200;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_DOC_BYTES = 8 * 1024 * 1024;
const OPEN_SAFE_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const IMG_EXT = /\.(png|jpe?g|webp|gif)$/i;
const HTML_EXT = /\.html?$/i;
const MD_EXT = /\.(md|markdown|mdx)$/i;
const BOILERPLATE_MD = /^(readme|agents|claude|gemini|skill|changelog|contributing|license|code_of_conduct|security|todo)\.md$/i;
const DOC_NAME_HINT = /(?:plan|review|design|spec|brief|audit|roadmap|proposal|one[-_]?pager|dossier|study|notes|architecture|walkthrough|report)/i;
const DOC_DIR_HINT = /(?:^|\/)(?:plans|reviews|research|docs|artifacts|design|studies|notes|specs)(?:\/|$)/i;
const BUILD_DIR_RE = /(?:^|\/)(?:node_modules|\.git|dist|build|\.next|out|coverage|vendor|\.turbo|\.vercel|\.cache)(?:\/|$)/;
const FORBIDDEN_REL_SEGMENT_RE = /^(\.env[^/]*|\.git|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.config|\.codex|\.claude|\.gemini|\.kimi-code|\.openscout|\.scout|keys?|keychains?|\.credentials|\.secrets|\.docker|credentials?|secrets?|sessions|transcripts|\.local|\.opencode|\.pi|\.grok|node_modules)$/i;
const FORBIDDEN_NAME_TOKEN_RE = /(?:^|[._-])(?:credentials?|secrets?|tokens?)(?:[._-]|$)/i;
const FORBIDDEN_EXT_RE = /\.(?:pem|key|p12|pfx|keystore)$/i;
const FORBIDDEN_EXACT_FILE_RE = /^(?:\.env(?:\..+)?|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|id_dsa(?:\..+)?|id_ecdsa(?:\..+)?|authorized_keys|known_hosts|\.npmrc|\.netrc|\.pypirc)$/i;
const SHELL_CAPTURE_RE = /\b(?:scout\s+browser\s+screenshot|agent-browser\s+screenshot|playwright\s+screenshot|screencapture|action\s+(?:.*\s+)?capture)\b/i;
const SCREENSHOT_TOOL_RE = /(?:screenshot|screencapture|capture_screen|save_screen)/i;

const FORBIDDEN_EXACT = new Set([
  "/",
  "/Users",
  "/home",
  "/etc",
  "/private/etc",
  "/var",
  "/private/var",
  "/System",
  "/Library",
]);

function safeRealpath(p) {
  if (!p || typeof p !== "string") return null;
  try { return fs.realpathSync(p); } catch { return null; }
}

function isForbiddenFilename(filePath) {
  const base = path.basename(String(filePath || ""));
  if (!base) return true;
  return (
    FORBIDDEN_EXACT_FILE_RE.test(base) ||
    FORBIDDEN_EXT_RE.test(base) ||
    FORBIDDEN_NAME_TOKEN_RE.test(base)
  );
}

/** True when any relative path segment or the filename matches `assertShowPath` secret rules. */
function isSecretRelativePath(relPath) {
  const normalized = String(relPath || "").split(path.sep).filter(Boolean);
  if (!normalized.length) return true;
  if (normalized.some((seg) => seg === ".." || FORBIDDEN_REL_SEGMENT_RE.test(seg))) return true;
  return isForbiddenFilename(normalized[normalized.length - 1]);
}

/**
 * Verify that `candidateResolved` sits inside one of `allowedRoots`, has zero symlinked directory
 * or leaf segments beneath that root (`lstatSync`), and passes `assertShowPath`-aligned secret
 * segment/filename checks on both lexical and resolved relative paths.
 */
function verifyContainedNonSymlink(candidateResolved, allowedRoots) {
  if (!candidateResolved || isForbiddenFilename(candidateResolved)) return null;
  const rootSet = new Set(allowedRoots);

  // Walk upward to find the ancestor directory that corresponds to an `allowedRoot`
  let anc = path.dirname(candidateResolved);
  const relSegments = [path.basename(candidateResolved)];
  let matchedRoot = null;
  while (true) {
    const ancReal = safeRealpath(anc);
    if (ancReal && rootSet.has(ancReal)) {
      try {
        if (fs.lstatSync(anc).isSymbolicLink()) return null;
      } catch {
        return null;
      }
      matchedRoot = ancReal;
      break;
    }
    const parent = path.dirname(anc);
    if (parent === anc) break;
    relSegments.unshift(path.basename(anc));
    anc = parent;
  }
  if (!matchedRoot) return null;

  const lexicalRel = relSegments.join(path.sep);
  if (isSecretRelativePath(lexicalRel)) return null;

  // Reject any intermediate symlinked directory segment or symlinked leaf inside `matchedRoot`
  let cursor = matchedRoot;
  for (let i = 0; i < relSegments.length; i++) {
    const seg = relSegments[i];
    if (!seg || seg === "." || seg === "..") return null;
    cursor = path.join(cursor, seg);
    let lst;
    try {
      lst = fs.lstatSync(cursor);
    } catch {
      return null;
    }
    if (lst.isSymbolicLink()) return null;
    if (i < relSegments.length - 1 && !lst.isDirectory()) return null;
  }

  const real = safeRealpath(cursor);
  if (!real || BUILD_DIR_RE.test(real) || !(real === matchedRoot || real.startsWith(matchedRoot + path.sep))) {
    return null;
  }
  const resolvedRel = path.relative(matchedRoot, real);
  if (!resolvedRel || resolvedRel.startsWith("..") || path.isAbsolute(resolvedRel) || isSecretRelativePath(resolvedRel)) {
    return null;
  }
  return { real, allowedRoot: matchedRoot };
}

function readSafeFile(realPath, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(realPath, OPEN_SAFE_FLAGS);
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink > 1 || st.size <= 0 || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    const read = fs.readSync(fd, buf, 0, st.size, 0);
    return { bytes: buf.subarray(0, read), st };
  } catch {
    return null;
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

/** True only when `dir` is a specific project/worktree directory, never $HOME or a broad system root. */
export function isSafeProjectRoot(dir) {
  const real = safeRealpath(dir);
  if (!real || FORBIDDEN_EXACT.has(real)) return false;
  const userHome = safeRealpath(os.homedir()) || os.homedir();
  if (real === userHome) return false;
  for (const broad of ["Desktop", "Downloads", "Documents", "Library", ".ssh", ".aws", ".gnupg"]) {
    if (real === path.join(userHome, broad)) return false;
  }
  const tmp = safeRealpath(os.tmpdir()) || os.tmpdir();
  if (real === tmp) return false;
  if (real.startsWith(tmp + path.sep)) return true;
  if (real.startsWith(userHome + path.sep)) {
    const rel = real.slice(userHome.length + 1).split(path.sep).filter(Boolean);
    return rel.length >= 1 && !rel[0].startsWith(".ssh");
  }
  return real.split(path.sep).filter(Boolean).length >= 3;
}

/** Allowed realpath roots for files referenced by a session. */
export function allowedRootsFor(cwd, extraRoots = []) {
  const roots = new Set();
  for (const candidate of [cwd, ...extraRoots]) {
    if (candidate && isSafeProjectRoot(candidate)) {
      const real = safeRealpath(candidate);
      if (real) roots.add(real);
    }
  }
  const studioReal = safeRealpath(HOME);
  if (studioReal) roots.add(studioReal);
  const openscoutHome = safeRealpath(process.env.OPENSCOUT_HOME || path.join(os.homedir(), ".openscout"));
  if (openscoutHome) {
    for (const sub of ["artifacts", "captures", "shows", ".studio"]) {
      const r = safeRealpath(path.join(openscoutHome, sub));
      if (r) roots.add(r);
    }
  }
  return [...roots];
}

/** Resolves `candidate` (relative to `cwd` if needed) only if non-symlink, non-secret, and realpath-contained. */
export function resolveContainedFile(candidate, cwd, allowedRoots) {
  if (!candidate || typeof candidate !== "string" || !allowedRoots?.length) return null;
  let cleaned = candidate.trim().replace(/^['"`]|['"`]$/g, "");
  if (!cleaned) return null;
  if (cleaned.startsWith("file://")) {
    try { cleaned = decodeURIComponent(new URL(cleaned).pathname); } catch { return null; }
  } else if (cleaned.startsWith("~/")) {
    cleaned = path.join(os.homedir(), cleaned.slice(2));
  }
  const baseCwd = cwd ? (safeRealpath(cwd) || cwd) : null;
  const resolved = path.isAbsolute(cleaned) ? path.resolve(cleaned) : baseCwd ? path.resolve(baseCwd, cleaned) : null;
  if (!resolved) return null;
  return verifyContainedNonSymlink(resolved, allowedRoots)?.real || null;
}

const ingestedImages = new Map(); // `${realPath}:${mtimeMs}:${size}` -> screen record | null

/** Copy/index a local screenshot file into Studio's image store if >= 320x200 and contained. */
export function ingestImageFile(filePath, cwd, allowedRoots, meta = {}) {
  const real = resolveContainedFile(filePath, cwd, allowedRoots);
  if (!real || !IMG_EXT.test(real)) return null;
  const opened = readSafeFile(real, MAX_IMAGE_BYTES);
  if (!opened) return null;
  const { bytes, st } = opened;
  const cacheKey = `${real}:${Math.floor(st.mtimeMs)}:${st.size}`;
  if (ingestedImages.has(cacheKey)) {
    const hit = ingestedImages.get(cacheKey);
    if (!hit) return null;
    const provenance = meta.provenance || hit.provenance || "captured";
    const subject = meta.subject || deriveSurfaceSubject({
      url: meta.url || hit.url,
      sourcePath: real,
      projectRoot: meta.projectRoot || cwd || path.dirname(real),
      kind: "screen",
    });
    return { ...hit, ...meta, provenance, subject, at: meta.at || hit.at };
  }
  const size = imageSize(bytes);
  if (!size || size.w < MIN_W || size.h < MIN_H) {
    ingestedImages.set(cacheKey, null);
    return null;
  }
  const ext = bytes[0] === 0xff ? "jpg" : bytes[0] === 0x89 ? "png" : bytes[0] === 0x47 ? "gif" : "webp";
  const hash = crypto.createHash("sha1").update(bytes.toString("base64")).digest("hex").slice(0, 16);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const dest = path.join(IMG, `${hash}.${ext}`);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(IMG, { recursive: true });
    const tmp = `${dest}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, dest);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const base = {
    hash,
    sha256,
    ext,
    w: size.w,
    h: size.h,
    at: Math.floor(st.mtimeMs),
    file: real,
    url: null,
    provenance: "captured",
    revision: 1,
  };
  ingestedImages.set(cacheKey, base);
  const provenance = meta.provenance || "captured";
  const subject = meta.subject || deriveSurfaceSubject({
    url: meta.url,
    sourcePath: real,
    projectRoot: meta.projectRoot || cwd || path.dirname(real),
    kind: "screen",
  });
  return { ...base, ...meta, provenance, subject, at: meta.at || base.at };
}

// ---- Local Show registry (HTML studies, Markdown plans/reviews, brain artifacts)

const localShows = new Map(); // id -> { show, realPath, allowedRoot }
const captionCache = new Map(); // `${real}:${mtime}:${size}` -> string

function localShowUuid(realPath) {
  const h = crypto.createHash("sha1").update(`studio-local-show:${realPath}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function sniffDocCaption(realPath, view, mtimeMs, size, headBytes) {
  const key = `${realPath}:${Math.floor(mtimeMs)}:${size}`;
  if (captionCache.has(key)) return captionCache.get(key);
  let caption = "";
  try {
    const head = headBytes.subarray(0, Math.min(4096, headBytes.length)).toString("utf8");
    if (view === "html") {
      const m = /<title[^>]*>([^<]+)<\/title>/i.exec(head);
      if (m?.[1]?.trim()) caption = m[1].trim().slice(0, 72);
    } else if (view === "markdown") {
      const { meta, body } = frontmatter(head);
      const h1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
      caption = (meta.title || h1 || "").replace(/[`*_#]/g, "").trim().slice(0, 72);
    }
  } catch {}
  captionCache.set(key, caption);
  return caption;
}

function isVisualHtmlCandidate(realPath, projectRoot, headText) {
  if (!HTML_EXT.test(realPath) || BUILD_DIR_RE.test(realPath)) return false;
  const base = path.basename(realPath).toLowerCase();
  if (base === "index.html" && projectRoot && path.dirname(realPath) === projectRoot) {
    if (/src=["']\/?src\/main\.[jt]sx?["']/i.test(headText.slice(0, 2048))) return false;
  }
  return true;
}

function isEditorialMarkdownCandidate(realPath, fromBrain = false) {
  if (!MD_EXT.test(realPath) || BUILD_DIR_RE.test(realPath)) return false;
  const base = path.basename(realPath);
  if (BOILERPLATE_MD.test(base)) return false;
  if (fromBrain) return true;
  const normalized = realPath.split(path.sep).join("/");
  return DOC_DIR_HINT.test(normalized) || DOC_NAME_HINT.test(base);
}

/** Register a local HTML or Markdown artifact as a Studio Show item if contained and eligible. */
export function registerLocalShow(filePath, cwd, allowedRoots, opts = {}) {
  const real = resolveContainedFile(filePath, cwd, allowedRoots);
  if (!real) return null;
  const allowedRoot = allowedRoots.find((r) => real === r || real.startsWith(r + path.sep));
  if (!allowedRoot) return null;
  const opened = readSafeFile(real, MAX_DOC_BYTES);
  if (!opened) return null;
  const { bytes, st } = opened;
  const headText = bytes.subarray(0, Math.min(4096, bytes.length)).toString("utf8");

  const projectRoot = opts.projectRoot || allowedRoot;
  let view = null;
  let mediaType = "application/octet-stream";
  if (isVisualHtmlCandidate(real, projectRoot, headText)) {
    view = "html";
    mediaType = "text/html";
  } else if (isEditorialMarkdownCandidate(real, Boolean(opts.fromBrain))) {
    view = "markdown";
    mediaType = "text/markdown";
  } else {
    return null;
  }

  const id = localShowUuid(real);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const caption = opts.caption || sniffDocCaption(real, view, st.mtimeMs, st.size, bytes);
  const provenance = opts.provenance || "written";
  const subject = deriveSurfaceSubject({ sourcePath: real, projectRoot, kind: view });
  const show = {
    id,
    itemId: subject.key,
    sessionId: opts.sessionId || null,
    agentId: opts.agentId || opts.harness || "local",
    harness: opts.harness || null,
    projectRoot,
    worktree: opts.worktree || cwd || projectRoot,
    branch: opts.branch || "",
    path: real,
    sourcePath: real,
    name: path.basename(real),
    view,
    mediaType,
    size: st.size,
    sha256,
    caption,
    at: opts.at || Math.floor(st.mtimeMs),
    createdAt: opts.at || Math.floor(st.mtimeMs),
    versions: opts.versions || 1,
    revision: opts.revision || 1,
    provenance,
    subject,
    local: true,
  };
  localShows.set(id, { show, realPath: real, allowedRoot });
  return show;
}

export function localShowById(id) {
  return localShows.get(id)?.show || null;
}

export function localShowBytes(id) {
  const entry = localShows.get(id);
  if (!entry) return null;
  const verified = verifyContainedNonSymlink(entry.realPath, [entry.allowedRoot]);
  if (!verified) return null;
  return readSafeFile(verified.real, MAX_DOC_BYTES)?.bytes || null;
}

// ---- Tool-call extraction (screenshots written by CLI/tools + HTML/Markdown written by tools)

function extractImageTokens(text) {
  if (!text || typeof text !== "string") return [];
  const out = [];
  const re = /(?:['"`]([^'"`\r\n]+\.(?:png|jpe?g|webp|gif))['"`]|(\S+\.(?:png|jpe?g|webp|gif)))/gi;
  for (const m of text.matchAll(re)) {
    const p = (m[1] || m[2] || "").replace(/[),.;:]+$/, "");
    if (p && !/^https?:\/\//i.test(p)) out.push(p);
  }
  return out;
}

/** Extract candidate screenshot paths and written document paths from a tool invocation + result. */
export function extractToolArtifacts(toolName, input = {}, outputText = "", rawPatch = "") {
  const name = String(toolName || "");
  const screenshots = [];
  const docs = [];

  if (SCREENSHOT_TOOL_RE.test(name)) {
    for (const k of ["path", "outputPath", "file_path", "file", "filename", "Path", "TargetFile"]) {
      if (typeof input[k] === "string") screenshots.push(input[k]);
    }
    screenshots.push(...extractImageTokens(outputText));
  }

  const cmd = String(input.command || input.CommandLine || input.cmd || "");
  if (cmd && SHELL_CAPTURE_RE.test(cmd)) {
    screenshots.push(...extractImageTokens(cmd));
    screenshots.push(...extractImageTokens(outputText));
  }

  if (/^(?:Write|Edit|MultiEdit|write_file|edit_file|create_file|replace_file_content)$/i.test(name)) {
    const target = input.file_path || input.path || input.Path || input.TargetFile;
    if (typeof target === "string") docs.push(target);
  }
  const patchBody = rawPatch || (name === "apply_patch" ? String(input.patch || input.input || "") : "");
  if (patchBody) {
    for (const m of patchBody.matchAll(/\*\*\* (?:Add|Update) File:\s*([^\r\n]+)/g)) {
      if (m[1]?.trim()) docs.push(m[1].trim());
    }
  }

  return { screenshots: [...new Set(screenshots)], docs: [...new Set(docs)] };
}

// ---- Workspace cold-start discovery (HTML studies, plans, reviews, scratch screens in active repos)

const WORKSPACE_DIRS = [
  "design/studio",
  "design",
  "plans",
  "reviews",
  "research",
  "artifacts",
  "scratch",
  "docs/studies",
  "docs",
  "screenshots",
];

const wsCache = new Map(); // `${root}:${includeRootFiles ? 1 : 0}` -> { at, sinceBucket, shows, screens }

function hasProjectMarker(dir) {
  for (const marker of [".git", "package.json", "plans", "docs", "design", "reviews", "research"]) {
    try {
      if (fs.existsSync(path.join(dir, marker))) return true;
    } catch {}
  }
  return false;
}

/**
 * Progressive local scan roots starting from where Studio was launched:
 * - `primary`: the current git repo root (or launch directory itself if safe)
 * - `expanded`: parent container (1-2 levels up) and up to 8 recent sibling repos
 * Never returns $HOME, /, or broad user directories (Desktop/Downloads/Documents/Library).
 */
export function launchScanScopes(startCwd = process.env.SCOUT_STUDIO_LAUNCH_CWD || process.cwd()) {
  const realStart = safeRealpath(startCwd);
  if (!realStart || !isSafeProjectRoot(realStart)) return { primary: [], expanded: [] };

  let gitRoot = null;
  let cur = realStart;
  for (let i = 0; i < 6; i++) {
    if (!isSafeProjectRoot(cur)) break;
    try {
      if (fs.existsSync(path.join(cur, ".git"))) {
        gitRoot = cur;
        break;
      }
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const primaryRoot = gitRoot || realStart;
  const primary = [primaryRoot];
  const expandedSet = new Set();

  const parent1 = path.dirname(primaryRoot);
  if (parent1 !== primaryRoot && isSafeProjectRoot(parent1)) {
    expandedSet.add(parent1);
    const siblings = [];
    let entries = [];
    try { entries = fs.readdirSync(parent1, { withFileTypes: true }); } catch {}
    for (const ent of entries) {
      if (ent.name.startsWith(".") || ent.isSymbolicLink() || !ent.isDirectory()) continue;
      const full = path.join(parent1, ent.name);
      if (full === primaryRoot || BUILD_DIR_RE.test(full) || !isSafeProjectRoot(full)) continue;
      if (!hasProjectMarker(full)) continue;
      try {
        const st = fs.statSync(full);
        siblings.push({ dir: full, mtimeMs: st.mtimeMs });
      } catch {}
    }
    siblings.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const s of siblings.slice(0, 8)) expandedSet.add(s.dir);

    const parent2 = path.dirname(parent1);
    if (parent2 !== parent1 && isSafeProjectRoot(parent2) && expandedSet.size < 4) {
      expandedSet.add(parent2);
    }
  }

  expandedSet.delete(primaryRoot);
  return { primary, expanded: [...expandedSet] };
}

function walkShallow(dir, maxDepth, out = [], depth = 0) {
  if (depth > maxDepth) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (ent.name.startsWith(".") && ent.name !== ".openscout") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (BUILD_DIR_RE.test(full)) continue;
      walkShallow(full, maxDepth, out, depth + 1);
    } else if (ent.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** Discover recent visual studies, plans, and scratch screenshots in active repository roots. */
export function discoverWorkspaceArtifacts(roots, since, opts = {}) {
  const includeRootFiles = Boolean(opts.includeRootFiles);
  const bucket = since > 0 ? Math.floor(since / 60_000) : 0;
  const out = [];
  for (const root of roots) {
    if (!root || !isSafeProjectRoot(root)) continue;
    const realRoot = safeRealpath(root);
    if (!realRoot) continue;
    const cacheKey = `${realRoot}:${includeRootFiles ? 1 : 0}`;
    const hit = wsCache.get(cacheKey);
    if (hit && hit.sinceBucket === bucket && Date.now() - hit.at < 15_000) {
      if (hit.shows.length || hit.screens.length) out.push({ root: realRoot, ...hit });
      continue;
    }
    const allowed = [realRoot];
    const candidates = [];
    for (const sub of WORKSPACE_DIRS) {
      const target = path.join(realRoot, sub);
      if (fs.existsSync(target)) walkShallow(target, 3, candidates);
    }
    if (includeRootFiles) {
      walkShallow(realRoot, 0, candidates);
    }
    const recent = [];
    for (const file of new Set(candidates)) {
      try {
        const st = fs.lstatSync(file);
        if (st.isFile() && st.mtimeMs >= since && st.size > 0) recent.push({ file, mtimeMs: st.mtimeMs });
      } catch {}
    }
    recent.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const shows = [];
    const screens = [];
    for (const item of recent) {
      if (IMG_EXT.test(item.file) && /(?:^|\/)(?:scratch|artifacts|design|screenshots|docs)(?:\/|$)/.test(item.file)) {
        if (screens.length < 12) {
          const sc = ingestImageFile(item.file, realRoot, allowed, {
            at: Math.floor(item.mtimeMs),
            tool: "workspace",
            caption: path.basename(item.file),
            open: false,
            provenance: "workspace",
            projectRoot: realRoot,
          });
          if (sc) screens.push(sc);
        }
      } else if (shows.length < 16) {
        const sh = registerLocalShow(item.file, realRoot, allowed, {
          projectRoot: realRoot,
          worktree: realRoot,
          harness: "scout",
          provenance: "workspace",
          at: Math.floor(item.mtimeMs),
        });
        if (sh) shows.push(sh);
      }
    }
    wsCache.set(cacheKey, { at: Date.now(), sinceBucket: bucket, shows, screens });
    if (shows.length || screens.length) out.push({ root: realRoot, shows, screens });
  }
  return out;
}
