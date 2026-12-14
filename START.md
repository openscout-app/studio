# Getting started with Scout Studio (Agent Guide)

You are helping the user get started with **Scout Studio** (`https://openscout.app/studio`) in their current repository.

Scout Studio watches local agent sessions and repository folders so the user can review designs, docs, specs, and screenshots in one place, compare before/after iterations, and pin feedback directly onto screens.

## 1. Inspect the workspace quietly first

Before asking any question, quickly check:
- `git status` and recent commits
- Whether a local dev server is running
- Existing `plans/`, `docs/`, `reviews/`, `research/`, `design/`, or `scratch/` folders

## 2. Choose the right first move

- **If there is uncommitted UI work or a local dev server is running:**
  Don't ask — dive right in. Capture a screenshot of the current screen to `scratch/first-look.png` (or a same-size `scratch/<view>-before.png` and `scratch/<view>-after.png` pair if you are mid-change) so it appears on the user's Studio canvas immediately.
- **If this is an active code repo with no dev server running:**
  Don't stall — dive right in. Create either:
  - A concise one-page architecture & current-state brief at `plans/first-study.md` with YAML frontmatter (`title`, `status`, `blurb`), **or**
  - A self-contained HTML UI study (inline CSS/JS, realistic sample data, light & dark support, no external network calls) at `design/studio/first-study.html`.
  Then let the user know it is live on their Studio canvas.
- **If the folder is empty or ambiguous:**
  Ask **one** short question: what they are working on, and whether they want to start with an interactive HTML study (`design/studio/<name>.html`), a screenshot capture (`scratch/<view>.png`), or a one-page plan (`plans/<name>.md`). As soon as they answer, create it in the right place.

## 3. Where Scout Studio discovers files automatically

| Folder / command | What it renders | Notes |
| --- | --- | --- |
| `design/studio/*.html`, `design/*.html` | Sandboxed interactive HTML study | Self-contained HTML/CSS/JS; appears beside the session. |
| `plans/*.md`, `reviews/*.md`, `research/*.md`, `docs/*.md` | Calm reading page | Supports YAML frontmatter (`title`, `status`, `blurb`). |
| `scratch/*.png`, `screenshots/*.png`, `artifacts/*.png` | Screenshot cards | Matching same-size `-before` / `-after` names pair with a wipe slider. |
| `npx -y github:openscout-app/studio share <file.png> --host <harness> --caption "..."` | Explicit screen share | Works from any shell or harness; returns a `--session` handle for follow-up shares and `feedback`. |
| `scout show <file> --caption "..."` | Runtime-tracked show | Appears first in the session area with revision history. |

## 4. Closing the feedback loop

When the user pins a note on a screen:
- If Scout's runtime is running (`npx github:openscout-app/studio setup`), notes route directly into live Claude Code and Codex sessions.
- For explicitly shared sessions, read pinned notes with:
  `npx -y github:openscout-app/studio feedback --session <handle>`
  and reply with:
  `npx -y github:openscout-app/studio feedback --session <handle> --note <note-id> --reply "..."`

More info: https://openscout.app/studio · https://github.com/openscout-app/studio
