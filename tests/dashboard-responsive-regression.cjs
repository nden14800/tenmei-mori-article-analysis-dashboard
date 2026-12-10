'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const html = fs.readFileSync('index.html', 'utf8');
const start = html.indexOf('/* Responsive hardening · 2026-12 */');
assert.notEqual(start, -1, 'responsive hardening block exists');
const css = html.slice(start, html.indexOf('</style>', start));
for (const marker of ['@media (max-width:900px)', '@media (max-width:700px)', '@media (max-width:420px)', 'minmax(0,1fr)', 'overscroll-behavior-inline:contain', 'prefers-reduced-motion:reduce']) {
  assert.ok(css.includes(marker), 'missing responsive rule: ' + marker);
}
assert.ok(html.includes('name="viewport" content="width=device-width, initial-scale=1.0"'), 'viewport meta is present');

const createdChartVars = [...html.matchAll(/const\s+(chart\w+)\s*=\s*(?:createDashboardChart|createAdvancedChart)\(/g)].map((match) => match[1]).sort();
const dashboardChartsStart = html.indexOf('const dashboardCharts = [');
const dashboardChartsEnd = html.indexOf('\n];', dashboardChartsStart);
assert(dashboardChartsStart >= 0 && dashboardChartsEnd > dashboardChartsStart, 'shared chart registry exists');
const registeredChartVars = [...html.slice(dashboardChartsStart, dashboardChartsEnd).matchAll(/chart:\s*(chart\w+)/g)].map((match) => match[1]).sort();
assert.deepStrictEqual(registeredChartVars, createdChartVars, 'every chart participates in shared resize, reset, and print handling');

console.log('Dashboard responsive regression checks passed.');
