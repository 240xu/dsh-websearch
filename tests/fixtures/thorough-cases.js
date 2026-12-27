// Frozen candidate replay fixtures for the thorough ranking evaluation.
//
// Sources contain only ordinary search-result fields. Relevance labels,
// repost clusters, ids, and coverage targets live beside the cases and are
// read only by the evaluation; ranking code never receives them.

import { canonicalUrlKey } from "../../lib/util/rank.js";

const key = (url) => canonicalUrlKey(url);

/** Build a metadata map keyed by canonical URL. */
function meta(urls, value) {
  const out = {};
  for (const url of urls) out[key(url)] = value;
  return out;
}

function mapPairs(pairs) {
  const out = {};
  for (const [url, value] of pairs) out[key(url)] = value;
  return out;
}

function copy(source) {
  return { ...source };
}

// --- C1: three disjoint ranked lists, original weight 2 vs derived 1+1 ------

const c1M = Array.from({ length: 12 }, (_, i) => ({
  url: `https://alpha.example/p/${String(i + 1).padStart(2, "0")}`,
  title: `Redis 集群故障转移实践 ${i + 1}`,
  snippet: `Redis 集群故障转移配置与切换步骤 ${i + 1}。`,
}));
const c1A = Array.from({ length: 12 }, (_, i) => ({
  url: `https://beta.example/p/${String(i + 1).padStart(2, "0")}`,
  title: `Redis 集群故障转移说明 ${i + 1}`,
  snippet: `Redis 集群故障转移节点与选主流程 ${i + 1}。`,
}));
const c1B = Array.from({ length: 12 }, (_, i) => ({
  url: `https://gamma.example/p/${String(i + 1).padStart(2, "0")}`,
  title: `Valkey 集群故障转移实践 ${i + 1}`,
  snippet: `Valkey 集群故障转移配置与切换步骤 ${i + 1}。`,
}));

// --- C2: four reposts of the same announcement plus two official specs -----

const c2R1 = {
  url: "https://repost1.example/p/01",
  title: "Redis 与 Valkey 集群故障转移规范摘要",
  snippet: "摘要：引用同一公告整理的集群故障转移规范要点。",
};
const c2R2 = {
  url: "https://repost2.example/p/02",
  title: "Redis / Valkey cluster failover 规范速览",
  snippet: "摘要：引用同一公告，简要整理 cluster failover 规范。",
};
const c2R3 = {
  url: "https://repost3.example/p/03",
  title: "Redis 和 Valkey 故障转移官方规范解读",
  snippet: "摘要：引用同一公告，对故障转移官方规范作解读。",
};
const c2R4 = {
  url: "https://repost4.example/p/04",
  title: "Redis & Valkey cluster failover 规范说明",
  snippet: "摘要：引用同一公告，说明 cluster failover 规范。",
};
const c2S1 = {
  url: "https://redis-spec.example/p/01",
  title: "Redis 集群故障转移官方规范",
  snippet: "Redis 集群故障转移的官方规范：故障检测、选举与切换流程。",
};
const c2S2 = {
  url: "https://valkey-spec.example/p/02",
  title: "Valkey Cluster Failover Specification",
  snippet: "Official specification for Valkey cluster failover, failover detection and promotion.",
};

// --- C3: comparison query with a generic home page in the pnpm facet -------

const c3Cmp = {
  url: "https://one.example/p/01",
  title: "pnpm vs npm workspace 协议差异",
  snippet: "对比 pnpm 与 npm 的 workspace 协议差异。",
};
const c3PnpmHome = {
  url: "https://two.example/p/01",
  title: "pnpm 官方首页",
  snippet: "pnpm 是一个包管理器，介绍安装与基本用法。",
};
const c3PnpmWs = {
  url: "https://two.example/p/02",
  title: "pnpm workspace 协议差异",
  snippet: "workspace 协议细节：pnpm 使用 workspace: 协议并在发布时改写版本。",
};
const c3NpmWs = {
  url: "https://three.example/p/01",
  title: "npm workspace 协议差异",
  snippet: "workspace 协议细节：npm 使用 npm workspace 协议解析依赖与版本。",
};

// --- C4: installation vs Windows signing facets ----------------------------

const c4I0 = {
  url: "https://four.example/p/01",
  title: "DSH 0.3 插件安装 指南",
  snippet: "DSH 0.3 插件安装步骤与配置说明。",
};
const c4I1 = {
  url: "https://four.example/p/02",
  title: "DSH 0.3 插件安装 示例",
  snippet: "DSH 0.3 插件安装示例与配置说明。",
};
const c4I2 = {
  url: "https://four.example/p/03",
  title: "DSH 0.3 插件安装 排错",
  snippet: "DSH 0.3 插件安装排错与配置说明。",
};
const c4I3 = {
  url: "https://four.example/p/04",
  title: "DSH 0.3 插件安装 详解",
  snippet: "DSH 0.3 插件安装详解与配置说明。",
};
const c4S0 = {
  url: "https://five.example/p/01",
  title: "Windows 签名 指南",
  snippet: "Windows 驱动与程序签名流程指南。",
};

// --- C5: version variants that must survive title dedupe -------------------

const c5V24 = {
  url: "https://runtime.example/p/01",
  title: "Node.js 24 HTTP proxy 配置",
  snippet: "Node.js 24 HTTP proxy 配置说明",
};
const c5V22 = {
  url: "https://runtime.example/p/02",
  title: "Node.js 22 HTTP proxy 配置",
  snippet: "Node.js 22 HTTP proxy 配置说明",
};
const c5V20 = {
  url: "https://runtime.example/p/03",
  title: "Node.js 20 HTTP proxy 配置",
  snippet: "Node.js 20 HTTP proxy 配置说明",
};

// --- C6: four same-site chapters plus an unrelated result ------------------

const c6C1 = {
  url: "https://manual.example/p/01",
  title: "PostgreSQL 18 VACUUM 参数调优",
  snippet: "VACUUM 参数调优章节。",
};
const c6C2 = {
  url: "https://manual.example/p/02",
  title: "PostgreSQL 18 VACUUM autovacuum 调优",
  snippet: "autovacuum 调优章节。",
};
const c6C3 = {
  url: "https://manual.example/p/03",
  title: "PostgreSQL 18 VACUUM cost 调优",
  snippet: "cost 调优章节。",
};
const c6C4 = {
  url: "https://manual.example/p/04",
  title: "PostgreSQL 18 VACUUM 日志调优",
  snippet: "日志调优章节。",
};
const c6U = {
  url: "https://kitchen.example/p/01",
  title: "周末烹饪指南",
  snippet: "家常菜谱与烘焙步骤。",
};

// --- C7: official, same-fact repost, outdated version ----------------------

const c7Official = {
  url: "https://pg-spec.example/p/01",
  title: "PostgreSQL 18: server and port",
  snippet: "Default port is 5432.",
};
const c7Repost = {
  url: "https://pg-repost.example/p/02",
  title: "PostgreSQL 18 default port",
  snippet: "PostgreSQL 18 default port is 5432.",
};
const c7Old = {
  url: "https://pg-old.example/p/03",
  title: "PostgreSQL 9.6 default port",
  snippet: "Default port is 5432.",
};

// --- C8: only the healthy backend's two results ----------------------------
// Backend B's timeout/503 failure is injected in the task 3 provider test.

const c8Batch = {
  url: "https://collector.example/p/01",
  title: "OpenTelemetry Collector 批处理 配置",
  snippet: "Use the batch processor to group spans before export.",
};
const c8Retry = {
  url: "https://collector.example/p/02",
  title: "OpenTelemetry Collector 重试 配置",
  snippet: "Use the retry processor to retry failed exports.",
};

// --- C9: site-filtered input with three results fewer than K ---------------

const c9K1 = {
  url: "https://docs.k8s.example/guide/01",
  title: "Kubernetes 存活探针 就绪探针 配置方法",
  snippet: "介绍存活探针与就绪探针的配置方法。",
};
const c9K2 = {
  url: "https://docs.k8s.example/guide/02",
  title: "存活探针 就绪探针 概念",
  snippet: "说明存活探针和就绪探针的概念与区别。",
};
const c9K3 = {
  url: "https://docs.k8s.example/guide/03",
  title: "Kubernetes Pod probes",
  snippet: "Overview of Kubernetes liveness and readiness probes.",
};

// --- C10: query-stuffed irrelevant title vs a focused official result ------

const c10Official = {
  url: "https://node-docs.example/p/01",
  title: "Node.js 24 fetch proxy configuration",
  snippet: "Configure undici ProxyAgent for fetch in Node.js 24.",
};
const c10Distractor = {
  url: "https://cooking.example/p/01",
  title: "how to configure the proxy for node 24 fetch",
  snippet: "Weekend cooking plan: 24 recipes for a dinner party, grocery checklist, and kitchen timing.",
};

export const cases = [
  {
    id: "C1",
    group: "A",
    query: "Redis 和 Valkey 集群故障转移",
    multiQuery: true,
    variants: [
      { query: "Redis 和 Valkey 集群故障转移", lists: [c1M.map(copy)] },
      { query: "Redis", lists: [c1A.map(copy)] },
      { query: "Valkey 集群故障转移", lists: [c1B.map(copy)] },
    ],
    k: 8,
    judgments: mapPairs([
      ...c1M.map((source, i) => [source.url, i === 0 ? 3 : 2]),
      ...c1A.map((source) => [source.url, 2]),
      ...c1B.map((source) => [source.url, 2]),
    ]),
    clusters: {},
    targets: {
      R: [...c1M, ...c1A].map((source) => source.url),
      V: c1B.map((source) => source.url),
    },
    ids: mapPairs([
      ...c1M.map((source, i) => [source.url, `m${i}`]),
      ...c1A.map((source, i) => [source.url, `a${i}`]),
      ...c1B.map((source, i) => [source.url, `b${i}`]),
    ]),
  },
  {
    id: "C2",
    group: "A",
    query: "Redis 和 Valkey 集群故障转移官方规范",
    multiQuery: false,
    variants: [
      { query: "Redis 和 Valkey 集群故障转移官方规范", lists: [[c2R1, c2R2, c2R3, c2R4, c2S1, c2S2].map(copy)] },
    ],
    k: 4,
    judgments: mapPairs([
      [c2R1.url, 1], [c2R2.url, 1], [c2R3.url, 1], [c2R4.url, 1],
      [c2S1.url, 3], [c2S2.url, 3],
    ]),
    clusters: meta([c2R1.url, c2R2.url, c2R3.url, c2R4.url], "R"),
    targets: {
      RS: [c2S1.url],
      VS: [c2S2.url],
    },
    ids: mapPairs([
      [c2R1.url, "r1"], [c2R2.url, "r2"], [c2R3.url, "r3"], [c2R4.url, "r4"],
      [c2S1.url, "s1"], [c2S2.url, "s2"],
    ]),
  },
  {
    id: "C3",
    group: "A",
    query: "pnpm vs npm workspace 协议差异",
    multiQuery: true,
    variants: [
      { query: "pnpm vs npm workspace 协议差异", lists: [[c3Cmp].map(copy)] },
      { query: "pnpm", lists: [[c3PnpmHome, c3PnpmWs].map(copy)] },
      { query: "npm workspace 协议差异", lists: [[c3NpmWs].map(copy)] },
    ],
    k: 3,
    judgments: mapPairs([
      [c3Cmp.url, 3], [c3PnpmHome.url, 0], [c3PnpmWs.url, 3], [c3NpmWs.url, 3],
    ]),
    clusters: {},
    targets: {
      C: [c3Cmp.url],
      P: [c3PnpmWs.url],
      N: [c3NpmWs.url],
    },
    ids: mapPairs([
      [c3Cmp.url, "cmp"], [c3PnpmHome.url, "pnpm-home"],
      [c3PnpmWs.url, "pnpm-ws"], [c3NpmWs.url, "npm-ws"],
    ]),
  },
  {
    id: "C4",
    group: "A",
    query: "DSH 0.3 插件安装 和 Windows 签名",
    multiQuery: true,
    variants: [
      { query: "DSH 0.3 插件安装 和 Windows 签名", lists: [[c4I0, c4I1, c4I2].map(copy)] },
      { query: "DSH 0.3 插件安装", lists: [[c4I3].map(copy)] },
      { query: "Windows 签名", lists: [[c4S0].map(copy)] },
    ],
    k: 3,
    judgments: mapPairs([
      [c4I0.url, 3], [c4I1.url, 2], [c4I2.url, 2], [c4I3.url, 3], [c4S0.url, 3],
    ]),
    clusters: {},
    targets: {
      I: [c4I0.url, c4I1.url, c4I2.url, c4I3.url],
      W: [c4S0.url],
    },
    ids: mapPairs([
      [c4I0.url, "i0"], [c4I1.url, "i1"], [c4I2.url, "i2"], [c4I3.url, "i3"],
      [c4S0.url, "s0"],
    ]),
  },
  {
    id: "C5",
    group: "A",
    query: "Node.js 24 undici proxy 配置",
    multiQuery: false,
    variants: [
      { query: "Node.js 24 undici proxy 配置", lists: [[c5V24, c5V22, c5V20].map(copy)] },
    ],
    k: 3,
    judgments: mapPairs([[c5V24.url, 3], [c5V22.url, 1], [c5V20.url, 1]]),
    clusters: {},
    targets: {
      V: [c5V24.url],
      P: [c5V24.url, c5V22.url, c5V20.url],
    },
    ids: mapPairs([
      [c5V24.url, "v24"], [c5V22.url, "v22"], [c5V20.url, "v20"],
    ]),
  },
  {
    id: "C6",
    group: "A",
    query: "PostgreSQL 18 VACUUM 参数调优",
    multiQuery: false,
    variants: [
      { query: "PostgreSQL 18 VACUUM 参数调优", lists: [[c6C1, c6C2, c6C3, c6C4, c6U].map(copy)] },
    ],
    k: 4,
    judgments: mapPairs([
      [c6C1.url, 3], [c6C2.url, 2], [c6C3.url, 2], [c6C4.url, 2], [c6U.url, 0],
    ]),
    clusters: {},
    targets: {
      P: [c6C1.url],
      A: [c6C2.url],
      C: [c6C3.url],
      L: [c6C4.url],
    },
    ids: mapPairs([
      [c6C1.url, "c1"], [c6C2.url, "c2"], [c6C3.url, "c3"], [c6C4.url, "c4"],
      [c6U.url, "u"],
    ]),
  },
  {
    id: "C7",
    group: "A",
    query: "PostgreSQL 18 default port",
    multiQuery: false,
    variants: [
      { query: "PostgreSQL 18 default port", lists: [[c7Official, c7Repost, c7Old].map(copy)] },
    ],
    k: 1,
    judgments: mapPairs([
      [c7Official.url, 3], [c7Repost.url, 1], [c7Old.url, 1],
    ]),
    clusters: meta([c7Repost.url], "port-18-repost"),
    targets: {
      A: [c7Official.url],
    },
    ids: mapPairs([
      [c7Official.url, "official"], [c7Repost.url, "repost"], [c7Old.url, "old"],
    ]),
  },
  {
    id: "C8",
    group: "A",
    query: "OpenTelemetry Collector 批处理 重试 配置",
    multiQuery: false,
    variants: [
      { query: "OpenTelemetry Collector 批处理 重试 配置", lists: [[c8Batch, c8Retry].map(copy)] },
    ],
    k: 3,
    judgments: mapPairs([[c8Batch.url, 3], [c8Retry.url, 3]]),
    clusters: {},
    targets: {
      BATCH: [c8Batch.url],
      RETRY: [c8Retry.url],
    },
    ids: mapPairs([
      [c8Batch.url, "batch"], [c8Retry.url, "retry"],
    ]),
  },
  {
    id: "C9",
    group: "B",
    query: "site:docs.k8s.example 存活探针 和 就绪探针",
    multiQuery: true,
    variants: [
      { query: "site:docs.k8s.example 存活探针 和 就绪探针", lists: [[c9K1, c9K2, c9K3].map(copy)] },
    ],
    k: 4,
    judgments: mapPairs([[c9K1.url, 3], [c9K2.url, 3], [c9K3.url, 2]]),
    clusters: {},
    targets: {
      L: [c9K1.url, c9K2.url],
      R: [c9K1.url, c9K2.url],
      S: [c9K1.url, c9K2.url, c9K3.url],
    },
    ids: mapPairs([
      [c9K1.url, "k1"], [c9K2.url, "k2"], [c9K3.url, "k3"],
    ]),
  },
  {
    id: "C10",
    group: "B",
    query: "how to configure the proxy for node 24 fetch",
    multiQuery: false,
    variants: [
      { query: "how to configure the proxy for node 24 fetch", lists: [[c10Official, c10Distractor].map(copy)] },
    ],
    k: 1,
    judgments: mapPairs([[c10Official.url, 3], [c10Distractor.url, 0]]),
    clusters: {},
    targets: {
      P: [c10Official.url],
    },
    ids: mapPairs([
      [c10Official.url, "official"], [c10Distractor.url, "distractor"],
    ]),
  },
];

/**
 * Evaluate one ranked source list against a case's frozen labels.
 * @param {object} c fixture case.
 * @param {Array<object>} sources ranked sources.
 * @returns {{coverage: number, ndcg: number, duplicateShare: number|null, irrelevantShare: number|null}}
 */
export function scoreCase(c, sources) {
  const seen = new Set();
  const top = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || typeof source.url !== "string" || source.url.length === 0) continue;
    const urlKey = key(source.url);
    if (seen.has(urlKey)) continue;
    seen.add(urlKey);
    top.push(urlKey);
    if (top.length >= c.k) break;
  }

  const judgments = new Map(
    Object.entries(c.judgments ?? {}).map(([url, relevance]) => [key(url), relevance]),
  );
  const targets = Object.values(c.targets ?? {});
  let covered = 0;
  for (const urls of targets) {
    const targetKeys = new Set((urls ?? []).map(key));
    if (top.some((urlKey) => targetKeys.has(urlKey))) covered += 1;
  }
  const coverage = targets.length === 0 ? 0 : covered / targets.length;

  const gain = (relevance) => 2 ** relevance - 1;
  const dcg = top.reduce(
    (sum, urlKey, index) => sum + gain(judgments.get(urlKey) ?? 0) / Math.log2(index + 2),
    0,
  );
  const idealDcg = [...judgments.values()]
    .sort((a, b) => b - a)
    .slice(0, c.k)
    .reduce((sum, relevance, index) => sum + gain(relevance) / Math.log2(index + 2), 0);
  const ndcg = idealDcg === 0 ? 0 : dcg / idealDcg;

  if (top.length === 0) {
    return { coverage, ndcg, duplicateShare: null, irrelevantShare: null };
  }

  const clusters = new Set(Object.keys(c.clusters ?? {}).map(key));
  let duplicates = 0;
  let irrelevant = 0;
  for (const urlKey of top) {
    if (clusters.has(urlKey)) duplicates += 1;
    if ((judgments.get(urlKey) ?? 0) === 0) irrelevant += 1;
  }
  return {
    coverage,
    ndcg,
    duplicateShare: duplicates / top.length,
    irrelevantShare: irrelevant / top.length,
  };
}
