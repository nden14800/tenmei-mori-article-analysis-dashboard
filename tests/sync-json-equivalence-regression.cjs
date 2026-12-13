// 記事JSON（3ファイル形式）と従来の index.html 埋め込み配列で、
// 同期スクリプトの結果が同一になることを検証する。
// JSON形式の正本仕様は tenmei-mori 側の REDESIGN.md「記事JSON分離仕様」。
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const siblingSource = path.join(root, '..', 'tenmei-mori', 'index.html');
const ciSubdirSource = path.join(root, 'tenmei-mori', 'index.html');
const sourceFile = process.env.TENMEI_SOURCE_FILE
  ? path.resolve(process.env.TENMEI_SOURCE_FILE)
  : (fs.existsSync(siblingSource) ? siblingSource : ciSubdirSource);
assert(fs.existsSync(sourceFile), '本体index.htmlが見つかりません: ' + sourceFile);
const source = fs.readFileSync(sourceFile, 'utf8');

// --- 従来形式の配列抽出（同期スクリプトの getArray と同じ括弧追跡） ---
const BT = String.fromCharCode(96);
function getArray(text, marker) {
  const start = text.indexOf(marker);
  assert(start >= 0, 'marker not found: ' + marker);
  const open = text.indexOf('[', start);
  let depth = 0, quote = null, escaped = false, template = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === BT) { template = !template; continue; }
    if (template) { if (ch === '\\') i += 1; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[') depth += 1;
    else if (ch === ']') { depth -= 1; if (!depth) return text.slice(open, i + 1); }
  }
  throw new Error('unterminated array: ' + marker);
}
const evalArray = (literal) => Function('"use strict"; return (' + literal + ')')();
const legacyNews = evalArray(getArray(source, 'const newsData = ['));
const legacyColumns = evalArray(getArray(source, 'const columnData = ['));
assert(legacyNews.length > 0 && legacyColumns.length > 0, '従来形式の記事が空です');

// --- REDESIGN.md の仕様どおりに3ファイルを組み立てる ---
const newsMeta = legacyNews.map((a) => ({
  id: a.id, title: a.title, date: a.date, time: a.time ?? '',
  tag: a.tag ?? '', tagColor: a.tagColor ?? '', borderColor: a.borderColor ?? '', desc: a.desc ?? '',
}));
const columnMeta = legacyColumns.map((a) => ({
  id: a.id, title: a.title, date: a.date, category: a.category ?? '',
  icon: a.icon ?? '', colorClass: a.colorClass ?? '', desc: a.desc ?? '',
}));
const toBodies = (items) => items.map((a) => ({ id: a.id, content: a.content }));

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tenmei-sync-json-eq-'));
try {
  const jsonSourceDir = path.join(tempRoot, 'tenmei-mori');
  const jsonDataDir = path.join(jsonSourceDir, 'assets', 'data');
  fs.mkdirSync(jsonDataDir, { recursive: true });
  // 色定義はJSON化後もindex.htmlから読むため、元のindex.htmlをそのまま置く
  fs.writeFileSync(path.join(jsonSourceDir, 'index.html'), source, 'utf8');
  const indexFile = path.join(jsonDataDir, 'articles-index.json');
  const newsFile = path.join(jsonDataDir, 'news-articles.json');
  const columnFile = path.join(jsonDataDir, 'column-articles.json');
  fs.writeFileSync(indexFile, JSON.stringify({ schemaVersion: 1, news: newsMeta, columns: columnMeta }), 'utf8');
  fs.writeFileSync(newsFile, JSON.stringify({ schemaVersion: 1, articles: toBodies(legacyNews) }), 'utf8');
  fs.writeFileSync(columnFile, JSON.stringify({ schemaVersion: 1, articles: toBodies(legacyColumns) }), 'utf8');

  const dashboardHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const legacyDashboard = path.join(tempRoot, 'dashboard-legacy.html');
  const jsonDashboard = path.join(tempRoot, 'dashboard-json.html');
  fs.writeFileSync(legacyDashboard, dashboardHtml, 'utf8');
  fs.writeFileSync(jsonDashboard, dashboardHtml, 'utf8');

  const syncScript = path.join(root, 'scripts', 'sync-tenmei-data.mjs');
  const cleanEnv = (extra) => {
    const env = { ...process.env, ...extra };
    for (const key of [...Object.keys(env)]) {
      if (key.startsWith('TENMEI_')) delete env[key];
    }
    return { ...env, ...extra };
  };
  const runSync = (env) => spawnSync(process.execPath, [syncScript], { cwd: root, env, encoding: 'utf8' });

  const legacyResult = runSync(cleanEnv({ TENMEI_SOURCE_FILE: sourceFile, DASHBOARD_FILE: legacyDashboard }));
  assert.strictEqual(legacyResult.status, 0, '従来形式での同期に失敗: ' + (legacyResult.stderr || legacyResult.stdout));
  const legacyLog = JSON.parse(legacyResult.stdout.trim());
  assert.strictEqual(legacyLog.sourceMode, 'index-html', '従来形式では sourceMode=index-html になります');

  const jsonResult = runSync(cleanEnv({
    TENMEI_SOURCE_FILE: path.join(jsonSourceDir, 'index.html'),
    DASHBOARD_FILE: jsonDashboard,
    TENMEI_ARTICLES_INDEX_FILE: indexFile,
    TENMEI_NEWS_ARTICLES_FILE: newsFile,
    TENMEI_COLUMN_ARTICLES_FILE: columnFile,
  }));
  assert.strictEqual(jsonResult.status, 0, 'JSON形式での同期に失敗: ' + (jsonResult.stderr || jsonResult.stdout));
  const jsonLog = JSON.parse(jsonResult.stdout.trim());
  assert.strictEqual(jsonLog.sourceMode, 'json', 'JSON形式では sourceMode=json になります');
  assert.deepStrictEqual(
    { news: jsonLog.news, columns: jsonLog.columns, total: jsonLog.total, latestNews: jsonLog.latestNews, latestColumn: jsonLog.latestColumn },
    { news: legacyLog.news, columns: legacyLog.columns, total: legacyLog.total, latestNews: legacyLog.latestNews, latestColumn: legacyLog.latestColumn },
    '両形式の同期サマリーが一致します',
  );

  const legacyBytes = fs.readFileSync(legacyDashboard);
  const jsonBytes = fs.readFileSync(jsonDashboard);
  assert(legacyBytes.equals(jsonBytes), '両形式の同期結果（ダッシュボードindex.html）がバイト単位で一致します');

  // --- 部分存在はエラーになり、ダッシュボードを書き換えない ---
  const partialDashboard = path.join(tempRoot, 'dashboard-partial.html');
  fs.writeFileSync(partialDashboard, dashboardHtml, 'utf8');
  const partialResult = runSync(cleanEnv({
    TENMEI_SOURCE_FILE: path.join(jsonSourceDir, 'index.html'),
    DASHBOARD_FILE: partialDashboard,
    TENMEI_ARTICLES_INDEX_FILE: indexFile,
    TENMEI_NEWS_ARTICLES_FILE: path.join(tempRoot, 'missing-news-articles.json'),
    TENMEI_COLUMN_ARTICLES_FILE: columnFile,
  }));
  assert.notStrictEqual(partialResult.status, 0, 'JSONが一部だけでは同期を失敗させます');
  assert.match(partialResult.stderr || '', /3ファイル揃うまで同期しません/, '部分存在時は不足ファイルを示して止まります');
  assert.strictEqual(fs.readFileSync(partialDashboard, 'utf8'), dashboardHtml, '失敗した同期はダッシュボードを書き換えません');

  console.log('JSON形式と従来形式の同期結果一致テストに合格しました。');
  console.log(JSON.stringify({
    news: legacyLog.news,
    columns: legacyLog.columns,
    total: legacyLog.total,
    byteIdentical: legacyBytes.equals(jsonBytes),
    partialJsonRejected: true,
  }, null, 2));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
