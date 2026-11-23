#!/usr/bin/env node
'use strict';
/*
 * 时间层纯函数测试（契约 §8.1 TL-01..26 + §8.2 PD-01..14 的正常 / 边界 / 异常）。
 *   node tools/test-rule-time.js
 * 使用注入时钟 + 固定时区 Asia/Shanghai；DST 用 America/New_York。
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-time.js'));

const {
  createClock, evaluateTimeLayer, evaluateSegment, resolvePeriodicPhase,
  buildPhaseTimeline, computeNextChange, withinEffectiveRange,
  buildPeriodicSession, normalizeRule, normalizeSegment,
} = self;

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}
function eq(a, b, label) {
  ok(a === b, label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')');
}

const TZ = 'Asia/Shanghai';
const NY = 'America/New_York';
function at(iso) { return Date.parse(iso + '+08:00'); }
function clockAt(iso, extra) {
  return createClock(Object.assign({ now: at(iso), timezone: TZ }, extra || {}));
}
function nyClock(epoch) { return createClock({ now: epoch, timezone: NY }); }

function ruleOf(o) {
  return normalizeRule(Object.assign({
    targets: [{ kind: 'domain', value: 'example.com' }],
    timeModel: 'BLACKLIST',
    defaultState: 'ALLOW',
  }, o));
}

// ── 基础规则 ──────────────────────────────────────────────────────────
const plainRule = ruleOf({ id: 'r_plain', name: '无段规则' });
const nightRule = ruleOf({
  id: 'r_night', name: '晚间禁刷', enforcement: 'ENFORCED',
  segments: [{ id: 'seg_night', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: null }],
});
const mondayCross = ruleOf({
  id: 'r_mon', segments: [{ id: 'seg_mon', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [1] }],
});
const emptyDays = ruleOf({
  id: 'r_nodays', segments: [{ id: 'seg_nodays', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [] }],
});
const wedDays = ruleOf({
  id: 'r_wed', segments: [{ id: 'seg_wed', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [3] }],
});
const onceRule = ruleOf({
  id: 'r_once',
  segments: [{
    id: 'seg_once', kind: 'once', state: 'BLOCK',
    startAt: at('2026-10-24T10:00:00'), endAt: at('2026-10-24T12:00:00'),
  }],
});
const datesRule = ruleOf({
  id: 'r_dates',
  segments: [{ id: 'seg_dates', kind: 'dates', state: 'BLOCK', dates: ['2026-10-24'], start: '22:00', end: '07:00' }],
});
const overlapRule = ruleOf({
  id: 'r_overlap',
  segments: [
    { id: 's_b1', kind: 'daily', state: 'BLOCK', start: '20:00', end: '23:00', days: null },
    { id: 's_a1', kind: 'daily', state: 'ALLOW', start: '19:00', end: '23:59', days: null },
  ],
});
const twoBlocks = ruleOf({
  id: 'r_two_blocks',
  segments: [
    { id: 't_b1', kind: 'daily', state: 'BLOCK', start: '20:00', end: '23:00', days: null },
    { id: 't_b2', kind: 'daily', state: 'BLOCK', start: '21:00', end: '22:00', days: null },
  ],
});
const whiteRule = ruleOf({
  id: 'r_white', timeModel: 'WHITELIST', defaultState: 'BLOCK',
  segments: [{ id: 'w_allow', kind: 'daily', state: 'ALLOW', start: '15:00', end: '15:15', days: null }],
});
const whiteEmpty = normalizeRule({
  id: 'r_white_empty', timeModel: 'WHITELIST',
  targets: [{ kind: 'domain', value: 'game.example' }],
});
const effRule = ruleOf({
  id: 'r_eff', effectiveFrom: '2026-10-24', effectiveTo: '2026-10-24',
});
const effFuture = ruleOf({ id: 'r_eff_future', effectiveFrom: '2026-10-26' });
const effBad = ruleOf({ id: 'r_eff_bad', effectiveFrom: '2026-10-25', effectiveTo: '2026-10-24' });
const disabledNight = ruleOf({
  id: 'r_disabled', enabled: false,
  segments: [{ id: 'd_night', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: null }],
});
const alwaysBlock = ruleOf({ id: 'r_always_block', defaultState: 'BLOCK' });

const anomalyObj = {
  code: 'clock_backwards', expectedAt: at('2026-10-24T12:00:00'),
  actualAt: at('2026-10-24T10:00:00'), detectedAt: at('2026-10-24T12:00:00'),
};

// ── 周期规则（示例 C 同构） ───────────────────────────────────────────
const pomoSegCfg = {
  id: 'pomo_seg', kind: 'periodic', state: 'BLOCK', startAt: '13:00',
  phases: [
    { name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 },
    { name: '短休息', kind: 'short_break', state: 'BLOCK', durationMins: 5 },
  ],
  longBreakEvery: 4,
  longBreak: { name: '长休息', kind: 'long_break', state: 'ALLOW', durationMins: 15 },
  cycles: 4,
  deadline: '18:00',
  repeat: 'daily',
  crossDay: false,
  onClockAnomaly: 'block',
  runtimeKey: 'k_pomo',
};
const pomoRule = normalizeRule({
  id: 'r_pomo', name: '番茄钟', enforcement: 'ENFORCED', timeModel: 'PERIODIC',
  defaultState: 'ALLOW',
  targets: [{ kind: 'domain', value: 'example.com' }],
  segments: [pomoSegCfg],
});
const pomoSeg = normalizeSegment(pomoSegCfg);

// 跨天会话（23:00 开始，4 × 25 分钟）
const crossSegCfg = {
  id: 'cross_seg', kind: 'periodic', state: 'BLOCK', startAt: '23:00',
  phases: [{ name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 }],
  cycles: 4, repeat: 'daily', crossDay: true, runtimeKey: 'k_cross',
  onClockAnomaly: 'block',
};
const crossRule = normalizeRule({
  id: 'r_cross', timeModel: 'PERIODIC', defaultState: 'ALLOW',
  targets: [{ kind: 'domain', value: 'example.com' }],
  segments: [crossSegCfg],
});
const crossSegNoDay = normalizeSegment(Object.assign({}, crossSegCfg, {
  id: 'cross_seg_2', crossDay: false, runtimeKey: 'k_cross_2',
}));

console.log('· createClock / 注入时钟');
eq(createClock({ now: 1234 }).now(), 1234, 'now 透传固定时刻');
{
  let t = 1000;
  const c = createClock({ now: () => t, timezone: TZ });
  eq(c.now(), 1000, 'now 支持函数');
  t = 2000;
  eq(c.now(), 2000, 'now 函数每次重新取值');
}
eq(clockAt('2026-10-24T12:00:00').timezone(), TZ, 'timezone 固定字符串');
eq(createClock({ now: 0, timezone: () => TZ }).timezone(), TZ, 'timezone 支持函数');
eq(clockAt('2026-10-24T12:00:00').anomaly(), null, 'anomaly 缺省为 null');
eq(clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj }).anomaly().code, 'clock_backwards', 'anomaly 支持函数');
eq(createClock({ now: 0, timezone: TZ, runtime: { k: { startedAt: 5 } } }).runtime('k').startedAt, 5, 'runtime 支持对象表');
eq(createClock({ now: 0, timezone: TZ, runtime: (k) => (k === 'a' ? { x: 1 } : null) }).runtime('a').x, 1, 'runtime 支持函数');
eq(createClock({ now: 0, timezone: TZ }).runtime('k'), null, 'runtime 未提供时返回 null');

console.log('· withinEffectiveRange');
eq(withinEffectiveRange(plainRule, at('2026-10-24T12:00:00'), TZ).active, true, '无有效日期 → 始终生效');
eq(withinEffectiveRange(effRule, at('2026-10-24T00:00:00'), TZ).active, true, 'effectiveFrom 当天 00:00 含当天');
eq(withinEffectiveRange(effRule, at('2026-10-24T23:59:59.999'), TZ).active, true, 'effectiveTo 当天 23:59:59.999 仍生效');
{
  const w = withinEffectiveRange(effRule, at('2026-10-25T00:00:00'), TZ);
  eq(w.active, false, 'effectiveTo 次日 00:00 失效');
  eq(w.reason, 'EFFECTIVE_TO', '失效原因 EFFECTIVE_TO');
}
{
  const w = withinEffectiveRange(effFuture, at('2026-10-24T12:00:00'), TZ);
  eq(w.reason, 'EFFECTIVE_FROM', '未到 effectiveFrom → EFFECTIVE_FROM');
  eq(w.startsAt, at('2026-10-26T00:00:00'), '未生效时给出开始时刻');
}
eq(withinEffectiveRange(effBad, at('2026-10-24T12:00:00'), TZ).reason, 'CONFIG_ERROR', 'from > to → CONFIG_ERROR');

console.log('· TL-01 BLACKLIST 默认 ALLOW');
{
  const r = evaluateTimeLayer(plainRule, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'ALLOW', 'TL-01 状态 ALLOW');
  eq(r.reason, 'DEFAULT', 'TL-01 原因 DEFAULT');
  eq(r.naturalUnlockAt, null, 'TL-01 naturalUnlockAt=null');
  eq(r.nextChangeAt, null, 'TL-01 无未来边界 nextChangeAt=null');
  eq(r.segmentId, null, 'TL-01 segmentId=null');
}

console.log('· TL-02..04 每日 22:00–07:00');
{
  const r = evaluateTimeLayer(nightRule, clockAt('2026-10-24T23:00:00'));
  eq(r.state, 'BLOCK', 'TL-02 23:00 BLOCK');
  eq(r.reason, 'SEGMENT', 'TL-02 原因 SEGMENT');
  eq(r.segmentId, 'seg_night', 'TL-02 segmentId');
  eq(r.naturalUnlockAt, at('2026-10-25T07:00:00'), 'TL-02 自然解锁次日 07:00');
  eq(r.nextChangeAt, at('2026-10-25T07:00:00'), 'TL-02 下一变化次日 07:00');
}
eq(evaluateTimeLayer(nightRule, clockAt('2026-10-25T07:00:00')).state, 'ALLOW', 'TL-03 07:00:00.000 结束边界不算命中');
eq(evaluateTimeLayer(nightRule, clockAt('2026-10-25T06:59:59.999')).state, 'BLOCK', 'TL-04 06:59:59.999 仍 BLOCK');

console.log('· TL-05..09 星期与跨天');
eq(evaluateTimeLayer(mondayCross, clockAt('2026-10-27T01:00:00')).state, 'BLOCK', 'TL-05 周一 22:00 开始，周二 01:00 仍 BLOCK（开始日规则）');
eq(evaluateTimeLayer(mondayCross, clockAt('2026-10-27T08:00:00')).state, 'ALLOW', 'TL-06 周二 08:00 已结束');
eq(evaluateTimeLayer(emptyDays, clockAt('2026-10-24T23:00:00')).state, 'ALLOW', 'TL-07 days=[] 永不命中');
eq(evaluateTimeLayer(nightRule, clockAt('2026-10-25T23:00:00')).state, 'BLOCK', 'TL-08 days=null 每天命中（周日）');
eq(evaluateTimeLayer(wedDays, clockAt('2026-10-26T23:00:00')).state, 'ALLOW', 'TL-09 非指定星期不命中（周一）');
eq(evaluateTimeLayer(wedDays, clockAt('2026-10-28T23:00:00')).state, 'BLOCK', 'TL-09 指定星期三命中');

console.log('· TL-10 once 单次窗口');
eq(evaluateTimeLayer(onceRule, clockAt('2026-10-24T09:59:59.999')).state, 'ALLOW', 'TL-10 once 开始前不命中');
eq(evaluateTimeLayer(onceRule, clockAt('2026-10-24T10:00:00')).state, 'BLOCK', 'TL-10 once 开始时刻命中');
eq(evaluateTimeLayer(onceRule, clockAt('2026-10-24T11:59:59.999')).state, 'BLOCK', 'TL-10 once 区间内命中');
eq(evaluateTimeLayer(onceRule, clockAt('2026-10-24T12:00:00')).state, 'ALLOW', 'TL-10 once 结束后不命中');
eq(evaluateTimeLayer(onceRule, clockAt('2026-10-24T13:00:00')).state, 'ALLOW', 'TL-10 once 结束后仍不命中');

console.log('· TL-11 dates 指定日期跨天');
eq(evaluateTimeLayer(datesRule, clockAt('2026-10-24T23:00:00')).state, 'BLOCK', 'TL-11 指定日期当晚命中');
eq(evaluateTimeLayer(datesRule, clockAt('2026-10-25T01:00:00')).state, 'BLOCK', 'TL-11 次日凌晨仍命中');
eq(evaluateTimeLayer(datesRule, clockAt('2026-10-23T01:00:00')).state, 'ALLOW', 'TL-11 非指定日期不命中');

console.log('· TL-12 / TL-13 重叠取 BLOCK');
{
  const r = evaluateTimeLayer(overlapRule, clockAt('2026-10-24T21:00:00'));
  eq(r.state, 'BLOCK', 'TL-12 BLOCK + ALLOW 重叠 → BLOCK');
  eq(r.segmentId, 's_b1', 'TL-12 segmentId 指向 BLOCK 段');
  eq(r.activeSegmentIds.length, 2, 'TL-12 两段都记为命中');
}
{
  const r = evaluateTimeLayer(twoBlocks, clockAt('2026-10-24T21:30:00'));
  eq(r.state, 'BLOCK', 'TL-13 两个 BLOCK 重叠 → BLOCK');
  eq(r.activeSegmentIds.length, 2, 'TL-13 两个 BLOCK 合并为一次判定');
  eq(new Set(r.activeSegmentIds).size, 2, 'TL-13 activeSegmentIds 不重复');
}

console.log('· TL-14..16 白名单');
{
  const r = evaluateTimeLayer(whiteRule, clockAt('2026-10-24T15:14:59.999'));
  eq(r.state, 'ALLOW', 'TL-14 白名单窗口内 15:14:59.999 ALLOW');
  eq(r.reason, 'SEGMENT', 'TL-14 命中 ALLOW 段');
  eq(r.segmentId, null, 'TL-14 ALLOW 命中时 segmentId=null');
}
{
  const r = evaluateTimeLayer(whiteRule, clockAt('2026-10-24T15:15:00.000'));
  eq(r.state, 'BLOCK', 'TL-15 窗口结束立即 BLOCK');
  eq(r.reason, 'DEFAULT', 'TL-15 回到 defaultState');
  eq(r.naturalUnlockAt, at('2026-10-25T15:00:00'), 'TL-15 自然解锁指向次日 15:00');
  eq(r.nextChangeAt, at('2026-10-25T15:00:00'), 'TL-15 下一变化指向次日 15:00');
}
{
  const r = evaluateTimeLayer(whiteEmpty, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'BLOCK', 'TL-16 白名单无 ALLOW 段 → defaultState=BLOCK');
  eq(r.reason, 'DEFAULT', 'TL-16 原因 DEFAULT');
  eq(r.nextChangeAt, null, 'TL-16 无未来边界');
}

console.log('· TL-17..21 effective 边界与关闭');
eq(evaluateTimeLayer(effRule, clockAt('2026-10-24T00:00:00.000')).state, 'ALLOW', 'TL-17 effectiveFrom 当天 00:00 生效');
{
  const r = evaluateTimeLayer(effRule, clockAt('2026-10-24T12:00:00'));
  eq(r.nextChangeAt, at('2026-10-25T00:00:00'), 'TL-17 生效期内下一变化 = 失效次日 00:00');
}
eq(evaluateTimeLayer(effRule, clockAt('2026-10-24T23:59:59.999')).state, 'ALLOW', 'TL-18 effectiveTo 当天 23:59:59.999 生效');
eq(evaluateTimeLayer(effRule, clockAt('2026-10-25T00:00:00')).state, 'INACTIVE', 'TL-19 超过 effectiveTo 次日 00:00 INACTIVE');
{
  const r = evaluateTimeLayer(effBad, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'INACTIVE', 'TL-20 from > to → INACTIVE');
  eq(r.reason, 'CONFIG_ERROR', 'TL-20 原因 CONFIG_ERROR');
}
{
  const r = evaluateTimeLayer(disabledNight, clockAt('2026-10-24T23:00:00'));
  eq(r.state, 'INACTIVE', 'TL-21 enabled=false → INACTIVE');
  eq(r.reason, 'DISABLED', 'TL-21 原因 DISABLED');
}
{
  const r = evaluateTimeLayer(effFuture, clockAt('2026-10-24T12:00:00'));
  eq(r.reason, 'EFFECTIVE_FROM', 'TL-17 未到生效日');
  eq(r.nextChangeAt, at('2026-10-26T00:00:00'), 'TL-17 未生效时 nextChangeAt=生效时刻');
}

console.log('· TL-22 时钟异常 fail-closed');
{
  const r = evaluateTimeLayer(nightRule, clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj }));
  eq(r.state, 'BLOCK', 'TL-22 时钟异常 → BLOCK');
  eq(r.reason, 'TIME_ANOMALY', 'TL-22 原因 TIME_ANOMALY');
  eq(r.naturalUnlockAt, null, 'TL-22 naturalUnlockAt=null');
  eq(r.nextChangeAt, null, 'TL-22 nextChangeAt=null');
  eq(r.anomaly.code, 'clock_backwards', 'TL-22 anomaly 透传');
  eq(evaluateTimeLayer(plainRule, clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj })).state, 'BLOCK', 'TL-22 即使默认 ALLOW 也 BLOCK');
  eq(evaluateTimeLayer(disabledNight, clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj })).reason, 'DISABLED', 'TL-22 关闭规则仍 INACTIVE（优先）');
}

console.log('· TL-23 / TL-24 DST（America/New_York）');
{
  // 2026-03-08 02:00 → 03:00 跳过，02:30 不存在 → 顺延到 03:00（EDT）
  const dstRule = ruleOf({
    id: 'r_dst_gap',
    segments: [{ id: 'dst_gap', kind: 'daily', state: 'BLOCK', start: '02:30', end: '04:00', days: null }],
  });
  const before = evaluateTimeLayer(dstRule, nyClock(Date.UTC(2026, 2, 8, 6, 30)));
  eq(before.state, 'ALLOW', 'TL-23 01:30 EST 窗口未开始');
  eq(before.nextChangeAt, Date.UTC(2026, 2, 8, 7, 0), 'TL-23 不存在时刻顺延到 03:00（07:00Z）');
  eq(evaluateTimeLayer(dstRule, nyClock(Date.UTC(2026, 2, 8, 7, 30))).state, 'BLOCK', 'TL-23 03:30 EDT 命中顺延窗口');
  eq(evaluateTimeLayer(dstRule, nyClock(Date.UTC(2026, 2, 8, 8, 0))).state, 'ALLOW', 'TL-23 04:00 窗口结束不命中');
}
{
  // 2026-11-01 01:00–02:00 重复，01:15 出现两次 → 取较早者，不重复命中
  const fallRule = ruleOf({
    id: 'r_dst_fall',
    segments: [{ id: 'dst_fall', kind: 'daily', state: 'BLOCK', start: '01:15', end: '01:45', days: null }],
  });
  const r = evaluateTimeLayer(fallRule, nyClock(Date.UTC(2026, 10, 1, 4, 30)));
  eq(r.nextChangeAt, Date.UTC(2026, 10, 1, 5, 15), 'TL-24 重复时刻取较早者（01:15 EDT=05:15Z）');
  eq(evaluateTimeLayer(fallRule, nyClock(Date.UTC(2026, 10, 1, 5, 20))).state, 'BLOCK', 'TL-24 第一次 01:20 命中');
  eq(evaluateTimeLayer(fallRule, nyClock(Date.UTC(2026, 10, 1, 5, 50))).state, 'ALLOW', 'TL-24 第一次 01:50 已结束');
  eq(evaluateTimeLayer(fallRule, nyClock(Date.UTC(2026, 10, 1, 6, 20))).state, 'ALLOW', 'TL-24 重复时刻不重复命中（第二次 01:20）');
}

console.log('· TL-25 下一状态切换计算');
{
  const r = evaluateTimeLayer(nightRule, clockAt('2026-10-24T21:59:00'));
  eq(r.nextChangeAt, at('2026-10-24T22:00:00'), 'TL-25 ALLOW→BLOCK 边界');
  eq(evaluateTimeLayer(nightRule, clockAt('2026-10-24T22:00:00')).state, 'BLOCK', 'TL-25 边界时刻已切换');
  eq(evaluateTimeLayer(nightRule, clockAt('2026-10-24T21:59:59.999')).state, 'ALLOW', 'TL-25 边界前 1ms 未切换');
  const nc = computeNextChange(nightRule, at('2026-10-24T21:59:00'), clockAt('2026-10-24T21:59:00'));
  eq(nc, at('2026-10-24T22:00:00'), 'TL-25 computeNextChange 返回边界');
  eq(evaluateTimeLayer(nightRule, clockAt('2026-10-24T23:00:00')).naturalUnlockAt, at('2026-10-25T07:00:00'), 'TL-25 跨天自然解锁边界');
}

console.log('· TL-26 无未来边界');
{
  const r = evaluateTimeLayer(alwaysBlock, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'BLOCK', 'TL-26 永久 BLOCK');
  eq(r.nextChangeAt, null, 'TL-26 无未来边界 nextChangeAt=null');
  eq(r.naturalUnlockAt, null, 'TL-26 naturalUnlockAt=null');
  eq(computeNextChange(alwaysBlock, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')), null, 'TL-26 computeNextChange=null');
}

console.log('· computeNextChange 入口');
eq(computeNextChange(disabledNight, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')), null, '关闭规则无下一变化');
eq(computeNextChange(nightRule, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj })), null, '时钟异常时不承诺下一变化');
eq(computeNextChange(effFuture, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')), at('2026-10-26T00:00:00'), '未生效规则返回生效时刻');
eq(computeNextChange(pomoRule, at('2026-10-24T13:12:00'), clockAt('2026-10-24T13:12:00')), at('2026-10-24T15:00:00'), '周期规则下一变化 = 长休息开始');

console.log('· evaluateSegment 直接调用');
{
  const onceSeg = normalizeSegment(onceRule.segments[0]);
  eq(evaluateSegment(onceSeg, clockAt('2026-10-24T10:00:00')) !== null, true, 'once 段区间内命中');
  eq(evaluateSegment(onceSeg, clockAt('2026-10-24T09:00:00')), null, 'once 段区间外返回 null');
  const dailySeg = normalizeSegment(nightRule.segments[0]);
  eq(evaluateSegment(dailySeg, clockAt('2026-10-24T23:00:00')).state, 'BLOCK', 'daily 段命中返回 BLOCK');
  eq(evaluateSegment(dailySeg, clockAt('2026-10-24T12:00:00')), null, 'daily 段未命中返回 null');
  const datesSeg = normalizeSegment(datesRule.segments[0]);
  eq(evaluateSegment(datesSeg, clockAt('2026-10-25T01:00:00')).state, 'BLOCK', 'dates 段跨天命中');
  const p = evaluateSegment(pomoSeg, clockAt('2026-10-24T13:12:00'));
  eq(p.state, 'BLOCK', 'periodic 段命中返回阶段状态');
  eq(p.phase.name, '专注', 'periodic 段返回阶段信息');
  eq(evaluateSegment({ kind: 'unknown' }, clockAt('2026-10-24T13:12:00')), null, '非法段返回 null');
}

console.log('· buildPhaseTimeline');
{
  const tl = buildPhaseTimeline(pomoSeg, { startAt: at('2026-10-24T13:00:00'), deadlineAt: at('2026-10-24T18:00:00') });
  eq(tl.length, 9, '时间线 = 4 轮 × 2 阶段 + 1 次长休息');
  eq(tl[0].name, '专注', '首阶段为专注');
  eq(tl[0].startAt, at('2026-10-24T13:00:00'), '首阶段开始 13:00');
  eq(tl[0].endAt, at('2026-10-24T13:25:00'), '首阶段结束 13:25');
  eq(tl[1].startAt, tl[0].endAt, '阶段边界首尾相接（半开区间）');
  eq(tl[tl.length - 1].kind, 'long_break', '最后阶段为长休息');
  eq(tl[tl.length - 1].endAt, at('2026-10-24T15:15:00'), '长休息结束 15:15');
  const cut = buildPhaseTimeline(pomoSeg, { startAt: at('2026-10-24T13:00:00'), deadlineAt: at('2026-10-24T13:40:00') });
  eq(cut[cut.length - 1].endAt, at('2026-10-24T13:40:00'), 'deadline 截断最后一个阶段');
  eq(cut.length, 3, 'deadline 截断后剔除空阶段');
}

console.log('· PD-01..05 周期阶段');
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:12:00'));
  eq(r.state, 'BLOCK', 'PD-01 13:12 专注 BLOCK');
  eq(r.phase.name, '专注', 'PD-01 阶段名');
  eq(r.phase.cycle, 1, 'PD-01 轮次 1');
  eq(r.phase.endsAt, at('2026-10-24T13:25:00'), 'PD-01 阶段结束 13:25');
  eq(r.naturalUnlockAt, at('2026-10-24T15:00:00'), 'PD-01 连续 BLOCK 的自然解锁 = 长休息开始');
}
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:25:00.000'));
  eq(r.state, 'BLOCK', 'PD-02 13:25:00.000 短休息 BLOCK');
  eq(r.phase.kind, 'short_break', 'PD-02 阶段类型短休息');
  eq(r.phase.cycle, 1, 'PD-02 仍在第 1 轮');
}
eq(evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:27:00')).state, 'BLOCK', 'PD-03 短休息 13:27 BLOCK');
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T15:05:00'));
  eq(r.state, 'ALLOW', 'PD-04 长休息 ALLOW');
  eq(r.phase.kind, 'long_break', 'PD-04 阶段类型长休息');
  eq(r.phase.cycle, 4, 'PD-04 长休息发生在第 4 轮之后');
  eq(r.phase.endsAt, at('2026-10-24T15:15:00'), 'PD-04 长休息结束 15:15');
}
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T14:50:00'));
  eq(r.phase.cycle, 4, 'PD-05 第 4 轮专注');
  eq(r.phase.name, '专注', 'PD-05 第 4 轮仍是专注阶段');
}

console.log('· PD-06..08 会话完成 / deadline / 半开边界');
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T15:20:00'));
  eq(r.state, 'ALLOW', 'PD-06 完成 cycles 后会话外 defaultState=ALLOW');
  eq(r.reason, 'DEFAULT', 'PD-06 原因 DEFAULT');
  eq(r.nextChangeAt, at('2026-10-25T13:00:00'), 'PD-06 下一变化 = 次日会话开始');
}
{
  const deadlineClock = clockAt('2026-10-24T17:59:00', {
    runtime: { k_pomo: { date: '2026-10-24', startedAt: at('2026-10-24T17:30:00'), pausedTotalMs: 0 } },
  });
  const r = evaluateTimeLayer(pomoRule, deadlineClock);
  eq(r.state, 'BLOCK', 'PD-07 deadline 前仍 BLOCK');
  eq(r.phase.kind, 'short_break', 'PD-07 17:59 落在被截断的短休息');
  eq(r.phase.endsAt, at('2026-10-24T18:00:00'), 'PD-07 deadline 截断阶段结束');
  const after = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T18:00:00', {
    runtime: { k_pomo: { date: '2026-10-24', startedAt: at('2026-10-24T17:30:00'), pausedTotalMs: 0 } },
  }));
  eq(after.state, 'ALLOW', 'PD-07 18:00 后会话外 ALLOW');
  eq(after.reason, 'DEFAULT', 'PD-07 18:00 后按 defaultState');
}
{
  const before = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:24:59.999'));
  eq(before.phase.name, '专注', 'PD-08 阶段边界前 1ms 仍属上一阶段');
  const edge = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:25:00.000'));
  eq(edge.phase.index, 1, 'PD-08 边界时刻属于下一阶段（半开区间）');
  eq(edge.phase.name, '短休息', 'PD-08 边界阶段名正确');
}

console.log('· PD-09 暂停 / 恢复');
{
  const pausedClock = clockAt('2026-10-24T13:40:00', {
    runtime: {
      k_pomo: {
        date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
        pausedAt: at('2026-10-24T13:10:00'), pausedTotalMs: 0,
      },
    },
  });
  const r = evaluateTimeLayer(pomoRule, pausedClock);
  eq(r.phase.name, '专注', 'PD-09 暂停期间阶段冻结在专注');
  eq(r.phase.paused, true, 'PD-09 暂停标记');
  eq(r.phase.elapsedMs, 10 * 60000, 'PD-09 暂停期间 active elapsed 冻结在 10 分钟');

  const resumed = clockAt('2026-10-24T13:40:00', {
    runtime: {
      k_pomo: {
        date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
        pausedAt: null, pausedTotalMs: 30 * 60000,
      },
    },
  });
  const r2 = evaluateTimeLayer(pomoRule, resumed);
  eq(r2.phase.name, '专注', 'PD-09 恢复后仍按 active elapsed 定位专注');
  eq(r2.phase.endsAt, at('2026-10-24T13:55:00'), 'PD-09 恢复后阶段整体平移 30 分钟');
  const r3 = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:56:00', {
    runtime: {
      k_pomo: {
        date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
        pausedAt: null, pausedTotalMs: 30 * 60000,
      },
    },
  }));
  eq(r3.phase.name, '短休息', 'PD-09 平移后 13:56 进入短休息（不跳阶段）');
}

console.log('· PD-10 休眠唤醒重定位 + skippedPhases');
{
  const wakeClock = clockAt('2026-10-24T14:02:00', {
    runtime: {
      k_pomo: {
        date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
        pausedAt: null, pausedTotalMs: 0, lastSeenAt: at('2026-10-24T13:05:00'),
      },
    },
  });
  const r = evaluateTimeLayer(pomoRule, wakeClock);
  eq(r.phase.cycle, 3, 'PD-10 唤醒后重定位到第 3 轮专注');
  eq(r.phase.name, '专注', 'PD-10 唤醒后阶段正确');
  const rec = buildPeriodicSession(pomoSeg, wakeClock);
  eq(rec.skippedPhases.length, 3, 'PD-10 记录被跨过的 3 个阶段');
  eq(rec.skippedPhases[0].kind, 'short_break', 'PD-10 第一个跳过阶段为短休息');
  eq(rec.skippedPhases[2].kind, 'short_break', 'PD-10 第三个跳过阶段为短休息');
}

console.log('· PD-11 跨天会话');
{
  const r = evaluateTimeLayer(crossRule, clockAt('2026-10-25T00:10:00'));
  eq(r.state, 'BLOCK', 'PD-11 跨天会话次日凌晨 BLOCK');
  eq(r.phase.cycle, 3, 'PD-11 次日凌晨属于第 3 轮');
  eq(r.phase.sessionDate, '2026-10-24', 'PD-11 会话归属开始日 2026-10-24');
  eq(evaluateTimeLayer(crossRule, clockAt('2026-10-25T02:00:00')).state, 'ALLOW', 'PD-11 会话结束后 ALLOW');
  eq(evaluateTimeLayer(crossSegNoDayRule(), clockAt('2026-10-25T00:10:00')).state, 'ALLOW', 'PD-11 crossDay=false 时次日不认');
}
function crossSegNoDayRule() {
  return normalizeRule({
    id: 'r_cross_noday', timeModel: 'PERIODIC', defaultState: 'ALLOW',
    targets: [{ kind: 'domain', value: 'example.com' }],
    segments: [crossSegNoDay],
  });
}

console.log('· PD-12 手动改系统时间 fail-closed');
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:12:00', { anomaly: () => anomalyObj }));
  eq(r.state, 'BLOCK', 'PD-12 时钟异常时周期规则 BLOCK');
  eq(r.reason, 'TIME_ANOMALY', 'PD-12 原因 TIME_ANOMALY');
  eq(r.naturalUnlockAt, null, 'PD-12 不承诺自动解除');
  const pauseSeg = normalizeSegment(Object.assign({}, pomoSegCfg, { onClockAnomaly: 'pause' }));
  const frozen = resolvePeriodicPhase(pauseSeg, at('2026-10-24T14:00:00'), TZ, {
    date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
    clockAnomalyAt: at('2026-10-24T13:10:00'), pausedTotalMs: 0,
  });
  eq(frozen.name, '专注', 'PD-12 onClockAnomaly=pause 时冻结在异常时刻（不推进）');
  eq(frozen.paused, true, 'PD-12 暂停标记');
}

console.log('· PD-13 中断 / 提前解锁边界');
{
  const r = evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:12:00'));
  eq(r.phase.endsAt, at('2026-10-24T13:25:00'), 'PD-13 grant 只能封顶到本阶段结束');
  ok(r.naturalUnlockAt >= r.phase.endsAt, 'PD-13 自然解锁不早于本阶段结束');
}

console.log('· PD-14 会话记录字段');
{
  const rec = buildPeriodicSession(pomoSeg, clockAt('2026-10-24T13:12:00'));
  eq(rec.date, '2026-10-24', 'PD-14 会话归属日期');
  eq(rec.startedAt, at('2026-10-24T13:00:00'), 'PD-14 会话开始时刻');
  eq(rec.deadlineAt, at('2026-10-24T18:00:00'), 'PD-14 deadline');
  eq(rec.phases.length, 9, 'PD-14 阶段列表齐全');
  eq(rec.current.name, '专注', 'PD-14 当前阶段');
  eq(rec.completed, false, 'PD-14 未完成会话');
  eq(rec.skippedPhases.length, 0, 'PD-14 无跳过阶段');
  ok(rec.phases.every((p) => typeof p.startAt === 'number' && typeof p.endAt === 'number' && p.state), 'PD-14 每阶段都有起止与状态');
  const done = buildPeriodicSession(pomoSeg, clockAt('2026-10-24T15:20:00'));
  eq(done.completed, true, 'PD-14 完成 cycles 后 completed=true');
  eq(done.current, null, 'PD-14 完成后无当前阶段');
  const interrupted = buildPeriodicSession(pomoSeg, clockAt('2026-10-24T13:12:00'), {
    date: '2026-10-24', startedAt: at('2026-10-24T13:00:00'),
    interruptedAt: at('2026-10-24T13:12:00'), interruptReason: 'early_unlock',
  });
  eq(interrupted.interruptedAt, at('2026-10-24T13:12:00'), 'PD-14 记录中断时刻');
  eq(interrupted.interruptReason, 'early_unlock', 'PD-14 记录中断原因');
}

console.log('· 阶段 2 · 番茄钟 POMODORO');
const pomoRuleXY = ruleOf({
  id: 'r_pomo_xy', lockType: 'POMODORO',
  pomodoro: { periodMins: 5, allowMins: 3, startAt: '00:00' },
});
{
  const r = evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'ALLOW', '番茄钟周期起点放行');
  eq(r.reason, 'SEGMENT', '番茄钟原因 SEGMENT');
  eq(r.nextChangeAt, at('2026-10-24T12:03:00'), '下一变化 = pos==allowMins');
  eq(r.naturalUnlockAt, null, '放行时无自然解锁');
  eq(r.segmentId, null, '番茄钟没有段 id');
}
eq(evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T12:02:59.999')).state, 'ALLOW', '毫秒级边界前 1ms 仍放行');
eq(evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T12:03:00.000')).state, 'BLOCK', '放行结束立即拦截');
{
  const r = evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T12:04:59.999'));
  eq(r.state, 'BLOCK', '拦截段最后 1ms 仍拦截');
  eq(r.naturalUnlockAt, at('2026-10-24T12:05:00'), '自然解锁 = 下一个周期起点');
  eq(r.nextChangeAt, at('2026-10-24T12:05:00'), 'nextChangeAt 同为下一周期起点');
}
eq(evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T12:05:00.000')).state, 'ALLOW', '新周期起点放行');
const pomoAnchor = ruleOf({
  id: 'r_pomo_anchor', lockType: 'POMODORO',
  pomodoro: { periodMins: 10, allowMins: 4, startAt: '09:00' },
});
eq(evaluateTimeLayer(pomoAnchor, clockAt('2026-10-24T09:03:00')).state, 'ALLOW', '起点后 3 分钟放行');
eq(evaluateTimeLayer(pomoAnchor, clockAt('2026-10-24T09:04:00')).state, 'BLOCK', '起点后 4 分钟拦截');
eq(evaluateTimeLayer(pomoAnchor, clockAt('2026-10-24T09:10:00')).state, 'ALLOW', '起点后 10 分钟回到放行');
eq(evaluateTimeLayer(pomoAnchor, clockAt('2026-10-24T09:02:59.999')).state, 'ALLOW', '起点偏移下仍然毫秒级');
// 跨天：起点 00:00、周期 5 分钟 → 23:58 拦截，下一周期起点 = 次日 00:00
{
  const r = evaluateTimeLayer(pomoRuleXY, clockAt('2026-10-24T23:58:00'));
  eq(r.state, 'BLOCK', '跨天前仍拦截');
  eq(r.naturalUnlockAt, at('2026-10-25T00:00:00'), '跨天自然解锁 = 次日 00:00');
}
eq(computeNextChange(pomoRuleXY, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')),
  at('2026-10-24T12:03:00'), 'computeNextChange 支持番茄钟');
// DST 前跳：2026-03-08 02:00 不存在 → 边界顺延到 03:00 EDT
const pomoDst = normalizeRule({
  id: 'r_pomo_dst', lockType: 'POMODORO',
  pomodoro: { periodMins: 60, allowMins: 30, startAt: '01:00' },
  targets: [{ kind: 'domain', value: 'example.com' }],
});
{
  const r = evaluateTimeLayer(pomoDst, nyClock(Date.UTC(2026, 2, 8, 6, 45))); // 01:45 EST
  eq(r.state, 'BLOCK', 'DST 前跳 01:45 拦截');
  eq(r.naturalUnlockAt, Date.UTC(2026, 2, 8, 7, 0), 'DST 不存在边界顺延到 03:00 EDT');
  eq(evaluateTimeLayer(pomoDst, nyClock(Date.UTC(2026, 2, 8, 7, 10))).state, 'ALLOW', '03:10 EDT 放行');
}
// DST 回拨：2026-11-01 01:10 EST（第二次）→ 下一个 01:30 取 now 之后那一次
{
  const r = evaluateTimeLayer(pomoDst, nyClock(Date.UTC(2026, 10, 1, 6, 10)));
  eq(r.state, 'ALLOW', '回拨后第二次 01:10 仍放行');
  eq(r.nextChangeAt, Date.UTC(2026, 10, 1, 6, 30), '重复时段取 now 之后的 01:30');
}

console.log('· 阶段 2 · 闸门 GATE');
const gateRuleT = ruleOf({
  id: 'r_gate_t', lockType: 'GATE',
  gate: { seconds: 10, incrementSeconds: 5, showDigits: true },
});
{
  const r = evaluateTimeLayer(gateRuleT, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'BLOCK', '闸门恒拦');
  eq(r.reason, 'GATE', '闸门原因 GATE');
  eq(r.nextChangeAt, null, '闸门无下一变化');
  eq(r.naturalUnlockAt, null, '闸门无自然解锁');
  eq(r.activeSegmentIds.length, 0, '闸门没有命中段');
}
eq(computeNextChange(gateRuleT, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')),
  null, 'computeNextChange 闸门返回 null');
eq(evaluateTimeLayer(ruleOf({ id: 'r_gate_off', lockType: 'GATE', enabled: false, gate: { seconds: 10 } }),
  clockAt('2026-10-24T12:00:00')).state, 'INACTIVE', '关闭的闸门仍 INACTIVE');
eq(evaluateTimeLayer(gateRuleT, clockAt('2026-10-24T12:00:00', { anomaly: () => anomalyObj })).reason,
  'TIME_ANOMALY', '时钟异常优先于闸门');

console.log('· 阶段 2 · 限定时间 LIMIT');
const limitRuleT = ruleOf({ id: 'r_limit_t', lockType: 'LIMIT', limit: { dailyMins: 30 } });
{
  const r = evaluateTimeLayer(limitRuleT, clockAt('2026-10-24T12:00:00'));
  eq(r.state, 'ALLOW', '没有运行态 = 0 秒 → 放行');
  eq(r.reason, 'UNDER_LIMIT', '原因 UNDER_LIMIT');
  eq(r.nextChangeAt, null, '额度内无下一变化');
}
{
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'limit_r_limit_t': { date: '2026-10-24', secs: 1799 } },
  });
  eq(evaluateTimeLayer(limitRuleT, c).state, 'ALLOW', '差 1 秒未到额度仍放行');
}
{
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'limit_r_limit_t': { date: '2026-10-24', secs: 1800 } },
  });
  const r = evaluateTimeLayer(limitRuleT, c);
  eq(r.state, 'BLOCK', '额度用尽 BLOCK');
  eq(r.reason, 'LIMIT', '原因 LIMIT');
  eq(r.naturalUnlockAt, at('2026-10-25T00:00:00'), '锁到次日 00:00');
  eq(r.nextChangeAt, at('2026-10-25T00:00:00'), 'nextChangeAt 同为次日 00:00');
}
{
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'limit_r_limit_t': { date: '2026-10-23', secs: 99999 } },
  });
  eq(evaluateTimeLayer(limitRuleT, c).state, 'ALLOW', '跨天运行态视为 0 秒');
}
{
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: (k) => (k === 'limit_r_limit_t' ? { date: '2026-10-24', secs: 1800 } : null),
  });
  eq(evaluateTimeLayer(limitRuleT, c).reason, 'LIMIT', 'runtime 支持函数形态');
}
eq(computeNextChange(limitRuleT, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00', {
  runtime: { 'limit_r_limit_t': { date: '2026-10-24', secs: 1800 } },
})), at('2026-10-25T00:00:00'), 'computeNextChange 限定时间 = 次日 00:00');
eq(computeNextChange(limitRuleT, at('2026-10-24T12:00:00'), clockAt('2026-10-24T12:00:00')),
  null, '额度内 computeNextChange=null');

console.log('· 阶段 2 · 锁定倒计时 TIMED');
const timedRuleT = ruleOf({
  id: 'r_timed_t', lockType: 'TIMED',
  timed: { scheduled: true, startAt: '22:00', durationMins: 60, days: null },
});
{
  const r = evaluateTimeLayer(timedRuleT, clockAt('2026-10-24T22:30:00'));
  eq(r.state, 'BLOCK', '定时段内拦截');
  eq(r.naturalUnlockAt, at('2026-10-24T23:00:00'), '定时段结束解锁');
  eq(evaluateTimeLayer(timedRuleT, clockAt('2026-10-24T21:59:00')).state, 'ALLOW', '定时段前放行');
  eq(evaluateTimeLayer(timedRuleT, clockAt('2026-10-24T23:00:00')).state, 'ALLOW', '定时段结束放行');
}
{
  const until = at('2026-10-24T12:30:00');
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'timed_r_timed_t': { until, startedAt: at('2026-10-24T12:00:00') } },
  });
  const r = evaluateTimeLayer(timedRuleT, c);
  eq(r.state, 'BLOCK', '立即锁定强制 BLOCK');
  eq(r.reason, 'MANUAL_LOCK', '原因 MANUAL_LOCK');
  eq(r.naturalUnlockAt, until, '锁到 until');
  eq(r.nextChangeAt, until, 'nextChangeAt=until');
  eq(computeNextChange(timedRuleT, at('2026-10-24T12:00:00'), c), until, 'computeNextChange=until');
}
{
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'timed_r_timed_t': { until: at('2026-10-24T11:59:00') } },
  });
  eq(evaluateTimeLayer(timedRuleT, c).state, 'ALLOW', '过期运行态不再锁定');
}
// 跨天：23:00 锁 120 分钟 → 次日 00:30 拦截、01:00 解除
const timedCrossT = ruleOf({
  id: 'r_timed_cross', lockType: 'TIMED',
  timed: { scheduled: true, startAt: '23:00', durationMins: 120, days: null },
});
{
  const r = evaluateTimeLayer(timedCrossT, clockAt('2026-10-25T00:30:00'));
  eq(r.state, 'BLOCK', '跨天定时段次日凌晨拦截');
  eq(r.naturalUnlockAt, at('2026-10-25T01:00:00'), '跨天定时段 01:00 解除');
  eq(evaluateTimeLayer(timedCrossT, clockAt('2026-10-25T01:00:00')).state, 'ALLOW', '跨天定时段结束放行');
}
{
  const manualOnly = ruleOf({ id: 'r_timed_manual', lockType: 'TIMED', timed: { scheduled: false, durationMins: 30 } });
  eq(evaluateTimeLayer(manualOnly, clockAt('2026-10-24T12:00:00')).state, 'ALLOW', '仅手动锁定平时放行');
  const c = clockAt('2026-10-24T12:00:00', {
    runtime: { 'timed_r_timed_manual': { until: at('2026-10-24T12:30:00') } },
  });
  eq(evaluateTimeLayer(manualOnly, c).state, 'BLOCK', '仅手动锁定也能锁');
}

console.log('· 阶段 2 · 计划锁定 SCHEDULE');
const schedLockT = normalizeRule({
  id: 'r_sched_t', lockType: 'SCHEDULE', schedule: { direction: 'lock' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [1] }],
  targets: [{ kind: 'domain', value: 'example.com' }],
});
eq(evaluateTimeLayer(schedLockT, clockAt('2026-10-26T23:00:00')).state, 'BLOCK', '计划锁定：周一 23:00 拦截');
eq(evaluateTimeLayer(schedLockT, clockAt('2026-10-26T12:00:00')).state, 'ALLOW', '计划锁定：窗口外放行');
{
  const r = evaluateTimeLayer(schedLockT, clockAt('2026-10-27T01:00:00'));
  eq(r.state, 'BLOCK', '计划锁定：跨天凌晨仍拦截');
  eq(r.naturalUnlockAt, at('2026-10-27T07:00:00'), '计划锁定：跨天自然解锁 07:00');
}
const schedAllowT = normalizeRule({
  id: 'r_sched_allow_t', lockType: 'SCHEDULE', schedule: { direction: 'allow' },
  segments: [{ kind: 'daily', state: 'ALLOW', start: '15:00', end: '16:00' }],
  targets: [{ kind: 'domain', value: 'example.com' }],
});
eq(evaluateTimeLayer(schedAllowT, clockAt('2026-10-24T15:30:00')).state, 'ALLOW', '计划锁定 allow：窗口内放行');
{
  const r = evaluateTimeLayer(schedAllowT, clockAt('2026-10-24T20:00:00'));
  eq(r.state, 'BLOCK', '计划锁定 allow：窗口外拦截');
  eq(r.naturalUnlockAt, at('2026-10-25T15:00:00'), '计划锁定 allow：次日窗口放行');
}
eq(computeNextChange(schedLockT, at('2026-10-26T12:00:00'), clockAt('2026-10-26T12:00:00')),
  at('2026-10-26T22:00:00'), 'computeNextChange 支持计划锁定');

console.log('· 阶段 2 · lockType 空时旧行为不变');
{
  const r = evaluateTimeLayer(nightRule, clockAt('2026-10-24T23:00:00'));
  eq(r.state, 'BLOCK', '旧规则仍按 timeModel + segments 判定');
  eq(r.naturalUnlockAt, at('2026-10-25T07:00:00'), '旧规则自然解锁不变');
  eq(evaluateTimeLayer(pomoRule, clockAt('2026-10-24T13:12:00')).phase.name, '专注', '旧周期规则阶段不变');
}


console.log('\n· 阶段 3 · 内容屏蔽 CONTENT（不是导航锁）');
{
  const r = normalizeRule({
    id: 'r-content', name: '内容', domain: 'x.com', lockType: 'CONTENT',
    content: { keywords: ['推荐'], scrollFriction: { enabled: true, screens: 3 } },
  });
  const t = evaluateTimeLayer(r, clockAt('2026-10-24T12:00:00'));
  eq(t.state, 'INACTIVE', '内容屏蔽时间层 INACTIVE');
  eq(t.reason, 'CONTENT_ONLY', '内容屏蔽 reason=CONTENT_ONLY');
  eq(t.nextChangeAt, null, '内容屏蔽没有下一切换');
  eq(t.naturalUnlockAt, null, '内容屏蔽没有自然解锁');
  eq(computeNextChange(r, clockAt('2026-10-24T12:00:00').now(), clockAt('2026-10-24T12:00:00')), null, '内容屏蔽 computeNextChange=null');
}
console.log('');
console.log(fail === 0 ? ('全部通过：' + pass + ' 项断言') : (pass + ' 通过 / ' + fail + ' 失败'));
process.exit(fail === 0 ? 0 : 1);
