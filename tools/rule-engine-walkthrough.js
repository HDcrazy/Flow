#!/usr/bin/env node
'use strict';
/*
 * 示例 A–D 端到端走查（新模型：突破限制三档）。
 *   node tools/rule-engine-walkthrough.js
 * 只用纯引擎模块，不依赖 Chrome；输出每一步的判定，最后跑断言。
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-time.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-compose.js'));
const M = self;

const TZ = 'Asia/Shanghai';
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')');
}
function tsAt(dateKey, hh, mm, ss) {
  return M.epochForLocal(dateKey, hh * 60 + (mm || 0), TZ) + (ss || 0) * 1000;
}
function clockAt(dateKey, hh, mm, ss) {
  return M.createClock({ now: () => tsAt(dateKey, hh, mm, ss), timezone: () => TZ, anomaly: () => null });
}
function fmt(ts) {
  if (ts == null) return '—';
  const p = M.ruleTzParts(ts, TZ);
  const dk = p.dateKey === '2026-10-24' ? '' : (p.dateKey.slice(5) + ' ');
  return dk + String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0');
}
function decide(rule, clock, extra) {
  return M.evaluateOpenRequest(Object.assign({
    target: { kind: 'domain', value: rule.domain || (rule.targets[0] && rule.targets[0].value) },
    rules: [rule], clock: clock,
  }, extra || {}));
}
function show(name, at, d) {
  const m = d.matched[0] || {};
  const page = d.blockPage || {};
  console.log(
    '  ' + name + ' @ ' + at +
    ' → ' + d.decision +
    ' | 规则=' + (m.ruleName || '—') +
    ' | 时间层=' + (m.state || '—') +
    ' | 突破=' + (page.overrideMode || '—') +
    ' | 自然解锁=' + fmt(page.naturalUnlockAt) +
    (m.reason ? ' | reason=' + m.reason : '')
  );
}

// ── 示例 A ─────────────────────────────────────────────────────────────
console.log('\n示例 A：每天 22:00–07:00 不可突破地锁抖音；提前解锁每日 1 次密码');
const A = M.normalizeRule({
  id: 'A', name: '晚间禁刷抖音', domain: 'douyin.com',
  overrideConfig: { mode: 'locked' },
  timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  segments: [{ id: 'a-night', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: null }],
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1, cooldownMins: 0, exemptionMins: 5, scope: 'segment' },
  actionConfig: { countdownSeconds: 10 },
});
let d = decide(A, clockAt('2026-10-24', 21, 59));
show('21:59', '2026-10-24 21:59', d);
eq(d.decision, 'ALLOW', 'A 21:59 放行');
d = decide(A, clockAt('2026-10-24', 22, 0));
show('22:00', '2026-10-24 22:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'A 22:00 拦截');
eq(d.blockPage.overrideAllowed, false, 'A 不允许突破');
eq(d.blockPage.overrideMode, 'locked', 'A 页面级 locked');
eq(d.blockPage.overrideRequireReason, false, 'A 不要求原因');
eq(d.blockPage.overrideReasonMinChars, 0, 'A 原因字数 0');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-25', 7, 0), 'A 自然解锁 07:00');
const ovA = M.applyOverride(d, { now: tsAt('2026-10-24', 22, 5), reason: '' });
eq(ovA.ok, false, 'A locked 突破被拒');
eq(ovA.error, 'OVERRIDE_NOT_ALLOWED', 'A 突破错误码');
d = decide(A, clockAt('2026-10-25', 6, 12));
show('06:12', '2026-10-25 06:12', d);
eq(d.decision, 'NORMAL_BLOCK', 'A 06:12 仍拦截');
d = decide(A, clockAt('2026-10-25', 7, 0));
show('07:00', '2026-10-25 07:00', d);
eq(d.decision, 'ALLOW', 'A 07:00 自然解锁');
const grantA = { ruleId: 'A', method: 'password', grantedAt: tsAt('2026-10-24', 23, 0), until: tsAt('2026-10-24', 23, 5), scope: 'segment' };
d = decide(A, clockAt('2026-10-24', 23, 1), { grants: [grantA] });
show('23:01+密码解锁', '2026-10-24 23:01', d);
eq(d.decision, 'ALLOW', 'A 密码解锁放行');
eq(d.matched[0].reason, 'EARLY_UNLOCK', 'A 标记提前解锁');

// ── 示例 B ─────────────────────────────────────────────────────────────
console.log('\n示例 B：规则级对象白名单——全网不可突破，但指定网站/文件不归这条规则管');
const B = M.normalizeRule({
  id: 'B', name: '全网不可突破（对象白名单）',
  targets: [
    { kind: 'domain', value: '*.*', match: 'glob' },
    { kind: 'file', value: '*', match: 'glob' },
  ],
  exceptions: [
    { kind: 'domain', value: 'study.example' },
    { kind: 'file', value: 'C:\\Docs\\*' },
  ],
  overrideConfig: { mode: 'locked' }, timeModel: 'BLACKLIST', defaultState: 'BLOCK',
  segments: [],
});
function decideB(clock, target) {
  return M.evaluateOpenRequest({ target: target, rules: [B], clock: clock });
}
d = decideB(clockAt('2026-10-24', 12, 0), { kind: 'domain', value: 'news.example' });
show('news.example', '2026-10-24 12:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'B 非白名单网站拦截');
d = decideB(clockAt('2026-10-24', 12, 0), { kind: 'domain', value: 'study.example' });
show('study.example', '2026-10-24 12:00', d);
eq(d.decision, 'ALLOW', 'B 白名单网站不受该规则控制');
eq(d.matched.length, 0, 'B 白名单网站不出现在该规则明细');
d = decideB(clockAt('2026-10-24', 12, 0), { kind: 'file', value: 'C:\\Docs\\report.pdf', file: 'C:\\Docs\\report.pdf' });
show('C:\\Docs\\report.pdf', '2026-10-24 12:00', d);
eq(d.decision, 'ALLOW', 'B 白名单文件不受该规则控制');
d = decideB(clockAt('2026-10-24', 12, 0), { kind: 'file', value: 'C:\\Other\\a.txt', file: 'C:\\Other\\a.txt' });
show('C:\\Other\\a.txt', '2026-10-24 12:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'B 非白名单文件仍拦截');
d = decideB(clockAt('2026-10-24', 12, 0), { kind: 'domain', value: 'study.example.evil.com' });
show('study.example.evil.com', '2026-10-24 12:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'B 白名单不误伤相似域名');

console.log('\n示例 B2：时间层白名单——每天只有 15:00–15:15 放行，其余不可突破');
const B2 = M.normalizeRule({
  id: 'B2', name: '每日 15 分钟自由使用', domain: 'game.example',
  overrideConfig: { mode: 'locked' }, timeModel: 'WHITELIST', defaultState: 'BLOCK',
  segments: [{ id: 'b2-free', kind: 'daily', state: 'ALLOW', start: '15:00', end: '15:15', days: null }],
  unlockConfig: { enabled: false, methods: [] },
});
d = decide(B2, clockAt('2026-10-24', 14, 59, 59));
show('14:59:59', '2026-10-24 14:59:59', d);
eq(d.decision, 'NORMAL_BLOCK', 'B2 窗口前拦截');
d = decide(B2, clockAt('2026-10-24', 15, 0, 0));
show('15:00:00', '2026-10-24 15:00:00', d);
eq(d.decision, 'ALLOW', 'B2 时间窗开始放行');
d = decide(B2, clockAt('2026-10-24', 15, 14, 59));
show('15:14:59', '2026-10-24 15:14:59', d);
eq(d.decision, 'ALLOW', 'B2 时间窗内最后一秒放行');
d = decide(B2, clockAt('2026-10-24', 15, 15, 0));
show('15:15:00', '2026-10-24 15:15:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'B2 时间窗结束立即拦截');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-25', 15, 0), 'B2 明日 15:00 自然解锁');

// ── 示例 C ─────────────────────────────────────────────────────────────
console.log('\n示例 C：番茄钟 25 专注 BLOCK + 5 短休息 BLOCK + 每 4 轮长休息 15 ALLOW；循环 4 轮或 18:00 截止');
const C = M.normalizeRule({
  id: 'C', name: '番茄钟', domain: 'study.example',
  overrideConfig: { mode: 'locked' }, timeModel: 'PERIODIC', defaultState: 'ALLOW',
  segments: [{
    id: 'c-pomo', kind: 'periodic', startAt: '13:00',
    phases: [
      { name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 },
      { name: '短休息', kind: 'short_break', state: 'BLOCK', durationMins: 5 },
    ],
    longBreakEvery: 4, longBreak: { name: '长休息', kind: 'long_break', state: 'ALLOW', durationMins: 15 },
    cycles: 4, deadline: '18:00',
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 2, exemptionMins: 5 },
  }],
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 2, exemptionMins: 5 },
});
d = decide(C, clockAt('2026-10-24', 13, 12));
show('13:12', '2026-10-24 13:12', d);
eq(d.decision, 'NORMAL_BLOCK', 'C 专注 1 拦截');
eq(d.matched[0].phase && d.matched[0].phase.name, '专注', 'C 当前阶段专注');
eq(d.matched[0].phase && d.matched[0].phase.endsAt, tsAt('2026-10-24', 13, 25), 'C 专注 1 到 13:25');
eq(d.blockPage.overrideMode, 'locked', 'C 专注阶段页面 locked');
d = decide(C, clockAt('2026-10-24', 13, 27));
show('13:27', '2026-10-24 13:27', d);
eq(d.decision, 'NORMAL_BLOCK', 'C 短休息 BLOCK');
eq(d.matched[0].phase && d.matched[0].phase.name, '短休息', 'C 当前阶段短休息');
d = decide(C, clockAt('2026-10-24', 14, 58));
show('14:58', '2026-10-24 14:58', d);
eq(d.decision, 'NORMAL_BLOCK', 'C 短休息 4 仍 BLOCK');
eq(d.matched[0].phase && d.matched[0].phase.name, '短休息', 'C 14:58 短休息');
d = decide(C, clockAt('2026-10-24', 15, 5));
show('15:05', '2026-10-24 15:05', d);
eq(d.decision, 'ALLOW', 'C 长休息 ALLOW');
eq(d.matched[0].phase && d.matched[0].phase.name, '长休息', 'C 当前阶段长休息');
d = decide(C, clockAt('2026-10-24', 15, 15));
show('15:15', '2026-10-24 15:15', d);
eq(d.decision, 'ALLOW', 'C 4 轮完成会话结束');
eq(d.matched[0].reason, 'DEFAULT', 'C 会话外走默认 ALLOW');
// 截止时间分支：17:00 才开始，18:00 截断
const C2 = M.normalizeRule(Object.assign({}, JSON.parse(JSON.stringify(C)), {
  id: 'C2', segments: [Object.assign({}, C.segments[0], { startAt: '17:00', id: 'c2-pomo' })],
}));
d = decide(C2, clockAt('2026-10-24', 17, 59));
show('17:59 (17:00 开始)', '2026-10-24 17:59', d);
eq(d.decision, 'NORMAL_BLOCK', 'C deadline 前仍拦截');
eq(d.matched[0].naturalUnlockAt, tsAt('2026-10-24', 18, 0), 'C deadline 18:00 截断');
d = decide(C2, clockAt('2026-10-24', 18, 0));
show('18:00', '2026-10-24 18:00', d);
eq(d.decision, 'ALLOW', 'C deadline 后会话外放行');

// ── 示例 D ─────────────────────────────────────────────────────────────
console.log('\n示例 D：普通规则，每天 20:00–22:00 拦截游戏，可「填原因突破」并记录');
const D = M.normalizeRule({
  id: 'D', name: '游戏时段', domain: 'game.example',
  overrideConfig: { mode: 'reason', reasonMinChars: 10 },
  timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  segments: [{ id: 'd-game', kind: 'daily', state: 'BLOCK', start: '20:00', end: '22:00', days: null }],
  actionConfig: { countdownSeconds: 10, countdownScope: 'both' },
});
d = decide(D, clockAt('2026-10-24', 19, 59));
show('19:59', '2026-10-24 19:59', d);
eq(d.decision, 'ALLOW', 'D 19:59 放行');
d = decide(D, clockAt('2026-10-24', 20, 30));
show('20:30', '2026-10-24 20:30', d);
eq(d.decision, 'NORMAL_BLOCK', 'D 拦截');
eq(d.blockPage.overrideAllowed, true, 'D 可突破');
eq(d.blockPage.overrideMode, 'reason', 'D 页面级 reason');
eq(d.blockPage.overrideRequireReason, true, 'D 必须写原因');
eq(d.blockPage.overrideReasonMinChars, 10, 'D 原因至少 10 字');
const shortD = M.applyOverride(d, { now: tsAt('2026-10-24', 20, 31), reason: '太短' });
eq(shortD.ok, false, 'D 原因不足被拒');
eq(shortD.error, 'reasonTooShort', 'D 错误码 reasonTooShort');
eq(shortD.minChars, 10, 'D 返回 minChars');
const reasonD = '我需要查一下明天的课程安排';
const overriddenD = M.applyOverride(d, { now: tsAt('2026-10-24', 20, 31), reason: reasonD });
eq(overriddenD.ok, true, 'D 原因达标突破成功');
eq(d.overrideApplied, true, 'D 标记 overrideApplied');
eq(d.log.finalOutcome, 'OPENED_AFTER_OVERRIDE', 'D 终态 OPENED_AFTER_OVERRIDE');
eq(d.log.override && d.log.override.reason, reasonD, 'D 日志记录突破原因');
ok(Array.isArray(d.log.override && d.log.override.ruleIds) && d.log.override.ruleIds.indexOf('D') >= 0,
  'D 日志记录命中规则');
eq(d.log.blockingRuleIds, ['D'], 'D 一条主记录明细');
d = decide(D, clockAt('2026-10-24', 22, 0));
show('22:00', '2026-10-24 22:00', d);
eq(d.decision, 'ALLOW', 'D 22:00 自然解锁');

// ── 多规则合并（示例外补充）─────────────────────────────────────────────
console.log('\n补充：locked + reason 同时命中只出一个拦截页，取最严档');
const E = M.normalizeRule({
  id: 'E', name: '补充可突破规则', domain: 'douyin.com',
  overrideConfig: { mode: 'reason', reasonMinChars: 5 },
  timeModel: 'BLACKLIST', defaultState: 'BLOCK',
  segments: [], actionConfig: { countdownSeconds: 30 },
});
const multi = M.evaluateOpenRequest({
  target: { kind: 'domain', value: 'douyin.com' }, rules: [A, E],
  clock: clockAt('2026-10-24', 23, 0),
});
show('23:00 多规则', 'A + E', multi);
eq(multi.decision, 'NORMAL_BLOCK', '多规则仍是一个拦截页');
eq(multi.blockPage.overrideMode, 'locked', '多规则页面级取最严（locked）');
eq(multi.blockPage.overrideAllowed, false, '多规则不可突破');
eq(multi.blockPage.rules.length, 2, '合并拦截页列出两条');
eq(multi.log.pageShownCount, 1, '只展示一次');
const multiOverride = M.applyOverride(multi, { now: tsAt('2026-10-24', 23, 1), reason: '够长的原因' });
eq(multiOverride.ok, false, '多规则 locked 时突破被拒');
eq(multiOverride.error, 'OVERRIDE_NOT_ALLOWED', '多规则突破错误码');

// ── TIME_ANOMALY：没有突破入口 ─────────────────────────────────────────
console.log('\n补充：时间异常永远拒绝突破');
const anomalyClock = M.createClock({
  now: () => tsAt('2026-10-24', 12, 0), timezone: () => TZ,
  anomaly: () => ({ code: 'clock_backwards', expectedAt: tsAt('2026-10-24', 12, 0), actualAt: tsAt('2026-10-24', 11, 0), detectedAt: tsAt('2026-10-24', 12, 0) }),
});
const anomalyD = decide(D, anomalyClock);
show('时间异常', '2026-10-24 12:00', anomalyD);
eq(anomalyD.decision, 'TIME_ANOMALY', '时间异常判定');
eq(anomalyD.blockPage.overrideAllowed, false, '时间异常不可突破');
eq(anomalyD.blockPage.overrideMode, 'locked', '时间异常页面 locked');
const anomalyOverride = M.applyOverride(anomalyD, { now: tsAt('2026-10-24', 12, 0), reason: '够长的原因' });
eq(anomalyOverride.ok, false, '时间异常突破被拒');
eq(anomalyOverride.error, 'OVERRIDE_NOT_ALLOWED', '时间异常突破错误码');

// ── 阶段 2：5 类锁定走查 ────────────────────────────────────────────────
function clockAtRuntime(dateKey, hh, mm, ss, runtime) {
  return M.createClock({
    now: () => tsAt(dateKey, hh, mm, ss), timezone: () => TZ, anomaly: () => null,
    runtime: runtime || null,
  });
}

console.log('\n示例 E：番茄钟——每 25 分钟前 20 分钟放行，其余拦截');
const E2 = M.normalizeRule({
  id: 'E2', name: '番茄钟', domain: 'study.example', overrideConfig: { mode: 'locked' },
  lockType: 'POMODORO', pomodoro: { periodMins: 25, allowMins: 20, startAt: '00:00' },
});
d = decide(E2, clockAt('2026-10-24', 8, 5));
show('08:05', '2026-10-24 08:05', d);
eq(d.decision, 'ALLOW', 'E2 周期内放行段');
d = decide(E2, clockAt('2026-10-24', 8, 40));
show('08:40', '2026-10-24 08:40', d);
eq(d.decision, 'NORMAL_BLOCK', 'E2 周期内拦截段');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-24', 8, 45), 'E2 下一个周期开始放行（08:45）');
d = decide(E2, clockAt('2026-10-24', 8, 50));
show('08:50', '2026-10-24 08:50', d);
eq(d.decision, 'ALLOW', 'E2 下一周期放行段');

console.log('\n示例 F：倒计时闸门——每次打开等 N 秒，每天次数递增');
const F = M.normalizeRule({
  id: 'F', name: '打开闸门', domain: 'video.example', overrideConfig: { mode: 'open' },
  lockType: 'GATE', gate: { seconds: 30, incrementSeconds: 10, showDigits: false },
});
const gateClock1 = clockAtRuntime('2026-10-24', 12, 0, 0, (key) =>
  key === 'gate_F' ? { date: '2026-10-24', count: 1 } : null);
d = decide(F, gateClock1);
show('12:00 第 1 次', '2026-10-24 12:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'F 闸门页面拦截');
ok(!!d.blockPage.gate, 'F 页面模型带 gate');
eq(d.blockPage.gate.seconds, 30, 'F 第 1 次等 30 秒');
eq(d.blockPage.gate.showDigits, false, 'F 不显示数字');
eq(d.blockPage.gate.endsAt - d.now, 30000, 'F endsAt = now + 30s');
eq(d.blockPage.overrideAllowed, false, 'F 闸门页没有突破卡');
const gateClock3 = clockAtRuntime('2026-10-24', 12, 10, 0, (key) =>
  key === 'gate_F' ? { date: '2026-10-24', count: 3 } : null);
d = decide(F, gateClock3);
show('12:10 第 3 次', '2026-10-24 12:10', d);
eq(d.blockPage.gate.seconds, 50, 'F 第 3 次等 50 秒（每次 +10）');

console.log('\n示例 G：计划锁定——周历选中时段拦截（09:00–12:00）');
const G = M.normalizeRule({
  id: 'G', name: '上班时段锁定', domain: 'game.example', overrideConfig: { mode: 'locked' },
  lockType: 'SCHEDULE', schedule: { direction: 'lock' },
  segments: [{ id: 'g-work', kind: 'daily', state: 'BLOCK', start: '09:00', end: '12:00', days: null }],
});
d = decide(G, clockAt('2026-10-24', 10, 0));
show('10:00', '2026-10-24 10:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'G 选中时段拦截');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-24', 12, 0), 'G 12:00 自然解锁');
d = decide(G, clockAt('2026-10-24', 13, 0));
show('13:00', '2026-10-24 13:00', d);
eq(d.decision, 'ALLOW', 'G 非选中时段放行');

console.log('\n示例 H：锁定倒计时——每天 22:00 自动锁 60 分钟 + 立即锁定');
const H = M.normalizeRule({
  id: 'H', name: '夜间锁定', domain: 'shorts.example', overrideConfig: { mode: 'locked' },
  lockType: 'TIMED', timed: { scheduled: true, startAt: '22:00', durationMins: 60, days: null },
});
d = decide(H, clockAt('2026-10-24', 22, 30));
show('22:30', '2026-10-24 22:30', d);
eq(d.decision, 'NORMAL_BLOCK', 'H 每天固定时刻锁定');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-24', 23, 0), 'H 23:00 解除');
d = decide(H, clockAt('2026-10-24', 23, 30));
show('23:30', '2026-10-24 23:30', d);
eq(d.decision, 'ALLOW', 'H 锁定时段外放行');
const manualLockClock = clockAtRuntime('2026-10-24', 20, 5, 0, (key) =>
  key === 'timed_H' ? { until: tsAt('2026-10-24', 20, 35), startedAt: tsAt('2026-10-24', 20, 5) } : null);
d = decide(H, manualLockClock);
show('20:05 立即锁定', '2026-10-24 20:05', d);
eq(d.decision, 'NORMAL_BLOCK', 'H 立即锁定后拦截');
eq(d.matched[0].reason, 'MANUAL_LOCK', 'H reason MANUAL_LOCK');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-24', 20, 35), 'H 立即锁定到 20:35');

console.log('\n示例 I：限定时间——每天累计 30 分钟，用完锁到次日 00:00');
const I = M.normalizeRule({
  id: 'I', name: '每日 30 分钟', domain: 'feed.example', overrideConfig: { mode: 'open' },
  lockType: 'LIMIT', limit: { dailyMins: 30 },
});
d = decide(I, clockAtRuntime('2026-10-24', 12, 0, 0, (key) =>
  key === 'limit_I' ? { date: '2026-10-24', secs: 600 } : null));
show('已用 10/30 分钟', '2026-10-24 12:00', d);
eq(d.decision, 'ALLOW', 'I 未超额度放行');
eq(d.matched[0].reason, 'UNDER_LIMIT', 'I reason UNDER_LIMIT');
d = decide(I, clockAtRuntime('2026-10-24', 12, 0, 0, (key) =>
  key === 'limit_I' ? { date: '2026-10-24', secs: 1800 } : null));
show('已用 30/30 分钟', '2026-10-24 12:00', d);
eq(d.decision, 'NORMAL_BLOCK', 'I 额度用完拦截');
eq(d.matched[0].reason, 'LIMIT', 'I reason LIMIT');
eq(d.blockPage.naturalUnlockAt, tsAt('2026-10-25', 0, 0), 'I 锁到次日 00:00');
d = decide(I, clockAtRuntime('2026-10-24', 12, 0, 0, (key) =>
  key === 'limit_I' ? { date: '2026-10-23', secs: 1800 } : null));
show('昨天用满、今天还没用', '2026-10-24 12:00', d);
eq(d.decision, 'ALLOW', 'I 跨日归零后重新放行');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
