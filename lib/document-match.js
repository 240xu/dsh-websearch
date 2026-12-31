import { urlVersions } from "./util/rank.js";

// A narrow tie-breaker for a named product's reference page. A host label
// is a relevance hint, not evidence of ownership or a domain filter.
const NON_REFERENCE = /\b(?:vs|versus|compare|comparison|and|tutorial|troubleshoot\w*|error|news|blog)\b|对比|比较|区别|差异|故障|排查|报错|教程|新闻|博客|和|与/;
const REFERENCE = /\b(?:api|docs?|documentation|manual|reference|syntax|command|release notes)\b|文档|语法|接口|命令|发行说明|静态方法/;
const GENERIC = /^(?:official|docs?|documentation|api|ref|reference|manual|guide|library|cli|syntax|commands?|release|notes|options?|flags?|parameters?|the|for|in|on|of|js|官方文档|文档|语法|接口|命令|发行说明|静态方法|参数|选项)$/;
const DOC_PATH = /\/(?:docs?|guide|reference|manual|ref|library|api|cli|commands)\/.+/;
const VERSION = /\bv?(\d+(?:\.\d+){0,3})\b/g;

function documentQuery(raw) {
  const query = raw.toLowerCase();
  if (NON_REFERENCE.test(query) || /-site:/.test(query)) return;
  const site = query.match(/(?:^|\s)site:([\w.-]+)(?=\s|$)/);
  const text = site ? query.replace(site[0], " ") : query;
  if (text.includes("site:")) return;
  const versions = [...text.matchAll(VERSION)];
  if (versions.length > 1) return;
  const version = versions[0]?.[1];
  const command = /\b(?:flags?|options?|cli|parameters?)\b|--[a-z]|\w[._]\w|参数|选项/.test(text.replace(VERSION, " "));
  if (!REFERENCE.test(text) && !(version && command)) return;
  const terms = text.replace(VERSION, " ").match(/[a-z][a-z0-9]+|[\p{Script=Han}]{2,}/gu) ?? [];
  const specific = terms.filter(term => !GENERIC.test(term));
  const product = specific[0];
  const topics = [...new Set(specific.filter(term => term !== product))];
  if (!topics.length) return;
  return { site: site?.[1], product, topics, version };
}

// A known conflict vetoes promotion. A shorter compatible prefix (e.g. /3/
// for 3.11) is inconclusive. Snippets often mention other releases.
function versionMatch(wanted, title, url) {
  if (!wanted) return 0;
  const versions = [...title.matchAll(VERSION)].map(match => match[1]);
  for (const segment of urlVersions(url)) {
    const numeric = /^v?(\d+(?:\.\d+)*)/.exec(segment);
    if (numeric) versions.push(numeric[1]);
  }
  let matched = 0;
  for (const actual of versions) {
    if (actual === wanted || actual.startsWith(`${wanted}.`)) matched = 1;
    else if (!wanted.startsWith(`${actual}.`)) return -1;
  }
  return matched;
}

/** Pick at most one main-list document. Equal evidence keeps fusion order. */
export function preferredDocument(ordered, query) {
  const intent = documentQuery(query);
  if (!intent) return;
  const { product, topics, version, site } = intent;
  let best;
  let bestVersion = -1;
  let bestHits = 0;
  for (const record of ordered) {
    if (!record.mainHead) continue;
    const url = new URL(record.key);
    const host = url.hostname;
    if (site && host !== site && !host.endsWith(`.${site}`)) continue;
    const label = host.split(".").at(-2);
    const productHost = label === product || label === `${product}js`;
    if (!site && !productHost) continue;
    const path = url.pathname.slice(0, 400).toLowerCase();
    if (!DOC_PATH.test(path) && !(/^docs?\./.test(host) && /\/[\w-]+/.test(path))) continue;
    if (/\/(?:blog|news|tutorials?|announcements?)(?:\/|$)/.test(path)) continue;
    const title = String(record.source.title ?? "").slice(0, 400).toLowerCase();
    if (/\b(?:blog|tutorial|news)\b|博客|教程|新闻/.test(title)) continue;
    const evidence = `${title} ${path}`;
    const words = new Set(evidence.match(/[a-z0-9]+/g));
    const hits = topics.filter(term => /^[a-z]/.test(term) ? words.has(term) : evidence.includes(term)).length;
    if (!hits) continue;
    const exact = versionMatch(version, title, url);
    if (exact < 0 || exact < bestVersion || (exact === bestVersion && hits <= bestHits)) continue;
    // Shared documentation hosts can serve many products. A bare command
    // title on an explicitly requested host also needs the requested version.
    if (!productHost && !words.has(product) && !(exact && title.trim() === topics.join(" "))) continue;
    best = record;
    bestVersion = exact;
    bestHits = hits;
  }
  return best;
}
