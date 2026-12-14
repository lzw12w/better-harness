import type { FullAuditReport } from "../types.js";

export function formatJsonReport(report: FullAuditReport | unknown): string {
  return JSON.stringify(report, null, 2) + "\n";
}
