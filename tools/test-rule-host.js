#!/usr/bin/env node
'use strict';
/* 规则引擎宿主适配测试（rule-host.js）。 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-model.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-time.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-unlock.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-compose.js'));
require(path.join(__dirname, '..', 'src', 'lib', 'rule-host.js'));
const M = self;

let pass = 0, fail = 0;
function ok(cond, label) { if (cond) { pass++; return; } fail++; console.log('  ✗ ' + label); }
function eq(a, b, label) { ok(JSON.stringify(a) === JSON.stringify(b), label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')'); }

console.log('· 宿主协议');
eq(M.ENGINE_PROTOCOL.SKIP, undefined, 'ENGINE_PROTOCOL 不再有 SKIP');
eq(M.ENGINE_PROTOCOL.OVERRIDE, 'ENGINE_OVERRIDE', 'OVERRIDE 消息名');
eq(M.ENGINE_PROTOCOL.OVERRIDE_STATS, 'ENGINE_OVERRIDE_STATS', 'OVERRIDE_STATS 消息名');
eq(M.ENGINE_PROTOCOL.LOCK_NOW, 'ENGINE_LOCK_NOW', 'LOCK_NOW 消息名');
eq(M.ENGINE_PROTOCOL.OPEN, 'ENGINE_OPEN', 'OPEN 消息名不变');
ok(M.ENGINE_PROTOCOL.RULE_AUTH === 'ENGINE_RULE_AUTH' && M.ENGINE_PROTOCOL.RULES_LIST === 'ENGINE_RULES_LIST',
  '其它协议名不变');

console.log('· URL → 目标');
let t = M.engineTargetForUrl('https://www.douyin.com/shorts/1?x=1');
eq(t.kind, 'domain', 'http 目标 kind');
eq(t.host, 'douyin.com', 'http 去 www');
eq(t.url, 'https://www.douyin.com/shorts/1?x=1', '保留完整 URL');
t = M.engineTargetForUrl('file:///C:/Docs/a%20b.pdf');
eq(t.kind, 'file', 'file 目标');
eq(t.file, 'C:/Docs/a b.pdf', 'file 解码 + 去前导斜杠');
eq(M.engineTargetForUrl('chrome://extensions'), null, '非 http/file 返回 null');
eq(M.normalizeFilePattern('C:\\Docs\\*'), 'C:/Docs/*', '文件模式归一化');

console.log('· 规则列表过滤');
const legacy = { id: 'l1', domain: 'x.com', instantBlock: true };
const v2 = { id: 'v1', name: 'v2', targets: [{ kind: 'domain', value: 'x.com' }], timeModel: 'BLACKLIST', defaultState: 'ALLOW', segments: [] };
eq(M.engineRuleList([legacy, v2]).length, 1, '只保留 v2');
eq(M.engineRuleList([v2, Object.assign({}, v2, { paused: true })]).length, 1, '跳过 paused');

console.log('· 决策视图：locked');
const baseRule = (over) => M.normalizeRule(Object.assign({
  id: 'r1', name: '不可突破', targets: [{ kind: 'domain', value: 'x.com' }],
  overrideConfig: { mode: 'locked' },
  timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
  unlockConfig: { enabled: true, methods: ['password'], dailyLimit: 1, password: { hash: 'x', salt: 'y', iterations: 1 } },
}, over || {}));
const clock = M.createClock({ now: () => Date.UTC(2026, 9, 24, 4, 0), timezone: () => 'Asia/Shanghai', anomaly: () => null });
const lockedRule = baseRule();
const d = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [lockedRule], clock });
const v = M.engineDecisionView(d, { targetUrl: 'https://x.com/a', mode: 'block' });
eq(v.decision, 'NORMAL_BLOCK', 'view decision = NORMAL_BLOCK');
eq(v.mode, 'block', 'mode block');
eq(v.overrideAllowed, false, 'locked 不允许突破');
eq(v.overrideMode, 'locked', 'overrideMode=locked');
eq(v.overrideRequireReason, false, 'locked 不要求原因');
eq(v.overrideReasonMinChars, 0, 'locked 原因字数 0');
eq(v.skipAllowed, undefined, 'view 不再有 skipAllowed');
eq(v.noSkip, undefined, 'view 不再有 noSkip');
eq(v.overrideApplied, false, '默认未突破');
eq(v.rules.length, 1, '规则明细');
eq(v.rules[0].ruleId, 'r1', '明细 ruleId');
eq(v.rules[0].override, { mode: 'locked', reasonMinChars: 0 }, '明细带 override');
eq(v.rules[0].enforcement, undefined, '明细不再有 enforcement');
eq(v.rules[0].canSkip, undefined, '明细不再有 canSkip');
eq(v.unlock.methods, ['password'], '解锁方式');
eq(v.targetUrl, 'https://x.com/a', 'targetUrl');

console.log('· 决策视图：reason / open');
const reasonRule = baseRule({ id: 'r2', name: '需原因', overrideConfig: { mode: 'reason', reasonMinChars: 5 } });
const dReason = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [reasonRule], clock });
const vReason = M.engineDecisionView(dReason, { targetUrl: 'https://x.com/a', mode: 'block' });
eq(vReason.overrideAllowed, true, 'reason 允许突破');
eq(vReason.overrideMode, 'reason', 'overrideMode=reason');
eq(vReason.overrideRequireReason, true, 'reason 必须填原因');
eq(vReason.overrideReasonMinChars, 5, 'reason 最少 5 字');
const openRule = baseRule({ id: 'r3', name: '可突破', overrideConfig: { mode: 'open', reasonMinChars: 9 } });
const dOpen = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [openRule], clock });
const vOpen = M.engineDecisionView(dOpen, { targetUrl: 'https://x.com/a', mode: 'block' });
eq(vOpen.overrideAllowed, true, 'open 允许突破');
eq(vOpen.overrideMode, 'open', 'overrideMode=open');
eq(vOpen.overrideRequireReason, false, 'open 不要求原因');
eq(vOpen.overrideReasonMinChars, 0, 'open 不算原因字数');

console.log('· 决策视图：多规则取最严');
const dMulti = M.evaluateOpenRequest({
  target: { kind: 'domain', value: 'x.com' }, rules: [openRule, reasonRule, lockedRule], clock,
});
const vMulti = M.engineDecisionView(dMulti, { targetUrl: 'https://x.com/a', mode: 'block' });
eq(vMulti.decision, 'NORMAL_BLOCK', '多规则仍是一个拦截页');
eq(vMulti.overrideAllowed, false, '任一 locked → 页面不可突破');
eq(vMulti.overrideMode, 'locked', '页面级取 locked');
eq(vMulti.rules.length, 3, '三条明细都在');

console.log('· 决策视图：闸门（lockType=GATE）透传');
const gateNow = Date.UTC(2026, 9, 24, 4, 0);
const gateToday = M.localDateKey(gateNow, 'Asia/Shanghai');
const gateClock = M.createClock({
  now: () => gateNow, timezone: () => 'Asia/Shanghai', anomaly: () => null,
  runtime: (key) => key === 'gate_g1' ? { date: gateToday, count: 2 } : null,
});
const gateRule = M.normalizeRule({
  id: 'g1', name: '倒计时闸门', targets: [{ kind: 'domain', value: 'x.com' }],
  lockType: 'GATE', gate: { seconds: 8, incrementSeconds: 3, showDigits: false },
  overrideConfig: { mode: 'open' },
});
const dGate = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [gateRule], clock: gateClock });
eq(dGate.decision, 'NORMAL_BLOCK', '闸门仍是普通拦截');
const vGate = M.engineDecisionView(dGate, { targetUrl: 'https://x.com/a', mode: 'block' });
ok(!!vGate.gate, 'view 透传 gate');
eq(vGate.gate.seconds, 11, '闸门秒数 = base + inc*(opens-1)');
eq(vGate.gate.showDigits, false, 'showDigits 透传');
eq(vGate.gate.ruleIds, ['g1'], 'gate.ruleIds');
eq(vGate.gate.endsAt - gateNow, 11000, 'endsAt = now + seconds*1000');
eq(vGate.gate.passes, [], 'every 模式 passes 为空');
eq(M.enginePublicGate({
  seconds: 5, endsAt: 1,
  passes: [{ ruleId: 'a', mode: 'stay', family: 'x.com' }, { ruleId: 'b', mode: 'nope' }],
}).passes, [{ ruleId: 'a', mode: 'stay', family: 'x.com' }], '闸门 passes 只保留 stay / once');
eq(vGate.overrideAllowed, false, '闸门页不提供突破');
const noGateClock = M.createClock({ now: () => gateNow, timezone: () => 'Asia/Shanghai', anomaly: () => null });
const dNoGate = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [openRule], clock: noGateClock });
eq(M.engineDecisionView(dNoGate, {}).gate, null, '非闸门页 gate=null');

console.log('· 决策视图：TIME_ANOMALY 无突破');
const anomalyClock = M.createClock({
  now: () => Date.UTC(2026, 9, 24, 4, 0), timezone: () => 'Asia/Shanghai',
  anomaly: () => ({ code: 'clock_backwards', expectedAt: 1, actualAt: 0, detectedAt: 0 }),
});
const dAnomaly = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'x.com' }, rules: [openRule], clock: anomalyClock });
eq(dAnomaly.decision, 'TIME_ANOMALY', '时间异常判定');
const vAnomaly = M.engineDecisionView(dAnomaly, { targetUrl: 'https://x.com/a', mode: 'block' });
eq(vAnomaly.overrideAllowed, false, '时间异常不可突破');
eq(vAnomaly.overrideMode, 'locked', '时间异常 overrideMode=locked');
eq(vAnomaly.naturalUnlockAt, null, '时间异常不承诺自然解锁');

console.log('· 时间异常检测');
const det = M.createAnomalyDetector({ backMs: 60000, forwardMs: 600000, holdMs: 1000 });
let a = det.tick(1000000, 1000);
eq(a, null, '第一次不报');
a = det.tick(1000000 + 50, 2000);
eq(a, null, '正常小步不报');
a = det.tick(1000000 - 70000, 3000);
ok(a && a.code === 'clock_backwards', '回拨报错');
eq(det.get(1000000 - 70000).code, 'clock_backwards', '异常保持');
eq(det.tick(1005000, 4000), null, '恢复后清除');

console.log('· 对象白名单进入引擎');
const wild = M.normalizeRule({
  id: 'w', name: '全网', targets: [{ kind: 'domain', value: '*.*' }, { kind: 'file', value: '*' }],
  exceptions: ['safe.example', 'C:\\Docs\\*'], overrideConfig: { mode: 'locked' },
  timeModel: 'BLACKLIST', defaultState: 'BLOCK', segments: [],
});
const exClock = M.createClock({ now: () => 1, timezone: () => 'Asia/Shanghai', anomaly: () => null });
const d1 = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'news.example' }, rules: [wild], clock: exClock });
const d2 = M.evaluateOpenRequest({ target: { kind: 'domain', value: 'safe.example' }, rules: [wild], clock: exClock });
const d3 = M.evaluateOpenRequest({ target: { kind: 'file', value: 'C:/Docs/a.pdf', file: 'C:/Docs/a.pdf' }, rules: [wild], clock: exClock });
eq(d1.decision, 'NORMAL_BLOCK', '非白名单拦截（不再有 ENFORCED_BLOCK）');
eq(d2.decision, 'ALLOW', '白名单网站放行');
eq(d3.decision, 'ALLOW', '白名单文件放行');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
