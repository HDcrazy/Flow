#!/usr/bin/env node
'use strict';
/*
 * 规则摘要 / 24h 时间轴 / 当前生效面板的纯函数测试。
 *   node tools/test-rule-summary.js
 * 覆盖契约 §8.5 SM-01..08，外加无段、未生效、时间异常、次数用尽、周期跨天等边界。
 * 固定时区 Asia/Shanghai，所有时间戳显式注入，不读 Date.now()。
 */
const fs = require('fs');
const path = require('path');

globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-summary.js'));

const {
  epochForLocal, hhmmToMins, normalizeRule, normalizeSegment,
  buildRuleSummary, buildTimelineModel, buildActiveRulesPanel,
  formatDuration, formatClock, formatTimeRange,
  RULE_SUMMARY_STATUS_KEY,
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
function includes(haystack, needle, label) {
  ok(String(haystack).indexOf(needle) >= 0,
    label + '  (未找到 ' + JSON.stringify(needle) + '，实际 ' + JSON.stringify(haystack) + ')');
}
function excludes(haystack, needle, label) {
  ok(String(haystack).indexOf(needle) < 0, label + '  (不应出现 ' + JSON.stringify(needle) + ')');
}

// ── 固定时钟 / 数据 ───────────────────────────────────────────────────
const TZ = 'Asia/Shanghai';
const at = (dateKey, hhmm) => epochForLocal(dateKey, hhmmToMins(hhmm), TZ);
const clockAt = (ts) => ({
  now: () => ts,
  timezone: () => TZ,
  anomaly: () => null,
});
const DAY_START = at('2026-10-24', '00:00');
const DAY_END = at('2026-10-25', '00:00');

function tr(over) {
  const base = {
    state: 'ALLOW', reason: 'DEFAULT', segmentId: null, activeSegmentIds: [],
    nextChangeAt: null, naturalUnlockAt: null, phase: null, anomaly: null,
  };
  Object.keys(over || {}).forEach((k) => { base[k] = over[k]; });
  return base;
}

// 示例 A：每天 22:00–07:00 不可突破地拦截抖音，密码每天 1 次
function ruleA(over) {
  return Object.assign({
    id: 'r_night_douyin',
    name: '晚间禁刷抖音',
    enabled: true,
    targets: [{ kind: 'domain', value: 'douyin.com', match: 'suffix' }],
    overrideConfig: { mode: 'locked' },
    timeModel: 'BLACKLIST',
    defaultState: 'ALLOW',
    segments: [{
      id: 'seg_night', kind: 'daily', state: 'BLOCK',
      start: '22:00', end: '07:00', days: null,
    }],
    effectiveFrom: null,
    effectiveTo: null,
    unlockConfig: {
      enabled: true, methods: ['password'], dailyLimit: 1, cooldownMins: 0,
      exemptionMins: 5, scope: 'segment',
      password: { algo: 'PBKDF2-SHA256', iterations: 10000, salt: 's', hash: 'h' },
    },
    actionConfig: { countdownSeconds: 0 },
  }, over || {});
}

// 示例 B：白名单，每天 15:00–15:15 允许使用，其余时间不可突破
function ruleB(over) {
  return Object.assign({
    id: 'r_free_app',
    name: '每日 15 分钟自由使用',
    enabled: true,
    targets: [{ kind: 'app', value: 'com.example.game' }],
    overrideConfig: { mode: 'locked' },
    timeModel: 'WHITELIST',
    defaultState: 'BLOCK',
    segments: [{
      id: 'seg_free', kind: 'daily', state: 'ALLOW',
      start: '15:00', end: '15:15', days: null,
    }],
    unlockConfig: { enabled: false },
  }, over || {});
}

// 示例 C：番茄钟，4 轮，每 4 轮长休息，18:00 截止
function ruleC(over) {
  return Object.assign({
    id: 'r_pomodoro',
    name: '番茄钟',
    enabled: true,
    targets: [{ kind: 'domain', value: 'douyin.com' }],
    overrideConfig: { mode: 'locked' },
    timeModel: 'PERIODIC',
    defaultState: 'ALLOW',
    segments: [{
      id: 'seg_pomo', kind: 'periodic', state: 'BLOCK',
      startAt: '13:00',
      phases: [
        { name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 },
        { name: '短休息', kind: 'short_break', state: 'BLOCK', durationMins: 5 },
      ],
      longBreakEvery: 4,
      longBreak: { name: '长休息', kind: 'long_break', state: 'ALLOW', durationMins: 15 },
      cycles: 4,
      deadline: '18:00',
    }],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1 },
  }, over || {});
}

// 示例 D：需原因的规则，20:00–22:00 拦游戏 + 倒计时 + 原因最少 10 字
function ruleD(over) {
  return Object.assign({
    id: 'r_game',
    name: '游戏时段',
    enabled: true,
    targets: [{ kind: 'domain', value: 'game.example' }],
    overrideConfig: { mode: 'reason', reasonMinChars: 10 },
    timeModel: 'BLACKLIST',
    defaultState: 'ALLOW',
    segments: [{
      id: 'seg_game', kind: 'daily', state: 'BLOCK',
      start: '20:00', end: '22:00', days: null,
    }],
    actionConfig: {
      countdownSeconds: 10,
    },
    unlockConfig: { enabled: false },
  }, over || {});
}

const nowA = at('2026-10-24', '23:14');
const unlockA = at('2026-10-25', '07:00');
const trA = tr({
  state: 'BLOCK', reason: 'SEGMENT', segmentId: 'seg_night',
  activeSegmentIds: ['seg_night'], nextChangeAt: unlockA, naturalUnlockAt: unlockA,
});

// ── 0. 模块形态 ───────────────────────────────────────────────────────
console.log('· 模块形态');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'rule-summary.js'), 'utf8');
// 去掉注释后再查：文件头注释里会提到这两个禁用项
const srcCode = src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');
ok(srcCode.indexOf('chrome.') < 0, '不依赖 chrome.*');
ok(srcCode.indexOf('Date.now') < 0, '不直接读 Date.now()');
eq(typeof buildRuleSummary, 'function', '导出 buildRuleSummary');
eq(typeof formatDuration, 'function', '导出 formatDuration');
eq(typeof formatClock, 'function', '导出 formatClock');
eq(typeof formatTimeRange, 'function', '导出 formatTimeRange');
eq(typeof buildTimelineModel, 'function', '导出 buildTimelineModel');
eq(typeof buildActiveRulesPanel, 'function', '导出 buildActiveRulesPanel');
eq(RULE_SUMMARY_STATUS_KEY.BLOCK, 'ruleSummaryStatusBlocking', '导出状态 key 常量');

// ── SM-01 黑名单 / 不可突破摘要 ──────────────────────────────────────
console.log('· SM-01 黑名单 / 不可突破摘要');
const sA = buildRuleSummary(ruleA(), trA, { now: nowA, timezone: TZ });
eq(sA.badge, '不可突破', 'SM-01 徽章');
eq(sA.status, '拦截中', 'SM-01 当前状态');
eq(sA.statusKey, 'ruleSummaryStatusBlocking', 'SM-01 statusKey');
eq(sA.summary,
  '不可突破：每天 22:00–07:00 拦截 douyin.com；当前拦截中，07:00 后自动解除（还剩 7 小时 46 分）。',
  'SM-01 完整摘要文案');
includes(sA.summary, '不可突破', 'SM-01 含不可突破');
excludes(sA.summary, '强制', 'SM-01 不再出现「强制」文案');
includes(sA.summary, '每天 22:00–07:00 拦截', 'SM-01 含时段与拦截');
includes(sA.summary, '当前拦截中', 'SM-01 含当前拦截中');
includes(sA.summary, '07:00 后自动解除', 'SM-01 含自然解锁时间');
eq(sA.nextChangeText, '07:00 后自动解除（还剩 7 小时 46 分）', 'SM-01 nextChangeText');
eq(sA.unlockText, '密码 · 今日剩余 1 次', 'SM-01 提前解锁剩余次数');
eq(sA.overrideText, '不可突破', 'SM-01 突破档位说明');
eq(Object.keys(sA).sort().join(','),
  'badge,lockType,nextChangeText,overrideText,status,statusKey,summary,typeText,unlockText',
  'SM-01 返回字段稳定（阶段 2 增加 lockType / typeText）');
eq(sA.lockType, '', '旧规则摘要 lockType 为空');
eq(sA.typeText, '', '旧规则摘要没有类型名');

const trAllowA = tr({ state: 'ALLOW', reason: 'DEFAULT', nextChangeAt: at('2026-10-24', '22:00') });
const sAAllow = buildRuleSummary(ruleA(), trAllowA, { now: at('2026-10-24', '21:59'), timezone: TZ });
eq(sAAllow.status, '放行中', 'SM-01 放行中状态');
eq(sAAllow.statusKey, 'ruleSummaryStatusAllowing', 'SM-01 放行 statusKey');
eq(sAAllow.nextChangeText, '22:00 起拦截（还剩 1 分）', 'SM-01 放行期下一切换');
includes(sAAllow.summary, '当前放行中，22:00 起拦截', 'SM-01 放行摘要尾句');
const sANoNow = buildRuleSummary(ruleA(), trA, { timezone: TZ });
eq(sANoNow.nextChangeText, '07:00 后自动解除', 'SM-01 无 now 时省略剩余时间');
excludes(sANoNow.summary, '还剩', 'SM-01 无 now 时不出现剩余时间');
const sAClock = buildRuleSummary(ruleA(), trA, { clock: clockAt(nowA) });
eq(sAClock.nextChangeText, '07:00 后自动解除（还剩 7 小时 46 分）', 'SM-01 可从 opts.clock 取 now 与 timezone');
const sAEx = buildRuleSummary(ruleA({ exceptions: ['safe.example'] }), trA, { now: nowA, timezone: TZ });
includes(sAEx.summary, '例外：safe.example 不受此规则控制', 'SM-01 规则级对象白名单进入摘要');

// ── SM-02 白名单摘要 ──────────────────────────────────────────────────
console.log('· SM-02 白名单摘要');
const trBAllow = tr({ state: 'ALLOW', reason: 'SEGMENT', segmentId: 'seg_free', nextChangeAt: at('2026-10-24', '15:15') });
const sB = buildRuleSummary(ruleB(), trBAllow, { now: at('2026-10-24', '15:14'), timezone: TZ });
eq(sB.badge, '不可突破', 'SM-02 徽章');
includes(sB.summary, '每天 15:00–15:15 允许使用', 'SM-02 含允许使用时段');
includes(sB.summary, '其余时间拦截', 'SM-02 含其余时间拦截');
includes(sB.summary, 'com.example.game', 'SM-02 含对象');
eq(sB.status, '放行中', 'SM-02 窗口内放行中');
eq(sB.nextChangeText, '15:15 起拦截（还剩 1 分）', 'SM-02 窗口结束后立即拦截');
const trBBlock = tr({
  state: 'BLOCK', reason: 'DEFAULT',
  nextChangeAt: at('2026-10-25', '15:00'), naturalUnlockAt: at('2026-10-25', '15:00'),
});
const sBBlock = buildRuleSummary(ruleB(), trBBlock, { now: at('2026-10-24', '15:15'), timezone: TZ });
eq(sBBlock.status, '拦截中', 'SM-02 窗口结束回到拦截');
includes(sBBlock.summary, '15:00 后自动解除', 'SM-02 自然解锁指向次日 15:00');
const ruleBNoWindow = ruleB({ segments: [] });
const sBNoWindow = buildRuleSummary(ruleBNoWindow, tr({ state: 'BLOCK', reason: 'DEFAULT' }), { now: nowA, timezone: TZ });
includes(sBNoWindow.summary, '没有放行时段，全天拦截', 'SM-02 无 ALLOW 段文案');

// ── SM-03 周期摘要 ────────────────────────────────────────────────────
console.log('· SM-03 周期摘要');
const phaseC = {
  cycle: 2, name: '专注', kind: 'focus', index: 2,
  startAt: at('2026-10-24', '13:30'), endsAt: at('2026-10-24', '13:55'),
};
const trC = tr({
  state: 'BLOCK', reason: 'PERIODIC_PHASE', segmentId: 'seg_pomo',
  activeSegmentIds: ['seg_pomo'], nextChangeAt: phaseC.endsAt, phase: phaseC,
});
const sC = buildRuleSummary(ruleC(), trC, { now: at('2026-10-24', '13:37'), timezone: TZ });
eq(sC.badge, '不可突破', 'SM-03 徽章');
includes(sC.summary, '专注 25 分 → 短休息 5 分', 'SM-03 含阶段结构');
includes(sC.summary, '每 4 轮长休息 15 分', 'SM-03 含长休息');
includes(sC.summary, '18:00 截止', 'SM-03 含 deadline');
includes(sC.summary, '当前第 2 轮专注（剩 18 分）', 'SM-03 含轮次 / 阶段 / 剩余');
eq(sC.nextChangeText, '13:55 后阶段结束（还剩 18 分）', 'SM-03 阶段结束时间');
eq(sC.status, '拦截中', 'SM-03 当前拦截中');
const phaseCBreak = {
  cycle: 4, name: '长休息', kind: 'long_break', index: 9,
  startAt: at('2026-10-24', '15:00'), endsAt: at('2026-10-24', '15:15'),
};
const sCBreak = buildRuleSummary(ruleC(), tr({
  state: 'ALLOW', reason: 'PERIODIC_PHASE', phase: phaseCBreak, nextChangeAt: phaseCBreak.endsAt,
}), { now: at('2026-10-24', '15:05'), timezone: TZ });
eq(sCBreak.status, '放行中', 'SM-03 长休息放行');
includes(sCBreak.summary, '当前第 4 轮长休息（剩 10 分）', 'SM-03 长休息剩余时间');
// 示例 D：普通规则文案要点
const sD = buildRuleSummary(ruleD(), tr({
  state: 'BLOCK', reason: 'SEGMENT', segmentId: 'seg_game',
  nextChangeAt: at('2026-10-24', '22:00'), naturalUnlockAt: at('2026-10-24', '22:00'),
}), { now: at('2026-10-24', '20:30'), timezone: TZ });
eq(sD.badge, '需原因', '示例 D 需原因徽章');
eq(sD.overrideText, '需写原因（至少 10 字）', '示例 D 突破档位说明');
includes(sD.summary, '每天 20:00–22:00 拦截 game.example', '示例 D 含时段与对象');
includes(sD.summary, '当前拦截中', '示例 D 当前拦截中');
includes(sD.summary, '22:00 后自动解除（还剩 1 小时 30 分）', '示例 D 自然解锁');
eq(sD.unlockText, '无提前解锁', '示例 D 普通规则无提前解锁');
const sDOpen = buildRuleSummary(ruleD({ overrideConfig: { mode: 'open' } }), tr({
  state: 'BLOCK', reason: 'SEGMENT', segmentId: 'seg_game',
  nextChangeAt: at('2026-10-24', '22:00'), naturalUnlockAt: at('2026-10-24', '22:00'),
}), { now: at('2026-10-24', '20:30'), timezone: TZ });
eq(sDOpen.badge, '可突破', 'SM-03 可突破徽章');
eq(sDOpen.overrideText, '可突破限制', 'SM-03 可突破说明');
const sDReasonNoMin = buildRuleSummary(ruleD({ overrideConfig: { mode: 'reason', reasonMinChars: 0 } }), trA,
  { now: nowA, timezone: TZ });
eq(sDReasonNoMin.badge, '需原因', 'SM-03 reasonMinChars=0 仍是需原因');
eq(sDReasonNoMin.overrideText, '需写原因', 'SM-03 未设最少字数时的说明');

// ── SM-04 未生效摘要 ─────────────────────────────────────────────────
console.log('· SM-04 未生效摘要');
const sDisabled = buildRuleSummary(ruleA({ enabled: false }), tr({ state: 'INACTIVE', reason: 'DISABLED' }), { now: nowA, timezone: TZ });
eq(sDisabled.status, '未生效', 'SM-04 已关闭状态');
eq(sDisabled.statusKey, 'ruleSummaryStatusInactive', 'SM-04 未生效 statusKey');
includes(sDisabled.summary, '当前未生效（已关闭）', 'SM-04 已关闭原因');
eq(sDisabled.nextChangeText, '已关闭', 'SM-04 已关闭 nextChangeText');
const sNotStarted = buildRuleSummary(ruleA({ effectiveFrom: '2026-11-01' }), tr({ state: 'INACTIVE', reason: 'EFFECTIVE_FROM', nextChangeAt: at('2026-11-01', '00:00') }), { now: nowA, timezone: TZ });
includes(sNotStarted.summary, '当前未生效（未开始）', 'SM-04 未开始原因');
const sExpired = buildRuleSummary(ruleA({ effectiveTo: '2026-10-01' }), tr({ state: 'INACTIVE', reason: 'EFFECTIVE_TO' }), { now: nowA, timezone: TZ });
includes(sExpired.summary, '当前未生效（已过期）', 'SM-04 已过期原因');
const sConfigError = buildRuleSummary(ruleA(), tr({ state: 'INACTIVE', reason: 'CONFIG_ERROR' }), { now: nowA, timezone: TZ });
includes(sConfigError.summary, '当前未生效（配置异常）', 'SM-04 配置异常原因');

// ── SM-05 时间异常摘要 ───────────────────────────────────────────────
console.log('· SM-05 时间异常摘要');
const anomaly = { code: 'clock_backwards', expectedAt: nowA, actualAt: nowA - 300000, detectedAt: nowA };
const sAnomaly = buildRuleSummary(ruleA(), tr({
  state: 'BLOCK', reason: 'TIME_ANOMALY', anomaly, naturalUnlockAt: null, nextChangeAt: null,
}), { now: nowA, timezone: TZ });
includes(sAnomaly.summary, '系统时间异常', 'SM-05 摘要含系统时间异常');
includes(sAnomaly.summary, '已暂停判定', 'SM-05 摘要给出暂停说明');
includes(sAnomaly.nextChangeText, '系统时间异常', 'SM-05 nextChangeText 含异常');
excludes(sAnomaly.summary, '后自动解除', 'SM-05 不承诺自然解锁时间');
eq(sAnomaly.status, '拦截中', 'SM-05 fail-closed 拦截中');

// ── SM-06 提前解锁剩余次数 ───────────────────────────────────────────
console.log('· SM-06 提前解锁剩余次数');
const sExhausted = buildRuleSummary(ruleA(), trA, { now: nowA, timezone: TZ, unlock: { remainingToday: 0 } });
eq(sExhausted.unlockText, '密码 · 今日次数已用完', 'SM-06 次数用尽文案');
const sCooldown = buildRuleSummary(ruleA(), trA, {
  now: nowA, timezone: TZ,
  unlock: { remainingToday: 1, cooldownUntil: nowA + 120000 },
});
eq(sCooldown.unlockText, '密码 · 冷却中（剩 2 分）', 'SM-06 冷却剩余时间');
const sUsed = buildRuleSummary(ruleA({ unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 2 } }), trA, {
  now: nowA, timezone: TZ, unlock: { successCountToday: 1 },
});
eq(sUsed.unlockText, '密码 · 今日剩余 1 次', 'SM-06 按已用次数扣减');
const sTwoMethods = buildRuleSummary(ruleA({ unlockConfig: { enabled: true, methods: ['password', 'payment_mock'], dailyLimit: 2 } }), trA, { now: nowA, timezone: TZ });
eq(sTwoMethods.unlockText, '密码 / 模拟缴费 · 今日剩余 2 次', 'SM-06 多解锁方式');
const sUnlockDisabled = buildRuleSummary(ruleA({ unlockConfig: { enabled: false } }), trA, { now: nowA, timezone: TZ });
eq(sUnlockDisabled.unlockText, '无提前解锁', 'SM-06 无解锁能力');
const sUnlockZeroLimit = buildRuleSummary(ruleA({ unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 0 } }), trA, { now: nowA, timezone: TZ });
eq(sUnlockZeroLimit.unlockText, '密码 · 今日次数已用完', 'SM-06 dailyLimit=0 视为用尽');
// 普通规则开了提前解锁也要显示能力（拦截页对普通拦截同样给解锁入口）。
const sNormalUnlock = buildRuleSummary(ruleD({
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1 },
}), tr({ state: 'BLOCK', reason: 'SEGMENT', naturalUnlockAt: at('2026-10-24', '22:00') }),
{ now: at('2026-10-24', '20:30'), timezone: TZ });
eq(sNormalUnlock.unlockText, '密码 · 今日剩余 1 次', '普通规则也显示提前解锁次数');
const sEarly = buildRuleSummary(ruleA(), tr({
  state: 'ALLOW', reason: 'EARLY_UNLOCK', naturalUnlockAt: at('2026-10-25', '07:00'),
  nextChangeAt: at('2026-10-24', '23:19'), grantUntil: at('2026-10-24', '23:19'),
}), { now: nowA, timezone: TZ });
includes(sEarly.summary, '提前解锁至 23:19', '提前解锁状态写进摘要');
eq(sEarly.status, '放行中', '提前解锁时状态为放行中');
eq(sEarly.nextChangeText, '提前解锁至 23:19', '提前解锁时「下一切换」是 grant 到期');

// ── SM-07 时间轴 ─────────────────────────────────────────────────────
console.log('· SM-07 时间轴');
const tA = buildTimelineModel(ruleA(), clockAt(nowA), {});
eq(tA.startAt, DAY_START, 'SM-07 当日 00:00 起点');
eq(tA.endAt, DAY_END, 'SM-07 次日 00:00 终点');
eq(tA.cursor, nowA, 'SM-07 当前游标');
eq(tA.phase, null, 'SM-07 非周期规则无 phase');
eq(tA.cycle, null, 'SM-07 非周期规则无 cycle');
eq(tA.overrideMode, 'locked', 'SM-07 时间轴面板带突破档位');
eq(tA.overrideText, '不可突破', 'SM-07 时间轴面板带突破文案');
eq(tA.segments.length, 3, 'SM-07 跨天段拆成 3 段');
eq(tA.segments[0].state, 'BLOCK', 'SM-07 凌晨命中昨天开始的跨天段');
eq(tA.segments[0].startAt, DAY_START, 'SM-07 首段从 00:00 开始');
eq(tA.segments[0].endAt, at('2026-10-24', '07:00'), 'SM-07 跨天段 07:00 结束');
eq(tA.segments[0].label, '拦截', 'SM-07 BLOCK 段标签');
eq(tA.segments[0].segmentId, 'seg_night', 'SM-07 BLOCK 段 segmentId');
eq(tA.segments[1].state, 'ALLOW', 'SM-07 日间放行');
eq(tA.segments[1].label, '放行', 'SM-07 ALLOW 段标签');
eq(tA.segments[1].segmentId, null, 'SM-07 默认段无 segmentId');
eq(tA.segments[2].startAt, at('2026-10-24', '22:00'), 'SM-07 晚间 22:00 起拦截');
eq(tA.segments[2].endAt, DAY_END, 'SM-07 末段到 24:00');
ok(tA.segments.every((s) => s.endAt > s.startAt), 'SM-07 每段时长 > 0');
ok(tA.segments.every((s, i) => i === 0 || s.startAt === tA.segments[i - 1].endAt), 'SM-07 段之间连续无缝隙');

const tB = buildTimelineModel(ruleB(), clockAt(at('2026-10-24', '15:14')), {});
eq(tB.segments.length, 3, 'SM-07 白名单窗口切 3 段');
eq(tB.segments[1].state, 'ALLOW', 'SM-07 白名单窗口放行');
eq(tB.segments[1].startAt, at('2026-10-24', '15:00'), 'SM-07 白名单窗口 15:00 开始');
eq(tB.segments[1].endAt, at('2026-10-24', '15:15'), 'SM-07 白名单窗口 15:15 结束');

const nowC = at('2026-10-24', '13:12');
const tC = buildTimelineModel(ruleC(), clockAt(nowC), {});
eq(tC.cursor, nowC, 'SM-07 周期游标');
ok(!!tC.phase, 'SM-07 周期阶段存在');
eq(tC.phase.name, '专注', 'SM-07 当前阶段名');
eq(tC.phase.kind, 'focus', 'SM-07 当前阶段类型');
eq(tC.phase.cycle, 1, 'SM-07 当前轮次');
eq(tC.phase.endsAt, at('2026-10-24', '13:25'), 'SM-07 阶段结束时刻');
eq(tC.cycle, 1, 'SM-07 顶层 cycle');
const cBlock = tC.segments.filter((s) => s.state === 'BLOCK');
eq(cBlock.length, 1, 'SM-07 连续 BLOCK 阶段合并');
eq(cBlock[0].startAt, at('2026-10-24', '13:00'), 'SM-07 会话 13:00 开始拦截');
eq(cBlock[0].endAt, at('2026-10-24', '15:00'), 'SM-07 4 轮结束 15:00（长休息前）');
eq(cBlock[0].segmentId, 'seg_pomo', 'SM-07 周期段 segmentId');
const cLong = tC.segments.filter((s) => s.label === '长休息');
eq(cLong.length, 1, 'SM-07 长休息段存在');
eq(cLong[0].state, 'ALLOW', 'SM-07 长休息放行');
eq(cLong[0].startAt, at('2026-10-24', '15:00'), 'SM-07 长休息 15:00 开始');
eq(cLong[0].endAt, at('2026-10-24', '15:15'), 'SM-07 长休息 15:15 结束');
ok(tC.segments.every((s) => s.endAt > s.startAt), 'SM-07 周期每段时长 > 0');

const nowCBreak = at('2026-10-24', '15:05');
const tCBreak = buildTimelineModel(ruleC(), clockAt(nowCBreak), {});
eq(tCBreak.phase.name, '长休息', 'SM-07 长休息阶段识别');
eq(tCBreak.phase.cycle, 4, 'SM-07 长休息归第 4 轮');
eq(tCBreak.cycle, 4, 'SM-07 长休息顶层 cycle');

// 周期跨天：23:00 开始、crossDay=true，次日凌晨仍能定位到阶段
const ruleCrossDay = ruleC({
  id: 'r_pomo_cross',
  segments: [{
    id: 'seg_pomo_cross', kind: 'periodic', state: 'BLOCK',
    startAt: '23:00', crossDay: true,
    phases: [
      { name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 60 },
      { name: '短休息', kind: 'short_break', state: 'ALLOW', durationMins: 30 },
    ],
    longBreakEvery: 0, longBreak: null, cycles: 1, deadline: null,
  }],
});
const crossNow = at('2026-10-25', '00:10');
const tCross = buildTimelineModel(ruleCrossDay, clockAt(crossNow), {});
ok(!!tCross.phase, 'SM-07 周期跨天次日仍有阶段');
eq(tCross.phase.name, '短休息', 'SM-07 周期跨天阶段名');
eq(tCross.phase.cycle, 1, 'SM-07 周期跨天轮次');
eq(tCross.phase.endsAt, at('2026-10-25', '00:30'), 'SM-07 周期跨天阶段结束');
eq(tCross.segments[0].startAt, at('2026-10-25', '00:00'), 'SM-07 周期跨天时间轴从 00:00 开始');
eq(tCross.segments[0].endAt, at('2026-10-25', '00:30'), 'SM-07 周期跨天首段到 00:30');
eq(tCross.segments[0].label, '短休息', 'SM-07 周期跨天首段标签');

// 跨天：周一段，周二凌晨仍 BLOCK
const ruleMonday = {
  id: 'r_monday', name: '周一晚间', enabled: true,
  targets: [{ kind: 'domain', value: 'monday.example' }],
  overrideConfig: { mode: 'open' }, timeModel: 'BLACKLIST', defaultState: 'ALLOW',
  segments: [{ id: 'seg_mon', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [1] }],
};
const tTuesday = buildTimelineModel(ruleMonday, clockAt(at('2026-10-27', '01:00')), {});
eq(tTuesday.segments.length, 2, 'SM-07 周二凌晨跨天段只有 BLOCK + ALLOW');
eq(tTuesday.segments[0].state, 'BLOCK', 'SM-07 周一段周二凌晨仍拦截');
eq(tTuesday.segments[0].startAt, at('2026-10-27', '00:00'), 'SM-07 周二段从 00:00 开始');
eq(tTuesday.segments[0].endAt, at('2026-10-27', '07:00'), 'SM-07 周二 07:00 结束');
const tuesdayNoon = at('2026-10-27', '08:00');
const tTuesdayNoon = buildTimelineModel(ruleMonday, clockAt(tuesdayNoon), {});
const noonSeg = tTuesdayNoon.segments.find((s) => tuesdayNoon >= s.startAt && tuesdayNoon < s.endAt);
eq(noonSeg && noonSeg.state, 'ALLOW', 'SM-07 周二 08:00 不再命中周一段');

// days=[] 永不生效
const ruleNever = ruleA({ segments: [{ id: 'seg_never', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [] }] });
const tNever = buildTimelineModel(ruleNever, clockAt(nowA), {});
eq(tNever.segments.length, 1, 'SM-07 days=[] 只有默认段');
eq(tNever.segments[0].state, 'ALLOW', 'SM-07 days=[] 默认放行');
const sNever = buildRuleSummary(ruleNever, trA, { now: nowA, timezone: TZ });
includes(sNever.summary, '不拦截', 'SM-07 days=[] 摘要不写成每天拦截');
excludes(sNever.summary, '每天 22:00', 'SM-07 days=[] 摘要不出现每日时段');

// 无段 / 默认全拦
const tEmpty = buildTimelineModel(ruleA({ segments: [] }), clockAt(nowA), {});
eq(tEmpty.segments.length, 1, 'SM-07 无段只有整日一段');
eq(tEmpty.segments[0].endAt, DAY_END, 'SM-07 无段覆盖整日');
const sEmpty = buildRuleSummary(ruleA({ segments: [] }), tr({ state: 'ALLOW' }), { now: nowA, timezone: TZ });
includes(sEmpty.summary, '不拦截 douyin.com', 'SM-07 无段摘要文案');
const tAlwaysBlock = buildTimelineModel(ruleA({ segments: [], defaultState: 'BLOCK' }), clockAt(nowA), {});
eq(tAlwaysBlock.segments.length, 1, 'SM-07 默认全拦整日一段');
eq(tAlwaysBlock.segments[0].state, 'BLOCK', 'SM-07 默认全拦状态');
const sAlwaysBlock = buildRuleSummary(ruleA({ segments: [], defaultState: 'BLOCK' }), tr({ state: 'BLOCK' }), { now: nowA, timezone: TZ });
includes(sAlwaysBlock.summary, '没有放行时段，全天拦截', 'SM-07 默认全拦摘要');

// once / dates 段
const ruleOnce = ruleA({
  segments: [{
    id: 'seg_once', kind: 'once', state: 'BLOCK',
    startAt: at('2026-10-24', '10:00'), endAt: at('2026-10-24', '11:00'),
  }],
});
const tOnce = buildTimelineModel(ruleOnce, clockAt(nowA), {});
eq(tOnce.segments.length, 3, 'SM-07 once 段切 3 段');
eq(tOnce.segments[1].state, 'BLOCK', 'SM-07 once 区间内拦截');
eq(tOnce.segments[1].startAt, at('2026-10-24', '10:00'), 'SM-07 once 开始');
eq(tOnce.segments[1].endAt, at('2026-10-24', '11:00'), 'SM-07 once 结束');
const ruleDates = ruleA({
  segments: [{
    id: 'seg_dates', kind: 'dates', state: 'BLOCK',
    dates: ['2026-10-24'], start: '09:00', end: '10:00',
  }],
});
const tDates = buildTimelineModel(ruleDates, clockAt(nowA), {});
eq(tDates.segments.length, 3, 'SM-07 dates 段切 3 段');
eq(tDates.segments[1].startAt, at('2026-10-24', '09:00'), 'SM-07 dates 开始');

// 周期 deadline 截断
const ruleDeadline = ruleC({
  segments: [{
    id: 'seg_pomo_deadline', kind: 'periodic', state: 'BLOCK',
    startAt: '17:30',
    phases: [
      { name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 },
      { name: '短休息', kind: 'short_break', state: 'BLOCK', durationMins: 5 },
    ],
    longBreakEvery: 0, longBreak: null, cycles: 4, deadline: '18:00',
  }],
});
const tDeadline = buildTimelineModel(ruleDeadline, clockAt(at('2026-10-24', '17:58')), {});
const dBlock = tDeadline.segments.filter((s) => s.state === 'BLOCK');
eq(dBlock.length, 1, 'SM-07 deadline 截断后仍一段 BLOCK');
eq(dBlock[0].startAt, at('2026-10-24', '17:30'), 'SM-07 deadline 会话 17:30 开始');
eq(dBlock[0].endAt, at('2026-10-24', '18:00'), 'SM-07 deadline 18:00 截断');
eq(tDeadline.phase.name, '短休息', 'SM-07 deadline 前最后阶段');
eq(tDeadline.phase.endsAt, at('2026-10-24', '18:00'), 'SM-07 截断后阶段结束于 deadline');

// opts.stateAt：权威时间层注入
let stateAtCalls = 0;
const tInjected = buildTimelineModel(ruleA(), clockAt(nowA), {
  stateAt: () => { stateAtCalls++; return 'BLOCK'; },
});
eq(tInjected.segments.length, 1, 'SM-07 stateAt 注入合并为一段');
eq(tInjected.segments[0].state, 'BLOCK', 'SM-07 stateAt 注入状态生效');
ok(stateAtCalls > 0, 'SM-07 stateAt 被调用');

// ── SM-08 当前生效面板 ───────────────────────────────────────────────
console.log('· SM-08 当前生效面板');
const ruleNightSoft = ruleA({
  id: 'r_night_soft', name: '夜间软拦', overrideConfig: { mode: 'open' },
  unlockConfig: { enabled: false },
});
const trNightSoft = tr({
  state: 'BLOCK', reason: 'SEGMENT',
  nextChangeAt: at('2026-10-24', '23:00'), naturalUnlockAt: at('2026-10-24', '23:00'),
});
const trGameAllow = tr({ state: 'ALLOW', nextChangeAt: at('2026-10-24', '20:00') });
const panel = buildActiveRulesPanel([
  { rule: ruleA(), timeResult: trA },
  { rule: ruleNightSoft, timeResult: trNightSoft },
  { rule: ruleD(), timeResult: trGameAllow },
]);
eq(panel.length, 2, 'SM-08 按对象合并（同域两条并一行）');
eq(panel[0].target, 'douyin.com', 'SM-08 对象名');
eq(panel[0].state, '拦截中', 'SM-08 最严格状态');
eq(panel[0].ruleName, '晚间禁刷抖音', 'SM-08 展示 locked 代表规则');
eq(panel[0].overrideMode, 'locked', 'SM-08 展示最严格突破档位');
eq(panel[0].overrideText, '不可突破', 'SM-08 突破档位文案');
eq(panel[0].nextChangeAt, unlockA, 'SM-08 对象整体解禁取较晚的 07:00');
eq(panel[0].lockType, '', 'SM-08 旧规则面板 lockType 为空');
eq(panel[0].typeText, '', 'SM-08 旧规则面板没有类型名');
eq(Object.keys(panel[0]).sort().join(','),
  'lockType,nextChangeAt,overrideMode,overrideText,ruleName,state,target,typeText',
  'SM-08 返回字段稳定（阶段 2 增加 lockType / typeText）');
eq(panel[1].target, 'game.example', 'SM-08 第二个对象');
eq(panel[1].state, '放行中', 'SM-08 放行对象状态');
eq(panel[1].ruleName, '—', 'SM-08 放行行不展示命中规则');
eq(panel[1].overrideMode, null, 'SM-08 放行行无突破档位');
eq(panel[1].overrideText, '', 'SM-08 放行行无突破文案');
eq(panel[1].nextChangeAt, at('2026-10-24', '20:00'), 'SM-08 放行对象下一切换');

// locked ALLOW + reason BLOCK：ALLOW 不覆盖 BLOCK
const panelStrict = buildActiveRulesPanel([
  { rule: ruleB(), timeResult: tr({ state: 'ALLOW', nextChangeAt: at('2026-10-24', '15:15') }) },
  {
    rule: ruleD({ targets: [{ kind: 'app', value: 'com.example.game' }] }),
    timeResult: tr({ state: 'BLOCK', naturalUnlockAt: at('2026-10-24', '22:00') }),
  },
]);
eq(panelStrict.length, 1, 'SM-08 同对象合并为一行');
eq(panelStrict[0].state, '拦截中', 'SM-08 ALLOW 不覆盖 BLOCK');
eq(panelStrict[0].overrideMode, 'reason', 'SM-08 代表规则取 BLOCK 那条的突破档位');
eq(panelStrict[0].ruleName, '游戏时段', 'SM-08 代表规则名');

// compose 明细（rule + 拍平状态）直接进面板
const panelFlat = buildActiveRulesPanel([
  { rule: ruleD(), target: 'flat.example', state: 'BLOCK', naturalUnlockAt: at('2026-10-24', '21:00') },
  { target: 'plain.example', ruleName: '手写规则', state: 'BLOCK', overrideMode: 'locked', naturalUnlockAt: at('2026-10-24', '21:30') },
]);
eq(panelFlat.length, 2, 'SM-08 支持拍平明细条目');
eq(panelFlat[0].target, 'flat.example', 'SM-08 拍平条目对象');
eq(panelFlat[0].state, '拦截中', 'SM-08 拍平条目状态');
eq(panelFlat[0].overrideMode, 'reason', 'SM-08 拍平条目突破档位');
eq(panelFlat[1].ruleName, '手写规则', 'SM-08 纯明细条目规则名');
eq(panelFlat[1].overrideMode, 'locked', 'SM-08 纯明细条目突破档位');
eq(panelFlat[1].overrideText, '不可突破', 'SM-08 纯明细条目突破文案');

const panelInactive = buildActiveRulesPanel([
  { rule: ruleA({ enabled: false }), timeResult: tr({ state: 'INACTIVE', reason: 'DISABLED' }) },
]);
eq(panelInactive.length, 1, 'SM-08 未生效对象也占一行');
eq(panelInactive[0].state, '未生效', 'SM-08 未生效状态');
eq(panelInactive[0].nextChangeAt, null, 'SM-08 未生效无切换时间');
eq(buildActiveRulesPanel([]).length, 0, 'SM-08 空输入返回空数组');

// ── 格式化工具 ───────────────────────────────────────────────────────
console.log('· 格式化工具');
eq(formatClock(at('2026-10-24', '07:00'), TZ), '07:00', 'formatClock 本地时间');
eq(formatClock(at('2026-10-24', '23:00'), 'UTC'), '15:00', 'formatClock 按时区换算');
eq(formatClock(null, TZ), '', 'formatClock 空值返回空串');
eq(formatDuration(0), '0 秒', 'formatDuration 0');
eq(formatDuration(-1000), '0 秒', 'formatDuration 负数钳到 0');
eq(formatDuration(44999), '45 秒', 'formatDuration 秒向上取整');
eq(formatDuration(750000), '12 分 30 秒', 'formatDuration 分 + 秒');
eq(formatDuration(27960000), '7 小时 46 分', 'formatDuration 小时 + 分');
eq(formatDuration(7200000), '2 小时', 'formatDuration 整小时');
eq(formatDuration(null), '', 'formatDuration 空值返回空串');
eq(formatTimeRange(normalizeSegment(ruleA().segments[0], 0)), '22:00–07:00', 'formatTimeRange 每日段');
eq(formatTimeRange(normalizeSegment({
  kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [1, 3],
}, 0)), '周一、周三 22:00–07:00', 'formatTimeRange 指定星期');
eq(formatTimeRange(normalizeSegment({
  kind: 'once', state: 'BLOCK',
  startAt: at('2026-10-24', '10:00'), endAt: at('2026-10-24', '11:00'),
}, 0), { timezone: TZ }), '10-24 10:00–11:00', 'formatTimeRange 单次段');
eq(formatTimeRange(normalizeSegment({
  kind: 'dates', state: 'BLOCK', dates: ['2026-10-24'], start: '09:00', end: '10:00',
}, 0)), '10-24 09:00–10:00', 'formatTimeRange 指定日期段');
includes(formatTimeRange(normalizeSegment(ruleC().segments[0], 0)),
  '13:00 起 专注 25 分 → 短休息 5 分', 'formatTimeRange 周期段');

// ── opts.t 注入 / 空输入 ─────────────────────────────────────────────
console.log('· opts.t 注入与空输入');
const tKeys = [];
const sCustom = buildRuleSummary(ruleA(), trA, {
  now: nowA,
  t(key, subs) {
    tKeys.push(key);
    if (key === 'ruleSummaryBadgeLocked') return 'LOCKED!';
    if (key === 'ruleSummaryStatusBlocking') return 'BLOCKING!';
    if (key === 'ruleSummaryBlacklistDaily') return 'PATTERN<' + subs[0] + '|' + subs[1] + '>';
    return ''; // 其余回落中文默认
  },
});
eq(sCustom.badge, 'LOCKED!', 'opts.t 覆盖徽章');
eq(sCustom.status, 'BLOCKING!', 'opts.t 覆盖状态');
includes(sCustom.summary, 'PATTERN<22:00–07:00|douyin.com>', 'opts.t 覆盖摘要模板并传参');
ok(tKeys.indexOf('ruleSummaryUnlockRemaining') >= 0, 'opts.t 收到解锁文案 key');
eq(sCustom.statusKey, 'ruleSummaryStatusBlocking', 'opts.t 不影响 statusKey');
includes(sCustom.summary, '当前BLOCKING!', 'opts.t 状态注入尾句');

const sNull = buildRuleSummary(null, null, {});
eq(sNull.summary, '', '空规则返回空摘要');
eq(sNull.status, '', '空规则返回空状态');
const sNoTarget = buildRuleSummary(ruleA({ targets: [] }), trA, { now: nowA, timezone: TZ });
includes(sNoTarget.summary, '（未设置对象）', '无对象摘要占位文案');
const sNoTimeResult = buildRuleSummary(ruleA(), null, { now: nowA, timezone: TZ });
eq(sNoTimeResult.status, '放行中', '缺 timeResult 时按 defaultState');
eq(sNoTimeResult.nextChangeText, '不会自动变化', '缺 timeResult 时无下一变化');
const sDefaultBlock = buildRuleSummary(ruleA({ defaultState: 'BLOCK' }), null, { now: nowA, timezone: TZ });
eq(sDefaultBlock.status, '拦截中', '缺 timeResult 时默认全拦');
eq(sDefaultBlock.nextChangeText, '不会自动解除', '默认全拦无自动解除');
const tNull = buildTimelineModel(null, clockAt(nowA), {});
eq(tNull.segments.length, 0, '空规则时间轴为空');
eq(tNull.phase, null, '空规则时间轴无 phase');
const tBadClock = buildTimelineModel(ruleA(), { now: () => NaN, timezone: () => TZ }, {});
eq(tBadClock.segments.length, 0, '时钟无效时时间轴为空');

// ── SM-09 锁定类型（阶段 2）──────────────────────────────────────────
console.log('· SM-09 番茄钟摘要 / 时间轴');
const pomoXY = normalizeRule({
  id: 'r_pomo_xy2', name: '番茄钟',
  targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'POMODORO',
  pomodoro: { periodMins: 25, allowMins: 15, startAt: '09:00' },
  overrideConfig: { mode: 'locked' },
});
const pomoTR = tr({
  state: 'BLOCK', reason: 'SEGMENT',
  nextChangeAt: at('2026-10-24', '09:18'), naturalUnlockAt: at('2026-10-24', '09:18'),
});
const sPomo = buildRuleSummary(pomoXY, pomoTR, { now: at('2026-10-24', '09:12'), timezone: TZ });
eq(sPomo.lockType, 'POMODORO', 'SM-09 番茄钟 lockType');
eq(sPomo.typeText, '番茄钟', 'SM-09 番茄钟类型名');
eq(sPomo.badge, '番茄钟 · 不可突破', 'SM-09 徽章 = 类型名 + 突破档位');
includes(sPomo.summary, '每 25 分钟可用 15 分钟（起点 09:00）', 'SM-09 番茄钟摘要文案');
includes(sPomo.summary, 'douyin.com', 'SM-09 类型摘要仍带对象');
includes(sPomo.summary, '当前拦截中', 'SM-09 番茄钟状态尾句');
eq(sPomo.nextChangeText, '09:18 后自动解除（还剩 6 分）', 'SM-09 番茄钟 nextChange');
const tPomo = buildTimelineModel(pomoXY, clockAt(at('2026-10-24', '09:12')), {});
eq(tPomo.lockType, 'POMODORO', 'SM-09 时间轴带 lockType');
eq(tPomo.typeText, '番茄钟', 'SM-09 时间轴带类型名');
eq(tPomo.hasTimeline, true, 'SM-09 番茄钟有时间轴');
eq(tPomo.phase, null, 'SM-09 番茄钟没有阶段');
eq(tPomo.segments[0].startAt, DAY_START, 'SM-09 番茄钟时间轴从 00:00 起');
eq(tPomo.segments[tPomo.segments.length - 1].endAt, DAY_END, 'SM-09 番茄钟时间轴到 24:00 止');
const pomoAt0912 = tPomo.segments.find((s) => at('2026-10-24', '09:12') >= s.startAt && at('2026-10-24', '09:12') < s.endAt);
eq(pomoAt0912 && pomoAt0912.state, 'ALLOW', 'SM-09 09:12 落在番茄钟放行段');
const pomoAt0920 = tPomo.segments.find((s) => at('2026-10-24', '09:20') >= s.startAt && at('2026-10-24', '09:20') < s.endAt);
eq(pomoAt0920 && pomoAt0920.state, 'BLOCK', 'SM-09 09:20 落在番茄钟拦截段');
ok(tPomo.segments.every((s) => s.endAt > s.startAt), 'SM-09 番茄钟每段时长 > 0');
ok(tPomo.segments.every((s, i) => i === 0 || s.startAt === tPomo.segments[i - 1].endAt), 'SM-09 番茄钟时间轴连续无缝隙');

console.log('· SM-09 倒计时（闸门）摘要 / 无时间轴');
const gateSumRule = normalizeRule({
  id: 'r_gate_sum', name: '倒计时',
  targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'GATE',
  gate: { seconds: 10, incrementSeconds: 5, showDigits: false },
  overrideConfig: { mode: 'open' },
});
const sGate = buildRuleSummary(gateSumRule, tr({ state: 'BLOCK', reason: 'GATE' }), {
  now: at('2026-10-24', '12:00'), timezone: TZ,
});
eq(sGate.lockType, 'GATE', 'SM-09 闸门 lockType');
eq(sGate.typeText, '倒计时', 'SM-09 闸门类型名');
eq(sGate.badge, '倒计时 · 可突破', 'SM-09 闸门徽章');
includes(sGate.summary, '每次打开等 10 秒（每次 +5 秒）', 'SM-09 闸门摘要文案');
eq(sGate.status, '拦截中', 'SM-09 闸门恒拦截中');
eq(sGate.nextChangeText, '不会自动解除', 'SM-09 闸门不会自动解除');
const tGate = buildTimelineModel(gateSumRule, clockAt(at('2026-10-24', '12:00')), {});
eq(tGate.segments.length, 0, 'SM-09 闸门没有时间轴段');
eq(tGate.hasTimeline, false, 'SM-09 闸门 hasTimeline=false');
eq(tGate.lockType, 'GATE', 'SM-09 闸门时间轴带 lockType');
const gateZeroInc = normalizeRule({
  id: 'r_gate_zero', targets: [{ kind: 'domain', value: 'x.example' }],
  lockType: 'GATE', gate: { seconds: 8, incrementSeconds: 0 },
});
const sGateZero = buildRuleSummary(gateZeroInc, tr({ state: 'BLOCK', reason: 'GATE' }),
  { now: at('2026-10-24', '12:00'), timezone: TZ });
includes(sGateZero.summary, '每次打开等 8 秒', 'SM-09 递增为 0 时不写 +0 秒');
excludes(sGateZero.summary, '+0 秒', 'SM-09 递增为 0 时不出现 +0 秒');
// 重新计时方式：every 不写后缀，stay / once 追加一句白话说明。
const gateStaySum = normalizeRule({
  id: 'r_gate_stay_sum', targets: [{ kind: 'domain', value: 'x.example' }],
  lockType: 'GATE', gate: { seconds: 10, incrementSeconds: 0, reopen: 'stay' },
});
const sGateStay = buildRuleSummary(gateStaySum, tr({ state: 'BLOCK', reason: 'GATE' }),
  { now: at('2026-10-24', '12:00'), timezone: TZ });
includes(sGateStay.summary, '（离开网站后重新计时）', 'SM-09 stay 模式摘要后缀');
const gateOnceSum = normalizeRule({
  id: 'r_gate_once_sum', targets: [{ kind: 'domain', value: 'x.example' }],
  lockType: 'GATE', gate: { seconds: 10, incrementSeconds: 0, reopen: 'once' },
});
const sGateOnce = buildRuleSummary(gateOnceSum, tr({ state: 'BLOCK', reason: 'GATE' }),
  { now: at('2026-10-24', '12:00'), timezone: TZ });
includes(sGateOnce.summary, '（每个网站每天只拦一次）', 'SM-09 once 模式摘要后缀');
excludes(sGate.summary, '（离开网站后重新计时）', 'SM-09 every 模式不加后缀');

console.log('· SM-09 计划锁定摘要 / 时间轴');
const schedSumRule = normalizeRule({
  id: 'r_sched_sum', name: '计划锁定',
  targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'SCHEDULE', schedule: { direction: 'lock' },
  segments: [
    { kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: [1, 3] },
    { kind: 'daily', state: 'BLOCK', start: '12:00', end: '13:00' },
  ],
  overrideConfig: { mode: 'locked' },
});
const sSched = buildRuleSummary(schedSumRule, tr({
  state: 'BLOCK', reason: 'SEGMENT',
  nextChangeAt: at('2026-10-26', '13:00'), naturalUnlockAt: at('2026-10-26', '13:00'),
}), { now: at('2026-10-26', '12:30'), timezone: TZ });
eq(sSched.typeText, '计划锁定', 'SM-09 计划锁定类型名');
includes(sSched.summary, '周历 2 段，锁定选中时段', 'SM-09 计划锁定摘要文案');
eq(sSched.nextChangeText, '13:00 后自动解除（还剩 30 分）', 'SM-09 计划锁定 nextChange');
const tSched = buildTimelineModel(schedSumRule, clockAt(at('2026-10-26', '23:00')), {});
eq(tSched.lockType, 'SCHEDULE', 'SM-09 计划锁定时间轴带 lockType');
eq(tSched.hasTimeline, true, 'SM-09 计划锁定有时间轴');
const schedSeg2230 = tSched.segments.find((s) => at('2026-10-26', '23:00') >= s.startAt && at('2026-10-26', '23:00') < s.endAt);
eq(schedSeg2230 && schedSeg2230.state, 'BLOCK', 'SM-09 周一 23:00 时间轴拦截');
const schedAllowRule = normalizeRule({
  id: 'r_sched_allow_sum', targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'SCHEDULE', schedule: { direction: 'allow' },
  segments: [{ kind: 'daily', state: 'ALLOW', start: '15:00', end: '16:00' }],
});
const sSchedAllow = buildRuleSummary(schedAllowRule, tr({ state: 'BLOCK', reason: 'DEFAULT', naturalUnlockAt: at('2026-10-25', '15:00') }),
  { now: at('2026-10-24', '20:00'), timezone: TZ });
includes(sSchedAllow.summary, '周历 1 段，只放行选中时段', 'SM-09 计划锁定 allow 方向文案');

console.log('· SM-09 锁定倒计时摘要 / 时间轴');
const timedSumRule = normalizeRule({
  id: 'r_timed_sum', name: '锁定倒计时',
  targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'TIMED', timed: { scheduled: true, startAt: '22:00', durationMins: 60, days: null },
  overrideConfig: { mode: 'locked' },
});
const sTimed = buildRuleSummary(timedSumRule, tr({
  state: 'BLOCK', reason: 'SEGMENT',
  nextChangeAt: at('2026-10-24', '23:00'), naturalUnlockAt: at('2026-10-24', '23:00'),
}), { now: at('2026-10-24', '22:30'), timezone: TZ });
eq(sTimed.typeText, '锁定倒计时', 'SM-09 锁定倒计时类型名');
includes(sTimed.summary, '每天 22:00 锁 60 分钟', 'SM-09 锁定倒计时摘要文案');
eq(sTimed.nextChangeText, '23:00 后自动解除（还剩 30 分）', 'SM-09 锁定倒计时 nextChange');
const sTimedManualLock = buildRuleSummary(timedSumRule, tr({
  state: 'BLOCK', reason: 'MANUAL_LOCK',
  nextChangeAt: at('2026-10-24', '12:30'), naturalUnlockAt: at('2026-10-24', '12:30'),
}), { now: at('2026-10-24', '12:00'), timezone: TZ });
eq(sTimedManualLock.nextChangeText, '12:30 后自动解除（还剩 30 分）', 'SM-09 立即锁定显示到 until');
const timedManualOnly = normalizeRule({
  id: 'r_timed_manual_sum', targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'TIMED', timed: { scheduled: false, durationMins: 45 },
});
const sTimedManualOnly = buildRuleSummary(timedManualOnly, tr({ state: 'ALLOW', reason: 'DEFAULT' }),
  { now: at('2026-10-24', '12:00'), timezone: TZ });
includes(sTimedManualOnly.summary, '手动「立即锁定」45 分钟', 'SM-09 不排定时段的锁定倒计时文案');
const tTimed = buildTimelineModel(timedSumRule, clockAt(at('2026-10-24', '22:30')), {});
eq(tTimed.lockType, 'TIMED', 'SM-09 锁定倒计时时间轴带 lockType');
eq(tTimed.segments.length, 3, 'SM-09 锁定倒计时时间轴切 3 段');
const timedSegAt = tTimed.segments.find((s) => at('2026-10-24', '22:30') >= s.startAt && at('2026-10-24', '22:30') < s.endAt);
eq(timedSegAt && timedSegAt.state, 'BLOCK', 'SM-09 22:30 落在锁定段');

console.log('· SM-09 限定时间摘要 / 无时间轴');
const limitSumRule = normalizeRule({
  id: 'r_limit_sum', name: '限定时间',
  targets: [{ kind: 'domain', value: 'douyin.com' }],
  lockType: 'LIMIT', limit: { dailyMins: 30 },
  overrideConfig: { mode: 'reason', reasonMinChars: 5 },
});
const sLimit = buildRuleSummary(limitSumRule, tr({
  state: 'BLOCK', reason: 'LIMIT',
  nextChangeAt: at('2026-10-25', '00:00'), naturalUnlockAt: at('2026-10-25', '00:00'),
}), { now: at('2026-10-24', '23:00'), timezone: TZ });
eq(sLimit.typeText, '限定时间', 'SM-09 限定时间类型名');
eq(sLimit.badge, '限定时间 · 需原因', 'SM-09 限定时间徽章');
includes(sLimit.summary, '每天可用 30 分钟，超出锁到次日', 'SM-09 限定时间摘要文案');
eq(sLimit.nextChangeText, '00:00 后自动解除（还剩 1 小时）', 'SM-09 限定时间锁到次日 00:00');
const tLimit = buildTimelineModel(limitSumRule, clockAt(at('2026-10-24', '12:00')), {});
eq(tLimit.segments.length, 0, 'SM-09 限定时间没有时间轴段');
eq(tLimit.hasTimeline, false, 'SM-09 限定时间 hasTimeline=false');

console.log('· SM-09 当前生效面板类型文案');
const panelType = buildActiveRulesPanel([{ rule: pomoXY, timeResult: pomoTR }], {});
eq(panelType[0].lockType, 'POMODORO', 'SM-09 面板带 lockType');
eq(panelType[0].typeText, '番茄钟', 'SM-09 面板带类型名');
const panelGate = buildActiveRulesPanel([{ rule: gateSumRule, timeResult: tr({ state: 'BLOCK', reason: 'GATE' }) }], {});
eq(panelGate[0].typeText, '倒计时', 'SM-09 闸门在生效面板显示类型名');
eq(panelGate[0].state, '拦截中', 'SM-09 闸门在生效面板为拦截中');


console.log('· SM-09 内容屏蔽摘要 / 无时间轴');
const contentSumRule = normalizeRule({
  id: 'r-content', name: '内容屏蔽', domain: 'bilibili.com', lockType: 'CONTENT',
  content: { keywords: ['短视频', '推荐'], scrollFriction: { enabled: true, screens: 4 } },
});
const sContent = buildRuleSummary(contentSumRule, tr({ state: 'INACTIVE' }), { now: at('2026-10-24', '12:00'), timezone: TZ });
eq(sContent.lockType, 'CONTENT', '内容屏蔽 typeText 前的 lockType');
eq(sContent.typeText, '内容屏蔽', '内容屏蔽类型名');
includes(sContent.summary, '隐藏 2 组关键词卡片', '内容屏蔽关键词摘要');
includes(sContent.summary, '滚 4 屏停住', '内容屏蔽滚动摘要');
includes(sContent.summary, '内容屏蔽生效中', '内容屏蔽生效文案');
eq(sContent.statusKey, 'ruleSummaryStatusAllowing', '内容屏蔽启用时状态色 = 放行');
eq(sContent.unlockText, '无提前解锁', '内容屏蔽无提前解锁');
eq(sContent.overrideText, '无需突破', '内容屏蔽无突破');
const sContentOff = buildRuleSummary(Object.assign({}, contentSumRule, { enabled: false }), tr({ state: 'INACTIVE' }), { now: at('2026-10-24', '12:00'), timezone: TZ });
eq(sContentOff.status, '内容屏蔽已关闭', '关闭时文案');
eq(sContentOff.statusKey, 'ruleSummaryStatusInactive', '关闭时状态色 = 未生效');
const tContent = buildTimelineModel(contentSumRule, clockAt(at('2026-10-24', '12:00')), {});
eq(tContent.hasTimeline, false, '内容屏蔽没有时间轴');
eq(tContent.segments.length, 0, '内容屏蔽时间轴段为空');
console.log('');
console.log(fail === 0 ? ('全部通过：' + pass + ' 项断言') : (pass + ' 通过 / ' + fail + ' 失败'));
process.exit(fail === 0 ? 0 : 1);
