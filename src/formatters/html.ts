import { homedir } from "node:os";
import { buildDeterministicInsights } from "../analyzers/insights-builder.js";
import type {
  AgentId,
  DailyBreakdown,
  FullAuditReport,
  InsightsNarrative,
  Recommendation,
  StaticContextAgentTax,
} from "../types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/tokens.js";
import type { ReportSection } from "./markdown.js";
import {
  buildDataNotes,
  groupUnusedSkills,
  groupWarnings,
  monthlyUsdSavings,
} from "./shared.js";

function esc(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const HOME = homedir();

/** Shortens home-relative paths for display; the full path stays in the title attribute. */
function displayPath(p: string): string {
  return HOME && (p === HOME || p.startsWith(`${HOME}/`)) ? `~${p.slice(HOME.length)}` : p;
}

const CSS = `
:root {
  --bg: #f6f7fb; --panel: #ffffff; --panel-2: #f8fafc; --border: #e4e7ee; --text: #2b3445;
  --strong: #0f172a; --muted: #64748b; --accent: #4f46e5; --accent-soft: #eef2ff;
  --p0: #b91c1c; --p0-bg: #fee2e2; --p1: #92400e; --p1-bg: #fef3c7; --p2: #475569; --p2-bg: #eef1f5;
  --ok: #166534; --ok-bg: #dcfce7; --info: #075985; --info-bg: #e0f2fe; --noisy: #86198f; --noisy-bg: #fae8ff;
  --code-bg: #eef1f5; --pre-bg: #0f172a; --pre-text: #e2e8f0;
  --c-rules: #0ea5e9; --c-skills: #10b981; --c-mcp: #f59e0b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b1020; --panel: #121a2e; --panel-2: #0f1628; --border: #24304a; --text: #cbd5e1;
    --strong: #f1f5f9; --muted: #8b9ab3; --accent: #818cf8; --accent-soft: #1e2547;
    --p0: #fca5a5; --p0-bg: #3b1219; --p1: #fcd34d; --p1-bg: #3a2a0c; --p2: #cbd5e1; --p2-bg: #1f2a40;
    --ok: #86efac; --ok-bg: #0f2e1d; --info: #7dd3fc; --info-bg: #0c2a3d; --noisy: #f0abfc; --noisy-bg: #351340;
    --code-bg: #1c2740; --pre-bg: #070b16; --pre-text: #e2e8f0;
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'PingFang SC', 'Segoe UI', sans-serif;
       background: var(--bg); color: var(--text); line-height: 1.6; padding: 0 20px 60px; }
.container { max-width: 1080px; margin: 0 auto; }
header.hero { padding: 36px 0 18px; }
h1 { font-size: 28px; font-weight: 750; color: var(--strong); letter-spacing: -0.02em; }
h2 { font-size: 20px; font-weight: 720; color: var(--strong); margin: 44px 0 4px; scroll-margin-top: 70px; }
h3 { font-size: 15px; font-weight: 680; color: var(--strong); margin: 22px 0 10px; }
.subtitle { color: var(--muted); font-size: 13.5px; }
.explain { color: var(--muted); font-size: 13px; margin-bottom: 14px; max-width: 760px; }
.share-warning { background: var(--p1-bg); border: 1px solid color-mix(in srgb, var(--p1) 35%, transparent); border-radius: 8px;
                 color: var(--p1); font-size: 12.5px; padding: 9px 14px; margin-top: 14px; }
nav.toc { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 0;
          background: color-mix(in srgb, var(--bg) 92%, transparent); backdrop-filter: blur(6px); border-bottom: 1px solid var(--border); }
nav.toc a { font-size: 12.5px; color: var(--muted); text-decoration: none; padding: 5px 10px; border-radius: 999px; font-weight: 550; }
nav.toc a:hover { background: var(--accent-soft); color: var(--accent); }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 22px 0; }
.kpi { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
.kpi-value { font-size: 24px; font-weight: 760; color: var(--strong); font-variant-numeric: tabular-nums; }
.kpi-label { font-size: 11.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.kpi-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
.kpi.highlight { border-color: color-mix(in srgb, var(--ok) 45%, transparent); background: var(--ok-bg); }
.kpi.highlight .kpi-value { color: var(--ok); }
.start-here { background: var(--panel); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 12px; padding: 16px 18px; margin-bottom: 14px; }
.start-here h3 { margin: 0 0 10px; }
.start-here ol { margin-left: 20px; }
.start-here li { margin-bottom: 8px; font-size: 13.5px; }
.start-here .why { color: var(--muted); font-size: 12.5px; }
.callout { background: var(--info-bg); border: 1px solid color-mix(in srgb, var(--info) 30%, transparent); border-radius: 10px; padding: 12px 16px; font-size: 12.5px; color: var(--text); margin-bottom: 14px; }
.callout strong { color: var(--info); }
.callout ul { margin: 6px 0 0 18px; }
.at-a-glance { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; margin-bottom: 14px; }
.glance-title { font-size: 14px; font-weight: 720; color: var(--strong); margin-bottom: 8px; }
.glance-item { font-size: 13.5px; margin-bottom: 6px; }
.glance-item strong { color: var(--strong); }
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 14px; margin: 12px 0; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 15px 16px; margin-bottom: 12px; }
.card-title { font-size: 14.5px; font-weight: 700; color: var(--strong); margin-bottom: 6px; display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.card-body { font-size: 13px; line-height: 1.6; }
.meta-line { font-size: 12px; color: var(--muted); margin-top: 6px; }
.badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; letter-spacing: 0.02em; white-space: nowrap; }
.badge-p0, .badge-zombie, .badge-failed, .badge-timeout { background: var(--p0-bg); color: var(--p0); }
.badge-p1, .badge-low-roi { background: var(--p1-bg); color: var(--p1); }
.badge-p2, .badge-est, .badge-idle, .badge-cat { background: var(--p2-bg); color: var(--p2); }
.badge-noisy { background: var(--noisy-bg); color: var(--noisy); }
.badge-healthy, .badge-probed, .badge-save { background: var(--ok-bg); color: var(--ok); }
.badge-cache { background: var(--info-bg); color: var(--info); }
.filters { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 14px; }
.chip { font: inherit; font-size: 12px; font-weight: 600; padding: 4px 11px; border-radius: 999px; border: 1px solid var(--border);
        background: var(--panel); color: var(--muted); cursor: pointer; }
.chip.active { background: var(--accent); border-color: var(--accent); color: #fff; }
.action { border-left: 4px solid var(--border); }
.action.p0 { border-left-color: var(--p0); }
.action.p1 { border-left-color: #f59e0b; }
.action .badges { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.action .fix { margin-top: 8px; padding: 8px 10px; background: var(--panel-2); border-radius: 8px; font-size: 12.5px; }
.bar-row { display: flex; align-items: center; margin-bottom: 7px; font-size: 12px; }
.bar-label { width: 38%; max-width: 220px; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.bar-track { flex: 1; min-width: 60px; height: 8px; background: var(--panel-2); border-radius: 4px; margin: 0 10px; overflow: hidden; }
.bar-fill { display: block; height: 100%; border-radius: 4px; background: var(--accent); }
.bar-fill.c2 { background: #10b981; } .bar-fill.c3 { background: #f59e0b; } .bar-fill.c4 { background: #0ea5e9; }
.bar-fill.c5 { background: #ec4899; } .bar-fill.c6 { background: #8b5cf6; }
.bar-val { min-width: 70px; white-space: nowrap; text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); font-size: 12px; }
.stack { display: flex; height: 14px; border-radius: 4px; overflow: hidden; background: var(--panel-2); }
.stack span { display: block; height: 100%; }
.seg-rules { background: var(--c-rules); } .seg-skills { background: var(--c-skills); } .seg-mcp { background: var(--c-mcp); }
.legend { display: flex; gap: 14px; font-size: 12px; color: var(--muted); margin-bottom: 10px; flex-wrap: wrap; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.stack-row { display: grid; grid-template-columns: 110px 1fr 230px; gap: 10px; align-items: center; font-size: 12.5px; margin-bottom: 8px; }
.stack-row .val { color: var(--muted); font-variant-numeric: tabular-nums; text-align: right; }
.trend svg { width: 100%; height: 170px; display: block; }
.trend .bar { fill: var(--accent); opacity: 0.85; }
.trend .bar:hover { opacity: 1; }
.trend .axis { fill: var(--muted); font-size: 10px; }
.table-wrap { overflow-x: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; margin: 10px 0; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { text-align: left; background: var(--panel-2); color: var(--muted); font-weight: 650; padding: 9px 12px; border-bottom: 1px solid var(--border); white-space: nowrap; }
table.sortable th { cursor: pointer; user-select: none; }
table.sortable th:hover { color: var(--strong); }
table.sortable th[data-dir="asc"]::after { content: " ▲"; font-size: 9px; }
table.sortable th[data-dir="desc"]::after { content: " ▼"; font-size: 9px; }
td { padding: 8px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
tr:last-child td { border-bottom: none; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: var(--code-bg); padding: 1px 5px; border-radius: 4px; color: var(--strong); overflow-wrap: break-word; }
code.nw { white-space: nowrap; }
.table-wrap.scroll { max-height: 560px; overflow: auto; }
.table-wrap.scroll th { position: sticky; top: 0; z-index: 1; }
.code-box { position: relative; margin-top: 8px; }
pre { background: var(--pre-bg); color: var(--pre-text); padding: 12px 14px; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; line-height: 1.5; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
.copy-btn { position: absolute; top: 8px; right: 8px; font-size: 11px; font-weight: 600; padding: 3px 8px;
            border-radius: 5px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; cursor: pointer; }
.copy-btn:hover { background: #334155; }
details { margin-top: 8px; }
summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--accent); }
.path-list { margin: 6px 0 0 18px; font-size: 12px; }
.ex-list { margin: 8px 0 0 18px; font-size: 12.5px; color: var(--muted); }
.fun-box { background: var(--noisy-bg); border: 1px solid color-mix(in srgb, var(--noisy) 35%, transparent); border-radius: 12px; padding: 16px; margin-top: 14px; }
.empty { color: var(--muted); font-size: 13px; }
.footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); text-align: center; }
@media print { nav.toc, .filters, .copy-btn { display: none; } body { background: #fff; } }
`;

const SCRIPT = `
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
document.querySelectorAll('.filters').forEach(function(group) {
  var target = document.getElementById(group.getAttribute('data-target'));
  if (!target) return;
  group.addEventListener('click', function(ev) {
    var chip = ev.target.closest('.chip');
    if (!chip) return;
    group.querySelectorAll('.chip').forEach(function(c) { c.classList.toggle('active', c === chip); });
    var f = chip.getAttribute('data-filter');
    target.querySelectorAll('[data-tags]').forEach(function(el) {
      var tags = el.getAttribute('data-tags').split(' ');
      el.style.display = (f === 'all' || tags.indexOf(f) !== -1) ? '' : 'none';
    });
  });
});
document.querySelectorAll('table.sortable').forEach(function(table) {
  var heads = table.querySelectorAll('th');
  heads.forEach(function(th, idx) {
    th.addEventListener('click', function() {
      var dir = th.getAttribute('data-dir') === 'desc' ? 'asc' : 'desc';
      heads.forEach(function(h) { h.removeAttribute('data-dir'); });
      th.setAttribute('data-dir', dir);
      var body = table.tBodies[0];
      var rows = Array.prototype.slice.call(body.rows);
      rows.sort(function(a, b) {
        var ca = a.cells[idx], cb = b.cells[idx];
        var va = ca.getAttribute('data-v'), vb = cb.getAttribute('data-v');
        var cmp;
        if (va !== null && vb !== null) cmp = parseFloat(va) - parseFloat(vb);
        else cmp = (ca.textContent || '').localeCompare(cb.textContent || '');
        return dir === 'asc' ? cmp : -cmp;
      });
      rows.forEach(function(r) { body.appendChild(r); });
    });
  });
});
`;

function numCell(value: number, display: string, strong = false): string {
  const inner = strong ? `<strong>${esc(display)}</strong>` : esc(display);
  return `<td class="num" data-v="${Number.isFinite(value) ? value : 0}">${inner}</td>`;
}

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

function dailyTrendCard(days: DailyBreakdown[]): string {
  if (days.length < 2) return "";
  const W = 760;
  const H = 150;
  const padL = 4;
  const padB = 18;
  const padT = 18;
  const maxTok = Math.max(...days.map((d) => d.totalTokens), 1);
  const slot = (W - padL) / days.length;
  const barW = Math.max(2, slot * 0.72);
  const bars = days
    .map((d, i) => {
      const h = Math.max(1, ((H - padB - padT) * d.totalTokens) / maxTok);
      const x = padL + i * slot + (slot - barW) / 2;
      const y = H - padB - h;
      const tip = `${d.date}: ${formatTokens(d.totalTokens)} tokens · ~${formatUsd(d.estimatedCostUsd)} · ${d.sessions} sessions`;
      return `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5"><title>${esc(tip)}</title></rect>`;
    })
    .join("");
  const first = days[0];
  const last = days[days.length - 1];
  const peak = days.reduce((a, d) => (d.totalTokens > a.totalTokens ? d : a), first);
  const axis = `<text class="axis" x="${padL}" y="${H - 4}">${esc(first.date)}</text><text class="axis" x="${W}" y="${H - 4}" text-anchor="end">${esc(last.date)}</text><text class="axis" x="${W}" y="10" text-anchor="end">peak ${esc(formatTokens(peak.totalTokens))} on ${esc(peak.date)}</text>`;
  return `<div class="card trend"><div class="card-title">Daily Token Volume <span class="badge badge-cat">hover a bar for cost</span></div><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Daily token volume">${bars}${axis}</svg></div>`;
}

function staticTaxCard(rows: StaticContextAgentTax[]): string {
  const active = rows.filter((r) => r.totalStaticTokensPerTurn > 0 || r.turns > 0);
  if (active.length === 0) return "";
  const maxTotal = Math.max(...active.map((r) => r.totalStaticTokensPerTurn), 1);
  const pct = (v: number) => ((v / maxTotal) * 100).toFixed(2);
  const body = active
    .map(
      (r) =>
        `<div class="stack-row"><code>${esc(r.agent)}</code><div class="stack" title="rules ${esc(formatTokens(r.instructionTokensPerTurn))} · skills ${esc(formatTokens(r.skillCatalogTokensPerTurn))} · mcp ${esc(formatTokens(r.mcpSchemaTokensPerTurn))}"><span class="seg-rules" style="width:${pct(r.instructionTokensPerTurn)}%"></span><span class="seg-skills" style="width:${pct(r.skillCatalogTokensPerTurn)}%"></span><span class="seg-mcp" style="width:${pct(r.mcpSchemaTokensPerTurn)}%"></span></div><span class="val"><strong>${esc(formatTokens(r.totalStaticTokensPerTurn))}</strong>/turn × ${esc(r.turns)} turns</span></div>`
    )
    .join("");
  return `<div class="card"><div class="card-title">Fixed Context Sent Every Turn</div><div class="legend"><span><i class="seg-rules"></i>Rules (AGENTS.md / CLAUDE.md)</span><span><i class="seg-skills"></i>Skill catalog</span><span><i class="seg-mcp"></i>MCP tool schemas</span></div>${body}</div>`;
}

function codeBlockWithCopy(text: string): string {
  return `<div class="code-box"><button type="button" class="copy-btn" onclick="copySiblingPre(this)">Copy</button><pre>${esc(text)}</pre></div>`;
}

function savingsBadges(r: Recommendation, windowDays: number): string {
  const out: string[] = [];
  const usd = monthlyUsdSavings(r, windowDays);
  if (usd >= 0.01) out.push(`<span class="badge badge-save">~${esc(formatUsd(usd))}/mo</span>`);
  if (r.estimatedTokenSavings > 0) {
    out.push(`<span class="badge badge-cache">~${esc(formatTokens(r.estimatedTokenSavings))} tokens</span>`);
  }
  return out.join("");
}

function targetsBlock(paths: string[]): string {
  if (paths.length === 0) return "";
  if (paths.length <= 3) {
    return `<div class="meta-line">Where: ${paths.map((p) => `<code>${esc(p)}</code>`).join(" ")}</div>`;
  }
  return `<details><summary>Where: ${esc(paths.length)} files / paths</summary>${codeBlockWithCopy(paths.join("\n"))}</details>`;
}

function actionCard(r: Recommendation, windowDays: number): string {
  const pCls = r.priority.toLowerCase();
  return `<div class="card action ${pCls}" data-tags="${esc(pCls)} ${esc(r.category)}"><div class="card-title"><span>${esc(r.title)}</span><span class="badges"><span class="badge badge-${pCls}">${esc(r.priority)}</span><span class="badge badge-cat">${esc(r.category)}</span>${savingsBadges(r, windowDays)}</span></div><div class="card-body">${esc(r.impactSummary)}<div class="fix"><strong>How to fix:</strong> ${esc(r.suggestedAction)}</div>${targetsBlock(r.targetPaths)}</div></div>`;
}

function renderNarrativeSections(
  insights: InsightsNarrative,
  tocLinks: Array<{ id: string; label: string }>
): string {
  const parts: string[] = [];

  if (insights.project_areas?.areas && insights.project_areas.areas.length > 0) {
    tocLinks.push({ id: "project-areas", label: "Projects" });
    const cards = insights.project_areas.areas
      .map(
        (a) =>
          `<div class="card"><div class="card-title"><span><code>${esc(a.name)}</code></span><span class="badge badge-p2">${esc(a.session_count)} sessions</span></div><div class="card-body">${esc(a.description)}</div></div>`
      )
      .join("");
    parts.push(`<h2 id="project-areas">Project Areas</h2><p class="explain">Where your agent time went, by workspace.</p><div class="grid-2">${cards}</div>`);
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
            ? `<ul class="ex-list">${d.examples.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
            : "";
        return `<div class="card"><div class="card-title">${esc(label)}</div><div class="card-body">${esc(d.summary ?? "")}${ex}</div></div>`;
      })
      .filter(Boolean)
      .join("");
    if (dimCards) {
      tocLinks.push({ id: "execution-dimensions", label: "Execution" });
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
      ? `<p class="explain">${esc(insights.execution_strengths.intro)}</p>`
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
    tocLinks.push({ id: "reliability-risks", label: "Friction" });
    const intro = insights.reliability_risks.intro
      ? `<p class="explain">${esc(insights.reliability_risks.intro)}</p>`
      : "";
    const cards = insights.reliability_risks.categories
      .map((cat) => {
        const ex =
          cat.examples && cat.examples.length > 0
            ? `<ul class="ex-list">${cat.examples.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
            : "";
        return `<div class="card"><div class="card-title">${esc(cat.category)}</div><div class="card-body">${esc(cat.description)}${ex}</div></div>`;
      })
      .join("");
    parts.push(`<h2 id="reliability-risks">Reliability Risks &amp; Friction</h2>${intro}${cards}`);
  }

  const sugg = insights.suggestions;
  if (
    sugg &&
    ((sugg.guidance_file_additions?.length ?? 0) > 0 ||
      (sugg.capabilities_to_try?.length ?? 0) > 0 ||
      (sugg.usage_patterns?.length ?? 0) > 0)
  ) {
    tocLinks.push({ id: "guidance-suggestions", label: "Guidance" });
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
    parts.push(`<h2 id="guidance-suggestions">Guidance &amp; Workflow Suggestions</h2>${sParts.join("")}`);
  }

  if (
    insights.on_the_horizon?.opportunities &&
    insights.on_the_horizon.opportunities.length > 0
  ) {
    tocLinks.push({ id: "on-the-horizon", label: "Horizon" });
    const intro = insights.on_the_horizon.intro
      ? `<p class="explain">${esc(insights.on_the_horizon.intro)}</p>`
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
  const recs = report.recommendations;

  if (showAll && recs.length > 0) {
    const items = recs
      .slice(0, 3)
      .map((r) => {
        const usd = monthlyUsdSavings(r, report.windowDays);
        return `<li><strong>${esc(r.title)}</strong>${usd >= 0.01 ? ` <span class="badge badge-save">~${esc(formatUsd(usd))}/mo</span>` : ""}<div class="why">${esc(r.suggestedAction)}</div></li>`;
      })
      .join("");
    bodySections.push(`<div class="start-here"><h3>Start here: your top ${Math.min(3, recs.length)} fixes</h3><ol>${items}</ol></div>`);
  }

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

  if (showAll && recs.length > 0) {
    tocLinks.push({ id: "action-plan", label: "Action Plan" });
    const priorities = ["p0", "p1", "p2"].filter((p) => recs.some((r) => r.priority.toLowerCase() === p));
    const categories = [...new Set(recs.map((r) => r.category))];
    const chip = (f: string, label: string, active = false) =>
      `<button type="button" class="chip${active ? " active" : ""}" data-filter="${esc(f)}">${esc(label)}</button>`;
    const filters = `<div class="filters" data-target="action-list">${chip("all", `All (${recs.length})`, true)}${priorities
      .map((p) => chip(p, `${p.toUpperCase()} (${recs.filter((r) => r.priority.toLowerCase() === p).length})`))
      .join("")}${categories.map((c) => chip(c, c)).join("")}</div>`;
    const cards = recs.map((r) => actionCard(r, report.windowDays)).join("");
    bodySections.push(
      `<h2 id="action-plan">Action Plan</h2><p class="explain">Ordered by priority, then by estimated savings. Savings are monthly estimates; each card says what to change and where.</p>${filters}<div id="action-list">${cards}</div>`
    );
  }

  if (showAll || section === "tokens") {
    tocLinks.push({ id: "token-attribution", label: "Tokens & Cost" });
    const ta = report.tokenAttribution;
    const agentChart = barChartCard(
      "Tokens by Agent",
      (["claude", "codex", "antigravity"] as AgentId[]).map((a) => ({
        label: a,
        value: ta.byAgent[a].usage.totalTokens,
        display: `${formatTokens(ta.byAgent[a].usage.totalTokens)} (${formatUsd(ta.byAgent[a].estimatedCostUsd)})`,
      }))
    );
    const modelChart = barChartCard(
      "Top Models by Token Volume",
      ta.byModel.map((m) => ({
        label: `${m.agent}:${m.model}`,
        value: m.usage.totalTokens,
        display: `${formatTokens(m.usage.totalTokens)} (${m.tier})`,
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

    const bloatRows = ta.toolBloat
      .slice(0, 10)
      .map(
        (t) =>
          `<tr><td><code>${esc(t.toolName)}</code></td>${numCell(t.callCount, String(t.callCount))}${numCell(t.errorRate, formatPercent(t.errorRate))}${numCell(t.estimatedOutputTokens, formatTokens(t.estimatedOutputTokens), true)}${numCell(t.avgOutputTokens, formatTokens(t.avgOutputTokens))}${numCell(t.maxOutputTokens, formatTokens(t.maxOutputTokens))}</tr>`
      )
      .join("");

    const expRows = ta.expensiveSessions
      .slice(0, 10)
      .map(
        (s) =>
          `<tr><td>${esc(s.agent)}</td><td><code class="nw">${esc(s.primaryModel ?? "-")}</code></td>${numCell(s.turnCount, String(s.turnCount))}${numCell(s.compactionCount, String(s.compactionCount))}${numCell(s.totalTokens, formatTokens(s.totalTokens))}${numCell(s.estimatedCostUsd, formatUsd(s.estimatedCostUsd), true)}${numCell(s.cacheHitRate ?? -1, formatPercent(s.cacheHitRate))}<td>${esc(s.title.replace(/\s+/g, " ").slice(0, 70))}</td></tr>`
      )
      .join("");

    bodySections.push(`
      <h2 id="token-attribution">Tokens &amp; Cost</h2>
      <p class="explain">Where your tokens go. The fixed context below is re-sent on every turn before your prompt, so trimming it pays off across every session.</p>
      ${dailyTrendCard(ta.byDay)}
      ${staticTaxCard(ta.staticContextTax)}
      <div class="grid-2">${agentChart}${modelChart}${toolChart}${langChart}</div>
      ${bloatRows ? `<h3>Noisy Tools (output fed back into context)</h3><div class="table-wrap"><table class="sortable"><thead><tr><th>Tool</th><th class="num">Calls</th><th class="num">Error Rate</th><th class="num">Output Tokens</th><th class="num">Avg / Call</th><th class="num">Max</th></tr></thead><tbody>${bloatRows}</tbody></table></div>` : ""}
      ${expRows ? `<h3>Most Expensive Sessions</h3><div class="table-wrap"><table class="sortable"><thead><tr><th>Agent</th><th>Model</th><th class="num">Turns</th><th class="num">Compactions</th><th class="num">Tokens</th><th class="num">Est. Cost</th><th class="num">Cache Hit</th><th>Session</th></tr></thead><tbody>${expRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "mcp") {
    tocLinks.push({ id: "mcp-audit", label: "MCP Servers" });
    const mcp = report.mcpAudit;
    const mcpRows = mcp.servers
      .map((m) => {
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
        const source = m.grade === "idle" ? `<span class="badge badge-idle">unknown</span>` : `<span class="badge ${pCls}">${esc(m.probeStatus)}</span>`;
        const schema = m.grade === "idle"
          ? `<td class="num" data-v="0">?</td>`
          : numCell(m.schemaTokensEstimate, `${formatTokens(m.schemaTokensEstimate)}${m.schemaEstimated ? "*" : ""}`);
        return `<tr data-tags="${esc(m.grade)}"><td>${esc(m.agent)}</td><td><code>${esc(m.name)}</code>${heavy}</td><td><span class="badge badge-${esc(m.grade)}">${esc(m.grade)}</span></td><td>${source}</td>${numCell(m.toolCount, String(m.toolCount))}${schema}${numCell(m.estimatedSchemaTaxTokens, formatTokens(m.estimatedSchemaTaxTokens))}${numCell(m.callCount, String(m.callCount))}${numCell(m.avgResponseTokens, formatTokens(m.avgResponseTokens))}</tr>`;
      })
      .join("");
    const grades: Array<[string, number]> = [
      ["zombie", mcp.zombieCount],
      ["low-roi", mcp.lowRoiCount],
      ["noisy", mcp.noisyCount],
      ["idle", mcp.idleCount ?? 0],
      ["healthy", mcp.servers.filter((s) => s.grade === "healthy").length],
    ];
    const filters = `<div class="filters" data-target="mcp-table"><button type="button" class="chip active" data-filter="all">All (${mcp.servers.length})</button>${grades
      .filter(([, n]) => n > 0)
      .map(([g, n]) => `<button type="button" class="chip" data-filter="${esc(g)}">${esc(g)} (${n})</button>`)
      .join("")}</div>`;
    bodySections.push(`
      <h2 id="mcp-audit">MCP Servers</h2>
      <p class="explain">Each server's tool schemas ride along on every turn. <strong>zombie</strong> = never called in this window; <strong>low-roi</strong> = rarely called for its schema cost; <strong>noisy</strong> = very large responses; <strong>idle</strong> = plugin with no calls whose schema size cannot be measured. <code>*</code> marks an estimated schema size.</p>
      ${mcpRows ? `${filters}<div class="table-wrap" id="mcp-table"><table class="sortable"><thead><tr><th>Agent</th><th>Server</th><th>Grade</th><th>Schema Source</th><th class="num">Tools</th><th class="num">Schema / Turn</th><th class="num">Schema × Turns</th><th class="num">Calls</th><th class="num">Avg Resp</th></tr></thead><tbody>${mcpRows}</tbody></table></div>` : `<div class="card empty">No configured or invoked MCP servers detected.</div>`}
    `);
  }

  if (showAll || section === "skills") {
    tocLinks.push({ id: "skill-lifecycle", label: "Skills" });
    const sa = report.skillAudit;
    const unused = groupUnusedSkills(sa.skills);
    const unusedRows = unused
      .map(
        (s) =>
          `<tr><td><code>${esc(s.name)}</code>${s.copies > 1 ? ` <span class="badge badge-p1">×${s.copies} copies</span>` : ""}</td>${numCell(s.catalogTokens, String(s.catalogTokens))}${numCell(s.bodyTokens, formatTokens(s.bodyTokens))}${numCell(s.lifetimeTriggers, String(s.lifetimeTriggers))}<td>${s.paths.map((p) => `<code title="${esc(p)}">${esc(displayPath(p))}</code>`).join("<br>")}</td></tr>`
      )
      .join("");
    // Copies of one skill share its trigger count, so chart each name once.
    const activeByName = new Map<string, number>();
    for (const s of sa.skills) {
      if (s.status === "unused") continue;
      activeByName.set(s.name, Math.max(activeByName.get(s.name) ?? 0, s.windowTriggers));
    }
    const active = [...activeByName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const activeChart = barChartCard(
      "Most Used Skills (this window)",
      active.map(([name, n]) => ({ label: name, value: n, display: `${n} sessions` })),
      12
    );
    const dupes =
      sa.duplicateGroups.length > 0
        ? `<div class="card"><div class="card-title">Duplicate Copies (${esc(sa.duplicateGroups.length)})</div><div class="card-body">${sa.duplicateGroups.map((g) => `<div style="margin-bottom:4px;"><strong>${esc(g.name)}</strong>: <br>${g.copies.map((c) => `<code title="${esc(c.realPath)}">${esc(displayPath(c.realPath))}</code>`).join("<br>")}</div>`).join("")}</div></div>`
        : "";
    const broken = sa.brokenSymlinks ?? [];
    const brokenCard =
      broken.length > 0
        ? `<div class="card"><div class="card-title">Broken Symlinks (${esc(broken.length)})</div><div class="card-body">These links point at skills that no longer exist.<details><summary>Show paths</summary>${codeBlockWithCopy(broken.join("\n"))}</details></div></div>`
        : "";
    bodySections.push(`
      <h2 id="skill-lifecycle">Skills</h2>
      <p class="explain">Every installed skill's name and description is in the agent's catalog on each turn. Unused skills cost tokens without helping; long descriptions cost more.</p>
      <div class="kpis">
        <div class="kpi"><div class="kpi-value">${esc(sa.totalInstalled)}</div><div class="kpi-label">Installed</div></div>
        <div class="kpi"><div class="kpi-value">${esc(sa.activeCount)}</div><div class="kpi-label">Active (3+ sessions)</div></div>
        <div class="kpi"><div class="kpi-value">${esc(sa.unusedCount)}</div><div class="kpi-label">Unused</div><div class="kpi-sub">~${esc(sa.unusedCatalogTaxPerTurn)} tok/turn</div></div>
        <div class="kpi"><div class="kpi-value">${esc(sa.bloatedCount)}</div><div class="kpi-label">Long descriptions</div><div class="kpi-sub">&gt;120 tokens</div></div>
      </div>
      <div class="grid-2">${activeChart}${dupes}${brokenCard}</div>
      ${unusedRows ? `<h3>Unused Skills (0 triggers in window)</h3><div class="table-wrap scroll"><table class="sortable"><thead><tr><th>Skill</th><th class="num">Catalog Tok</th><th class="num">Body Tok</th><th class="num">Lifetime Uses</th><th>Path</th></tr></thead><tbody>${unusedRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "habits") {
    tocLinks.push({ id: "habits", label: "Habits" });
    const clusterCards = report.habitMining.promptClusters
      .map(
        (h) =>
          `<div class="card"><div class="card-title"><span><code>${esc(h.suggestedSkillName)}</code></span><span class="badge badge-p2">${esc(h.occurrences)}x across ${esc(h.distinctSessions)} sessions</span></div><div class="card-body"><div>Agents: ${esc(h.agents.join(", "))} · Top tools: ${esc(h.topTools.join(", ") || "-")}</div><ul class="ex-list">${h.samplePrompts.map((p) => `<li>${esc(p)}</li>`).join("")}</ul><details><summary>Starter SKILL.md draft</summary>${codeBlockWithCopy(h.draftSkillMd)}</details></div></div>`
      )
      .join("");
    const cmdRows = report.habitMining.commandPatterns
      .map(
        (c) =>
          `<tr><td><code>${esc(c.commandPrefix)}</code></td>${numCell(c.count, String(c.count))}${numCell(c.distinctSessions, String(c.distinctSessions))}${numCell(c.errorRate, formatPercent(c.errorRate))}<td><code>${esc(c.suggestedSkillName)}</code></td></tr>`
      )
      .join("");
    bodySections.push(`
      <h2 id="habits">Habits → Candidate Skills</h2>
      <p class="explain">Requests you repeat across sessions (from ${esc(report.habitMining.analyzedPrompts)} typed prompts). Turning them into a skill saves re-explaining the same workflow each time.</p>
      ${clusterCards ? `<div class="grid-2">${clusterCards}</div>` : `<div class="card empty">No recurring prompt clusters met the threshold in this window.</div>`}
      ${cmdRows ? `<h3>Recurring CLI Workflows</h3><div class="table-wrap"><table class="sortable"><thead><tr><th>Command Prefix</th><th class="num">Calls</th><th class="num">Sessions</th><th class="num">Error Rate</th><th>Suggested Skill</th></tr></thead><tbody>${cmdRows}</tbody></table></div>` : ""}
    `);
  }

  if (showAll || section === "models") {
    tocLinks.push({ id: "model-routing", label: "Models" });
    const mr = report.modelRouting;
    const bucketRows = mr.byBucket
      .map(
        (b) =>
          `<tr><td><code>${esc(b.bucket)}</code></td>${numCell(b.count, String(b.count))}${numCell(b.totalTokens, formatTokens(b.totalTokens))}${numCell(b.estimatedSavingsUsd, formatUsd(b.estimatedSavingsUsd))}</tr>`
      )
      .join("");
    const candRows = mr.topCandidates
      .map(
        (c) =>
          `<tr><td>${esc(c.agent)}</td><td><code class="nw">${esc(c.model)}</code>${c.effort ? ` <span class="badge badge-p2">${esc(c.effort)}</span>` : ""}</td><td><code>${esc(c.bucket)}</code></td>${numCell(c.complexityScore, String(c.complexityScore))}${numCell(c.turnCount, String(c.turnCount))}${numCell(c.estimatedSavingsUsd, formatUsd(c.estimatedSavingsUsd), true)}<td>${esc(c.title.replace(/\s+/g, " ").slice(0, 60))}</td></tr>`
      )
      .join("");
    bodySections.push(`
      <h2 id="model-routing">Model Tiering</h2>
      <p class="explain">Sessions on flagship models (or high reasoning effort) that scored ≤ 30/100 on complexity: few turns, few edits, simple asks. These could run on a lighter, faster model.</p>
      <div class="kpis">
        <div class="kpi"><div class="kpi-value">${esc(mr.flagshipSessionsCount)}/${esc(mr.totalSessionsEvaluated)}</div><div class="kpi-label">Flagship sessions</div></div>
        <div class="kpi"><div class="kpi-value">${esc(mr.xhighSessionsCount)}</div><div class="kpi-label">High / xhigh effort</div></div>
        <div class="kpi"><div class="kpi-value">${esc(mr.offloadCandidatesCount)}</div><div class="kpi-label">Offloadable</div><div class="kpi-sub">${esc(formatPercent(mr.offloadableShare))} of flagship</div></div>
        <div class="kpi highlight"><div class="kpi-value">${esc(formatUsd(mr.estimatedMonthlySavingsUsd))}</div><div class="kpi-label">Est. save / mo</div></div>
      </div>
      ${bucketRows ? `<div class="table-wrap"><table class="sortable"><thead><tr><th>Task Type</th><th class="num">Sessions</th><th class="num">Tokens</th><th class="num">Est. Window Savings</th></tr></thead><tbody>${bucketRows}</tbody></table></div>` : ""}
      ${candRows ? `<details><summary>Show the ${esc(mr.topCandidates.length)} biggest offload candidates</summary><div class="table-wrap"><table class="sortable"><thead><tr><th>Agent</th><th>Model</th><th>Task Type</th><th class="num">Complexity</th><th class="num">Turns</th><th class="num">Est. Savings</th><th>Session</th></tr></thead><tbody>${candRows}</tbody></table></div></details>` : ""}
    `);
  }

  if (showAll) {
    bodySections.push(renderNarrativeSections(insights, tocLinks));
  }

  const notes = buildDataNotes(report);
  const { brokenSymlinks } = groupWarnings(report.warnings);
  if (brokenSymlinks.length > 0) {
    notes.push(`${brokenSymlinks.length} broken skill symlink(s) were skipped (see Skills).`);
  }
  tocLinks.push({ id: "data-notes", label: "Data Notes" });
  bodySections.push(
    `<h2 id="data-notes">Data Notes</h2><div class="callout"><strong>How to read these numbers.</strong><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>`
  );

  const tocHtml =
    tocLinks.length > 1
      ? `<nav class="toc">${tocLinks.map((l) => `<a href="#${esc(l.id)}">${esc(l.label)}</a>`).join("")}</nav>`
      : "";

  const s = report.summary;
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
  <header class="hero">
    <h1>${esc(title)}</h1>
    <div class="subtitle">Generated ${esc(report.generatedAt.slice(0, 19).replace("T", " "))}${esc(dateRange)} · Window: ${esc(report.windowDays)} days</div>
    <div class="share-warning"><strong>Local privacy notice:</strong> generated 100% locally from your agent logs. Review prompt snippets and workspace paths before sharing.</div>
  </header>
  ${tocHtml}
  <div class="kpis">
    <div class="kpi"><div class="kpi-value">${esc(s.totalSessions)}</div><div class="kpi-label">Sessions</div><div class="kpi-sub">${esc(s.totalTurns)} turns</div></div>
    <div class="kpi"><div class="kpi-value">${esc(formatTokens(s.totalTokens))}</div><div class="kpi-label">Total tokens</div></div>
    <div class="kpi"><div class="kpi-value">${esc(formatUsd(s.estimatedCostUsd))}</div><div class="kpi-label">Est. cost</div><div class="kpi-sub">list-price estimate</div></div>
    <div class="kpi"><div class="kpi-value">${esc(formatPercent(s.cacheHitRate))}</div><div class="kpi-label">Cache hit</div></div>
    <div class="kpi"><div class="kpi-value">${esc(report.skillAudit.unusedCount)}/${esc(report.skillAudit.totalInstalled)}</div><div class="kpi-label">Unused skills</div></div>
    <div class="kpi highlight"><div class="kpi-value">${esc(formatUsd(s.estimatedMonthlySavingsUsd))}</div><div class="kpi-label">Est. save / mo</div></div>
  </div>
  ${bodySections.join("\n")}
  <div class="footer">
    Generated locally by <strong>better-harness (bh)</strong> · Single-file offline report (Insights layout &amp; schema inspired by <em>awesome-skills/insights</em>, MIT).
  </div>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
