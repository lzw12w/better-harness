export type AgentId = "claude" | "codex" | "antigravity";

export interface TokenUsage {
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface ToolCallRecord {
  name: string;
  mcpServer?: string;
  mcpTool?: string;
  outputChars: number;
  isError: boolean;
  durationMs?: number;
  commandPrefix?: string;
  targetPath?: string;
}

export interface UserPromptRecord {
  timestamp: number;
  text: string;
  charCount: number;
  sessionId: string;
  agent: AgentId;
}

export interface TurnRecord {
  timestamp: number;
  model?: string;
  effort?: string;
  usage: TokenUsage;
  toolCalls: ToolCallRecord[];
  hadCompaction?: boolean;
}

export interface SessionRecord {
  id: string;
  agent: AgentId;
  projectPath?: string;
  title?: string;
  startedAt: number;
  updatedAt: number;
  primaryModel?: string;
  effort?: string;
  usage: TokenUsage;
  turnCount: number;
  compactionCount: number;
  turns: TurnRecord[];
  userPrompts: UserPromptRecord[];
  toolCalls: ToolCallRecord[];
  triggeredSkills: string[];
  source: "jsonl" | "sqlite" | "merged";
  hasCacheTelemetry: boolean;
}

export interface McpServerConfig {
  name: string;
  agent: AgentId;
  scope: "global" | "project" | "plugin" | "dynamic";
  projectPath?: string;
  toolCount?: number;
  schemaBytes?: number;
  schemaTokensEstimate?: number;
  configPath?: string;
}

export interface SkillMountPath {
  agent: AgentId | "shared";
  path: string;
  isSymlink: boolean;
}

export interface InstalledSkill {
  id: string;
  name: string;
  description: string;
  realPath: string;
  mountPaths: SkillMountPath[];
  catalogTokens: number;
  bodyTokens: number;
  isBuiltin?: boolean;
}

export interface ContextFileRecord {
  agent: AgentId | "shared";
  path: string;
  bytes: number;
  tokensEstimate: number;
}

export interface AdapterResult {
  agent: AgentId;
  available: boolean;
  dataDir: string;
  sessions: SessionRecord[];
  mcpConfigs: McpServerConfig[];
  contextFiles: ContextFileRecord[];
  extraSkillUsage: Record<string, { count: number; lastUsedAt?: number }>;
  warnings: string[];
}

export interface ModelBreakdown {
  model: string;
  agent: AgentId;
  tier: "flagship" | "mid" | "light";
  sessions: number;
  turns: number;
  usage: TokenUsage;
  estimatedCostUsd: number;
}

export interface ProjectBreakdown {
  projectPath: string;
  sessions: number;
  turns: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface DailyBreakdown {
  date: string;
  sessions: number;
  turns: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface StaticContextAgentTax {
  agent: AgentId;
  turns: number;
  instructionTokensPerTurn: number;
  skillCatalogTokensPerTurn: number;
  mcpSchemaTokensPerTurn: number;
  totalStaticTokensPerTurn: number;
  estimatedRawStaticTokens: number;
  estimatedEffectiveStaticCostUsd: number;
  contextFiles: ContextFileRecord[];
}

export interface ToolBloatEntry {
  toolName: string;
  callCount: number;
  errorCount: number;
  errorRate: number;
  totalOutputChars: number;
  estimatedOutputTokens: number;
  avgOutputTokens: number;
  maxOutputTokens: number;
}

export interface ExpensiveSessionEntry {
  id: string;
  agent: AgentId;
  title: string;
  projectPath?: string;
  primaryModel?: string;
  effort?: string;
  turnCount: number;
  compactionCount: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheHitRate: number | null;
}

export interface TokenAttributionReport {
  totalUsage: TokenUsage;
  estimatedCostUsd: number;
  cacheHitRate: number | null;
  byAgent: Record<
    AgentId,
    {
      sessions: number;
      turns: number;
      usage: TokenUsage;
      estimatedCostUsd: number;
      cacheHitRate: number | null;
    }
  >;
  byModel: ModelBreakdown[];
  byProject: ProjectBreakdown[];
  byDay: DailyBreakdown[];
  staticContextTax: StaticContextAgentTax[];
  toolBloat: ToolBloatEntry[];
  expensiveSessions: ExpensiveSessionEntry[];
  compactedSessionsCount: number;
  longSessionsCount: number;
}

export type McpGrade = "zombie" | "low-roi" | "noisy" | "healthy";

export interface McpServerAuditEntry {
  name: string;
  agent: AgentId;
  scope: McpServerConfig["scope"];
  configPath?: string;
  toolCount: number;
  schemaTokensEstimate: number;
  schemaEstimated: boolean;
  turnsExposed: number;
  estimatedSchemaTaxTokens: number;
  callCount: number;
  errorCount: number;
  totalResponseTokens: number;
  avgResponseTokens: number;
  topTools: Array<{ name: string; calls: number }>;
  grade: McpGrade;
  estimatedWasteTokens: number;
  estimatedWasteUsd: number;
}

export interface McpAuditReport {
  servers: McpServerAuditEntry[];
  totalSchemaTokensPerTurn: number;
  totalEstimatedSchemaTaxTokens: number;
  totalEstimatedWasteTokens: number;
  zombieCount: number;
  lowRoiCount: number;
  noisyCount: number;
}

export type SkillStatus = "active" | "low-use" | "unused";

export interface SkillAuditEntry {
  id: string;
  name: string;
  description: string;
  realPath: string;
  mountPaths: SkillMountPath[];
  catalogTokens: number;
  bodyTokens: number;
  windowTriggers: number;
  lifetimeTriggers?: number;
  lastUsedAt?: number;
  status: SkillStatus;
  bloatedDescription: boolean;
  estimatedCatalogTaxTokens: number;
}

export interface DuplicateSkillGroup {
  name: string;
  copies: Array<{
    realPath: string;
    mountPaths: SkillMountPath[];
    catalogTokens: number;
  }>;
}

export interface SkillAuditReport {
  totalInstalled: number;
  activeCount: number;
  lowUseCount: number;
  unusedCount: number;
  bloatedCount: number;
  duplicateGroups: DuplicateSkillGroup[];
  unusedCatalogTaxPerTurn: number;
  estimatedUnusedCatalogTokens: number;
  skills: SkillAuditEntry[];
}

export interface PromptCluster {
  id: string;
  suggestedSkillName: string;
  label: string;
  occurrences: number;
  distinctSessions: number;
  agents: AgentId[];
  totalSessionTokens: number;
  topTools: string[];
  samplePrompts: string[];
  draftSkillMd: string;
}

export interface CommandWorkflowPattern {
  commandPrefix: string;
  count: number;
  distinctSessions: number;
  errorRate: number;
  agents: AgentId[];
  suggestedSkillName: string;
  draftSkillMd: string;
}

export interface HabitMiningReport {
  analyzedPrompts: number;
  promptClusters: PromptCluster[];
  commandPatterns: CommandWorkflowPattern[];
}

export type OffloadBucket =
  | "read-only-qa"
  | "quick-ops"
  | "summary-docs"
  | "small-single-edit";

export interface OffloadCandidate {
  sessionId: string;
  agent: AgentId;
  title: string;
  model: string;
  effort?: string;
  turnCount: number;
  editCount: number;
  toolCallCount: number;
  complexityScore: number;
  bucket: OffloadBucket;
  currentCostUsd: number;
  projectedCostUsd: number;
  estimatedSavingsUsd: number;
  totalTokens: number;
}

export interface ModelRoutingReport {
  totalSessionsEvaluated: number;
  flagshipSessionsCount: number;
  xhighSessionsCount: number;
  offloadCandidatesCount: number;
  offloadableShare: number;
  estimatedMonthlySavingsUsd: number;
  byBucket: Array<{
    bucket: OffloadBucket;
    count: number;
    totalTokens: number;
    estimatedSavingsUsd: number;
  }>;
  topCandidates: OffloadCandidate[];
}

export type RecommendationPriority = "P0" | "P1" | "P2";
export type RecommendationCategory =
  | "mcp"
  | "skill"
  | "habit"
  | "model"
  | "context";

export interface Recommendation {
  id: string;
  priority: RecommendationPriority;
  category: RecommendationCategory;
  title: string;
  impactSummary: string;
  estimatedTokenSavings: number;
  estimatedUsdSavings: number;
  targetPaths: string[];
  actionType: string;
  suggestedAction: string;
}

export interface AuditOptions {
  days: number;
  agents: AgentId[];
  projectFilter?: string;
  redact: boolean;
  homeDir?: string;
}

export interface FullAuditReport {
  generatedAt: string;
  windowDays: number;
  agents: Record<AgentId, { available: boolean; dataDir: string; sessions: number }>;
  summary: {
    totalSessions: number;
    totalTurns: number;
    totalTokens: number;
    estimatedCostUsd: number;
    cacheHitRate: number | null;
    estimatedMonthlySavingsUsd: number;
  };
  tokenAttribution: TokenAttributionReport;
  mcpAudit: McpAuditReport;
  skillAudit: SkillAuditReport;
  habitMining: HabitMiningReport;
  modelRouting: ModelRoutingReport;
  recommendations: Recommendation[];
  warnings: string[];
}
