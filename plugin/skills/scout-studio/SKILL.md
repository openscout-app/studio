---
name: scout-studio
description: Show the person a precise spot on a screenshot you took, instead of describing where to look, and present work you drive so they can follow it live. Use after you take a screenshot of a page or window and want the person to look at one control, row or area; when they ask what you saw or which screens you took; or when you are about to drive a browser, an app or a walkthrough they may want to watch.
---

# Scout Studio

Scout Studio keeps the screenshots this session took. Its tools let you show them to the person.

- `screens` lists this session's screens, newest first, each with an id. In a host that draws MCP Apps (T3 Code, Claude, ChatGPT, VS Code) the person sees them as cards under the call.
- `point` marks one spot or area on a screen, with one or two sentences about it, and returns a link. Give x and y in pixels of the screenshot as you saw it, or fractions with `unit: "fraction"`; add w and h to mark an area. In a host that draws MCP Apps, the person sees the screen with the spot marked and can reply in the thread.
- `pointers` says whether the person opened each link, and what they replied.

## When to point

- You changed something visible and want it checked: point at the changed area and say what changed.
- You found a problem on a page: point at it and say what is wrong.
- The person asks where something is: point at it instead of describing its position.

Always give the person the link `point` returns, even when the host shows the view; the link opens the same spot in Scout Studio, where the reply goes back to this session.

## Present while you drive

When you drive a browser, an app or a walkthrough the person may want to watch, present it:

1. `present_start` with a short title. Give the person the link it returns.
2. Before each step, `beat` with what you are about to do, in one sentence. When a screenshot shows where, pass `screen` (or "latest") and the spot, as for `point`, aimed at what is about to change. Leave them out for words only.
3. After the last step, `present_end` with what came of it.

Keep beats to the steps that matter, not every click. A reply on a beat arrives as a note; read it with `feedback` and keep going. Without MCP, the same three steps run from a shell: `npx github:openscout-app/studio present start|beat|end`.

## Notes

- On macOS, Studio finds screenshots in Claude Code and Codex transcripts. Other local agents can share a screenshot file.
- `point` needs a screenshot first. With none, take one, then point.

For a local screenshot from another host, call `share_screen` with its file path. Keep the returned handle in this conversation and pass it as `session` to later calls. Call `feedback` to read pins or answer one by note ID.
