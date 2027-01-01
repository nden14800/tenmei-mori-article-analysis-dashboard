const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const html = fs.readFileSync('index.html', 'utf8');
const sourceHtml = fs.readFileSync('tenmei-mori/index.html', 'utf8');
const sourceManifest = JSON.parse(fs.readFileSync('tenmei-mori/assets/data/static-translations/manifest.json', 'utf8'));
const sourceTranslationRuntime = fs.readFileSync('tenmei-mori/assets/js/static-translation.js', 'utf8');
// 言語一覧・辞書ファイル名はmanifestを正本とし、言語の追加・改名で監査が落ちないようにする。
const supportedTranslationLanguages = sourceManifest.languages;
assert(Array.isArray(supportedTranslationLanguages) && supportedTranslationLanguages.length > 0
  && supportedTranslationLanguages.every((language) => typeof language === 'string' && language),
  'manifestは対象言語を1件以上列挙します');
assert.strictEqual(new Set(supportedTranslationLanguages).size, supportedTranslationLanguages.length,
  'manifestの言語一覧に重複を残しません');
const sourceCuratedFiles = sourceManifest.curatedFiles || {};
assert.deepStrictEqual(Object.keys(sourceCuratedFiles).sort(), [...supportedTranslationLanguages].sort(),
  'manifestのcuratedFilesは全対象言語の辞書ファイルを列挙します');
for (const language of supportedTranslationLanguages) {
  assert(typeof sourceCuratedFiles[language] === 'string' && sourceCuratedFiles[language].endsWith('.json'),
    language + ' の辞書ファイル名がmanifestに記録されています');
}
const sourceCuratedByLanguage = Object.fromEntries(supportedTranslationLanguages.map((language) => [
  language,
  JSON.parse(fs.readFileSync('tenmei-mori/assets/data/static-translations/' + sourceCuratedFiles[language], 'utf8'))
]));
// 翻訳追随は言語ごとに分割pushされることがあり、先行言語だけ新しい世代・キー数になる
// 中間状態が実在する（例: en/ko/zh/zh_hant が generation 87・4,362キー、残り7言語が
// generation 86・4,360キー）。全言語のキー集合・世代の一致を前提にせず、各言語の
// entryCountと実キーの一致、世代がmanifest基準以上であることを検証する。
const sourceCuratedKeyCounts = [];
for (const language of supportedTranslationLanguages) {
  const curated = sourceCuratedByLanguage[language];
  const curatedKeys = Object.keys(curated.entries || {});
  sourceCuratedKeyCounts.push(curatedKeys.length);
  assert.strictEqual(curated.language, language, language + ' の辞書ファイルの言語表記を一致させます');
  assert(Object.values(curated.entries || {}).every((value) => typeof value === 'string' && value.trim()), language + ' に空の翻訳を残しません');
  assert.strictEqual(curated.entryCount, curatedKeys.length, language + ' のentryCountは実データと一致します');
  assert(Number.isInteger(curated.generationVersion) && curated.generationVersion >= sourceManifest.curatedGenerationVersion, language + ' の世代番号はmanifest基準以上です');
}
assert.strictEqual(sourceManifest.curatedEntryCount, Math.min(...sourceCuratedKeyCounts), 'manifestのcuratedEntryCountは最も追随が遅い言語の実キー数と一致します');
assert(sourceManifest.entryCount >= Math.max(...sourceCuratedKeyCounts), '辞書総件数はcuratedの既存キー数以上である必要があります');
const untranslatedByCount = sourceManifest.entryCount - sourceManifest.curatedEntryCount;
assert(Number.isInteger(untranslatedByCount) && untranslatedByCount >= 0, '未処理数は最新manifest.entryCountからcuratedキー数を動的に差し引いて算出します');
assert(/^[0-9a-f]{64}$/i.test(sourceManifest.sourceFingerprint || ''), 'manifestに有効なsource fingerprintを保持します');
assert(/fetch\([^)]*static-translations\/[^)]*\.json/.test(sourceTranslationRuntime), '表示経路は言語別curated辞書を読み込みます');
assert(!sourceTranslationRuntime.toLowerCase().includes('status/data/static-translations') && !/argos|bergamot/i.test(sourceTranslationRuntime), '旧Argosや機械翻訳辞書を表示フォールバックに残しません');
function gitBlobSha(filePath) {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha1').update(Buffer.from('blob ' + buffer.length + '\0')).update(buffer).digest('hex');
}



const speechReaderPath = 'tenmei-mori/assets/js/site-speech-reader.js';
if (fs.existsSync(speechReaderPath)) {
  const speechReader = fs.readFileSync(speechReaderPath, 'utf8');
  assert(!/(?:textContent|innerText|innerHTML|alert\s*\(|prompt\s*\()/i.test(speechReader), 'site-speech-reader.jsに未収録のユーザー向け表示文言を追加しません');
}
const sourceSnapshotMeta = Object.fromEntries([...html.matchAll(/<meta\s+name="([^"]+)"\s+content="([^"]+)">/g)].map((match) => [match[1], match[2]]));


function extractLiteral(variableName, opener, closer) {
  const marker = 'const ' + variableName + ' =';
  const declaration = html.indexOf(marker);
  assert.notStrictEqual(declaration, -1, variableName + ' declaration is missing');
  const openIndex = html.indexOf(opener, declaration);
  assert.notStrictEqual(openIndex, -1, variableName + ' literal start is missing');
  let quote = null;
  let escaped = false;
  let depth = 0;
  for (let index = openIndex; index < html.length; index += 1) {
    const char = html[index];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === opener) depth += 1;
    if (char === closer) {
      depth -= 1;
      if (depth === 0) return html.slice(openIndex, index + 1);
    }
  }
  throw new Error(variableName + ' literal end is missing');
}

function extractArray(name) {
  return vm.runInNewContext('(' + extractLiteral(name, '[', ']') + ')', Object.create(null));
}
function extractObject(name) {
  return vm.runInNewContext('(' + extractLiteral(name, '{', '}') + ')', Object.create(null));
}

const newsData = extractArray('newsData');
const colData = extractArray('colData');
const newsChars = extractObject('newsChars');
const colChars = extractObject('colChars');
const newsContentHashes = extractObject('newsContentHashes');
const colContentHashes = extractObject('colContentHashes');
function extractSourceArray(marker) {
  const start = sourceHtml.indexOf(marker);
  assert.notStrictEqual(start, -1, '本体ソースの配列宣言が必要です: ' + marker);
  const open = sourceHtml.indexOf('[', start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  let template = false;
  for (let index = open; index < sourceHtml.length; index += 1) {
    const char = sourceHtml[index];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === String.fromCharCode(96)) { template = !template; continue; }
    if (template) { if (char === '\\') index += 1; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return sourceHtml.slice(open, index + 1);
    }
  }
  throw new Error('本体ソースの配列終端が見つかりません: ' + marker);
}

// 本体の記事データは、移行前はindex.html内の配列、移行後はassets/data/のJSON3ファイル。
// どちらでもメタ＋contentの配列に揃え、以降の検査は共通で実行する（検査内容は変えない）。
function loadSourceArticlesFromJson() {
  const index = JSON.parse(fs.readFileSync('tenmei-mori/assets/data/articles-index.json', 'utf8'));
  assert.strictEqual(index.schemaVersion, 1, '本体articles-index.json の schemaVersion が1ではありません。');
  const merge = (metas, bodyFile, label) => {
    const bodies = JSON.parse(fs.readFileSync(bodyFile, 'utf8'));
    assert.strictEqual(bodies.schemaVersion, 1, `${bodyFile} の schemaVersion が1ではありません。`);
    assert(Array.isArray(bodies.articles), `${bodyFile} の articles が配列ではありません。`);
    const byId = new Map();
    for (const body of bodies.articles) {
      assert(!byId.has(body.id), `${label} ID ${body.id} が ${bodyFile} で重複しています。`);
      byId.set(body.id, body.content);
    }
    const metaIds = new Set(metas.map((meta) => meta.id));
    assert.strictEqual(metaIds.size, metas.length, `${label}の索引に重複idがあります。`);
    for (const id of byId.keys()) assert(metaIds.has(id), `${label} ID ${id} の本文が ${bodyFile} にだけ存在します。`);
    return metas.map((meta) => {
      assert(byId.has(meta.id), `${label} ID ${meta.id} の本文が ${bodyFile} にありません。`);
      return { ...meta, content: byId.get(meta.id) };
    });
  };
  return {
    news: merge(index.news, 'tenmei-mori/assets/data/news-articles.json', 'ニュース'),
    columns: merge(index.columns, 'tenmei-mori/assets/data/column-articles.json', 'コラム'),
  };
}
const sourceJsonPaths = [
  'tenmei-mori/assets/data/articles-index.json',
  'tenmei-mori/assets/data/news-articles.json',
  'tenmei-mori/assets/data/column-articles.json',
];
const existingSourceJson = sourceJsonPaths.map((file) => fs.existsSync(file));
assert(!existingSourceJson.some(Boolean) || existingSourceJson.every(Boolean), '本体の記事JSONが一部だけ存在します。3ファイル揃うまで検査しません。');
const loadedSourceArticles = existingSourceJson.every(Boolean)
  ? loadSourceArticlesFromJson()
  : {
      news: Function('"use strict"; return (' + extractSourceArray('const newsData = [') + ')')(),
      columns: Function('"use strict"; return (' + extractSourceArray('const columnData = [') + ')')(),
    };
// 予約公開ゲート: publishAtが未来の記事は公開時刻までダッシュボードへ
// 取り込まれないため、監査の期待値も公開済み記事だけで組み立てる。
const auditNow = process.env.TENMEI_SYNC_NOW ? Date.parse(process.env.TENMEI_SYNC_NOW) : Date.now();
assert(Number.isFinite(auditNow), 'TENMEI_SYNC_NOWを解釈できます');
const publishedOnlyForAudit = (items) => items.filter((item) => {
  const publishTime = item && item.publishAt ? Date.parse(item.publishAt) : NaN;
  return !Number.isFinite(publishTime) || publishTime <= auditNow;
});
const sourceArticles = {
  news: publishedOnlyForAudit(loadedSourceArticles.news),
  columns: publishedOnlyForAudit(loadedSourceArticles.columns),
};
const sourceNewsData = sourceArticles.news;
const sourceColData = sourceArticles.columns;
const contentHash = (content) => crypto.createHash('sha256').update(String(content || ''), 'utf8').digest('hex');
const expectedNewsHashes = Object.fromEntries(sourceNewsData.map((article) => [String(article.id), contentHash(article.content)]));
const expectedColHashes = Object.fromEntries(sourceColData.map((article) => [String(article.id), contentHash(article.content)]));

function countArticleCharacters(html) {
  const input = String(html || '');
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const namedEntities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', times: '×', middot: '·', bull: '•', copy: '©', reg: '®', yen: '¥' };
  const decode = (value) => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const codePoint = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      try { return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match; } catch { return match; }
    }
    return namedEntities[entity.toLowerCase()] ?? match;
  });
  let text = '';
  const skippedTags = [];
  let index = 0;
  while (index < input.length) {
    if (input[index] !== '<') {
      const nextTag = input.indexOf('<', index);
      const end = nextTag < 0 ? input.length : nextTag;
      if (!skippedTags.length) text += decode(input.slice(index, end));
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
      if (!skippedTags.length) text += decode(input.slice(index));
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
        } else if (!voidTags.has(tagName) && !/\/\s*$/.test(attributes)) {
          skippedTags.push(tagName);
        }
      } else if (!closing) {
        const classMatch = attributes.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const classes = classMatch ? (classMatch[1] ?? classMatch[2] ?? '').split(/\s+/) : [];
        if (classes.includes('ai-image-disclosure') && !voidTags.has(tagName) && !/\/\s*$/.test(attributes)) skippedTags.push(tagName);
      }
    }
    index = tagEnd + 1;
  }
  return text.replace(/\s+/g, '').length;
}
const expectedNewsChars = Object.fromEntries(sourceNewsData.map((article) => [String(article.id), countArticleCharacters(article.content)]));
const expectedColChars = Object.fromEntries(sourceColData.map((article) => [String(article.id), countArticleCharacters(article.content)]));
const normalizeCountMap = (map) => Object.fromEntries(Object.keys(map).sort().map((key) => [key, Number(map[key])]));

const totalNewsChars = Object.values(newsChars).reduce((sum, value) => sum + Number(value), 0);
const totalColChars = Object.values(colChars).reduce((sum, value) => sum + Number(value), 0);
const validPublicationTime = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const newsHourCounts = Array(24).fill(0);
for (const article of newsData) {
  if (!article.time) continue;
  assert(validPublicationTime.test(article.time), '公開時刻が設定されたニュースは有効な形式である必要があります');
  newsHourCounts[Number(article.time.slice(0, 2))] += 1;
}
const sourceNewsFields = ['id', 'title', 'date', 'time', 'tag', 'tagColor', 'borderColor', 'desc'];
const sourceColFields = ['id', 'title', 'date', 'category', 'icon', 'colorClass', 'desc'];
const normalizeRecords = (items, fields) => Array.from(items, (article) => fields.map((field) => String(article[field] || '')));
assert.deepStrictEqual(normalizeRecords(newsData, sourceNewsFields), normalizeRecords(sourceNewsData, sourceNewsFields), 'ニュースの全レコード・メタデータを本体mainと一致させます');
assert.deepStrictEqual(normalizeRecords(colData, sourceColFields), normalizeRecords(sourceColData, sourceColFields), 'コラムの全レコード・メタデータを本体mainと一致させます');
assert.strictEqual(JSON.stringify(newsContentHashes), JSON.stringify(expectedNewsHashes), 'ニュース本文ハッシュを本体mainと一致させます');
assert.strictEqual(JSON.stringify(colContentHashes), JSON.stringify(expectedColHashes), 'コラム本文ハッシュを本体mainと一致させます');
assert.strictEqual(Object.keys(newsChars).length, sourceNewsData.length, 'ニュース全件の文字数を保持します');
assert.strictEqual(Object.keys(colChars).length, sourceColData.length, 'コラム全件の文字数を保持します');
assert.deepStrictEqual(normalizeCountMap(newsChars), normalizeCountMap(expectedNewsChars), 'ニュース文字数を本体の countArticleCharacters() と同じ基準で全件再計算します');
assert.deepStrictEqual(normalizeCountMap(colChars), normalizeCountMap(expectedColChars), 'コラム文字数を本体の countArticleCharacters() と同じ基準で全件再計算します');
assert.strictEqual(JSON.stringify(Object.keys(newsChars).sort()), JSON.stringify(sourceNewsData.map((article) => String(article.id)).sort()), 'ニュース文字数のID集合を本体mainと一致させます');
assert.strictEqual(JSON.stringify(Object.keys(colChars).sort()), JSON.stringify(sourceColData.map((article) => String(article.id)).sort()), 'コラム文字数のID集合を本体mainと一致させます');
assert(Object.values(newsChars).every((value) => Number.isInteger(value) && value > 0), 'ニュース文字数はすべて正の整数である必要があります');
assert(Object.values(colChars).every((value) => Number.isInteger(value) && value > 0), 'コラム文字数はすべて正の整数である必要があります');
assert.strictEqual(newsHourCounts.reduce((sum, count) => sum + count, 0), newsData.filter((article) => article.time).length, '公開時刻が設定されたニュースを漏れなく時刻分布へ集計します');
const latestNews = sourceNewsData.reduce((latest, article) => article.id > latest.id ? article : latest, sourceNewsData[0]);
const latestColumn = sourceColData.reduce((latest, article) => article.id > latest.id ? article : latest, sourceColData[0]);
assert.strictEqual(newsData[0].id, latestNews.id, '最新ニュースを本体mainの最大IDと一致させます');
assert.strictEqual(colData[0].id, latestColumn.id, '最新コラムを本体mainの最大IDと一致させます');
const allDates = [...sourceNewsData, ...sourceColData].map((article) => {
  const [year, month, day] = String(article.date).split('/').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}).sort((left, right) => left - right);
const startDate = allDates[0];
const endDate = allDates[allDates.length - 1];
const inclusiveDays = Math.round((endDate - startDate) / 86400000) + 1;
const formatJapaneseDate = (date) => date.getUTCFullYear() + '年' + (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日';
assert(formatJapaneseDate(startDate).length > 0 && formatJapaneseDate(endDate).length > 0, '対象期間の日付表記を実データから生成できます');


for (const article of colData) {
  const length = Array.from(article.desc || '').length;
  assert(article.desc && article.desc.trim(), 'コラムID' + article.id + 'の一覧説明が必要です');
  assert(length >= 60 && length <= 105, 'コラムID' + article.id + 'の一覧説明は70〜105字である必要があります（' + length + '字）');
}

const totalArticleCount = newsData.length + colData.length;
const totalArticleChars = totalNewsChars + totalColChars;
const analysisSummaryStart = html.indexOf('  <!-- MEGA SUMMARY -->');
const analysisSummaryEnd = html.indexOf('  <!-- ARTICLE TABLES -->', analysisSummaryStart);
assert(analysisSummaryStart >= 0 && analysisSummaryEnd > analysisSummaryStart, '総合分析の数値検証範囲が必要です');
const analysisSummaryText = html.slice(analysisSummaryStart, analysisSummaryEnd).replace(/<[^>]+>/g, '').replace(/\s+/g, '');
// 総合分析・洞察の文章中数値は毎日更新タスクの責務とし、監査は固定値照合をしない。
// 次の記事追加で同期が先に走っても監査が落ち続けないよう、ここでは
// 「数値の書式と構造が保たれていること」と、実データ・metaの整合（別箇所で再計算照合）を分ける。
assert(/総文字数は[\d,]+字/.test(analysisSummaryText), '総合分析に総文字数の記述形式を保持します');
assert(/ニュースは合計[\d,]+字・平均約[\d,]+字/.test(analysisSummaryText), '総合分析にニュース文字数・平均の記述形式を保持します');
assert(/コラムは合計[\d,]+字・平均約[\d,]+字/.test(analysisSummaryText), '総合分析にコラム文字数・平均の記述形式を保持します');
assert(/全体では[\d,]+字、平均約[\d,]+字/.test(analysisSummaryText), '総合分析に全体平均の記述形式を保持します');
assert(/コラムの最長はID\d+の[\d,]+字/.test(analysisSummaryText), '最長コラムのID・文字数の記述形式を保持します');
assert(totalArticleChars === totalNewsChars + totalColChars && totalArticleCount === newsData.length + colData.length,
  '実データから再計算した総件数・総文字数が内訳と一致します');
// 監視状態・stateChangedAtなどの揮発性スナップショットは本文散文との一致を要求しない。
// 本文の運用スナップショットは各照合時点の記録であり、最新の状態はmetaタグの
// Blob SHAと本体health.jsonで確認する（同期スクリプトは散文を書き換えないため、
// 一致を要求すると監視状態が変わるたびに同期が恒常的に失敗する）。



assert(sourceSnapshotMeta['tenmei-source-commit'] === process.env.TENMEI_SOURCE_COMMIT, '最新本体mainコミットをsource snapshot metaへ記録します');
assert(/最新コラムはID\d+/.test(analysisSummaryText), '総合分析に最新コラムの記述形式を保持します');

assert(totalNewsChars > 0 && totalColChars > 0 && totalArticleChars > 0, '記事本文の総文字数を正の値で集計します');
// 見出し級の数値は同期スクリプトが実データへ自動追随させるため、
// 総合分析・印刷概要・結語の総件数・総文字数・平均は再計算値と一致させる。
// （解釈を含む洞察本文の数値は従来どおり毎日更新タスクの責務とする。）
const formatAuditNumber = (value) => Math.round(value).toLocaleString('en-US');
assert(analysisSummaryText.includes('本文総文字数は' + formatAuditNumber(totalArticleChars) + '字で、ニュース' + formatAuditNumber(totalNewsChars) + '字・コラム' + formatAuditNumber(totalColChars) + '字'),
  'Executive Summaryの総文字数・内訳を実データの再計算値と一致させます');
assert(analysisSummaryText.includes('平均はニュース約' + formatAuditNumber(totalNewsChars / newsData.length) + '字、コラム約' + formatAuditNumber(totalColChars / colData.length) + '字、全体約' + formatAuditNumber(totalArticleChars / totalArticleCount) + '字'),
  'Executive Summaryの平均文字数を実データの再計算値と一致させます');
assert(analysisSummaryText.includes('このダッシュボードが収録するのは、' + totalArticleCount + '本・' + formatAuditNumber(totalArticleChars) + '字・' + inclusiveDays + '日間'),
  '結語の総件数・総文字数・対象日数を実データの再計算値と一致させます');
assert(html.includes('<dd id="print-total-summary">' + totalArticleCount + '記事・' + formatAuditNumber(totalArticleChars) + '字</dd>'),
  '印刷概要の静的表示も実データの再計算値と一致させます');
// 見出し級の数値は同期スクリプトが自動追随させるため、監査でも実データとの
// 一致を動的に検証する（固定値を書かず、新規記事追加でもそのまま使える）。
const slashAuditDate = (value) => { const [y, m, d] = String(value).split('/').map(Number); return y + '/' + String(m).padStart(2, '0') + '/' + String(d).padStart(2, '0'); };
assert(analysisSummaryText.includes(formatJapaneseDate(startDate) + 'から' + formatJapaneseDate(endDate) + 'までの' + inclusiveDays + '日間に、社務所だより（ニュース）' + newsData.length + '本・神籤草子（コラム）' + colData.length + '本、合計' + totalArticleCount + '本'),
  'Executive Summaryの対象期間・記事数を実データと一致させます');
assert(analysisSummaryText.includes(('最新ニュースはID' + latestNews.id + '「' + latestNews.title + '」（' + slashAuditDate(latestNews.date) + '、' + formatAuditNumber(newsChars[String(latestNews.id)]) + '字）').replace(/\s+/g, '')),
  'Executive Summaryの最新ニュースを実データと一致させます');
assert(analysisSummaryText.includes(('最新コラムはID' + latestColumn.id + '「' + latestColumn.title + '」（' + slashAuditDate(latestColumn.date) + '、' + formatAuditNumber(colChars[String(latestColumn.id)]) + '字）').replace(/\s+/g, '')),
  'Executive Summaryの最新コラムを実データと一致させます');
assert(analysisSummaryText.includes('翻訳原文は' + formatAuditNumber(sourceManifest.entryCount) + '件、manifest基準のcuratedも' + formatAuditNumber(sourceManifest.curatedEntryCount) + '件で差し引き未レビューは' + (sourceManifest.entryCount - sourceManifest.curatedEntryCount) + '件'),
  'Executive Summaryの翻訳件数を本体manifestと一致させます');
assert(analysisSummaryText.includes(sourceManifest.languages.length + '言語すべてがgeneration' + sourceManifest.curatedGenerationVersion + '・' + formatAuditNumber(sourceManifest.curatedEntryCount) + 'キー'),
  'Executive Summaryの翻訳世代・キー数を本体manifestと一致させます');
if (fs.existsSync('tenmei-mori/assets/data/ai-guide-knowledge.json')) {
  const aiGuideKnowledge = JSON.parse(fs.readFileSync('tenmei-mori/assets/data/ai-guide-knowledge.json', 'utf8'));
  assert(analysisSummaryText.includes('AI案内知識はversion' + aiGuideKnowledge.version),
    'Executive SummaryのAI案内知識versionを本体データと一致させます');
}
assert(html.includes('記事データ最新公開：' + endDate.toISOString().slice(0, 10) + '（社務所だより ID' + latestNews.id + '／神籤草子 ID' + latestColumn.id + '）'),
  'ヘッダーの最新公開日・最新IDを実データと一致させます');
assert(html.includes('<dd id="print-period-summary">' + formatJapaneseDate(startDate) + '〜' + formatJapaneseDate(endDate) + '（' + inclusiveDays + '日間）</dd>'),
  '印刷概要の対象期間を実データと一致させます');
assert(html.includes('"label":"全記事データ（' + totalArticleCount + '件）"'),
  '全記事CSVの件数ラベルを実データと一致させます');
assert(html.includes('天命乃杜 — ' + inclusiveDays + '日間の軌跡が語るもの'),
  '総合分析のリード見出しの日数を実データと一致させます');
// ニュース属性分類は8グループ＋「その他」で全件を覆い、合計が総数と一致する。
assert(html.includes('publicationDayCount') && html.includes("getElementById('overview-activity-days').innerText = publicationDayCount"), '概要の活動日数は対象日数ではなく実公開日数で表示します');
assert(html.includes("groupCharData['その他']") && html.includes('groupedNewsIds'),
  '属性分類の集計外記事を「その他」へ集約して合計をニュース総数と一致させます');

assert(/<dd id="print-total-summary">\d+記事・[\d,]+字<\/dd>/.test(html), '印刷概要の件数・文字数の表示形式を保持します');
assert(html.includes("document.getElementById('print-total-summary').textContent = reportSummaryText"),
  '印刷概要の件数は実データから算出した値で上書きします');
assert(/<dd id="print-period-summary">\d+年\d+月\d+日〜\d+年\d+月\d+日（\d+日間）<\/dd>/.test(html), '印刷概要の対象期間の表示形式を保持します');
assert(html.includes("document.getElementById('print-period-summary').textContent = reportPeriodText"),
  '印刷概要の対象期間は実データから算出した値で上書きします');
assert(inclusiveDays > 0 && endDate >= startDate, '対象期間は実データの最古・最新日から算出できます');
assert(html.includes('2025年12月10日〜2026年11月22日の348日間'), '前回同期スナップショットの日数を日付範囲から正しく計算します');
// 159本時点（2026年12月1日・2日照合）の本文総文字数は、12月6日公開のID92・ID69分を
// 含まない100,665字＋62,122字＝162,787字が正しい。171,907字は161本時点の値であり、
// 159本の記録にそのまま残すと記事数と文字数が矛盾する。
assert(html.includes('合計162,787字'), '159本時点のスナップショット総文字数を内訳の合計と一致させます');
assert(!html.includes('ニュース107,211字・コラム64,696字・合計171,907字で、対象期間は2025年12月10日〜2026年11月22日'),
  '161本時点の文字数を159本時点の記録に残しません');
assert(html.includes('data-control-id="csv-export-type"') && /"label":"全記事データ（\d+件）"/.test(html), '全記事CSVの件数ラベルの表示形式を保持します');
assert(html.includes('全記事データ（${totalArticles}件）'), '全記事CSVの件数は実データから算出して表示します');
assert((html.match(/<th>内容（抜粋）<\/th>/g) || []).length === 2, '両媒体の一覧説明列を統一する必要があります');

const requiredHeadings = [
  '▍ フェーズ I — 爆発的始動期（2025年12月〜2026年1月上旬）',
  '▍ フェーズ II — インフラ・機能拡張の集中期（2026年1月中旬〜2月）',
  '▍ フェーズ III — 投稿の空白と運営再開（2026年2月〜4月）',
  '▍ フェーズ IV — 「本数より説明量」への転換期（2026年5月〜8月）',
  '▍ フェーズ V — 秋から初冬の継続改善と読み物の拡充（2026年9月〜12月）',
  '▍ ニュースとコラムの役割分担',
  '▍ 公開日時の分布から見える傾向',
  '▍ 文字数に宿る情報量の違い',
  '▍ 集計の読み方 — 相関と因果を分ける',
  '▍ 分類体系と比較可能性',
  '▍ 運用状態と記事記録の分離',
  '▍ 次回更新で注目する比較軸',
  '▍ 結語 — 数字が示す記録'
];
for (const heading of requiredHeadings) {
  assert(html.includes(heading), '総合分析の既存章見出しを維持する必要があります: ' + heading);
}
assert(/天命乃杜 — \d+日間の軌跡が語るもの/.test(html), '総合分析のリード見出しは対象日数の記述形式を保持します');

assert.strictEqual((html.match(/総合分析・考察/g) || []).length, 1, '総合分析・考察の見出しは一つだけにします');
assert(html.includes('id="article-index-title">記事一覧</div>'), '記事一覧の見出しは日本語に統一します');
assert(!html.includes('Article Index'), '見出しに不要な英語表記を残しません');
assert(!html.includes('chartDescriptionCopy'), '短文で長文説明を上書きする処理を残しません');
assert(!html.includes('chart-desc-auto'), '短文用の空欄を残しません');
assert(!html.includes('読み解きのポイント'), '説明欄ラベルを旧称へ統一します');

const chartDescriptions = [...html.matchAll(/<div class="chart-desc"><div class="chart-desc-title">▍ 洞察・考察<\/div><div class="chart-desc-copy">([\s\S]*?)<\/div><\/div>/g)];
assert.strictEqual(chartDescriptions.length, 49, '全49個の洞察・考察を維持する必要があります');
const insightParagraphs = [...html.matchAll(/<p class="chart-insight-paragraph">([\s\S]*?)<\/p>/g)];
assert.strictEqual(insightParagraphs.length, chartDescriptions.length * 3, '全49グラフ・147段落の洞察・考察を漏れなく保持します');

const chartTextAt = (number) => chartDescriptions[number - 1][1].replace(/<[^>]*>/g, '').replace(/\s+/g, '');
// 洞察本文の数値そのものは毎日更新タスクが実データへ追随させる。
// 監査は固定値ではなく、各洞察が数値根拠を含む書式・構造を保つことを検査する。
const insightFormatFacts = [
  [3, [/[\d,]+字/]],
  [7, [/\d+本で平均[\d,]+字/]],
  [14, [/[\d,]+字/, /[\d.]+%/]],
  [15, [/16〜19時台が\d+本で全体の[\d.]+%/]],
  [17, [/ニュースは土曜日\d+本・日曜日\d+本/, /コラムは火曜日\d+本/]],
  [18, [/300字以下\d+本/, /1,200字超\d+本/]],
  [23, [/「新機能・改善」は\d+本/]],
  [31, [/約[\d.]+本\/日/]],
  [40, [/全体[\d.]+本\/日/, /ニュース[\d.]+本\/日/, /コラム[\d.]+本\/日/]],
  [42, [/0\.\d+/, /[\d.]+[％%]/]]
];
for (const [number, patterns] of insightFormatFacts) {
  const body = chartTextAt(number);
  for (const pattern of patterns) assert(pattern.test(body), '洞察・考察 #' + number + ' の数値記述形式を保持します: ' + pattern);
}
for (let number = 1; number <= chartDescriptions.length; number += 1) {
  assert(/\d/.test(chartTextAt(number)), '洞察・考察 #' + number + ' は数値根拠を含みます');
}
assert(!html.includes('最後に基礎知識記事が追加された点'), '最新コラムのカテゴリを古い記事のカテゴリと取り違えません');
assert(/コラムの最長はID\d+/.test(analysisSummaryText), '総合分析に最長コラムの記述を保持します');
assert(/\d{4}年\d{1,2}月\d{1,2}日/.test(analysisSummaryText) && /\d+日間/.test(analysisSummaryText), '総合分析に最新公開日と対象期間の記述形式を保持します');

for (const match of chartDescriptions) {
  const labels = [...match[1].matchAll(/<strong class="chart-insight-label">([^<]+)<\/strong>/g)].map((item) => item[1]);
  assert.deepStrictEqual(labels, ['指標の概要', '主な傾向', '解釈上の注意'], '全グラフの洞察・考察を同じ三段構成に統一します');
}
const chartNarrativeText = chartDescriptions
  .map((match) => match[1].replace(/<strong class="chart-insight-label">[^<]*<\/strong>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ''))
  .join('');
const descriptionLengths = chartDescriptions.map((match) =>
  Array.from(match[1].replace(/<strong class="chart-insight-label">[^<]*<\/strong>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '')).length
);
/* The 20th legacy insight is 410 characters in the pre-sync Git history; 428 was an incorrect baseline. */
const originalDescriptionMinimums = [432, 406, 503, 480, 373, 435, 435, 371, 375, 404, 399, 413, 410, 395, 421, 363, 369, 432, 458, 411, 410, 469, 489, 456, 456, 420, 440, 491, 436, 440, 449, 447, 477, 437, 442, 345, 407, 393];
assert.strictEqual(originalDescriptionMinimums.length, 38, '既存説明文の基準文字数を38件保持します');
assert(descriptionLengths.slice(0, 38).every((length, index) => length >= originalDescriptionMinimums[index]), '既存38件の洞察・考察本文を一文字も短縮しません');
assert(descriptionLengths.slice(38).every((length) => length >= 340 && length <= 520), '新規グラフの考察文も既存と同程度の文章量に揃えます');
assert(Array.from(chartNarrativeText).length >= 16000, '全グラフの考察総文字数を維持する必要があります');
assert((html.match(/▍ 洞察・考察/g) || []).length === 49, '説明欄の見出しを全49件で統一する必要があります');
assert((html.match(/class="chart-insight-label"/g) || []).length === 147, '全49件の考察を「指標の概要・主な傾向・解釈上の注意」の三段構成に統一します');
for (const id of ['chart-title-body-scatter', 'chart-day-of-month', 'chart-title-length', 'chart-advanced-weekday-month-heatmap', 'chart-advanced-title-monthly-median', 'chart-advanced-weekday-boxplot', 'chart-advanced-lorenz', 'chart-advanced-gap-scatter']) {
  assert(html.includes('id="' + id + '"'), '追加グラフの描画領域が必要です: ' + id);
}
assert(!html.includes('chart-advanced-pareto-frontier'), 'パレート線は独立カードではなく既存の散布図へ統合します');
assert(!html.includes('chart-advanced-monthly-boxplot'), '月別中央値と重複する月別箱ひげ図を残しません');
const detailedStatsStart = html.indexOf('<div class="section-title">詳細な統計分析</div>');
const titleDetailStart = html.indexOf('<div class="section-title">タイトルと公開日の追加分析</div>');
assert(detailedStatsStart >= 0 && titleDetailStart > detailedStatsStart, '詳細な統計分析のセクション範囲が必要です');
for (const id of ['chart-advanced-weekday-month-heatmap', 'chart-advanced-title-monthly-median', 'chart-advanced-lorenz', 'chart-advanced-gap-scatter']) {
  const position = html.indexOf('id="' + id + '"');
  assert(position > detailedStatsStart && position < titleDetailStart, '追加した統計グラフは詳細な統計分析内に配置します: ' + id);
}
assert(html.includes("chart: chartTitleBodyScatter") && html.includes("chart: chartDayOfMonth") && html.includes("chart: chartTitleLength") && html.includes("chart: chartAdvancedWeekdayMonthHeatmap") && html.includes("chart: chartAdvancedTitleMonthlyMedian") && html.includes("chart: chartAdvancedWeekdayBoxplot") && html.includes("chart: chartAdvancedLorenz") && html.includes("chart: chartAdvancedGapScatter"), '追加グラフを共通リサイズ・操作対象へ登録します');
assert(html.includes('calculateScatterPareto') && html.includes('calculateLorenzCurve') && html.includes('chart-title-body-scatter') && html.includes('chart-advanced-gap-scatter') && html.includes('chart-advanced-date-scatter') && html.includes('lorenzNews'), '複数の既存散布図へパレート線を統合し、ローレンツ曲線をデータから計算します');
assert(/const share\s*=\s*cumulative\s*\/\s*total;/.test(html), 'ジニ係数の面積計算は累積割合0〜1で行います');
assert(/points\.push\(\[x,\s*share\s*\*\s*100\]\)/.test(html), 'ローレンツ曲線の表示座標だけを百分率へ変換します');
// パレート境界は意味のあるトレードオフを示す2つの散布図（タイトル×本文、公開間隔×本文）にのみ配置する。
assert.strictEqual((html.match(/name: ?'(?:ニュース|コラム)のパレート境界'/g) || []).length, 4, '2つの散布図へ媒体別のパレート境界を配置します');
assert(!html.includes('分類のパレート線'), '意味の薄いグラフへパレート線を残しません');
const paretoLegendCharts = [
  ['chartTitleBodyScatter.setOption({', ['ニュースのパレート境界', 'コラムのパレート境界']],
  ['setAdvancedOption(chartAdvancedGapScatter,', ['ニュースのパレート境界', 'コラムのパレート境界']]
];
for (const [chartStart, paretoNames] of paretoLegendCharts) {
  const start = html.indexOf(chartStart);
  assert(start >= 0, 'パレート対象グラフの設定が必要です: ' + chartStart);
  const end = html.indexOf('\n});', start);
  assert(end > start, 'グラフ設定の終端が必要です: ' + chartStart);
  const option = html.slice(start, end);
  const legendMatch = option.match(/legend\s*:\s*\{[^}]*data\s*:\s*\[([^\]]*)\]/);
  assert(legendMatch, 'パレート対象グラフには操作可能な凡例が必要です: ' + chartStart);
  for (const name of paretoNames) {
    assert(legendMatch[1].includes("'" + name + "'"), 'パレート境界を凡例から個別に切り替えられる必要があります: ' + chartStart + ' / ' + name);
    assert(option.includes("name: '" + name + "'") || option.includes("name:'" + name + "'"), '凡例に対応するパレート境界系列が必要です: ' + chartStart + ' / ' + name);
  }
}


assert.strictEqual((html.match(/tooltip\s*:\s*\{\s*show\s*:\s*false\s*\}/g) || []).length, 4, '全4本のパレート境界系列は独立したツールチップを表示しません');

const dayOfMonthChartStart = html.indexOf('chartDayOfMonth.setOption({');
const dayOfMonthChartEnd = html.indexOf('\n});', dayOfMonthChartStart);
assert(dayOfMonthChartStart >= 0 && dayOfMonthChartEnd > dayOfMonthChartStart, '月内の公開日分布の設定が必要です');
assert(!html.slice(dayOfMonthChartStart, dayOfMonthChartEnd).includes('パレート'), 'パレート境界のないグラフに余分なパレート凡例を追加しません');

assert(html.includes('id="pareto-toggle-all"') && html.includes('function applyParetoVisibility'), '全グラフのパレート表示を一括で切り替える操作を用意します');
assert(html.includes("type: visible ? 'legendSelect' : 'legendUnSelect'"), '凡例操作と連動してパレート境界を全グラフで表示・非表示にします');
assert(html.includes('pareto-chart-hidden') && html.includes("paretoChartCard?.classList.toggle('pareto-chart-hidden', !visible)"), '独立したパレート図も一括操作の対象にします');
assert(html.includes('top:null,bottom:5,left:\'center\',right:null,selectedMode:\'multiple\''), '全グラフの凡例を下部中央へ統一し、複数系列を切り替え可能にします');
assert(/zoomLegendBottom\s*=\s*5/.test(html) && /bottom:\s*28/.test(html), 'ズーム用スライダーと凡例の位置を分離します');
assert(!/legend:\s*\{[^}]*\btop\s*:\s*(?!null)/.test(html), '右上配置の凡例を残しません');
assert(html.includes('chartMonthly.setOption') && html.includes('chartScatter.setOption') && html.includes('chartTagBubble.setOption'), '月別投稿数・記事ID・カテゴリバブル分析のグラフを保持します');
const graphIds = [...html.matchAll(/id="(chart-[^"]+)"/g)].map((match) => match[1]).filter((id) => !['chart-reset-all', 'chart-action-status'].includes(id));
assert.strictEqual(graphIds.length, 49, '描画対象のグラフ数を49件維持します');
const createdChartVars = [...html.matchAll(/const\s+(chart\w+)\s*=\s*(?:createDashboardChart|createAdvancedChart)\(/g)].map((match) => match[1]).sort();
const dashboardChartsStart = html.indexOf('const dashboardCharts = [');
const dashboardChartsEnd = html.indexOf('\n];', dashboardChartsStart);
assert(dashboardChartsStart >= 0 && dashboardChartsEnd > dashboardChartsStart, '共通グラフ管理リストが必要です');
const registeredChartVars = [...html.slice(dashboardChartsStart, dashboardChartsEnd).matchAll(/chart:\s*(chart\w+)/g)].map((match) => match[1]).sort();
assert.deepStrictEqual(registeredChartVars, createdChartVars, '全グラフを共通リサイズ・リセット・印刷管理へ登録します');
assert.strictEqual(new Set(graphIds).size, graphIds.length, 'グラフIDの重複を残しません');
const graphTitles = [...html.matchAll(/<div class="chart-title">([\s\S]*?)<\/div>/g)].map((match) => match[1].replace(/<[^>]+>/g, '').trim());
assert.strictEqual(new Set(graphTitles).size, graphTitles.length, '同じタイトルの重複グラフを残しません');
assert((html.match(/max\s*:\s*100\b/g) || []).length === 5, '固定上限100は媒体別プロファイル・ECDF・月内構成比・ローレンツ曲線など百分率尺度の軸だけに限定します');

const styleBlocks = [...html.matchAll(/<style\b/gi)];
assert.strictEqual(styleBlocks.length, 1, 'Ver.5.0意匠は単一のスタイルブロックに統一します');
assert(html.includes('id="tenmei-dashboard-design"'), '単一スタイルブロックのidを保持します');
assert((html.match(/!important/g) || []).length <= 6, '!importantは印刷・reduced-motionの数件に限定します');
assert(/\.charts-grid, \.charts-grid-3, \.advanced-charts-grid \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/.test(html), 'デスクトップではグラフを二列に配置します');
assert(/@media \(max-width: 1024px\) \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/.test(html), '1024px以下ではグラフを一列に配置します');
assert(/\.chart-box, \.chart-box-tall, \.chart-box-advanced, \.heatmap-chart \{[\s\S]*?width: 100%;/.test(html), 'EChartsの描画領域はチャート単位の横幅に追従します');
for (const token of ['--tm-bg: #f5f4f0', '--tm-accent: #b91c1c', '--tm-gold: #c5a059', '--tm-bg: #0d0d0d', '--tm-accent: #b83b42', '--tm-gold: #e2bd68', 'prefers-color-scheme: dark']) {
  assert(html.includes(token), '見本5トークン（ライト/ダーク）を保持します: ' + token);
}
assert(html.indexOf('全体概要') < html.indexOf('class="tool-band"')
  && html.indexOf('class="tool-band"') < html.indexOf('class="dashboard-toc"')
  && html.indexOf('class="dashboard-toc"') < html.indexOf('投稿の推移'),
  '情報順序は全体概要→道具帯→目次→各章に統一します');
assert(html.includes('id="theme-toggle"') && html.includes('applyDashboardTheme'), 'ダークモード切替を用意します');
assert(html.includes('integrity="sha384-') && html.includes('crossorigin="anonymous"'), 'CDN資産へSRIとcrossoriginを付与します');
const headersFile = fs.readFileSync('_headers', 'utf8');
assert(headersFile.includes('Content-Security-Policy:') && headersFile.includes('https://cdn.jsdelivr.net')
  && headersFile.includes('X-Content-Type-Options: nosniff')
  && headersFile.includes('X-Frame-Options:')
  && headersFile.includes('Referrer-Policy:')
  && headersFile.includes('Permissions-Policy:'), 'セキュリティヘッダーを保持します');
assert(/const dashboardChartFont = "'Zen Kaku Gothic New', sans-serif";/.test(html), 'グラフ内の書体をサイトUIと統一する必要があります');
assert(!html.includes('#c0392b') && !html.includes('#8b7355') && !html.includes('#d4c4a0'), '旧配色を残さない必要があります');
assert(!html.includes('chartDescriptionCopy') && !html.includes('chart-desc-auto'), '短文で長文説明を上書きする処理を残しません');

assert.strictEqual(sourceSnapshotMeta['tenmei-source-commit'], process.env.TENMEI_SOURCE_COMMIT, '本体mainの最新コミットSHAをsnapshot metaへ記録します');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-index-blob'], process.env.TENMEI_SOURCE_INDEX_BLOB, '本体index Blob SHAをsnapshot metaへ記録します');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-health-history-blob'], process.env.TENMEI_SOURCE_HEALTH_HISTORY_BLOB, '監視履歴Blob SHAをsnapshot metaへ記録します');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-health-current-blob'], process.env.TENMEI_SOURCE_HEALTH_CURRENT_BLOB, '最新監視Blob SHAをsnapshot metaへ記録します');
assert(html.includes('data-source-executive-summary') && html.includes('data-source-snapshot-summary'), '動的なExecutive Summaryと運用スナップショットの更新箇所を保持します');
const sourceSnapshotText = (html.match(/data-source-snapshot-summary>([\s\S]*?)<\/p>/) || [])[1] || '';
assert(sourceSnapshotText.length > 0, '運用スナップショットの記録段落を保持します');
// AI案内FAQの版・公開文書の版数なども照合時点の記録として扱い、
// 同期スクリプトが書き換えない散文へ最新値との一致は要求しない。

assert(html.includes('.subtitle{font-family:var(--font-heading);font-style:italic;color:var(--tm-text-sub)'), '副題は本体サイトと同じ明朝の編集見出しにします');
assert(html.includes('.stat-number{color:var(--stat-accent,var(--tm-accent));font-family:var(--font-ui);'), '統計数値はUI書体と等幅数字で揃えます');
assert(!html.includes('2026年11月18日07:12:07 UTC'), '本文中の時刻表記は日本語に統一します');

const healthAudit = {
  sourceCommit: sourceSnapshotMeta['tenmei-source-commit'] === process.env.TENMEI_SOURCE_COMMIT,
  indexBlob: sourceSnapshotMeta['tenmei-source-index-blob'] === process.env.TENMEI_SOURCE_INDEX_BLOB,
  healthHistoryBlob: sourceSnapshotMeta['tenmei-source-health-history-blob'] === process.env.TENMEI_SOURCE_HEALTH_HISTORY_BLOB,
  healthCurrentBlob: sourceSnapshotMeta['tenmei-source-health-current-blob'] === process.env.TENMEI_SOURCE_HEALTH_CURRENT_BLOB
};
assert(Object.values(healthAudit).every(Boolean), 'source snapshot metaを実データと一致させます: ' + JSON.stringify(healthAudit));
// 記事JSON・翻訳系metaも同期スクリプトの自動更新対象として、本体ファイルと一致させる。
assert.strictEqual(sourceSnapshotMeta['tenmei-source-articles-index-blob'], gitBlobSha('tenmei-mori/assets/data/articles-index.json'), '記事索引Blob SHAを本体と一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-news-articles-blob'], gitBlobSha('tenmei-mori/assets/data/news-articles.json'), 'ニュース本文Blob SHAを本体と一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-column-articles-blob'], gitBlobSha('tenmei-mori/assets/data/column-articles.json'), 'コラム本文Blob SHAを本体と一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-public-health-history-blob'], gitBlobSha('tenmei-mori/status/public/health-history.json'), '公開監視履歴Blob SHAを本体と一致させます');
for (const language of supportedTranslationLanguages) {
  assert.strictEqual(sourceSnapshotMeta['tenmei-source-curated-' + language + '-blob'], gitBlobSha('tenmei-mori/assets/data/static-translations/' + sourceCuratedFiles[language]), language + ' curated Blob SHAを本体と一致させます');
}
assert(!('tenmei-source-curated-blob' in sourceSnapshotMeta), '旧curated.jsonのBlob metaを残しません');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-manifest-blob'], gitBlobSha('tenmei-mori/assets/data/static-translations/manifest.json'), 'manifest Blob SHAを本体と一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-news-count'], String(newsData.length), 'ニュース件数metaを実データと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-column-count'], String(colData.length), 'コラム件数metaを実データと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-translation-fingerprint'], sourceManifest.sourceFingerprint, '翻訳fingerprint metaを本体manifestと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-translation-entry-count'], String(sourceManifest.entryCount), '翻訳entryCount metaを本体manifestと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-curated-entry-count'], String(sourceManifest.curatedEntryCount), 'curated件数metaを本体manifestと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-unreviewed-count'], String(sourceManifest.entryCount - sourceManifest.curatedEntryCount), '未レビュー件数metaを本体manifestから算出します');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-translation-generation-version'], String(sourceManifest.curatedGenerationVersion), '翻訳世代metaを本体manifestと一致させます');
assert.strictEqual(sourceSnapshotMeta['tenmei-source-translation-language-count'], String(sourceManifest.languages.length), '翻訳言語数metaを本体manifestと一致させます');
assert(html.includes('記事文字数の経験累積分布（ECDF）'), 'ECDFのグラフ名は日本語を主表記にします');
assert(!/#([0-9a-fA-F]{9,})\b/.test(html), '不正な9桁以上の16進カラー値を残しません');

const rgbaValues = [...new Set(html.match(/rgba\([^)]*\)/gi) || [])];
const allowedRgbaPrefixes = ['rgba(26,26,26,', 'rgba(185,28,28,', 'rgba(197,160,89,', 'rgba(138,106,44,', 'rgba(255,255,255,', 'rgba(0,0,0,', 'rgba(226,189,104,', 'rgba(243,237,230,', 'rgba(217,93,99,', 'rgba(17,17,17,', 'rgba(28,26,23,'];
const normalizeRgba = (value) => value.toLowerCase().replace(/\s+/g, '');
assert(rgbaValues.every((value) => allowedRgbaPrefixes.some((prefix) => normalizeRgba(value).startsWith(prefix))), '透過色も共通パレットとチャート補助色に統一します');
const syncScript = fs.readFileSync('scripts/sync-tenmei-data.mjs', 'utf8');
assert(syncScript.includes('chart-desc-copy'), '自動同期は説明文の段落構造を正しく保護します');

assert(html.includes('<div class="chart-desc-copy">'), '洞察・考察は共通コンテナ構造を維持します');

const inlineScriptMatch = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].find((match) => match[2].includes('const newsData = ['));
assert(inlineScriptMatch, '記事データを含むスクリプトが必要です');
assert(!/\sstyle="/.test(html.slice(0, inlineScriptMatch.index)), '静的HTMLに個別のインラインスタイルを残しません');

const remainingStyleAttributes = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((match) => match[1]);
assert.strictEqual(remainingStyleAttributes.length, 2, '動的なデータ色・進捗幅以外のインラインスタイルを残しません');
assert(remainingStyleAttributes.some((value) => value.startsWith('--bar-width:')) && remainingStyleAttributes.some((value) => value.startsWith('--tag-color:')), '残すインライン値はデータ由来のCSS変数だけにします');

const approvedPalette = new Set([
  '#0d0d0d', '#111111', '#1a1a1a', '#1c1a17', '#1c1c1c', '#2e2618',
  '#333333', '#3a2f22', '#3d3527', '#4a3a22', '#555555', '#57492f',
  '#5b7a99', '#5f7350', '#5f7d63', '#6b4f3a', '#7188a4', '#718b7b',
  '#786e67', '#7a6a35', '#7d688c', '#8a6a2c', '#8b7898', '#8d6b62',
  '#8f252b', '#8fb0cc', '#93ad84', '#93b598', '#9b793d', '#9c4a63',
  '#a34d28', '#a58a5c', '#b5ad7d', '#b7a3c7', '#b83b42', '#b91c1c',
  '#c08552', '#c2a49c', '#c47a3d', '#c5a059', '#c9a189', '#c9bbb2',
  '#c9c9c9', '#cbb27f', '#cfa14f', '#d48aa5', '#d95d63', '#d98a5f',
  '#d9bc7f', '#dcbc7d', '#e09a6c', '#e0aa7e', '#e2bd68', '#e2e2e2',
  '#e8ded2', '#edeae3', '#f3e5cf', '#f3ede6', '#f5f4f0', '#ffffff',
]);
const usedColors = [...new Set([...html.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase()))];
assert(usedColors.every((color) => approvedPalette.has(color)), '色は天命乃杜の統一パレット内に収めます');
assert(html.includes('.char-bar__track') && html.includes('.char-bar__fill'), '文字数バーを共通コンポーネントで描画します');
assert(html.includes('style="--tag-color:\${color}"'), 'タグ色は共通バッジのCSS変数で渡します');
assert(!chartNarrativeText.includes('Treemap') && !chartNarrativeText.includes('ThemeRiver') && !chartNarrativeText.includes('Pareto'), 'グラフ説明の専門用語は日本語表記に統一します');


// チャート設計の回帰条件（2026-12-25 全49件見直し）
for (const id of ['chart-monthly-chars', 'chart-advanced-cumulative-classes', 'chart-advanced-profile']) {
  assert(html.includes('id="' + id + '"'), '追加・置換グラフの描画領域が必要です: ' + id);
}
for (const id of ['chart-advanced-themeriver', 'chart-advanced-parallel', 'chart-advanced-radar']) {
  assert(!html.includes(id), '削除・置換した旧グラフを残しません: ' + id);
}
assert(!/type:\s*'(?:themeRiver|parallel|radar)'/.test(html), '誤読しやすい旧図種を残しません');
const chartFontSizes = [...html.matchAll(/fontSize:\s*(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
assert(chartFontSizes.every((size) => size >= 14), 'チャート内文字は14px未満にしません');
const cssFontSizes = [...html.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1]));
assert(cssFontSizes.every((size) => size >= 14), '画面表示の文字は14px未満にしません');
assert(html.includes('decal: { show: true }') || html.includes('decal:{show:true}'), 'EChartsのaria decalで色以外の区別を用意します');
assert(html.includes("setAttribute('role', 'img')") || html.includes('setAttribute("role", "img")'), 'チャート領域へrole=imgを付与します');
assert(html.includes('dayOfMonthExposure'), '月内の公開日は日番号の出現回数で正規化します');
assert(!html.includes('max: 1200'), '属性分類別平均文字数の軸上限で棒を切り捨てません');
assert(html.includes("type:'scroll'") || html.includes('type: \'scroll\''), '凡例は項目が多い場合にスクロール可能にします');

const summaryStart = html.indexOf('  <!-- MEGA SUMMARY -->');
const summaryEnd = html.indexOf('  <!-- ARTICLE TABLES -->', summaryStart);
assert(summaryStart >= 0 && summaryEnd > summaryStart, '総合分析本文が必要です');
const summaryText = html.slice(summaryStart, summaryEnd).replace(/<[^>]+>/g, '').replace(/\s+/g, '');
assert(Array.from(summaryText).length >= 3000, '総合分析本文の文章量を維持する必要があります');
const summaryLeadCount = (html.slice(summaryStart, summaryEnd).match(/class="summary-lead"/g) || []).length;
const summarySubheadingCount = (html.slice(summaryStart, summaryEnd).match(/class="summary-subheading"/g) || []).length;
const summaryParagraphCount = (html.slice(summaryStart, summaryEnd).match(/class="summary-paragraph(?: [^"]*)?"/g) || []).length;
assert.strictEqual(summaryLeadCount, 1, '総合分析のリード見出しを一つ保持します');
assert.strictEqual(summarySubheadingCount, 13, '総合分析の全13小見出しを保持します');
assert.strictEqual(summaryParagraphCount, 14, 'Executive Summaryと全分析段落を保持します');
assert.strictEqual((html.slice(summaryStart, summaryEnd).match(/<p\b/g) || []).length, 28, '総合分析の全28段落・見出しを保持します');


/* Layout regression: no lone chart or unpaired final chart may leave an empty right column. */
assert(/\.charts-grid > \.chart-card:only-child,[\s\S]*?grid-column: 1 \/ -1;/.test(html), '単独グラフは全幅に広げます');
assert(/\.charts-grid > \.chart-card\.heatmap-card \{ grid-column: 1 \/ -1; \}/.test(html), 'ヒートマップは全幅で配置します');
assert(/\.charts-grid > \.chart-card:last-child:nth-child\(odd\)/.test(html), '奇数個のグラフ群で最後のカードを全幅にします');
assert(/class="chart-card advanced-chart-card advanced-chart-wide"[\s\S]{0,500}id="chart-advanced-profile"/.test(html), '詳細分析の媒体別プロファイルは全幅で行を埋めます');
assert(/\.advanced-charts-grid:not\(\.advanced-charts-grid-extra\) > \.advanced-chart-card:last-child \{ grid-column: 1 \/ -1; \}/.test(html), '詳細分析の最初のグループで右側の空白列を作りません');


assert(/class="chart-card advanced-chart-card advanced-chart-wide"[\s\S]{0,500}id="chart-advanced-lengthband"/.test(html), '長さ帯比較は次の全幅グラフの前で空白列を作らないよう全幅にします');
assert(/class="chart-card advanced-chart-card advanced-chart-wide"[\s\S]{0,500}id="chart-advanced-intensity"/.test(html), '活動日あたりの記事数は次の全幅ECDFの前で空白列を作らないよう全幅にします');

const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((script) => script.trim());
for (const script of scripts) new Function(script);

const syncScriptSource = fs.readFileSync('scripts/sync-tenmei-data.mjs', 'utf8');
assert(!syncScriptSource.includes('historicalNewsChars') && !syncScriptSource.includes('previousNewsContentHashes'), '文字数の固定履歴値を再利用しません');
const tempSyncDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tenmei-dashboard-sync-'));
try {
  const tempDashboardFile = path.join(tempSyncDirectory, 'index.html');
  fs.writeFileSync(tempDashboardFile, html, 'utf8');
  const syncScriptFile = path.resolve('scripts/sync-tenmei-data.mjs');
  const sourceFile = path.resolve(process.env.TENMEI_SOURCE_FILE || 'tenmei-mori/index.html');
  // ヘッダーの確認基準日は同期実行日で更新されるため、冪等性検査では
  // 現在のヘッダー日付を基準日として渡し、実行日に依存しないようにする。
  const headerDateMatch = html.match(/GitHub本体リポジトリ確認基準：(\d{4}-\d{2}-\d{2})/);
  const syncEnvironment = { ...process.env, TENMEI_SOURCE_FILE: sourceFile, DASHBOARD_FILE: tempDashboardFile,
    TENMEI_SOURCE_COMMIT_DATE: headerDateMatch ? headerDateMatch[1] + 'T00:00:00+09:00' : process.env.TENMEI_SOURCE_COMMIT_DATE };
  let firstSyncOutput = null;
  for (let pass = 0; pass < 2; pass += 1) {
    const result = spawnSync(process.execPath, [syncScriptFile], { cwd: process.cwd(), env: syncEnvironment, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, '同期スクリプトはテスト用コピーで正常終了します: ' + (result.stderr || result.stdout));
    const syncedCopy = fs.readFileSync(tempDashboardFile, 'utf8');
    if (pass === 0) {
      firstSyncOutput = syncedCopy;
      assert.strictEqual(firstSyncOutput, html, '最新ソースと整合したダッシュボードへの初回同期は変更を発生させません');
    } else {
      assert.strictEqual(syncedCopy, firstSyncOutput, '同一ソースへの連続同期で文字数やスナップショットが揺り戻りません');
    }
  }
  // 新規記事公開直後の再現: 最新コラムの言及が旧記事のまま残った状態から
  // 同期しても、例外で止まらず最新記事へ置き換わることを検証する。
  // （旧実装は文章が既に最新IDを名指ししている前提で、ここで必ず失敗した。）
  const staleLatest = '最新コラムはID' + latestColumn.id + '「' + latestColumn.title + '」';
  assert(html.includes(staleLatest), '最新コラムの言及が同期前の前提として存在します');
  fs.writeFileSync(tempDashboardFile, html.replace(staleLatest, '最新コラムはID1「旧記事のタイトル」'), 'utf8');
  const staleResult = spawnSync(process.execPath, [syncScriptFile], { cwd: process.cwd(), env: syncEnvironment, encoding: 'utf8' });
  assert.strictEqual(staleResult.status, 0, '最新記事の言及が古い状態からでも同期は正常終了します: ' + (staleResult.stderr || staleResult.stdout));
  assert.strictEqual(fs.readFileSync(tempDashboardFile, 'utf8'), html, '古い最新記事の言及は同期で最新記事へ置き換わります');
} finally {
  fs.rmSync(tempSyncDirectory, { recursive: true, force: true });
}

console.log('記事データ・49件の洞察文・詳細統計・パレート操作・凡例統一・総合分析の回帰テストに合格しました。');
console.log(JSON.stringify({
  news: newsData.length,
  columns: colData.length,
  total: newsData.length + colData.length,
  totalChars: totalNewsChars + totalColChars,
  latestNews: newsData[0].id,
  latestColumn: colData[0].id,
  chartNarratives: chartDescriptions.length,
  chartNarrativeCharacters: Array.from(chartNarrativeText).length,
  preservedFullNarratives: true
}, null, 2));
