#!/usr/bin/env node
'use strict';
/* 规则引擎 SW 运行时集成测试（mock chrome）。 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-time.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-unlock.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-compose.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-summary.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-host.js'));

const M = self;
const store = { local: {}, sync: {}, session: {} };
function areaGet(area) {
  return (keys, cb) => {
    const out = {};
    const list = Array.isArray(keys) ? keys : (keys == null ? Object.keys(area) : [keys]);
    list.forEach(k => { if (area[k] !== undefined) out[k] = JSON.parse(JSON.stringify(area[k])); });
    cb(out);
  };
}
function areaSet(area) {
  return (obj, cb) => { Object.keys(obj).forEach(k => { area[k] = JSON.parse(JSON.stringify(obj[k])); }); cb && cb(); };
}
function areaRemove(area) {
  return (keys, cb) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete area[k]); cb && cb(); };
}
const tabs = {};
let updateCalls = [];
globalThis.chrome = {
  storage: {
    local: { get: areaGet(store.local), set: areaSet(store.local), remove: areaRemove(store.local) },
    sync: { get: areaGet(store.sync), set: areaSet(store.sync), remove: areaRemove(store.sync) },
    session: { get: areaGet(store.session), set: areaSet(store.session), remove: areaRemove(store.session) },
  },
  tabs: {
    async update(id, props) { updateCalls.push({ id, props }); tabs[id] = Object.assign({}, tabs[id], props); return tabs[id]; },
    async query() { return Object.values(tabs); },
    async remove(id) { delete tabs[id]; },
  },
  runtime: { getURL(p) { return "chrome-extension://test/" + p.replace(/^\//, ""); } },
};
require(path.join(__dirname, '..', 'src', 'lib', 'engine-runtime.js'));
const E = self.FFEngine;

let pass = 0, fail = 0;
function ok(cond, label) { if (cond) { pass++; return; } fail++; console.log('  ✗ ' + label); }
function eq(a, b, label) { ok(JSON.stringify(a) === JSON.stringify(b), label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')'); }

(async function main() {
  const hash = await M.createPasswordHash('pw1234', { iterations: 1000 });
  const pw = M.passwordHashToConfig(hash);

  const mkRule = (over) => M.normalizeRule(Object.assign({
    id: 'r_base', name: '基础', targets: [{ kind: 'domain', value: 'x.com' }],
    overrideConfig: { mode: 'locked' },
    timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 2, exemptionMins: 5, password: pw },
  }, over || {}));

  const lockedRule = mkRule({ id: 'r_lock', name: '不可突破' });
  const lockedRule2 = mkRule({ id: 'r_lock2', name: '另一条不可突破', targets: [{ kind: 'domain', value: 'w.com' }] });
  const ghostLocked = mkRule({
    id: 'r_ghost', name: '迁移来的不可突破', targets: [{ kind: 'domain', value: 'g.com' }],
    unlockConfig: { enabled: false, methods: [] },
  });

  // ── 1. 导航 + locked 拦截页：无突破入口 ─────────────────────────────
  store.local.blockRules = [lockedRule];
  updateCalls = [];
  let handled = await E.handleNavigation(1, 'https://x.com/a');
  eq(handled, true, '导航被引擎接管');
  eq(updateCalls.length, 1, '重定向到拦截页');
  ok(String(updateCalls[0].props.url).indexOf('blocked/index.html?r=engine&req=') > 0, '拦截页 URL 带 req');
  const reqId = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
  let got = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: reqId }, { tab: { id: 1 } });
  eq(got.ok, true, '取拦截请求');
  eq(got.view.decision, 'NORMAL_BLOCK', 'locked 规则按普通拦截处理');
  eq(got.view.overrideAllowed, false, 'locked 不允许突破');
  eq(got.view.overrideMode, 'locked', 'view.overrideMode=locked');
  eq(got.view.skipAllowed, undefined, 'view 不再有 skipAllowed');
  eq(got.view.noSkip, undefined, 'view 不再有 noSkip');
  eq(got.view.rules.length, 1, '一条命中规则');
  eq(got.view.rules[0].override.mode, 'locked', '规则明细带 override.mode');
  let earlyOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: reqId }, { tab: { id: 1 } });
  eq(earlyOpen.ok, false, 'locked 未突破直接打开被拒');
  eq(earlyOpen.error, 'blocked', '错误码 blocked');
  let badOverride = await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: reqId }, { tab: { id: 1 } });
  eq(badOverride.ok, false, 'locked 规则突破被拒');
  eq(badOverride.error, 'OVERRIDE_NOT_ALLOWED', '错误码 OVERRIDE_NOT_ALLOWED');

  // ── 2. 提前解锁仍然有效（locked 规则的唯一出口之一）────────────────
  let bad = await E.handleMessage({ type: 'ENGINE_UNLOCK', id: reqId, ruleId: 'r_lock', method: 'password', password: 'bad' }, { tab: { id: 1 } });
  eq(bad.ok, false, '错误密码失败');
  eq(bad.error, 'BAD_CREDENTIAL', '错误码');
  let good = await E.handleMessage({ type: 'ENGINE_UNLOCK', id: reqId, ruleId: 'r_lock', method: 'password', password: 'pw1234' }, { tab: { id: 1 } });
  eq(good.ok, true, '正确密码解锁');
  eq(good.view.decision, 'ALLOW', '解锁后放行');
  eq(good.view.rules[0].reason, 'EARLY_UNLOCK', '标记提前解锁');
  updateCalls = [];
  let opened = await E.handleMessage({ type: 'ENGINE_OPEN', id: reqId, reason: '解锁后原因' }, { tab: { id: 1 } });
  eq(opened.ok, true, '解锁后打开目标');
  eq(updateCalls[0].props.url, 'https://x.com/a', '导航回原 URL');
  let log = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 5 }, {});
  eq(log.log[0].type, 'final', '最后一条是终局日志');
  eq(log.log[0].outcome, 'OPENED_AFTER_UNLOCK', '解锁后的终态记为 OPENED_AFTER_UNLOCK');

  // ── 3. open 档：ENGINE_OVERRIDE 直接放行，原因空 ───────────────────
  const openRule = mkRule({
    id: 'r_open', name: '可突破', targets: [{ kind: 'domain', value: 'y.com' }],
    overrideConfig: { mode: 'open' },
  });
  store.local.blockRules = [openRule];
  delete store.local.engineOverrides;
  delete store.local.engineBypass;
  updateCalls = [];
  await E.handleNavigation(2, 'https://y.com/');
  const oid = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
  got = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: oid }, { tab: { id: 2 } });
  eq(got.view.decision, 'NORMAL_BLOCK', 'open 档也是拦截');
  eq(got.view.overrideAllowed, true, 'open 档允许突破');
  eq(got.view.overrideMode, 'open', 'overrideMode=open');
  eq(got.view.overrideRequireReason, false, 'open 档不要求原因');
  const override1 = await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: oid }, { tab: { id: 2 } });
  eq(override1.ok, true, 'open 档突破成功');
  eq(override1.view.overrideApplied, true, 'view.overrideApplied=true');
  eq(override1.view.mode, 'open', '无动作步骤 → 直接打开');
  let overrides = store.local.engineOverrides;
  eq(overrides.length, 1, 'engineOverrides 追加一条');
  eq(overrides[0].requestId, oid, '突破记录带 requestId');
  eq(overrides[0].target, 'y.com', '突破记录带 target');
  eq(overrides[0].targetUrl, 'https://y.com/', '突破记录带 targetUrl');
  eq(overrides[0].ruleIds, ['r_open'], '突破记录带 ruleIds');
  eq(overrides[0].ruleNames, ['可突破'], '突破记录带 ruleNames');
  eq(overrides[0].reason, '', 'open 档原因空');
  ok(isFinite(Number(overrides[0].at)) && Number(overrides[0].at) > 0, '突破记录带 at');
  let ovLog = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 10 }, {});
  const ovEvent = ovLog.log.filter(x => x.type === 'override_result')[0];
  ok(!!ovEvent, 'engineLog 有 override_result');
  eq(ovEvent && ovEvent.result, 'allowed', 'override_result.result=allowed');
  eq(ovEvent && ovEvent.reason, '', 'override_result 带 reason');
  updateCalls = [];
  let open1 = await E.handleMessage({ type: 'ENGINE_OPEN', id: oid }, { tab: { id: 2 } });
  eq(open1.ok, true, '突破后 OPEN 成功');
  eq(updateCalls[0].props.url, 'https://y.com/', '突破后导航回目标');
  log = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 5 }, {});
  eq(log.log[0].type, 'final', '终局日志');
  eq(log.log[0].outcome, 'OPENED_AFTER_OVERRIDE', '突破终态 OPENED_AFTER_OVERRIDE');
  const bypassList = store.local.engineBypass || [];
  const bypass = bypassList.filter(b => String(b.tabId) === '2')[0];
  ok(!!bypass && Number(bypass.until) > Date.now() + 29 * 60 * 1000, '突破后写入 30 分钟 bypass');

  // ── 4. reason 档：原因校验 + 动作页 + ENGINE_OPEN 带原因 ────────────
  const reasonRule = mkRule({
    id: 'r_reason', name: '要原因', targets: [{ kind: 'domain', value: 'n.com' }],
    overrideConfig: { mode: 'reason', reasonMinChars: 5 },
    actionConfig: { countdownSeconds: 2, countdownScope: 'before_open' },
  });
  store.local.blockRules = [reasonRule];
  delete store.local.engineBypass;
  updateCalls = [];
  await E.handleNavigation(3, 'https://n.com/a');
  const rid = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
  got = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: rid }, { tab: { id: 3 } });
  eq(got.view.overrideMode, 'reason', 'reason 档 overrideMode');
  eq(got.view.overrideRequireReason, true, 'reason 档要求原因');
  eq(got.view.overrideReasonMinChars, 5, 'reasonMinChars=5');
  let shortOv = await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: rid, reason: 'x' }, { tab: { id: 3 } });
  eq(shortOv.ok, false, '原因不足突破被拒');
  eq(shortOv.error, 'reasonTooShort', '错误码 reasonTooShort');
  eq(shortOv.minChars, 5, '返回 minChars');
  const override2 = await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: rid, reason: '我需要查资料' }, { tab: { id: 3 } });
  eq(override2.ok, true, '原因达标突破成功');
  eq(override2.view.overrideApplied, true, 'reason 档 overrideApplied');
  eq(override2.view.overrideMode, 'reason', '突破后档位仍是 reason');
  eq(override2.view.overrideRequireReason, true, '突破后仍要求原因');
  eq(override2.view.mode, 'actions', '有倒计时步骤 → 先走动作页');
  ok(Array.isArray(override2.actions && override2.actions.steps) && override2.actions.steps.length > 0, '突破返回动作步骤');
  updateCalls = [];
  let open2 = await E.handleMessage({ type: 'ENGINE_OPEN', id: rid, reason: '我需要查资料' }, { tab: { id: 3 } });
  eq(open2.ok, true, '动作走完后打开');
  const o2 = (store.local.engineOverrides || []).slice(-1)[0];
  eq(o2.reason, '我需要查资料', '突破记录带原因原文');
  log = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 5 }, {});
  eq(log.log[0].outcome, 'OPENED_AFTER_OVERRIDE', 'reason 档终态也是 OPENED_AFTER_OVERRIDE');
  eq(log.log[0].reason, '我需要查资料', '终局日志带原因');

  // ── 5. ENGINE_OVERRIDE_STATS 统计形状 ──────────────────────────────
  let stats = await E.handleMessage({ type: 'ENGINE_OVERRIDE_STATS' }, {});
  eq(stats.ok, true, '统计返回 ok');
  eq(stats.total, 2, '总突破次数');
  eq(stats.today, 2, '今日突破次数');
  eq(stats.byDay.length, 30, 'byDay 最近 30 天');
  eq(stats.byDay[stats.byDay.length - 1].count, 2, '今天落在 byDay 最后一天');
  const dayAsc = stats.byDay.every((d, i, arr) => i === 0 || arr[i - 1].date < d.date);
  ok(dayAsc, 'byDay 日期升序');
  ok(stats.topReasons.filter(r => r.reason === '（未填写）' && r.count === 1).length === 1, '空原因归「（未填写）」');
  ok(stats.topReasons.filter(r => r.reason === '我需要查资料' && r.count === 1).length === 1, '原因排行含填写的原因');
  const topCounts = stats.topReasons.map(r => r.count);
  ok(topCounts.every((c, i) => i === 0 || topCounts[i - 1] >= c), '原因排行按次数降序');
  const perOpen = stats.perRule.filter(r => r.ruleId === 'r_open')[0];
  const perReason = stats.perRule.filter(r => r.ruleId === 'r_reason')[0];
  eq(perOpen && perOpen.ruleName, '可突破', 'perRule 规则名');
  eq(perOpen && perOpen.count, 1, 'perRule 次数');
  eq(perReason && perReason.count, 1, 'perRule 第二条次数');
  ok(perOpen && isFinite(perOpen.lastAt), 'perRule 带 lastAt');
  eq(stats.recent.length, 2, 'recent 最近 20 条');
  eq(stats.recent[0].target, 'n.com', 'recent 降序（最新在前）');
  eq(stats.recent[0].ruleNames, ['要原因'], 'recent 带规则名');
  eq(stats.recent[1].reason, '', 'recent 空原因原样保留');

  // ── 6. 保存 / 删除 / 关闭保护：locked 要 token，locked 无密码放行编辑 ──
  store.local.blockRules = [lockedRule, lockedRule2, ghostLocked, openRule];
  delete store.local.engineAuth;
  let saveOpen = await E.handleMessage({
    type: 'ENGINE_RULE_SAVE',
    rule: { id: 'new_open', name: '新普通', targets: [{ kind: 'domain', value: 'z.com' }], overrideConfig: { mode: 'open' }, timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [] },
  }, {});
  eq(saveOpen.ok, true, 'open 档新规则直接保存');
  let saveLockedNoPw = await E.handleMessage({
    type: 'ENGINE_RULE_SAVE',
    rule: { name: '新不可突破', targets: [{ kind: 'domain', value: 'z.com' }], overrideConfig: { mode: 'locked' }, timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [] },
  }, {});
  eq(saveLockedNoPw.ok, false, 'locked 新规则无密码拒绝');
  eq(saveLockedNoPw.error, 'noPassword', '错误码 noPassword');
  let editLocked = await E.handleMessage({ type: 'ENGINE_RULE_SAVE', rule: Object.assign({}, lockedRule, { enabled: false }) }, {});
  eq(editLocked.ok, false, '关闭 locked 规则需认证');
  eq(editLocked.error, 'needsAuth', 'needsAuth');
  let auth = await E.handleMessage({ type: 'ENGINE_RULE_AUTH', ruleId: 'r_lock', password: 'pw1234' }, {});
  eq(auth.ok, true, '密码认证发 token');
  let crossDelete = await E.handleMessage({ type: 'ENGINE_RULE_DELETE', id: 'r_lock2', authToken: auth.token }, {});
  eq(crossDelete.ok, false, '别的规则的 token 不能删这条 locked 规则');
  eq(crossDelete.error, 'needsAuth', '跨规则 token 返回 needsAuth');
  editLocked = await E.handleMessage({ type: 'ENGINE_RULE_SAVE', rule: Object.assign({}, lockedRule, { enabled: false }), authToken: auth.token }, {});
  eq(editLocked.ok, true, '带 token 可改 locked 规则');
  let toggleNoAuth = await E.handleMessage({ type: 'ENGINE_RULE_TOGGLE', id: 'r_lock', enabled: false }, {});
  eq(toggleNoAuth.ok, false, '关闭 locked 规则需要 token');
  eq(toggleNoAuth.error, 'needsAuth', '关闭 locked 的 needsAuth');
  let toggleAuth = await E.handleMessage({ type: 'ENGINE_RULE_TOGGLE', id: 'r_lock', enabled: false, authToken: auth.token }, {});
  eq(toggleAuth.ok, true, '带 token 可关闭 locked 规则');
  let delNoAuth = await E.handleMessage({ type: 'ENGINE_RULE_DELETE', id: 'r_lock' }, {});
  eq(delNoAuth.ok, false, '删除 locked 规则仍需认证');
  let delAuth = await E.handleMessage({ type: 'ENGINE_RULE_DELETE', id: 'r_lock', authToken: auth.token }, {});
  eq(delAuth.ok, true, '带 token 可删除 locked 规则');

  // 迁移来的 locked 没有密码：不能把人锁死，允许编辑。
  const oldWarn = console.warn;
  console.warn = function () { };
  let ghostEdit = await E.handleMessage({
    type: 'ENGINE_RULE_SAVE',
    rule: Object.assign({}, ghostLocked, { name: '改名了', overrideConfig: { mode: 'open' } }),
  }, {});
  eq(ghostEdit.ok, true, '迁移来的 locked 无密码可以编辑');
  let ghostAgain = await E.handleMessage({
    type: 'ENGINE_RULE_SAVE',
    rule: Object.assign({}, ghostLocked, { overrideConfig: { mode: 'locked' } }),
  }, {});
  ok(ghostAgain.ok || ghostAgain.error === 'noPassword', '无密码 locked 保持 editable 或提示补密码');
  let ghostDelete = await E.handleMessage({ type: 'ENGINE_RULE_DELETE', id: 'r_ghost' }, {});
  eq(ghostDelete.ok, true, '迁移来的 locked 无密码可以删除（避免死锁）');
  console.warn = oldWarn;

  // ── 7. 当前生效 / 规则列表：没有 enforcement，改带 overrideMode ─────
  store.local.blockRules = [mkRule({
    id: 'r_act_open', name: '同时段可突破', targets: [{ kind: 'domain', value: 'z.com' }],
    overrideConfig: { mode: 'open' },
  }), mkRule({
    id: 'r_act_locked', name: '同时段不可突破', targets: [{ kind: 'domain', value: 'z.com' }],
  })];
  let active = await E.handleMessage({ type: 'ENGINE_ACTIVE' }, {});
  eq(active.ok, true, '当前生效面板');
  const zRows = (active.rows || []).filter(r => String(r.target).indexOf('z.com') >= 0);
  eq(zRows.length, 1, '同一对象合并成一行');
  eq(zRows[0].overrideMode, 'locked', '同状态多规则 locked 优先');
  eq(zRows[0].enforcement, undefined, '当前生效行不再有 enforcement');
  let list = await E.handleMessage({ type: 'ENGINE_RULES_LIST' }, {});
  eq(list.ok, true, '规则列表');
  eq(list.statuses.r_act_locked.overrideMode, 'locked', 'statuses 带 overrideMode');
  eq(list.rules[0].enforcement, undefined, '规则列表不再输出 enforcement');
  eq(list.rules[0].overrideConfig.mode === 'open' || list.rules[0].overrideConfig.mode === 'locked', true, '规则带 overrideConfig');

  // ── 8. allowList 对所有 BLOCK 生效（不再为 locked 留例外）──────────
  store.local.blockRules = [lockedRule2];
  store.local.allowList = ['w.com'];
  delete store.local.engineBypass;
  updateCalls = [];
  let exempt = await E.handleNavigation(4, 'https://w.com/a');
  eq(exempt, false, 'allowList 对 locked 规则也生效');
  eq(updateCalls.length, 0, 'allowList 命中不跳拦截页');
  store.local.allowList = [];
  updateCalls = [];
  let forced = await E.handleNavigation(4, 'https://w.com/a');
  eq(forced, true, '清空 allowList 后 locked 规则照拦');

  // ── 9. 心跳只处理真实拦截，不重放 ALLOW 的倒计时 / 原因 ─────────────
  const allowActions = mkRule({
    id: 'r_act', name: '放行前倒计时', targets: [{ kind: 'domain', value: 'act.com' }],
    overrideConfig: { mode: 'open' },
    timeModel: 'BLACKLIST', defaultState: 'ALLOW', segments: [],
    actionConfig: { countdownSeconds: 5, countdownScope: 'both' },
  });
  store.local.blockRules = [allowActions];
  store.local.engineBypass = [];
  Object.keys(tabs).forEach(function (k) { delete tabs[k]; });
  tabs[4] = { id: 4, url: 'https://act.com/x' };
  updateCalls = [];
  await E.enforceOpenTabs();
  eq(updateCalls.length, 0, '心跳不把 ALLOW + 动作的标签页再次拉到动作页');
  const blockAlways = mkRule({
    id: 'r_blk', name: '全拦', targets: [{ kind: 'domain', value: 'blk.com' }],
    overrideConfig: { mode: 'open' },
    timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
  });
  store.local.blockRules = [blockAlways];
  tabs[5] = { id: 5, url: 'https://blk.com/x' };
  updateCalls = [];
  await E.enforceOpenTabs();
  eq(updateCalls.length, 1, '心跳把仍在拦截的标签页跳到拦截页');

  // ── 10. 规则一变，旧的突破 / 打开 bypass 立即作废 ──────────────────
  store.local.blockRules = [reasonRule];
  delete store.local.engineBypass;
  updateCalls = [];
  await E.handleNavigation(8, 'https://n.com/b');
  const bid = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
  await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: bid, reason: '够长的原因' }, { tab: { id: 8 } });
  await E.handleMessage({ type: 'ENGINE_OPEN', id: bid, reason: '够长的原因' }, { tab: { id: 8 } });
  // 初始跳转会设置 2s 的 _navigating 防抖；等它过期再验证 bypass 本身。
  await new Promise(function (r) { setTimeout(r, 2200); });
  updateCalls = [];
  const bypassed = await E.handleNavigation(8, 'https://n.com/b');
  eq(bypassed, false, '突破后的 30 分钟 bypass 生效');
  await E.handleMessage({ type: 'ENGINE_RULE_SAVE', rule: Object.assign({}, store.local.blockRules[0], { name: '改个名' }) }, {});
  updateCalls = [];
  const reblocked = await E.handleNavigation(8, 'https://n.com/b');
  eq(reblocked, true, '规则变更后 bypass 清空，重新拦截');

  // ── 11. 全局豁免：SSO / 自由时间（对 locked 也放行）─────────────────
  store.local.blockRules = [lockedRule2];
  store.local.allowList = [];
  delete store.local.engineBypass;
  globalThis.SSO_EXCLUSIONS = ['accounts.youtube.com'];
  updateCalls = [];
  exempt = await E.handleNavigation(16, 'https://accounts.youtube.com/signin');
  eq(exempt, false, 'SSO 登录域对 locked 规则也豁免');
  globalThis.SSO_EXCLUSIONS = ['w.com'];
  updateCalls = [];
  exempt = await E.handleNavigation(16, 'https://w.com/a');
  eq(exempt, false, 'SSO 名单命中也豁免');
  store.sync.settings = { freeTimeHours: [{ start: '00:00', end: '23:59', days: null }] };
  updateCalls = [];
  exempt = await E.handleNavigation(17, 'https://w.com/a');
  eq(exempt, false, '自由时间内引擎放行');
  store.sync.settings = {};
  delete globalThis.SSO_EXCLUSIONS;
  store.local.allowList = [];

  // ── 12. 时钟回拨跨 SW 重启：落盘基线 + fail-closed + 突破被拒 ───────
  const clockRule = mkRule({
    id: 'r_clock', name: '时钟测试', targets: [{ kind: 'domain', value: 'clock.com' }],
    overrideConfig: { mode: 'open' },
  });
  store.local.blockRules = [clockRule];
  store.local.engineClock = { lastWall: Date.now() + 60 * 60 * 1000 };
  delete store.local.engineUnlockUsage;
  delete store.local.engineBypass;
  E.reloadClockSeed();
  updateCalls = [];
  await E.handleNavigation(13, 'https://clock.com/');
  const cid = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
  got = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: cid }, { tab: { id: 13 } });
  eq(got.view.decision, 'TIME_ANOMALY', '落盘基线发现回拨 → TIME_ANOMALY');
  eq(got.view.overrideAllowed, false, '时间异常页不提供突破');
  eq(got.view.overrideMode, 'locked', '时间异常 overrideMode=locked');
  eq(got.view.unlock.methods.length, 0, '时间异常页不提供提前解锁');
  let clockOverride = await E.handleMessage({ type: 'ENGINE_OVERRIDE', id: cid }, { tab: { id: 13 } });
  eq(clockOverride.ok, false, '时间异常时拒绝突破');
  eq(clockOverride.error, 'OVERRIDE_NOT_ALLOWED', '时间异常突破错误码');
  let clockUnlock = await E.handleMessage({ type: 'ENGINE_UNLOCK', id: cid, ruleId: 'r_clock', method: 'password', password: 'pw1234' }, { tab: { id: 13 } });
  eq(clockUnlock.ok, false, '时间异常时拒绝解锁');
  eq(clockUnlock.error, 'TIME_ANOMALY', '错误码 TIME_ANOMALY');
  ok(!store.local.engineUnlockUsage || !store.local.engineUnlockUsage.r_clock, '时间异常解锁不消耗次数');
  let clockOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: cid }, { tab: { id: 13 } });
  eq(clockOpen.ok, false, '时间异常时 OPEN 一律拒绝');
  store.local.engineClock = { lastWall: Date.now() };
  E.reloadClockSeed();

  // ── 13. 旧规则迁移：新形状，不再写 enforcement ─────────────────────
  store.local.blockRules = [{ id: 'legacy1', domain: 'legacy.example', instantBlock: true, schedules: [], activeDays: null }];
  await E.migrateLegacyRules();
  const migrated = store.local.blockRules[0];
  eq(migrated.enforcement, undefined, '迁移后不再有 enforcement 键');
  eq(migrated.overrideConfig.mode, 'open', '旧普通规则默认 open');
  eq(migrated.timeModel, 'BLACKLIST', '旧规则迁移为 BLACKLIST');
  eq(migrated.defaultState, 'BLOCK', 'instantBlock 迁移为默认 BLOCK');
  eq(migrated.targets[0].value, 'legacy.example', 'domain 迁移为 target');
  ok(migrated.actionConfig && migrated.actionConfig.skipNormalBlock === undefined, '迁移后 actionConfig 不再有 skipNormalBlock');
  ok(!migrated.protectionConfig || migrated.protectionConfig.blockPage === undefined, '迁移后 protectionConfig 不再有 blockPage');
  eq(M.isEngineV2Rule(migrated), true, '迁移后走新引擎');
  updateCalls = [];
  await E.handleNavigation(10, 'https://legacy.example/');
  eq(updateCalls.length, 1, '迁移后旧站点由新引擎拦截');

  // 旧 ENFORCED → locked，并删除 enforcement。
  store.local.blockRules = [{
    id: 'legacy_enf', name: '旧强制', targets: [{ kind: 'domain', value: 'old.example' }],
    enforcement: 'ENFORCED', timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1, password: pw },
  }];
  await E.migrateLegacyRules();
  const oldEnf = store.local.blockRules[0];
  eq(oldEnf.enforcement, undefined, '旧 ENFORCED 迁移后删除 enforcement');
  eq(oldEnf.overrideConfig.mode, 'locked', '旧 ENFORCED → locked');
  eq(M.isEngineV2Rule(oldEnf), true, '迁移后仍是 v2');

  // 旧 skipNormalBlock.allowed=false → locked；requireReason → reason。
  store.local.blockRules = [{
    id: 'legacy_noskip', name: '旧不可跳过', targets: [{ kind: 'domain', value: 'noskip.example' }],
    enforcement: 'NORMAL', timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
    actionConfig: { countdownSeconds: 0, skipNormalBlock: { allowed: false, continueToActions: true } },
  }, {
    id: 'legacy_reason', name: '旧要原因', targets: [{ kind: 'domain', value: 'reason.example' }],
    enforcement: 'NORMAL', timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
    actionConfig: { requireReason: true, reasonMinChars: 3, skipNormalBlock: { allowed: true } },
  }];
  await E.migrateLegacyRules();
  const byId = (id) => store.local.blockRules.filter(r => r.id === id)[0];
  eq(byId('legacy_noskip').overrideConfig.mode, 'locked', 'skip.allowed=false → locked');
  ok(byId('legacy_noskip').actionConfig.skipNormalBlock === undefined, '迁移后旧 skip 键删除');
  eq(byId('legacy_reason').overrideConfig.mode, 'reason', 'requireReason → reason');
  eq(byId('legacy_reason').overrideConfig.reasonMinChars, 3, '旧 reasonMinChars 迁到 overrideConfig');
  ok(byId('legacy_reason').actionConfig.requireReason === undefined, '迁移后旧 requireReason 删除');

  // 迁移幂等：再跑一遍不改写。
  const beforeJson = JSON.stringify(store.local.blockRules);
  await E.migrateLegacyRules();
  eq(JSON.stringify(store.local.blockRules), beforeJson, '迁移幂等');

  // 旧 UI 的暂停规则迁移后必须保持「不执行」，不能借迁移复活。
  store.local.blockRules = [{ id: 'legacy2', domain: 'paused.example', instantBlock: true, paused: true, schedules: [], activeDays: null }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules[0].enabled, false, '迁移后 paused 规则保持关闭');
  updateCalls = [];
  await E.handleNavigation(11, 'https://paused.example/');
  eq(updateCalls.length, 0, '暂停的旧规则迁移后不拦截');

  // 旧 activeDays 用 0=周日，迁移必须映射成 ISO 7，否则周日的段变成 days=[] 永不命中。
  store.local.blockRules = [{
    id: 'legacy3', domain: 'sunday.example', schedules: [{ start: '09:00', end: '10:00' }],
    activeDays: [0, 1], scheduleEnabled: true,
  }];
  await E.migrateLegacyRules();
  eq(JSON.stringify(store.local.blockRules[0].segments[0].days), JSON.stringify([1, 7]),
    '旧 activeDays 0(周日) 迁移为 ISO 7');
  store.local.blockRules = [{
    id: 'legacy4', domain: 'weekday.example', schedules: [{ start: '09:00', end: '10:00' }],
    activeDays: [], scheduleEnabled: true,
  }];
  await E.migrateLegacyRules();
  eq(JSON.stringify(store.local.blockRules[0].segments[0].days), JSON.stringify([]),
    '旧 activeDays=[] 仍表示永不生效');

  // 旧临时屏蔽 expiresAt：过期 → 停用且不再用 expiresAt 藏规则；未过期 → 映射成 effectiveTo。
  store.local.blockRules = [{
    id: 'legacy5', domain: 'temp.example', instantBlock: true, expiresAt: Date.now() - 1000,
  }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules[0].enabled, false, '过期临时规则迁移后停用');
  eq(store.local.blockRules[0].expiresAt, null, '过期临时规则不再保留 expiresAt');
  store.local.blockRules = [{
    id: 'legacy6', domain: 'temp2.example', instantBlock: true, expiresAt: Date.now() + 86400000,
  }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules[0].expiresAt, null, '未过期临时规则也清掉 expiresAt（改走 effectiveTo）');
  ok(!!store.local.blockRules[0].effectiveTo, '未过期临时规则迁移出 effectiveTo');

  // ── 13b. 旧配额字段 → v2 锁定类型（P0-1）────────────────────────────
  // 旧弹窗写 timeLimitEnabled / dailyLimitSecs；迁移必须变成真正会执行的 LIMIT。
  store.local.blockRules = [{
    id: 'legacy_limit', domain: 'limit.example', schedules: [], activeDays: null,
    instantBlock: false, timeLimitEnabled: true, dailyLimitSecs: 900,
  }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules.length, 1, '单个限时旧规则 → 一条 v2 规则');
  const legacyLimit = store.local.blockRules[0];
  eq(legacyLimit.lockType, 'LIMIT', 'timeLimitEnabled → LIMIT');
  eq(legacyLimit.limit.dailyMins, 15, 'dailyLimitSecs=900 → dailyMins=15');
  ok(!('timeLimitEnabled' in legacyLimit), '迁移后不再保留 timeLimitEnabled');
  ok(!('dailyLimitSecs' in legacyLimit), '迁移后不再保留 dailyLimitSecs');
  updateCalls = [];
  store.local.engineLimitUsage = {};
  await E.handleNavigation(19, 'https://limit.example/a');
  eq(updateCalls.length, 0, '15 分钟额度内正常放行（不再永远放行 / 也不再乱拦）');
  store.local.engineLimitUsage = { legacy_limit: { date: M.localDateKey(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone), secs: 15 * 60 } };
  await E.handleNavigation(19, 'https://limit.example/b');
  eq(updateCalls.length, 1, '额度用尽后由 v2 LIMIT 真实拦截');
  ok(String(updateCalls[0].props.url).indexOf('blocked/index.html?r=engine') > 0, '拦截走统一引擎页');
  delete store.local.engineLimitUsage;

  // 番茄钟：sessionLimitSecs=300 + sessionCooldownSecs=600 → 周期 15 / 可用 5。
  store.local.blockRules = [{
    id: 'legacy_pomo', domain: 'pomo.example', schedules: [], activeDays: null,
    sessionLimitEnabled: true, sessionLimitSecs: 300, sessionCooldownSecs: 600,
  }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules[0].lockType, 'POMODORO', 'sessionLimitEnabled → POMODORO');
  eq(store.local.blockRules[0].pomodoro.periodMins, 15, '番茄钟周期 15 分钟');
  eq(store.local.blockRules[0].pomodoro.allowMins, 5, '番茄钟可用 5 分钟');
  ok(!('sessionLimitEnabled' in store.local.blockRules[0]), '迁移后不保留 sessionLimitEnabled');

  // 冷却：cooldownEnabled + cooldownTimer + cooldownEscalate → GATE。
  store.local.blockRules = [{
    id: 'legacy_gate', domain: 'gate.example', schedules: [], activeDays: null,
    cooldownEnabled: true, cooldownTimer: 15, cooldownFrequency: 'everyVisit', cooldownEscalate: true,
  }];
  await E.migrateLegacyRules();
  const legacyGate = store.local.blockRules[0];
  eq(legacyGate.lockType, 'GATE', 'cooldownEnabled → GATE');
  eq(legacyGate.gate.seconds, 15, 'cooldownTimer → gate.seconds');
  eq(legacyGate.gate.incrementSeconds, 5, 'cooldownEscalate → 每次 +5 秒');
  eq(legacyGate.gate.reopen, 'every', 'everyVisit → reopen=every');
  ok(!('cooldownEnabled' in legacyGate), '迁移后不保留 cooldownEnabled');
  store.local.blockRules = [{
    id: 'legacy_gate2', domain: 'gate2.example', cooldownEnabled: true,
    cooldownTimer: 20, cooldownFrequency: 'oncePerDay',
  }];
  await E.migrateLegacyRules();
  eq(store.local.blockRules[0].gate.reopen, 'once', 'oncePerDay → reopen=once');

  // hopGuard：v2 没有等价语义 → 丢弃 + engineLog legacy_dropped，不伪造锁定类型。
  store.local.blockRules = [{
    id: 'legacy_hop', domain: 'hop.example', schedules: [], activeDays: null,
    hopGuardEnabled: true, hopGuardVisits: 5, hopGuardWindowMins: 10, hopGuardBlockMins: 10,
  }];
  await E.migrateLegacyRules();
  const legacyHop = store.local.blockRules[0];
  eq(store.local.blockRules.length, 1, 'hopGuard 规则仍然保留（不生成空规则，也不丢弃整条规则）');
  eq(legacyHop.lockType, '', 'hopGuard 不伪造 lockType');
  ok(!('hopGuardEnabled' in legacyHop), '迁移后不保留 hopGuardEnabled');
  ok(!('hopGuardVisits' in legacyHop), '迁移后不保留 hopGuardVisits');
  const droppedLog = (store.local.engineLog || []).filter(x => x && x.type === 'legacy_dropped' && x.field === 'hopGuard');
  ok(droppedLog.length > 0, 'engineLog 记录 legacy_dropped');

  // 多特性：时段 > 限时 > 番茄钟 > 闸门 + instantBlock，拆成多条且每类语义都在。
  store.local.blockRules = [{
    id: 'legacy_multi', name: '旧综合规则', domain: 'multi.example',
    instantBlock: true,
    scheduleEnabled: true, schedules: [{ start: '09:00', end: '10:00' }], activeDays: [1],
    timeLimitEnabled: true, dailyLimitSecs: 1800,
    sessionLimitEnabled: true, sessionLimitSecs: 600, sessionCooldownSecs: 900,
    cooldownEnabled: true, cooldownTimer: 10, cooldownFrequency: 'oncePerDay',
    hopGuardEnabled: true,
  }];
  await E.migrateLegacyRules();
  const multi = store.local.blockRules;
  eq(multi.length, 5, '多特性拆成 5 条（时段 / 限时 / 番茄钟 / 闸门 / 永久）');
  const mById = (suffix) => multi.filter(r => String(r.id) === 'legacy_multi__' + suffix)[0];
  const mSched = mById('schedule'), mLimit = mById('limit'), mPomo = mById('pomodoro');
  const mGate = mById('gate'), mAlways = mById('always');
  ok(!!mSched && !!mLimit && !!mPomo && !!mGate && !!mAlways, '拆分 id 带语义后缀');
  eq(mSched.lockType, 'SCHEDULE', '拆分保留时段');
  eq(mSched.segments[0].start, '09:00', '时段开始 09:00');
  eq(JSON.stringify(mSched.segments[0].days), '[1]', '时段星期从 activeDays 迁移');
  eq(mLimit.lockType, 'LIMIT', '拆分保留限时');
  eq(mLimit.limit.dailyMins, 30, '限时 1800 秒 → 30 分钟');
  eq(mPomo.lockType, 'POMODORO', '拆分保留番茄钟');
  eq(mPomo.pomodoro.periodMins, 25, '(600+900)/60 → 周期 25');
  eq(mPomo.pomodoro.allowMins, 10, '600/60 → 可用 10');
  eq(mGate.lockType, 'GATE', '拆分保留闸门');
  eq(mGate.gate.seconds, 10, '闸门 10 秒');
  eq(mGate.gate.reopen, 'once', 'oncePerDay → once');
  eq(mAlways.defaultState, 'BLOCK', 'instantBlock 拆出永久拦截规则');
  eq(mAlways.lockType, '', '永久拦截不用 lockType');
  ok(multi.every(r => Array.isArray(r.targets) && r.targets.length === 1 && r.targets[0].value === 'multi.example'),
    '拆分后每条都有同一个 target');
  ok(multi.every(r => !('timeLimitEnabled' in r) && !('cooldownEnabled' in r) && !('hopGuardEnabled' in r)),
    '拆分后每条都不带旧配额字段');
  ok(multi.every(r => String(r.name).indexOf('旧综合规则') === 0), '拆分后保留原规则名前缀');

  // 幂等：再跑一遍不再拆分、不改写。
  const multiJson = JSON.stringify(store.local.blockRules);
  await E.migrateLegacyRules();
  eq(JSON.stringify(store.local.blockRules), multiJson, '配额规则迁移幂等（不重复拆分）');

  // categoryRules 迁移复用同一个构造器：分类字段要保留，配额语义不变。
  const catBuilt = E.buildLegacyV2Rules({
    id: 'cat_demo', category: 'distraction', name: '分类规则', domain: 'cat.example',
    instantBlock: false, timeLimitEnabled: true, dailyLimitSecs: 600, schedules: [], activeDays: null,
  }, Date.now());
  eq(catBuilt.rules.length, 1, 'categoryRule 只展开出一条 v2 规则');
  eq(catBuilt.rules[0].limit.dailyMins, 10, 'categoryRule 限时映射 600 秒 → 10 分钟');
  eq(catBuilt.rules[0].category, 'distraction', 'categoryRule 的分类字段保留');
  eq(catBuilt.rules[0].targets[0].value, 'cat.example', 'categoryRule 展开后的域名成为 target');

  // ═══════════════════════════════════════════════════════════════════════
  // 阶段 2：限时锁 / 闸门 / 立即锁定 / 运行态
  // ═══════════════════════════════════════════════════════════════════════
  const todayKey = () => M.localDateKey(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const reqIdOf = (call) => decodeURIComponent(String(call.props.url).split('req=')[1]);
  const lastRequestId = async () => {
    const got = updateCalls[updateCalls.length - 1];
    return reqIdOf(got);
  };
  const clearTabs = () => { Object.keys(tabs).forEach(function (k) { delete tabs[k]; }); };

  // ── 14. 限时锁：usage 累计 / 跨日归零 / 触顶日志防重 / 心跳拉走标签 ──
  const limitBase = mkRule({
    id: 'r_limit', name: '每日 2 分钟', targets: [{ kind: 'domain', value: 'lim.com' }],
    overrideConfig: { mode: 'open' },
  });
  const limitRule = Object.assign({}, limitBase, {
    lockType: 'LIMIT', limit: { dailyMins: 2 }, segments: [], timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  });
  const otherLimitRule = Object.assign({}, limitBase, {
    id: 'r_limit_other', name: '另一个限时', targets: [{ kind: 'domain', value: 'lim.com' }],
    lockType: 'LIMIT', limit: { dailyMins: 10 }, segments: [], timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  });
  const plainRule = mkRule({
    id: 'r_plain_lim', name: '普通规则', targets: [{ kind: 'domain', value: 'lim.com' }],
    overrideConfig: { mode: 'open' }, timeModel: 'BLACKLIST', defaultState: 'ALLOW', segments: [],
  });
  store.local.blockRules = [limitRule, otherLimitRule, plainRule];
  delete store.local.engineLimitUsage;
  delete store.local.engineBypass;
  delete store.local.engineLog;
  clearTabs();
  tabs[20] = { id: 20, url: 'https://lim.com/a' };
  updateCalls = [];
  const navUnder = await E.handleNavigation(18, 'https://lim.com/a');
  eq(navUnder, false, '限时锁未超额时导航放行');
  const note1 = await E.noteUsage('lim.com', 60);
  eq(note1.ok, true, 'noteUsage 返回 ok');
  eq(store.local.engineLimitUsage.r_limit.secs, 60, '用量累计 60 秒');
  eq(store.local.engineLimitUsage.r_limit.date, todayKey(), '用量按本地日记录');
  eq(store.local.engineLimitUsage.r_limit_other.secs, 60, '同域名多条 LIMIT 规则都累计');
  eq(store.local.engineLimitUsage.r_plain_lim, undefined, '非 LIMIT 规则不累计');
  await E.noteUsage('other.com', 60);
  eq(store.local.engineLimitUsage.r_limit.secs, 60, '非命中域名不累计');
  let ctxLim = await E.loadContext();
  let dUnder = E.evaluateTarget({ kind: 'domain', value: 'lim.com' }, ctxLim);
  eq(dUnder.decision, 'ALLOW', '未到额度放行');
  eq(dUnder.matched.filter(x => x.ruleId === 'r_limit')[0].reason, 'UNDER_LIMIT', 'reason UNDER_LIMIT');
  let listLim = await E.handleMessage({ type: 'ENGINE_RULES_LIST' }, {});
  eq(listLim.runtime.r_limit.limitSecs, 60, 'RULES_LIST runtime.limitSecs');
  eq(listLim.runtime.r_limit.limitDate, todayKey(), 'RULES_LIST runtime.limitDate 为今天');
  eq(listLim.runtime.r_limit.gateOpens, 0, '非闸门规则 gateOpens=0');
  eq(listLim.runtime.r_limit.timedUntil, 0, '非 TIMED 规则 timedUntil=0');

  // 刚好到额度（== dailyMins*60）就算用完：只记一次 limit_reached，并把开着的标签页拉走。
  updateCalls = [];
  const note2 = await E.noteUsage('lim.com', 60);
  eq(note2.ok, true, '第二次累计');
  eq(store.local.engineLimitUsage.r_limit.secs, 120, '累计正好到额度 120 秒');
  eq(JSON.stringify(note2.reached), JSON.stringify(['r_limit']), '刚好到额度即触发（>=）');
  eq(updateCalls.length, 1, '触顶后把开着的标签页拉去拦截页');
  let logLimit = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 50 }, {});
  const reachedEvents = logLimit.log.filter(x => x.type === 'limit_reached');
  eq(reachedEvents.length, 1, 'engineLog 有 limit_reached');
  eq(reachedEvents[0].ruleId, 'r_limit', 'limit_reached 带 ruleId');
  eq(reachedEvents[0].secs, 120, 'limit_reached 带累计秒');
  eq(store.local.engineLimitUsage.r_limit.notifiedDate, todayKey(), 'notifiedDate 防重');
  const note3 = await E.noteUsage('lim.com', 10);
  eq(note3.reached.length, 0, '同一天不再重复记 limit_reached');
  eq(store.local.engineLimitUsage.r_limit.secs, 130, '触顶后继续累计秒数');
  logLimit = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 50 }, {});
  eq(logLimit.log.filter(x => x.type === 'limit_reached').length, 1, 'limit_reached 仍只有一条');
  eq((await E.noteUsage('', 10)).error, 'invalid', '空域名不累计');
  eq((await E.noteUsage('lim.com', 0)).error, 'invalid', '0 秒不累计');
  let ctxOver = await E.loadContext();
  let dOver = E.evaluateTarget({ kind: 'domain', value: 'lim.com' }, ctxOver);
  eq(dOver.decision, 'NORMAL_BLOCK', '额度用完拦截');
  eq(dOver.matched.filter(x => x.ruleId === 'r_limit')[0].reason, 'LIMIT', 'reason LIMIT');
  const nextMidnight = M.epochForLocalDateStart(M.addDaysKey(todayKey(), 1),
    Intl.DateTimeFormat().resolvedOptions().timeZone);
  eq(dOver.blockPage.naturalUnlockAt, nextMidnight, '限时锁自然解锁到次日 00:00');
  let earlyLimitOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: await lastRequestId() }, { tab: { id: 20 } });
  eq(earlyLimitOpen.ok, false, '限时锁页无突破时不能直接 OPEN');

  // 外部写入运行态 → loadContext 刷新缓存后立刻按新额度过判（不等 SW 重启）。
  store.local.engineLimitUsage.r_limit = { date: todayKey(), secs: 0 };
  const ctxReset = await E.loadContext();
  eq(E.evaluateTarget({ kind: 'domain', value: 'lim.com' }, ctxReset).decision, 'ALLOW', 'loadContext 刷新 _runtime 缓存');

  // 跨日归零：昨天的用量不带到今天。
  store.local.engineLimitUsage.r_limit = { date: '2020-01-01', secs: 99999 };
  const noteNext = await E.noteUsage('lim.com', 10);
  eq(store.local.engineLimitUsage.r_limit.date, todayKey(), '跨日重置 date');
  eq(store.local.engineLimitUsage.r_limit.secs, 10, '跨日用量从 0 重新累计');
  ok(noteNext.reached.length === 0, '跨日后不沿用昨天触顶状态');
  const ctxNext = await E.loadContext();
  eq(E.evaluateTarget({ kind: 'domain', value: 'lim.com' }, ctxNext).decision, 'ALLOW', '跨日后重新放行');

  // ── 15. 闸门：当天次数 / 秒数递增 / endsAt 固定 / 未到点 OPEN 被拒 ──
  const gateRule = mkRule({
    id: 'r_gate', name: '闸门', targets: [{ kind: 'domain', value: 'gate.com' }],
    overrideConfig: { mode: 'open' },
  });
  const gateRaw = Object.assign({}, gateRule, {
    lockType: 'GATE', gate: { seconds: 5, incrementSeconds: 2, showDigits: true },
    segments: [], timeModel: 'BLACKLIST', defaultState: 'BLOCK',
    unlockConfig: { enabled: false, methods: [] },
  });
  store.local.blockRules = [gateRaw];
  delete store.local.engineGateOpens;
  delete store.local.engineBypass;
  clearTabs();
  updateCalls = [];
  const navGate1 = await E.handleNavigation(21, 'https://gate.com/a');
  eq(navGate1, true, '闸门页接管首次导航');
  const gid1 = await lastRequestId();
  let gv1 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: gid1 }, { tab: { id: 21 } });
  ok(!!gv1.view.gate, 'view 透传 gate');
  eq(gv1.view.gate.seconds, 5, '第一次打开等 5 秒');
  eq(gv1.view.gate.showDigits, true, 'showDigits 透传');
  eq(gv1.view.gate.ruleIds, ['r_gate'], 'gate.ruleIds 带命中规则');
  eq(gv1.view.overrideAllowed, false, '闸门页不提供突破');
  eq(gv1.view.decision, 'NORMAL_BLOCK', '闸门仍是普通拦截'); 
  eq(store.local.engineGateOpens['r_gate|gate.com'].count, 1, '当天打开次数 +1');
  eq(store.local.engineGateOpens['r_gate|gate.com'].date, todayKey(), '打开次数按本地日记录');
  const gateEndsAt = gv1.view.gate.endsAt;
  ok(gv1.view.gate.endsAt - gv1.view.now > 4000 && gv1.view.gate.endsAt - gv1.view.now <= 5000, 'endsAt = now + 5 秒');
  let gv1b = await E.handleMessage({ type: 'ENGINE_REQUEST_STATUS', id: gid1 }, { tab: { id: 21 } });
  eq(gv1b.view.gate.endsAt, gateEndsAt, '轮询重算不会把 endsAt 往后推');
  const earlyGateOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: gid1 }, { tab: { id: 21 } });
  eq(earlyGateOpen.ok, false, '未到点 OPEN 被拒');
  eq(earlyGateOpen.error, 'gateNotFinished', '错误码 gateNotFinished');
  eq(earlyGateOpen.retryAt, gateEndsAt, '被拒时返回 retryAt');

  // 第二次真实打开：当天第 2 次 → 等 5 + 2 秒。
  updateCalls = [];
  await E.handleNavigation(22, 'https://gate.com/b');
  const gid2 = await lastRequestId();
  let gv2 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: gid2 }, { tab: { id: 22 } });
  eq(gv2.view.gate.seconds, 7, '第二次打开等 7 秒（每次 +2 秒）');
  eq(store.local.engineGateOpens['r_gate|gate.com'].count, 2, '当天次数累计 2');
  let listGate = await E.handleMessage({ type: 'ENGINE_RULES_LIST' }, {});
  eq(listGate.runtime.r_gate.gateOpens, 2, 'RULES_LIST runtime.gateOpens');
  eq(listGate.runtime.r_gate.gateDate, todayKey(), 'RULES_LIST runtime.gateDate 为今天');

  // 到点后把存储里的 endsAt 改成过去（模拟等满），OPEN 必须成功并写 60 秒 bypass。
  store.session.engineRequests[gid2].view.gate.endsAt = Date.now() - 1;
  updateCalls = [];
  const gateOpenLate = await E.handleMessage({ type: 'ENGINE_OPEN', id: gid2 }, { tab: { id: 22 } });
  eq(gateOpenLate.ok, true, '到点后 OPEN 成功');
  eq(updateCalls[0].props.url, 'https://gate.com/b', '打开原 URL');
  const gateBypass = (store.local.engineBypass || []).filter(b => String(b.tabId) === '22')[0];
  ok(!!gateBypass, '闸门打开写 bypass');
  ok(gateBypass && Number(gateBypass.until) - Date.now() <= 60000 && Number(gateBypass.until) - Date.now() > 50000,
    '闸门 bypass 是 60 秒');
  let logGate = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 10 }, {});
  eq(logGate.log[0].type, 'final', '闸门打开也记终局日志');
  eq(logGate.log[0].outcome, 'OPENED', '闸门终态 OPENED');

  // 跨日：昨天的打开次数归零，回到第 1 次（等 5 秒，不是 5+2*n）。
  store.local.blockRules = [gateRaw];
  store.local.engineGateOpens = { 'r_gate|gate.com': { date: '2020-01-01', count: 9 } };
  updateCalls = [];
  await E.handleNavigation(26, 'https://gate.com/c');
  const gid3 = await lastRequestId();
  let gvCross = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: gid3 }, { tab: { id: 26 } });
  eq(gvCross.view.gate.seconds, 5, '跨日后闸门次数归零（第 1 次等 5 秒）');
  eq(store.local.engineGateOpens['r_gate|gate.com'].count, 1, '跨日后当天次数从 1 重新开始');
  eq(store.local.engineGateOpens['r_gate|gate.com'].date, todayKey(), '跨日后 date 更新为今天');

  // ── 15b. 闸门按站点分桶：同一条规则盖多个网站，次数不互相叠加 ────────
  const multiGate = Object.assign({}, gateRaw, {
    id: 'r_gate_multi', name: '多站闸门',
    targets: [{ kind: 'domain', value: 'baidu.com' }, { kind: 'domain', value: 'bilibili.com' }],
  });
  store.local.blockRules = [multiGate];
  delete store.local.engineGateOpens;
  delete store.local.engineBypass;
  delete store.local.engineGatePasses;
  delete store.session.engineGateSessions;
  clearTabs();
  updateCalls = [];
  await E.handleNavigation(51, 'https://baidu.com/');
  const multiBid = await lastRequestId();
  const multiBv = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: multiBid }, { tab: { id: 51 } });
  eq(multiBv.view.gate.seconds, 5, '百度第 1 次等 5 秒');
  eq(store.local.engineGateOpens['r_gate_multi|baidu.com'].count, 1, '百度单独计 1 次');
  updateCalls = [];
  await E.handleNavigation(52, 'https://www.bilibili.com/');
  const multiVid = await lastRequestId();
  const multiBv2 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: multiVid }, { tab: { id: 52 } });
  eq(multiBv2.view.gate.seconds, 5, '哔哩哔哩第 1 次也是 5 秒（不吃百度的次数）');
  eq(store.local.engineGateOpens['r_gate_multi|bilibili.com'].count, 1, '哔哩哔哩单独计 1 次');
  updateCalls = [];
  await E.handleNavigation(53, 'https://tieba.baidu.com/');
  const multiBid2 = await lastRequestId();
  const multiBv3 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: multiBid2 }, { tab: { id: 53 } });
  eq(multiBv3.view.gate.seconds, 7, '百度子域仍算百度：第 2 次等 7 秒');
  eq(store.local.engineGateOpens['r_gate_multi|baidu.com'].count, 2, '百度子域累计到百度桶');

  // ── 15c. 闸门 stay：没切出去不重新计时；切出去回来重新计时 ───────────
  const stayGate = Object.assign({}, gateRaw, {
    id: 'r_gate_stay', name: '停留闸门',
    gate: { seconds: 5, incrementSeconds: 2, showDigits: true, reopen: 'stay' },
  });
  store.local.blockRules = [stayGate];
  delete store.local.engineGateOpens;
  delete store.local.engineBypass;
  delete store.local.engineGatePasses;
  delete store.session.engineGateSessions;
  clearTabs();
  updateCalls = [];
  await E.handleNavigation(61, 'https://gate.com/');
  const staySid = await lastRequestId();
  const stayV1 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: staySid }, { tab: { id: 61 } });
  eq(!!stayV1.view.gate, true, 'stay：首次打开进闸门');
  eq(store.session.engineGateSessions, undefined, 'stay：等满之前没有会话');
  store.session.engineRequests[staySid].view.gate.endsAt = Date.now() - 1;
  const stayOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: staySid }, { tab: { id: 61 } });
  eq(stayOpen.ok, true, 'stay：等满后打开');
  eq(store.session.engineGateSessions.r_gate_stay.family, 'gate.com', 'stay：写下当前站点家族');
  eq(store.local.engineGateOpens['r_gate_stay|gate.com'].count, 1, 'stay：首次仍累计 1 次');
  updateCalls = [];
  const stayNav2 = await E.handleNavigation(62, 'https://gate.com/hot');
  eq(stayNav2, false, 'stay：没离开网站，新标签页不重新计时');
  eq(updateCalls.length, 0, 'stay：没被拉回闸门页');
  eq(store.local.engineGateOpens['r_gate_stay|gate.com'].count, 1, 'stay：免计时不累计次数');
  // 切到别的网站 → 会话清空 → 回来重新计时
  await E.handleNavigation(63, 'https://other.com/');
  eq(store.session.engineGateSessions.r_gate_stay, undefined, 'stay：切到别的网站清掉会话');
  updateCalls = [];
  const stayNav3 = await E.handleNavigation(64, 'https://gate.com/again');
  eq(stayNav3, true, 'stay：切出去回来重新进闸门');
  const staySid2 = await lastRequestId();
  const stayV2 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: staySid2 }, { tab: { id: 64 } });
  eq(stayV2.view.gate.seconds, 7, 'stay：回来第 2 次等 7 秒');

  // ── 15d. 闸门 once：每个网站每天只拦一次，之后直接打开 ───────────────
  const onceGate = Object.assign({}, gateRaw, {
    id: 'r_gate_once', name: '每天一次闸门',
    gate: { seconds: 5, incrementSeconds: 2, showDigits: true, reopen: 'once' },
  });
  store.local.blockRules = [onceGate];
  delete store.local.engineGateOpens;
  delete store.local.engineBypass;
  delete store.local.engineGatePasses;
  delete store.session.engineGateSessions;
  clearTabs();
  updateCalls = [];
  await E.handleNavigation(71, 'https://gate.com/');
  const onceSid = await lastRequestId();
  const onceV1 = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: onceSid }, { tab: { id: 71 } });
  eq(!!onceV1.view.gate, true, 'once：当天第一次进闸门');
  store.session.engineRequests[onceSid].view.gate.endsAt = Date.now() - 1;
  const onceOpen = await E.handleMessage({ type: 'ENGINE_OPEN', id: onceSid }, { tab: { id: 71 } });
  eq(onceOpen.ok, true, 'once：等满后打开');
  eq(store.local.engineGatePasses['r_gate_once|gate.com'].date, todayKey(), 'once：写下当天已拦标记');
  updateCalls = [];
  const onceNav2 = await E.handleNavigation(72, 'https://gate.com/next');
  eq(onceNav2, false, 'once：当天第二次直接打开');
  await E.handleNavigation(73, 'https://other.com/');
  updateCalls = [];
  const onceNav3 = await E.handleNavigation(74, 'https://gate.com/back');
  eq(onceNav3, false, 'once：切出去再回来，当天仍然直接打开');
  eq(updateCalls.length, 0, 'once：没有再拉去闸门页');
  const listOnce = await E.handleMessage({ type: 'ENGINE_RULES_LIST' }, {});
  eq(listOnce.runtime.r_gate_once.gatePassed, true, 'once：RULES_LIST 标记今天已拦过');

  // ── 16. 混合页面（闸门 + 真锁）：gate=null，不刷闸门次数 ─────────────
  const gateMix = Object.assign({}, gateRaw, {
    id: 'r_gate_mix', name: '闸门（混合）', targets: [{ kind: 'domain', value: 'mix.com' }],
  });
  const blockMix = mkRule({ id: 'r_blk_mix', name: '真锁', targets: [{ kind: 'domain', value: 'mix.com' }] });
  store.local.blockRules = [gateMix, blockMix];
  delete store.local.engineGateOpens;
  delete store.local.engineBypass;
  updateCalls = [];
  await E.handleNavigation(23, 'https://mix.com/a');
  const mixId = await lastRequestId();
  let mixView = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: mixId }, { tab: { id: 23 } });
  eq(mixView.view.gate, null, '混合页面没有闸门');
  eq(mixView.view.overrideAllowed, false, '真锁 locked 优先');
  eq(store.local.engineGateOpens, undefined, '混合页面不累计闸门次数');

  // ── 17. 心跳 / boundary 跳过纯闸门页：不刷次数、不反复拉标签 ─────────
  store.local.blockRules = [gateRaw];
  delete store.local.engineGateOpens;
  clearTabs();
  tabs[24] = { id: 24, url: 'https://gate.com/x' };
  updateCalls = [];
  await E.enforceOpenTabs();
  eq(updateCalls.length, 0, '心跳不把纯闸门标签页拉去拦截页');
  eq(store.local.engineGateOpens, undefined, '心跳不累计闸门打开次数');

  // ── 18. ENGINE_LOCK_NOW：TIMED 立即锁定 / 非 TIMED 拒绝 / runtime 返回 ──
  const timedBase = mkRule({
    id: 'r_timed', name: '每天锁 30 分钟', targets: [{ kind: 'domain', value: 'timed.com' }],
  });
  const timedRule = Object.assign({}, timedBase, {
    lockType: 'TIMED', timed: { scheduled: false, startAt: '22:00', durationMins: 30, days: null },
    segments: [], timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  });
  store.local.blockRules = [timedRule];
  delete store.local.engineTimedLocks;
  delete store.local.engineLog;
  delete store.local.engineBypass;
  let ctxBeforeTimed = await E.loadContext();
  eq(E.evaluateTarget({ kind: 'domain', value: 'timed.com' }, ctxBeforeTimed).decision, 'ALLOW',
    '未立即锁定前不拦（scheduled=false）');
  clearTabs();
  tabs[25] = { id: 25, url: 'https://timed.com/x' };
  updateCalls = [];
  const lockNow = await E.handleMessage({ type: 'ENGINE_LOCK_NOW', ruleId: 'r_timed' }, {});
  eq(lockNow.ok, true, '立即锁定成功');
  const lockNowAt = Date.now();
  ok(lockNow.until > lockNowAt + 29 * 60000 && lockNow.until <= lockNowAt + 31 * 60000,
    'until = now + durationMins*60000');
  eq(store.local.engineTimedLocks.r_timed.until, lockNow.until, 'engineTimedLocks.until 落库');
  ok(Number(store.local.engineTimedLocks.r_timed.startedAt) > 0, 'engineTimedLocks.startedAt 落库');
  eq(updateCalls.length, 1, '立即锁定把开着的标签页拉去拦截页');
  let lockLog = await E.handleMessage({ type: 'ENGINE_LOG_GET', limit: 10 }, {});
  const manualLock = lockLog.log.filter(x => x.type === 'manual_lock')[0];
  ok(!!manualLock, 'engineLog 有 manual_lock');
  eq(manualLock && manualLock.ruleId, 'r_timed', 'manual_lock 带 ruleId');
  eq(manualLock && manualLock.until, lockNow.until, 'manual_lock 带 until');
  let ctxTimed = await E.loadContext();
  let dTimed = E.evaluateTarget({ kind: 'domain', value: 'timed.com' }, ctxTimed);
  eq(dTimed.decision, 'NORMAL_BLOCK', '立即锁定后该站拦截');
  eq(dTimed.matched[0].reason, 'MANUAL_LOCK', 'reason MANUAL_LOCK');
  eq(dTimed.matched[0].naturalUnlockAt, lockNow.until, '自然解锁 = until');
  let listTimed = await E.handleMessage({ type: 'ENGINE_RULES_LIST' }, {});
  eq(listTimed.runtime.r_timed.timedUntil, lockNow.until, 'RULES_LIST runtime.timedUntil');
  const lockNowMissing = await E.handleMessage({ type: 'ENGINE_LOCK_NOW', ruleId: 'nope' }, {});
  eq(lockNowMissing.ok, false, '找不到规则被拒');
  eq(lockNowMissing.error, 'notFound', '错误码 notFound');
  store.local.blockRules = [gateRaw];
  const lockNowNotTimed = await E.handleMessage({ type: 'ENGINE_LOCK_NOW', ruleId: 'r_gate' }, {});
  eq(lockNowNotTimed.ok, false, '非 TIMED 规则不能立即锁定');
  eq(lockNowNotTimed.error, 'notTimed', '错误码 notTimed');
  const lockNowNoId = await E.handleMessage({ type: 'ENGINE_LOCK_NOW' }, {});
  eq(lockNowNoId.error, 'notFound', '缺 ruleId 返回 notFound');

  // ── 20. 阶段 2 五类锁定真实判定（窗口相对当前时刻构造，不依赖固定日期）──
  // 回归 2026-10-26：默认白名单 file:* 曾在 target 没有 file 时退回域名去比，
  // 等于把「本地文件默认放行」变成「所有网站默认放行」，五类锁定全部失效。
  function resetEngineStore() {
    ['blockRules', 'allowList', 'engineGrants', 'engineTimedLocks', 'engineLimitUsage',
      'engineGateOpens', 'engineBypass', 'engineLog', 'engineRuleStates'].forEach(k => delete store.local[k]);
    Object.keys(store.sync).forEach(k => delete store.sync[k]);
    Object.keys(store.session).forEach(k => delete store.session[k]);
  }
  function hhmmOf(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  const nowMs = Date.now();
  const typeBase = {
    name: '类型判定', enabled: true, overrideConfig: { mode: 'open' },
    targets: [{ kind: 'domain', value: 'locksite.com' }], exceptions: [],
    unlockConfig: { enabled: false, methods: [] },
    actionConfig: { countdownSeconds: 0, countdownScope: 'block' },
  };
  let navSeq = 500;
  async function navType(domain) {
    const tabId = ++navSeq;
    tabs[tabId] = { id: tabId, url: 'about:blank' };
    updateCalls = [];
    const handled = await E.handleNavigation(tabId, 'https://' + (domain || 'locksite.com') + '/');
    if (!handled) return { decision: 'ALLOW' };
    const req = decodeURIComponent(String(updateCalls[0].props.url).split('req=')[1]);
    const got = await E.handleMessage({ type: 'ENGINE_REQUEST_GET', id: req }, { tab: { id: tabId } });
    return got && got.view ? got.view : { decision: '?' };
  }
  function typeRule(over) {
    return Object.assign({ id: 't_rule' }, typeBase, over);
  }

  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_sched', lockType: 'SCHEDULE', timeModel: 'BLACKLIST', defaultState: 'ALLOW',
    schedule: { direction: 'lock' },
    segments: [{ kind: 'daily', state: 'BLOCK', start: hhmmOf(nowMs - 60000), end: hhmmOf(nowMs + 60000), days: null }],
  })];
  eq((await navType()).decision, 'NORMAL_BLOCK', 'SCHEDULE 锁定窗口内拦截');
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_sched2', lockType: 'SCHEDULE', timeModel: 'BLACKLIST', defaultState: 'ALLOW',
    schedule: { direction: 'lock' },
    segments: [{ kind: 'daily', state: 'BLOCK', start: hhmmOf(nowMs + 1800000), end: hhmmOf(nowMs + 3600000), days: null }],
  })];
  eq((await navType()).decision, 'ALLOW', 'SCHEDULE 窗口外不拦');

  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_allow', lockType: 'SCHEDULE', timeModel: 'WHITELIST', defaultState: 'BLOCK',
    schedule: { direction: 'allow' },
    segments: [{ kind: 'daily', state: 'ALLOW', start: hhmmOf(nowMs - 60000), end: hhmmOf(nowMs + 60000), days: null }],
  })];
  eq((await navType()).decision, 'ALLOW', 'SCHEDULE 只放行方向：窗口内放行');
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_allow2', lockType: 'SCHEDULE', timeModel: 'WHITELIST', defaultState: 'BLOCK',
    schedule: { direction: 'allow' },
    segments: [{ kind: 'daily', state: 'ALLOW', start: hhmmOf(nowMs + 1800000), end: hhmmOf(nowMs + 3600000), days: null }],
  })];
  eq((await navType()).decision, 'NORMAL_BLOCK', 'SCHEDULE 只放行方向：窗口外拦截');

  // 定时锁定（每天固定时刻）+ 默认 file:* 白名单：仍然必须拦（回归）
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_timed', lockType: 'TIMED', timeModel: 'BLACKLIST', defaultState: 'ALLOW',
    exceptions: [{ kind: 'file', value: '*' }],
    timed: { scheduled: true, startAt: hhmmOf(nowMs - 60000), durationMins: 5, days: null },
  })];
  eq((await navType()).decision, 'NORMAL_BLOCK', 'TIMED 定时窗口内拦截（默认本地文件白名单不误伤）');

  // 番茄钟：现在落在拦截段 / 放行段
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_pomo', lockType: 'POMODORO', timeModel: 'PERIODIC',
    pomodoro: { periodMins: 60, allowMins: 5, startAt: hhmmOf(nowMs - 600000) },
  })];
  eq((await navType()).decision, 'NORMAL_BLOCK', 'POMODORO 拦截段生效');
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_pomo2', lockType: 'POMODORO', timeModel: 'PERIODIC',
    pomodoro: { periodMins: 60, allowMins: 5, startAt: hhmmOf(nowMs - 120000) },
  })];
  eq((await navType()).decision, 'ALLOW', 'POMODORO 放行段生效');

  // 闸门：两次打开等待时间递增
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_gate', lockType: 'GATE', timeModel: 'BLACKLIST', defaultState: 'BLOCK',
    gate: { seconds: 2, incrementSeconds: 1, showDigits: true },
  })];
  const gate1 = await navType();
  eq(gate1.decision, 'NORMAL_BLOCK', 'GATE 导航被闸门接管');
  eq(!!gate1.gate, true, 'GATE view.gate 存在');
  eq(gate1.gate && gate1.gate.seconds, 2, 'GATE 第 1 次等 2 秒');
  const gate2 = await navType();
  eq(gate2.gate && gate2.gate.seconds, 3, 'GATE 第 2 次等 3 秒');

  // 限定时间：累计越过额度后拦截
  resetEngineStore();
  store.local.blockRules = [typeRule({
    id: 't_limit', lockType: 'LIMIT', timeModel: 'BLACKLIST', defaultState: 'ALLOW',
    limit: { dailyMins: 1 },
  })];
  eq((await navType()).decision, 'ALLOW', 'LIMIT 未用额度时放行');
  await E.noteUsage('locksite.com', 70);
  const limitView = await navType();
  eq(limitView.decision, 'NORMAL_BLOCK', 'LIMIT 越过额度后拦截');
  eq(limitView.rules && limitView.rules[0].reason, 'LIMIT', 'LIMIT reason=LIMIT');


  // ── 19. SW 心跳接线（静态断言）：结算后 fire-and-forget，无痕被挡不计数 ──
  // SW 无法在 node 里直接跑（需要整套 chrome.*），这里只锁接线位置与调用形态，
  // 防止以后有人把 noteUsage 挪到 incognito 判断之前、或改成 await 拖住心跳返回。
  const fs = require('fs');
  const swSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'background', 'service-worker.js'), 'utf8');
  const hbStart = swSrc.indexOf('case "TRACKING_HEARTBEAT"');
  const hbEnd = swSrc.indexOf('case "TRACKING_VISIBILITY_HIDDEN"');
  const hb = swSrc.slice(hbStart, hbEnd);
  ok(hbStart > 0 && hbEnd > hbStart, '找到 TRACKING_HEARTBEAT 分支');
  ok(hb.indexOf('safeFlush(domainStr, flushSecs') >= 0, '心跳里先结算 safeFlush');
  ok(hb.indexOf('safeFlush(domainStr, flushSecs') < hb.indexOf('FFEngine.noteUsage(domainStr, flushSecs)'),
    'noteUsage 在 safeFlush 之后调用');
  ok(!/await\s+FFEngine\.noteUsage/.test(swSrc), 'noteUsage 是 fire-and-forget（不 await）');
  ok(hb.indexOf('incognitoTrackingBlocked') >= 0 &&
    hb.indexOf('incognitoTrackingBlocked') < hb.indexOf('FFEngine.noteUsage'),
  '无痕被挡时先 return，不记限时用量');

  // ── 20. B站 原子开关 → 5 分组 迁移（纯函数 + SW 接线，幂等）──
  {
    const merge = M.mergeBilibiliGranular;
    ok(typeof merge === 'function', 'constants 导出 mergeBilibiliGranular');

    // 旧原子取并集：任一 true → 分组 true，随后删除旧键
    const d1 = { 'bb-home': true, 'bb-ads': false, 'bb-related': true, 'bb-black': true };
    const r1 = merge(d1);
    eq(r1.hadLegacy, true, '检测到旧原子 hadLegacy');
    eq(r1.changed, true, '旧原子迁移发生变更');
    eq(d1['bb-feed'], true, 'bb-home=true → bb-feed=true');
    eq(d1['bb-video'], true, 'bb-related=true → bb-video=true');
    eq(d1['bb-dark'], true, 'bb-black=true → bb-dark=true');
    ok(!('bb-home' in d1) && !('bb-related' in d1) && !('bb-black' in d1), '旧原子键已删除');
    eq(d1['bb-header'], true, '缺失分组补默认值（header 默认开）');

    // 幂等：再跑不变
    const snap = JSON.stringify(d1);
    const r2 = merge(d1);
    eq(r2.changed, false, '二次迁移 changed=false');
    eq(r2.hadLegacy, false, '二次迁移 hadLegacy=false');
    eq(JSON.stringify(d1), snap, '二次迁移不改变分组值');

    // 用户显式关闭的分组不被默认值重开
    const d3 = { 'bb-header': false };
    merge(d3);
    eq(d3['bb-header'], false, '用户关闭的 header 不被重开');
    eq(d3['bb-dynamic'], true, '缺失的 dynamic 补默认 true');
    eq(d3['bb-dark'], true, '缺失的 dark 补默认 true');

    // 混装：已有分组 true + 旧原子 false，仍保留 true
    const d4 = { 'bb-feed': true, 'bb-home': false };
    merge(d4);
    eq(d4['bb-feed'], true, '分组已 true 不被旧原子 false 覆盖');
    ok(!('bb-home' in d4), '混装的旧原子被删除');

    // 历史残留键
    const d5 = { 'bb-topbar-center': true };
    merge(d5);
    ok(!('bb-topbar-center' in d5), '删除历史键 bb-topbar-center');

    // SW 真实接线：迁移块调用共享函数，不再内联 BB_GROUPS
    const swSrc2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'background', 'service-worker.js'), 'utf8');
    ok(swSrc2.indexOf('mergeBilibiliGranular') >= 0, 'SW 调用 mergeBilibiliGranular');
    ok(swSrc2.indexOf('const BB_GROUPS') < 0, 'SW 不再内联 BB_GROUPS');
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
