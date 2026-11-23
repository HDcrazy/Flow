// 内容屏蔽计划合成测试：lockType=CONTENT 的规则叠加取严格。
// 跑法：node tools/test-rule-content.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, setTimeout, clearTimeout, Date, Math, JSON, Intl };
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['src/lib/rule-model.js', 'src/lib/rule-time.js', 'src/lib/rule-content.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}
const M = sandbox;
const plan = M.computeContentPlan;

let pass = 0, fail = 0;
function ok(v, label) { if (v) { pass++; } else { fail++; console.error('  FAIL ' + label); } }
function eq(a, b, label) { ok(JSON.stringify(a) === JSON.stringify(b), label + ' → ' + JSON.stringify(a) + ' ≠ ' + JSON.stringify(b)); }
function inc(hay, needle, label) { ok(String(hay).indexOf(needle) >= 0, label + ' → ' + hay); }

function rule(extra) {
  return Object.assign({
    id: 'r1', name: '内容', enabled: true, lockType: 'CONTENT',
    targets: [{ kind: 'domain', value: 'bilibili.com' }],
    content: { keywords: ['短视频'], scrollFriction: { enabled: true, screens: 3 } },
  }, extra || {});
}
const target = { kind: 'domain', value: 'bilibili.com' };
const other = { kind: 'domain', value: 'douyin.com' };

console.log('· 单条规则');
let p = plan([rule()], target);
eq(p.active, true, '命中站点 active');
eq(p.hideCards, true, '有关键词 hideCards');
eq(p.keywords, ['短视频'], '关键词');
eq(p.scrollFriction, { enabled: true, screens: 3, dailyScreens: 15, dailyLoads: 0 }, '摩擦配置（每天默认 5× 屏数）');
eq(plan([rule()], other).active, false, '不命中站点不生效');
eq(plan([], target).active, false, '空规则不生效');
eq(plan([rule({ enabled: false })], target).active, false, '关闭的规则不生效');

console.log('· 多条规则叠加取严格');
const a = rule({
  id: 'a', name: 'A',
  content: { keywords: ['短视频', '推荐'], scrollFriction: { enabled: true, screens: 5 } },
});
const b = rule({
  id: 'b', name: 'B',
  content: { keywords: ['推荐', '猜你喜欢'], scrollFriction: { enabled: true, screens: 2 } },
});
const c = rule({
  id: 'c', name: 'C',
  content: { keywords: [], scrollFriction: { enabled: false, screens: 50 } },
});
p = plan([a, b, c], target);
eq(p.ruleIds, ['a', 'b', 'c'], '三条都命中');
eq(p.keywords, ['短视频', '推荐', '猜你喜欢'], '关键词取并集（去重）');
eq(p.scrollFriction, { enabled: true, screens: 2, dailyScreens: 10, dailyLoads: 0 }, '屏数 / 每天总量取最小、任一开启即开启');
const onlyKeywords = rule({ id: 'd', content: { keywords: ['推荐'], scrollFriction: { enabled: false, screens: 10 } } });
const onlyFriction = rule({ id: 'e', content: { keywords: [], scrollFriction: { enabled: true, screens: 4 } } });
p = plan([onlyKeywords, onlyFriction], target);
eq(p.keywords, ['推荐'], '关键词来自 A 类规则');
eq(p.scrollFriction, { enabled: true, screens: 4, dailyScreens: 20, dailyLoads: 0 }, '摩擦来自 B 类规则');
eq(plan([c, rule({ id: 'f', content: { keywords: [], scrollFriction: { enabled: false, screens: 3 } } })], target).hideCards, false, '全空策略 hideCards=false');

console.log('· 每天总量合并（0 = 不限，不能放宽别人的封顶）');
{
  const noCap = rule({ id: 'nc', content: { keywords: [], scrollFriction: { enabled: true, screens: 4, dailyScreens: 0 } } });
  const cap10 = rule({ id: 'c10', content: { keywords: [], scrollFriction: { enabled: true, screens: 4, dailyScreens: 10 } } });
  eq(plan([noCap], target).scrollFriction.dailyScreens, 0, '单条 0 = 不限');
  eq(plan([noCap, cap10], target).scrollFriction.dailyScreens, 10, '0 不能放宽 10 的封顶');
  const cap30 = rule({ id: 'c30', content: { keywords: [], scrollFriction: { enabled: true, screens: 6, dailyScreens: 30 } } });
  eq(plan([cap10, cap30], target).scrollFriction.dailyScreens, 10, '两条封顶取最小');
  const rawDefault = rule({ id: 'd', content: { keywords: [], scrollFriction: { enabled: true, screens: 3 } } });
  eq(plan([rawDefault], target).scrollFriction.dailyScreens, 15, '缺省每天总量 = 5 × 屏数');
  eq(plan([rawDefault], target).scrollFriction.dailyLoads, 0, '缺省每天次数 = 不限');
  const load3 = rule({ id: 'l3', content: { keywords: [], scrollFriction: { enabled: true, screens: 3, dailyLoads: 3 } } });
  const load7 = rule({ id: 'l7', content: { keywords: [], scrollFriction: { enabled: true, screens: 3, dailyLoads: 7 } } });
  eq(plan([load3, load7], target).scrollFriction.dailyLoads, 3, '每天次数取最小');
  eq(plan([load3, noCap], target).scrollFriction.dailyLoads, 3, '0 不能放宽次数上限');
}

console.log('· 非 CONTENT / 豁免 / 白名单');
eq(plan([rule({ lockType: 'LIMIT', limit: { dailyMins: 30 } })], target).active, false, '非 CONTENT 规则不参与');
eq(plan([{ domain: 'bilibili.com', instantBlock: true }], target).active, false, '旧规则不参与');
const ex = rule({ exceptions: [{ kind: 'domain', value: 'bilibili.com' }] });
eq(plan([ex], target).active, false, '规则级白名单把站点摘出去');
eq(plan([rule({ targets: [{ kind: 'domain', value: '*.*' }] })], other).active, true, '*.* 命中所有站点');
eq(plan([rule({ targets: [{ kind: 'domain', value: '*.bilibili.com' }] })], { kind: 'domain', value: 'live.bilibili.com' }).active, true, '通配子域匹配');

console.log('· 计划字段 / 归一化兜底');
p = plan([rule({ content: { keywords: ['ab'], scrollFriction: { enabled: true, screens: 999 } } })], target);
eq(p.scrollFriction.screens, 50, '屏数 clamp 到 50');
eq(p.scrollFriction.dailyScreens, 250, '每天总量默认 = 5 × 50');
p = plan([rule({ content: { keywords: ['短'], scrollFriction: { enabled: false } } })], target);
eq(p.keywords, [], '关键词 <2 字被丢弃');
eq(p.hideCards, false, '没有可用关键词则 hideCards=false');
p = plan([rule({ content: {} })], target);
eq(p.active, true, '空内容规则仍 active（规则命中）');
eq(p.hideCards, false, '空内容规则不隐藏');
eq(p.scrollFriction, { enabled: false, screens: 3, dailyScreens: 0, dailyLoads: 0 }, '空内容规则摩擦默认关闭 / 3 屏 / 不限总量');
inc(JSON.stringify(plan([rule()], target).ruleNames), '内容', '计划带规则名');


console.log('· 消息路由回归（ENGINE_ 前缀会被 engine-runtime 抢走）');
{
  const cf = fs.readFileSync(path.join(ROOT, 'src/content/content-filter.js'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');
  const er = fs.readFileSync(path.join(ROOT, 'src/lib/engine-runtime.js'), 'utf8');
  inc(cf, 'CONTENT_PLAN_GET', '内容脚本用 CONTENT_PLAN_GET');
  ok(cf.indexOf('ENGINE_CONTENT_PLAN') < 0, '内容脚本不再用 ENGINE_ 前缀');
  inc(sw, 'case "CONTENT_PLAN_GET"', 'SW 有 CONTENT_PLAN_GET 分支');
  ok(sw.indexOf('case "ENGINE_CONTENT_PLAN"') < 0, 'SW 不再有 ENGINE_CONTENT_PLAN 分支');
  inc(er, 'String(t.type).indexOf("ENGINE_")', 'engine-runtime 只抢 ENGINE_ 前缀（换个前缀就轮不到它）');
  inc(cf, 'CONTENT_LIMIT_BLOCK', '内容脚本发强制拦截消息');
  ok(cf.indexOf('ENGINE_CONTENT_LIMIT_BLOCK') < 0, '强制拦截消息不能带 ENGINE_ 前缀');
  inc(sw, 'case "CONTENT_LIMIT_BLOCK"', 'SW 有 CONTENT_LIMIT_BLOCK 分支');
  ok('CONTENT_PLAN_GET'.indexOf('ENGINE_') !== 0, 'CONTENT_PLAN_GET 不属于被拦截的 ENGINE_ 前缀');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
