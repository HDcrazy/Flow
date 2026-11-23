#!/usr/bin/env node
/**
 * 数据分析页「显示效果」演示数据生成器（纯 Node，无依赖）。
 *
 * 为什么要有它：真机上的历史数据是慢慢攒出来的，想验证「数据很多 / 很少 / 全空 / 极端」时
 * 不可能等 400 天。这里按五套人设造「天记录」，形状和扩展自己写 IndexedDB 的完全一致：
 *   { "YYYY-MM-DD": { sites: { 域名: 秒数 }, timeline: [{ start, dur, cat }] } }
 * 分类时长不用造 —— 分析页的 recalculateRangeStats() 会按站点重新算。
 *
 * 用法：
 *   node tools/analytics-seed.js --list
 *   node tools/analytics-seed.js                        # 五组全生，落到 generated/analytics-demo/
 *   node tools/analytics-seed.js --scenario balanced    # 只生一组
 *   node tools/analytics-seed.js --days 180             # 覆盖天数（empty 固定为 0）
 *   node tools/analytics-seed.js --today 2026-10-17     # 固定「今天」以复现，默认本机日期
 *
 * 产出（默认 generated/analytics-demo/，generated/ 是 gitignore 的产物目录）：
 *   <scenario>.json   可直接在分析页控制台用的假数据
 *   load-demo.js      贴进分析页控制台的小面板：备份 → 选 JSON → 写入 → 刷新
 *   README.md         五组场景说明 + 真机使用/还原步骤
 *
 * 只在本地造数据，不改 src/，不碰构建产物。
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const H = 3600;
const M = 60;

/* ───────────────────────── 站点池（全部落在 AUTO_CATEGORIES 里，分类才稳定） ───────────────────────── */

const POOLS = {
  productivity: [
    "github.com", "docs.google.com", "sheets.google.com", "figma.com", "notion.so",
    "chatgpt.com", "claude.ai", "gemini.google.com", "linear.app", "trello.com",
    "drive.google.com", "canva.com", "vercel.com", "replit.com", "todoist.com",
    "wordcounter.net", "joplinapp.org", "perplexity.ai"
  ],
  learning: [
    "stackoverflow.com", "coursera.org", "khanacademy.org", "wikipedia.org",
    "react.dev", "leetcode.com", "udemy.com", "duolingo.com", "obsidian.md",
    "geeksforgeeks.org", "wolframalpha.com", "quizlet.com", "edx.org",
    "tailwindcss.com", "vite.dev", "markdownlivepreview.com"
  ],
  communication: [
    "mail.google.com", "slack.com", "teams.microsoft.com", "zoom.us",
    "discord.com", "web.whatsapp.com", "web.telegram.org", "outlook.com",
    "linkedin.com", "threads.net", "chat.google.com", "messenger.com"
  ],
  distraction: [
    "youtube.com", "tiktok.com", "reddit.com", "instagram.com", "netflix.com",
    "twitch.tv", "open.spotify.com", "soundcloud.com", "facebook.com",
    "pinterest.com", "store.epicgames.com", "flipkart.com", "kick.com",
    "moviesmod.at", "bmw.in", "theuselessweb.com", "meesho.com", "uniqlo.com"
  ],
  // 故意用没进字典的域名：分析页会显示「未分类」灰条，用来测这个分类的显示
  uncategorized: [
    "news.ycombinator.com", "medium.com", "bilibili.com", "dev.to",
    "substack.com", "xiaohongshu.com", "duckduckgo.com", "arstechnica.com"
  ]
};

/* 24 小时活跃权重：不同人设的作息不一样，24 小时条才看得出差别 */
const HOUR_CURVES = {
  balanced: [0, 0, 0, 0, 0, 0, 0, 0.2, 0.5, 0.9, 1.2, 1.1, 0.7, 0.9, 1.1, 1.2, 1.0, 0.7, 0.6, 0.8, 1.0, 1.1, 0.8, 0.4],
  heavy: [0.3, 0.2, 0.1, 0, 0, 0, 0, 0, 0.1, 0.3, 0.5, 0.7, 0.6, 0.5, 0.6, 0.7, 0.8, 1.0, 1.2, 1.4, 1.5, 1.5, 1.2, 0.8],
  minimal: [0, 0, 0, 0, 0, 0, 0, 0.1, 0.4, 0.9, 1.1, 0.7, 0.5, 0.6, 0.9, 0.8, 0.5, 0.3, 0.4, 0.7, 1.0, 0.6, 0.2, 0],
  extreme: [0.4, 0.3, 0.2, 0.1, 0, 0, 0.1, 0.4, 0.8, 1.1, 1.2, 1.1, 0.8, 1.0, 1.2, 1.3, 1.2, 1.0, 1.1, 1.3, 1.4, 1.4, 1.1, 0.7]
};

/* ───────────────────────── 五组人设 ───────────────────────── */

const SCENARIOS = {
  balanced: {
    title: "① 典型均衡",
    desc: "上班/上学族：每天 3～5 小时，专注约六成，周末略多；每两周断一天（没开电脑）。最接近日常真实数据。",
    days: 400,
    gapEvery: 14,
    screenBase: 3.4 * H,
    minSeconds: 25 * M,
    maxSeconds: 8 * H,
    weekend: 1.12,
    jitter: 0.32,
    trend: 0.18,          // 近期比早期高 18%，让「对比上一期」有正负变化
    catWeights: { productivity: 0.42, learning: 0.18, communication: 0.16, distraction: 0.18, uncategorized: 0.06 },
    siteCount: [9, 14],
    zipf: 1.05,
    topBias: { "github.com": 2.4, "youtube.com": 1.7, "mail.google.com": 1.4 },
    sessionSecs: 1500,
    maxSessions: 5,
    hourCurve: "balanced"
  },

  heavy: {
    title: "② 重度娱乐",
    desc: "刷视频党：每天 7～10 小时，分心占六成以上，晚间到凌晨是高峰；隔周有 12 小时暴走日。测大数字、红色占比、深夜柱子。",
    days: 400,
    gapEvery: 30,
    screenBase: 7.6 * H,
    minSeconds: 90 * M,
    maxSeconds: 15 * H,
    weekend: 1.28,
    jitter: 0.28,
    trend: 0,
    catWeights: { productivity: 0.12, learning: 0.06, communication: 0.12, distraction: 0.64, uncategorized: 0.06 },
    siteCount: [14, 20],
    zipf: 0.95,
    topBias: { "youtube.com": 3.2, "bilibili.com": 2.4, "tiktok.com": 2.0, "reddit.com": 1.5 },
    spikeEvery: 14,
    spikeFactor: 1.45,
    sessionSecs: 1800,
    maxSessions: 6,
    hourCurve: "heavy"
  },

  minimal: {
    title: "③ 极简",
    desc: "轻量用户：每天 3～30 分钟，只有 2～4 个站点，三分之一的日子没记录。测「0h 05m」这种小数字、稀疏曲线、断档热力图。",
    days: 300,
    gapEvery: 3,
    screenBase: 16 * M,
    minSeconds: 90,
    maxSeconds: 45 * M,
    weekend: 0.8,
    jitter: 0.55,
    trend: 0,
    catWeights: { productivity: 0.5, learning: 0.28, communication: 0.12, distraction: 0.1, uncategorized: 0 },
    siteCount: [2, 4],
    zipf: 1.0,
    topBias: { "github.com": 2.2, "wikipedia.org": 1.5 },
    sessionSecs: 600,
    maxSessions: 3,
    hourCurve: "minimal"
  },

  empty: {
    title: "④ 空白",
    desc: "一条记录都没有（相当于刚装好扩展）。测四档视图的空状态、空环图、空网站榜、空热力图会不会白屏或报错。",
    days: 0,
    gapEvery: 0,
    screenBase: 0,
    catWeights: {},
    siteCount: [0, 0],
    hourCurve: "minimal"
  },

  extreme: {
    title: "⑤ 极端压力",
    desc: "每天 10～15 小时、35～45 个站点（含长域名和未分类尾巴），一年无断档。测最长榜单、最大百分比、满格热力图、数字不换行。",
    days: 400,
    gapEvery: 0,
    screenBase: 10.5 * H,
    minSeconds: 6 * H,
    maxSeconds: 15.5 * H,
    weekend: 1.15,
    jitter: 0.24,
    trend: 0.05,
    catWeights: { productivity: 0.3, learning: 0.12, communication: 0.13, distraction: 0.4, uncategorized: 0.05 },
    siteCount: [34, 45],
    zipf: 0.85,
    topBias: { "youtube.com": 2.8, "github.com": 1.8, "chatgpt.com": 1.6, "store.epicgames.com": 1.3 },
    spikeEvery: 9,
    spikeFactor: 1.3,
    sessionSecs: 2400,
    maxSessions: 7,
    hourCurve: "extreme"
  }
};

/* ───────────────────────── 随机与日期 ───────────────────────── */

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 确定性 PRNG（mulberry32）：同一个场景每次生成的数据一样，截图可比、问题可复现。 */
function rngOf(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad2(n) { return String(n).padStart(2, "0"); }
function keyOf(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function dateOf(iso) {
  const p = String(iso).split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

/** 解析 --today：默认本机今天；传了就用那天当「今天」。 */
function resolveAnchor(todayArg) {
  if (todayArg) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(todayArg)) throw new Error("--today 要写成 YYYY-MM-DD");
    return dateOf(todayArg);
  }
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/* ───────────────────────── 造一天 ───────────────────────── */

function splitAmount(amount, parts, rng) {
  if (parts <= 1) return [Math.round(amount)];
  const w = Array.from({ length: parts }, () => 0.45 + rng());
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map(x => Math.max(30, Math.round(amount * x / sum)));
}

function pickWeightedIndex(weights, rng) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum) return 0;
  let r = rng() * sum;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

function shuffled(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** 从类别池里挑出当天要出现的站点；数量按类别权重分，每类至少 1 个。 */
function pickSites(profile, rng) {
  const cats = Object.keys(profile.catWeights).filter(c => profile.catWeights[c] > 0);
  const totalCats = cats.reduce((s, c) => s + profile.catWeights[c], 0) || 1;
  const lo = profile.siteCount[0], hi = profile.siteCount[1];
  const want = lo + Math.floor(rng() * (hi - lo + 1));
  const out = {};
  let used = 0;

  cats.forEach((c, idx) => {
    const share = profile.catWeights[c] / totalCats;
    let n = idx === cats.length - 1 ? want - used : Math.max(1, Math.round(share * want));
    n = Math.max(0, Math.min(n, POOLS[c].length));
    used += n;
    const pool = shuffled(POOLS[c], rng);
    out[c] = pool.slice(0, n);
  });
  // 数量对不上（浮点/去重）时，把差额补到分心或生产力，保证站点数在人设区间里
  let shortage = want - used;
  while (shortage > 0) {
    let added = false;
    for (const c of cats) {
      if (POOLS[c].length <= out[c].length) continue;
      const pool = shuffled(POOLS[c], rng);
      const extra = pool.find(d => !out[c].includes(d));
      if (extra) { out[c].push(extra); shortage--; added = true; break; }
    }
    if (!added) break;
  }
  return out;
}

/** 把某一类的秒数分到该类站点上：Zipf 长尾 + 少数「主站」加权。 */
function allocateSites(domains, seconds, profile, rng) {
  if (!domains.length || seconds <= 0) return [];
  // 秒数太少就别硬摊到所有站点上：每个站点至少能分到 ~30 秒才留（否则会出现一堆 20 秒的尾巴）
  const usable = domains.slice(0, Math.max(1, Math.min(domains.length, Math.floor(seconds / 30))));
  const ws = usable.map((d, i) => {
    const bias = profile.topBias && profile.topBias[d] ? profile.topBias[d] : 1;
    return Math.pow(i + 1, -profile.zipf) * bias * (0.7 + rng() * 0.6);
  });
  const sum = ws.reduce((a, b) => a + b, 0) || 1;
  return usable.map((dom, i) => ({
    dom,
    secs: Math.max(1, Math.round(seconds * ws[i] / sum))
  }));
}

/** 把某一类的总时长切成若干段会话，开始时间按人设作息加权。 */
function buildTimeline(catAmounts, profile, rng) {
  const curve = HOUR_CURVES[profile.hourCurve] || HOUR_CURVES.balanced;
  const out = [];
  Object.keys(catAmounts).forEach(cat => {
    const amount = catAmounts[cat];
    if (!amount || amount < 60) return;
    const parts = Math.max(1, Math.min(profile.maxSessions || 4, Math.round(amount / (profile.sessionSecs || 1800))));
    const chunks = splitAmount(amount, parts, rng);
    chunks.forEach(dur0 => {
      const dur = Math.max(45, Math.min(3 * H, Math.round(dur0)));
      const hour = pickWeightedIndex(curve, rng);
      let start = hour * H + Math.floor(rng() * 60) * M + Math.floor(rng() * 60);
      if (start + dur > 86400 - 60) start = Math.max(0, 86400 - 60 - dur);
      out.push({ start: Math.round(start), dur: Math.round(dur), cat });
    });
  });
  out.sort((a, b) => a.start - b.start);
  return out;
}

/** 造一天的记录（shape 和扩展写 IndexedDB 的一致：sites + timeline）。 */
function makeEntry(profile, date, dayIndex, totalDays, rng) {
  const cats = Object.keys(profile.catWeights).filter(c => profile.catWeights[c] > 0);
  if (!cats.length) return null;
  const isWeekend = date.getDay() === 0 || date.getDay() === 6;
  let total = profile.screenBase
    * (isWeekend ? profile.weekend : 1)
    * (1 + (profile.trend || 0) * (1 - dayIndex / Math.max(1, totalDays)))
    * (1 + (rng() * 2 - 1) * profile.jitter);
  if (profile.spikeEvery && dayIndex % profile.spikeEvery === 0 && rng() < 0.85) total *= profile.spikeFactor;
  total = Math.max(profile.minSeconds || 90, Math.min(profile.maxSeconds || 16 * H, Math.round(total)));

  /* 按人设权重切分类，每天再抖 20%：不然曲线会是一条直线 */
  const ws = cats.map(c => profile.catWeights[c] * (0.82 + rng() * 0.36));
  const wsum = ws.reduce((a, b) => a + b, 0) || 1;
  const catAmounts = {};
  let left = total;
  cats.forEach((c, i) => {
    const v = i === cats.length - 1 ? left : Math.round(total * ws[i] / wsum);
    catAmounts[c] = Math.max(0, v);
    left -= catAmounts[c];
  });
  if (left !== 0) catAmounts[cats[cats.length - 1]] = Math.max(0, catAmounts[cats[cats.length - 1]] + left);

  const sitesByCat = pickSites(profile, rng);
  const sites = {};
  cats.forEach(c => {
    allocateSites(sitesByCat[c] || [], catAmounts[c], profile, rng).forEach(x => {
      sites[x.dom] = (sites[x.dom] || 0) + x.secs;
    });
  });

  const timeline = buildTimeline(catAmounts, profile, rng);
  return { sites, timeline };
}

/* ───────────────────────── 造一个场景 ───────────────────────── */

/** 只留需要的分类键（数据库里的形状就是 sites + timeline，分类由页面重算）。 */
function totalOf(entry) {
  if (!entry || !entry.sites) return 0;
  return Object.values(entry.sites).reduce((a, b) => a + (b || 0), 0);
}

function catOfDomain(dom) {
  for (const c of Object.keys(POOLS)) {
    if (POOLS[c].includes(dom)) return c;
  }
  return "uncategorized";
}

function computeStreak(days, anchor) {
  const minActive = 10 * M;
  const isActive = (k) => {
    const e = days[k];
    if (!e) return false;
    let focus = 0, dist = 0;
    Object.entries(e.sites || {}).forEach(([d, s]) => {
      const c = catOfDomain(d);
      if (c === "productivity" || c === "learning") focus += s;
      if (c === "distraction") dist += s;
    });
    return totalOf(e) >= minActive && focus + dist > 0 && focus / (focus + dist) >= 0.5;
  };
  let cur = 0, best = 0, run = 0, bestDay = null;
  // 当前连续：从今天往回数
  for (let i = 0; i < 2000; i++) {
    const d = addDays(anchor, -i);
    if (isActive(keyOf(d))) cur++; else break;
  }
  // 最佳连续 + 最佳单日
  const sorted = Object.keys(days).sort();
  sorted.forEach(k => {
    run = isActive(k) ? run + 1 : 0;
    if (run > best) { best = run; bestDay = k; }
  });
  let maxSecs = 0, maxDay = null;
  sorted.forEach(k => {
    const s = totalOf(days[k]);
    if (s > maxSecs) { maxSecs = s; maxDay = k; }
  });
  return { currentStreak: cur, bestStreak: best, bestDay: bestDay || maxDay };
}

function generateScenario(name, opts) {
  const base = SCENARIOS[name];
  if (!base) throw new Error("不认识的场景：" + name + "（可用：" + Object.keys(SCENARIOS).join(" / ") + "）");
  const anchor = (opts && opts.anchor) || resolveAnchor();
  const profile = Object.assign({}, base);
  const totalDays = (opts && Number.isFinite(opts.days) && opts.days >= 0) ? opts.days : profile.days;
  const days = {};

  for (let i = 0; i < totalDays; i++) {
    const date = addDays(anchor, -i);
    const rng = rngOf(hashStr(name) ^ Math.imul(i + 1, 2654435761));
    const isToday = i === 0;
    // 断档：今天必须有数据；其余按 gapEvery 概率跳天
    if (!isToday && profile.gapEvery > 0 && rng() < 1 / profile.gapEvery) continue;
    const entry = makeEntry(profile, date, i, totalDays, rng);
    if (totalOf(entry) <= 0) continue;
    days[keyOf(date)] = entry;
  }

  const keys = Object.keys(days).sort();
  const totals = keys.map(k => totalOf(days[k]));
  const totalSecs = totals.reduce((a, b) => a + b, 0);
  const streak = computeStreak(days, anchor);

  return {
    scenario: name,
    title: profile.title,
    description: profile.desc,
    generatedAt: new Date().toISOString(),
    anchor: keyOf(anchor),
    days,
    meta: {
      dayCount: keys.length,
      totalSecs,
      avgSecs: keys.length ? Math.round(totalSecs / keys.length) : 0,
      maxDaySecs: totals.length ? Math.max.apply(null, totals) : 0,
      siteCount: new Set(keys.flatMap(k => Object.keys(days[k].sites))).size,
      streak
    }
  };
}

function generateAll(opts) {
  const out = {};
  Object.keys(SCENARIOS).forEach(name => { out[name] = generateScenario(name, opts); });
  return out;
}

/* ───────────────────────── 真机控制台面板 ───────────────────────── */

const LOAD_DEMO_SNIPPET = `/* Flow · 数据分析页演示数据面板（tools/analytics-seed.js 生成）
 * 贴进 Flow 数据分析页的 DevTools Console：
 *   ① 备份现有数据（下载 JSON） → ② 选一组场景 JSON → ③ 写入并刷新
 * 还原：② 选 ① 下载的那份备份 JSON，再点 ③。
 * 只动 IndexedDB 的 daily_logs；备份历史、设置、规则都不碰。 */
(function () {
  if (!window.FFDB) {
    console.error("[Flow 演示数据] 这个页面没有 FFDB。请在 Flow 数据分析页（chrome-extension://<扩展ID>/dashboard/index.html）的控制台运行。");
    return;
  }
  if (window.__ffDemoPanel) window.__ffDemoPanel.remove();

  var wrap = document.createElement("div");
  wrap.id = "ff-demo-panel";
  wrap.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483647;width:316px;padding:14px 16px;border-radius:14px;background:#0f1b2d;color:#e7f0ff;font:13px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;box-shadow:0 12px 34px rgba(0,0,0,.5);border:1px solid #2a4a75";
  wrap.innerHTML =
    '<div style="font-weight:800;font-size:14px;margin-bottom:6px">Flow 演示数据</div>' +
    '<div class="ff-demo-msg" style="opacity:.82;min-height:44px;margin-bottom:10px">① 先备份现有数据。② 选一组场景 JSON。③ 写入并刷新。</div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button class="ff-b1" style="flex:1 1 46%;padding:8px 10px;border-radius:9px;border:1px solid #2a4a75;background:#16263f;color:#cfe2ff;font:600 12px system-ui;cursor:pointer">① 备份现有数据</button>' +
      '<button class="ff-b2" style="flex:1 1 46%;padding:8px 10px;border-radius:9px;border:1px solid #2a4a75;background:#16263f;color:#cfe2ff;font:600 12px system-ui;cursor:pointer">② 选场景 JSON</button>' +
      '<button class="ff-b3" style="flex:1 1 46%;padding:8px 10px;border-radius:9px;border:0;background:#3B9BFF;color:#04101f;font:800 12px system-ui;cursor:pointer">③ 写入</button>' +
      '<button class="ff-b4" style="flex:1 1 46%;padding:8px 10px;border-radius:9px;border:1px solid #2a4a75;background:transparent;color:#8fb1dd;font:600 12px system-ui;cursor:pointer">关闭</button>' +
    '</div>';
  document.body.appendChild(wrap);
  window.__ffDemoPanel = wrap;

  var msg = wrap.querySelector(".ff-demo-msg");
  function say(t) { msg.textContent = t; }

  var input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.style.display = "none";
  wrap.appendChild(input);

  var pending = null;

  wrap.querySelector(".ff-b1").addEventListener("click", async function () {
    say("备份中…");
    try {
      var days = await window.FFDB.getAllDays();
      var payload = { kind: "flow-days-backup", at: new Date().toISOString(), days: days };
      var blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "flow-days-backup-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      say("已备份 " + Object.keys(days).length + " 天，文件已下载。");
    } catch (e) { say("备份失败：" + (e && e.message || e)); }
  });

  wrap.querySelector(".ff-b2").addEventListener("click", function () { input.click(); });

  input.addEventListener("change", async function () {
    var f = input.files && input.files[0];
    if (!f) return;
    try {
      var raw = JSON.parse(await f.text());
      var days = raw && raw.days ? raw.days : raw;
      if (!days || typeof days !== "object" || Array.isArray(days)) throw new Error("JSON 里找不到 days 对象");
      pending = days;
      say("已选 " + f.name + "（" + Object.keys(days).length + " 天）。确认备份过再点 ③。");
    } catch (e) { pending = null; say("读取失败：" + (e && e.message || e)); }
    input.value = "";
  });

  wrap.querySelector(".ff-b3").addEventListener("click", async function () {
    if (!pending) { input.click(); return; }
    var n = Object.keys(pending).length;
    if (!confirm("写入前确认：已点过「① 备份现有数据」并拿到下载文件了吗？\\n\\n将清空当前全部日记录，写入 " + n + " 天数据。")) return;
    try {
      say("写入中…");
      await window.FFDB.clearDays();
      await window.FFDB.bulkSetDays(pending);
      say("写入完成，正在刷新…");
      setTimeout(function () { location.reload(); }, 500);
    } catch (e) { say("写入失败：" + (e && e.message || e)); }
  });

  wrap.querySelector(".ff-b4").addEventListener("click", function () {
    wrap.remove();
    window.__ffDemoPanel = null;
  });
})();
`;

/* ───────────────────────── 输出 ───────────────────────── */

function fmtDur(secs) {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / H), m = Math.floor((s % H) / M);
  return h ? h + "h " + pad2(m) + "m" : m + "m";
}

function scenarioTable(rows) {
  const head = "| 场景 | 文件 | 有记录天数 | 总屏幕时间 | 日均 | 最大单日 | 累计站点数 | 今日 |";
  const sep = "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |";
  const body = rows.map(r => {
    const d = r.data;
    const today = d.days[d.anchor] ? fmtDur(totalOf(d.days[d.anchor])) : "—";
    return "| " + d.title + " | `" + r.file + "` | " + d.meta.dayCount + " | "
      + fmtDur(d.meta.totalSecs) + " | " + fmtDur(d.meta.avgSecs) + " | "
      + fmtDur(d.meta.maxDaySecs) + " | " + d.meta.siteCount + " | " + today + " |";
  });
  return [head, sep].concat(body).join("\n");
}

function writeReadme(outDir, rows) {
  const lines = [
    "# 数据分析页演示数据",
    "",
    "由 `tools/analytics-seed.js` 生成，**只是测试素材**，不参与构建、不进 `dist/`。",
    "",
    "## 五组数据",
    "",
    scenarioTable(rows),
    "",
    "每组 JSON 的形状和扩展自己写进 IndexedDB 的完全一致：",
    "`{ \"YYYY-MM-DD\": { sites: { 域名: 秒数 }, timeline: [{ start, dur, cat }] } }`。",
    "分类时长不用带 —— 分析页的 `recalculateRangeStats()` 会按站点字典重算，",
    "所以站点的分类跟真机一样（含「未分类」灰条）。",
    "",
    "## 灌进真机（会清空当前日记录，先备份）",
    "",
    "1. 打开扩展的数据分析页：`chrome-extension://<扩展ID>/dashboard/index.html`（或弹窗 → 数据分析）。",
    "2. 打开 DevTools Console，把 `load-demo.js` 全部贴进去回车 —— 右下角出现一个小面板。",
    "3. 点「① 备份现有数据」，等浏览器下载 `flow-days-backup-<时间>.json`（这一步别跳过）。",
    "4. 点「② 选场景 JSON」，选 `balanced.json` / `heavy.json` / `minimal.json` / `empty.json` / `extreme.json` 之一。",
    "5. 点「③ 写入」，确认后页面自动刷新；切「天 / 周 / 月 / 年」四档看效果。",
    "",
    "**还原成自己的数据**：重开面板 → ② 选第 3 步下载的备份 JSON → ③ 写入。",
    "备份 JSON 和场景 JSON 都是 `{ days: {...} }`，面板两种都认。",
    "",
    "注意：",
    "- 只替换 `daily_logs`（每日记录），**不碰**设置、分类、规则、备份历史、书签。",
    "- SW 的「连续记录」有最多 1 小时缓存，写入后可能还是旧值；重载扩展或等一会儿即可（只影响目标条尾注那个 🔥）。",
    "- 写入的是真实扩展页面里那个 IndexedDB；如果你的日常统计还要用，务必先备份。",
    "",
    "## 无头截图（不动真机数据）",
    "",
    "在 `.dsh/tools` 目录跑：",
    "",
    "```bash",
    "node ui-smoke.mjs targets/flow-analytics-scenarios.mjs",
    "```",
    "",
    "它会用假 `chrome.*` + 这五组数据在真 Chrome 里渲染分析页，",
    "每组拍 天 / 天-网站榜 / 周 / 月 / 年 五张，图落在 `generated/analytics-demo/shots/`。",
    "年视图曲线默认滚到「今天」所在月份（看往年时滚到该年最后一天），不会停在 12 月的未来空数据上。",
    "只想看某几组：`FLOW_SCENARIOS=empty,minimal node ui-smoke.mjs targets/flow-analytics-scenarios.mjs`。",
    "",
    "## 重新生成",
    "",
    "```bash",
    "node tools/analytics-seed.js                      # 五组全生",
    "node tools/analytics-seed.js --scenario extreme   # 只生一组",
    "node tools/analytics-seed.js --days 180           # 改天数（empty 仍是 0）",
    "node tools/analytics-seed.js --today 2026-10-17   # 固定锚点，复现同一份数据",
    "```",
    "",
    "同一个场景每次生成的数据是确定的（固定 PRNG 种子）；换 `--today` 才会整体平移日期。"
  ];
  fs.writeFileSync(path.join(outDir, "README.md"), lines.join("\n") + "\n", "utf8");
}

function listScenarios() {
  console.log("可用场景：");
  Object.entries(SCENARIOS).forEach(([name, s]) => {
    console.log("  " + name.padEnd(9) + s.title + "  —— " + s.desc);
  });
}

function parseArgs(argv) {
  const out = { scenarios: null, days: null, today: null, out: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") out.list = true;
    else if (a === "--scenario" || a === "-s") out.scenarios = [argv[++i]];
    else if (a === "--scenarios") out.scenarios = String(argv[++i] || "").split(",").filter(Boolean);
    else if (a === "--days") out.days = Number(argv[++i]);
    else if (a === "--today") out.today = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error("不认识的参数：" + a);
  }
  return out;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; return; }
  if (args.help) {
    console.log(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^#!.*\n/, ""));
    return;
  }
  if (args.list) { listScenarios(); return; }

  const anchor = resolveAnchor(args.today);
  const opts = { anchor: anchor, days: args.days };
  const names = args.scenarios && args.scenarios.length ? args.scenarios : Object.keys(SCENARIOS);
  names.forEach(n => { if (!SCENARIOS[n]) throw new Error("不认识的场景：" + n); });

  const outDir = path.resolve(args.out || path.join(__dirname, "..", "generated", "analytics-demo"));
  fs.mkdirSync(outDir, { recursive: true });

  const rows = [];
  names.forEach(name => {
    const data = generateScenario(name, opts);
    const file = name + ".json";
    fs.writeFileSync(path.join(outDir, file), JSON.stringify(data), "utf8");
    const size = fs.statSync(path.join(outDir, file)).size;
    rows.push({ file, data, size });
    console.log("  " + name.padEnd(9) + " → " + file + "  (" + data.meta.dayCount + " 天, "
      + fmtDur(data.meta.totalSecs) + " 总时长, " + (size / 1024).toFixed(0) + " KB)");
  });

  fs.writeFileSync(path.join(outDir, "load-demo.js"), LOAD_DEMO_SNIPPET, "utf8");
  writeReadme(outDir, rows);

  console.log("\n输出目录：" + outDir);
  console.log("  五组场景 JSON + load-demo.js（控制台面板）+ README.md（使用/还原步骤）");
  console.log("  真机灌数据前先看 README：写入会清空当前日记录，面板第 ① 步会先备份。");
}

if (require.main === module) {
  main();
}

module.exports = {
  SCENARIOS,
  POOLS,
  HOUR_CURVES,
  generateScenario,
  generateAll,
  listScenarios,
  resolveAnchor,
  fmtDur,
  totalOf
};
