#!/usr/bin/env node
'use strict';
/*
 * 从 flow.config.json（机器可读配置源）生成可直接使用的配置产物。
 *   用法： node tools/build-flow-config.js
 *   产物： generated/flow-config.json     （插件「Restore from JSON」导入用）
 *          generated/apply-console.js    （贴进 Flow 的 Service Worker 控制台，零丢失）
 *          generated/规则清单.md          （人类可读的生成结果预览）
 *
 * 若存在 generated/base-export.json（一次完整导出），会把其中的
 * daily / rollups / 其余 local 字段原样带进 flow-config.json，
 * 这样导入就不会清空历史统计。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CFG = path.join(ROOT, 'flow.config.json');
const OUT = path.join(ROOT, 'generated');

const RULE_DEFAULTS = {
  category: 'distraction', redirectUrl: null, instantBlock: false,
  timeLimitEnabled: false, dailyLimitSecs: 0, scheduleEnabled: false, schedules: [],
  activeDays: null, cooldownEnabled: false, cooldownTimer: 10, cooldownFrequency: 'always',
  sessionLimitEnabled: false
};

function fail(msg) { console.error('✗ ' + msg); process.exit(1); }

function readJson(file, label) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');  // 容忍记事本加的 BOM
  try { return JSON.parse(raw); }
  catch (e) { fail(label + ' 不是合法 JSON：' + e.message); }
}

function readSpec() {
  if (!fs.existsSync(CFG)) fail('找不到 ' + CFG);
  return readJson(CFG, 'flow.config.json');
}

function readBase() {
  const p = path.join(OUT, 'base-export.json');
  if (!fs.existsSync(p)) return null;
  return readJson(p, 'base-export.json');
}

function buildRules(spec) {
  const rules = [];
  const groups = spec.groups || [];
  if (!groups.length) fail('SPEC 里没有任何分组');
  for (const g of groups) {
    if (!Array.isArray(g.domains) || !g.domains.length) fail('分组缺少 domains：' + g.name);
    const sched = (g.schedule || []).map(pair => {
      if (!Array.isArray(pair) || pair.length !== 2) fail('schedule 必须是 [start, end] 对：' + g.name);
      return { start: String(pair[0]), end: String(pair[1]) };
    });
    const dailyLimitSecs = Number(g.dailyLimitSecs) || 0;
    for (const raw of g.domains) {
      const domain = String(raw).trim().toLowerCase();
      if (!domain) fail('分组里有空域名：' + g.name);
      rules.push({
        ...RULE_DEFAULTS,
        id: domain,
        domain,
        instantBlock: g.instantBlock === true,
        timeLimitEnabled: dailyLimitSecs > 0,
        dailyLimitSecs,
        scheduleEnabled: sched.length > 0,
        schedules: sched,
        redirectUrl: g.redirect || null
      });
    }
  }

  const nb = spec.nightBlock || {};
  if (nb.enabled && nb.impl === 'flow') {
    rules.push({
      ...RULE_DEFAULTS,
      id: '*.*',
      domain: '*.*',
      scheduleEnabled: true,
      schedules: [{ start: String(nb.start), end: String(nb.end) }]
    });
  }

  const seen = new Set();
  for (const r of rules) {
    if (seen.has(r.domain)) fail('域名在多个分组里重复：' + r.domain);
    seen.add(r.domain);
  }
  return rules;
}

function buildCategories(spec, rules) {
  const out = {};
  const c = spec.categories || {};
  if (c.blockedAreDistraction) {
    // 通配规则（*.* / *porn* 等）不是具体站点，不进分类映射
    for (const r of rules) if (r.domain.indexOf('*') === -1) out[r.domain] = 'distraction';
  }
  for (const [cat, list] of Object.entries(c)) {
    if (cat === 'blockedAreDistraction' || !Array.isArray(list)) continue;
    for (const d of list) out[String(d).trim().toLowerCase()] = cat;
  }
  return out;
}

/*
 * 豁免名单（allowList）：名单里的主机不受拦截规则影响，即使它的父域被拦。
 * 所以「拦 baidu.com、放行 baike.baidu.com」= 分组里写 baidu.com，这里写 baike.baidu.com。
 * 条目本身也支持通配（如 *.baidu.com）。nightBlock.impl === 'flow' 时，
 * nightBlock.allow（localhost / 127.0.0.1 等）会自动并入。
 */
function buildAllowList(spec, base) {
  const baseLocal = (base && base.local) || {};
  const list = [];
  const push = d => {
    const v = String(d == null ? '' : d).trim().toLowerCase();
    if (v && !list.includes(v)) list.push(v);
  };
  if (Array.isArray(baseLocal.allowList)) baseLocal.allowList.forEach(push);
  if (Array.isArray(spec.allowList)) spec.allowList.forEach(push);
  const nb = spec.nightBlock || {};
  if (nb.enabled && nb.impl === 'flow' && Array.isArray(nb.allow)) nb.allow.forEach(push);
  return list;
}

function buildJsonPayload(spec, rules, cats, base, allowList) {
  const baseLocal = (base && base.local) || {};
  const managed = new Set(rules.map(r => r.domain));
  const keptRules = (Array.isArray(baseLocal.blockRules) ? baseLocal.blockRules : [])
    .filter(r => r && !managed.has(String(r.domain || '').toLowerCase()));

  const payload = {
    _notice: base
      ? '由 tools/build-flow-config.js 从 flow.config.json 生成，请勿手改。已并入 base-export.json：历史统计与你手工加的规则都会保留。'
      : '由 tools/build-flow-config.js 从 flow.config.json 生成，请勿手改。未提供 base-export.json：导入会清空历史统计，站点分类也会被整体替换。',
    version: (base && base.version) || '10.1.1.1',
    exportedAt: Date.now()
  };
  if (base && base.daily) payload.daily = base.daily;
  if (base && base.rollups) payload.rollups = base.rollups;
  payload.settings = Object.assign({}, (base && base.settings) || {}, spec.settings || {});
  payload.local = Object.assign({}, baseLocal, {
    blockRules: rules.concat(keptRules),
    siteCategories: Object.assign({}, baseLocal.siteCategories || {}, cats),
    allowList: allowList || []
  });
  payload._keptManualRules = keptRules.length;
  return payload;
}

function buildApplyScript(spec, rules, cats, allowList) {
  const body = {
    settings: spec.settings || {},
    categories: cats,
    rules,
    allowList: allowList || []
  };
  return [
    '/* 由 tools/build-flow-config.js 从 flow.config.json 生成 —— 请勿手改，改配置后重新生成。',
    ' * 用法：chrome://extensions/ → Flow → Service Worker → Console，整段粘贴回车。',
    ' * 粘完切一次标签页（或新开一个），Chrome 才会重建 DNR 规则。',
    ' */',
    '(async () => {',
    '  // true = 先清空 Flow 里现有全部规则再写入；false = 只新增/更新下面列出的域名',
    '  const REPLACE_ALL = false;',
    '  const P = ' + JSON.stringify(body, null, 2).split('\n').join('\n  ') + ';',
    '',
    "  const s = (await chrome.storage.sync.get('settings')).settings || {};",
    '  await chrome.storage.sync.set({ settings: { ...s, ...P.settings } });',
    '',
    "  const cur = await chrome.storage.local.get(['blockRules', 'siteCategories']);",
    '  const list = REPLACE_ALL ? [] : (Array.isArray(cur.blockRules) ? cur.blockRules.slice() : []);',
    '  for (const r of P.rules) {',
    "    const i = list.findIndex(x => String(x.domain || '').toLowerCase() === r.domain);",
    '    if (i >= 0) list[i] = { ...list[i], ...r }; else list.push(r);',
    '  }',
    '  const cats = Object.assign(REPLACE_ALL ? {} : (cur.siteCategories || {}), P.categories);',
    '  await chrome.storage.local.set({ blockRules: list, siteCategories: cats });',
    '',
    '  // 豁免名单：REPLACE_ALL 时整体替换，否则与现有名单取并集',
    "  const curAl = ((await chrome.storage.local.get('allowList')).allowList) || [];",
    '  const al = REPLACE_ALL ? P.allowList.slice() : Array.from(new Set(curAl.concat(P.allowList)));',
    '  await chrome.storage.local.set({ allowList: al });',
    '',
    "  const chk = await chrome.storage.local.get(['blockRules', 'siteCategories', 'allowList']);",
    "  console.log('✅ 规则总数:', chk.blockRules.length, '｜本次目标:', P.rules.length);",
    "  console.log('✅ 豁免名单:', chk.allowList.length, '条 ->', chk.allowList.join(', '));",
    "  console.log('✅ 重定向到必应:', chk.blockRules.filter(r => r.redirectUrl).length, '条');",
    "  console.log('✅ B站:', JSON.stringify(chk.blockRules.find(r => r.domain === 'bilibili.com')));",
    "  console.log('✅ settings:', (await chrome.storage.sync.get('settings')).settings);",
    "  console.log('下一步：切一次标签页让 Chrome 重建 DNR 规则。');",
    '})();',
    ''
  ].join('\n');
}

function buildPreview(spec, rules, cats, base, allowList) {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
    ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
  const L = [];
  L.push('# 生成结果预览');
  L.push('');
  L.push('> 由 `tools/build-flow-config.js` 从 `flow.config.json` 生成，**请勿手改**。生成时间：' + stamp);
  L.push('> 历史统计底稿：' + (base ? '已并入 `generated/base-export.json`（导入不清历史，你手工加的规则也会保留）' : '**无**，`flow-config.json` 导入会清空历史并整体替换站点分类'));
  L.push('');
  L.push('规则总数：**' + rules.length + '** 条' + (rules.some(r => r.domain.indexOf('*') !== -1) ? '（含通配规则）' : ''));
  L.push('');
  if (allowList && allowList.length) {
    L.push('## 豁免名单（allowList）');
    L.push('');
    L.push('这些主机不受拦截规则影响（即使父域被拦）：' + allowList.map(d => '`' + d + '`').join('、'));
    L.push('');
  }
  L.push('## 分组');
  L.push('');
  L.push('| 分组 | 条数 | 模式 |');
  L.push('|---|---|---|');
  for (const g of spec.groups) {
    const modes = [];
    if (g.instantBlock) modes.push('永久拦截');
    if (g.redirect) modes.push('→ ' + g.redirect);
    if (Array.isArray(g.schedule) && g.schedule.length) modes.push('时段 ' + g.schedule.map(p => p[0] + '–' + p[1]).join(' / '));
    if (Number(g.dailyLimitSecs) > 0) modes.push('每日 ' + Math.round(g.dailyLimitSecs / 60) + ' 分钟');
    L.push('| ' + g.name + ' | ' + g.domains.length + ' | ' + (modes.join('，') || '—') + ' |');
  }
  const nb = spec.nightBlock || {};
  if (nb.enabled) {
    L.push('| 夜间全网禁用 | ' + (nb.impl === 'flow' ? '1' : '0（由扩展实现）') + ' | ' + nb.start + '–' + nb.end +
      '，' + (nb.impl === 'flow' ? 'Flow 通配规则 `*.*`' : 'Night-Block-Extension') + ' |');
  }
  L.push('');
  L.push('## 域名明细');
  L.push('');
  for (const g of spec.groups) {
    L.push('### ' + g.name + '（' + g.domains.length + '）');
    L.push('');
    L.push(g.domains.join('、'));
    L.push('');
  }
  L.push('## 站点分类');
  L.push('');
  const byCat = {};
  for (const [d, c] of Object.entries(cats)) (byCat[c] = byCat[c] || []).push(d);
  for (const [c, list] of Object.entries(byCat)) {
    L.push('- **' + c + '**（' + list.length + '）：' + (list.length > 12 ? list.slice(0, 12).join('、') + ' …' : list.join('、')));
  }
  L.push('');
  L.push('## 跟踪设置');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  for (const [k, v] of Object.entries(spec.settings || {})) L.push('| `' + k + '` | ' + JSON.stringify(v) + ' |');
  L.push('');
  L.push('## 生效方式');
  L.push('');
  L.push('1. 把 `generated/apply-console.js` 整段粘到 Flow 的 Service Worker 控制台（零丢失），或');
  L.push('2. 用插件「Restore from JSON」导入 `generated/flow-config.json`（会清空历史统计、整体替换站点分类）。');
  L.push('3. 之后切一次标签页，让 Chrome 重建 DNR 规则。');
  L.push('');
  return L.join('\n');
}

function main() {
  const spec = readSpec();
  const base = readBase();
  const rules = buildRules(spec);
  const cats = buildCategories(spec, rules);
  const allowList = buildAllowList(spec, base);
  fs.mkdirSync(OUT, { recursive: true });

  const payload = buildJsonPayload(spec, rules, cats, base, allowList);
  fs.writeFileSync(path.join(OUT, 'flow-config.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(OUT, 'apply-console.js'), buildApplyScript(spec, rules, cats, allowList), 'utf8');
  fs.writeFileSync(path.join(OUT, '规则清单.md'), buildPreview(spec, rules, cats, base, allowList), 'utf8');

  const redirects = rules.filter(r => r.redirectUrl).length;
  const wildcards = rules.filter(r => r.domain.indexOf('*') !== -1).length;
  console.log('✓ 规则 ' + rules.length + ' 条（其中 ' + redirects + ' 条重定向到必应' + (wildcards ? '，' + wildcards + ' 条通配' : '') + '）');
  console.log('✓ 分类映射 ' + Object.keys(cats).length + ' 条');
  console.log('✓ 豁免名单 ' + allowList.length + ' 条' + (allowList.length ? '（' + allowList.join(', ') + '）' : ''));
  console.log('✓ 已生成 generated/flow-config.json、generated/apply-console.js、generated/规则清单.md');
  console.log(base
    ? '✓ 已并入 base-export.json：历史不清空，手工规则保留 ' + (payload._keptManualRules || 0) + ' 条'
    : '⚠ 没有 generated/base-export.json —— 导入会清空历史统计（要我零丢失就用 apply-console.js）');
}

main();
