import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SOURCE_FILE = process.env.TENMEI_SOURCE_FILE || '../tenmei-mori/index.html';
const DASHBOARD_FILE = process.env.DASHBOARD_FILE || 'index.html';
const source = fs.readFileSync(SOURCE_FILE, 'utf8');
let dashboard = fs.readFileSync(DASHBOARD_FILE, 'utf8');
const BT = String.fromCharCode(96);

function getArray(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) throw new Error('source marker not found: ' + marker);
  const open = text.indexOf('[', start);
  let depth = 0, quote = null, escaped = false, template = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === BT) { template = !template; continue; }
    if (template) { if (ch === '\\') i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (!depth) return text.slice(open, i + 1); }
  }
  throw new Error('unterminated array: ' + marker);
}

function evalArray(literal) {
  return Function('"use strict"; return (' + literal + ')')();
}

function getObject(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) throw new Error('source marker not found: ' + marker);
  const open = text.indexOf('{', start);
  let depth = 0, quote = null, escaped = false, template = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === BT) { template = !template; continue; }
    if (template) { if (ch === '\\') i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (!depth) return text.slice(open, i + 1); }
  }
  throw new Error('unterminated object: ' + marker);
}

const HTML_VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const HTML_NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', times: '×', middot: '·', bull: '•', copy: '©', reg: '®', yen: '¥' };
function decodeHtmlEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const codePoint = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      try { return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match; } catch { return match; }
    }
    return HTML_NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}
// 本体の countArticleCharacters() と同じ基準でDOM textContent相当を数え、属性・コメント・.ai-image-disclosureを除いて空白を除去する。
function visibleChars(html) {
  const input = String(html || '');
  let text = '';
  const skippedTags = [];
  let index = 0;
  while (index < input.length) {
    if (input[index] !== '<') {
      const nextTag = input.indexOf('<', index);
      const end = nextTag < 0 ? input.length : nextTag;
      if (!skippedTags.length) text += decodeHtmlEntities(input.slice(index, end));
      index = end;
      continue;
    }
    if (input.startsWith('<!--', index)) {
      const commentEnd = input.indexOf('-->', index + 4);
      index = commentEnd < 0 ? input.length : commentEnd + 3;
      continue;
    }
    let tagEnd = index + 1;
    let quote = null;
    for (; tagEnd < input.length; tagEnd += 1) {
      const char = input[tagEnd];
      if (quote) { if (char === quote) quote = null; continue; }
      if (char === '"' || char === "'") { quote = char; continue; }
      if (char === '>') break;
    }
    if (tagEnd >= input.length) {
      if (!skippedTags.length) text += decodeHtmlEntities(input.slice(index));
      break;
    }
    const token = input.slice(index, tagEnd + 1);
    const match = token.match(/^<\s*(\/?)\s*([a-z][a-z0-9:-]*)\b([\s\S]*?)>$/i);
    if (match) {
      const closing = Boolean(match[1]);
      const tagName = match[2].toLowerCase();
      const attributes = match[3] || '';
      if (skippedTags.length) {
        if (closing) {
          const lastIndex = skippedTags.lastIndexOf(tagName);
          if (lastIndex >= 0) skippedTags.length = lastIndex;
        } else if (!HTML_VOID_TAGS.has(tagName) && !/\/\s*$/.test(attributes)) {
          skippedTags.push(tagName);
        }
      } else if (!closing) {
        const classMatch = attributes.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const classes = classMatch ? (classMatch[1] ?? classMatch[2] ?? '').split(/\s+/) : [];
        if (classes.includes('ai-image-disclosure') && !HTML_VOID_TAGS.has(tagName) && !/\/\s*$/.test(attributes)) skippedTags.push(tagName);
      }
    }
    index = tagEnd + 1;
  }
  return text.replace(/\s+/g, '').length;
}

// 記事データの読み込み: 新しいJSON3ファイルが揃えばJSONを優先し、無ければ従来通り
// index.html 内の配列を読む（移行途中の一時的な混在を避けるため、部分存在はエラーにする）。
// 色定義（COLUMN_TAG_STYLES / NEWS_TAG_COLOR_CLASS_MAP / CSS変数）は当面 index.html から
// 読むため、source の読み込みはどちらの形式でも常に必要。形式の正本は tenmei-mori の REDESIGN.md。
const SOURCE_DIR = process.env.TENMEI_SOURCE_DIR || path.dirname(path.resolve(SOURCE_FILE));
const ARTICLES_INDEX_FILE = process.env.TENMEI_ARTICLES_INDEX_FILE || path.join(SOURCE_DIR, 'assets', 'data', 'articles-index.json');
const NEWS_ARTICLES_FILE = process.env.TENMEI_NEWS_ARTICLES_FILE || path.join(SOURCE_DIR, 'assets', 'data', 'news-articles.json');
const COLUMN_ARTICLES_FILE = process.env.TENMEI_COLUMN_ARTICLES_FILE || path.join(SOURCE_DIR, 'assets', 'data', 'column-articles.json');

function readArticleJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function assertArticleJsonSchema(data, file, expectedKeys) {
  if (!data || data.schemaVersion !== 1) throw new Error(`${file} の schemaVersion が想定外です: ${data && data.schemaVersion}`);
  for (const key of expectedKeys) {
    if (!Array.isArray(data[key])) throw new Error(`${file} の ${key} が配列ではありません`);
  }
}
function mergeArticleBodies(metas, bodies, label, bodyFile) {
  const metaIds = new Set();
  for (const meta of metas) {
    if (metaIds.has(meta.id)) throw new Error(`${label} ID ${meta.id} が索引で重複しています`);
    metaIds.add(meta.id);
  }
  const bodyById = new Map();
  for (const body of bodies) {
    if (bodyById.has(body.id)) throw new Error(`${label} ID ${body.id} が ${bodyFile} で重複しています`);
    if (typeof body.content !== 'string') throw new Error(`${label} ID ${body.id} の content が文字列ではありません`);
    bodyById.set(body.id, body);
  }
  for (const id of bodyById.keys()) {
    if (!metaIds.has(id)) throw new Error(`${label} ID ${id} の本文が ${bodyFile} にだけ存在します（索引にありません）`);
  }
  return metas.map((meta) => {
    const body = bodyById.get(meta.id);
    if (!body) throw new Error(`${label} ID ${meta.id} の本文が ${bodyFile} にありません`);
    return { ...meta, content: body.content };
  });
}
function loadArticlesFromJson() {
  const index = readArticleJson(ARTICLES_INDEX_FILE);
  assertArticleJsonSchema(index, ARTICLES_INDEX_FILE, ['news', 'columns']);
  const newsBodies = readArticleJson(NEWS_ARTICLES_FILE);
  assertArticleJsonSchema(newsBodies, NEWS_ARTICLES_FILE, ['articles']);
  const columnBodies = readArticleJson(COLUMN_ARTICLES_FILE);
  assertArticleJsonSchema(columnBodies, COLUMN_ARTICLES_FILE, ['articles']);
  return {
    newsSource: mergeArticleBodies(index.news, newsBodies.articles, 'ニュース', NEWS_ARTICLES_FILE),
    colSource: mergeArticleBodies(index.columns, columnBodies.articles, 'コラム', COLUMN_ARTICLES_FILE),
  };
}

const articleJsonFiles = [ARTICLES_INDEX_FILE, NEWS_ARTICLES_FILE, COLUMN_ARTICLES_FILE];
const existingArticleJson = articleJsonFiles.map((file) => fs.existsSync(file));
const articleJsonEnvProvided = ['TENMEI_ARTICLES_INDEX_FILE', 'TENMEI_NEWS_ARTICLES_FILE', 'TENMEI_COLUMN_ARTICLES_FILE'].some((key) => process.env[key]);
let newsSource;
let colSource;
let sourceMode;
if (articleJsonEnvProvided || existingArticleJson.every(Boolean)) {
  const missing = articleJsonFiles.filter((file, i) => !existingArticleJson[i]);
  if (missing.length) throw new Error('記事JSONが一部だけ存在します。3ファイル揃うまで同期しません。不足: ' + missing.join(', '));
  ({ newsSource, colSource } = loadArticlesFromJson());
  sourceMode = 'json';
} else if (existingArticleJson.some(Boolean)) {
  const missing = articleJsonFiles.filter((file, i) => !existingArticleJson[i]);
  throw new Error('記事JSONが一部だけ存在します。3ファイル揃うまで同期しません。不足: ' + missing.join(', '));
} else {
  newsSource = evalArray(getArray(source, 'const newsData = ['));
  colSource = evalArray(getArray(source, 'const columnData = ['));
  sourceMode = 'index-html';
}
// 予約公開ゲート: publishAtが未来の記事は、公開時刻までダッシュボードへ
// 取り込まない。件数・総文字数・最新記事の言及が本体サイトの表示と
// 食い違わないようにするためで、公開時刻を過ぎた後の自動同期で入る。
// TENMEI_SYNC_NOWは回帰確認用に同期時刻を固定する。
const syncNow = process.env.TENMEI_SYNC_NOW ? Date.parse(process.env.TENMEI_SYNC_NOW) : Date.now();
if (!Number.isFinite(syncNow)) throw new Error('TENMEI_SYNC_NOWを解釈できません: ' + process.env.TENMEI_SYNC_NOW);
const publishedOnly = (items) => items.filter((item) => {
  const publishTime = item && item.publishAt ? Date.parse(item.publishAt) : NaN;
  return !Number.isFinite(publishTime) || publishTime <= syncNow;
});
newsSource = publishedOnly(newsSource);
colSource = publishedOnly(colSource);
const news = newsSource.map(a => ({id:a.id,title:a.title,date:a.date,time:a.time||'',tag:a.tag||'',tagColor:a.tagColor||'',borderColor:a.borderColor||'',desc:a.desc||'',content:''}));
const cols = colSource.map(a => ({id:a.id,title:a.title,date:a.date,category:a.category||'',icon:a.icon||'',colorClass:a.colorClass||'',desc:a.desc||'',content:''}));
if (!news.length || !cols.length) throw new Error('article arrays are empty');
const latestNews = news.reduce((latest, article) => article.id > latest.id ? article : latest, news[0]);
const latestColumn = cols.reduce((latest, article) => article.id > latest.id ? article : latest, cols[0]);
function assertUniqueIds(items, label) { const ids = items.map(a => a.id); const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i); if (duplicates.length) throw new Error(label + ' に重複IDがあります: ' + [...new Set(duplicates)].join(', ')); }
assertUniqueIds(news, 'ニュース');
assertUniqueIds(cols, 'コラム');

// 色の正本は本サイト index.html の定義そのものを読む。
const columnStyles = Function('"use strict"; return (' + getObject(source, 'const COLUMN_TAG_STYLES = Object.freeze(') + ')')();
const cssVars = Object.fromEntries([...source.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})/g)].map(m => [m[1], m[2]]));
function resolveCssColor(value) {
  const raw = String(value || '').trim();
  const m = raw.match(/^var\(--([a-z0-9-]+)\)$/);
  return m ? (cssVars[m[1]] || raw) : raw;
}

// 記事データの分類色は本体側のTailwind色を尊重しつつ、分析画面では天命乃杜の共通パレットへ正規化する。
const dashboardColorMap = {
  '#1d4ed8': '#7188a4', '#2563eb': '#7188a4', '#3b82f6': '#7188a4',
  '#2c5282': '#7188a4', '#b91c1c': '#8f252b', '#dc2626': '#8f252b',
  '#ef4444': '#8f252b', '#a63b32': '#8f252b', '#8b2621': '#8f252b',
  '#0f766e': '#718b7b', '#047857': '#718b7b', '#16a34a': '#718b7b',
  '#15803d': '#718b7b', '#4a7c59': '#718b7b', '#95a5a6': '#786e67',
  '#b45309': '#9b793d', '#a16207': '#9b793d', '#d97706': '#c4a059',
  '#e67e22': '#c4a059', '#7e22ce': '#8b7898', '#9333ea': '#8b7898',
  '#be185d': '#8b7898', '#db2777': '#8b7898', '#4b3fa4': '#8b7898',
  '#2c3e50': '#55443a', '#4b5563': '#786e67', '#7f8c8d': '#786e67'
};
const approvedDashboardColors = new Set([
  '#302923', '#8f252b', '#c4a059', '#d5b16b', '#55443a', '#786e67',
  '#f7f2ed', '#e7ded7', '#718b7b', '#7188a4', '#8b7898', '#ead8c8',
  '#9b793d', '#5f1717', '#89631f', '#fffdfb'
]);
function normalizeDashboardColor(value) {
  const color = String(value || '').trim().toLowerCase();
  const normalized = dashboardColorMap[color] || color;
  return approvedDashboardColors.has(normalized) ? normalized : '#786e67';
}
// 同じカテゴリでも記事ごとに色クラスが変わる場合がある。
// 記事データ側の colorClass はそのまま保持し、カテゴリ集計図では最新記事の色を代表色にする。
const catColors = {};
for (const a of [...cols].sort((left, right) => right.id - left.id)) {
  if (!a.category) continue;
  const style = columnStyles[a.colorClass];
  if (!style || !style.text) throw new Error('unknown site column style: ' + a.colorClass);
  const color = normalizeDashboardColor(resolveCssColor(style.text));
  if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) throw new Error('unresolved site column color: ' + a.colorClass + ' -> ' + color);
  if (!catColors[a.category]) catColors[a.category] = color;
}
const newsColorMap = Function('"use strict"; return (' + getObject(source, 'const NEWS_TAG_COLOR_CLASS_MAP = Object.freeze(') + ')')();
const newsClassColors = {};
for (const [tagColor, colorClass] of Object.entries(newsColorMap)) {
  const match = source.match(new RegExp('\\.' + colorClass + '\\s*\\{[^}]*?color\\s*:\\s*(#[0-9a-fA-F]{3,8})', 'm'));
  if (match) newsClassColors[tagColor] = match[1];
}
// タグの色が履歴の途中で変更された場合も、最新記事の色を集計図の代表色として使う。
const tagColors = {};
for (const a of [...news].sort((left, right) => right.id - left.id)) {
  if (!a.tag) continue;
  const colorClass = newsColorMap[a.tagColor];
  const color = normalizeDashboardColor(newsClassColors[a.tagColor]);
  if (!colorClass || !color) throw new Error('unknown site news tag color: ' + a.tag + ' / ' + a.tagColor);
  if (!tagColors[a.tag]) tagColors[a.tag] = color;
}
// 本文文字数は毎回、本体の countArticleCharacters() と同じ基準で全件再計算し、過去の固定値を再利用しない。
function contentHash(html) { return crypto.createHash('sha256').update(String(html || ''), 'utf8').digest('hex'); }
const newsContentHashes = Object.fromEntries(newsSource.map(a => [String(a.id), contentHash(a.content)]));
const colContentHashes = Object.fromEntries(colSource.map(a => [String(a.id), contentHash(a.content)]));
const newsChars = Object.fromEntries(newsSource.map(a => [String(a.id), visibleChars(a.content)]));
const colChars = Object.fromEntries(colSource.map(a => [String(a.id), visibleChars(a.content)]));

// 「洞察・考察」は記事データとは別の分析資産。現行49件の文章を一文字も失わない。
// 自動同期で index.html の配列を書き換えても、既存49件の文章を一文字も失わない。
// 元サイトにこの分析文章の正本が存在しないため、現在のダッシュボード文を保護対象として扱う。
function extractInsights(text) {
  const re = /<div class="chart-desc"><div class="chart-desc-title">▍ 洞察・考察<\/div><div class="chart-desc-copy">([\s\S]*?)<\/div><\/div>/g;
  return [...text.matchAll(re)].map(m => m[1]);
}
const insightsBefore = extractInsights(dashboard);
if (!insightsBefore.length) throw new Error('洞察・考察が見つかりません');
if (insightsBefore.length !== 49) throw new Error(`洞察・考察の件数が想定外です（現行49件の洞察・考察を維持する想定）: ${insightsBefore.length}`);
const insightCharsBefore = insightsBefore.reduce((sum, text) => sum + visibleChars(text), 0);

// Comprehensive Analysis も分析資産として完全保護する。
function extractComprehensive(text) {
  const start = text.indexOf('  <!-- MEGA SUMMARY -->');
  if (start < 0) throw new Error('Comprehensive Analysis が見つかりません');
  const end = text.indexOf('<script', start);
  if (end < 0) throw new Error('Comprehensive Analysis の終端が見つかりません');
  return text.slice(start, end);
}
const comprehensiveBefore = extractComprehensive(dashboard);
const comprehensiveCharsBefore = visibleChars(comprehensiveBefore);
if (comprehensiveCharsBefore < 3000) throw new Error('Comprehensive Analysis の本文が想定より短すぎます: ' + comprehensiveCharsBefore);

function replaceArray(text, declaration, value) {
  const start = text.indexOf(declaration);
  if (start < 0) throw new Error('dashboard declaration not found: ' + declaration);
  const open = text.indexOf('[', start);
  let depth=0, quote=null, escaped=false, template=false;
  for (let i=open;i<text.length;i++) {
    const ch=text[i];
    if (quote) { if (escaped){escaped=false;continue;} if(ch==='\\'){escaped=true;continue;} if(ch===quote)quote=null; continue; }
    if(ch===BT){template=!template;continue;}
    if(template){if(ch==='\\')i++;continue;}
    if(ch==='"'||ch==="'"){quote=ch;continue;}
    if(ch==='[')depth++; else if(ch===']'){depth--;if(!depth)return text.slice(0,open)+value+text.slice(i+1);}
  }
  throw new Error('unterminated dashboard array');
}

function replaceObject(text, declaration, value) {
  const start=text.indexOf(declaration);
  if(start<0)throw new Error('dashboard declaration not found: '+declaration);
  const open=text.indexOf('{',start);
  let depth=0,quote=null,escaped=false;
  for(let i=open;i<text.length;i++){
    const ch=text[i];
    if(quote){if(escaped){escaped=false;continue;}if(ch==='\\'){escaped=true;continue;}if(ch===quote)quote=null;continue;}
    if(ch==='"'||ch==="'"){quote=ch;continue;}
    if(ch==='{')depth++;else if(ch==='}'){depth--;if(!depth)return text.slice(0,open)+value+text.slice(i+1);}
  }
  throw new Error('unterminated dashboard object');
}

dashboard=replaceArray(dashboard,'const newsData = [',JSON.stringify(news,null,2));
dashboard=replaceArray(dashboard,'const colData = [',JSON.stringify(cols,null,2));
dashboard=replaceObject(dashboard,'const newsChars = {',JSON.stringify(newsChars));
dashboard=replaceObject(dashboard,'const colChars = {',JSON.stringify(colChars));
if (!dashboard.includes('const newsContentHashes = {')) dashboard=dashboard.replace('const newsChars = {','const newsContentHashes = '+JSON.stringify(newsContentHashes)+';\nconst newsChars = {'); else dashboard=replaceObject(dashboard,'const newsContentHashes = {',JSON.stringify(newsContentHashes));
if (!dashboard.includes('const colContentHashes = {')) dashboard=dashboard.replace('const colChars = {','const colContentHashes = '+JSON.stringify(colContentHashes)+';\nconst colChars = {'); else dashboard=replaceObject(dashboard,'const colContentHashes = {',JSON.stringify(colContentHashes));
dashboard=replaceObject(dashboard,'const catColors = {',JSON.stringify(catColors,null,2));
dashboard=replaceObject(dashboard,'const tagColors = {',JSON.stringify(tagColors,null,2));

function parseDashboardArray(text, declaration) { return evalArray(getArray(text, declaration)); }
function assertArticleSync(sourceItems, dashboardItems, label, fields) {
  if (sourceItems.length !== dashboardItems.length) throw new Error(label + '件数が一致しません: source=' + sourceItems.length + ', dashboard=' + dashboardItems.length);
  const dashboardById = new Map(dashboardItems.map(a => [a.id, a]));
  for (const sourceArticle of sourceItems) {
    const d = dashboardById.get(sourceArticle.id);
    if (!d) throw new Error(label + ' ID ' + sourceArticle.id + ' がダッシュボードにありません');
    for (const field of fields) if (String(sourceArticle[field] ?? '') !== String(d[field] ?? '')) throw new Error(label + ' ID ' + sourceArticle.id + ' の ' + field + ' が一致しません');
  }
}
const syncedNews=parseDashboardArray(dashboard,'const newsData = [');
const syncedCols=parseDashboardArray(dashboard,'const colData = [');
assertArticleSync(newsSource,syncedNews,'ニュース',['id','title','date','time','tag','tagColor','borderColor','desc']);
assertArticleSync(colSource,syncedCols,'コラム',['id','title','date','category','icon','colorClass','desc']);
if (Math.max(...syncedNews.map(a=>a.id)) !== latestNews.id) throw new Error('最新ニュースIDが同期後に一致しません');
if (Math.max(...syncedCols.map(a=>a.id)) !== latestColumn.id) throw new Error('最新コラムIDが同期後に一致しません');

// 最終防衛線: 同期前後で洞察・考察の件数・本文を完全一致させる。
// 文字数の減少も許可しない。1文字でも失われたら workflow 自体を失敗させる。
const insightsAfter = extractInsights(dashboard);
if (insightsAfter.length !== insightsBefore.length) {
  throw new Error(`洞察・考察の件数が同期前後で変化しました: ${insightsBefore.length} -> ${insightsAfter.length}`);
}
for (let i = 0; i < insightsBefore.length; i++) {
  if (insightsAfter[i] !== insightsBefore[i]) {
    throw new Error(`洞察・考察 #${i + 1} の本文が同期中に変更・欠落しました`);
  }
}
const insightCharsAfter = insightsAfter.reduce((sum, text) => sum + visibleChars(text), 0);
if (insightCharsAfter < insightCharsBefore) {
  throw new Error(`洞察・考察の文字数が減少しました: ${insightCharsBefore} -> ${insightCharsAfter}`);
}
if (insightCharsAfter !== insightCharsBefore) {
  throw new Error(`洞察・考察の文字数が変化しました: ${insightCharsBefore} -> ${insightCharsAfter}`);
}



const comprehensiveAfter = extractComprehensive(dashboard);
const comprehensiveCharsAfter = visibleChars(comprehensiveAfter);
if (comprehensiveAfter !== comprehensiveBefore) {
  throw new Error('Comprehensive Analysis の本文が同期中に変更・欠落しました');
}
if (comprehensiveCharsAfter !== comprehensiveCharsBefore) {
  throw new Error(`Comprehensive Analysis の文字数が変化しました: ${comprehensiveCharsBefore} -> ${comprehensiveCharsAfter}`);
}

function setDashboardMeta(text, name, value) {
  if (value === undefined || value === null || value === '') return text;
  const stringValue = String(value);
  if (/["<>]/.test(stringValue)) throw new Error('invalid dashboard meta value for ' + name);
  const tag = '<meta name="' + name + '" content="' + stringValue + '">';
  const pattern = new RegExp("<meta\\s+name=[\"']" + name + "[\"'][^>]*>", 'i');
  if (pattern.test(text)) return text.replace(pattern, tag);
  const headEnd = text.indexOf('</head>');
  if (headEnd < 0) throw new Error('dashboard <head> not found while writing source snapshot');
  return text.slice(0, headEnd) + '  ' + tag + '\n' + text.slice(headEnd);
}
function setSourceSnapshotMeta(text, name, value) {
  if (!value) return text;
  if (!/^[0-9a-f]{40}$/i.test(value)) throw new Error('invalid source snapshot SHA for ' + name);
  return setDashboardMeta(text, name, value);
}
// 本体ファイルのGit Blob SHAを、ワークフローから渡される環境変数が無い場合も
// 同期スクリプト自身で算出できるようにする（git blob形式: "blob <bytes>\0" + 内容）。
function sourceBlobSha(file) {
  if (!file || !fs.existsSync(file)) return undefined;
  const buffer = fs.readFileSync(file);
  return crypto.createHash('sha1').update(Buffer.from('blob ' + buffer.length + '\0')).update(buffer).digest('hex');
}
function readSourceJsonIfExists(file) {
  if (!file || !fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
const sourceManifestFile = process.env.TENMEI_MANIFEST_FILE || path.join(SOURCE_DIR, 'assets', 'data', 'static-translations', 'manifest.json');
const sourceManifest = readSourceJsonIfExists(sourceManifestFile);
if (!sourceManifest) throw new Error('source translation manifest not found: ' + sourceManifestFile);
// 翻訳辞書は言語別ファイル curated.<lang>.json に分割されている。manifest の
// curatedFiles を正本として各ファイルの Blob SHA を meta へ記録し、旧 curated.json は参照しない。
const sourceTranslationDir = path.dirname(sourceManifestFile);
const curatedFiles = sourceManifest.curatedFiles && typeof sourceManifest.curatedFiles === 'object'
  ? sourceManifest.curatedFiles
  : Object.fromEntries((sourceManifest.languages || []).map((language) => [language, 'curated.' + language + '.json']));
const curatedBlobFields = Object.entries(curatedFiles).map(([language, fileName]) => [
  'tenmei-source-curated-' + language + '-blob',
  sourceBlobSha(path.join(sourceTranslationDir, fileName))
]);
const translationEntryCount = Number.isInteger(sourceManifest.entryCount) ? sourceManifest.entryCount : undefined;
const curatedEntryCount = Number.isInteger(sourceManifest.curatedEntryCount) ? sourceManifest.curatedEntryCount : undefined;
const sourceSnapshotFields = [
  ['tenmei-source-commit', process.env.TENMEI_SOURCE_COMMIT],
  ['tenmei-source-index-blob', process.env.TENMEI_SOURCE_INDEX_BLOB || sourceBlobSha(SOURCE_FILE)],
  ['tenmei-source-articles-index-blob', sourceBlobSha(ARTICLES_INDEX_FILE)],
  ['tenmei-source-news-articles-blob', sourceBlobSha(NEWS_ARTICLES_FILE)],
  ['tenmei-source-column-articles-blob', sourceBlobSha(COLUMN_ARTICLES_FILE)],
  ['tenmei-source-health-history-blob', process.env.TENMEI_SOURCE_HEALTH_HISTORY_BLOB || sourceBlobSha(path.join(SOURCE_DIR, 'status', 'health-history.json'))],
  ['tenmei-source-public-health-history-blob', sourceBlobSha(path.join(SOURCE_DIR, 'status', 'public', 'health-history.json'))],
  ['tenmei-source-health-current-blob', process.env.TENMEI_SOURCE_HEALTH_CURRENT_BLOB || sourceBlobSha(path.join(SOURCE_DIR, 'status', 'public', 'health.json'))],
  ...curatedBlobFields,
  ['tenmei-source-manifest-blob', sourceBlobSha(sourceManifestFile)]
];
// 基準コミットだけは環境変数が無い場合に記録を据え置く（Blob SHAはファイルから算出する）。
// 記事JSONのBlobはJSON形式のときだけ必須（従来形式には実ファイルが無い）。
const articleBlobFields = new Set(['tenmei-source-articles-index-blob', 'tenmei-source-news-articles-blob', 'tenmei-source-column-articles-blob']);
const missingBlobFields = sourceSnapshotFields.filter(([name, value]) => name !== 'tenmei-source-commit' && !value && (sourceMode === 'json' || !articleBlobFields.has(name)));
if (missingBlobFields.length) throw new Error('source snapshot files are incomplete: ' + missingBlobFields.map(([name]) => name).join(', '));
for (const [name, value] of sourceSnapshotFields) dashboard = setSourceSnapshotMeta(dashboard, name, value);
// 記事数・翻訳系metaも本体のその時点の値へ毎回追随させる（手作業更新を不要にする）。
const dashboardMetaFields = [
  ['tenmei-source-news-count', news.length],
  ['tenmei-source-column-count', cols.length],
  ['tenmei-source-translation-fingerprint', sourceManifest && sourceManifest.sourceFingerprint],
  ['tenmei-source-translation-entry-count', translationEntryCount],
  ['tenmei-source-curated-entry-count', curatedEntryCount],
  ['tenmei-source-unreviewed-count', translationEntryCount !== undefined && curatedEntryCount !== undefined ? translationEntryCount - curatedEntryCount : undefined],
  ['tenmei-source-translation-generation-version', Number.isInteger(sourceManifest.curatedGenerationVersion) ? sourceManifest.curatedGenerationVersion : undefined],
  ['tenmei-source-translation-language-count', sourceManifest && Array.isArray(sourceManifest.languages) ? sourceManifest.languages.length : undefined]
];
for (const [name, value] of dashboardMetaFields) dashboard = setDashboardMeta(dashboard, name, value);
// ヘッダーの確認基準表示も基準コミットへ追随させる。日付は基準コミットの
// コミット日時（ワークフローが渡す場合）を日本時間に直したものを使う。
// ワークフローが日時を渡さない場合は、同期を実行した日（日本時間）を
// 確認基準日として使う（渡されないことを理由にヘッダーを据え置かない）。
if (process.env.TENMEI_SOURCE_COMMIT) {
  const commitDate = process.env.TENMEI_SOURCE_COMMIT_DATE ? new Date(process.env.TENMEI_SOURCE_COMMIT_DATE) : new Date();
  if (Number.isNaN(commitDate.getTime())) throw new Error('invalid TENMEI_SOURCE_COMMIT_DATE');
  const jstDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(commitDate);
  const parseArticleDate = (value) => { const [y, m, d] = String(value).split('/').map(Number); return Date.UTC(y, m - 1, d); };
  const latestArticleTime = Math.max(...[...news, ...cols].map((a) => parseArticleDate(a.date)));
  const latestDate = new Date(latestArticleTime).toISOString().slice(0, 10);
  const headerLine = 'GitHub本体リポジトリ確認基準：' + jstDate + ' · ' + process.env.TENMEI_SOURCE_COMMIT.slice(0, 7)
    + ' · 記事データ最新公開：' + latestDate + '（社務所だより ID' + latestNews.id + '／神籤草子 ID' + latestColumn.id + '）';
  const headerPattern = /GitHub本体リポジトリ確認基準：[^<]*/;
  if (!headerPattern.test(dashboard)) throw new Error('dashboard header source line not found');
  dashboard = dashboard.replace(headerPattern, headerLine);
}

// 見出し級の数値（総件数・総文字数・平均・対象期間・最新記事の文字数など）は
// 記事データから機械的に算出できるため、自動同期でも実データへ追随させる。
// これにより、本文改訂で文字数が変わっても総合分析・洞察の見出し数値が
// 古いまま残る矛盾を防ぐ。解釈を含む文章そのものは書き換えず、
// 数字だけを置換したことを数字マスク比較で保証する。
function updateNarrativeNumbers(text) {
  const formatNumber = (value) => Math.round(value).toLocaleString('en-US');
  const sumChars = (charsMap) => Object.values(charsMap).reduce((sum, value) => sum + value, 0);
  const newsCharsTotal = sumChars(newsChars);
  const colCharsTotal = sumChars(colChars);
  const totalChars = newsCharsTotal + colCharsTotal;
  const totalCount = news.length + cols.length;
  const parseDate = (value) => { const [y, m, d] = String(value).split('/').map(Number); return Date.UTC(y, m - 1, d); };
  const allTimes = [...news, ...cols].map((a) => parseDate(a.date));
  const startTime = Math.min(...allTimes);
  const endTime = Math.max(...allTimes);
  const inclusiveDays = Math.round((endTime - startTime) / 86400000) + 1;
  const japaneseDate = (time) => { const d = new Date(time); return d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日'; };
  const medianChars = (charsMap) => {
    const sorted = Object.values(charsMap).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const percent = (part, whole) => (Math.round(part / whole * 1000) / 10).toFixed(1);
  const replacements = [
    [/<dd id="print-total-summary">\d+記事・[\d,]+字<\/dd>/,
      '<dd id="print-total-summary">' + totalCount + '記事・' + formatNumber(totalChars) + '字</dd>'],
    [/<dd id="print-period-summary">\d+年\d+月\d+日〜\d+年\d+月\d+日（\d+日間）<\/dd>/,
      '<dd id="print-period-summary">' + japaneseDate(startTime) + '〜' + japaneseDate(endTime) + '（' + inclusiveDays + '日間）</dd>'],
    [/"label":"全記事データ（\d+件）"/, '"label":"全記事データ（' + totalCount + '件）"'],
    [/\d{4}年\d+月\d+日から\d{4}年\d+月\d+日までの\d+日間に、社務所だより（ニュース）\d+本・神籤草子（コラム）\d+本、合計\d+本/,
      japaneseDate(startTime) + 'から' + japaneseDate(endTime) + 'までの' + inclusiveDays + '日間に、社務所だより（ニュース）' + news.length + '本・神籤草子（コラム）' + cols.length + '本、合計' + totalCount + '本'],
    [/本文総文字数は[\d,]+字で、ニュース[\d,]+字・コラム[\d,]+字。平均はニュース約[\d,]+字、コラム約[\d,]+字、全体約[\d,]+字。/,
      '本文総文字数は' + formatNumber(totalChars) + '字で、ニュース' + formatNumber(newsCharsTotal) + '字・コラム' + formatNumber(colCharsTotal) + '字。平均はニュース約' + formatNumber(newsCharsTotal / news.length) + '字、コラム約' + formatNumber(colCharsTotal / cols.length) + '字、全体約' + formatNumber(totalChars / totalCount) + '字。'],
    [/累積文字数はニュース[\d,]+字、コラム[\d,]+字、合計[\d,]+字。/,
      '累積文字数はニュース' + formatNumber(newsCharsTotal) + '字、コラム' + formatNumber(colCharsTotal) + '字、合計' + formatNumber(totalChars) + '字。'],
    [/平均はニュース約[\d,]+字、コラム約[\d,]+字、全体約[\d,]+字となる。/,
      '平均はニュース約' + formatNumber(newsCharsTotal / news.length) + '字、コラム約' + formatNumber(colCharsTotal / cols.length) + '字、全体約' + formatNumber(totalChars / totalCount) + '字となる。'],
    [/ニュースが全体文字数の約[\d.]+%、コラムが約[\d.]+%を占める構成で、記事数の比率（約[\d.]+%対[\d.]+%）/,
      'ニュースが全体文字数の約' + percent(newsCharsTotal, totalChars) + '%、コラムが約' + percent(colCharsTotal, totalChars) + '%を占める構成で、記事数の比率（約' + percent(news.length, totalCount) + '%対' + percent(cols.length, totalCount) + '%）'],
    [/ニュースは総文字数の約[\d.]+%、コラムは約[\d.]+%。/,
      'ニュースは総文字数の約' + percent(newsCharsTotal, totalChars) + '%、コラムは約' + percent(colCharsTotal, totalChars) + '%。'],
    [/ニュース平均は約[\d,]+字、コラムは約[\d,]+字である。/,
      'ニュース平均は約' + formatNumber(newsCharsTotal / news.length) + '字、コラムは約' + formatNumber(colCharsTotal / cols.length) + '字である。'],
    [/平均文字数は[\d,]+字・[\d,]+字、最大文字数は/,
      '平均文字数は' + formatNumber(newsCharsTotal / news.length) + '字・' + formatNumber(colCharsTotal / cols.length) + '字、最大文字数は'],
    [/一方、中央値はニュース[\d,]+字・コラム[\d,]+字と/,
      '一方、中央値はニュース' + formatNumber(medianChars(newsChars)) + '字・コラム' + formatNumber(medianChars(colChars)) + '字と'],
    [/ニュースは合計[\d,]+字・平均約[\d,]+字、コラムは合計[\d,]+字・平均約[\d,]+字。全体では[\d,]+字、平均約[\d,]+字となる。/,
      'ニュースは合計' + formatNumber(newsCharsTotal) + '字・平均約' + formatNumber(newsCharsTotal / news.length) + '字、コラムは合計' + formatNumber(colCharsTotal) + '字・平均約' + formatNumber(colCharsTotal / cols.length) + '字。全体では' + formatNumber(totalChars) + '字、平均約' + formatNumber(totalChars / totalCount) + '字となる。'],
    [/このダッシュボードが収録するのは、\d+本・[\d,]+字・\d+日間/,
      'このダッシュボードが収録するのは、' + totalCount + '本・' + formatNumber(totalChars) + '字・' + inclusiveDays + '日間'],
    [/ニュース[\d,]+字・コラム[\d,]+字の本文量/,
      'ニュース' + formatNumber(newsCharsTotal) + '字・コラム' + formatNumber(colCharsTotal) + '字の本文量'],
    [/天命乃杜 — \d+日間の軌跡が語るもの/,
      '天命乃杜 — ' + inclusiveDays + '日間の軌跡が語るもの'],
    [/ニュース\d+本・コラム\d+本の内訳、/,
      'ニュース' + news.length + '本・コラム' + cols.length + '本の内訳、'],
    [/累積記事数は\d{4}年\d+月\d+日から\d{4}年\d+月\d+日までに\d+本へ到達した。/,
      '累積記事数は' + japaneseDate(startTime) + 'から' + japaneseDate(endTime) + 'までに' + totalCount + '本へ到達した。'],
    [/内訳はニュース\d+本、コラム\d+本。/,
      '内訳はニュース' + news.length + '本、コラム' + cols.length + '本。'],
    [/対象は全\d+本・[\d,]+字で、/,
      '対象は全' + totalCount + '本・' + formatNumber(totalChars) + '字で、'],
    [/翻訳原文は[\d,]+件、manifest基準のcuratedも[\d,]+件で差し引き未レビューは\d+件である。/,
      '翻訳原文は' + formatNumber(translationEntryCount) + '件、manifest基準のcuratedも' + formatNumber(curatedEntryCount) + '件で差し引き未レビューは' + (translationEntryCount - curatedEntryCount) + '件である。'],
    [/の\d+言語すべてがgeneration \d+・[\d,]+キーまで追随済みで、/,
      'の' + (sourceManifest.languages || []).length + '言語すべてがgeneration ' + sourceManifest.curatedGenerationVersion + '・' + formatNumber(curatedEntryCount) + 'キーまで追随済みで、'],
  ];
  // AI案内知識のversionも本体データから追随させる（ファイルが無い場合は据え置く）。
  const aiGuide = readSourceJsonIfExists(path.join(SOURCE_DIR, 'assets', 'data', 'ai-guide-knowledge.json'));
  if (aiGuide && Number.isInteger(aiGuide.version)) {
    replacements.push([/AI案内知識はversion \d+、/, 'AI案内知識はversion ' + aiGuide.version + '、']);
  }
  let updated = text;
  for (const [pattern, replacement] of replacements) {
    if (!pattern.test(updated)) throw new Error('narrative number pattern not found: ' + pattern);
    updated = updated.replace(pattern, replacement);
  }
  // 最新記事の言及（Executive Summary・累積記事数の洞察）は、旧記事のID・
  // タイトル・日付・文字数をまとめて最新記事の実データへ置換する。
  // 旧実装は「文章が既に最新IDを名指ししていること」を前提にしていたため、
  // 新規記事公開後の最初の同期が必ず例外で止まり、自動同期全体が停止した。
  const slashDate = (value) => { const [y, m, d] = String(value).split('/').map(Number); return y + '/' + String(m).padStart(2, '0') + '/' + String(d).padStart(2, '0'); };
  const monthDay = (value) => { const [, m, d] = String(value).split('/').map(Number); return m + '月' + d + '日'; };
  const latestPatterns = [
    [/最新ニュースはID\d+「[\s\S]*?」（\d{4}\/\d{2}\/\d{2}、[\d,]+字）/,
      '最新ニュースはID' + latestNews.id + '「' + latestNews.title + '」（' + slashDate(latestNews.date) + '、' + formatNumber(newsChars[String(latestNews.id)]) + '字）'],
    [/最新コラムはID\d+「[\s\S]*?」（\d{4}\/\d{2}\/\d{2}、[\d,]+字）/,
      '最新コラムはID' + latestColumn.id + '「' + latestColumn.title + '」（' + slashDate(latestColumn.date) + '、' + formatNumber(colChars[String(latestColumn.id)]) + '字）'],
    [/最新ニュースは\d+月\d+日公開のID\d+「[\s\S]*?」、/,
      '最新ニュースは' + monthDay(latestNews.date) + '公開のID' + latestNews.id + '「' + latestNews.title + '」、'],
    [/最新コラムは\d+月\d+日公開のID\d+「[\s\S]*?」である。/,
      '最新コラムは' + monthDay(latestColumn.date) + '公開のID' + latestColumn.id + '「' + latestColumn.title + '」である。'],
  ];
  for (const [pattern, replacement] of latestPatterns) {
    if (!pattern.test(updated)) throw new Error('latest article narrative pattern not found: ' + pattern);
    updated = updated.replace(pattern, replacement);
  }
  return updated;
}
const maskNumbers = (value) => value
  .replace(/最新(ニュース|コラム)はID\d+「[\s\S]*?」（\d{4}\/\d{2}\/\d{2}、[\d,]+字）/g, '最新$1')
  // 題名自体に「」を含む記事（例: Ver.5.0「紙面の杜」）でも、閉じ括弧の
  // 直後が読点か「である」の箇所までを題名として扱い、マスク範囲を揃える。
  .replace(/最新(ニュース|コラム)は\d+月\d+日公開のID\d+「[\s\S]*?」(?=、|である)/g, '最新$1')
  .replace(/[0-9][0-9,.]*/g, '#');
const insightsBeforeNarrative = extractInsights(dashboard);
const comprehensiveBeforeNarrative = extractComprehensive(dashboard);
dashboard = updateNarrativeNumbers(dashboard);
const insightsAfterNarrative = extractInsights(dashboard);
if (insightsAfterNarrative.length !== insightsBeforeNarrative.length
  || insightsAfterNarrative.some((value, index) => maskNumbers(value) !== maskNumbers(insightsBeforeNarrative[index]))) {
  throw new Error('洞察・考察の文章が数値追随以外の形で変更されました');
}
if (maskNumbers(extractComprehensive(dashboard)) !== maskNumbers(comprehensiveBeforeNarrative)) {
  throw new Error('Comprehensive Analysis の文章が数値追随以外の形で変更されました');
}

fs.writeFileSync(DASHBOARD_FILE,dashboard);
console.log(JSON.stringify({news:news.length,columns:cols.length,total:news.length+cols.length,sourceMode,latestNews,latestColumn},null,2));