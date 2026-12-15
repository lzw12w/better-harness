import { buildDeterministicInsights } from "../analyzers/insights-builder.js";
import type { AgentId, FullAuditReport, InsightsNarrative } from "../types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/tokens.js";
import type { ReportSection } from "./markdown.js";

function esc(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'PingFang SC', 'Segoe UI', sans-serif;
       background: #f8fafc; color: #334155; line-height: 1.65; padding: 40px 20px; }
.container { max-width: 960px; margin: 0 auto; }
h1 { font-size: 28px; font-weight: 750; color: #0f172a; margin-bottom: 6px; letter-spacing: -0.02em; }
h2 { font-size: 19px; font-weight: 700; color: #0f172a; margin-top: 40px; margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
h3 { font-size: 15px; font-weight: 650; color: #1e293b; margin: 18px 0 10px; }
.subtitle { color: #64748b; font-size: 13.5px; margin-bottom: 18px; }
.share-warning { background: #fff7ed; border: 1px solid #fdba74; border-radius: 8px;
                 color: #9a3412; font-size: 12.5px; line-height: 1.5; padding: 10px 14px; margin-bottom: 20px; }
.nav-toc { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0 24px; padding: 12px;
           background: #fff; border-radius: 10px; border: 1px solid #e2e8f0; }
.nav-toc a { font-size: 12px; color: #475569; text-decoration: none; padding: 5px 10px;
             border-radius: 6px; background: #f1f5f9; font-weight: 500; }
.nav-toc a:hover { background: #e2e8f0; color: #0f172a; }
.stats-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 12px; margin-bottom: 26px; }
.stat { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 12px; text-align: center; }
.stat-value { font-size: 22px; font-weight: 750; color: #0f172a; }
.stat-label { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; margin-top: 2px; }
.at-a-glance { background: linear-gradient(135deg, #fefce8 0%, #fef3c7 100%);
               border: 1px solid #f59e0b; border-radius: 12px; padding: 18px 20px; margin-bottom: 28px; }
.glance-title { font-size: 15px; font-weight: 750; color: #92400e; margin-bottom: 10px; }
.glance-item { font-size: 13.5px; color: #78350f; margin-bottom: 8px; }
.glance-item:last-child { margin-bottom: 0; }
.glance-item strong { color: #92400e; }
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; margin: 14px 0; }
.card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 15px 16px; margin-bottom: 12px; }
.card-title { font-size: 14.5px; font-weight: 700; color: #0f172a; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.card-body { font-size: 13px; color: #475569; line-height: 1.6; }
.meta-line { font-size: 12px; color: #64748b; margin-top: 6px; }
.badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 5px; letter-spacing: 0.03em; }
.badge-p0, .badge-zombie { background: #fee2e2; color: #991b1b; }
.badge-p1, .badge-low-roi { background: #fef3c7; color: #92400e; }
.badge-p2, .badge-est { background: #f1f5f9; color: #475569; }
.badge-noisy { background: #fae8ff; color: #86198f; }
.badge-healthy, .badge-probed { background: #dcfce7; color: #166534; }
.badge-cache { background: #e0f2fe; color: #075985; }
.bar-row { display: flex; align-items: center; margin-bottom: 7px; font-size: 12px; }
.bar-label { width: 150px; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #334155; font-weight: 500; }
.bar-track { flex: 1; height: 8px; background: #f1f5f9; border-radius: 4px; margin: 0 10px; overflow: hidden; }
.bar-fill { height: 100%; border-radius: 4px; background: #6366f1; }
.bar-fill.c1 { background: #6366f1; }
.bar-fill.c2 { background: #10b981; }
.bar-fill.c3 { background: #f59e0b; }
.bar-fill.c4 { background: #0ea5e9; }
.bar-fill.c5 { background: #ec4899; }
.bar-fill.c6 { background: #8b5cf6; }
.bar-val { width: 90px; text-align: right; font-variant-numeric: tabular-nums; color: #475569; font-size: 12px; }
.table-wrap { overflow-x: auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; margin: 12px 0; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { text-align: left; background: #f8fafc; color: #475569; font-weight: 650; padding: 9px 12px; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
td { padding: 8px 12px; border-bottom: 1px solid #f1f5f9; color: #334155; vertical-align: top; }
tr:last-child td { border-bottom: none; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 1px 5px; border-radius: 4px; color: #0f172a; }
.code-box { position: relative; margin-top: 8px; }
pre { background: #0f172a; color: #e2e8f0; padding: 12px 14px; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; line-height: 1.5; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
.copy-btn { position: absolute; top: 8px; right: 8px; font-size: 11px; font-weight: 600; padding: 3px 8px;
            border-radius: 5px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; cursor: pointer; }
.copy-btn:hover { background: #334155; }
details { margin-top: 8px; }
summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: #0369a1; }
.fun-box { background: #fdf4ff; border: 1px solid #e879f9; border-radius: 10px; padding: 16px; margin-top: 14px; }
.footer { margin-top: 44px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; text-align: center; }
`;

function barChartCard(
  title: string,
  items: Array<{ label: string; value: number; display: string }>,
  topN = 8
): string {
  const clean = items.filter((x) => Number.isFinite(x.value) && x.value > 0).slice(0, topN);
  if (clean.length === 0) return "";
  const maxVal = Math.max(...clean.map((x) => x.value), 1);
  const colors = ["c1", "c2", "c3", "c4", "c5", "c6"];
  const rows = clean
    .map((item, idx) => {
      const pct = Math.max(2, Math.round((item.value / maxVal) * 100));
      const cc = colors[idx % colors.length];
      return `<div class="bar-row"><span class="bar-label" title="${esc(item.label)}">${esc(item.label)}</span><span class="bar-track"><span class="bar-fill ${cc}" style="width:${pct}%"></span></span><span class="bar-val">${esc(item.display)}</span></div>`;
    })
    .join("");
  return `<div class="card"><div class="card-title">${esc(title)}</div>${rows}</div>`;
}

function codeBlockWithCopy(text: string): string {
  return `<div class="code-box"><button type="button" class="copy-btn" onclick="copySiblingPre(this)">Copy</button><pre>${esc(text)}</pre></div>`;
}

function renderNarrativeSections(
  insights: InsightsNarrative,
  tocLinks: Array<{ id: string; label: string }>
): string {
  const parts: string[] = [];

  if (insights.project_areas?.areas && insights.project_areas.areas.length > 0) {
    tocLinks.push({ id: "project-areas", label: "Project Areas" });
    const cards = insights.project_areas.areas
      .map(
        (a) =>
          `<div class="card"><div class="card-title"><span>${esc(a.name)}</span><span class="badge badge-p2">${esc(a.session_count)} sessions</span></div><div class="card-body">${esc(a.description)}</div></div>`
      )
      .join("");
    parts.push(`<h2 id="project-areas">Project Areas</h2><div class="grid-2">${cards}</div>`);
  }

  if (insights.interaction_style?.narrative || insights.interaction_style?.key_pattern) {
    tocLinks.push({ id: "interaction-style", label: "Operating Style" });
    const paras = (insights.interaction_style.narrative ?? "")
      .split(/\n\n+/)
      .filter(Boolean)
      .map((p) => `<p style="margin-bottom:8px;">${esc(p)}</p>`)
      .join("");
    const key = insights.interaction_style.key_pattern
      ? `<div class="meta-line"><strong>Key pattern:</strong> ${esc(insights.interaction_style.key_pattern)}</div>`
      : "";
    parts.push(
      `<h2 id="interaction-style">Operating Style</h2><div class="card"><div class="card-body">${paras}${key}</div></div>`
    );
  }

  if (insights.execution_dimensions) {
    const dimLabels: Array<[keyof NonNullable<InsightsNarrative["execution_dimensions"]>, string]> = [
      ["instruction_handling", "Instruction Handling"],
      ["tool_execution", "Tool Execution"],
      ["verification_quality", "Verification Quality"],
      ["handoff_quality", "Handoff Quality"],
    ];
    const dimCards = dimLabels
      .map(([k, label]) => {
        const d = insights.execution_dimensions?.[k];
        if (!d) return "";
        const ex =
          d.examples && d.examples.length > 0
            ? `<ul style="margin:8px 0 0 18px;font-size:12.5px;color:#64748b;">${d.examples.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
            : "";
        return `<div class="card"><div class="card-title">${esc(label)}</div><div class="card-body">${esc(d.summary ?? "")}${ex}</div></div>`;
      })
      .filter(Boolean)
      .join("");
    if (dimCards) {
      tocLinks.push({ id: "execution-dimensions", label: "Execution Dimensions" });
      parts.push(
        `<h2 id="execution-dimensions">Execution Dimensions</h2><div class="grid-2">${dimCards}</div>`
      );
    }
  }

  if (
    insights.execution_strengths?.impressive_workflows &&
    insights.execution_strengths.impressive_workflows.length > 0
  ) {
    tocLinks.push({ id: "execution-strengths", label: "Strengths" });
    const intro = insights.execution_strengths.intro
      ? `<p class="subtitle">${esc(insights.execution_strengths.intro)}</p>`
      : "";
    const cards = insights.execution_strengths.impressive_workflows
      .map(
        (w) =>
          `<div class="card"><div class="card-title">${esc(w.title)}</div><div class="card-body">${esc(w.description)}</div></div>`
      )
      .join("");
    parts.push(`<h2 id="execution-strengths">What's Working Well</h2>${intro}<div class="grid-2">${cards}</div>`);
  }

  if (
    insights.reliability_risks?.categories &&
    insights.reliability_risks.categories.length > 0
  ) {
    tocLinks.push({ id: "reliability-risks", label: "Friction & Risks" });
    const intro = insights.reliability_risks.intro
      ? `<p class="subtitle">${esc(insights.reliability_risks.intro)}</p>`
      : "";
    const cards = insights.reliability_risks.categories
      .map((cat) => {
        const ex =
          cat.examples && cat.examples.length > 0
            ? `<ul style="margin:8px 0 0 18px;font-size:12.5px;color:#64748b;">${cat.examples.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
            : "";
        return `<div class="card"><div class="card-title">${esc(cat.category)}</div><div class="card-body">${esc(cat.description)}${ex}</div></div>`;
      })
      .join("");
    parts.push(`<h2 id="reliability-risks">Reliability Risks & Friction</h2>${intro}${cards}`);
  }

  const sugg = insights.suggestions;
  if (
    sugg &&
    ((sugg.guidance_file_additions?.length ?? 0) > 0 ||
      (sugg.capabilities_to_try?.length ?? 0) > 0 ||
      (sugg.usage_patterns?.length ?? 0) > 0)
  ) {
    tocLinks.push({ id: "guidance-suggestions", label: "Guidance & Patterns" });
    const sParts: string[] = [];
    if (sugg.guidance_file_additions && sugg.guidance_file_additions.length > 0) {
      sParts.push("<h3>Recommended Guidance Additions (AGENTS.md / CLAUDE.md)</h3>");
      for (const g of sugg.guidance_file_additions) {
        sParts.push(
          `<div class="card"><div class="card-title"><span>Target: <code>${esc(g.target_file)}</code></span></div><div class="card-body">${esc(g.why)}</div>${codeBlockWithCopy(g.addition)}</div>`
        );
      }
    }
    if (sugg.capabilities_to_try && sugg.capabilities_to_try.length > 0) {
      sParts.push("<h3>Capabilities to Try</h3><div class='grid-2'>");
      for (const cap of sugg.capabilities_to_try) {
        sParts.push(
          `<div class="card"><div class="card-title">${esc(cap.capability)}</div><div class="card-body"><strong>${esc(cap.one_liner)}</strong><p style="margin-top:4px;">${esc(cap.why_for_you)}</p>${cap.example ? codeBlockWithCopy(cap.example) : ""}</div></div>`
        );
      }
      sParts.push("</div>");
    }
    if (sugg.usage_patterns && sugg.usage_patterns.length > 0) {
      sParts.push("<h3>Workflow Patterns</h3>");
      for (const pat of sugg.usage_patterns) {
        sParts.push(
          `<div class="card"><div class="card-title">${esc(pat.title)}</div><div class="card-body"><p><strong>${esc(pat.suggestion)}</strong></p><p style="margin-top:4px;">${esc(pat.detail)}</p>${pat.copyable_prompt ? codeBlockWithCopy(pat.copyable_prompt) : ""}</div></div>`
        );
      }
    }
    parts.push(`<h2 id="guidance-suggestions">Guidance & Workflow Suggestions</h2>${sParts.join("")}`);
  }

  if (
    insights.on_the_horizon?.opportunities &&
    insights.on_the_horizon.opportunities.length > 0
  ) {
    tocLinks.push({ id: "on-the-horizon", label: "On the Horizon" });
    const intro = insights.on_the_horizon.intro
      ? `<p class="subtitle">${esc(insights.on_the_horizon.intro)}</p>`
      : "";
    const cards = insights.on_the_horizon.opportunities
      .map(
        (o) =>
          `<div class="card"><div class="card-title">${esc(o.title)}</div><div class="card-body"><p>${esc(o.whats_possible)}</p><p class="meta-line"><strong>How to try:</strong> ${esc(o.how_to_try)}</p>${o.copyable_prompt ? codeBlockWithCopy(o.copyable_prompt) : ""}</div></div>`
      )
      .join("");
    parts.push(`<h2 id="on-the-horizon">On the Horizon</h2>${intro}${cards}`);
  }

  if (insights.fun_ending?.headline || insights.fun_ending?.detail) {
    parts.push(
      `<div class="fun-box"><div class="card-title">${esc(insights.fun_ending.headline ?? "Memorable Moment")}</div><div class="card-body">${esc(insights.fun_ending.detail ?? "")}</div></div>`
    );
  }

  return parts.join("\n");
}

export function formatHtmlReport(
  report: FullAuditReport,
  options?: { section?: ReportSection; title?: string }
): string {
  const section = options?.section ?? "audit";
  const showAll = section === "audit";
  const insights: InsightsNarrative =
    report.insights ?? buildDeterministicInsights(report);

  const title =
    options?.title ??
    insights.header?.title ??
    `Better Harness Report (${report.windowDays}d)`;
  const dateRange = insights.header?.date_range
    ? ` · ${insights.header.date_range}`
    : "";

  const tocLinks: Array<{ id: string; label: string }> = [];
  const bodySections: string[] = [];

  if (showAll && insights.at_a_glance) {
    const g = insights.at_a_glance;
    const rows = [
      g.whats_working ? `<div class="glance-item"><strong>What's working:</strong> ${esc(g.whats_working)}</div>` : "",
      g.whats_hindering ? `<div class="glance-item"><strong>What's hindering:</strong> ${esc(g.whats_hindering)}</div>` : "",
      g.quick_wins ? `<div class="glance-item"><strong>Quick wins:</strong> ${esc(g.quick_wins)}</div>` : "",
      g.ambitious_workflows ? `<div class="glance-item"><strong>Ambitious workflows:</strong> ${esc(g.ambitious_workflows)}</div>` : "",
    ]
      .filter(Boolean)
      .join("");
    if (rows) {
      bodySections.push(`<div class="at-a-glance"><div class="glance-title">At a Glance</div>${rows}</div>`);
    }
  }

  if (showAll && report.recommendations.length > 0) {
    tocLinks.push({ id: "action-plan", label: "Action Plan" });
    const cards = report.recommendations
      .map((r) => {
        const badgeCls =
          r.priority === "P0" ? "badge-p0" : r.priority === "P1" ? "badge-p1" : "badge-p2";
        const targets =
          r.targetPaths.length > 0
            ? `<div class="meta-line">Targets: ${r.targetPaths.map((p) => `<code>${esc(p)}</code>`).join(" ")}</div>`
            : "";
        return `<div class="card"><div class="card-title"><span><span class="badge ${badgeCls}">${esc(r.priority)}</span> ${esc(r.title)}</span><span class="badge badge-p2">${esc(r.category)}</span></div><div class="card-body">${esc(r.impactSummary)}<div class="meta-line"><strong>Next:</strong> ${esc(r.suggestedAction)}</div>${targets}</div></div>`;
      })
      .join("");
    bodySections.push(`<h2 id="action-plan">Prioritized Action Plan (P0 -&gt; P2)</h2>${cards}`);
  }

  if (showAll || section === "tokens") {
    tocLinks.push({ id: "token-attribution", label: "Token Attribution" });
    const agentChart = barChartCard(
      "Tokens by Agent",
      (["claude", "codex", "antigravity"] as AgentId[]).map((a) => ({
        label: a,
        value: report.tokenAttribution.byAgent[a].usage.totalTokens,
        display: `${formatTokens(report.tokenAttribution.byAgent[a].usage.totalTokens)} (${formatUsd(report.tokenAttribution.byAgent[a].estimatedCostUsd)})`,
      }))
    );
    const modelChart = barChartCard(
      "Top Models by Token Volume",
      report.tokenAttribution.byModel.map((m) => ({
        label: `${m.agent}:${m.model}`,
        value: m.usage.totalTokens,
        display: formatTokens(m.usage.totalTokens),
      }))
    );
    const toolChart = barChartCard(
      "Top Tools by Call Count",
      Object.entries(insights.stats?.tool_counts ?? {})
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => ({ label: k, value: v, display: String(v) }))
    );
    const langSource = insights.stats?.language_counts ?? report.languageCounts ?? {};
    const langChart = barChartCard(
      "Languages Touched",
      Object.entries(langSource)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => ({ label: k, value: v, display: String(v) }))
    );

    const staticRows = report.tokenAttribution.staticContextTax
      .map(
        (st) =>
          `<tr><td><code>${esc(st.agent)}</code></td><td class="num">${esc(st.turns)}</td><td class="num">${esc(formatTokens(st.instructionTokensPerTurn))}</td><td class="num">${esc(formatTokens(st.skillCatalogTokensPerTurn))}</td><td class="num">${esc(formatTokens(st.mcpSchemaTokensPerTurn))}</td><td class="num"><strong>${esc(formatTokens(st.totalStaticTokensPerTurn))}</strong></td><td class="num">${esc(formatTokens(st.estimatedRawStaticTokens))}</td></tr>`
      )
      .join("");

    const expRows = report.tokenAttribution.expensiveSessions
      .slice(0, 8)
      .map(
        (s) =>
          `<tr><td>${esc(s.agent)}</td><td><code>${esc(s.primaryModel ?? "-")}</code></td><td class="num">${esc(s.turnCount)}</td><td class="num">${esc(s.compactionCount)}</td><td class="num">${esc(formatTokens(s.totalTokens))}</td><td class="num">${esc(formatUsd(s.estimatedCostUsd))}</td><td>${esc(s.title.slice(0, 65))}</td></tr>`
      )
      .join("");

    bodySections.push(`
      <h2 id="token-attribution">Token Attribution &amp; Context Tax</h2>
      <div class="grid-2">${agentChart}${modelChart}${toolChart}${langChart}</div>
      <h3>Static Context Tax (Per-Turn Baseline)</h3>
      <div class="table-wrap"><table><thead><tr><th>Agent</th><th class="num">Turns</th><th class="num">Rules</th><th class="num">Skill Catalog</th><th class="num">MCP Schemas</th><th class="num">Total / Turn</th><th class="num">Total Across Turns</th></tr></thead><tbody>${staticRows}</tbody></table></div>
      ${expRows ? `<h3>Most Expensive Sessions</h3><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Model</th><th class="num">Turns</th><th class="num">Compact</th><th class="num">Tokens</th><th class="num">Est. Cost</th><th>Session</th></tr></thead><tbody>${expRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "mcp") {
    tocLinks.push({ id: "mcp-audit", label: "MCP Audit" });
    const mcpRows = report.mcpAudit.servers
      .map((m) => {
        const gCls = `badge-${m.grade}`;
        const pCls =
          m.probeStatus === "probed"
            ? "badge-probed"
            : m.probeStatus === "disk-cache"
              ? "badge-cache"
              : m.probeStatus === "failed" || m.probeStatus === "timeout"
                ? "badge-p0"
                : "badge-est";
        const heavy =
          m.heaviestTools && m.heaviestTools.length > 0
            ? `<div class="meta-line">Heaviest: ${m.heaviestTools.slice(0, 3).map((t) => `${esc(t.name)}(${t.schemaTokens}t)`).join(", ")}</div>`
            : "";
        return `<tr><td>${esc(m.agent)}</td><td><code>${esc(m.name)}</code>${heavy}</td><td><span class="badge ${gCls}">${esc(m.grade)}</span></td><td><span class="badge ${pCls}">${esc(m.probeStatus)}</span></td><td class="num">${esc(m.toolCount)}</td><td class="num">${esc(formatTokens(m.schemaTokensEstimate))}${m.schemaEstimated ? "*" : ""}</td><td class="num">${esc(m.callCount)}</td><td class="num">${esc(formatTokens(m.avgResponseTokens))}</td></tr>`;
      })
      .join("");
    bodySections.push(`
      <h2 id="mcp-audit">MCP ROI Audit</h2>
      <p class="subtitle">Servers: ${esc(report.mcpAudit.servers.length)} · Zombie: ${esc(report.mcpAudit.zombieCount)} · Low-ROI: ${esc(report.mcpAudit.lowRoiCount)} · Noisy: ${esc(report.mcpAudit.noisyCount)}</p>
      ${mcpRows ? `<div class="table-wrap"><table><thead><tr><th>Agent</th><th>Server</th><th>Grade</th><th>Source</th><th class="num">Tools</th><th class="num">Schema/Turn</th><th class="num">Calls</th><th class="num">Avg Resp</th></tr></thead><tbody>${mcpRows}</tbody></table></div>` : `<div class="card">No configured or invoked MCP servers detected.</div>`}
    `);
  }

  if (showAll || section === "skills") {
    tocLinks.push({ id: "skill-lifecycle", label: "Skill Lifecycle" });
    const unusedRows = report.skillAudit.skills
      .filter((s) => s.status === "unused")
      .slice(0, 25)
      .map(
        (s) =>
          `<tr><td><code>${esc(s.name)}</code></td><td class="num">${esc(s.catalogTokens)}</td><td class="num">${esc(formatTokens(s.bodyTokens))}</td><td class="num">${esc(s.lifetimeTriggers ?? 0)}</td><td><code>${esc(s.realPath)}</code></td></tr>`
      )
      .join("");
    const dupes =
      report.skillAudit.duplicateGroups.length > 0
        ? `<div class="card"><div class="card-title">Duplicate Copies (${esc(report.skillAudit.duplicateGroups.length)})</div><div class="card-body">${report.skillAudit.duplicateGroups.map((g) => `<div><strong>${esc(g.name)}</strong>: ${g.copies.map((c) => `<code>${esc(c.realPath)}</code>`).join(" | ")}</div>`).join("")}</div></div>`
        : "";
    bodySections.push(`
      <h2 id="skill-lifecycle">Skill Lifecycle</h2>
      <p class="subtitle">Installed: ${esc(report.skillAudit.totalInstalled)} · Active: ${esc(report.skillAudit.activeCount)} · Low-use: ${esc(report.skillAudit.lowUseCount)} · Unused: ${esc(report.skillAudit.unusedCount)} · Bloated (&gt;120t): ${esc(report.skillAudit.bloatedCount)} · Unused catalog tax: ~${esc(report.skillAudit.unusedCatalogTaxPerTurn)} tok/turn</p>
      ${dupes}
      ${unusedRows ? `<div class="table-wrap"><table><thead><tr><th>Unused Skill</th><th class="num">Catalog Tok</th><th class="num">Body Tok</th><th class="num">Lifetime</th><th>Real Path</th></tr></thead><tbody>${unusedRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "habits") {
    tocLinks.push({ id: "habits", label: "Habits -> Skills" });
    const clusterCards = report.habitMining.promptClusters
      .map(
        (h) =>
          `<div class="card"><div class="card-title"><span><code>${esc(h.suggestedSkillName)}</code></span><span class="badge badge-p2">${esc(h.occurrences)}x across ${esc(h.distinctSessions)} sessions</span></div><div class="card-body"><div>Agents: ${esc(h.agents.join(", "))} · Top tools: ${esc(h.topTools.join(", ") || "-")}</div><div class="meta-line">${h.samplePrompts.map((p) => `"${esc(p)}"`).join(" ; ")}</div><details><summary>Starter SKILL.md draft</summary>${codeBlockWithCopy(h.draftSkillMd)}</details></div></div>`
      )
      .join("");
    const cmdRows = report.habitMining.commandPatterns
      .map(
        (c) =>
          `<tr><td><code>${esc(c.commandPrefix)}</code></td><td class="num">${esc(c.count)}</td><td class="num">${esc(c.distinctSessions)}</td><td class="num">${esc(formatPercent(c.errorRate))}</td><td><code>${esc(c.suggestedSkillName)}</code></td></tr>`
      )
      .join("");
    bodySections.push(`
      <h2 id="habits">Recurring Habits -&gt; Candidate Skills</h2>
      <p class="subtitle">Analyzed ${esc(report.habitMining.analyzedPrompts)} user prompts.</p>
      ${clusterCards || `<div class="card">No recurring prompt clusters met threshold in this window.</div>`}
      ${cmdRows ? `<h3>Recurring Domain CLI Patterns</h3><div class="table-wrap"><table><thead><tr><th>Command Prefix</th><th class="num">Calls</th><th class="num">Sessions</th><th class="num">Error Rate</th><th>Suggested Skill</th></tr></thead><tbody>${cmdRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "models") {
    tocLinks.push({ id: "model-routing", label: "Model Offloading" });
    const bucketRows = report.modelRouting.byBucket
      .map(
        (b) =>
          `<tr><td><code>${esc(b.bucket)}</code></td><td class="num">${esc(b.count)}</td><td class="num">${esc(formatTokens(b.totalTokens))}</td><td class="num">${esc(formatUsd(b.estimatedSavingsUsd))}</td></tr>`
      )
      .join("");
    bodySections.push(`
      <h2 id="model-routing">Model Tiering &amp; Offloading</h2>
      <p class="subtitle">Flagship: ${esc(report.modelRouting.flagshipSessionsCount)}/${esc(report.modelRouting.totalSessionsEvaluated)} sessions · High/xhigh effort: ${esc(report.modelRouting.xhighSessionsCount)} · Offloadable: ${esc(report.modelRouting.offloadCandidatesCount)} (${esc(formatPercent(report.modelRouting.offloadableShare))}) · Est. savings: ${esc(formatUsd(report.modelRouting.estimatedMonthlySavingsUsd))}/mo</p>
      ${bucketRows ? `<div class="table-wrap"><table><thead><tr><th>Task Bucket</th><th class="num">Sessions</th><th class="num">Tokens</th><th class="num">Est. Window Savings</th></tr></thead><tbody>${bucketRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll) {
    bodySections.push(renderNarrativeSections(insights, tocLinks));
  }

  const tocHtml =
    tocLinks.length > 1
      ? `<nav class="nav-toc">${tocLinks.map((l) => `<a href="#${esc(l.id)}">${esc(l.label)}</a>`).join("")}</nav>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="container">
  <h1>${esc(title)}</h1>
  <div class="subtitle">Generated ${esc(report.generatedAt.slice(0, 19).replace("T", " "))}${esc(dateRange)} · Window: ${esc(report.windowDays)} days</div>
  <div class="share-warning"><strong>Local Privacy Notice:</strong> Generated 100% locally from your agent logs. Review prompt snippets and workspace paths before sharing externally.</div>

  <div class="stats-row">
    <div class="stat"><div class="stat-value">${esc(report.summary.totalSessions)}</div><div class="stat-label">Sessions</div></div>
    <div class="stat"><div class="stat-value">${esc(report.summary.totalTurns)}</div><div class="stat-label">Turns</div></div>
    <div class="stat"><div class="stat-value">${esc(formatTokens(report.summary.totalTokens))}</div><div class="stat-label">Total Tokens</div></div>
    <div class="stat"><div class="stat-value">${esc(formatPercent(report.summary.cacheHitRate))}</div><div class="stat-label">Cache Hit</div></div>
    <div class="stat"><div class="stat-value">${esc(report.skillAudit.unusedCount)}/${esc(report.skillAudit.totalInstalled)}</div><div class="stat-label">Unused Skills</div></div>
    <div class="stat"><div class="stat-value">${esc(formatUsd(report.summary.estimatedMonthlySavingsUsd))}</div><div class="stat-label">Est. Save / Mo</div></div>
  </div>

  ${tocHtml}
  ${bodySections.join("\n")}

  <div class="footer">
    Generated locally by <strong>better-harness (bh)</strong> · Single-file offline report (Insights layout &amp; schema inspired by <em>awesome-skills/insights</em>, MIT).
  </div>
</div>
<script>
function copySiblingPre(btn) {
  var box = btn && btn.parentElement;
  var pre = box ? box.querySelector('pre') : null;
  if (!pre) return;
  var text = pre.textContent || '';
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      btn.textContent = 'Copied!';
      setTimeout(function() { btn.textContent = 'Copy'; }, 1500);
    });
  }
}
</script>
</body>
</html>
`;
}
