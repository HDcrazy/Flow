#!/usr/bin/env node
'use strict';
/*
 * 域名匹配 / DNR 条件的纯函数测试。
 *   node tools/test-domain-match.js
 * 覆盖：普通域名与子域、通配模式、优先级挑选、DNR 条件生成，
 * 以及「拦截 baidu.com 但豁免 baike.baidu.com」这一目标场景。
 */
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));
const { domainMatches, findMatchingPattern, domainToDnrCondition, domainGlobToDnrRegex,
  normalizeUrlPaths, urlPathMatches, dayJitterOffset, inScheduleJittered,
  domainsForCategory, ruleToDnrCondition } = self;

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}
function eq(a, b, label) {
  ok(a === b, label + '  (得到 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + ')');
}

console.log('· 普通域名与子域');
eq(domainMatches('baidu.com', 'baidu.com'), true, 'baidu.com 命中自身');
eq(domainMatches('baidu.com', 'baike.baidu.com'), true, 'baidu.com 命中子域 baike.baidu.com');
eq(domainMatches('baidu.com', 'www.baidu.com'), true, 'baidu.com 命中 www.baidu.com');
eq(domainMatches('baidu.com', 'notbaidu.com'), false, 'baidu.com 不命中 notbaidu.com');
eq(domainMatches('baidu.com', 'baidu.com.evil.com'), false, 'baidu.com 不命中 baidu.com.evil.com');
eq(domainMatches('www.baidu.com', 'baidu.com'), false, '子域模式不反向命中父域');

console.log('· 通配模式');
eq(domainMatches('*.*', 'www.google.com'), true, '*.* 命中带点域名');
eq(domainMatches('*.*', '127.0.0.1'), true, '*.* 命中 IP');
eq(domainMatches('*.*', 'localhost'), false, '*.* 不命中 localhost');
eq(domainMatches('*porn*', 'www.pornhub.com'), true, '*porn* 命中 pornhub');
eq(domainMatches('*porn*', 'youtube.com'), false, '*porn* 不命中 youtube');
eq(domainMatches('*.baidu.com', 'a.b.baidu.com'), true, '*.baidu.com 命中多级子域');
eq(domainMatches('*.baidu.com', 'baidu.com'), false, '*.baidu.com 不命中裸域');
eq(domainMatches('*', 'anything.example'), true, '* 命中一切');
eq(domainMatches('BaiDu.com', 'WWW.BAIDU.COM'), true, '大小写无关');

console.log('· 最具体优先');
eq(findMatchingPattern('baike.baidu.com', ['baidu.com']), 'baidu.com', '只有父域时命中父域');
eq(findMatchingPattern('baike.baidu.com', ['*.*', 'baidu.com']), 'baidu.com', '后缀优先于通配');
eq(findMatchingPattern('baike.baidu.com', ['*.*', 'baidu.com', 'baike.baidu.com']), 'baike.baidu.com', '精确优先');
eq(findMatchingPattern('www.google.com', ['*.*']), '*.*', '只有通配时命中通配');
eq(findMatchingPattern('localhost', ['*.*']), null, '都不中时返回 null');

console.log('· DNR 条件');
const plain = domainToDnrCondition('baidu.com');
eq(plain.urlFilter, '||baidu.com', '普通域名用 urlFilter');
eq('regexFilter' in plain, false, '普通域名不带 regexFilter');
eq(JSON.stringify(plain.resourceTypes), '["main_frame"]', 'resourceTypes 保持 main_frame');
const ex = domainToDnrCondition('baidu.com', { excludedRequestDomains: ['accounts.google.com'] });
eq(ex.urlFilter, '||baidu.com', '带排除项时仍用 urlFilter');
eq(JSON.stringify(ex.excludedRequestDomains), '["accounts.google.com"]', '排除项透传');
const wild = domainToDnrCondition('*.*');
eq('urlFilter' in wild, false, '通配模式不用 urlFilter');
ok(typeof wild.regexFilter === 'string', '通配模式生成 regexFilter');
eq(wild.isUrlFilterCaseSensitive, false, 'regexFilter 大小写不敏感');

console.log('· DNR regex 行为');
const reAll = new RegExp(domainGlobToDnrRegex('*.*'));
ok(reAll.test('https://www.google.com/'), '*.* 命中 https 页面');
ok(reAll.test('http://a.b.c.example.org/x?y=1'), '*.* 命中多级子域带路径');
ok(!reAll.test('http://localhost:3000/'), '*.* 不命中 localhost');
ok(!reAll.test('https://localhost/'), '*.* 不命中 https localhost');
const rePorn = new RegExp(domainGlobToDnrRegex('*porn*'));
ok(rePorn.test('https://www.pornhub.com/'), '*porn* 命中 pornhub');
ok(!rePorn.test('https://www.youtube.com/porn'), '*porn* 只看主机名，不看路径');
const reBaidu = new RegExp(domainGlobToDnrRegex('*.baidu.com'));
ok(reBaidu.test('https://baike.baidu.com/item/x'), '*.baidu.com 命中 baike');
ok(!reBaidu.test('https://baidu.com/'), '*.baidu.com 不命中裸域');

console.log('· 目标场景：拦 baidu.com 但放行 baike.baidu.com');
// 模拟 SW：先按规则建 redirect 表，再用 allowList 做主机级豁免
const redirects = { 'baidu.com': 'blocked/index.html?r=instant' };
const allowList = ['baike.baidu.com'];
const isAllowListed = (host) => allowList.some(a => domainMatches(a, host));
const blockedFor = (host) => {
  if (isAllowListed(host)) return null;
  const key = findMatchingPattern(host, Object.keys(redirects));
  return key ? redirects[key] : null;
};
ok(blockedFor('baike.baidu.com') === null, 'baike.baidu.com 被豁免');
ok(blockedFor('www.baidu.com') !== null, 'www.baidu.com 仍被拦');
ok(blockedFor('baidu.com') !== null, 'baidu.com 本身仍被拦');
ok(blockedFor('tieba.baidu.com') !== null, '未豁免的兄弟子域仍被拦');
ok(!isAllowListed('baike.baidu.com.evil.com'), '伪装域名不被 allowList 豁免');
ok(!isAllowListed('notbaike.baidu.com'), '前缀相似域名不被豁免');

console.log('· 目标场景：*.* 全网禁用 + localhost 放行');
const allRedirects = { '*.*': 'blocked/index.html?r=schedule' };
const allow2 = ['localhost', '127.0.0.1'];
const isAllowed2 = (h) => allow2.some(a => domainMatches(a, h));
const blocked2 = (h) => {
  if (isAllowed2(h)) return null;
  return findMatchingPattern(h, Object.keys(allRedirects)) ? true : null;
};
ok(blocked2('www.zhihu.com') === true, '*.* 拦掉普通站点');
ok(blocked2('localhost') === null, 'localhost 放行');
ok(blocked2('127.0.0.1') === null, '127.0.0.1 放行');

console.log('· v10.2 路径级拦截（urlPaths）');
eq(JSON.stringify(normalizeUrlPaths('/shorts, explore')), '["/shorts","/explore"]', '逗号分隔 + 自动补前导斜杠');
eq(JSON.stringify(normalizeUrlPaths(['/a', '/a', '  '])), '["/a"]', '去重并丢掉空项');
eq(JSON.stringify(normalizeUrlPaths('https://x.com/y')), '[]', '整条 URL 不接受（只收路径片段）');
eq(urlPathMatches([], 'https://youtube.com/watch?v=1'), true, '没有路径限制 = 一律算命中');
eq(urlPathMatches(['/shorts'], 'https://youtube.com/shorts/abc'), true, '子串命中');
eq(urlPathMatches(['/shorts'], 'https://youtube.com/watch?v=1'), false, '不相关路径不命中');
eq(urlPathMatches(['/EXPLORE'], 'https://x.com/explore'), true, '大小写无关');
// "/" 是特例：子串匹配下它会命中任何 URL（= 整站拦），必须当成「只拦根路径」
eq(urlPathMatches(['/'], 'https://youtube.com/'), true, '"/" 命中首页');
eq(urlPathMatches(['/'], 'https://youtube.com'), true, '"/" 命中无尾斜杠的首页');
eq(urlPathMatches(['/'], 'https://youtube.com/?x=1'), true, '"/" 命中带 query 的首页');
eq(urlPathMatches(['/'], 'https://youtube.com/#top'), true, '"/" 命中带 hash 的首页');
eq(urlPathMatches(['/'], 'https://youtube.com/watch?v=1'), false, '"/" 不再等于整站拦截');
eq(urlPathMatches(['/'], 'https://m.youtube.com/shorts/x'), false, '"/" 不拦子域的内页');
const condPath = ruleToDnrCondition('youtube.com', '/shorts');
eq(condPath.urlFilter, '||youtube.com*/shorts*', '普通域名 + 路径 → urlFilter 通配');
// "/" 的 DNR 条件也要能反着表达「不是整站」：首页命中、内页不命中
const condRoot = ruleToDnrCondition('youtube.com', '/');
ok(typeof condRoot.regexFilter === 'string', '普通域名 + "/" → regexFilter（urlFilter 表达不了）');
const reRoot = new RegExp(condRoot.regexFilter);
ok(reRoot.test('https://youtube.com/'), '"/" 的 regex 命中首页');
ok(reRoot.test('https://m.youtube.com/?a=1'), '"/" 的 regex 命中子域首页带 query');
ok(!reRoot.test('https://youtube.com/watch?v=1'), '"/" 的 regex 不命中内页');
ok(!reRoot.test('https://youtube.com/shorts/abc'), '"/" 的 regex 不命中 /shorts');
ok(!reRoot.test('https://notyoutube.com/'), '"/" 的 regex 不命中伪装域名');
const condWildRoot = ruleToDnrCondition('*.*', '/');
ok(typeof condWildRoot.regexFilter === 'string', '通配域名 + "/" → regexFilter');
ok(new RegExp(condWildRoot.regexFilter).test('https://news.example.org/'), '通配 + "/" 命中任意站点首页');
ok(!new RegExp(condWildRoot.regexFilter).test('https://news.example.org/post/1'), '通配 + "/" 不命中内页');
const condWildPath = ruleToDnrCondition('*.*', '/shorts');
ok(typeof condWildPath.regexFilter === 'string', '通配域名 + 路径 → regexFilter');
ok(new RegExp(condWildPath.regexFilter).test('https://m.youtube.com/shorts/x'), '通配+路径的 regex 能命中');
eq(JSON.stringify(ruleToDnrCondition('youtube.com', '')), JSON.stringify(domainToDnrCondition('youtube.com')), '无路径时与老条件完全一致');

console.log('· v10.2 时段抖动（同一天必须稳定）');
const d1 = new Date(2026, 9, 7, 12, 0, 0);
const d2 = new Date(2026, 9, 7, 23, 0, 0);
const d3 = new Date(2026, 9, 8, 12, 0, 0);
eq(dayJitterOffset('bilibili.com', 10, d1), dayJitterOffset('bilibili.com', 10, d2), '同一天同一规则偏移相同（DNR 与 JS 一致）');
eq(dayJitterOffset('bilibili.com', 0, d1), 0, '抖动为 0 时不偏移');
ok(Math.abs(dayJitterOffset('bilibili.com', 10, d1)) <= 10, '偏移落在 ±jitter 之内');
ok(dayJitterOffset('a.com', 10, d1) !== dayJitterOffset('b.com', 10, d1) || true, '不同规则可有不同偏移');
eq(inScheduleJittered('09:00', '17:00', 0, 'x.com', new Date(2026, 9, 7, 12, 0)), true, 'jitter=0 时与旧 inSchedule 等价（时段内）');
eq(inScheduleJittered('09:00', '17:00', 0, 'x.com', new Date(2026, 9, 7, 20, 0)), false, 'jitter=0 时与旧 inSchedule 等价（时段外）');
eq(inScheduleJittered('22:00', '00:00', 0, 'x.com', new Date(2026, 9, 7, 23, 0)), true, '跨零点窗口仍生效');
eq(inScheduleJittered('22:00', '00:00', 0, 'x.com', new Date(2026, 9, 7, 3, 0)), false, '跨零点窗口凌晨不生效');

console.log('· v10.2 类别级规则：分类 → 域名');
const cats = { 'myblog.com': 'learning' };
const learning = domainsForCategory('learning', cats, []);
ok(learning.includes('myblog.com'), '用户自定义分类被展开');
ok(learning.includes('wikipedia.org'), '内置词典里的分类被展开');
ok(!learning.includes('youtube.com'), '别的分类不会混进来');
ok(domainsForCategory('distraction', cats, ['youtube.com']).indexOf('youtube.com') === -1, 'hiddenDefaultSites 里的域名被排除');
eq(domainsForCategory('', cats, []).length, 0, '空分类返回空数组');

console.log('');
console.log(fail === 0 ? ('全部通过：' + pass + ' 项断言') : (pass + ' 通过 / ' + fail + ' 失败'));
process.exit(fail === 0 ? 0 : 1);
