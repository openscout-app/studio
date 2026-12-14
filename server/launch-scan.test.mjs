import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverWorkspaceArtifacts, launchScanScopes } from "./artifacts.mjs";

test("launchScanScopes resolves primary git root and safe sibling repos, never $HOME", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "studio-launch-scopes-"));
  try {
    const workspace = path.join(base, "org");
    const repoA = path.join(workspace, "app-a");
    const nested = path.join(repoA, "packages", "web");
    const repoB = path.join(workspace, "app-b");
    fs.mkdirSync(path.join(repoA, ".git"), { recursive: true });
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(path.join(repoB, ".git"), { recursive: true });
    fs.mkdirSync(path.join(repoB, "plans"), { recursive: true });

    const scopes = launchScanScopes(nested);
    assert.deepEqual(scopes.primary, [fs.realpathSync(repoA)]);
    assert.ok(scopes.expanded.includes(fs.realpathSync(workspace)));
    assert.ok(scopes.expanded.includes(fs.realpathSync(repoB)));

    // Home directory itself is never scanned.
    const homeScopes = launchScanScopes(os.homedir());
    assert.deepEqual(homeScopes.primary, []);
    assert.deepEqual(homeScopes.expanded, []);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("discoverWorkspaceArtifacts finds older plans/docs when since=0 and root-level editorial docs when includeRootFiles=true", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "studio-launch-scan-"));
  try {
    const repo = path.join(base, "demo-repo");
    fs.mkdirSync(path.join(repo, "plans"), { recursive: true });
    const oldPlan = path.join(repo, "plans", "launch-plan.md");
    fs.writeFileSync(oldPlan, "# Launch Plan\n\nInitial roadmap.\n");
    const oldTime = new Date(Date.now() - 45 * 24 * 3600_000); // 45 days ago
    fs.utimesSync(oldPlan, oldTime, oldTime);

    const rootDesign = path.join(repo, "architecture.md");
    fs.writeFileSync(rootDesign, "# Architecture Overview\n\nSystem layout.\n");

    const fourteenDaysAgo = Date.now() - 14 * 24 * 3600_000;
    const recentOnly = discoverWorkspaceArtifacts([repo], fourteenDaysAgo, { includeRootFiles: true });
    assert.equal(recentOnly.length, 1);
    assert.equal(recentOnly[0].shows.some((s) => s.name === "architecture.md"), true);
    assert.equal(recentOnly[0].shows.some((s) => s.name === "launch-plan.md"), false);

    const allTime = discoverWorkspaceArtifacts([repo], 0, { includeRootFiles: true });
    assert.equal(allTime.length, 1);
    assert.equal(allTime[0].shows.some((s) => s.name === "launch-plan.md"), true);
    assert.equal(allTime[0].shows.some((s) => s.name === "architecture.md"), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
