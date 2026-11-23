#!/usr/bin/env node
'use strict';
/*
 * 两层合成判定（rule-compose.js）测试（锁定重构阶段 1：突破限制三档）。
 *   node tools/test-rule-compose.js
 * 覆盖 CP-01..15 与 LOG-01/02/07 的关键路径：override 三档合并取最严 /
 * applyOverride 原因二次校验 / TIME_ANOMALY 无突破 / 唯一拦截页。
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-time.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-compose.js'));
const M = self;

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')');
}
const TZ = 'Asia/Shanghai';
function tsAt(dateKey, hh, mm) { return M.epochForLocal(dateKey, hh * 60 + (mm || 0), TZ); }
function clockAt(dateKey, hh, mm, anomaly) {
  return M.createClock({ now: () => tsAt(dateKey, hh, mm), timezone: () => TZ, anomaly: () => anomaly || null });
}
// 阶段 2：带运行态的注入时钟（闸门计数 / 限定时间用量 / 立即锁定）
function clockR(dateKey, hh, mm, runtime) {
  return M.createClock({ now: () => tsAt(dateKey, hh, mm), timezone: () => TZ, runtime: runtime });
}
function gateRule(over) {
  return M.normalizeRule(Object.assign({
    id: 'r-g', name: '闸门', domain: 'douyin.com',
    lockType: 'GATE', gate: { seconds: 10, incrementSeconds: 5, showDigits: true },
    overrideConfig: { mode: 'open' },
  }, over || {}));
}
function rule(over) {
  return M.normalizeRule(Object.assign({
    id: 'r', name: '规则', domain: 'douyin.com',
    timeModel: 'BLACKLIST', defaultState: 'ALLOW',
    segments: [{ kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00' }],
    actionConfig: { countdownSeconds: 10 },
  }, over));
}
function evalAt(now, rules, extra) {
  return M.evaluateOpenRequest(Object.assign({
    target: { kind: 'domain', value: 'douyin.com' },
    rules: rules, clock: now,
  }, extra || {}));
}

console.log('· CP-01 不可突破（locked）单条 BLOCK');
const lockedRule = rule({
  id: 'r-locked', name: '晚间禁刷',
  overrideConfig: { mode: 'locked' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '07:00' }],
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1, exemptionMins: 5 },
});
let d = evalAt(clockAt('2026-10-24', 23, 0), [lockedRule]);
eq(d.decision, 'NORMAL_BLOCK', '不再有 ENFORCED_BLOCK，统一 NORMAL_BLOCK');
eq(Object.keys(d).sort().join(','),
  'actions,anomaly,blockPage,blocking,decision,details,log,matched,now,requestId,target', '决策顶层字段稳定');
eq('skipAllowed' in d, false, '删除 skipAllowed');
eq('enforcedBlocking' in d, false, '删除 enforcedBlocking');
eq('canSkip' in d.matched[0], false, '明细删除 canSkip');
eq(d.matched[0].override, { mode: 'locked', reasonMinChars: 0 }, '明细带 override');
eq(d.blockPage.overrideAllowed, false, '不可突破：overrideAllowed=false');
eq(d.blockPage.overrideMode, 'locked', 'overrideMode=locked');
eq(d.blockPage.overrideRequireReason, false, 'locked 不要求原因');
eq(d.blockPage.overrideReasonMinChars, 0, 'locked 原因字数 0');
eq(Object.keys(d.blockPage).sort().join(','),
  'anomaly,blockingRuleIds,decision,gate,naturalUnlockAt,now,overrideAllowed,overrideMode,overrideReasonMinChars,overrideRequireReason,requestId,rules,target,unlock',
  '拦截页字段稳定（阶段 2 增加 gate）');
eq(d.actions.steps.length, 0, '不可突破时没有后续动作');
eq(d.blockPage.unlock.enabled, true, '有解锁入口');
eq(d.blockPage.unlock.remainingToday, 1, '剩余解锁次数');
eq(d.log.pageShownCount, 1, '只有一条主记录且拦截页展示一次');
eq(d.log.overrideMode, 'locked', '主记录带 overrideMode');
eq(d.log.overrideAttempted, false, '主记录未尝试突破');
eq(d.log.overrideResult, 'none', '主记录突破结果 none');
eq(d.log.blockingRuleIds, ['r-locked'], '主记录列出命中规则');
eq(d.log.matchedRuleIds, ['r-locked'], '命中明细');
const natural = d.blockPage.naturalUnlockAt;
eq(natural, tsAt('2026-10-25', 7, 0), '自然解锁次日 07:00');

console.log('· CP-02 / CP-03 可突破 / 需原因');
const openRule = rule({
  id: 'r-open', name: '游戏时段', overrideConfig: { mode: 'open' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '22:00' }],
});
d = evalAt(clockAt('2026-10-24', 20, 0), [openRule]);
eq(d.decision, 'NORMAL_BLOCK', '可突破规则仍是拦截');
eq(d.blockPage.overrideAllowed, true, 'open：允许突破');
eq(d.blockPage.overrideMode, 'open', 'open 档位');
eq(d.blockPage.overrideRequireReason, false, 'open 不要求原因');
eq(d.actions.countdownSeconds, 10, 'open 突破后执行倒计时');
eq(d.actions.steps, [{ kind: 'countdown', seconds: 10 }], '动作步骤只有倒计时');
eq('requireReason' in d.actions, false, '动作计划不再带 requireReason（原因在突破卡上）');
const reasonRule = rule({
  id: 'r-reason', name: '需原因', overrideConfig: { mode: 'reason', reasonMinChars: 10 },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '22:00' }],
});
d = evalAt(clockAt('2026-10-24', 20, 0), [reasonRule]);
eq(d.blockPage.overrideAllowed, true, 'reason：允许突破');
eq(d.blockPage.overrideMode, 'reason', 'reason 档位');
eq(d.blockPage.overrideRequireReason, true, 'reason 要求原因');
eq(d.blockPage.overrideReasonMinChars, 10, '原因最少字数');

console.log('· CP-04 / CP-10 多规则合并取最严 + 唯一拦截页');
const both = evalAt(clockAt('2026-10-24', 20, 30), [openRule, reasonRule]);
eq(both.blockPage.overrideMode, 'reason', 'open + reason → reason');
eq(both.blockPage.overrideReasonMinChars, 10, '原因字数取最大');
eq(both.blockPage.rules.length, 2, '拦截页列出所有命中规则');
eq(both.log.pageShownCount, 1, '只展示一次');
eq(both.log.blockingRuleIds.length, 2, '两条明细');
const openAndLockedReason = evalAt(clockAt('2026-10-24', 20, 30), [openRule, reasonRule, lockedRule]);
eq(openAndLockedReason.blockPage.overrideMode, 'locked', 'locked > reason > open');
eq(openAndLockedReason.blockPage.overrideAllowed, false, '合并出 locked 后不可突破');
eq(openAndLockedReason.blockPage.overrideReasonMinChars, 0, 'locked 页面原因字数归 0');
eq(openAndLockedReason.actions.steps.length, 0, '合并出 locked 后不生成动作');

console.log('· CP-05 / CP-06 ALLOW 不覆盖 BLOCK');
d = evalAt(clockAt('2026-10-24', 20, 30), [rule({
  id: 'r-allow', overrideConfig: { mode: 'locked' }, segments: [], defaultState: 'ALLOW',
}), openRule]);
eq(d.decision, 'NORMAL_BLOCK', 'ALLOW 不覆盖 BLOCK');
eq(d.matched[0].state, 'ALLOW', 'ALLOW 明细仍在');
const inactive = rule({ id: 'r-off', overrideConfig: { mode: 'locked' }, effectiveFrom: '2020-01-01', effectiveTo: '2020-01-02' });
d = evalAt(clockAt('2026-10-24', 20, 30), [inactive, rule({ id: 'r-allow2', segments: [], defaultState: 'ALLOW' })]);
eq(d.decision, 'ALLOW', 'INACTIVE + ALLOW 放行');
eq(d.matched.length, 2, '明细仍包含未生效规则');
eq(d.log.pageShownCount, 0, '放行没有拦截页');
eq(d.blockPage, null, '放行无拦截页模型');

console.log('· CP-07 直接突破（open）');
d = evalAt(clockAt('2026-10-24', 20, 30), [openRule]);
const openRes = M.applyOverride(d, { now: d.now });
eq(openRes.ok, true, 'open 突破成功');
eq(openRes.requireReason, false, 'open 不要求原因');
eq(d.overrideApplied, true, 'decision.overrideApplied=true');
eq(d.log.finalOutcome, 'OPENED_AFTER_OVERRIDE', '突破后终态 OPENED_AFTER_OVERRIDE');
eq(d.log.override, { reason: '', ruleIds: ['r-open'] }, 'open 突破原因留空');
eq(d.log.overrideAttempted, true, '主记录标记尝试突破');
eq(d.log.overrideResult, 'allowed', '主记录突破结果');
eq(d.log.userActions[d.log.userActions.length - 1].action, 'override_attempt', '突破动作落日志');
eq(openRes.actions.countdownSeconds, 10, '突破后返回后续动作');
eq(d.actions.countdownSeconds, 10, '动作写回 decision');

console.log('· CP-08 需原因突破（reason 二次校验）');
d = evalAt(clockAt('2026-10-24', 20, 30), [reasonRule]);
let res = M.applyOverride(d, { now: d.now, reason: '' });
eq(res.ok, false, '空原因被拒');
eq(res.error, 'reasonTooShort', '错误码 reasonTooShort');
eq(res.minChars, 10, '返回最少字数');
eq(d.overrideApplied, undefined, '失败不标记突破');
res = M.applyOverride(d, { now: d.now, reason: '   ' });
eq(res.error, 'reasonTooShort', '只填空格也算空原因');
res = M.applyOverride(d, { now: d.now, reason: '太短' });
eq(res.error, 'reasonTooShort', '字数不足被拒');
res = M.applyOverride(d, { now: d.now, reason: '  这是一段长度足够的原因说明  ' });
eq(res.ok, true, '字数足够突破成功');
eq(res.requireReason, true, 'reason 模式返回 requireReason=true');
eq(d.log.override, { reason: '这是一段长度足够的原因说明', ruleIds: ['r-reason'] }, '原因 trim 后落日志');
eq(d.log.finalOutcome, 'OPENED_AFTER_OVERRIDE', '需原因突破终态');

console.log('· CP-09 不可突破被拒');
d = evalAt(clockAt('2026-10-24', 23, 0), [lockedRule]);
res = M.applyOverride(d, { now: d.now, reason: '想开' });
eq(res.ok, false, 'locked 规则拒绝突破');
eq(res.error, 'OVERRIDE_NOT_ALLOWED', '错误码 OVERRIDE_NOT_ALLOWED');
eq(d.overrideApplied, undefined, 'locked 失败不改 decision');
d = evalAt(clockAt('2026-10-24', 12, 0), [openRule]);
eq(M.applyOverride(d, { now: d.now }).error, 'OVERRIDE_NOT_ALLOWED', 'ALLOW 决策不能突破');
eq(M.applyUserSkip, undefined, 'applyUserSkip 已删除');

console.log('· CP-11 / CP-12 时间异常（TIME_ANOMALY）无突破');
const anomaly = { code: 'clock_backwards', expectedAt: tsAt('2026-10-24', 23, 0) + 3600000, actualAt: tsAt('2026-10-24', 23, 0), detectedAt: tsAt('2026-10-24', 23, 0) };
d = evalAt(clockAt('2026-10-24', 23, 0, anomaly), [lockedRule]);
eq(d.decision, 'TIME_ANOMALY', '时间异常决策');
eq(d.blockPage.overrideAllowed, false, '时间异常不允许突破');
eq(d.blockPage.overrideMode, 'locked', '时间异常按 locked');
eq(d.blockPage.overrideRequireReason, false, '时间异常不要求原因');
eq(d.blockPage.naturalUnlockAt, null, '不承诺自然解锁时间');
eq(d.blockPage.unlock.enabled, false, '时间异常不提供提前解锁');
eq(d.blockPage.unlock.methods.length, 0, '时间异常解锁方式为空');
eq(d.actions.steps.length, 0, '时间异常无后续动作');
eq(M.applyOverride(d, { now: d.now }).error, 'OVERRIDE_NOT_ALLOWED', '时间异常拒绝突破');
d = evalAt(clockAt('2026-10-24', 12, 0, anomaly), [openRule]);
eq(d.decision, 'TIME_ANOMALY', '命中规则即 fail-closed');

console.log('· CP-13 / CP-14 提前解锁 grant');
const grant = { ruleId: 'r-locked', method: 'password', grantedAt: tsAt('2026-10-24', 23, 0), until: tsAt('2026-10-24', 23, 5), scope: 'segment' };
d = evalAt(clockAt('2026-10-24', 23, 1), [lockedRule], { grants: [grant] });
eq(d.decision, 'ALLOW', 'grant 生效放行');
eq(d.matched[0].reason, 'EARLY_UNLOCK', '标记提前解锁');
eq(d.matched[0].override.mode, 'locked', '放行明细仍带突破档位');
eq(d.matched[0].naturalUnlockAt, tsAt('2026-10-25', 7, 0), '自然解锁时间仍保留');
eq(d.matched[0].nextChangeAt, grant.until, '提前解锁的下一变化 = grant 到期');
d = evalAt(clockAt('2026-10-24', 23, 6), [lockedRule], { grants: [grant] });
eq(d.decision, 'NORMAL_BLOCK', 'grant 过期恢复拦截');
const next = M.reEvaluateWithGrant({ target: { kind: 'domain', value: 'douyin.com' }, rules: [lockedRule], clock: clockAt('2026-10-24', 23, 1) }, grant);
eq(next.decision, 'ALLOW', 'reEvaluateWithGrant 生效');

console.log('· 动作合并（ALLOW）');
const r1 = rule({ id: 'r-a', domain: 'a.com', segments: [], defaultState: 'ALLOW', actionConfig: { countdownSeconds: 5, countdownScope: 'allow' } });
const r2 = rule({ id: 'r-b', domain: 'a.com', segments: [], defaultState: 'ALLOW', actionConfig: { countdownSeconds: 20, countdownScope: 'allow' } });
d = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'a.com' }, rules: [r1, r2], clock: clockAt('2026-10-24', 12, 0) });
eq(d.decision, 'ALLOW', '放行');
eq(d.actions.countdownSeconds, 20, '倒计时取最长');
eq(d.actions.steps, [{ kind: 'countdown', seconds: 20 }], '放行动作只有倒计时');

console.log('· 规则级对象白名单（不是全局 allowList）');
const wild = M.normalizeRule({
  id: 'r-wild', name: '全网锁定',
  targets: [{ kind: 'domain', value: '*.*', match: 'glob' }],
  exceptions: ['safe.example'],
  overrideConfig: { mode: 'locked' },
  timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
});
const safeRule = M.normalizeRule({
  id: 'r-safe', name: '安全例外仍受其它规则管', targets: [{ kind: 'domain', value: 'safe.example' }],
  overrideConfig: { mode: 'open' },
  timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
});
let exD = M.evaluateOpenRequest({
  target: { kind: 'domain', value: 'other.example' }, rules: [wild],
  clock: clockAt('2026-10-24', 12, 0),
});
eq(exD.decision, 'NORMAL_BLOCK', '未被白名单的对象仍拦截');
eq(exD.blockPage.overrideMode, 'locked', '仍按规则档位判定');
exD = M.evaluateOpenRequest({
  target: { kind: 'domain', value: 'safe.example' }, rules: [wild],
  clock: clockAt('2026-10-24', 12, 0),
});
eq(exD.decision, 'ALLOW', '白名单对象脱离该规则');
eq(exD.matched.length, 0, '白名单对象不出现在该规则明细里');
exD = M.evaluateOpenRequest({
  target: { kind: 'domain', value: 'safe.example' }, rules: [wild, safeRule],
  clock: clockAt('2026-10-24', 12, 0),
});
eq(exD.decision, 'NORMAL_BLOCK', '白名单只对本规则生效，其它规则仍可拦');
eq(exD.matched.length, 1, '只留下另一条规则的明细');
eq(exD.blockPage.overrideMode, 'open', '突破档位取另一条规则');

console.log('· 每日解锁次数按本地日归零');
const dailyRule = rule({
  id: 'r-daily', name: '每日一次', overrideConfig: { mode: 'locked' },
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1, exemptionMins: 5 },
});
let dailyUsage = { 'r-daily': { date: '2026-10-23', count: 1, lastSuccessAt: tsAt('2026-10-23', 23, 0) } };
let dd = evalAt(clockAt('2026-10-24', 23, 0), [dailyRule], { unlockUsage: dailyUsage });
eq(dd.matched[0].unlock.remainingToday, 1, '次日剩余次数恢复为 1');
eq(dd.matched[0].unlock.usedToday, 0, '次日已用次数归零');
eq(dd.blockPage.unlock.remainingToday, 1, '拦截页也恢复次数');
dailyUsage = { 'r-daily': { date: '2026-10-24', count: 1, lastSuccessAt: tsAt('2026-10-24', 22, 30) } };
dd = evalAt(clockAt('2026-10-24', 23, 0), [dailyRule], { unlockUsage: dailyUsage });
eq(dd.blockPage.unlock.remainingToday, 0, '同一天用尽后仍为 0');

console.log('· 多规则自然解锁 = 最后一条解除；任一不会解除则整体不承诺');
const neverBlock = rule({ id: 'r-never', name: '全天锁定', overrideConfig: { mode: 'locked' }, defaultState: 'BLOCK', segments: [], unlockConfig: { enabled: true } });
const windowBlock = rule({
  id: 'r-window', name: '夜间窗口', overrideConfig: { mode: 'locked' }, defaultState: 'ALLOW',
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '22:00' }],
});
dd = evalAt(clockAt('2026-10-24', 21, 0), [neverBlock, windowBlock]);
eq(dd.decision, 'NORMAL_BLOCK', '两条都拦截');
eq(dd.blockPage.naturalUnlockAt, null, '有规则永不自动解除 → 页面不承诺自然解锁');
const shortBlock = rule({
  id: 'r-short', name: '短窗口', overrideConfig: { mode: 'locked' }, defaultState: 'ALLOW',
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '21:30' }],
});
const longBlock = rule({
  id: 'r-long', name: '长窗口', overrideConfig: { mode: 'reason' }, defaultState: 'ALLOW',
  segments: [{ kind: 'daily', state: 'BLOCK', start: '20:00', end: '23:00' }],
});
dd = evalAt(clockAt('2026-10-24', 20, 10), [shortBlock, longBlock]);
eq(dd.blockPage.naturalUnlockAt, tsAt('2026-10-24', 23, 0), '自然解锁取最晚解除时刻（不是最早）');
eq(dd.blockPage.overrideMode, 'locked', 'locked + reason 合并为 locked');
// 一条有解除时间、一条全天拦：整页不会在前者解除时自动放行。
const openNever = rule({ id: 'r-open-never', name: '全天可突破', overrideConfig: { mode: 'open' }, defaultState: 'BLOCK', segments: [] });
dd = evalAt(clockAt('2026-10-24', 21, 0), [windowBlock, openNever]);
eq(dd.decision, 'NORMAL_BLOCK', '混合档位仍拦截');
eq(dd.blockPage.overrideMode, 'locked', 'locked 档位优先（可突破的规则被并入最严）');
eq(dd.blockPage.naturalUnlockAt, null, '任一规则永不解除时整页不承诺自然解锁');

console.log('· 主记录 / 终态');
d = evalAt(clockAt('2026-10-24', 20, 30), [openRule]);
eq(typeof d.log.id, 'string', '主记录 id');
eq(d.log.finalOutcome, 'BLOCKED', '未突破时终态 BLOCKED');
M.finalizeOutcome(d, 'OPENED_AFTER_OVERRIDE', { now: d.now + 1234 });
eq(d.log.finalOutcome, 'OPENED_AFTER_OVERRIDE', '可写 OPENED_AFTER_OVERRIDE 终态');
eq(d.log.durationMs, 1234, '记录时长');
eq(d.log.userActions[d.log.userActions.length - 1].action, 'open', '打开动作落日志');
M.finalizeOutcome(d, 'OPENED_AFTER_SKIP', { now: d.now + 2000 });
eq(d.log.finalOutcome, 'RETRYING', '已删除的终态不再被接受（回退 RETRYING）');
const allowD = evalAt(clockAt('2026-10-24', 12, 0), [openRule]);
eq(allowD.log.finalOutcome, 'OPENED', '放行默认终态 OPENED');
M.finalizeOutcome(allowD, 'OPENED_AFTER_UNLOCK', { now: allowD.now + 5 });
eq(allowD.log.finalOutcome, 'OPENED_AFTER_UNLOCK', '可覆写终态');

console.log('· 阶段 2 · 纯闸门页面（GATE）');
const gate1 = gateRule({ id: 'r-g1', name: '闸门一' });
let gd = evalAt(clockAt('2026-10-24', 12, 0), [gate1]);
eq(gd.decision, 'NORMAL_BLOCK', '闸门仍是 NORMAL_BLOCK');
eq(gd.matched[0].lockType, 'GATE', '明细带 lockType=GATE');
eq(gd.blockPage.gate.seconds, 10, '当天第一次打开等基础秒数');
eq(gd.blockPage.gate.showDigits, true, 'showDigits 透传');
eq(gd.blockPage.gate.ruleIds, ['r-g1'], '闸门页面 list 规则 id');
eq(gd.blockPage.gate.endsAt, gd.now + 10000, 'endsAt = now + seconds*1000');
eq(gd.blockPage.overrideAllowed, false, '闸门页面不显示突破');
eq(gd.blockPage.naturalUnlockAt, null, '闸门不承诺自然解锁');
eq(gd.blockPage.gate !== null, true, '纯闸门页面 gate 非空');
eq(M.applyOverride(gd, { now: gd.now }).error, 'OVERRIDE_NOT_ALLOWED', '闸门页面拒绝突破');
// 运行态计数：第 n 次打开 = base + inc*(n-1)
gd = evalAt(clockR('2026-10-24', 12, 0, { 'gate_r-g1': { date: '2026-10-24', count: 3 } }), [gate1]);
eq(gd.blockPage.gate.seconds, 20, '第 3 次打开 = base + 2*inc');
eq(gd.blockPage.gate.endsAt, gd.now + 20000, 'endsAt 按递增后的秒数');
gd = evalAt(clockR('2026-10-24', 12, 0, { 'gate_r-g1': { date: '2026-10-23', count: 9 } }), [gate1]);
eq(gd.blockPage.gate.seconds, 10, '过期计数按当天第 1 次算');
gd = evalAt(clockR('2026-10-24', 12, 0, {}), [gate1]);
eq(gd.blockPage.gate.seconds, 10, '没有运行态按第 1 次算');
// 多规则闸门：秒数取 max，showDigits 任一 false → false
const gate2 = gateRule({ id: 'r-g2', name: '闸门二', gate: { seconds: 20, incrementSeconds: 0, showDigits: false } });
gd = evalAt(clockR('2026-10-24', 12, 0, {
  'gate_r-g1': { date: '2026-10-24', count: 2 },
  'gate_r-g2': { date: '2026-10-24', count: 1 },
}), [gate1, gate2]);
eq(gd.blockPage.gate.seconds, 20, '多规则秒数取 max');
eq(gd.blockPage.gate.showDigits, false, '任一 showDigits=false → false');
eq(gd.blockPage.gate.ruleIds.slice().sort().join(','), 'r-g1,r-g2', 'ruleIds 列出全部闸门规则');
eq(gd.blockPage.gate.passes, [], 'every 模式没有免计时标记');

// 站点分桶：同一条规则的百度 / 哔哩哔哩各算各的次数
const multiGateC = M.normalizeRule({
  id: 'r-multi', name: '多站闸门', lockType: 'GATE',
  targets: [{ kind: 'domain', value: 'baidu.com' }, { kind: 'domain', value: 'bilibili.com' }],
  gate: { seconds: 10, incrementSeconds: 5, showDigits: true },
});
const multiRuntime = {
  'gate_r-multi|baidu.com': { date: '2026-10-24', count: 2 },
  'gate_r-multi|bilibili.com': { date: '2026-10-24', count: 1 },
};
let scoped = evalAt(clockR('2026-10-24', 12, 0, multiRuntime), [multiGateC],
  { target: { kind: 'domain', value: 'tieba.baidu.com' } });
eq(scoped.blockPage.gate.seconds, 15, '百度子域读百度桶（第 2 次 = 15 秒）');
scoped = evalAt(clockR('2026-10-24', 12, 0, multiRuntime), [multiGateC],
  { target: { kind: 'domain', value: 'bilibili.com' } });
eq(scoped.blockPage.gate.seconds, 10, '哔哩哔哩读自己的桶，不叠加百度的次数');

// stay：会话命中当前站点家族 → 直接放行；家族不同 → 照常进闸门
const stayMulti = M.normalizeRule({
  id: 'r-stay', name: '停留闸门', lockType: 'GATE',
  targets: [{ kind: 'domain', value: 'baidu.com' }, { kind: 'domain', value: 'bilibili.com' }],
  gate: { seconds: 10, incrementSeconds: 5, showDigits: true, reopen: 'stay' },
});
let stayD = evalAt(clockR('2026-10-24', 12, 0, { 'gatesess_r-stay': { family: 'baidu.com' } }),
  [stayMulti], { target: { kind: 'domain', value: 'baike.baidu.com' } });
eq(stayD.decision, 'ALLOW', 'stay：还在百度里 → 放行');
eq(stayD.blockPage, null, 'stay：放行页没有闸门');
stayD = evalAt(clockR('2026-10-24', 12, 0, { 'gatesess_r-stay': { family: 'baidu.com' } }),
  [stayMulti], { target: { kind: 'domain', value: 'bilibili.com' } });
eq(stayD.decision, 'NORMAL_BLOCK', 'stay：会话在百度，打开哔哩哔哩仍进闸门');
eq(stayD.blockPage.gate.passes, [{ ruleId: 'r-stay', mode: 'stay', family: 'bilibili.com' }],
  'stay：闸门页带当前站点的免计时标记');
stayD = evalAt(clockR('2026-10-24', 12, 0, {}), [stayMulti],
  { target: { kind: 'domain', value: 'baidu.com' } });
eq(stayD.blockPage.gate.seconds, 10, 'stay：没有会话时正常计时');

// once：当天这个站点已经拦过 → 直接放行；别的站点 / 别的天照常拦
const onceC = gateRule({
  id: 'r-once', name: '每日一次闸门',
  gate: { seconds: 10, incrementSeconds: 5, showDigits: true, reopen: 'once' },
});
let onceD = evalAt(clockR('2026-10-24', 12, 0, { 'gatepass_r-once|douyin.com': { date: '2026-10-24', at: 1 } }), [onceC]);
eq(onceD.decision, 'ALLOW', 'once：当天已拦过 → 直接放行');
onceD = evalAt(clockR('2026-10-25', 12, 0, { 'gatepass_r-once|douyin.com': { date: '2026-10-24', at: 1 } }), [onceC]);
eq(onceD.decision, 'NORMAL_BLOCK', 'once：隔天重新拦一次');
eq(onceD.blockPage.gate.passes, [{ ruleId: 'r-once', mode: 'once', family: 'douyin.com' }],
  'once：闸门页带当天标记信息');
// 混合 gate + 非 gate：真实锁定优先，gate=null
const plainOpen = rule({
  id: 'r-plain-open', overrideConfig: { mode: 'open' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '00:00', end: '23:59' }],
});
let mix = evalAt(clockAt('2026-10-24', 12, 0), [gate1, plainOpen]);
eq(mix.decision, 'NORMAL_BLOCK', '混合仍拦截');
eq(mix.blockPage.gate, null, '混合 gate + 非 gate → gate=null');
eq(mix.blockPage.overrideAllowed, true, '混合页面按非闸门规则给突破');
mix = evalAt(clockAt('2026-10-24', 23, 0), [gate1, lockedRule]);
eq(mix.blockPage.gate, null, '混合 gate + locked → gate=null');
eq(mix.blockPage.overrideAllowed, false, '混合 locked 仍不可突破');
// 时间异常：闸门也降级为 locked 异常页
gd = evalAt(clockAt('2026-10-24', 12, 0, anomaly), [gate1]);
eq(gd.decision, 'TIME_ANOMALY', '时间异常决策不变');
eq(gd.blockPage.gate, null, '时间异常页面没有闸门');
eq(gd.blockPage.overrideAllowed, false, '时间异常页面不可突破');

console.log('· 阶段 2 · 限定时间 / 锁定倒计时 / 计划锁定明细');
const limitC = M.normalizeRule({
  id: 'r-limit', name: '限定', domain: 'douyin.com',
  lockType: 'LIMIT', limit: { dailyMins: 30 },
});
let ld = evalAt(clockR('2026-10-24', 12, 0, { 'limit_r-limit': { date: '2026-10-24', secs: 1900 } }), [limitC]);
eq(ld.decision, 'NORMAL_BLOCK', '额度用尽拦截');
eq(ld.matched[0].lockType, 'LIMIT', '明细带 lockType=LIMIT');
eq(ld.blockPage.gate, null, '限定时间不是闸门页');
eq(ld.blockPage.naturalUnlockAt, tsAt('2026-10-25', 0, 0), '限定时间自然解锁 = 次日 00:00');
ld = evalAt(clockR('2026-10-24', 12, 0, { 'limit_r-limit': { date: '2026-10-24', secs: 100 } }), [limitC]);
eq(ld.decision, 'ALLOW', '额度内放行');
const timedC = M.normalizeRule({
  id: 'r-timed', name: '倒计时锁', domain: 'douyin.com',
  lockType: 'TIMED', timed: { scheduled: false, durationMins: 60 },
});
let td = evalAt(clockR('2026-10-24', 12, 0, { 'timed_r-timed': { until: tsAt('2026-10-24', 13, 0) } }), [timedC]);
eq(td.decision, 'NORMAL_BLOCK', '立即锁定拦截');
eq(td.matched[0].lockType, 'TIMED', '明细带 lockType=TIMED');
eq(td.blockPage.naturalUnlockAt, tsAt('2026-10-24', 13, 0), '立即锁定自然解锁 = until');
eq(td.blockPage.gate, null, '锁定倒计时不是闸门页');
const schedC = M.normalizeRule({
  id: 'r-sched', name: '计划', domain: 'douyin.com',
  lockType: 'SCHEDULE', schedule: { direction: 'lock' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '00:00', end: '23:59' }],
});
const sd = evalAt(clockAt('2026-10-24', 12, 0), [schedC]);
eq(sd.decision, 'NORMAL_BLOCK', '计划锁定命中拦截');
eq(sd.matched[0].lockType, 'SCHEDULE', '明细带 lockType=SCHEDULE');
// 旧规则（lockType 空）明细保持空串
eq(evalAt(clockAt('2026-10-24', 23, 0), [lockedRule]).matched[0].lockType, '', '旧规则明细 lockType 为空');
eq(evalAt(clockAt('2026-10-24', 12, 0), [plainOpen]).blockPage.gate, null, '普通页面没有 gate 字段值');


console.log('\n· 阶段 3 · 内容屏蔽 CONTENT 不参与导航判定（多条规则叠加）');
{
  const contentC = M.normalizeRule({
    id: 'r-content', name: '内容', domain: 'douyin.com', lockType: 'CONTENT',
    content: { keywords: ['推荐'], scrollFriction: { enabled: true, screens: 2 } },
  });
  const cd = evalAt(clockAt('2026-10-24', 12, 0), [contentC]);
  eq(cd.decision, 'ALLOW', '只有内容屏蔽规则 → 页面放行');
  eq(cd.matched.length, 0, '内容屏蔽规则不进导航明细');
  eq(cd.blockPage, null, '内容屏蔽不生成拦截页');
  eq(contentC.lockType, 'CONTENT', '规则本身仍是 CONTENT');
  const limitRuleC = M.normalizeRule({
    id: 'r-limit-c', name: '限定', domain: 'douyin.com', lockType: 'LIMIT', limit: { dailyMins: 30 },
  });
  const cd2 = evalAt(clockR('2026-10-24', 12, 0, { 'limit_r-limit-c': { date: '2026-10-24', secs: 1900 } }), [contentC, limitRuleC]);
  eq(cd2.decision, 'NORMAL_BLOCK', '内容屏蔽 + 导航锁同站：导航锁照拦（取严格）');
  eq(cd2.matched.length, 1, '明细里只有导航锁规则');
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
