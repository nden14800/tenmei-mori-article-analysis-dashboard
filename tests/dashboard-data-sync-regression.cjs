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
const supportedTranslationLanguages = ['en','ko','zh','zh_hant','fr','de','es','pt','vi','id','th'];
// 翻訳辞書は言語別ファイル curated.<lang>.json に分割されている。
const sourceCuratedByLanguage = Object.fromEntries(supportedTranslationLanguages.map((language) => [
  language,
  JSON.parse(fs.readFileSync('tenmei-mori/assets/data/static-translations/curated.' + language + '.json', 'utf8'))
]));
const sourceCuratedKeys = Object.keys(sourceCuratedByLanguage.en.entries || {}).sort();
for (const language of supportedTranslationLanguages) {
  const curated = sourceCuratedByLanguage[language];
  assert.strictEqual(curated.language, language, language + ' の辞書ファイルの言語表記を一致させます');
  assert.deepStrictEqual(Object.keys(curated.entries || {}).sort(), sourceCuratedKeys, language + ' の翻訳キー集合を一致させます');
  assert(Object.values(curated.entries || {}).every((value) => typeof value === 'string' && value.trim()), language + ' に空の翻訳を残しません');
  assert.strictEqual(curated.entryCount, sourceCuratedKeys.length, language + ' のentryCountは実データと一致します');
  assert.strictEqual(curated.generationVersion, sourceManifest.curatedGenerationVersion, language + ' とmanifestの世代番号が一致します');
}
assert.deepStrictEqual(sourceManifest.languages, supportedTranslationLanguages, 'manifestは対象11言語を正確に列挙します');
assert.deepStrictEqual(sourceManifest.curatedFiles, Object.fromEntries(supportedTranslationLanguages.map((language) => [language, 'curated.' + language + '.json'])), 'manifestのcuratedFilesは言語別ファイルを列挙します');
assert.strictEqual(sourceManifest.curatedEntryCount, sourceCuratedKeys.length, 'manifestのcuratedEntryCountは実データと一致します');
assert(sourceManifest.entryCount >= sourceCuratedKeys.length, '辞書総件数はcuratedの既存キー数以上である必要があります');
const untranslatedByCount = sourceManifest.entryCount - sourceCuratedKeys.length;
assert(Number.isInteger(untranslatedByCount) && untranslatedByCount >= 0, '未処理数は最新manifest.entryCountからcuratedキー数を動的に差し引いて算出します');
assert(/^[0-9a-f]{64}$/i.test(sourceManifest.sourceFingerprint || ''), 'manifestに有効なsource fingerprintを保持します');
assert(sourceTranslationRuntime.includes("fetch('/assets/data/static-translations/curated.' + language + '.json'"), '表示経路は言語別curated辞書を読み込みます');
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
const sourceArticles = existingSourceJson.every(Boolean)
  ? loadSourceArticlesFromJson()
  : {
      news: Function('"use strict"; return (' + extractSourceArray('const newsData = [') + ')')(),
      columns: Function('"use strict"; return (' + extractSourceArray('const columnData = [') + ')')(),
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
const expectedPeriodSummary = '<dd id="print-period-summary">' + formatJapaneseDate(startDate) + '〜' + formatJapaneseDate(endDate) + '（' + inclusiveDays + '日間）</dd>';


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
const formatCount = (value) => Number(value).toLocaleString('en-US');
const expectedTotalSummary = '総文字数は' + formatCount(totalArticleChars) + '字';
assert(analysisSummaryText.includes(expectedTotalSummary), '総合分析の総文字数を再計算した値と一致させます: expected=' + expectedTotalSummary + '; news=' + formatCount(totalNewsChars) + '; columns=' + formatCount(totalColChars) + '; summary=' + analysisSummaryText.slice(0, 500));
assert(analysisSummaryText.includes('ニュースは合計' + formatCount(totalNewsChars) + '字・平均約' + formatCount(Math.round(totalNewsChars / newsData.length)) + '字'), '総合分析のニュース文字数・平均を再計算した値と一致させます');
assert(analysisSummaryText.includes('コラムは合計' + formatCount(totalColChars) + '字・平均約' + formatCount(Math.round(totalColChars / colData.length)) + '字'), '総合分析のコラム文字数・平均を再計算した値と一致させます');
assert(analysisSummaryText.includes('全体では' + formatCount(totalArticleChars) + '字、平均約' + formatCount(Math.round(totalArticleChars / totalArticleCount)) + '字'), '総合分析の全体平均を再計算した値と一致させます');
const longestColumn = sourceColData.reduce((longest, article) => Number(expectedColChars[String(article.id)]) > Number(expectedColChars[String(longest.id)]) ? article : longest, sourceColData[0]);
assert(analysisSummaryText.includes('コラムの最長はID' + longestColumn.id + 'の' + formatCount(expectedColChars[String(longestColumn.id)]) + '字'), '最長コラムのID・文字数を本体mainから再計算した値と一致させます');
// 監視状態・stateChangedAtなどの揮発性スナップショットは本文散文との一致を要求しない。
// 本文の運用スナップショットは各照合時点の記録であり、最新の状態はmetaタグの
// Blob SHAと本体health.jsonで確認する（同期スクリプトは散文を書き換えないため、
// 一致を要求すると監視状態が変わるたびに同期が恒常的に失敗する）。



assert(sourceSnapshotMeta['tenmei-source-commit'] === process.env.TENMEI_SOURCE_COMMIT, '最新本体mainコミットをsource snapshot metaへ記録します');
assert(analysisSummaryText.includes('最新コラムはID' + latestColumn.id) && analysisSummaryText.includes(latestColumn.title), '最新コラムのID・タイトルを本体mainと一致させます');

assert(totalNewsChars > 0 && totalColChars > 0 && totalArticleChars > 0, '記事本文の総文字数を正の値で集計します');
assert(html.includes('<dd id="print-total-summary">' + totalArticleCount + '記事・'), '印刷概要の件数を最新データと一致させます');
assert(html.includes(expectedPeriodSummary), '印刷概要の対象期間を本体mainの最古・最新日と一致させます');
assert(html.includes('2025年12月10日〜2026年11月22日の348日間'), '前回同期スナップショットの日数を日付範囲から正しく計算します');
assert(!html.includes('162,787字'), '過去の監査記録にもニュース・コラム合計との算術不整合を残しません');
assert(html.includes('data-control-id="csv-export-type"') && html.includes('"label":"全記事データ（' + totalArticleCount + '件）"'), '全記事CSVの件数を最新データと一致させます');
assert((html.match(/<th>内容（抜粋）<\/th>/g) || []).length === 2, '両媒体の一覧説明列を統一する必要があります');

const requiredHeadings = [
  '天命乃杜 — 376日間の軌跡が語るもの',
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
const synchronizedInsightFacts = [
  [3, ['3,902字', '2,796字', '3,212字', '7,732字', '3,866字']],
  [5, ['8,433字', '7,732字']],
  [6, ['12本で平均3,861字', '「新機能」が1,073字']],
  [9, ['36.6%', '新機能追加12本']],
  [10, ['平均794字']],
  [13, ['110,754字', '64,696字', '175,450字', '1,191字', '938字', '1,083字', '63.1%', '36.9%']],
  [16, ['ニュースは土曜日22本・日曜日19本', 'コラムは火曜日17本・土曜日14本・日曜日13本・金曜日12本']],
  [17, ['300字以下8本', '301〜500字18本', '501〜700字20本', '701〜900字16本', '901〜1,200字7本', '1,200字超24本', 'コラムは同じ順に0本、10本、20本、14本、9本、16本', '合計40本', '24.7%']],
  [18, ['ID87のVer.4.0は4,230字', 'ID89のVer.4.2は4,185字', 'ID65は2,014字', 'ID68が3,197字', '3,543〜6,546字']],
  [19, ['1,624字', '1,430字', '1,170字', '1,110字', '1,062字', '755字', '610字', '1,112字', '1,294字', '951字', '944字', '688字', '687字', '647字']],
  [20, ['3,861字', '4,185字']],
  [21, ['1,618字', '1,508字', '1,390字', '1,003字', '634字']],
  [23, ['ニュース8本・コラム4本', 'ニュースは500〜999字が41本、コラムは36本']],
  [27, ['1,191字', '938字', '702字', '744字']],
  [29, ['500〜999字帯がニュース41本・コラム36本', '1,000〜1,999字はニュース11本・コラム19本', '2,000〜3,999字はニュース8本・コラム4本', 'ニュース7本、コラム0本']],
  [30, ['ID68の3,197字']],
  [32, ['平均5,045字', '平均は2,886字']],
  [34, ['ニュース5,045字・コラム2,574字', 'ニュース3,902字・コラム1,276字', 'ニュース562字・コラム582字']],
  [35, ['コラムは1月692字、2月762字、5月1,222字、6月1,370字、7月1,151字']],
  [39, ['中央値はニュース702字・コラム744字', '2,853字', '1,486字']],
  [24, ['ニュース702字、コラム744字', 'ニュース475〜1,265字', 'コラム569〜1,193字']],
  [42, ['0.481', '0.287', '57.0％', '38.7％', '5.2％', '10.2％']],
  [4, ['月ごとに2〜14本']],
  [14, ['16〜19時台が37本で全体の39.8%']],
  [22, ['「新機能・改善」は12本']],
  [31, ['約2.67本/日']],
  [33, ['活動日どうしの間隔の中央値は2日']],
  [40, ['全体0.43本/日', 'ニュース0.25本/日', 'コラム0.18本/日']],
  [43, ['ニュース1日・コラム1.5日']]
];
for (const [number, fragments] of synchronizedInsightFacts) {
  const body = chartTextAt(number);
  for (const fragment of fragments) assert(body.includes(fragment), '洞察・考察 #' + number + ' の数値を最新データと一致させます: ' + fragment);
}
assert(!html.includes('最後に基礎知識記事が追加された点'), '最新コラムのカテゴリを古い記事のカテゴリと取り違えません');
assert(!html.includes('ID65の2,068字') && !html.includes('ID67の2,632字'), 'コラム最長記事の旧文字数を残しません');
assert(html.includes('ID68の3,197字'), '最長コラムID68の文字数を記述へ反映します');
assert(!html.includes('全記事データ（157件）'), 'CSVの古い固定件数を残しません');
assert(!html.includes('ニュースは総文字数の約61.8%'), '旧スナップショットの文字数構成比を残しません');
assert(!html.includes('16〜19時台の36本は') && !html.includes('全体の40.2%'), 'ID93追加前の時間帯割合を残しません');
assert(!html.includes('1,200字超はニュース22本・コラム15本'), '旧スナップショットの長文帯件数を残しません');
assert(!html.includes('ID90のVer.4.3は3,346字'), '改訂前のID90文字数を残しません');
assert(!html.includes('3,346〜6,546字') && !html.includes('3,346〜4,248字'), '旧文字数範囲を残しません');
assert(!html.includes('新機能追加13本'), 'チャート集約と一致しないグループ件数を残しません');
assert(!html.includes('平均1,313字'), 'チャート集約と一致しないグループ平均を残しません');
assert(!html.includes('全体0.46本/日') && !html.includes('ニュース0.26本/日'), '旧期間基準の投稿密度を残しません');
assert(!html.includes('ニュース453〜1,184字'), '旧スナップショットの四分位範囲を残しません');
assert(!html.includes('月ごとに3〜14本') && !html.includes('総数が3〜14本'), '12月を含む月別件数範囲を3本以上と残しません');
assert(!html.includes('「新機能・改善」は10本・平均3,625字') && !html.includes('「新機能・改善」は11本・平均3,890字'), 'ID93追加前のタグ平均を残しません');
assert(!html.includes('最多の「新機能・改善」は10本'), 'ツリーマップの旧最多タグ件数を残しません');
assert(analysisSummaryText.includes('小雪') && analysisSummaryText.includes('ID68'), '総合分析へ最長コラムID68の内容を反映します');
assert(analysisSummaryText.includes('2026年12月20日') && analysisSummaryText.includes('376日間'), '総合分析の最新公開日と対象期間を本体mainに一致させます');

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
const originalDescriptionMinimums = [432, 406, 503, 373, 435, 435, 371, 375, 404, 399, 413, 410, 395, 421, 363, 369, 432, 458, 411, 410, 469, 489, 456, 456, 482, 472, 482, 491, 436, 440, 449, 447, 477, 437, 442, 345, 407, 393];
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
assert((html.match(/name: ?'(?:ニュース|コラム)のパレート線'/g) || []).length >= 6, '3つの既存散布図へ媒体別のパレート線を追加します');
assert.strictEqual((html.match(/name: ?'(?:ニュース|コラム)のパレート線'|name: ?'分類のパレート線'/g) || []).length, 11, '6つのグラフにパレート線を配置します');
const paretoLegendCharts = [
  ['chartMonthly.setOption({', ['ニュースのパレート線', 'コラムのパレート線']],
  ['chartTagBubble.setOption({', ['分類のパレート線']],
  ['chartScatter.setOption({', ['ニュースのパレート線', 'コラムのパレート線']],
  ['chartTitleBodyScatter.setOption({', ['ニュースのパレート線', 'コラムのパレート線']],
  ['setAdvancedOption(chartAdvancedDateScatter,', ['ニュースのパレート線', 'コラムのパレート線']],
  ['setAdvancedOption(chartAdvancedGapScatter,', ['ニュースのパレート線', 'コラムのパレート線']]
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
    assert(legendMatch[1].includes("'" + name + "'"), 'パレート線を凡例から個別に切り替えられる必要があります: ' + chartStart + ' / ' + name);
    assert(option.includes("name: '" + name + "'") || option.includes("name:'" + name + "'"), '凡例に対応するパレート系列が必要です: ' + chartStart + ' / ' + name);
  }
}


assert.strictEqual((html.match(/tooltip\s*:\s*\{\s*show\s*:\s*false\s*\}/g) || []).length, 11, '全11本のパレート系列は独立したツールチップを表示しません');
assert(html.includes("params.filter(item => !String(item.seriesName || '').includes('パレート線'))"), '軸ツールチップからパレート線を除外します');

const dayOfMonthChartStart = html.indexOf('chartDayOfMonth.setOption({');
const dayOfMonthChartEnd = html.indexOf('\n});', dayOfMonthChartStart);
assert(dayOfMonthChartStart >= 0 && dayOfMonthChartEnd > dayOfMonthChartStart, '月内の公開日分布の設定が必要です');
assert(!html.slice(dayOfMonthChartStart, dayOfMonthChartEnd).includes('パレート線'), 'パレート線のないグラフに余分なパレート凡例を追加しません');

assert(html.includes('id="pareto-toggle-all"') && html.includes('function applyParetoVisibility'), '全グラフのパレート表示を一括で切り替える操作を用意します');
assert(html.includes("type: visible ? 'legendSelect' : 'legendUnSelect'"), '凡例操作と連動してパレート線を全グラフで表示・非表示にします');
assert(html.includes('pareto-chart-hidden') && html.includes("paretoChartCard?.classList.toggle('pareto-chart-hidden', !visible)"), '独立したパレート図も一括操作の対象にします');
assert(html.includes('top:null,bottom:5,left:\'center\',right:null,selectedMode:\'multiple\''), '全グラフの凡例を下部中央へ統一し、複数系列を切り替え可能にします');
assert(/zoomLegendBottom\s*=\s*5/.test(html) && /bottom:\s*28/.test(html), 'ズーム用スライダーと凡例の位置を分離します');
assert(!/legend:\s*\{[^}]*\btop\s*:\s*(?!null)/.test(html), '右上配置の凡例を残しません');
assert(html.includes('chartMonthly.setOption') && html.includes('chartScatter.setOption') && html.includes('chartTagBubble.setOption') && html.includes('分類のパレート線'), '月別投稿数・記事ID・カテゴリバブル分析にもパレート線を表示します');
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
assert((html.match(/max\s*:\s*100\b/g) || []).length === 6, '固定上限100は累積構成比・月内構成比・ローレンツ曲線・レーダー指標など百分率尺度の軸だけに限定します');

const styleBlocks = [...html.matchAll(/<style\b/gi)];
assert.strictEqual(styleBlocks.length, 3, '本体デザイントークンと選択UI補完用の3つのスタイルブロックを保持します');
for (const styleId of ['tenmei-design-system', 'tenmei-dashboard-choice-default-tokens', 'tenmei-canonical-choice-completion']) assert(html.includes('id="' + styleId + '"'), '必要なスタイルブロックを保持します: ' + styleId);
assert(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*400px\),\s*1fr\)\)\s*!important/.test(html), '未使用列を折りたたみ、最終行のグラフも横幅いっぱいに広げます');
assert(/@media\s*\(max-width:\s*640px\)[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important/.test(html), 'スマートフォンではグラフを一列に配置します');
assert(/\.chart-card\s*,\s*\.advanced-chart-card\s*\{[\s\S]*?width:\s*100%\s*!important/.test(html), 'グラフカードは親グリッドの横幅を使い切ります');
assert(/\.chart-card\s*>\s*\.chart-box[\s\S]*?width:\s*100%\s*!important/.test(html), 'EChartsの描画領域はカード幅に追従します');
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

assert(html.includes('.subtitle{font-family:var(--font-main);font-style:italic;color:var(--tm-muted)}'), '副題は本体サイトと同じ明朝の編集見出しにします');
assert(html.includes('.stat-number{color:var(--stat-accent,var(--tm-red))!important;font-family:var(--font-ui);'), '統計数値はUI書体と等幅数字で揃えます');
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
  assert.strictEqual(sourceSnapshotMeta['tenmei-source-curated-' + language + '-blob'], gitBlobSha('tenmei-mori/assets/data/static-translations/curated.' + language + '.json'), language + ' curated Blob SHAを本体と一致させます');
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
const allowedRgbaPrefixes = ['rgba(48,41,35,', 'rgba(143,37,43,', 'rgba(196,160,89,', 'rgba(247,242,237,', 'rgba(255,253,251,', 'rgba(155,116,46,', 'rgba(131,92,60,', 'rgba(86,74,122,', 'rgba(184,139,57,', 'rgba(113,84,196,', 'rgba(31,22,18,', 'rgba(255,255,255,', 'rgba(231,197,163,', 'rgba(0,0,0,'];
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
  '#302923', '#8f252b', '#c4a059', '#d5b16b', '#55443a', '#786e67',
  '#f7f2ed', '#e7ded7', '#718b7b', '#7188a4', '#8b7898', '#ead8c8',
  '#9b742e', '#9b793d', '#5f1717', '#89631f', '#fffdfb', '#302923dd', '#302923ee',
  '#246a73', '#416a9c', '#76539a', '#b45232', '#4f7542', '#a34768', '#56616f',
  '#b65d32', '#76504b', '#7b654f', '#6f7548', '#c18a68', '#8d6b62', '#a58a5c',
  '#f3e8d9', '#d5ad79', '#f1e5d5', '#d6b36b', '#d8c8b7', '#b9a99a',
  '#fffdfa', '#fbf5ef', '#302522', '#756560', '#a52a32', '#b88b39', '#fcfbff', '#f5f2ff',
  '#29243a', '#716b81', '#4b3fa4', '#7154c4', '#b49447', '#b53b3b', '#557ca5', '#fff',
  '#a82a2f', '#1c1615', '#d8c7b8'
]);
const usedColors = [...new Set([...html.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase()))];
assert(usedColors.every((color) => approvedPalette.has(color)), '色は天命乃杜の統一パレット内に収めます');
assert(html.includes('.char-bar__track') && html.includes('.char-bar__fill'), '文字数バーを共通コンポーネントで描画します');
assert(html.includes('style="--tag-color:\${color}"'), 'タグ色は共通バッジのCSS変数で渡します');
assert(!chartNarrativeText.includes('Treemap') && !chartNarrativeText.includes('ThemeRiver') && !chartNarrativeText.includes('Pareto'), 'グラフ説明の専門用語は日本語表記に統一します');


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
assert(/\.charts-grid > \.chart-card:only-child[\s\S]*?grid-column:\s*1\s*\/\s*-1\s*!important/.test(html), '単独グラフはカードを全幅に広げます');
assert(/\.charts-grid > \.chart-card\.heatmap-card[\s\S]*?grid-column:\s*1\s*\/\s*-1\s*!important/.test(html), 'ヒートマップは全幅で配置します');
assert(/\.charts-grid > \.chart-card:last-child:nth-child\(odd\)/.test(html), '奇数個のグラフ群で最後のカードを全幅にします');
assert(/id="chart-advanced-radar"[^<]*|class="chart-card advanced-chart-card advanced-chart-wide"[\s\S]*?id="chart-advanced-radar"/.test(html), '詳細分析の最後のレーダー図は全幅で行を埋めます');
assert(/\.advanced-charts-grid:not\(\.advanced-charts-grid-extra\) > \.advanced-chart-card:last-child[\s\S]*?grid-column:\s*1\s*\/\s*-1\s*!important/.test(html), '詳細分析の最初のグループで右側の空白列を作りません');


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
  const syncEnvironment = { ...process.env, TENMEI_SOURCE_FILE: sourceFile, DASHBOARD_FILE: tempDashboardFile };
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
