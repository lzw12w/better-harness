import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type InstallTargetAgent = "claude" | "codex" | "antigravity" | "shared" | "all";

export interface InstallSkillResult {
  targets: Array<{
    agent: string;
    destDir: string;
    status: "installed" | "planned" | "skipped";
    backupPath?: string;
  }>;
}

export function resolvePackageSkillDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works from both dist/commands/ and src/commands/
  const candidates = [
    path.resolve(here, "../../skills/better-harness"),
    path.resolve(here, "../../../skills/better-harness"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "SKILL.md"))) return c;
  }
  throw new Error("Could not locate bundled skills/better-harness/SKILL.md");
}

export function installBetterHarnessSkill(options: {
  agent: InstallTargetAgent;
  dryRun: boolean;
  homeDir?: string;
}): InstallSkillResult {
  const homeDir = options.homeDir ?? os.homedir();
  const sourceDir = resolvePackageSkillDir();

  const agentDirs: Array<{ agent: string; baseDir: string }> = [];
  if (options.agent === "shared" || options.agent === "all") {
    agentDirs.push({ agent: "shared", baseDir: path.join(homeDir, ".agents", "skills") });
  }
  if (options.agent === "claude" || options.agent === "all") {
    agentDirs.push({ agent: "claude", baseDir: path.join(homeDir, ".claude", "skills") });
  }
  if (options.agent === "codex" || options.agent === "all") {
    agentDirs.push({ agent: "codex", baseDir: path.join(homeDir, ".codex", "skills") });
  }
  if (options.agent === "antigravity" || options.agent === "all") {
    agentDirs.push({
      agent: "antigravity",
      baseDir: path.join(homeDir, ".gemini", "config", "skills"),
    });
  }

  const targets: InstallSkillResult["targets"] = [];

  for (const item of agentDirs) {
    const destDir = path.join(item.baseDir, "better-harness");
    if (options.dryRun) {
      targets.push({ agent: item.agent, destDir, status: "planned" });
      continue;
    }

    fs.mkdirSync(item.baseDir, { recursive: true });
    let backupPath: string | undefined;

    if (fs.existsSync(destDir)) {
      const stat = fs.lstatSync(destDir);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(destDir);
      } else {
        backupPath = `${destDir}.bh.bak`;
        if (fs.existsSync(backupPath)) {
          fs.rmSync(backupPath, { recursive: true, force: true });
        }
        fs.renameSync(destDir, backupPath);
      }
    }

    try {
      fs.symlinkSync(sourceDir, destDir, "dir");
    } catch {
      fs.cpSync(sourceDir, destDir, { recursive: true });
    }

    targets.push({
      agent: item.agent,
      destDir,
      status: "installed",
      backupPath,
    });
  }

  return { targets };
}
