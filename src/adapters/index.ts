import os from "node:os";
import type {
  AdapterResult,
  AgentId,
  AuditOptions,
  InstalledSkill,
} from "../types.js";
import { scanAntigravityAdapter } from "./antigravity.js";
import { scanClaudeAdapter } from "./claude.js";
import { scanCodexAdapter } from "./codex.js";
import { scanInstalledSkills } from "./skills-scanner.js";

export interface CollectedHarnessData {
  homeDir: string;
  sinceMs: number;
  adapters: Record<AgentId, AdapterResult>;
  skills: InstalledSkill[];
  warnings: string[];
}

export async function collectHarnessData(
  options: AuditOptions
): Promise<CollectedHarnessData> {
  const homeDir = options.homeDir ?? os.homedir();
  const sinceMs = Date.now() - options.days * 24 * 60 * 60 * 1000;
  const enabled = new Set(options.agents);

  const emptyAdapter = (agent: AgentId): AdapterResult => ({
    agent,
    available: false,
    dataDir: "",
    sessions: [],
    mcpConfigs: [],
    contextFiles: [],
    extraSkillUsage: {},
    warnings: [],
  });

  const [claude, codex, antigravity] = await Promise.all([
    Promise.resolve(
      enabled.has("claude")
        ? scanClaudeAdapter({
            homeDir,
            sinceMs,
            projectFilter: options.projectFilter,
          })
        : emptyAdapter("claude")
    ),
    enabled.has("codex")
      ? scanCodexAdapter({
          homeDir,
          sinceMs,
          projectFilter: options.projectFilter,
        })
      : Promise.resolve(emptyAdapter("codex")),
    Promise.resolve(
      enabled.has("antigravity")
        ? scanAntigravityAdapter({
            homeDir,
            sinceMs,
            projectFilter: options.projectFilter,
          })
        : emptyAdapter("antigravity")
    ),
  ]);

  const skillScan = scanInstalledSkills(homeDir, {
    projectDir: options.projectFilter,
    agents: options.agents,
  });

  const warnings = [
    ...claude.warnings,
    ...codex.warnings,
    ...antigravity.warnings,
    ...skillScan.warnings,
  ];

  return {
    homeDir,
    sinceMs,
    adapters: { claude, codex, antigravity },
    skills: skillScan.skills,
    warnings,
  };
}
