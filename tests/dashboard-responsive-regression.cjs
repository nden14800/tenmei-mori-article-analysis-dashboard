'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const html = fs.readFileSync('index.html', 'utf8');
const start = html.indexOf('<style id="tenmei-dashboard-design">');
assert.notEqual(start, -1, 'single design style block exists');
const css = html.slice(start, html.indexOf('</style>', start));
for (const marker of [
  '@media (max-width: 1024px)',
  '@media (max-width: 768px)',
  '@media (max-width: 480px)',
  'minmax(0, 1fr)',
  'grid-template-columns: repeat(2, minmax(0, 1fr))',
  'overscroll-behavior-inline: contain',
  'prefers-reduced-motion: reduce',
  'prefers-color-scheme: dark',
  'overflow-x: auto',
  '@media print'
]) {
  assert.ok(css.includes(marker), 'missing responsive rule: ' + marker);
}
assert.strictEqual((html.match(/<style\b/gi) || []).length, 1, 'design CSS stays in a single block');
assert.ok((html.match(/!important/g) || []).length <= 6, '!important stays limited to print and reduced-motion');
assert.ok(html.includes('name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"'), 'viewport meta is present');
assert.ok(html.indexOf('全体概要') < html.indexOf('class="tool-band"')
  && html.indexOf('class="tool-band"') < html.indexOf('class="dashboard-toc"')
  && html.indexOf('class="dashboard-toc"') < html.indexOf('投稿の推移'),
  'information order is overview, tool band, table of contents, then sections');

const createdChartVars = [...html.matchAll(/const\s+(chart\w+)\s*=\s*(?:createDashboardChart|createAdvancedChart)\(/g)].map((match) => match[1]).sort();
const dashboardChartsStart = html.indexOf('const dashboardCharts = [');
const dashboardChartsEnd = html.indexOf('\n];', dashboardChartsStart);
assert(dashboardChartsStart >= 0 && dashboardChartsEnd > dashboardChartsStart, 'shared chart registry exists');
const registeredChartVars = [...html.slice(dashboardChartsStart, dashboardChartsEnd).matchAll(/chart:\s*(chart\w+)/g)].map((match) => match[1]).sort();
assert.deepStrictEqual(registeredChartVars, createdChartVars, 'every chart participates in shared resize, reset, and print handling');

console.log('Dashboard responsive regression checks passed.');

assert.match(css, /\.charts-grid, \.charts-grid-3, \.advanced-charts-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s, 'all chart sections, including former three-column sections, use two columns on wide screens');
assert.match(css, /@media \(max-width:\s*1024px\)[\s\S]*?\.charts-grid, \.charts-grid-3, \.advanced-charts-grid\s*\{[^}]*minmax\(0,\s*1fr\)/s, 'chart sections collapse cleanly to one column on medium screens');
assert.match(css, /\.charts-grid-3 > \.chart-card:last-child:nth-child\(odd\)\s*\{\s*grid-column:\s*1\s*\/\s*-1;/s, 'former three-column sections retain balanced two-column final-row alignment');
assert.doesNotMatch(css, /\.charts-grid-3\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s, 'former three-column sections no longer define a three-column layout');
