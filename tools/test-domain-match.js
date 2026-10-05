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
const { domainMatches, findMatchingPattern, domainToDnrCondition, domainGlobToDnrRegex } = self;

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

console.log('');
console.log(fail === 0 ? ('全部通过：' + pass + ' 项断言') : (pass + ' 通过 / ' + fail + ' 失败'));
process.exit(fail === 0 ? 0 : 1);
