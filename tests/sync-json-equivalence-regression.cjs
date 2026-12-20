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

// 本体の記事データは、移行前はindex.html内の配列、移行後はassets/data/のJSON3ファイル。
// どちらからでも同じ形（メタ＋contentの配列）に揃えて基準データにする。
const sourceDir = path.dirname(sourceFile);
const sourceJsonPaths = [
  path.join(sourceDir, 'assets', 'data', 'articles-index.json'),
  path.join(sourceDir, 'assets', 'data', 'news-articles.json'),
  path.join(sourceDir, 'assets', 'data', 'column-articles.json'),
];
const existingSourceJson = sourceJsonPaths.map((file) => fs.existsSync(file));
assert(!existingSourceJson.some(Boolean) || existingSourceJson.every(Boolean), '本体の記事JSONが一部だけ存在します。3ファイル揃うまで検査しません。');
function loadDatasetFromJson() {
  const index = JSON.parse(fs.readFileSync(sourceJsonPaths[0], 'utf8'));
  assert.strictEqual(index.schemaVersion, 1, '本体articles-index.json の schemaVersion が1ではありません。');
  const merge = (metas, bodyFile, label) => {
    const bodies = JSON.parse(fs.readFileSync(bodyFile, 'utf8'));
    assert.strictEqual(bodies.schemaVersion, 1, `${bodyFile} の schemaVersion が1ではありません。`);
    assert(Array.isArray(bodies.articles), `${bodyFile} の articles が配列ではありません。`);
    const byId = new Map();
    for (const body of bodies.articles) {
      assert(!byId.has(body.id), `${label} ID ${body.id} が本体JSONで重複しています。`);
      byId.set(body.id, body.content);
    }
    const metaIds = new Set(metas.map((meta) => meta.id));
    assert.strictEqual(metaIds.size, metas.length, `${label}の索引に重複idがあります。`);
    for (const id of byId.keys()) assert(metaIds.has(id), `${label} ID ${id} の本文が本体JSONにだけ存在します。`);
    return metas.map((meta) => {
      assert(byId.has(meta.id), `${label} ID ${meta.id} の本文が本体JSONにありません。`);
      return { ...meta, content: byId.get(meta.id) };
    });
  };
  return {
    news: merge(index.news, sourceJsonPaths[1], 'ニュース'),
    columns: merge(index.columns, sourceJsonPaths[2], 'コラム'),
  };
}
function loadDatasetFromLegacy() {
  return {
    news: evalArray(getArray(source, 'const newsData = [')),
    columns: evalArray(getArray(source, 'const columnData = [')),
  };
}
const dataset = existingSourceJson.every(Boolean) ? loadDatasetFromJson() : loadDatasetFromLegacy();
const legacyNews = dataset.news;
const legacyColumns = dataset.columns;
assert(legacyNews.length > 0 && legacyColumns.length > 0, '基準データの記事が空です');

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

  // 従来形式の入力は一時ディレクトリに再構成する（assets/data/を置かないことで従来形式として読ませる）。
  // 本体が移行前形式ならそのindex.htmlをそのまま使い、移行後形式なら基準データの配列を末尾に差し込む。
  const legacySourceDir = path.join(tempRoot, 'tenmei-legacy');
  fs.mkdirSync(legacySourceDir, { recursive: true });
  let legacySourceText = source;
  if (!source.includes('const newsData = [')) {
    const injection = `<script>const newsData = ${JSON.stringify(legacyNews)};const columnData = ${JSON.stringify(legacyColumns)};</script>`;
    const bodyClose = source.lastIndexOf('</body>');
    assert(bodyClose >= 0, '本体index.htmlに</body>が見つかりません。');
    legacySourceText = source.slice(0, bodyClose) + injection + source.slice(bodyClose);
  }
  fs.writeFileSync(path.join(legacySourceDir, 'index.html'), legacySourceText, 'utf8');

  // 同期スクリプトは翻訳manifest・言語別curated・監視healthのBlobも記録するため、
  // 両フィクスチャへ同じスナップショットファイルを複製する。
  for (const fixtureDir of [jsonSourceDir, legacySourceDir]) {
    const translationsDir = path.join(fixtureDir, 'assets', 'data', 'static-translations');
    fs.mkdirSync(translationsDir, { recursive: true });
    for (const name of fs.readdirSync(path.join(sourceDir, 'assets', 'data', 'static-translations'))) {
      fs.copyFileSync(path.join(sourceDir, 'assets', 'data', 'static-translations', name), path.join(translationsDir, name));
    }
    fs.mkdirSync(path.join(fixtureDir, 'status', 'public'), { recursive: true });
    fs.copyFileSync(path.join(sourceDir, 'status', 'health-history.json'), path.join(fixtureDir, 'status', 'health-history.json'));
    fs.copyFileSync(path.join(sourceDir, 'status', 'public', 'health-history.json'), path.join(fixtureDir, 'status', 'public', 'health-history.json'));
    fs.copyFileSync(path.join(sourceDir, 'status', 'public', 'health.json'), path.join(fixtureDir, 'status', 'public', 'health.json'));
  }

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

  const legacyResult = runSync(cleanEnv({ TENMEI_SOURCE_FILE: path.join(legacySourceDir, 'index.html'), DASHBOARD_FILE: legacyDashboard }));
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

  // 記事JSONのBlob metaは従来形式フィクスチャに実ファイルが無いため記録が据え置かれる。
  // 記事データ自体の同等性を見るため、source snapshot meta行を除いてバイト比較する。
  const stripSnapshotMeta = (file) => fs.readFileSync(file, 'utf8').replace(/<meta name="tenmei-source-[^>]*>\n/g, '');
  const legacyBytes = stripSnapshotMeta(legacyDashboard);
  const jsonBytes = stripSnapshotMeta(jsonDashboard);
  assert.strictEqual(legacyBytes, jsonBytes, '両形式の同期結果（source snapshot metaを除く）がバイト単位で一致します');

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
    byteIdenticalExceptSnapshotMeta: legacyBytes === jsonBytes,
    partialJsonRejected: true,
  }, null, 2));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
