#!/usr/bin/env node
'use strict';
/*
 * 强度层纯函数测试（契约 §8.4 EN-01..18）。
 *   node tools/test-rule-unlock.js
 * 覆盖：密码哈希（PBKDF2-SHA256 / v3 格式 / 常数时间比较 / 无明文）、
 * 提前解锁（enabled / methods / 每日次数 / 冷却 / 密码 / 模拟缴费 / 限时豁免 /
 * 管理员 / grant 上限 / 作用域 / 不改规则）、规则变更保护（关闭 / 删除 /
 * 放宽时间 / 缩小目标 / 降低强度 / 增加解锁能力 / 加严放行 / 影响时段）、
 * 突破档位三档（open / reason / locked）、规则变更保护（locked 任意内容变化都要 auth）、
 * 加严采样（未来 14 天）、拦截页突破出口判定、变更日志。
 * 依赖：rule-model.js → rule-time.js → rule-unlock.js。
 */
const fs = require('fs');
const path = require('path');

globalThis.self = globalThis;

const LIB = path.join(__dirname, '..', 'src', 'lib');
require(path.join(LIB, 'rule-model.js'));
if (!fs.existsSync(path.join(LIB, 'rule-time.js'))) {
  console.error('✗ 缺少 src/lib/rule-time.js（时间层仍在实现中），无法运行强度层测试。');
  process.exit(1);
}
require(path.join(LIB, 'rule-time.js'));
require(path.join(LIB, 'rule-unlock.js'));

const {
  normalizeRule, evaluateTimeLayer, createClock,
  localDateKey, addDaysKey, epochForLocalDateStart,
  UNLOCK_ERROR,
  createPasswordHash, verifyPasswordHash, parsePasswordHash, passwordHashToConfig,
  constantTimeEqual,
  attemptEarlyUnlock, makeGrant, isGrantActive, summarizeUnlockBudget,
  guardRuleChange, isRuleTightening, blockPagePolicy, buildRuleChangeLog,
  sampleRuleState,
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
function ne(a, b, label) {
  ok(a !== b, label + '  (不应等于 ' + JSON.stringify(b) + ')');
}
function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}
async function rejects(promise, label) {
  try { await promise; ok(false, label + '  (应当抛错)'); }
  catch (_) { ok(true, label); }
}
function spy(fn) {
  const calls = [];
  const wrapped = function () {
    calls.push(Array.prototype.slice.call(arguments));
    return fn.apply(null, arguments);
  };
  wrapped.calls = calls;
  return wrapped;
}

const TZ = 'Asia/Shanghai';
const DAY_MS = 86400000;
const MIN_MS = 60000;
// 2026-10-24 23:00 +08，落在 22:00–07:00 的 BLOCK 段内。
const NOW = Date.UTC(2026, 9, 24, 15, 0, 0);
// 该 BLOCK 的自然结束：2026-10-25 07:00 +08。
const NATURAL = Date.UTC(2026, 9, 24, 23, 0, 0);
// 2026-10-24 15:00 +08，落在 ALLOW。
const NOW_ALLOW = Date.UTC(2026, 9, 24, 7, 0, 0);

function clockAt(ts, anomaly) {
  return {
    now: function () { return ts; },
    timezone: function () { return TZ; },
    anomaly: function () { return anomaly || null; },
    runtime: function () { return null; },
  };
}
function makeClockChecked(ts, anomaly) {
  // 优先走时间层导出的 createClock，验证它能接受同一套注入参数。
  if (typeof createClock === 'function') {
    return createClock({
      now: function () { return ts; },
      timezone: function () { return TZ; },
      anomaly: function () { return anomaly || null; },
      runtime: function () { return null; },
    });
  }
  return clockAt(ts, anomaly);
}

const GUARD_OPTS = { days: 7, sampleStepMins: 15 };

const PASSWORD_PLAIN = 'correct horse battery staple';
let HASH_STR = '';
let PASSWORD_CFG = null;
let BASE_RULE = null;

function makeBaseRule(unlockOverride, extra) {
  const rule = {
    id: 'r_night',
    name: '晚间禁刷抖音',
    enabled: true,
    overrideConfig: { mode: 'locked' },
    timeModel: 'BLACKLIST',
    defaultState: 'ALLOW',
    targets: [{ kind: 'domain', value: 'douyin.com', match: 'suffix' }],
    segments: [{
      id: 'seg_night', kind: 'daily', state: 'BLOCK',
      start: '22:00', end: '07:00', days: null,
    }],
    effectiveFrom: null,
    effectiveTo: null,
    unlockConfig: {
      enabled: true,
      methods: ['password'],
      dailyLimit: 1,
      cooldownMins: 0,
      exemptionMins: 5,
      scope: 'segment',
      password: PASSWORD_CFG,
    },
    actionConfig: {},
    protectionConfig: {},
  };
  if (unlockOverride) rule.unlockConfig = Object.assign({}, rule.unlockConfig, clone(unlockOverride));
  if (extra) {
    Object.keys(extra).forEach(function (k) {
      if (k === 'unlockConfig') {
        rule.unlockConfig = Object.assign({}, rule.unlockConfig, clone(extra.unlockConfig));
      } else {
        rule[k] = clone(extra[k]);
      }
    });
  }
  return normalizeRule(rule);
}

function attemptCtx(overrides) {
  return Object.assign({
    now: NOW,
    localDate: '2026-10-24',
    timezone: TZ,
    successCountToday: 0,
    lastSuccessAt: null,
    naturalUnlockAt: NATURAL,
    host: {},
  }, overrides || {});
}

(async function main() {
  HASH_STR = await createPasswordHash(PASSWORD_PLAIN, { iterations: 1000 });
  PASSWORD_CFG = passwordHashToConfig(HASH_STR);
  BASE_RULE = makeBaseRule(null, null);

  // ── EN-12 / EN-13：密码哈希 ───────────────────────────────────────
  console.log('· 密码哈希（EN-12 / EN-13）');
  ok(/^v3:\d+:[0-9a-f]{32,}:[0-9a-f]{64}$/.test(HASH_STR), 'v3:iterations:saltHex:hashHex 格式');
  ok(HASH_STR.indexOf('v3:1000:') === 0, 'iterations 写入哈希串');
  const hashParts = HASH_STR.split(':');
  eq(hashParts[2].length, 32, 'salt 至少 16 byte（32 hex）');
  eq(hashParts[3].length, 64, 'PBKDF2-SHA256 输出 256 bit（64 hex）');
  eq(HASH_STR.indexOf(PASSWORD_PLAIN), -1, '哈希串不含明文密码');
  eq(await verifyPasswordHash(HASH_STR, PASSWORD_PLAIN), true, '密码正确校验通过');
  eq(await verifyPasswordHash(HASH_STR, PASSWORD_PLAIN + 'x'), false, '密码错误校验失败');
  eq(await verifyPasswordHash('v3:not-a-hash', PASSWORD_PLAIN), false, '非法格式返回 false');
  eq(await verifyPasswordHash('v2:1000:aa:bb', PASSWORD_PLAIN), false, '不支持的版本返回 false');
  eq(await verifyPasswordHash(hashParts[0] + ':' + hashParts[1] + ':' + hashParts[2] + ':' + hashParts[3].slice(0, 32), PASSWORD_PLAIN), false,
    '截断哈希返回 false（常数时间比较不崩）');
  eq(await verifyPasswordHash(PASSWORD_CFG, PASSWORD_PLAIN), true, '支持 normalizeUnlockConfig 对象形态');
  eq(await verifyPasswordHash(HASH_STR, null), false, '非字符串密码返回 false');
  eq(parsePasswordHash(HASH_STR).iterations, 1000, 'parsePasswordHash 读回 iterations');
  eq(parsePasswordHash(HASH_STR).saltHex, hashParts[2].toLowerCase(), 'parsePasswordHash 读回 salt');
  eq(passwordHashToConfig(HASH_STR).algo, 'PBKDF2-SHA256', 'passwordHashToConfig 返回算法名');
  eq(constantTimeEqual('abcd', 'abcd'), true, '常数时间比较相等');
  eq(constantTimeEqual('abcd', 'abce'), false, '常数时间比较不同');
  eq(constantTimeEqual('abcd', 'abc'), false, '常数时间比较长度不同');

  const saltA = 'ab'.repeat(16);
  const detA = await createPasswordHash('pw', { iterations: 500, saltHex: saltA });
  const detB = await createPasswordHash('pw', { iterations: 500, saltHex: saltA });
  eq(detA, detB, '固定 salt/iterations 时结果确定');
  ok(detA.indexOf(saltA) > 0, '注入的 saltHex 被使用');
  await rejects(createPasswordHash('pw', { saltHex: '0011' }), 'salt 不足 16 byte 时拒绝');
  await rejects(createPasswordHash('pw', { iterations: 0 }), 'iterations < 1 时拒绝');
  const rngHash = await createPasswordHash('pw', {
    iterations: 500,
    rng: function (n) { return new Uint8Array(n).fill(0xab); },
  });
  ok(rngHash.split(':')[2] === 'ab'.repeat(16), 'opts.rng 可注入并生成 salt');

  const ruleJson = JSON.stringify(BASE_RULE);
  eq(ruleJson.indexOf(PASSWORD_PLAIN), -1, '规则 JSON 不含明文密码');
  eq(ruleJson.indexOf(HASH_STR), -1, '规则 JSON 不自带 v3 哈希串（存的是 salt/hash 字段）');
  eq(BASE_RULE.unlockConfig.password.hash.length, 64, '规则存储的密码字段是 64 hex 哈希');

  // ── EN-16：grant 上限与不可变规则 ─────────────────────────────────
  console.log('· grant（EN-16）');
  const grant = makeGrant(BASE_RULE, 'password', { now: NOW, naturalUnlockAt: NATURAL });
  eq(grant.ruleId, 'r_night', 'grant.ruleId');
  eq(grant.method, 'password', 'grant.method');
  eq(grant.grantedAt, NOW, 'grant.grantedAt');
  eq(grant.until, NOW + 5 * MIN_MS, 'grant.until 被 exemptionMins 封顶（自然结束更远）');
  eq(grant.scope, 'segment', 'grant.scope 默认 segment');
  eq(isGrantActive(grant, NOW), true, 'grant 在有效期内');
  eq(isGrantActive(grant, NOW + 5 * MIN_MS), false, '到 until 即失效（半开区间）');
  eq(isGrantActive(grant, NOW + 6 * MIN_MS), false, '过期 grant 失效');
  eq(isGrantActive(null, NOW), false, 'null grant 无效');
  const grantNearEnd = makeGrant(BASE_RULE, 'password', { now: NOW, naturalUnlockAt: NOW + 2 * MIN_MS });
  eq(grantNearEnd.until, NOW + 2 * MIN_MS, '自然结束更近时 grant.until 取自然结束');
  const sessionRule = makeBaseRule({ scope: 'session' });
  eq(makeGrant(sessionRule, 'password', { now: NOW, naturalUnlockAt: NATURAL }).scope, 'session',
    'grant 作用域保留 session');
  const allowClock = clockAt(NOW_ALLOW);
  const grantNoEnd = makeGrant(BASE_RULE, 'password', { now: NOW_ALLOW, clock: allowClock });
  eq(grantNoEnd.until, NOW_ALLOW + 5 * MIN_MS, '无自然结束时 grant.until = now + exemptionMins');
  const farGrant = makeGrant(makeBaseRule({ exemptionMins: 30 }), 'password',
    { now: NOW, naturalUnlockAt: NOW + 10 * 60 * MIN_MS });
  eq(farGrant.until, NOW + 30 * MIN_MS, '自定义 exemptionMins=30 生效');

  // ── 提前解锁的配置闸门（EN-10 / EN-11 / EN-17）────────────────────
  console.log('· 提前解锁配置闸门（EN-10 / EN-11 / EN-17）');
  const disabledRule = makeBaseRule({ enabled: false });
  let res = await attemptEarlyUnlock(disabledRule, 'password', { password: PASSWORD_PLAIN }, attemptCtx());
  eq(res.ok, false, 'enabled=false 拒绝解锁');
  eq(res.error, UNLOCK_ERROR.UNLOCK_DISABLED, '错误码 UNLOCK_DISABLED');
  eq(res.counted, false, '失败不计数');

  res = await attemptEarlyUnlock(BASE_RULE, 'admin', { token: 'x' }, attemptCtx());
  eq(res.ok, false, '方法不在 methods 中拒绝');
  eq(res.error, UNLOCK_ERROR.METHOD_NOT_ALLOWED, '错误码 METHOD_NOT_ALLOWED');

  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ successCountToday: 1 }));
  eq(res.ok, false, '今日次数用尽拒绝');
  eq(res.error, UNLOCK_ERROR.DAILY_LIMIT, '错误码 DAILY_LIMIT');
  eq(res.retryAt, epochForLocalDateStart(addDaysKey('2026-10-24', 1), TZ), 'DAILY_LIMIT 给次日零点 retryAt');
  eq(res.counted, false, 'DAILY_LIMIT 不计数');

  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ timeState: 'ALLOW' }));
  eq(res.ok, false, '时间层不是 BLOCK 时拒绝解锁');
  eq(res.error, UNLOCK_ERROR.NOT_LOCKED, '错误码 NOT_LOCKED');
  eq(res.counted, false, 'NOT_LOCKED 不消耗次数');
  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ timeState: 'INACTIVE' }));
  eq(res.error, UNLOCK_ERROR.NOT_LOCKED, '规则未生效时也拒绝解锁');
  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ timeState: 'BLOCK' }));
  eq(res.ok, true, 'BLOCK 时正常解锁');

  const zeroRule = makeBaseRule({ dailyLimit: 0 });
  res = await attemptEarlyUnlock(zeroRule, 'password', { password: PASSWORD_PLAIN }, attemptCtx());
  eq(res.error, UNLOCK_ERROR.DAILY_LIMIT, 'dailyLimit=0 直接拒绝');

  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ localDate: '2026-10-25', successCountToday: 0, now: NOW + DAY_MS }));
  eq(res.ok, true, '次日 localDate 计数重置后可解锁');

  const cooldownRule = makeBaseRule({ cooldownMins: 10 });
  const cooldownCtx = attemptCtx({ lastSuccessAt: NOW - 5 * MIN_MS });
  const cooldownHost = { verifyPassword: spy(async function () { return true; }) };
  cooldownCtx.host = cooldownHost;
  res = await attemptEarlyUnlock(cooldownRule, 'password', { password: PASSWORD_PLAIN }, cooldownCtx);
  eq(res.ok, false, '冷却内再次解锁被拒绝');
  eq(res.error, UNLOCK_ERROR.COOLDOWN, '错误码 COOLDOWN');
  eq(res.retryAt, NOW - 5 * MIN_MS + 10 * MIN_MS, 'COOLDOWN 给出剩余时间 retryAt');
  eq(res.counted, false, 'COOLDOWN 不消耗次数');
  eq(cooldownHost.verifyPassword.calls.length, 0, '冷却内不校验密码（不接触凭据）');

  res = await attemptEarlyUnlock(cooldownRule, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ lastSuccessAt: NOW - 11 * MIN_MS }));
  eq(res.ok, true, '冷却结束后可解锁');

  // ── EN-12：密码正确 / 错误 / host 注入 ─────────────────────────────
  console.log('· 密码解锁（EN-12）');
  const verifySpy = spy(function (stored, input) { return verifyPasswordHash(stored, input); });
  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: 'wrong-password' },
    attemptCtx({ host: { verifyPassword: verifySpy } }));
  eq(res.ok, false, '密码错误失败');
  eq(res.error, UNLOCK_ERROR.BAD_CREDENTIAL, '错误码 BAD_CREDENTIAL');
  eq(res.grant, undefined, '失败不生成 grant（不打开目标）');
  eq(verifySpy.calls.length, 1, 'host.verifyPassword 被调用一次');

  const beforeRun = clone(BASE_RULE);
  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN },
    attemptCtx({ host: { verifyPassword: verifySpy } }));
  eq(res.ok, true, '密码正确解锁成功');
  eq(res.counted, true, '成功 counted=true');
  eq(res.grant.until, NOW + 5 * MIN_MS, '成功 grant 到 now+exemptionMins');
  eq(res.grant.method, 'password', '成功 grant.method=password');
  eq(JSON.stringify(BASE_RULE), JSON.stringify(beforeRun), '解锁不修改规则本身');
  eq(JSON.stringify(verifySpy.calls[verifySpy.calls.length - 1][0]), JSON.stringify(PASSWORD_CFG),
    'host 收到规则里的密码配置对象');

  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: PASSWORD_PLAIN }, attemptCtx());
  eq(res.ok, true, '未注入 host 时退回内置哈希校验');

  const noPwRule = makeBaseRule({ password: null });
  res = await attemptEarlyUnlock(noPwRule, 'password', { password: 'x' }, attemptCtx());
  eq(res.ok, false, '规则未配置密码时拒绝');
  eq(res.error, UNLOCK_ERROR.NO_PASSWORD, '错误码 NO_PASSWORD');

  // ── EN-14：模拟缴费 ───────────────────────────────────────────────
  console.log('· 模拟缴费（EN-14）');
  const payRule = makeBaseRule({ methods: ['payment_mock'], paymentMock: { enabled: true, priceLabel: '¥1.00' } });
  const paySpy = spy(async function () { return { ok: true, receiptId: 'mock_receipt_1' }; });
  res = await attemptEarlyUnlock(payRule, 'payment_mock', {}, attemptCtx({ host: { requestMockPayment: paySpy } }));
  eq(res.ok, true, '模拟缴费成功生成 grant');
  eq(paySpy.calls.length, 1, '只调用注入的 requestMockPayment 一次');
  eq(paySpy.calls[0][0].provider, 'mock', '请求标明 provider=mock');
  eq(paySpy.calls[0][0].ruleId, 'r_night', '请求带 ruleId');
  eq(paySpy.calls[0][0].priceLabel, '¥1.00', '请求带价格文案');
  const cancelSpy = spy(async function () { return { ok: false }; });
  res = await attemptEarlyUnlock(payRule, 'payment_mock', {}, attemptCtx({ host: { requestMockPayment: cancelSpy } }));
  eq(res.ok, false, '模拟缴费取消失败');
  eq(res.error, UNLOCK_ERROR.PAYMENT_CANCELLED, '错误码 PAYMENT_CANCELLED');
  eq(res.grant, undefined, '取消缴费不生成 grant');
  res = await attemptEarlyUnlock(payRule, 'payment_mock', {}, attemptCtx());
  eq(res.ok, false, '缺少模拟缴费宿主时拒绝');
  const payDisabledRule = makeBaseRule({ methods: ['payment_mock'], paymentMock: { enabled: false } });
  res = await attemptEarlyUnlock(payDisabledRule, 'payment_mock', {}, attemptCtx({ host: { requestMockPayment: paySpy } }));
  eq(res.error, UNLOCK_ERROR.DISABLED, 'paymentMock.enabled=false 时 DISABLED');

  // ── EN-15：管理员豁免 ─────────────────────────────────────────────
  console.log('· 管理员豁免（EN-15）');
  const adminRule = makeBaseRule({
    methods: ['admin'],
    admin: { enabled: true, tokenHash: 'admin-token-hash' },
  });
  const adminSpy = spy(async function (hash, token) { return hash === 'admin-token-hash' && token === 'good-token'; });
  res = await attemptEarlyUnlock(adminRule, 'admin', { adminToken: 'good-token' },
    attemptCtx({ host: { verifyAdminToken: adminSpy } }));
  eq(res.ok, true, '宿主验证通过后管理员解锁成功');
  eq(adminSpy.calls.length, 1, 'verifyAdminToken 被调用一次');
  eq(adminSpy.calls[0][0], 'admin-token-hash', 'verifyAdminToken 收到 tokenHash');
  eq(adminSpy.calls[0][1], 'good-token', 'verifyAdminToken 收到 token');
  res = await attemptEarlyUnlock(adminRule, 'admin', { adminToken: 'bad-token' },
    attemptCtx({ host: { verifyAdminToken: adminSpy } }));
  eq(res.ok, false, '错误管理员 token 拒绝');
  eq(res.error, UNLOCK_ERROR.BAD_ADMIN_TOKEN, '错误码 BAD_ADMIN_TOKEN');
  res = await attemptEarlyUnlock(adminRule, 'admin', { adminToken: 'good-token' }, attemptCtx());
  eq(res.ok, false, '无宿主验证时管理员解锁拒绝');

  // ── 限时豁免（EN-16 作用域）───────────────────────────────────────
  console.log('· 限时豁免');
  const timedRule = makeBaseRule({ methods: ['timed_exemption'], timedExemption: { enabled: true, mins: 10 } });
  res = await attemptEarlyUnlock(timedRule, 'timed_exemption', {}, attemptCtx());
  eq(res.ok, true, '限时豁免不需要凭据');
  eq(res.grant.until, NOW + 5 * MIN_MS, '限时豁免 grant 上限仍按 exemptionMins');
  const timedDisabled = makeBaseRule({ methods: ['timed_exemption'], timedExemption: { enabled: false } });
  res = await attemptEarlyUnlock(timedDisabled, 'timed_exemption', {}, attemptCtx());
  eq(res.error, UNLOCK_ERROR.DISABLED, 'timedExemption.enabled=false 时 DISABLED');

  // ── 解锁预算摘要 ─────────────────────────────────────────────────
  console.log('· 解锁预算摘要');
  let budget = summarizeUnlockBudget(BASE_RULE, {}, NOW);
  eq(budget.remainingToday, 1, '剩余次数 = dailyLimit');
  eq(budget.canUnlock, true, '有剩余且无冷却时可解锁');
  eq(budget.reason, null, '可用时 reason=null');
  budget = summarizeUnlockBudget(BASE_RULE, { r_night: { count: 1 } }, NOW);
  eq(budget.remainingToday, 0, '用尽后剩余 0');
  eq(budget.canUnlock, false, '用尽后不可解锁');
  eq(budget.reason, UNLOCK_ERROR.DAILY_LIMIT, '用尽后 reason=DAILY_LIMIT');
  budget = summarizeUnlockBudget(cooldownRule, { r_night: { count: 0, lastSuccessAt: NOW - MIN_MS } }, NOW);
  eq(budget.cooldownUntil, NOW - MIN_MS + 10 * MIN_MS, '摘要给出冷却结束时刻');
  eq(budget.cooldownRemainingMins, 9, '摘要给出冷却剩余分钟（向上取整）');
  eq(budget.canUnlock, false, '冷却中不可解锁');
  eq(budget.reason, UNLOCK_ERROR.COOLDOWN, '冷却中 reason=COOLDOWN');
  budget = summarizeUnlockBudget(cooldownRule, { r_night: { count: 0, lastSuccessAt: NOW - 11 * MIN_MS } }, NOW);
  eq(budget.canUnlock, true, '冷却结束后可解锁');
  budget = summarizeUnlockBudget(disabledRule, {}, NOW);
  eq(budget.enabled, false, '摘要标记 unlock 未启用');
  eq(budget.canUnlock, false, '未启用时不可解锁');
  // 跨天后「每日次数」归零，但冷却仍按上次成功时刻生效。
  const yesterdayUsage = { r_night: { date: '2026-10-23', count: 1, lastSuccessAt: NOW - 30 * MIN_MS } };
  budget = summarizeUnlockBudget(BASE_RULE, yesterdayUsage, NOW, { localDate: '2026-10-24' });
  eq(budget.usedToday, 0, '跨天后已用次数归零');
  eq(budget.remainingToday, 1, '跨天后剩余次数恢复');
  eq(budget.canUnlock, true, '跨天后可解锁');
  budget = summarizeUnlockBudget(BASE_RULE, yesterdayUsage, NOW, { tz: TZ });
  eq(budget.remainingToday, 1, '传 tz 也能识别跨天');
  budget = summarizeUnlockBudget(cooldownRule,
    { r_night: { date: '2026-10-23', count: 1, lastSuccessAt: NOW - MIN_MS } }, NOW, { localDate: '2026-10-24' });
  eq(budget.remainingToday, 1, '跨天后次数恢复');
  eq(budget.cooldownUntil, NOW - MIN_MS + 10 * MIN_MS, '冷却跨天仍然生效');
  eq(budget.canUnlock, false, '冷却未结束时仍不可解锁');

  // ── 规则变更保护（locked：任何内容变化都要 auth）────────────────────
  console.log('· 规则变更保护（locked）');
  const clock = makeClockChecked(NOW);

  const sameSnapshot = clone(BASE_RULE);
  let guard = guardRuleChange(BASE_RULE, clone(BASE_RULE), clock, GUARD_OPTS);
  eq(guard.allowed, true, '内容没变时不需要解锁');
  eq(guard.needsUnlock, false, '内容没变 needsUnlock=false');
  eq(guard.impact.blockWindowsRemoved.length, 0, '内容没变不提示影响');
  eq(JSON.stringify(BASE_RULE), JSON.stringify(sameSnapshot), '守卫不修改传入规则');

  const openBefore = makeBaseRule(null, { overrideConfig: { mode: 'open' } });
  guard = guardRuleChange(openBefore, null, clock, GUARD_OPTS);
  eq(guard.allowed, true, 'open 规则删除直接允许');
  eq(guard.needsUnlock, false, 'open 规则不需要解锁');
  guard = guardRuleChange(openBefore, makeBaseRule(null, { overrideConfig: { mode: 'open' }, enabled: false }), clock, GUARD_OPTS);
  eq(guard.allowed, true, 'open 规则关闭不受保护');
  guard = guardRuleChange(openBefore, makeBaseRule(null, { overrideConfig: { mode: 'open' }, segments: [] }), clock, GUARD_OPTS);
  eq(guard.allowed, true, 'open 规则放宽时间不受保护');
  const reasonBefore = makeBaseRule(null, { overrideConfig: { mode: 'reason', reasonMinChars: 5 } });
  guard = guardRuleChange(reasonBefore, null, clock, GUARD_OPTS);
  eq(guard.allowed, true, 'reason 规则删除不受保护');
  eq(guard.needsUnlock, false, 'reason 规则不需要解锁');

  const disabledAfter = makeBaseRule(null, { enabled: false });
  guard = guardRuleChange(BASE_RULE, disabledAfter, clock, GUARD_OPTS);
  eq(guard.allowed, false, 'EN-01 关闭 locked 规则需解锁');
  eq(guard.needsUnlock, true, 'EN-01 needsUnlock=true');
  ok(guard.violations.indexOf('DISABLE') >= 0, 'EN-01 违规项含 DISABLE');
  ok(guard.impact.blockWindowsRemoved.length > 0, 'EN-01 影响提示含被移除的拦截时段');

  guard = guardRuleChange(BASE_RULE, null, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-02 删除 locked 规则需解锁');
  ok(guard.violations.indexOf('DELETE') >= 0, 'EN-02 违规项含 DELETE');
  ok(guard.impact.blockWindowsRemoved.length > 0, 'EN-02 提示影响时段');

  const relaxedTime = makeBaseRule(null, { segments: [] });
  guard = guardRuleChange(BASE_RULE, relaxedTime, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-03 放宽时间需解锁');
  ok(guard.violations.indexOf('RELAX_TIME') >= 0, 'EN-03 违规项含 RELAX_TIME');
  ok(guard.impact.blockWindowsRemoved.length >= 1, 'EN-03 impact.blockWindowsRemoved 非空');
  ok(guard.impact.blockWindowsRemoved.every(function (w) { return w.start < w.end; }),
    'EN-03 每个移除时段 start < end');

  const relaxedWindows = guard.impact.blockWindowsRemoved;
  eq(relaxedWindows.length, 8, '7 天窗口内移除 8 个夜间拦截时段（含首尾两个不完整窗口）');
  ok(relaxedWindows.filter(function (w) { return w.end - w.start >= 7 * 60 * MIN_MS; }).length >= 7,
    '多数移除时段覆盖完整夜间 BLOCK');
  ok(relaxedWindows[0].start >= NOW, '影响时段从当前时刻起算');
  ok(relaxedWindows[relaxedWindows.length - 1].end <= NOW + 7 * DAY_MS, '影响时段不超过采样窗口');

  const tightenedTime = makeBaseRule(null, {
    segments: [
      { id: 'seg_night', kind: 'daily', state: 'BLOCK', start: '22:00', end: '07:00', days: null },
      { id: 'seg_morning', kind: 'daily', state: 'BLOCK', start: '09:00', end: '10:00', days: null },
    ],
  });
  guard = guardRuleChange(BASE_RULE, tightenedTime, clock, GUARD_OPTS);
  eq(guard.allowed, false, 'EN-04 locked 规则加严也要解锁（任何内容变化）');
  eq(guard.needsUnlock, true, 'EN-04 needsUnlock=true');
  ok(guard.violations.indexOf('CONTENT_CHANGE') >= 0, 'EN-04 违规项含 CONTENT_CHANGE');
  eq(guard.impact.blockWindowsRemoved.length, 0, 'EN-04 加严不移除时段');

  guard = guardRuleChange(BASE_RULE, makeBaseRule(null, { name: '改个名字' }), clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'locked 规则仅改名也要解锁');
  ok(guard.violations.indexOf('CONTENT_CHANGE') >= 0, '仅改名违规项 CONTENT_CHANGE');

  const twoTargets = makeBaseRule(null, {
    targets: [
      { kind: 'domain', value: 'douyin.com', match: 'suffix' },
      { kind: 'domain', value: 'tiktok.com', match: 'suffix' },
    ],
  });
  const oneTarget = makeBaseRule(null, {
    targets: [{ kind: 'domain', value: 'douyin.com', match: 'suffix' }],
  });
  guard = guardRuleChange(twoTargets, oneTarget, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-05 缩小目标集合需解锁');
  ok(guard.violations.indexOf('CHANGE_TARGETS') >= 0, 'EN-05 违规项含 CHANGE_TARGETS');
  guard = guardRuleChange(oneTarget, twoTargets, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-05 locked 规则扩大目标也是内容变化，仍要解锁');
  ok(guard.violations.indexOf('CONTENT_CHANGE') >= 0, 'EN-05 扩大目标违规项 CONTENT_CHANGE');
  const withWhitelist = makeBaseRule(null, {
    exceptions: [{ kind: 'domain', value: 'safe.example' }],
  });
  guard = guardRuleChange(BASE_RULE, withWhitelist, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-05 增加规则级对象白名单需解锁（适用范围变小）');
  ok(guard.violations.indexOf('CHANGE_TARGETS') >= 0, 'EN-05 加白名单违规项含 CHANGE_TARGETS');
  guard = guardRuleChange(withWhitelist, BASE_RULE, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-05 locked 规则移除白名单也是内容变化，仍要解锁');
  ok(guard.violations.indexOf('CONTENT_CHANGE') >= 0, 'EN-05 移除白名单违规项 CONTENT_CHANGE');

  const openAfter = makeBaseRule(null, { overrideConfig: { mode: 'open' } });
  guard = guardRuleChange(BASE_RULE, openAfter, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-06 locked→open 需解锁');
  ok(guard.violations.indexOf('LOWER_OVERRIDE') >= 0, 'EN-06 违规项含 LOWER_OVERRIDE');
  guard = guardRuleChange(reasonBefore, BASE_RULE, clock, GUARD_OPTS);
  eq(guard.allowed, true, 'reason→locked 是加严：before 不是 locked，不拦');

  const clockAllow = makeClockChecked(NOW_ALLOW);
  eq(evaluateTimeLayer(BASE_RULE, clockAllow).state, 'ALLOW', 'EN-07 前提：当前处于 ALLOW 段');
  guard = guardRuleChange(BASE_RULE, disabledAfter, clockAllow, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'EN-07 ALLOW 段内关闭规则仍需解锁');
  ok(guard.violations.indexOf('DISABLE') >= 0, 'EN-07 违规项含 DISABLE');

  guard = guardRuleChange(BASE_RULE, makeBaseRule(null, {
    unlockConfig: { enabled: true, methods: ['password', 'payment_mock'], paymentMock: { enabled: true } },
  }), clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, '增加解锁方式需解锁');
  ok(guard.violations.indexOf('ADD_UNLOCK') >= 0, '违规项含 ADD_UNLOCK');
  guard = guardRuleChange(BASE_RULE, makeBaseRule(null, { unlockConfig: { dailyLimit: 3 } }), clock, GUARD_OPTS);
  ok(guard.violations.indexOf('ADD_UNLOCK') >= 0, '提高 dailyLimit 需解锁');
  guard = guardRuleChange(BASE_RULE, makeBaseRule(null, { unlockConfig: { exemptionMins: 30 } }), clock, GUARD_OPTS);
  ok(guard.violations.indexOf('ADD_UNLOCK') >= 0, '延长 exemptionMins 需解锁');

  const forcedPolicy = makeBaseRule(null, {
    protectionConfig: { editPolicy: 'tighten_only' },
  });
  eq(forcedPolicy.protectionConfig.editPolicy, 'unlock_required', 'locked 规则强制 editPolicy=unlock_required');
  guard = guardRuleChange(forcedPolicy, tightenedTime, clock, GUARD_OPTS);
  eq(guard.needsUnlock, true, 'locked 规则即使想改 editPolicy 也要解锁');

  guard = guardRuleChange(openBefore, disabledAfter, clock, GUARD_OPTS);
  eq(guard.allowed, true, 'open 规则关闭不受保护');

  const guardSnapshot = clone(BASE_RULE);
  guardRuleChange(BASE_RULE, disabledAfter, clock, GUARD_OPTS);
  eq(JSON.stringify(BASE_RULE), JSON.stringify(guardSnapshot), '守卫不修改传入规则');

  const anomalyClock = makeClockChecked(NOW, { code: 'clock_jump' });
  guard = guardRuleChange(BASE_RULE, disabledAfter, anomalyClock, GUARD_OPTS);
  eq(guard.needsUnlock, true, '时钟异常时关闭规则仍需解锁（fail-closed）');
  eq(guard.impact.blockWindowsRemoved.length, 0, '时钟异常时不编造影响时段');

  // ── isRuleTightening（契约 §1.5 / 突破档位强度）────────────────────
  console.log('· isRuleTightening（突破档位强度 + 未来 14 天采样）');
  const reasonAfter = makeBaseRule(null, { overrideConfig: { mode: 'reason', reasonMinChars: 5 } });
  eq(isRuleTightening(BASE_RULE, tightenedTime, clock, GUARD_OPTS), true, '新增 BLOCK 段 = 加严');
  eq(isRuleTightening(BASE_RULE, relaxedTime, clock, GUARD_OPTS), false, '移除 BLOCK 段 = 放宽');
  const extendedTime = makeBaseRule(null, {
    segments: [{ id: 'seg_night', kind: 'daily', state: 'BLOCK', start: '22:00', end: '08:00', days: null }],
  });
  eq(isRuleTightening(BASE_RULE, extendedTime, clock, GUARD_OPTS), true, '延长 BLOCK 段 = 加严');
  const shortenedTime = makeBaseRule(null, {
    segments: [{ id: 'seg_night', kind: 'daily', state: 'BLOCK', start: '23:00', end: '07:00', days: null }],
  });
  eq(isRuleTightening(BASE_RULE, shortenedTime, clock, GUARD_OPTS), false, '缩短 BLOCK 段 = 放宽');

  eq(isRuleTightening(BASE_RULE, disabledAfter, clock, GUARD_OPTS), false, '关闭规则不算加严');
  eq(isRuleTightening(BASE_RULE, openAfter, clock, GUARD_OPTS), false, 'locked→open 降低档位不算加严');
  eq(isRuleTightening(BASE_RULE, reasonAfter, clock, GUARD_OPTS), false, 'locked→reason 降低档位不算加严');
  eq(isRuleTightening(reasonAfter, BASE_RULE, clock, GUARD_OPTS), true, 'reason→locked 时间不变 = 加严');
  eq(isRuleTightening(openBefore, reasonAfter, clock, GUARD_OPTS), true, 'open→reason = 加严');
  eq(isRuleTightening(reasonAfter, openBefore, clock, GUARD_OPTS), false, 'reason→open = 放宽');
  eq(isRuleTightening(BASE_RULE, makeBaseRule(null, { unlockConfig: { dailyLimit: 5 } }), clock, GUARD_OPTS), false,
    '增加解锁能力不算加严');
  eq(isRuleTightening(twoTargets, oneTarget, clock, GUARD_OPTS), false, '缩小目标不算加严');
  eq(isRuleTightening(oneTarget, twoTargets, clock, GUARD_OPTS), true, '扩大目标且时间不变 = 加严');
  eq(isRuleTightening(BASE_RULE, extendedTime, makeClockChecked(NOW, { code: 'clock_jump' }), GUARD_OPTS), false,
    '时钟异常时 fail-closed（不判定为加严）');

  // 默认采样窗口必须覆盖未来 14 天：用探针记录采样器问到的最大时刻。
  const origSeg = self.evaluateSegment;
  let maxAskedAt = 0;
  self.evaluateSegment = function (seg, c) {
    var t = c && typeof c.now === "function" ? c.now() : Number(c);
    if (t > maxAskedAt) maxAskedAt = t;
    return origSeg(seg, c);
  };
  let horizonTightening = false;
  try {
    horizonTightening = isRuleTightening(BASE_RULE, extendedTime, clock, { sampleStepMins: 60 });
  } finally {
    self.evaluateSegment = origSeg;
  }
  eq(horizonTightening, true, '默认窗口下延长 BLOCK 段判定为加严');
  ok(maxAskedAt - NOW >= 13 * DAY_MS, '默认采样覆盖未来约 14 天（maxAskedAt ≥ now+13d）');
  ok(maxAskedAt < NOW + 15 * DAY_MS, '默认采样不超过 15 天');

  // 轻量采样与时间层整体判定逐点一致（段语义仍由 rule-time 提供）。
  const crossCheckTimes = [
    NOW, NOW_ALLOW,
    Date.UTC(2026, 9, 24, 14, 0, 0), // 本地 22:00（BLOCK 段开始，算命中）
    Date.UTC(2026, 9, 24, 23, 0, 0), // 本地次日 07:00（BLOCK 段结束，算不命中）
    Date.UTC(2026, 9, 24, 22, 59, 0), // 本地次日 06:59
  ];
  let crossOk = true;
  let crossDetail = '';
  crossCheckTimes.forEach(function (t) {
    const full = evaluateTimeLayer(BASE_RULE, clockAt(t)).state;
    const light = sampleRuleState(BASE_RULE, clockAt(t), t);
    if (full !== light) {
      crossOk = false;
      crossDetail += ' t=' + t + ' full=' + full + ' light=' + light;
    }
  });
  ok(crossOk, '轻量采样与 evaluateTimeLayer 逐点一致' + crossDetail);
  const future = NOW + 3 * DAY_MS;
  eq(sampleRuleState(BASE_RULE, clockAt(future), future),
    evaluateTimeLayer(BASE_RULE, clockAt(future)).state, '未来时刻两种采样一致');
  const expired = makeBaseRule(null, { effectiveTo: '2026-10-24' });
  const afterExpiry = NOW + 2 * DAY_MS;
  eq(sampleRuleState(expired, clockAt(afterExpiry), afterExpiry), 'INACTIVE',
    '轻量采样遵守 effectiveTo（已过期 → INACTIVE）');
  eq(evaluateTimeLayer(expired, clockAt(afterExpiry)).state, 'INACTIVE', '时间层同样判 INACTIVE（对照）');

  // ── 阶段 2：锁定类型的采样与加严判定 ────────────────────────────
  console.log('· 阶段 2 锁定类型采样（POMODORO / GATE / LIMIT / TIMED）');
  function lockClock(ts, runtime) {
    return {
      now: function () { return ts; },
      timezone: function () { return TZ; },
      anomaly: function () { return null; },
      runtime: function (key) {
        if (typeof runtime !== 'function') return null;
        var v = runtime(key);
        return v == null ? null : v;
      },
    };
  }
  // 上海 2026-10-24：09:10 / 09:40（番茄钟 09:00 起每 60 分钟放行 30 分钟）
  const POMO_ALLOW_TS = Date.UTC(2026, 9, 24, 1, 10);
  const POMO_BLOCK_TS = Date.UTC(2026, 9, 24, 1, 40);
  const pomoLockType = normalizeRule({
    id: 'r_pomo_sample', name: '番茄钟采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'POMODORO',
    pomodoro: { periodMins: 60, allowMins: 30, startAt: '09:00' },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1 },
  });
  eq(sampleRuleState(pomoLockType, clockAt(POMO_ALLOW_TS), POMO_ALLOW_TS), 'ALLOW',
    'POMODORO 放行窗口采样 ALLOW（不再采成默认状态）');
  eq(sampleRuleState(pomoLockType, clockAt(POMO_BLOCK_TS), POMO_BLOCK_TS), 'BLOCK',
    'POMODORO 拦截窗口采样 BLOCK');
  eq(sampleRuleState(pomoLockType, clockAt(POMO_ALLOW_TS), POMO_ALLOW_TS),
    evaluateTimeLayer(pomoLockType, clockAt(POMO_ALLOW_TS)).state, 'POMODORO 采样与时间层一致（放行）');
  eq(sampleRuleState(pomoLockType, clockAt(POMO_BLOCK_TS), POMO_BLOCK_TS),
    evaluateTimeLayer(pomoLockType, clockAt(POMO_BLOCK_TS)).state, 'POMODORO 采样与时间层一致（拦截）');
  const anomalyLockClock = makeClockChecked(POMO_ALLOW_TS, { code: 'clock_jump' });
  eq(sampleRuleState(pomoLockType, anomalyLockClock, POMO_ALLOW_TS), 'BLOCK',
    'POMODORO 时钟异常时采样 fail-closed BLOCK');

  const gateLockType = normalizeRule({
    id: 'r_gate_sample', name: '闸门采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'GATE', gate: { seconds: 10 },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
  });
  eq(sampleRuleState(gateLockType, clockAt(NOW), NOW), 'BLOCK', 'GATE 夜晚采样 BLOCK');
  eq(sampleRuleState(gateLockType, clockAt(NOW_ALLOW), NOW_ALLOW), 'BLOCK', 'GATE 白天采样也 BLOCK');
  eq(sampleRuleState(gateLockType, clockAt(NOW), NOW),
    evaluateTimeLayer(gateLockType, clockAt(NOW)).state, 'GATE 采样与时间层一致');
  const gateExpired = normalizeRule({
    id: 'r_gate_expired', lockType: 'GATE', gate: { seconds: 10 },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
    effectiveTo: '2026-10-24',
  });
  const gateAfterExpiry = NOW + 2 * DAY_MS;
  eq(sampleRuleState(gateExpired, clockAt(gateAfterExpiry), gateAfterExpiry), 'INACTIVE',
    'GATE 过期后采样 INACTIVE（仍走有效日期检查）');

  const limitLockType = normalizeRule({
    id: 'r_limit_sample', name: '限定时间采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'LIMIT', limit: { dailyMins: 30 },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
  });
  const limitOverClock = lockClock(NOW, function (key) {
    return key === 'limit_r_limit_sample' ? { date: '2026-10-24', secs: 1900 } : null;
  });
  const limitUnderClock = lockClock(NOW, function (key) {
    return key === 'limit_r_limit_sample' ? { date: '2026-10-24', secs: 100 } : null;
  });
  eq(sampleRuleState(limitLockType, limitOverClock, NOW), 'BLOCK', 'LIMIT 超额度采样 BLOCK');
  eq(sampleRuleState(limitLockType, limitUnderClock, NOW), 'ALLOW', 'LIMIT 未超额度采样 ALLOW');
  eq(sampleRuleState(limitLockType, limitOverClock, NOW),
    evaluateTimeLayer(limitLockType, limitOverClock).state, 'LIMIT 采样与时间层一致（超额）');
  eq(sampleRuleState(limitLockType, clockAt(NOW), NOW), 'ALLOW', 'LIMIT 无运行态视为 0 秒 → ALLOW');

  const timedLockType = normalizeRule({
    id: 'r_timed_sample', name: '锁定倒计时采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'TIMED', timed: { scheduled: false, durationMins: 60 },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
  });
  const timedUntil = NOW + 30 * MIN_MS;
  const timedManualClock = lockClock(NOW, function (key) {
    return key === 'timed_r_timed_sample' ? { until: timedUntil, startedAt: NOW } : null;
  });
  eq(sampleRuleState(timedLockType, timedManualClock, NOW), 'BLOCK', 'TIMED 立即锁定 until 内采样 BLOCK');
  eq(sampleRuleState(timedLockType, timedManualClock, NOW + 40 * MIN_MS), 'ALLOW',
    'TIMED 立即锁定过期后采样 ALLOW');
  eq(sampleRuleState(timedLockType, clockAt(NOW), NOW), 'ALLOW', 'TIMED 无立即锁定 / 无定时段采样 ALLOW');
  const timedSchedType = normalizeRule({
    id: 'r_timed_sched_sample', name: '定时段采样',
    lockType: 'TIMED', timed: { scheduled: true, startAt: '22:00', durationMins: 120 },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
  });
  eq(sampleRuleState(timedSchedType, clockAt(NOW), NOW), 'BLOCK', 'TIMED 定时段内采样 BLOCK（段语义不变）');
  eq(sampleRuleState(timedSchedType, clockAt(NOW_ALLOW), NOW_ALLOW), 'ALLOW', 'TIMED 定时段外采样 ALLOW');

  // 加严判定：POMODORO 的可用分钟调大 = 更宽松，不能算加严。
  const pomoWider = normalizeRule({
    id: 'r_pomo_sample', name: '番茄钟采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'POMODORO',
    pomodoro: { periodMins: 60, allowMins: 40, startAt: '09:00' },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1 },
  });
  const pomoNarrower = normalizeRule({
    id: 'r_pomo_sample', name: '番茄钟采样',
    overrideConfig: { mode: 'locked' },
    lockType: 'POMODORO',
    pomodoro: { periodMins: 60, allowMins: 20, startAt: '09:00' },
    targets: [{ kind: 'domain', value: 'douyin.com' }],
    unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1 },
  });
  eq(isRuleTightening(pomoLockType, pomoWider, clockAt(NOW), GUARD_OPTS), false,
    'POMODORO 可用分钟调大 = 放宽（不算加严）');
  eq(isRuleTightening(pomoLockType, pomoNarrower, clockAt(NOW), GUARD_OPTS), true,
    'POMODORO 可用分钟调小 = 加严');
  const pomoGuard = guardRuleChange(pomoLockType, pomoWider, clockAt(NOW), GUARD_OPTS);
  eq(pomoGuard.needsUnlock, true, 'locked 番茄钟改宽松仍需密码');
  ok(pomoGuard.violations.indexOf('RELAX_TIME') >= 0, 'locked 番茄钟改宽松标记 RELAX_TIME');
  ok(pomoGuard.impact.blockWindowsRemoved.length > 0, 'locked 番茄钟改宽松展示被移除的拦截时段');

  // ── 拦截页突破出口判定（locked / reason / open）────────────────────
  console.log('· 拦截页突破出口（locked / reason / open）');
  const lockedPage = blockPagePolicy(BASE_RULE, 'NORMAL_BLOCK', {});
  eq(lockedPage.overrideAllowed, false, 'locked 规则拦截页无突破');
  eq(lockedPage.overrideMode, 'locked', 'locked 页面档位');
  eq(lockedPage.overrideRequireReason, false, 'locked 不要求原因');
  eq(lockedPage.overrideReasonMinChars, 0, 'locked 原因字数 0');
  eq(lockedPage.showUnlock, true, 'locked 仍显示提前解锁入口');
  const openPageRule = makeBaseRule(null, { overrideConfig: { mode: 'open' } });
  const openPage = blockPagePolicy(openPageRule, 'NORMAL_BLOCK', {});
  eq(openPage.overrideAllowed, true, 'open 规则拦截页允许突破');
  eq(openPage.overrideMode, 'open', 'open 页面档位');
  eq(openPage.overrideRequireReason, false, 'open 不要求原因');
  const reasonPage = blockPagePolicy(makeBaseRule(null, {
    overrideConfig: { mode: 'reason', reasonMinChars: 7 },
  }), 'NORMAL_BLOCK', {});
  eq(reasonPage.overrideAllowed, true, 'reason 规则拦截页允许突破');
  eq(reasonPage.overrideMode, 'reason', 'reason 页面档位');
  eq(reasonPage.overrideRequireReason, true, 'reason 要求原因');
  eq(reasonPage.overrideReasonMinChars, 7, 'reason 原因最少字数');
  const anomalyPage = blockPagePolicy(openPageRule, 'TIME_ANOMALY', {});
  eq(anomalyPage.overrideAllowed, false, '时间异常连 open 也不给突破');
  eq(anomalyPage.overrideMode, 'locked', '时间异常按 locked 展示');
  eq(anomalyPage.showUnlock, false, '时间异常不显示提前解锁');

  const legacyEnforced = normalizeRule({
    id: 'r_legacy', name: '旧强制规则',
    enforcement: 'ENFORCED',
    targets: [{ kind: 'domain', value: 'example.com' }],
    segments: [{ kind: 'daily', state: 'BLOCK', start: '09:00', end: '10:00' }],
    protectionConfig: { blockPage: { noSkip: false } },
  });
  eq(legacyEnforced.overrideConfig.mode, 'locked', '旧 ENFORCED 数据仍能 normalize 成 locked');
  eq(legacyEnforced.protectionConfig.protectToggle, true, '旧 ENFORCED 归一化后保护全开');
  eq('blockPage' in legacyEnforced.protectionConfig, false, '旧 blockPage 子对象被删除');
  eq(blockPagePolicy({ enforcement: 'ENFORCED', unlockConfig: { enabled: false } }, 'NORMAL_BLOCK', {}).overrideMode,
    'locked', 'blockPagePolicy 对旧数据同样按 locked 判定');

  // ── EN-17 / EN-18：失败语义与变更日志 ────────────────────────────
  console.log('· 失败语义与变更日志（EN-17 / EN-18）');
  res = await attemptEarlyUnlock(BASE_RULE, 'password', { password: 'nope' }, attemptCtx());
  eq(res.ok, false, 'EN-17 失败明确返回 ok=false');
  ok(typeof res.error === 'string' && res.error.length > 0, 'EN-17 失败带错误码（可重试）');
  eq(res.grant, undefined, 'EN-17 失败不生成 grant');

  const changeLog = buildRuleChangeLog(BASE_RULE, disabledAfter, {
    clock: clock,
    actor: 'user',
    authMethod: 'password',
  });
  eq(changeLog.kind, 'toggle', 'EN-18 关闭规则记为 toggle');
  eq(changeLog.ruleId, 'r_night', 'EN-18 日志带 ruleId');
  eq(changeLog.actor, 'user', 'EN-18 日志带 actor');
  eq(changeLog.authMethod, 'password', 'EN-18 日志带 authMethod');
  eq(changeLog.needsUnlock, true, 'EN-18 日志带 needsUnlock');
  ok(changeLog.beforeHash && changeLog.afterHash && changeLog.beforeHash !== changeLog.afterHash,
    'EN-18 日志带 before/after 哈希且不同');
  ok(changeLog.impact.blockWindowsRemoved.length > 0, 'EN-18 日志带影响时段');
  eq(JSON.stringify(changeLog).indexOf(PASSWORD_PLAIN), -1, 'EN-18 日志无明文密码');
  const deleteLog = buildRuleChangeLog(BASE_RULE, null, { clock: clock, actor: 'user' });
  eq(deleteLog.kind, 'delete', 'EN-18 删除规则记为 delete');
  eq(deleteLog.afterHash, null, 'EN-18 删除时 afterHash=null');
  const editLog = buildRuleChangeLog(BASE_RULE, tightenedTime, { clock: clock, actor: 'user' });
  eq(editLog.kind, 'edit', 'EN-18 编辑规则记为 edit');
  eq(editLog.needsUnlock, true, 'EN-18 locked 规则加严编辑也要 token');

  // ── 汇总 ─────────────────────────────────────────────────────────
  console.log('');
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error('测试异常：', err && err.stack ? err.stack : err);
  process.exit(1);
});
