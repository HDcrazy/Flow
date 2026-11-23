#!/usr/bin/env node
'use strict';
/*
 * 弹窗快捷规则构造器测试。
 *   node tools/test-quick-rule.js
 * 覆盖：14 个 preset 都是完整 v2 规则、不再写旧配额字段、normalizeRule 后
 * lockType / 配额 / 时段仍在；临时屏蔽的 expiresAt 保留。
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'quick-rule.js'));

const M = self;
const now = new Date(2026, 10, 23, 20, 0, 0, 0).getTime();

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b),
    label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')');
}

// 旧拦截路径的字段：quick-rule 一个都不能写。
const LEGACY_FIELDS = [
  'timeLimitEnabled', 'dailyLimitSecs', 'sessionLimitEnabled', 'sessionLimitSecs',
  'sessionCooldownSecs', 'cooldownEnabled', 'cooldownTimer', 'cooldownFrequency',
  'cooldownEscalate', 'hopGuardEnabled', 'hopGuardVisits', 'hopGuardWindowMins',
  'hopGuardBlockMins',
];

const PRESETS = [
  'limit15', 'limit30', 'limit60', 'pomodoro5of15', 'gate10', 'gate20',
  'scheduleNight', 'scheduleWork', 'scheduleMorning',
  'temp1h', 'tempTonight', 'tempTomorrow', 'always', 'homepage',
];

function build(preset, over) {
  return self.buildQuickRule(Object.assign({
    domain: 'example.com',
    category: 'distraction',
    preset: preset,
    now: now,
    name: '测试 · ' + preset,
  }, over || {}));
}

console.log('· 每个 preset 都是完整 v2 规则');
PRESETS.forEach(function (preset) {
  const rule = build(preset);
  const json = JSON.stringify(rule);
  LEGACY_FIELDS.forEach(function (field) {
    ok(json.indexOf('"' + field + '"') < 0, preset + ' 不含旧字段 ' + field);
  });
  ok(!!rule.id, preset + ' 有 id');
  ok(rule.enabled === true, preset + ' enabled=true');
  ok(Array.isArray(rule.targets) && rule.targets.length > 0, preset + ' 有 targets');
  ok(!!rule.overrideConfig && !!rule.overrideConfig.mode, preset + ' 有 overrideConfig');
  ok(Array.isArray(rule.segments), preset + ' 有 segments 数组');
  ok(rule.timeModel === 'BLACKLIST' || rule.timeModel === 'PERIODIC', preset + ' timeModel 合法');
  ok(['ALLOW', 'BLOCK'].indexOf(rule.defaultState) >= 0, preset + ' defaultState 合法');
  ok(Object.prototype.hasOwnProperty.call(rule, 'lockType'), preset + ' 有 lockType 键');

  // 写入存储后再被引擎归一化一遍，语义不能丢。
  const n = M.normalizeRule(rule);
  eq(n.lockType, rule.lockType, preset + ' normalizeRule 后 lockType 不变');
  ok(n.targets.length > 0, preset + ' normalizeRule 后仍有 targets');
  if (rule.lockType) {
    const key = { LIMIT: 'limit', POMODORO: 'pomodoro', GATE: 'gate', SCHEDULE: 'schedule' }[rule.lockType];
    ok(!!n[key], preset + ' normalizeRule 后保留 ' + key + ' 配置');
  }
  if (rule.lockType === 'SCHEDULE') {
    ok(n.segments.length === 1, preset + ' 保留一个时段');
    eq(n.segments[0].state, 'BLOCK', preset + ' 时段状态 BLOCK');
    eq(n.schedule.direction, 'lock', preset + ' 方向 lock');
  }
});

console.log('· LIMIT：每日额度');
eq(build('limit15').lockType, 'LIMIT', 'limit15 是 LIMIT');
eq(build('limit15').limit.dailyMins, 15, 'limit15 = 15 分钟');
eq(build('limit30').limit.dailyMins, 30, 'limit30 = 30 分钟');
eq(build('limit60').limit.dailyMins, 60, 'limit60 = 60 分钟');
eq(M.normalizeRule(build('limit15')).limit.dailyMins, 15, 'normalizeRule 后 15 分钟仍在');
ok(build('limit15').pomodoro === undefined, 'LIMIT 不写 pomodoro 配置');

console.log('· POMODORO：15 分钟周期 / 可用 5 分钟');
const pomo = build('pomodoro5of15');
eq(pomo.lockType, 'POMODORO', 'pomodoro5of15 是 POMODORO');
eq(pomo.pomodoro.periodMins, 15, '周期 15 分钟');
eq(pomo.pomodoro.allowMins, 5, '可用 5 分钟');
const pomoN = M.normalizeRule(pomo);
eq(pomoN.pomodoro.periodMins, 15, 'normalizeRule 后周期 15');
eq(pomoN.pomodoro.allowMins, 5, 'normalizeRule 后可 5');
ok(pomoN.limit === undefined, 'POMODORO 不是每日配额');

console.log('· GATE：打开前等 N 秒');
eq(build('gate10').lockType, 'GATE', 'gate10 是 GATE');
eq(build('gate10').gate.seconds, 10, 'gate10 = 10 秒');
eq(build('gate20').gate.seconds, 20, 'gate20 = 20 秒');
eq(build('gate10').gate.incrementSeconds, 0, '默认不递增');
eq(build('gate10').gate.reopen, 'every', '默认每次重新计时');
eq(build('gate10').gate.showDigits, true, '默认显示数字');
eq(M.normalizeRule(build('gate10')).gate.seconds, 10, 'normalizeRule 后 10 秒仍在');

console.log('· SCHEDULE：时段与星期');
const night = M.normalizeRule(build('scheduleNight'));
eq(night.segments[0].start, '22:00', '夜间段开始 22:00');
eq(night.segments[0].end, '23:59', '夜间段结束 23:59');
eq(night.segments[0].days, null, '夜间段每天（days=null）');
const work = M.normalizeRule(build('scheduleWork'));
eq(work.segments[0].start, '09:00', '工作段开始 09:00');
eq(work.segments[0].end, '18:00', '工作段结束 18:00');
eq(work.segments[0].days, [1, 2, 3, 4, 5], '工作日 1–5');
const morning = M.normalizeRule(build('scheduleMorning'));
eq(morning.segments[0].start, '06:00', '早间段开始 06:00');
eq(morning.segments[0].end, '09:00', '早间段结束 09:00');
eq(morning.segments[0].days, null, '早间段每天');

console.log('· 临时屏蔽 / 永久 / 首页：v2 + expiresAt / urlPaths');
const t1h = build('temp1h');
eq(t1h.lockType, '', 'temp1h 不用 lockType');
eq(t1h.expiresAt, now + 3600000, 'temp1h = now + 1 小时');
eq(t1h.instantBlock, true, 'temp1h instantBlock');
eq(M.normalizeRule(t1h).expiresAt, now + 3600000, 'normalizeRule 后 expiresAt 保留');
ok(M.normalizeRule(t1h).defaultState === 'BLOCK', 'temp1h 默认 BLOCK');
const tonight = build('tempTonight');
ok(tonight.expiresAt > now, 'tempTonight 未来到期');
eq(new Date(tonight.expiresAt).getHours(), 23, 'tempTonight 到 23:00');
const tomorrow = build('tempTomorrow');
ok(tomorrow.expiresAt > now, 'tempTomorrow 未来到期');
eq(new Date(tomorrow.expiresAt).getHours(), 8, 'tempTomorrow 到 08:00');
const always = build('always');
eq(always.lockType, '', 'always 不用 lockType');
eq(always.instantBlock, true, 'always instantBlock');
eq(always.targets[0].kind, 'domain', 'always 拦整个域名');
eq(M.normalizeRule(always).defaultState, 'BLOCK', 'always 默认 BLOCK');
const home = build('homepage');
eq(home.lockType, '', 'homepage 不用 lockType');
eq(home.urlPaths, ['/'], 'homepage 带 urlPaths ["/"]');
eq(home.instantBlock, true, 'homepage instantBlock');
eq(home.targets.length, 1, 'homepage 只有一个 url 目标（不能顺手拦整站）');
eq(home.targets[0].kind, 'url', 'homepage 目标是 url');
const homeN = M.normalizeRule(home);
eq(homeN.targets.length, 1, 'normalizeRule 后仍只有一个 url 目标');
eq(homeN.targets[0].kind, 'url', 'normalizeRule 后目标仍是 url');

console.log('· 未知 preset 直接报错，不写半成品规则');
let threw = false;
try { build('every10min'); } catch (_) { threw = true; }
ok(threw, '未知 preset 抛错');

console.log('\n结果：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);
