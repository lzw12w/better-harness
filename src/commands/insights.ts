import fs from "node:fs";
import path from "node:path";
import type { FullAuditReport, SessionRecord } from "../types.js";
import { redactSensitiveText } from "../utils/redaction.js";

export interface ExportedSessionMetadata {
  agent: SessionRecord["agent"];
  sessionId: string;
  title: string;
  projectPath?: string;
  primaryModel?: string;
  effort?: string;
  startedAt: string;
  updatedAt: string;
  turnCount: number;
  compactionCount: number;
  totalTokens: number;
  toolCounts: Record<string, number>;
  errorCount: number;
  triggeredSkills: string[];
  firstPrompt?: string;
}

export function exportSessionMetadataForInsights(
  report: FullAuditReport,
  sessions: SessionRecord[],
  outDir: string,
  limit = 60
): { metadataDir: string; exportedCount: number; indexPath: string } {
  const absOut = path.resolve(outDir);
  const metadataDir = path.join(absOut, "metadata");
  fs.mkdirSync(metadataDir, { recursive: true });

  const sorted = [...sessions]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, limit));

  const indexEntries: ExportedSessionMetadata[] = [];

  for (const s of sorted) {
    const toolCounts: Record<string, number> = {};
    let errorCount = 0;
    for (const tc of s.toolCalls) {
      toolCounts[tc.name] = (toolCounts[tc.name] ?? 0) + 1;
      if (tc.isError) errorCount++;
    }

    const rawFirst = s.userPrompts[0]?.text;
    const firstPrompt = rawFirst
      ? redactSensitiveText(rawFirst).slice(0, 240)
      : undefined;

    const meta: ExportedSessionMetadata = {
      agent: s.agent,
      sessionId: s.id,
      title: redactSensitiveText(s.title || s.id).slice(0, 100),
      projectPath: s.projectPath,
      primaryModel: s.primaryModel,
      effort: s.effort,
      startedAt: new Date(s.startedAt).toISOString(),
      updatedAt: new Date(s.updatedAt).toISOString(),
      turnCount: s.turnCount,
      compactionCount: s.compactionCount,
      totalTokens: s.usage.totalTokens,
      toolCounts,
      errorCount,
      triggeredSkills: s.triggeredSkills,
      firstPrompt,
    };

    const safeId = s.id.replace(/[^a-zA-Z0-9._-]/g, "_");
    fs.writeFileSync(
      path.join(metadataDir, `${s.agent}__${safeId}.json`),
      JSON.stringify(meta, null, 2) + "\n",
      "utf8"
    );
    indexEntries.push(meta);
  }

  const indexPath = path.join(absOut, "sessions_index.json");
  fs.writeFileSync(
    indexPath,
    JSON.stringify(
      {
        generatedAt: report.generatedAt,
        windowDays: report.windowDays,
        totalSessions: report.summary.totalSessions,
        exportedCount: indexEntries.length,
        sessions: indexEntries,
      },
      null,
      2
    ) + "\n",
    "utf8"
  );

  return {
    metadataDir,
    exportedCount: indexEntries.length,
    indexPath,
  };
}
