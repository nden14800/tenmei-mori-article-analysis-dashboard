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
  // 監査対応（2027-01-01）: 洞察・総合分析文中の現行値（総数・媒体別本数・
  // 割合・最新記事・分類数・グループ集計・曜日/時刻分布・文字数帯など）を
  // 記事データから再計算して追随させる。日付入りの照合記録
  // （data-source-snapshot-summary）は当時の記録として対象外にする。
  // 文面が変わってパターンに一致しない場合は例外で止めず、その項目だけ
  // 据え置く（自動同期全体を止めないため）。
  const distinctCount = (items, field) => new Set(items.map((a) => a[field]).filter(Boolean)).size;
  const tagKinds = distinctCount(news, 'tag');
  const categoryKinds = distinctCount(cols, 'category');
  const tagCounts = {};
  for (const a of news) if (a.tag) tagCounts[a.tag] = (tagCounts[a.tag] || 0) + 1;
  const singletonTags = Object.values(tagCounts).filter((count) => count === 1).length;
  const groupDefs = {
    'バグ修正系': (a) => ['不具合修正', '不具合解消', '障害報告', '結界修復'].includes(a.tag),
    '新機能追加': (a) => ['新機能', '新機能・規約', '機能追加', '機能追加・修正', '機能昇格'].includes(a.tag),
    'デザイン改善': (a) => a.tag.includes('デザイン') || ['意匠調整', '意匠変更', 'UI刷新 (β)'].includes(a.tag),
    'システム関連': (a) => a.tag.startsWith('システム') || ['セキュリティ・システム'].includes(a.tag),
    'お知らせ系': (a) => ['お知らせ', 'ご挨拶', 'メンテナンス'].includes(a.tag),
    '機能撤去廃棄': (a) => ['機能撤去', '機能廃棄', '機能変更'].includes(a.tag),
    '重要事項': (a) => a.tag.startsWith('重要'),
    '機能改善': (a) => ['機能改善', '制限緩和'].includes(a.tag),
  };
  const groupedIds = new Set();
  const groupStats = {};
  for (const [name, test] of Object.entries(groupDefs)) {
    const items = news.filter(test);
    items.forEach((a) => groupedIds.add(a.id));
    groupStats[name] = { count: items.length, avg: items.length ? items.reduce((sum, a) => sum + newsChars[String(a.id)], 0) / items.length : 0 };
  }
  const otherItems = news.filter((a) => !groupedIds.has(a.id));
  groupStats['その他'] = { count: otherItems.length, avg: otherItems.length ? otherItems.reduce((sum, a) => sum + newsChars[String(a.id)], 0) / otherItems.length : 0 };
  const groupedCount = news.length - otherItems.length;
  const hourOf = (a) => { const hour = Number(String(a.time || '').split(':')[0]); return Number.isFinite(hour) ? hour : null; };
  const eveningCount = news.filter((a) => { const h = hourOf(a); return h !== null && h >= 16 && h <= 19; }).length;
  const hourCount = (hour) => news.filter((a) => hourOf(a) === hour).length;
  const weekdayCounts = (items) => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const a of items) counts[new Date(parseDate(a.date)).getUTCDay()]++;
    return counts;
  };
  const newsWeekdays = weekdayCounts(news);
  const colWeekdays = weekdayCounts(cols);
  const charBins = (items, charsMap) => {
    const bins = [0, 0, 0, 0, 0];
    for (const a of items) {
      const chars = charsMap[String(a.id)];
      if (chars < 500) bins[0]++; else if (chars < 1000) bins[1]++; else if (chars < 2000) bins[2]++; else if (chars < 4000) bins[3]++; else bins[4]++;
    }
    return bins;
  };
  const allBins = charBins(news, newsChars).map((value, i) => value + charBins(cols, colChars)[i]);
  const newsBins = charBins(news, newsChars);
  const colBins = charBins(cols, colChars);
  const classCounts = new Map();
  for (const a of news) classCounts.set('news::' + a.tag, (classCounts.get('news::' + a.tag) || 0) + 1);
  for (const a of cols) classCounts.set('col::' + a.category, (classCounts.get('col::' + a.category) || 0) + 1);
  const paretoTopSum = [...classCounts.values()].sort((a, b) => b - a).slice(0, 11).reduce((sum, value) => sum + value, 0);
  const last30Start = endTime - 29 * 86400000;
  const last30 = (items, charsMap) => {
    const targets = items.filter((a) => parseDate(a.date) >= last30Start && parseDate(a.date) <= endTime);
    return { count: targets.length, avg: targets.length ? targets.reduce((sum, a) => sum + charsMap[String(a.id)], 0) / targets.length : 0 };
  };
  const last30News = last30(news, newsChars);
  const last30Cols = last30(cols, colChars);
  const last30TotalCount = last30News.count + last30Cols.count;
  const maxChars = (charsMap) => Math.max(...Object.values(charsMap));
  const latestOverall = parseDate(latestNews.date) >= parseDate(latestColumn.date)
    ? { label: '社務所だより', article: latestNews }
    : { label: '神籤草子', article: latestColumn };
  const perDay = (count) => (Math.round(count / inclusiveDays * 100) / 100).toFixed(2);
  // 洞察・総合分析の重複文（単発タグ・時刻・曜日・ヒストグラム・中央値・
  // 四分位・90パーセンタイル・ジニ係数・公開間隔・最新月）も実データへ
  // 追随させるための再計算。算出方式はチャート実装（advancedQuantile の
  // 線形補間、calculateLorenzCurve の台形面積）に合わせる。
  const quantileOf = (values, fraction) => {
    const sorted = [...values].sort((a, b) => a - b);
    const position = (sorted.length - 1) * fraction;
    const lower = Math.floor(position), upper = Math.ceil(position);
    return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
  };
  const newsCharValues = Object.values(newsChars);
  const colCharValues = Object.values(colChars);
  const histBins = (items, charsMap) => {
    const bins = [0, 0, 0, 0, 0, 0];
    for (const a of items) {
      const chars = charsMap[String(a.id)];
      if (chars <= 300) bins[0]++; else if (chars <= 500) bins[1]++; else if (chars <= 700) bins[2]++;
      else if (chars <= 900) bins[3]++; else if (chars <= 1200) bins[4]++; else bins[5]++;
    }
    return bins;
  };
  const newsHist = histBins(news, newsChars);
  const colHist = histBins(cols, colChars);
  const giniOf = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const total = sorted.reduce((sum, value) => sum + value, 0);
    let cumulative = 0, area = 0, previousShare = 0;
    for (const value of sorted) {
      cumulative += value;
      const share = cumulative / total;
      area += ((previousShare + share) / 2) * (1 / sorted.length);
      previousShare = share;
    }
    return Math.max(0, Math.min(1, 1 - 2 * area));
  };
  const topShare = (values, count, descending) => {
    const sorted = [...values].sort((a, b) => descending ? b - a : a - b);
    return percent(sorted.slice(0, count).reduce((sum, value) => sum + value, 0),
      values.reduce((sum, value) => sum + value, 0));
  };
  const newsTopCount = Math.round(news.length / 5);
  const colTopCount = Math.round(cols.length / 5);
  const publicationGapsOf = (items) => {
    const times = items.map((a) => parseDate(a.date)).sort((a, b) => a - b);
    return times.slice(1).map((time, i) => Math.round((time - times[i]) / 86400000));
  };
  const newsGaps = publicationGapsOf(news);
  const colGaps = publicationGapsOf(cols);
  const latestMonthDate = new Date(endTime);
  const latestMonthItems = (items) => items.filter((a) => {
    const d = new Date(parseDate(a.date));
    return d.getUTCFullYear() === latestMonthDate.getUTCFullYear() && d.getUTCMonth() === latestMonthDate.getUTCMonth();
  }).length;
  const genericReplacements = [
    [/(\d+)本は全\d+本の約[\d.]+%/g, (m, n) => n + '本は全' + totalCount + '本の約' + percent(Number(n), totalCount) + '%'],
    [/(\d+)本、全体の約[\d.]+%が公開された/g, (m, n) => n + '本、全体の約' + percent(Number(n), totalCount) + '%が公開された'],
    [/最終的に\d+本となった/g, '最終的に' + totalCount + '本となった'],
    [/\d+本はニュース\d+本とコラム\d+本の合算/g, totalCount + '本はニュース' + news.length + '本とコラム' + cols.length + '本の合算'],
    [/ニュース\d+本のタグ分布は\d+種類/g, 'ニュース' + news.length + '本のタグ分布は' + tagKinds + '種類'],
    [/ニュース\d+本は\d+種類のタグに分かれ/g, 'ニュース' + news.length + '本は' + tagKinds + '種類のタグに分かれ'],
    [/コラム\d+本では「/g, 'コラム' + cols.length + '本では「'],
    [/合計はニュース\d+本に一致する/g, '合計はニュース' + news.length + '本に一致する'],
    [/ニュース\d+本の投稿時刻では、16〜19時台が\d+本で全体の[\d.]+%を占める/g,
      'ニュース' + news.length + '本の投稿時刻では、16〜19時台が' + eveningCount + '本で全体の' + percent(eveningCount, news.length) + '%を占める'],
    [/社務所だより\d+本と神籤草子\d+本を分けて/g, '社務所だより' + news.length + '本と神籤草子' + cols.length + '本を分けて'],
    [/記事数はニュース\d+本・コラム\d+本、平均文字数は[\d,]+字・[\d,]+字、最大文字数は[\d,]+字・[\d,]+字、分類数は\d+種類・\d+種類/g,
      '記事数はニュース' + news.length + '本・コラム' + cols.length + '本、平均文字数は' + formatNumber(newsCharsTotal / news.length) + '字・' + formatNumber(colCharsTotal / cols.length) + '字、最大文字数は' + formatNumber(maxChars(newsChars)) + '字・' + formatNumber(maxChars(colChars)) + '字、分類数は' + tagKinds + '種類・' + categoryKinds + '種類'],
    [/ニュース\d+本はサイトや機能/g, 'ニュース' + news.length + '本はサイトや機能'],
    [/社務所だよりは\d+本で、/g, '社務所だよりは' + news.length + '本で、'],
    [/\d+本中\d+本で、残り\d+本は「その他」/g, news.length + '本中' + groupedCount + '本で、残り' + otherItems.length + '本は「その他」'],
    [/ニュースのタグ\d+種類とコラムのカテゴリ/g, 'ニュースのタグ' + tagKinds + '種類とコラムのカテゴリ'],
    [/\d+種類というタグの広がりに対し、\d+種類が1記事のみ/g, tagKinds + '種類というタグの広がりに対し、' + singletonTags + '種類が1記事のみ'],
    [/最終値はニュース\d+種類、コラム\d+種類である/g, '最終値はニュース' + tagKinds + '種類、コラム' + categoryKinds + '種類である'],
    [/対象期間は\d{4}年\d+月\d+日から\d{4}年\d+月\d+日まで/g, '対象期間は' + japaneseDate(startTime) + 'から' + japaneseDate(endTime) + 'まで'],
    [/日別ヒートマップは\d{4}年\d+月\d+日〜\d{4}年\d+月\d+日を対象とする/g, '日別ヒートマップは' + japaneseDate(startTime) + '〜' + japaneseDate(endTime) + 'を対象とする'],
    [/日別タイムラインは、\d{4}年\d+月\d+日から\d{4}年\d+月\d+日までの\d+日間を示す/g,
      '日別タイムラインは、' + japaneseDate(startTime) + 'から' + japaneseDate(endTime) + 'までの' + inclusiveDays + '日間を示す'],
    [/最終観測日の\d{4}年\d+月\d+日は[\d.]+本\/日である/g,
      '最終観測日の' + japaneseDate(endTime) + 'は' + (Math.round(last30TotalCount / 30 * 100) / 100).toFixed(2) + '本/日である'],
    [/ニュースの最新追加日は\d+月\d+日、コラムの最新追加日は\d+月\d+日である/g,
      'ニュースの最新追加日は' + monthDay(latestNews.date) + '、コラムの最新追加日は' + monthDay(latestColumn.date) + 'である'],
    [/最新の記録は\d+月\d+日の(?:神籤草子|社務所だより)ID\d+で、社務所だよりの最新記事は\d+月\d+日のID\d+である/g,
      '最新の記録は' + monthDay(latestOverall.article.date) + 'の' + latestOverall.label + 'ID' + latestOverall.article.id + 'で、社務所だよりの最新記事は' + monthDay(latestNews.date) + 'のID' + latestNews.id + 'である'],
    [/最新の投稿は\d+月\d+日まで収録されている/g, '最新の投稿は' + monthDay(new Date(endTime).toISOString().slice(0, 10).replace(/-/g, '/')) + 'まで収録されている'],
    [/最新のニュースID\d+は\d+月\d+日に[\d,]+字、最新コラムID\d+は\d+月\d+日に[\d,]+字/g,
      '最新のニュースID' + latestNews.id + 'は' + monthDay(latestNews.date) + 'に' + formatNumber(newsChars[String(latestNews.id)]) + '字、最新コラムID' + latestColumn.id + 'は' + monthDay(latestColumn.date) + 'に' + formatNumber(colChars[String(latestColumn.id)]) + '字'],
    [/最新のID\d+は[\d,]+字/g, '最新のID' + latestNews.id + 'は' + formatNumber(newsChars[String(latestNews.id)]) + '字'],
    [/最新記事のタイトル長はニュース\d+文字（ID\d+）・コラム\d+文字（ID\d+）/g,
      '最新記事のタイトル長はニュース' + [...latestNews.title].length + '文字（ID' + latestNews.id + '）・コラム' + [...latestColumn.title].length + '文字（ID' + latestColumn.id + '）'],
    [/最新のニュースID\d+はタイトル\d+文字・本文[\d,]+字、最新コラムID\d+はタイトル\d+文字・本文[\d,]+字/g,
      '最新のニュースID' + latestNews.id + 'はタイトル' + [...latestNews.title].length + '文字・本文' + formatNumber(newsChars[String(latestNews.id)]) + '字、最新コラムID' + latestColumn.id + 'はタイトル' + [...latestColumn.title].length + '文字・本文' + formatNumber(colChars[String(latestColumn.id)]) + '字'],
    [/直近30日間は\d+本・平均[\d,]+字となった。コラムは[\s\S]*?の\d+本が対象となり、平均は[\d,]+字となった。/g,
      '直近30日間は' + last30News.count + '本・平均' + formatNumber(last30News.avg) + '字となった。コラムは直近30日間で' + last30Cols.count + '本が対象となり、平均は' + formatNumber(last30Cols.avg) + '字となった。'],
    [/対象\d+日間の平均は全体[\d.]+本\/日で、ニュース[\d.]+本\/日・コラム[\d.]+本\/日である/g,
      '対象' + inclusiveDays + '日間の平均は全体' + perDay(totalCount) + '本/日で、ニュース' + perDay(news.length) + '本/日・コラム' + perDay(cols.length) + '本/日である'],
    [/コラム総文字数[\d,]+字となった/g, 'コラム総文字数' + formatNumber(colCharsTotal) + '字となった'],
    [/ニュース全体の平均約[\d,]+字/g, 'ニュース全体の平均約' + formatNumber(newsCharsTotal / news.length) + '字'],
    [/コラム平均[\d,]+字を上回る/g, 'コラム平均' + formatNumber(colCharsTotal / cols.length) + '字を上回る'],
    [/その他\d+本、新機能追加\d+本、バグ修正系\d+本、システム関連\d+本、デザイン改善\d+本、機能改善\d+本、お知らせ系\d+本、重要事項\d+本、機能撤去廃棄\d+本/g,
      'その他' + groupStats['その他'].count + '本、新機能追加' + groupStats['新機能追加'].count + '本、バグ修正系' + groupStats['バグ修正系'].count + '本、システム関連' + groupStats['システム関連'].count + '本、デザイン改善' + groupStats['デザイン改善'].count + '本、機能改善' + groupStats['機能改善'].count + '本、お知らせ系' + groupStats['お知らせ系'].count + '本、重要事項' + groupStats['重要事項'].count + '本、機能撤去廃棄' + groupStats['機能撤去廃棄'].count + '本'],
    [/最多の「その他」\d+本は/g, '最多の「その他」' + groupStats['その他'].count + '本は'],
    [/上位3分類はニュースの約[\d.]+%を占め、「その他」は\d+本（約[\d.]+%）である/g,
      '上位3分類はニュースの約' + percent(groupStats['新機能追加'].count + groupStats['バグ修正系'].count + groupStats['システム関連'].count, news.length) + '%を占め、「その他」は' + groupStats['その他'].count + '本（約' + percent(groupStats['その他'].count, news.length) + '%）である'],
    [/その他が\d+本・平均[\d,]+字で最も長く、8グループではシステム関連が\d+本・平均[\d,]+字、新機能追加が\d+本・平均[\d,]+字、機能改善が\d+本・平均[\d,]+字、重要事項が\d+本・平均[\d,]+字/g,
      'その他が' + groupStats['その他'].count + '本・平均' + formatNumber(groupStats['その他'].avg) + '字で最も長く、8グループではシステム関連が' + groupStats['システム関連'].count + '本・平均' + formatNumber(groupStats['システム関連'].avg) + '字、新機能追加が' + groupStats['新機能追加'].count + '本・平均' + formatNumber(groupStats['新機能追加'].avg) + '字、機能改善が' + groupStats['機能改善'].count + '本・平均' + formatNumber(groupStats['機能改善'].avg) + '字、重要事項が' + groupStats['重要事項'].count + '本・平均' + formatNumber(groupStats['重要事項'].avg) + '字'],
    [/お知らせ系は\d+本・平均[\d,]+字で最も短い/g, 'お知らせ系は' + groupStats['お知らせ系'].count + '本・平均' + formatNumber(groupStats['お知らせ系'].avg) + '字で最も短い'],
    [/お知らせ系の平均[\d,]+字に対し/g, 'お知らせ系の平均' + formatNumber(groupStats['お知らせ系'].avg) + '字に対し'],
    [/ニュース\d+本のうち\d+本（[\d.]+%）は16〜19時台に公開され、(?:17時台と18時台が各\d+本|17時台が\d+本、18時台が\d+本)で最多/g,
      'ニュース' + news.length + '本のうち' + eveningCount + '本（' + percent(eveningCount, news.length) + '%）は16〜19時台に公開され、17時台が' + hourCount(17) + '本、18時台が' + hourCount(18) + '本で最多'],
    [/曜日別では土曜日\d+本、日曜日\d+本、水曜日\d+本、(?:月曜・金曜が各\d+本|月曜日\d+本、金曜日\d+本)だった。コラム\d+本は火曜日\d+本、土曜日\d+本、日曜日\d+本、金曜日\d+本/g,
      '曜日別では土曜日' + newsWeekdays[6] + '本、日曜日' + newsWeekdays[0] + '本、水曜日' + newsWeekdays[3] + '本、月曜日' + newsWeekdays[1] + '本、金曜日' + newsWeekdays[5] + '本だった。コラム' + cols.length + '本は火曜日' + colWeekdays[2] + '本、土曜日' + colWeekdays[6] + '本、日曜日' + colWeekdays[0] + '本、金曜日' + colWeekdays[5] + '本'],
    [/5区分の内訳は500字未満\d+本（[\d.]+%）、500〜999字\d+本（[\d.]+%）、1,000〜1,999字\d+本（[\d.]+%）、2,000〜3,999字\d+本（[\d.]+%）、4,000字以上\d+本（[\d.]+%）/g,
      '5区分の内訳は500字未満' + allBins[0] + '本（' + percent(allBins[0], totalCount) + '%）、500〜999字' + allBins[1] + '本（' + percent(allBins[1], totalCount) + '%）、1,000〜1,999字' + allBins[2] + '本（' + percent(allBins[2], totalCount) + '%）、2,000〜3,999字' + allBins[3] + '本（' + percent(allBins[3], totalCount) + '%）、4,000字以上' + allBins[4] + '本（' + percent(allBins[4], totalCount) + '%）'],
    [/500字未満がニュース\d+本・コラム\d+本、500〜999字がニュース\d+本・コラム\d+本で最多である。1,000〜1,999字はニュース\d+本・コラム\d+本、2,000〜3,999字はニュース\d+本・コラム\d+本、4,000字以上はニュース\d+本・コラム\d+本/g,
      '500字未満がニュース' + newsBins[0] + '本・コラム' + colBins[0] + '本、500〜999字がニュース' + newsBins[1] + '本・コラム' + colBins[1] + '本で最多である。1,000〜1,999字はニュース' + newsBins[2] + '本・コラム' + colBins[2] + '本、2,000〜3,999字はニュース' + newsBins[3] + '本・コラム' + colBins[3] + '本、4,000字以上はニュース' + newsBins[4] + '本・コラム' + colBins[4] + '本'],
    [/上位11分類（計\d+本）を表示し、それ以外は「その他」\d+本にまとめている/g,
      '上位11分類（計' + paretoTopSum + '本）を表示し、それ以外は「その他」' + (totalCount - paretoTopSum) + '本にまとめている'],
    [/\d+種類のタグは1記事だけに付与されており/g, singletonTags + '種類のタグは1記事だけに付与されており'],
    [/\d+タグ中\d+タグが1記事のみで/g, tagKinds + 'タグ中' + singletonTags + 'タグが1記事のみで'],
    [/16〜19時台の\d+本は/g, '16〜19時台の' + eveningCount + '本は'],
    [/ニュースは土曜日\d+本・日曜日\d+本/g, 'ニュースは土曜日' + newsWeekdays[6] + '本・日曜日' + newsWeekdays[0] + '本'],
    [/ニュースは土曜・日曜の合計が\d+本/g, 'ニュースは土曜・日曜の合計が' + (newsWeekdays[6] + newsWeekdays[0]) + '本'],
    [/ニュースは300字以下\d+本、301〜500字\d+本、501〜700字\d+本、701〜900字\d+本、901〜1,200字\d+本、1,200字超\d+本/g,
      'ニュースは300字以下' + newsHist[0] + '本、301〜500字' + newsHist[1] + '本、501〜700字' + newsHist[2] + '本、701〜900字' + newsHist[3] + '本、901〜1,200字' + newsHist[4] + '本、1,200字超' + newsHist[5] + '本'],
    [/コラムは同じ順に\d+本、\d+本、\d+本、\d+本、\d+本、\d+本/g,
      'コラムは同じ順に' + colHist.join('本、') + '本'],
    [/1,200字超はニュース\d+本・コラム\d+本で、長文帯/g, '1,200字超はニュース' + newsHist[5] + '本・コラム' + colHist[5] + '本で、長文帯'],
    [/ニュースでは1,200字超が\d+本、コラムでは\d+本あり/g, 'ニュースでは1,200字超が' + newsHist[5] + '本、コラムでは' + colHist[5] + '本あり'],
    [/1,200字超はニュース\d+本・コラム\d+本で合計\d+本、全体の約[\d.]+%/g,
      '1,200字超はニュース' + newsHist[5] + '本・コラム' + colHist[5] + '本で合計' + (newsHist[5] + colHist[5]) + '本、全体の約' + percent(newsHist[5] + colHist[5], totalCount) + '%'],
    [/媒体全体の中央値はニュース[\d,]+字、コラム[\d,]+字で、中央50％の範囲はニュース[\d,]+〜[\d,]+字、コラム[\d,]+〜[\d,]+字である/g,
      '媒体全体の中央値はニュース' + formatNumber(quantileOf(newsCharValues, .5)) + '字、コラム' + formatNumber(quantileOf(colCharValues, .5)) + '字で、中央50％の範囲はニュース' + formatNumber(quantileOf(newsCharValues, .25)) + '〜' + formatNumber(quantileOf(newsCharValues, .75)) + '字、コラム' + formatNumber(quantileOf(colCharValues, .25)) + '〜' + formatNumber(quantileOf(colCharValues, .75)) + '字である'],
    [/文字数の中央値はニュース[\d,]+字・コラム[\d,]+字、90パーセンタイルはニュース[\d,]+字・コラム[\d,]+字である/g,
      '文字数の中央値はニュース' + formatNumber(quantileOf(newsCharValues, .5)) + '字・コラム' + formatNumber(quantileOf(colCharValues, .5)) + '字、90パーセンタイルはニュース' + formatNumber(quantileOf(newsCharValues, .9)) + '字・コラム' + formatNumber(quantileOf(colCharValues, .9)) + '字である'],
    [/ジニ係数はニュース[\d.]+、コラム[\d.]+となり/g,
      'ジニ係数はニュース' + giniOf(newsCharValues).toFixed(3) + '、コラム' + giniOf(colCharValues).toFixed(3) + 'となり'],
    [/文字数上位約20％の記事（ニュース\d+本・コラム\d+本）が占める本文量はニュース[\d.]+％、コラム[\d.]+％で、下位約20％ではそれぞれ[\d.]+％・[\d.]+％である/g,
      '文字数上位約20％の記事（ニュース' + newsTopCount + '本・コラム' + colTopCount + '本）が占める本文量はニュース' + topShare(newsCharValues, newsTopCount, true) + '％、コラム' + topShare(colCharValues, colTopCount, true) + '％で、下位約20％ではそれぞれ' + topShare(newsCharValues, newsTopCount, false) + '％・' + topShare(colCharValues, colTopCount, false) + '％である'],
    [/直近の公開間隔はニュース\d+日、コラム\d+日となった/g,
      '直近の公開間隔はニュース' + newsGaps[newsGaps.length - 1] + '日、コラム' + colGaps[colGaps.length - 1] + '日となった'],
    [/最新記事までの間隔はニュース\d+日、コラム\d+日であった/g,
      '最新記事までの間隔はニュース' + newsGaps[newsGaps.length - 1] + '日、コラム' + colGaps[colGaps.length - 1] + '日であった'],
    [/直前記事からの間隔の中央値はニュース[\d.]+日・コラム[\d.]+日である/g,
      '直前記事からの間隔の中央値はニュース' + quantileOf(newsGaps, .5) + '日・コラム' + quantileOf(colGaps, .5) + '日である'],
    [/、\d{4}年\d+月はニュース\d+本・コラム\d+本で、ニュースの最新追加日は/g,
      '、' + latestMonthDate.getUTCFullYear() + '年' + (latestMonthDate.getUTCMonth() + 1) + '月はニュース' + latestMonthItems(news) + '本・コラム' + latestMonthItems(cols) + '本で、ニュースの最新追加日は'],
    [/\d{4}年\d+月は\d+月\d+日時点の途中経過であり/g,
      latestMonthDate.getUTCFullYear() + '年' + (latestMonthDate.getUTCMonth() + 1) + '月は' + (latestMonthDate.getUTCMonth() + 1) + '月' + latestMonthDate.getUTCDate() + '日時点の途中経過であり'],
  ];
  const snapshotMatch = updated.match(/<p[^>]*data-source-snapshot-summary[^>]*>[\s\S]*?<\/p>/);
  let snapshotParagraph = null;
  if (snapshotMatch) {
    snapshotParagraph = snapshotMatch[0];
    updated = updated.replace(snapshotParagraph, '<!-- tenmei-snapshot-placeholder -->');
  }
  for (const [pattern, replacement] of genericReplacements) {
    updated = updated.replace(pattern, replacement);
  }
  if (snapshotParagraph) updated = updated.replace('<!-- tenmei-snapshot-placeholder -->', snapshotParagraph);
  return updated;
}
const maskNumbers = (value) => value
  .replace(/最新(ニュース|コラム)はID\d+「[\s\S]*?」（\d{4}\/\d{2}\/\d{2}、[\d,]+字）/g, '最新$1')
  // 題名自体に「」を含む記事（例: Ver.5.0「紙面の杜」）でも、閉じ括弧の
  // 直後が読点か「である」の箇所までを題名として扱い、マスク範囲を揃える。
  .replace(/最新(ニュース|コラム)は\d+月\d+日公開のID\d+「[\s\S]*?」(?=、|である)/g, '最新$1')
  .replace(/最新の記録は\d+月\d+日の(?:神籤草子|社務所だより)ID\d+で/g, '最新の記録は')
  .replace(/直近30日間は\d+本・平均[\d,]+字となった。コラムは[\s\S]*?平均は[\d,]+字となった。/g, '直近30日間')
  .replace(/17時台(?:と18時台が各|が)\d+本(?:、18時台が\d+本)?で最多/g, '最多時刻')
  .replace(/月曜(?:・金曜が各|日)\d+本(?:、金曜日\d+本)?だった/g, '曜日内訳だった')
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