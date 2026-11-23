#!/usr/bin/env node
'use strict';
/*
 * 规则元模型（rule-model.js）纯函数测试。
 *   node tools/test-rule-model.js
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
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

console.log('· 常量（阶段 1：删 ENFORCED）');
eq(M.RULE_ENFORCEMENT, undefined, 'RULE_ENFORCEMENT 已删除');
eq(Object.keys(M.DECISION).sort().join(','), 'ALLOW,NORMAL_BLOCK,TIME_ANOMALY', 'DECISION 只剩三档');
eq(M.DECISION.ENFORCED_BLOCK, undefined, 'ENFORCED_BLOCK 已删除');
eq(M.OVERRIDE_MODE.LOCKED, 'locked', 'OVERRIDE_MODE 三档');
eq(M.FINAL_OUTCOME.OPENED_AFTER_OVERRIDE, 'OPENED_AFTER_OVERRIDE', 'FINAL_OUTCOME 加 OPENED_AFTER_OVERRIDE');
eq(M.FINAL_OUTCOME.OPENED_AFTER_SKIP, undefined, 'FINAL_OUTCOME 删 OPENED_AFTER_SKIP');
eq(M.LOG_ACTION.OVERRIDE_ATTEMPT, 'override_attempt', 'LOG_ACTION 加 OVERRIDE_ATTEMPT');
eq(M.LOG_ACTION.OVERRIDE_RESULT, 'override_result', 'LOG_ACTION 加 OVERRIDE_RESULT');
eq(M.LOG_ACTION.SKIP_ATTEMPT, undefined, 'LOG_ACTION 删 SKIP_ATTEMPT');
eq(M.LOG_ACTION.SKIP_RESULT, undefined, 'LOG_ACTION 删 SKIP_RESULT');
eq(M.LOG_ACTION.REASON_SUBMIT, undefined, 'LOG_ACTION 删 REASON_SUBMIT');
eq(M.LOG_ACTION.REASON_INVALID, undefined, 'LOG_ACTION 删 REASON_INVALID');

console.log('· 时间工具');
eq(M.hhmmToMins('09:30'), 570, '09:30 → 570');
eq(M.hhmmToMins('9:30'), -1, '9:30 非法');
eq(M.hhmmToMins('24:00'), -1, '24:00 非法');
eq(M.minsToHhmm(570), '09:30', '570 → 09:30');
eq(M.minsToHhmm(1440), '00:00', '1440 取模');
eq(M.isDateKey('2026-10-24'), true, '合法日期');
eq(M.isDateKey('2026-02-30'), false, '非法日期');
eq(M.addDaysKey('2026-10-31', 1), '2026-11-01', '跨月加一天');
eq(M.localIsoDow('2026-10-24'), 6, '2026-10-24 是周六');
eq(M.localIsoDow('2026-10-19'), 1, '2026-10-19 是周一');
const tz = 'Asia/Shanghai';
const ts = Date.UTC(2026, 9, 24, 15, 0, 0); // 上海 23:00
eq(M.localDateKey(ts, tz), '2026-10-24', '上海 23:00 日期');
eq(M.localMinutes(ts, tz), 23 * 60, '上海 23:00 分钟');
eq(M.epochForLocal('2026-10-24', 22 * 60, tz), Date.UTC(2026, 9, 24, 14, 0, 0), '上海 22:00 的 epoch');
// DST：纽约 2026-03-08 02:30 不存在 → 顺延到 03:00 之后
const ny = 'America/New_York';
const dst = M.epochForLocal('2026-03-08', 2 * 60 + 30, ny);
eq(M.localMinutes(dst, ny) >= 3 * 60, true, 'DST 不存在时刻顺延');
const amb = M.epochForLocal('2026-11-01', 1 * 60 + 30, ny);
eq(M.localDateKey(amb, ny), '2026-11-01', 'DST 重复时刻落在当天');
eq(M.localMinutes(amb, ny), 90, 'DST 重复时刻取 :30');

console.log('· Target 归一化');
eq(M.normalizeTarget('douyin.com').kind, 'domain', '字符串 → domain');
eq(M.normalizeTarget('*.baidu.com').match, 'glob', '含 * → glob');
eq(M.normalizeTarget('https://x.com/a').value, 'https://x.com/a', 'URL 不强改');
const ts1 = M.normalizeTargets([{ kind: 'app', value: 'com.x.game' }], 'douyin.com', ['/shorts']);
eq(ts1.length, 3, 'targets + domain + urlPaths 合并');
eq(M.ruleMatchesTarget({ targets: ts1 }, { kind: 'domain', value: 'www.douyin.com' }), true, '子域命中');
eq(M.ruleMatchesTarget({ targets: ts1 }, { kind: 'app', value: 'com.x.game' }), true, '应用命中');
eq(M.ruleMatchesTarget({ targets: ts1 }, { kind: 'domain', value: 'baidu.com' }), false, '不相关域名不命中');
eq(M.ruleMatchesTarget({ targets: ts1, urlPaths: ['/shorts'] }, { kind: 'domain', value: 'www.douyin.com', url: 'https://www.douyin.com/shorts/1' }), true, 'URL 路径命中');
eq(M.ruleMatchesTarget({ targets: ts1, urlPaths: ['/shorts'] }, { kind: 'domain', value: 'www.douyin.com', url: 'https://www.douyin.com/watch' }), true, 'domain 目标仍命中（未限路径）');
const fileTarget = M.normalizeTarget({ kind: 'file', value: 'C:\\Docs\\*' });
eq(fileTarget.kind, 'file', 'file 目标保留');
eq(M.targetMatchesOne(fileTarget, { file: 'c:\\docs\\report.pdf' }), true, 'file 通配命中');
eq(M.targetMatchesOne(fileTarget, { file: 'd:\\docs\\report.pdf' }), false, 'file 不跨盘命中');
const exRule = M.normalizeRule({
  id: 'r-ex', targets: [{ kind: 'domain', value: '*.*' }],
  exceptions: ['safe.example', { kind: 'file', value: 'C:\\Docs\\*' }],
});
eq(exRule.exceptions.length, 2, 'exceptions 归一化');
eq(M.ruleAppliesToTarget(exRule, { kind: 'domain', value: 'other.example' }), true, '非例外对象仍归规则管');
eq(M.ruleAppliesToTarget(exRule, { kind: 'domain', value: 'safe.example' }), false, '规则级白名单对象不受此规则控制');
eq(M.ruleAppliesToTarget(exRule, { kind: 'file', file: 'C:\\Docs\\a.pdf' }), false, '文件白名单生效');
eq(M.ruleAppliesToTarget(exRule, { kind: 'domain', value: 'safe.example.evil.com' }), true, '白名单不误伤相似域名');
// 回归（2026-10-26）：file 类型例外只能在「目标确实是文件」时生效。
// 旧实现 target 没 file 时会退回域名去比，默认白名单 file:* 会把所有网站从规则里摘掉，
// 表现就是「任何锁定都不生效」。
const feRule = M.normalizeRule({
  id: 'r-fe', targets: [{ kind: 'domain', value: 'youtube.com' }],
  exceptions: [{ kind: 'file', value: '*' }],
});
eq(M.ruleAppliesToTarget(feRule, { kind: 'domain', value: 'youtube.com' }), true, 'file:* 例外不影响域名目标');
eq(M.ruleAppliesToTarget(feRule, { kind: 'domain', value: 'youtube.com', url: 'https://youtube.com/watch' }), true, 'file:* 例外不影响带 URL 的域名目标');
eq(M.ruleAppliesToTarget(feRule, { kind: 'file', file: 'C:\\Docs\\a.pdf', url: 'file:///C:/Docs/a.pdf' }), false, 'file:* 例外仍然排除文件目标');
eq(M.ruleAppliesToTarget(feRule, { kind: 'url', url: 'https://youtube.com/watch' }), true, 'file:* 例外不影响 http URL 目标');
eq(M.targetMatchesOne({ kind: 'file', value: '*' }, { kind: 'file', file: 'C:/a.txt', url: 'file:///C:/a.txt' }), true, 'file 例外命中 file 目标');
eq(M.targetMatchesOne({ kind: 'file', value: '*' }, { kind: 'file', value: 'c:/docs/a.pdf' }), true, 'file 目标没有 file 字段时用 value 命中');
eq(M.targetMatchesOne({ kind: 'file', value: 'C:\\Docs\\*' }, { kind: 'file', value: 'c:/docs/a.pdf' }), true, 'file 路径通配命中 value 形式的文件目标');
eq(M.targetMatchesOne({ kind: 'file', value: 'C:\\Docs\\*' }, { kind: 'file', value: 'c:/other/a.pdf' }), false, '文件路径不同不命中');
eq(M.targetMatchesOne({ kind: 'file', value: '*' }, { kind: 'domain', value: 'youtube.com' }), false, 'file 例外不命中纯域名目标');
eq(M.targetMatchesOne({ kind: 'domain', value: '*' }, { kind: 'file', file: 'C:/a.txt' }), false, 'domain 例外不命中文件目标');

console.log('· 段归一化');
const daily = M.normalizeSegment({ kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00' }, 0);
eq(daily.start, '22:00', 'daily start');
eq(daily.days, null, '缺 days = 每天');
const d2 = M.normalizeSegment({ kind: 'daily', start: '22:00', end: '07:00', days: [7, 1, 7] }, 1);
eq(d2.days, [1, 7], 'days 去重排序');
const empty = M.normalizeSegment({ kind: 'daily', start: '22:00', end: '07:00', days: [] }, 2);
eq(empty.days, [], 'days=[] 保留为空（永不）');
eq(M.normalizeSegment({ kind: 'once', startAt: 100, endAt: 50 }, 0), null, 'once end<=start 丢弃');
const once = M.normalizeSegment({ kind: 'once', startAt: 1000, endAt: 2000 }, 0);
eq(once.startAt, 1000, 'once 数字时间');
const dates = M.normalizeSegment({ kind: 'dates', dates: ['2026-10-24', 'bad'], start: '00:00', end: '23:59' }, 0);
eq(dates.dates, ['2026-10-24'], 'dates 过滤非法');
const periodic = M.normalizeSegment({
  kind: 'periodic', startAt: '13:00',
  phases: [{ name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 }, { name: '短休息', kind: 'short_break', state: 'BLOCK', durationMins: 5 }],
  longBreakEvery: 4, longBreak: { kind: 'long_break', state: 'ALLOW', durationMins: 15 }, cycles: 4, deadline: '18:00'
}, 0);
eq(periodic.phases.length, 2, 'periodic 阶段数');
eq(periodic.longBreak.state, 'ALLOW', '长休息 ALLOW');
eq(periodic.cycles, 4, 'cycles');
eq(periodic.deadline, '18:00', 'deadline');
eq(periodic.runtimeKey.indexOf('periodic_'), 0, 'runtimeKey 自动生成');

console.log('· UnlockConfig / Action / Override / Protection');
const uc = M.normalizeUnlockConfig({ enabled: true, methods: ['password', 'password', 'bad'], dailyLimit: 1, cooldownMins: 5, exemptionMins: 5, scope: 'session', password: { hash: 'abc', iterations: 10000, salt: 'aa' } });
eq(uc.methods, ['password'], '方法去重去非法');
eq(uc.scope, 'session', 'scope');
eq(uc.password.hash, 'abc', '密码哈希保留');
eq(uc.password.hash.indexOf('plain') < 0, true, '不出现明文');
const dis = M.normalizeUnlockConfig({ enabled: true, methods: [] });
eq(dis.enabled, false, '无方法即关闭');
const ac = M.normalizeActionConfig({ countdownSeconds: 10, countdownScope: 'both', requireReason: true, reasonMinChars: 10, skipNormalBlock: { allowed: false } });
eq(ac.countdownSeconds, 10, '倒计时');
eq(ac.countdownScope, 'both', '倒计时时机');
eq(Object.keys(ac).sort().join(','), 'countdownScope,countdownSeconds,reminder', '动作层只剩倒计时 / 时机 / 提醒');
eq(ac.skipNormalBlock, undefined, '动作层不再有 skipNormalBlock');
eq(ac.requireReason, undefined, '动作层不再有 requireReason');
eq(ac.reasonMinChars, undefined, '动作层不再有 reasonMinChars');
const oc = M.normalizeOverrideConfig({ mode: 'reason', reasonMinChars: 30 });
eq(oc, { mode: 'reason', reasonMinChars: 30 }, '显式 overrideConfig 归一');
eq(M.normalizeOverrideConfig({ mode: 'LOCKED' }).mode, 'locked', '显式 mode 大小写归一');
eq(M.normalizeOverrideConfig(null, { enforcement: 'ENFORCED' }).mode, 'locked', '旧 ENFORCED → locked');
eq(M.normalizeOverrideConfig(null, { actionConfig: { skipNormalBlock: { allowed: false } } }).mode, 'locked',
  '旧 skip.allowed=false → locked');
eq(M.normalizeOverrideConfig(null, { actionConfig: { requireReason: true, reasonMinChars: 12 } }),
  { mode: 'reason', reasonMinChars: 12 }, '旧 requireReason → reason 且带字数');
eq(M.normalizeOverrideConfig(null, {}), { mode: 'open', reasonMinChars: 0 }, '旧普通规则 → open');
eq(M.normalizeOverrideConfig({ mode: 'bogus' }, { enforcement: 'ENFORCED' }).mode, 'locked', '非法 mode 回退旧推导');
eq(M.normalizeOverrideConfig({ reasonMinChars: 900 }).reasonMinChars, 500, 'reasonMinChars clamp 500');
eq(M.normalizeOverrideConfig({ reasonMinChars: -5 }).reasonMinChars, 0, 'reasonMinChars clamp 0');
eq(M.normalizeOverrideConfig({ mode: 'reason', reasonMinChars: 8 }, { actionConfig: { reasonMinChars: 3 } }).reasonMinChars,
  8, '显式 reasonMinChars 优先');
const pc = M.normalizeProtectionConfig({
  protectToggle: false, protectDelete: false, requireAuthForUnlock: false, editPolicy: 'tighten_only',
  blockPage: { noSkip: false },
}, true);
eq(pc.protectToggle, true, 'locked 强制开关保护');
eq(pc.protectDelete, true, 'locked 强制删除保护');
eq(pc.requireAuthForUnlock, true, 'locked 强制解锁密码');
eq(pc.editPolicy, 'unlock_required', 'locked 强制 unlock_required');
eq('blockPage' in pc, false, 'protectionConfig.blockPage 已删除');
const pn = M.normalizeProtectionConfig({}, false);
eq(pn.protectToggle, true, '非 locked 默认保护开关');
eq(pn.editPolicy, 'tighten_only', '非 locked 默认 tighten_only');

console.log('· 规则归一化');
const legacy = M.normalizeRule({
  id: 'r1', domain: 'bilibili.com', instantBlock: true, schedules: [{ start: '22:00', end: '23:59' }], activeDays: [1, 2]
});
eq(legacy.defaultState, 'BLOCK', 'instantBlock → 默认 BLOCK');
eq(legacy.segments.length, 1, '旧 schedules 转成段');
eq(legacy.segments[0].days, [1, 2], '旧 activeDays 进入段');
eq(legacy._engineV2, false, '旧规则不走新引擎');
const white = M.normalizeRule({ id: 'r2', domain: 'x.com', timeModel: 'WHITELIST', defaultState: 'ALLOW', segments: [{ kind: 'daily', state: 'ALLOW', start: '15:00', end: '15:15' }] });
eq(white.defaultState, 'BLOCK', 'WHITELIST 强制默认 BLOCK');
eq(white._engineV2, true, '显式 timeModel 走新引擎');
const badRange = M.normalizeRule({ id: 'r3', domain: 'x.com', timeModel: 'BLACKLIST', effectiveFrom: '2026-12-01', effectiveTo: '2026-11-01' });
eq(badRange._configErrors.indexOf('EFFECTIVE_RANGE_INVALID') >= 0, true, '生效范围倒置报错');
const en = M.normalizeRule({
  id: 'r4', domain: 'x.com', timeModel: 'BLACKLIST', enforcement: 'ENFORCED',
  protectionConfig: { blockPage: { noSkip: false } },
  actionConfig: { skipNormalBlock: { allowed: false } },
});
eq(en.overrideConfig, { mode: 'locked', reasonMinChars: 0 }, 'ENFORCED → locked');
eq('enforcement' in en, false, 'normalizeRule 输出无 enforcement');
eq('skipNormalBlock' in en.actionConfig, false, 'actionConfig 无 skipNormalBlock');
eq('requireReason' in en.actionConfig, false, 'actionConfig 无 requireReason');
eq('reasonMinChars' in en.actionConfig, false, 'actionConfig 无 reasonMinChars');
eq('blockPage' in en.protectionConfig, false, 'protectionConfig 无 blockPage');
eq(en.protectionConfig.protectToggle, true, 'locked 规则保护强制');
eq(en.protectionConfig.requireAuthForUnlock, true, 'locked 规则要求解锁密码');
eq(en.unlockConfig.enabled, false, '未配置解锁默认关闭');
const reasonRule = M.normalizeRule({
  id: 'r5', domain: 'x.com', timeModel: 'BLACKLIST',
  actionConfig: { requireReason: true, reasonMinChars: 8 },
});
eq(reasonRule.overrideConfig, { mode: 'reason', reasonMinChars: 8 }, 'requireReason → reason');
eq(reasonRule.protectionConfig.protectToggle, true, 'reason 规则默认保护开关（非强制档）');
eq(reasonRule.protectionConfig.editPolicy, 'tighten_only', 'reason 规则默认 tighten_only');
const openRule = M.normalizeRule({ id: 'r6', domain: 'x.com', timeModel: 'BLACKLIST' });
eq(openRule.overrideConfig, { mode: 'open', reasonMinChars: 0 }, '默认 open');
const explicitMode = M.normalizeRule({
  id: 'r7', domain: 'x.com', timeModel: 'BLACKLIST', overrideConfig: { mode: 'open' },
  enforcement: 'ENFORCED', actionConfig: { skipNormalBlock: { allowed: false } },
});
eq(explicitMode.overrideConfig.mode, 'open', '显式 overrideConfig 优先于旧字段');
eq(explicitMode.protectionConfig.protectToggle, true, '非 locked 时保护取默认');
const sig = JSON.parse(M.ruleSignature(en));
eq(sig.overrideConfig.mode, 'locked', 'signature 带突破档位');
eq('enforcement' in sig, false, 'signature 不含 enforcement');
eq(M.isEngineV2Rule({ domain: 'x.com', timeModel: 'BLACKLIST' }), true, '新字段探测');
eq(M.isEngineV2Rule({ domain: 'x.com', instantBlock: true }), false, '旧字段不误判');
eq(M.isEngineV2Rule({ domain: 'x.com', enforcement: 'ENFORCED' }), true, 'isEngineV2Rule 仍识别旧 enforcement（迁移用）');

console.log('· 锁定类型常量 / 归一（阶段 2）');
eq(M.LOCK_TYPE.NONE, '', 'LOCK_TYPE 缺省空串 = 旧行为');
eq(Object.keys(M.LOCK_TYPE).sort().join(','), 'CONTENT,GATE,LIMIT,NONE,POMODORO,SCHEDULE,TIMED', '6 类 + 缺省');
eq(M.normalizeLockType('pomodoro'), 'POMODORO', '类型大小写归一');
eq(M.normalizeLockType(' GATE '), 'GATE', '类型去空格');
eq(M.normalizeLockType(''), '', '空类型保持旧行为');
eq(M.normalizeLockType(null), '', 'null → 旧行为');
eq(M.normalizeLockType('bogus'), '', '非法类型回退旧行为');
eq(M.normalizeLockType('NONE'), '', 'NONE → 空');

console.log('· 锁定类型配置归一化 / clamp');
eq(M.normalizePomodoroConfig({}), { periodMins: 25, allowMins: 20, startAt: '00:00' }, '番茄钟默认值');
eq(M.normalizePomodoroConfig({ periodMins: 1 }).periodMins, 5, 'periodMins 下界 5');
eq(M.normalizePomodoroConfig({ periodMins: 99999 }).periodMins, 1440, 'periodMins 上界 1440');
eq(M.normalizePomodoroConfig({ periodMins: 10, allowMins: 10 }).allowMins, 9, 'allowMins ≥ period 收到 period-1');
eq(M.normalizePomodoroConfig({ periodMins: 10, allowMins: 0 }).allowMins, 1, 'allowMins 下界 1');
eq(M.normalizePomodoroConfig({ startAt: 'bad' }).startAt, '00:00', 'startAt 非法回退 00:00');
{
  const errs = [];
  M.normalizePomodoroConfig({ periodMins: 10, allowMins: 10 }, errs);
  eq(errs, ['BAD_POMODORO'], '_configErrors BAD_POMODORO');
}
eq(M.normalizeGateConfig({}), { seconds: 10, incrementSeconds: 0, showDigits: true, reopen: 'every' }, '闸门默认值');
eq(M.normalizeGateConfig({ seconds: 99999 }).seconds, 3600, 'seconds 上界 3600');
eq(M.normalizeGateConfig({ incrementSeconds: 9999 }).incrementSeconds, 600, 'incrementSeconds 上界 600');
eq(M.normalizeGateConfig({ incrementSeconds: -5 }).incrementSeconds, 0, 'incrementSeconds 下界 0');
eq(M.normalizeGateConfig({ showDigits: false }).showDigits, false, 'showDigits 透传');
{
  const errs = [];
  const cfg = M.normalizeGateConfig({ seconds: 0 }, errs);
  eq(cfg.seconds, 1, 'seconds<1 clamp 到 1');
  eq(errs, ['BAD_GATE'], '_configErrors BAD_GATE');
}
eq(M.normalizeScheduleConfig({ direction: 'ALLOW' }).direction, 'allow', '计划锁定方向 allow');
eq(M.normalizeScheduleConfig({ direction: 'x' }).direction, 'lock', '非法方向回退 lock');
eq(M.normalizeTimedConfig({}), { scheduled: true, startAt: '22:00', durationMins: 60, days: null }, '锁定倒计时默认值');
eq(M.normalizeTimedConfig({ durationMins: 9999 }).durationMins, 1440, 'durationMins 上界 1440');
eq(M.normalizeTimedConfig({ days: [7, 1, 7] }).days, [1, 7], 'duration days 去重排序');
eq(M.normalizeTimedConfig({ scheduled: false }).scheduled, false, 'scheduled=false 透传');
{
  const errs = [];
  const cfg = M.normalizeTimedConfig({ durationMins: 0 }, errs);
  eq(cfg.durationMins, 1, 'durationMins<1 clamp 到 1');
  eq(errs, ['BAD_TIMED'], '_configErrors BAD_TIMED');
}
eq(M.normalizeLimitConfig({}), { dailyMins: 30 }, '限定时间默认值');
eq(M.normalizeLimitConfig({ dailyMins: 9999 }).dailyMins, 1440, 'dailyMins 上界 1440');
{
  const errs = [];
  const cfg = M.normalizeLimitConfig({ dailyMins: 0 }, errs);
  eq(cfg.dailyMins, 1, 'dailyMins<1 clamp 到 1');
  eq(errs, ['BAD_LIMIT'], '_configErrors BAD_LIMIT');
}

console.log('· 规则级 lockType 归一化');
const pomoRule = M.normalizeRule({
  id: 'r_pomo2', domain: 'x.com', lockType: 'POMODORO',
  pomodoro: { periodMins: 50, allowMins: 25, startAt: '09:00' },
  segments: [{
    kind: 'periodic', startAt: '13:00',
    phases: [{ name: '专注', kind: 'focus', state: 'BLOCK', durationMins: 25 }],
  }],
});
eq(pomoRule.lockType, 'POMODORO', 'lockType 归一输出');
eq(pomoRule.timeModel, 'PERIODIC', '番茄钟 timeModel=PERIODIC（兼容展示）');
eq(pomoRule.defaultState, 'ALLOW', '番茄钟默认 ALLOW');
eq(pomoRule.segments, [], '显式番茄钟替换旧周期段');
eq(pomoRule.pomodoro, { periodMins: 50, allowMins: 25, startAt: '09:00' }, '番茄钟配置');
eq(pomoRule._configErrors, [], '合法番茄钟无配置错误');
eq('gate' in pomoRule, false, '只保留当前类型的配置');
const gateRule = M.normalizeRule({
  id: 'r_gate2', domain: 'x.com', lockType: 'gate',
  gate: { seconds: 30, incrementSeconds: 10, showDigits: false },
  overrideConfig: { mode: 'reason', reasonMinChars: 5 },
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 2 },
  targets: [{ kind: 'domain', value: 'x.com' }],
});
eq(gateRule.lockType, 'GATE', '闸门 lockType 大小写归一');
eq(gateRule.timeModel, 'BLACKLIST', '闸门 timeModel=BLACKLIST（兼容展示）');
eq(gateRule.defaultState, 'BLOCK', '闸门默认 BLOCK');
eq(gateRule.segments, [], '闸门清空 segments');
eq(gateRule.gate, { seconds: 30, incrementSeconds: 10, showDigits: false, reopen: 'every' }, '闸门配置（缺 reopen 保持旧行为 every）');
// 闸门重新计时方式：stay / once 归一化，非法值回 every。
eq(M.normalizeGateConfig({ reopen: 'stay' }).reopen, 'stay', 'reopen=stay 保留');
eq(M.normalizeGateConfig({ reopen: 'ONCE' }).reopen, 'once', 'reopen 大小写归一');
eq(M.normalizeGateConfig({ reopen: 'nope' }).reopen, 'every', '非法 reopen 回 every');
eq(M.normalizeGateConfig({}).reopen, 'every', '缺 reopen 默认 every');
// 站点家族：同一规则下子域名归成一个 key；通配 / 文件各有兜底。
const famRule = M.normalizeRule({
  domain: 'baidu.com', lockType: 'GATE',
  targets: [{ kind: 'domain', value: 'baidu.com' }],
});
eq(M.ruleSiteFamily(famRule, { kind: 'domain', value: 'baidu.com', host: 'baidu.com' }), 'baidu.com', '家族：主域');
eq(M.ruleSiteFamily(famRule, { kind: 'domain', value: 'tieba.baidu.com', host: 'tieba.baidu.com' }), 'baidu.com', '家族：子域名归到主域');
const famStar = M.normalizeRule({ domain: 'x.com', lockType: 'GATE', targets: [{ kind: 'domain', value: '*.x.com' }] });
eq(M.ruleSiteFamily(famStar, { kind: 'domain', value: 'a.x.com', host: 'a.x.com' }), 'x.com', '家族：*.x.com 取 x.com');
const famAll = M.normalizeRule({ domain: 'x.com', lockType: 'GATE', targets: [{ kind: 'domain', value: '*.*' }] });
eq(M.ruleSiteFamily(famAll, { kind: 'domain', value: 'a.com', host: 'a.com' }), 'a.com', '家族：*.* 退回主机名');
eq(gateRule.overrideConfig, { mode: 'reason', reasonMinChars: 5 }, '闸门保留突破档位');
eq(gateRule.unlockConfig.dailyLimit, 2, '闸门保留 unlockConfig');
eq(gateRule._configErrors, [], '合法闸门无配置错误');
{
  const bad = M.normalizeRule({ domain: 'x.com', lockType: 'GATE', gate: { seconds: 0 } });
  eq(bad._configErrors, ['BAD_GATE'], '规则级 BAD_GATE');
  eq(bad.gate.seconds, 1, '规则级 BAD_GATE 同时 clamp');
}
const schedLock = M.normalizeRule({
  id: 'r_sched_lock', domain: 'x.com', lockType: 'SCHEDULE',
  schedule: { direction: 'lock' },
  segments: [{ kind: 'daily', state: 'ALLOW', start: '22:00', end: '07:00', days: [1, 7] }],
});
eq(schedLock.timeModel, 'BLACKLIST', '计划锁定 lock → timeModel BLACKLIST');
eq(schedLock.defaultState, 'ALLOW', '计划锁定 lock → 默认放行');
eq(schedLock.segments.length, 1, '周历段保留');
eq(schedLock.segments[0].state, 'BLOCK', 'lock 方向强制窗口 BLOCK');
eq(schedLock.segments[0].days, [1, 7], '周历 days 保留');
eq(schedLock._configErrors, [], '计划锁定无配置错误');
const schedAllow = M.normalizeRule({
  id: 'r_sched_allow', domain: 'x.com', lockType: 'SCHEDULE',
  schedule: { direction: 'allow' },
  segments: [{ kind: 'daily', state: 'BLOCK', start: '15:00', end: '16:00' }],
});
eq(schedAllow.timeModel, 'WHITELIST', '计划锁定 allow → timeModel WHITELIST');
eq(schedAllow.defaultState, 'BLOCK', '计划锁定 allow → 默认拦截');
eq(schedAllow.segments[0].state, 'ALLOW', 'allow 方向强制窗口 ALLOW');
{
  const empty = M.normalizeRule({ domain: 'x.com', lockType: 'SCHEDULE', schedule: { direction: 'allow' } });
  eq(empty.segments, [], '计划锁定允许无段（全天拦截）');
  eq(empty._configErrors, [], '无段不报 NO_SEGMENTS');
}
const timedRule = M.normalizeRule({
  id: 'r_timed2', domain: 'x.com', lockType: 'TIMED',
  timed: { scheduled: true, startAt: '23:00', durationMins: 120, days: [5] },
});
eq(timedRule.timeModel, 'BLACKLIST', '锁定倒计时 timeModel BLACKLIST');
eq(timedRule.defaultState, 'ALLOW', '锁定倒计时默认放行（只在段内 / 手动锁定时拦）');
eq(timedRule.segments.length, 1, 'scheduled 生成一条 daily 段');
eq(timedRule.segments[0].start, '23:00', '生成段开始 = startAt');
eq(timedRule.segments[0].end, '01:00', '跨天段结束时间顺延');
eq(timedRule.segments[0].state, 'BLOCK', '生成段 state=BLOCK');
eq(timedRule.segments[0].days, [5], '生成段带星期');
eq(timedRule._configErrors, [], '合法锁定倒计时无配置错误');
{
  const allDay = M.normalizeRule({ domain: 'x.com', lockType: 'TIMED', timed: { startAt: '22:00', durationMins: 1440 } });
  eq(allDay.segments[0].start, allDay.segments[0].end, '1440 分钟 = 全天段（起止相同）');
  const manual = M.normalizeRule({ domain: 'x.com', lockType: 'TIMED', timed: { scheduled: false, durationMins: 30 } });
  eq(manual.segments, [], 'scheduled=false 不生成段');
  eq(manual._configErrors, [], 'scheduled=false 不报 NO_SEGMENTS');
  eq(manual.timed.scheduled, false, 'scheduled=false 保留');
}
const limitRule = M.normalizeRule({ id: 'r_limit2', domain: 'x.com', lockType: 'LIMIT', limit: { dailyMins: 45 } });
eq(limitRule.timeModel, 'BLACKLIST', '限定时间 timeModel BLACKLIST');
eq(limitRule.defaultState, 'ALLOW', '限定时间默认放行');
eq(limitRule.segments, [], '限定时间清空 segments');
eq(limitRule.limit, { dailyMins: 45 }, '限定时间配置');
eq(limitRule._configErrors, [], '合法限定时间无配置错误');
{
  const bad = M.normalizeRule({ domain: 'x.com', lockType: 'LIMIT', limit: { dailyMins: 0 } });
  eq(bad._configErrors, ['BAD_LIMIT'], '规则级 BAD_LIMIT');
}
// 旧规则（lockType 空）行为完全不变：类型字段只能为空，timeModel / segments 照旧。
const noLockRule = M.normalizeRule({ id: 'r_legacy2', domain: 'x.com', instantBlock: true, schedules: [{ start: '22:00', end: '23:59' }] });
eq(noLockRule.lockType, '', '旧规则 lockType 为空');
eq(noLockRule.timeModel, 'BLACKLIST', '旧规则 timeModel 不变');
eq(noLockRule.defaultState, 'BLOCK', '旧规则 instantBlock 仍默认 BLOCK');
eq(noLockRule.segments.length, 1, '旧规则旧 schedules 仍转段');
eq(noLockRule._configErrors, [], '旧规则不因新类型多出错误');
eq('pomodoro' in noLockRule, false, '旧规则不带新配置字段');
eq(M.isEngineV2Rule({ domain: 'x.com', lockType: 'GATE' }), true, 'lockType 走新引擎');
eq(M.isEngineV2Rule({ domain: 'x.com', instantBlock: true }), false, 'lockType 之外旧字段不误判');
{
  const sigA = JSON.parse(M.ruleSignature({ domain: 'x.com', lockType: 'POMODORO', pomodoro: { periodMins: 25, allowMins: 10 } }));
  const sigB = JSON.parse(M.ruleSignature({ domain: 'x.com', lockType: 'POMODORO', pomodoro: { periodMins: 25, allowMins: 20 } }));
  eq(sigA.lockType, 'POMODORO', 'ruleSignature 带 lockType');
  eq(sigA.pomodoro.allowMins, 10, 'ruleSignature 带类型配置');
  ok(sigA.pomodoro.allowMins !== sigB.pomodoro.allowMins, 'ruleSignature 能区分类型配置变化');
}
// 归一化幂等：normalize(normalize(x)) 与再归一化语义一致（存储回写 / 再校验安全）。
function stableJson(v) {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stableJson(v[k]); }).join(',') + '}';
  }
  return JSON.stringify(v);
}
function idempotent(rule, label) {
  const once = M.normalizeRule(rule);
  const twice = M.normalizeRule(once);
  eq(stableJson(twice), stableJson(once), label);
}
idempotent(pomoRule, '番茄钟归一化幂等');
idempotent(timedRule, '锁定倒计时归一化幂等');
idempotent(gateRule, '闸门归一化幂等');
idempotent(noLockRule, '旧规则归一化幂等');


console.log('\n· 内容屏蔽 CONTENT 归一化');
const contentRule = M.normalizeRule({
  id: 'r-content', name: '内容屏蔽', domain: 'bilibili.com',
  lockType: 'CONTENT',
  content: {
    keywords: ['短视频', '推荐', '短视频'],
    scrollFriction: { enabled: true, screens: 8 },
  },
});
eq(contentRule.lockType, 'CONTENT', '内容屏蔽 lockType');
eq(contentRule.content.keywords, ['短视频', '推荐'], '关键词去重');
eq(contentRule.content.scrollFriction, { enabled: true, screens: 8, dailyScreens: 40, dailyLoads: 0 }, '滚动摩擦配置（每天默认 5× 屏数）');
eq(contentRule.segments, [], '内容屏蔽没有时间窗');
eq(contentRule.timeModel, 'BLACKLIST', '内容屏蔽 timeModel=BLACKLIST');
eq(contentRule.defaultState, 'ALLOW', '内容屏蔽默认放行（不拦页面）');
eq(M.normalizeContentConfig({ keywords: ['a'], scrollFriction: { enabled: true, screens: 99 } }, []).scrollFriction.screens, 50, '屏数 clamp 50');
eq(M.normalizeContentConfig({ keywords: ['a'], scrollFriction: { enabled: true, screens: 4, dailyScreens: 0 } }, []).scrollFriction.dailyScreens, 0, '每天总量 0 = 不限');
eq(M.normalizeContentConfig({ keywords: ['a'], scrollFriction: { enabled: true, screens: 4, dailyScreens: 12 } }, []).scrollFriction.dailyScreens, 12, '每天总量原样保留');
eq(M.normalizeContentConfig({ keywords: ['短', 'ok'], scrollFriction: {} }, []).keywords, ['ok'], '短关键词丢弃');
const badContent = M.normalizeRule({
  domain: 'x.com', lockType: 'CONTENT', content: { keywords: ['oo'], scrollFriction: { enabled: true, screens: 100 } },
});
eq(badContent._configErrors, ['BAD_CONTENT_SCREENS'], '屏数越界配置错误');
eq(M.normalizeLockType('content'), 'CONTENT', 'normalizeLockType 接受 CONTENT');
eq(M.isEngineV2Rule({ domain: 'x.com', lockType: 'CONTENT' }), true, 'CONTENT 走新引擎');
idempotent(contentRule, '内容屏蔽归一化幂等');
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
