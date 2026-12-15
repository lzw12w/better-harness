import fs from "node:fs";
import path from "node:path";
import type { AgentId, InstalledSkill, SkillMountPath } from "../types.js";
import { parseSkillFrontmatter, safeReadText } from "../utils/fs.js";
import { estimateTokens } from "../utils/tokens.js";

interface SkillRoot {
  agent: AgentId | "shared";
  dir: string;
}

export function scanInstalledSkills(
  homeDir: string,
  options?: { projectDir?: string; agents?: AgentId[] }
): { skills: InstalledSkill[]; brokenLinks: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const brokenLinks: string[] = [];
  const enabledAgents = new Set<AgentId>(
    options?.agents ?? ["claude", "codex", "antigravity"]
  );

  const roots: SkillRoot[] = [
    { agent: "shared", dir: path.join(homeDir, ".agents", "skills") },
  ];

  if (enabledAgents.has("claude")) {
    roots.push({ agent: "claude", dir: path.join(homeDir, ".claude", "skills") });
  }
  if (enabledAgents.has("codex")) {
    roots.push({ agent: "codex", dir: path.join(homeDir, ".codex", "skills") });
  }
  if (enabledAgents.has("antigravity")) {
    roots.push({
      agent: "antigravity",
      dir: path.join(homeDir, ".gemini", "config", "skills"),
    });
    const pluginsDir = path.join(homeDir, ".gemini", "config", "plugins");
    if (fs.existsSync(pluginsDir)) {
      try {
        for (const p of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
          if (p.isDirectory() || p.isSymbolicLink()) {
            const pSkills = path.join(pluginsDir, p.name, "skills");
            if (fs.existsSync(pSkills)) {
              roots.push({ agent: "antigravity", dir: pSkills });
            }
          }
        }
      } catch {
        // ignore unreadable plugin dir
      }
    }
  }

  if (options?.projectDir) {
    roots.push({
      agent: "shared",
      dir: path.join(options.projectDir, ".agents", "skills"),
    });
    if (enabledAgents.has("claude")) {
      roots.push({
        agent: "claude",
        dir: path.join(options.projectDir, ".claude", "skills"),
      });
    }
    if (enabledAgents.has("codex")) {
      roots.push({
        agent: "codex",
        dir: path.join(options.projectDir, ".codex", "skills"),
      });
    }
  }

  const byRealPath = new Map<string, InstalledSkill>();

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const mountPath = path.join(root.dir, entry.name);
      const isSymlink = entry.isSymbolicLink();

      let realPath: string;
      try {
        realPath = fs.realpathSync(mountPath);
      } catch {
        warnings.push(`Broken skill symlink: ${mountPath}`);
        if (isSymlink) brokenLinks.push(mountPath);
        continue;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(realPath);
      } catch {
        warnings.push(`Unreadable skill path: ${mountPath}`);
        continue;
      }
      if (!stat.isDirectory()) continue;

      const skillFile = path.join(realPath, "SKILL.md");
      const content = safeReadText(skillFile);
      if (content === null) continue;

      const mount: SkillMountPath = {
        agent: root.agent,
        path: mountPath,
        isSymlink,
      };

      const existing = byRealPath.get(realPath);
      if (existing) {
        if (!existing.mountPaths.some((m) => m.path === mount.path)) {
          existing.mountPaths.push(mount);
        }
        continue;
      }

      const fm = parseSkillFrontmatter(content);
      const name = (fm.name || entry.name).trim();
      const description = (fm.description || "").trim();
      const catalogTokens = estimateTokens(`${name}: ${description}`);
      const bodyTokens = estimateTokens(content);

      byRealPath.set(realPath, {
        id: `${name}@${realPath}`,
        name,
        description,
        realPath,
        mountPaths: [mount],
        catalogTokens,
        bodyTokens,
      });
    }
  }

  return {
    skills: Array.from(byRealPath.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    ),
    brokenLinks,
    warnings,
  };
}
