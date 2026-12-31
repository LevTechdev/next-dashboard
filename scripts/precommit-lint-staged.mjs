import { execFileSync, spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = process.cwd();
const lintStagedBin = fileURLToPath(
  new URL("../node_modules/lint-staged/bin/lint-staged.js", import.meta.url),
);

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function canRunGit(args) {
  try {
    execFileSync("git", args, {
      cwd: root,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

let patchPath;
try {
  patchPath = path.resolve(root, git(["rev-parse", "--git-path", "lint-staged_unstaged.patch"]));
} catch (error) {
  console.error("[pre-commit] Could not resolve the git directory:", error.message);
  process.exit(1);
}

function removePatch() {
  try {
    unlinkSync(patchPath);
  } catch {
    // Already removed by lint-staged or another process.
  }
}

/**
 * lint-staged writes a patch before hiding unstaged changes. With --no-stash it
 * does not create a backup stash, and it skips restoring that patch when its
 * own staging step fails. Apply the patch ourselves so an interrupted hook
 * cannot leave the worktree at the staged (partial) version.
 */
function restoreHiddenChanges() {
  if (!existsSync(patchPath)) {
    console.log("[pre-commit] No hidden unstaged patch to restore.");
    return true;
  }

  const applyArgs = ["--whitespace=nowarn", "--recount", "--unidiff-zero", patchPath];

  if (canRunGit(["apply", "--check", ...applyArgs])) {
    if (canRunGit(["apply", ...applyArgs])) {
      removePatch();
      console.log("[pre-commit] Restored hidden unstaged changes.");
      return true;
    }
  }

  // A prior invocation may have already restored the patch before dying.
  if (canRunGit(["apply", "--reverse", "--check", ...applyArgs])) {
    removePatch();
    console.log("[pre-commit] Hidden unstaged changes were already restored.");
    return true;
  }

  console.error(
    `[pre-commit] Could not restore hidden unstaged changes automatically.\n` +
      `[pre-commit] The patch is preserved at: ${patchPath}\n` +
      `[pre-commit] Apply it manually with: git apply ${patchPath}`,
  );
  return false;
}

if (process.argv.includes("--restore-only")) {
  process.exit(restoreHiddenChanges() ? 0 : 1);
}

// Recover a patch left by a previous failed hook before starting a new run.
if (existsSync(patchPath) && !restoreHiddenChanges()) {
  process.exit(1);
}

const child = spawn(process.execPath, [lintStagedBin, "--no-stash"], {
  cwd: root,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child.exitCode === null && !child.killed) child.kill(signal);
  });
}

child.on("error", (error) => {
  console.error("[pre-commit] Failed to start lint-staged:", error.message);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (code === 0) {
    removePatch();
    process.exit(0);
  }

  console.error(
    `[pre-commit] lint-staged failed${signal ? ` (${signal})` : ""}; restoring hidden changes.`,
  );
  const restored = restoreHiddenChanges();
  process.exit(restored ? (code ?? 1) : 1);
});
