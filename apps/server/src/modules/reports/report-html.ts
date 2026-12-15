import type { AuditModule, ModuleFacts, Severity } from '@qa/core';
import { esc } from '../../common/html/escape.js';
import type { ReportFinding, ReportModel } from './report-model.service.js';

/**
 * Report page renderer (P6-02): one self-contained HTML document (inline CSS, no scripts, no
 * external requests) used for the PDF, the in-app preview and read-only share links. Every value
 * from the store or the crawl is escaped — share links serve this HTML on the app's origin.
 */

const MODULE_LABEL: Record<AuditModule, string> = {
  SEO: 'SEO',
  SECURITY: 'Security',
  CONTENT: 'Content & store data',
  UI: 'UI',
  UX: 'UX',
};
const SEVERITY_LABEL: Record<Severity, string> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
  INFO: 'Info',
};

export { esc };

const date = (iso: string | null) =>
  iso
    ? `${new Date(iso).toLocaleString('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      })} UTC`
    : '—';
const scoreClass = (score: number | null) =>
  score === null ? 'none' : score >= 90 ? 'good' : score >= 70 ? 'fair' : 'poor';
const score = (value: number | null) =>
  `<span class="score ${scoreClass(value)}">${value === null ? '—' : esc(value)}</span>`;
const badge = (severity: Severity) =>
  `<span class="badge ${severity.toLowerCase()}">${SEVERITY_LABEL[severity]}</span>`;
/** AI advice stands apart from what the checks found (P12-04). */
const advice = (item: { advisory: boolean }) =>
  item.advisory ? ' <span class="badge advice">AI advice</span>' : '';
const path = (url: string | null) => {
  if (!url) {
    return '';
  }
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
};

const CSS = `
@page{size:A4}
*{box-sizing:border-box}
body{margin:0;font:13px/1.5 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#18181b;background:#fff;
-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:960px;margin:0 auto;padding:24px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 10px;padding-bottom:6px;border-bottom:1px solid #e4e4e7}
h3{font-size:14px;margin:16px 0 6px}
.muted{color:#71717a}.small{font-size:11px}
header.cover{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;border-bottom:2px solid #18181b;padding-bottom:16px}
.overall{text-align:right}.overall .score{font-size:44px;line-height:1}
.score{font-weight:700}.score.good{color:#15803d}.score.fair{color:#b45309}.score.poor{color:#b91c1c}.score.none{color:#a1a1aa}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.card{border:1px solid #e4e4e7;border-radius:8px;padding:10px 12px;break-inside:avoid}
.card .label{font-size:11px;color:#71717a}.card .value{font-size:20px;font-weight:600}
table{width:100%;border-collapse:collapse;margin:6px 0}
thead{display:table-header-group}tr{break-inside:avoid}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #f0f0f2;vertical-align:top}
th{font-size:11px;color:#71717a;font-weight:600;background:#fafafa}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
td.wrap{word-break:break-word}
.badge{display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;white-space:nowrap}
.badge.critical{background:#fee2e2;color:#991b1b}.badge.high{background:#ffedd5;color:#9a3412}
.badge.medium{background:#fef3c7;color:#92400e}.badge.low{background:#f4f4f5;color:#3f3f46}.badge.info{background:#f4f4f5;color:#71717a}
.badge.advice{background:#fff;color:#52525b;border:1px solid #d4d4d8}
ol.recs{padding-left:20px}ol.recs li{margin:6px 0;break-inside:avoid}
.group{border:1px solid #e4e4e7;border-radius:8px;padding:10px 12px;margin:10px 0;break-inside:avoid-page}
.group ul{margin:6px 0 0;padding-left:18px}.group li{margin:2px 0;word-break:break-word}
.module{break-inside:avoid;margin-bottom:14px}
footer{margin-top:32px;font-size:11px;color:#a1a1aa}
`;

function findingsTable(findings: ReportFinding[]): string {
  if (findings.length === 0) {
    return '<p class="muted">No critical or high findings in this audit.</p>';
  }
  return `<table><thead><tr><th>Severity</th><th>Finding</th><th>Module</th><th>What to do</th></tr></thead><tbody>
${findings
  .map(
    (finding) =>
      `<tr><td>${badge(finding.severity)}</td><td class="wrap"><strong>${esc(finding.title)}</strong>${advice(finding)}${
        finding.detail ? `<div class="muted small">${esc(finding.detail)}</div>` : ''
      }${finding.pageUrl ? `<div class="muted small">${esc(path(finding.pageUrl))}</div>` : ''}</td><td>${esc(
        MODULE_LABEL[finding.module],
      )}</td><td class="wrap">${esc(finding.recommendation)}</td></tr>`,
  )
  .join('\n')}</tbody></table>`;
}

/** Key metrics of a module's facts, as label/value pairs. */
function factPairs(facts: ModuleFacts): [string, string | number][] {
  switch (facts.kind) {
    case 'SEO':
      return [
        ['URLs fetched', facts.crawledUrls],
        ['HTML pages', facts.htmlPages],
        ['Indexable pages', facts.indexablePages],
        ['Sitemap URLs', facts.sitemapUrls],
        ['robots.txt', facts.robotsFound ? 'found' : 'missing'],
        ['Crawl', facts.crawlComplete ? 'complete' : 'page cap reached'],
      ];
    case 'SECURITY':
      return [
        ['HTTPS', facts.https?.authorized ? 'valid certificate' : 'not verified'],
        ['Headers set', facts.headers.filter((header) => header.state === 'OK').length],
        ['Headers missing', facts.headers.filter((header) => header.state === 'FAILING').length],
        ['Cookies', facts.cookies.length],
        [
          'Third-party hosts',
          facts.thirdParties.filter((host) => host.owner === 'THIRD_PARTY').length,
        ],
      ];
    case 'CONTENT_PRODUCTS':
      return [
        ['Products', facts.totalProducts],
        ['Variants', facts.totalVariants],
        ['Active', facts.byStatus.ACTIVE],
        ['Missing images', facts.missingImages],
        ['Missing descriptions', facts.missingDescriptions],
        ['Duplicate SKUs', facts.duplicateSkuProducts],
      ];
    case 'CONTENT_INVENTORY':
      return [
        ['Tracked variants', facts.trackedVariants],
        ['Out of stock', facts.zeroAvailableVariants],
        ['Negative stock', facts.negativeAvailableVariants],
        ['Locations', facts.byLocation.length],
      ];
    case 'CONTENT_COLLECTIONS':
      return [
        ['Collections', facts.total],
        ['Empty', facts.empty],
        ['Missing image', facts.missingImage],
        ['Products in no collection', facts.productsInNoCollection],
      ];
    case 'CONTENT_BLOGS':
      return [
        ['Articles', facts.articles],
        ['Published', facts.published],
        ['Broken store links', facts.withBrokenStoreLinks],
      ];
    case 'CONTENT_MEDIA':
      return [
        ['Images', facts.totalImages],
        ['Without alt text', facts.withoutAlt],
        ['Too small', facts.undersized],
      ];
    case 'UI':
      return [
        ['Pages rendered', facts.pages],
        ['Viewports', facts.viewports.join(', ')],
        ['Screenshots', facts.captures],
        ['Failed to render', facts.failedCaptures],
      ];
    case 'UX':
      return [
        ['Tests', facts.tests],
        ['Passed', facts.passed],
        ['Failed', facts.failed],
        ['Skipped / errored', `${facts.skipped} / ${facts.errored}`],
      ];
    default:
      return [];
  }
}

function cards(pairs: [string, string | number][]): string {
  return `<div class="grid">${pairs
    .map(
      ([label, value]) =>
        `<div class="card"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`,
    )
    .join('')}</div>`;
}

function executive(model: ReportModel): string {
  const selected = model.modules.filter((module) => module.selected);
  const comparison = model.comparison;
  return `
<h2>Scores</h2>
<div class="grid">${selected
    .map(
      (module) =>
        `<div class="card"><div class="label">${esc(MODULE_LABEL[module.module])}</div><div class="value">${score(
          module.score,
        )}</div><div class="muted small">${module.failedChecks} of ${module.totalChecks} checks failing</div></div>`,
    )
    .join('')}</div>
<h2>Findings by severity</h2>
${cards(
  (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((severity) => [
    SEVERITY_LABEL[severity],
    model.bySeverity[severity],
  ]),
)}
${
  comparison
    ? `<h2>Since the previous audit</h2>
<p class="muted">Compared with the audit of ${esc(date(comparison.previousDate))} (overall score ${esc(
        comparison.previousOverall ?? '—',
      )}).</p>
${cards([
  ['New issues', comparison.new],
  ['Fixed issues', comparison.fixed],
  ['Reopened issues', comparison.reopened],
])}`
    : ''
}
<h2>Critical and high findings</h2>
${findingsTable(model.critical)}
<h2>Top recommendations</h2>
${
  model.recommendations.length === 0
    ? '<p class="muted">Nothing to recommend — no open findings.</p>'
    : `<ol class="recs">${model.recommendations
        .map(
          (rec) =>
            `<li>${badge(rec.severity)} <strong>${esc(rec.title)}</strong>${advice(rec)} <span class="muted small">· ${esc(
              MODULE_LABEL[rec.module],
            )} · ${rec.affected} affected</span><div>${esc(rec.recommendation)}</div></li>`,
        )
        .join('')}</ol>`
}
<h2>Modules</h2>
${selected
  .map(
    (module) =>
      `<div class="module"><h3>${esc(MODULE_LABEL[module.module])} — ${score(module.score)}</h3>${
        module.topFindings.length === 0
          ? '<p class="muted">No open findings.</p>'
          : `<table><tbody>${module.topFindings
              .map(
                (finding) =>
                  `<tr><td>${badge(finding.severity)}</td><td class="wrap">${esc(finding.title)}${advice(finding)}</td></tr>`,
              )
              .join('')}</tbody></table>`
      }</div>`,
  )
  .join('')}`;
}

function moduleDetail(model: ReportModel): string {
  const detail = model.detail;
  if (!detail) {
    return '';
  }
  const summary = model.modules.find((module) => module.module === detail.module);
  return `
<h2>${esc(MODULE_LABEL[detail.module])} — ${score(summary?.score ?? null)}</h2>
${detail.facts.map((facts) => cards(factPairs(facts))).join('<div style="height:8px"></div>')}
<h2>Issues (${detail.groups.reduce((sum, group) => sum + group.count, 0)})</h2>
${
  detail.groups.length === 0
    ? '<p class="muted">No open issues in this module.</p>'
    : detail.groups
        .map(
          (
            group,
          ) => `<div class="group"><div>${badge(group.severity)} <strong>${esc(group.title)}</strong>${advice(group)} <span class="muted small">· ${
            group.count
          } affected</span></div>
<div class="small">${esc(group.description)}</div>
<div class="small"><strong>What to do:</strong> ${esc(group.recommendation)}</div>
<ul class="small">${group.entities
            .map(
              (entity) =>
                `<li>${esc(path(entity.label) || entity.label)}${entity.detail ? ` <span class="muted">— ${esc(entity.detail)}</span>` : ''}</li>`,
            )
            .join(
              '',
            )}${group.count > group.entities.length ? `<li class="muted">… and ${group.count - group.entities.length} more</li>` : ''}</ul></div>`,
        )
        .join('\n')
}
<h2>Checks</h2>
<table><thead><tr><th>Check</th><th>Area</th><th>Status</th><th class="num">Checked</th><th class="num">Failing</th></tr></thead><tbody>
${detail.checks
  .map(
    (check) =>
      `<tr><td class="wrap">${esc(check.title)}</td><td>${esc(check.area)}</td><td>${check.advisory ? 'AI advice' : esc(check.status.toLowerCase())}</td><td class="num">${check.applicable}</td><td class="num">${check.failed}</td></tr>`,
  )
  .join('\n')}</tbody></table>`;
}

export function renderReportHtml(model: ReportModel): string {
  const title =
    model.scope === 'EXECUTIVE' ? 'Store quality report' : `${MODULE_LABEL[model.scope]} report`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} — ${esc(model.project.name)}</title><style>${CSS}</style></head><body><main>
<header class="cover"><div><div class="muted small">${esc(title)}</div><h1>${esc(model.project.name)}</h1>
<div class="muted">${esc(model.project.websiteUrl)} · ${esc(model.project.platform.toLowerCase())}</div>
<div class="muted small">Audit of ${esc(date(model.run.createdAt))}${
    model.run.storeSnapshotAt ? ` · store data synced ${esc(date(model.run.storeSnapshotAt))}` : ''
  } · status ${esc(model.run.status.toLowerCase())}</div></div>
<div class="overall"><div class="muted small">Overall health</div>${score(model.overall)}</div></header>
${model.scope === 'EXECUTIVE' ? executive(model) : moduleDetail(model)}
<footer>Generated ${esc(date(model.generatedAt))} by QA Intelligence · audit ${esc(model.run.id)}</footer>
</main></body></html>`;
}
