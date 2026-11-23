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
  sessionLimitEnabled: false,
  // v10.2 新策略的默认值
  urlPaths: [], scheduleJitterMins: 0, cooldownEscalate: false, paused: false,
  hopGuardEnabled: false, hopGuardVisits: 5, hopGuardWindowMins: 10, hopGuardBlockMins: 10,
  expiresAt: 0
};

// 分组里可以带的扩展字段（不写就用默认值）
function applyGroupExtras(rule, g) {
  if (g.urlPaths !== undefined) {
    rule.urlPaths = Array.isArray(g.urlPaths)
      ? g.urlPaths.map(String)
      : String(g.urlPaths).split(/[\s,;]+/).filter(Boolean);
    rule.urlPaths = rule.urlPaths.map(p => {
      const s = String(p).trim().toLowerCase();
      return s && s[0] !== '/' ? '/' + s : s;
    }).filter(Boolean);
  }
  if (g.scheduleJitterMins !== undefined) rule.scheduleJitterMins = Math.max(0, Number(g.scheduleJitterMins) || 0);

  const cd = g.cooldown || {};
  const cdOn = g.cooldownEnabled === true || cd.enabled === true || Number(g.cooldownTimer) > 0;
  if (cdOn) {
    rule.cooldownEnabled = true;
    rule.cooldownTimer = Number(g.cooldownTimer || cd.timer) || 10;
    rule.cooldownFrequency = String(g.cooldownFrequency || cd.frequency || 'everyVisit');
    rule.cooldownEscalate = (g.cooldownEscalate !== undefined ? g.cooldownEscalate : cd.escalate) === true;
  }

  const sess = g.session || g.sessionLimit || {};
  const sessLimit = Number(g.sessionLimitSecs || sess.limitSecs) || 0;
  if (sessLimit > 0) {
    rule.sessionLimitEnabled = true;
    rule.sessionLimitSecs = sessLimit;
    rule.sessionCooldownSecs = Number(g.sessionCooldownSecs || sess.cooldownSecs) || 600;
  }

  const hop = g.hopGuard || {};
  const hopOn = g.hopGuardEnabled === true || hop.enabled === true;
  if (hopOn) {
    rule.hopGuardEnabled = true;
    rule.hopGuardVisits = Math.max(2, Number(hop.visits) || 5);
    rule.hopGuardWindowMins = Math.max(1, Number(hop.windowMins) || 10);
    rule.hopGuardBlockMins = Math.max(1, Number(hop.blockMins) || 10);
  }

  // 临时屏蔽：expiresInHours 是相对时间，每次导入都会重算
  const hours = Number(g.expiresInHours) || 0;
  if (hours > 0) rule.expiresAt = Date.now() + hours * 3600000;
  if (g.paused === true) rule.paused = true;
  if (Array.isArray(g.activeDays)) rule.activeDays = g.activeDays.length ? g.activeDays : [0, 1, 2, 3, 4, 5, 6];
  return rule;
}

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
      rules.push(applyGroupExtras({
        ...RULE_DEFAULTS,
        id: domain,
        domain,
        instantBlock: g.instantBlock === true,
        timeLimitEnabled: dailyLimitSecs > 0,
        dailyLimitSecs,
        scheduleEnabled: sched.length > 0,
        schedules: sched,
        redirectUrl: g.redirect || null
      }, g));
    }
  }

  // v10.2 类别级规则单独成表（domain 为空，不能混进按域名索引的 blockRules）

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

/*
 * v10.2 类别级规则：flow.config.json 里写
 *   "categoryRules": [{ "category": "distraction", "instantBlock": true }]
 * 生成器只原样带进 local.categoryRules，展开成具体域名由 Service Worker 负责
 * （因为它才知道 siteCategories 与 hiddenDefaultSites 的当前状态）。
 */
function buildCategoryRules(spec) {
  const out = [];
  for (const cr of (spec.categoryRules || [])) {
    if (!cr || !cr.category) fail('categoryRules 条目缺少 category');
    const base = applyGroupExtras({
      id: 'catrule_' + String(cr.category).toLowerCase(),
      category: String(cr.category).toLowerCase(),
      enabled: cr.enabled !== false
    }, cr);
    delete base.domain;
    out.push(base);
  }
  return out;
}

/*
 * v10.2 内容层通用屏蔽（关键词隐藏 + 无限流摩擦），整块进 local.contentBlock。
 */
function buildContentBlock(spec) {
  const cb = spec.contentBlock;
  if (!cb || typeof cb !== 'object') return null;
  const sf = cb.scrollFriction || {};
  return {
    enabled: cb.enabled === true,
    keywords: (Array.isArray(cb.keywords) ? cb.keywords : []).map(k => String(k).trim().toLowerCase()).filter(k => k.length >= 2),
    scrollFriction: {
      enabled: sf.enabled === true,
      screens: Math.max(1, Math.min(50, Number(sf.screens) || 3)),
      mode: sf.mode === 'overlay' ? 'overlay' : 'block'
    }
  };
}

// v10.2 预设统一：仪表盘导出的 generated/block-presets.json 会原样并入导入产物
function readPresets() {
  const p = path.join(OUT, 'block-presets.json');
  if (!fs.existsSync(p)) return null;
  const data = readJson(p, 'block-presets.json');
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.blockPresets)) return data.blockPresets;
  fail('block-presets.json 形状不对（应为预设数组或 {blockPresets: [...]}）');
}

function buildJsonPayload(spec, rules, cats, base, allowList, extra) {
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
  // v10.2：类别级规则 / 内容层通用屏蔽 / 预设 一起带上
  if (extra && extra.categoryRules && extra.categoryRules.length) payload.local.categoryRules = extra.categoryRules;
  if (extra && extra.contentBlock) payload.local.contentBlock = extra.contentBlock;
  if (extra && extra.presets && extra.presets.length) payload.local.blockPresets = extra.presets;
  payload._keptManualRules = keptRules.length;
  return payload;
}

function buildApplyScript(spec, rules, cats, allowList, extra) {
  const body = {
    settings: spec.settings || {},
    categories: cats,
    rules,
    allowList: allowList || []
  };
  if (extra && extra.categoryRules && extra.categoryRules.length) body.categoryRules = extra.categoryRules;
  if (extra && extra.contentBlock) body.contentBlock = extra.contentBlock;
  if (extra && extra.presets && extra.presets.length) body.blockPresets = extra.presets;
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
    '  // v10.2 类别级规则 / 内容层通用屏蔽 / 预设（预设按 name 去重后并入）',
    '  if (P.categoryRules) await chrome.storage.local.set({ categoryRules: P.categoryRules });',
    '  if (P.contentBlock) await chrome.storage.local.set({ contentBlock: P.contentBlock });',
    '  if (P.blockPresets) {',
    "    const cur2 = ((await chrome.storage.local.get('blockPresets')).blockPresets) || [];",
    '    const names = new Set(cur2.map(p => p && p.name));',
    '    const merged = cur2.concat(P.blockPresets.filter(p => p && !names.has(p.name)));',
    '    await chrome.storage.local.set({ blockPresets: merged });',
    '  }',
    '',
    "  const chk = await chrome.storage.local.get(['blockRules', 'siteCategories', 'allowList']);",
    "  console.log('✅ 规则总数:', chk.blockRules.length, '｜本次目标:', P.rules.length);",
    "  console.log('✅ 豁免名单:', chk.allowList.length, '条 ->', chk.allowList.join(', '));",
    "  console.log('✅ 重定向到必应:', chk.blockRules.filter(r => r.redirectUrl).length, '条');",
    "  console.log('✅ B站:', JSON.stringify(chk.blockRules.find(r => r.domain === 'bilibili.com')));",
    "  console.log('✅ 路径级规则:', chk.blockRules.filter(r => r.urlPaths && r.urlPaths.length).length, '条');",
    "  console.log('✅ 类别级规则:', (P.categoryRules || []).length, '条');",
    "  console.log('✅ 内容层:', JSON.stringify(P.contentBlock || null));",
    "  console.log('✅ settings:', (await chrome.storage.sync.get('settings')).settings);",
    "  console.log('下一步：切一次标签页让 Chrome 重建 DNR 规则。');",
    '})();',
    ''
  ].join('\n');
}

function buildPreview(spec, rules, cats, base, allowList, extra) {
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
    if (Array.isArray(g.schedule) && g.schedule.length) modes.push('时段 ' + g.schedule.map(p => p[0] + '–' + p[1]).join(' / ') + (Number(g.scheduleJitterMins) > 0 ? '（±' + g.scheduleJitterMins + 'm 抖动）' : ''));
    if (Number(g.dailyLimitSecs) > 0) modes.push('每日 ' + Math.round(g.dailyLimitSecs / 60) + ' 分钟');
    if (g.urlPaths) modes.push('路径 ' + (Array.isArray(g.urlPaths) ? g.urlPaths.join(' ') : g.urlPaths));
    if (g.cooldown || g.cooldownEnabled || Number(g.cooldownTimer) > 0) modes.push('冷却 ' + (Number(g.cooldownTimer || (g.cooldown && g.cooldown.timer)) || 10) + 's' + ((g.cooldownEscalate || (g.cooldown && g.cooldown.escalate)) ? '（递增）' : ''));
    if (Number(g.expiresInHours) > 0) modes.push('临时 ' + g.expiresInHours + ' 小时');
    if (g.hopGuard || g.hopGuardEnabled) {
      const hop = g.hopGuard || {};
      modes.push('反跳跃 ' + (Number(hop.visits) || 5) + '次/' + (Number(hop.windowMins) || 10) + '分钟');
    }
    L.push('| ' + g.name + ' | ' + g.domains.length + ' | ' + (modes.join('，') || '—') + ' |');
  }
  if (extra && extra.categoryRules && extra.categoryRules.length) {
    L.push('');
    L.push('## 类别级规则');
    L.push('');
    extra.categoryRules.forEach(cr => L.push('- **' + cr.category + '**：' + [cr.instantBlock ? '永久拦截' : '', cr.timeLimitEnabled ? '每日 ' + Math.round(cr.dailyLimitSecs / 60) + ' 分钟' : '', cr.cooldownEnabled ? '冷却 ' + cr.cooldownTimer + 's' : '', cr.hopGuardEnabled ? '反跳跃' : ''].filter(Boolean).join('，') + '（域名由插件按当前分类展开）'));
  }
  if (extra && extra.contentBlock) {
    L.push('');
    L.push('## 内容层通用屏蔽');
    L.push('');
    L.push('- 关键词隐藏：' + (extra.contentBlock.enabled ? '开' : '关') + (extra.contentBlock.keywords.length ? '（' + extra.contentBlock.keywords.join('、') + '）' : ''));
    const sf = extra.contentBlock.scrollFriction || {};
    L.push('- 滚动摩擦：' + (sf.enabled ? '开' : '关') + '（滚 ' + (sf.screens || 3) + ' 屏后 ' + (sf.mode === 'overlay' ? '盖提示层' : '跳拦截页') + '）');
  }
  if (extra && extra.presets && extra.presets.length) {
    L.push('');
    L.push('## 预设（来自 generated/block-presets.json）');
    L.push('');
    extra.presets.forEach(p => L.push('- ' + p.name));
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
  // v10.2：类别级规则 / 内容层通用屏蔽 / 预设
  const categoryRules = buildCategoryRules(spec);
  const contentBlock = buildContentBlock(spec);
  const presets = readPresets();
  const extra = { categoryRules, contentBlock, presets };
  fs.mkdirSync(OUT, { recursive: true });

  const payload = buildJsonPayload(spec, rules, cats, base, allowList, extra);
  fs.writeFileSync(path.join(OUT, 'flow-config.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(OUT, 'apply-console.js'), buildApplyScript(spec, rules, cats, allowList, extra), 'utf8');
  fs.writeFileSync(path.join(OUT, '规则清单.md'), buildPreview(spec, rules, cats, base, allowList, extra), 'utf8');

  const redirects = rules.filter(r => r.redirectUrl).length;
  const wildcards = rules.filter(r => r.domain.indexOf('*') !== -1).length;
  const pathRules = rules.filter(r => Array.isArray(r.urlPaths) && r.urlPaths.length).length;
  const tempRules = rules.filter(r => Number(r.expiresAt) > 0).length;
  const hopRules = rules.filter(r => r.hopGuardEnabled === true).length;
  console.log('✓ 规则 ' + rules.length + ' 条（其中 ' + redirects + ' 条重定向到必应' + (wildcards ? '，' + wildcards + ' 条通配' : '') + (pathRules ? '，' + pathRules + ' 条路径级' : '') + (tempRules ? '，' + tempRules + ' 条临时' : '') + (hopRules ? '，' + hopRules + ' 条反跳跃' : '') + '）');
  console.log('✓ 分类映射 ' + Object.keys(cats).length + ' 条');
  console.log('✓ 豁免名单 ' + allowList.length + ' 条' + (allowList.length ? '（' + allowList.join(', ') + '）' : ''));
  if (categoryRules.length) console.log('✓ 类别级规则 ' + categoryRules.length + ' 条');
  if (contentBlock) console.log('✓ 内容层：关键词 ' + contentBlock.keywords.length + ' 个，滚动摩擦 ' + (contentBlock.scrollFriction.enabled ? '开' : '关'));
  if (presets) console.log('✓ 预设 ' + presets.length + ' 个（来自 generated/block-presets.json）');
  console.log('✓ 已生成 generated/flow-config.json、generated/apply-console.js、generated/规则清单.md');
  console.log(base
    ? '✓ 已并入 base-export.json：历史不清空，手工规则保留 ' + (payload._keptManualRules || 0) + ' 条'
    : '⚠ 没有 generated/base-export.json —— 导入会清空历史统计（要我零丢失就用 apply-console.js）');
}

main();
