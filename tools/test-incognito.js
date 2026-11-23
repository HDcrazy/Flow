#!/usr/bin/env node
'use strict';
/*
 * 无痕追踪模式接线测试（纯 Node，不需要 Chrome）。
 *   node tools/test-incognito.js
 * 覆盖：
 *   - 纯函数 isIncognitoTrackingEnabled 的默认值与开关语义
 *   - manifest 明确声明 "incognito": "spanning"（分享同一个 SW / storage）
 *   - storage 默认 trackIncognito=false
 *   - 内容脚本与 Service Worker 各有一道无痕闸门
 *   - 设置页开关 / 状态提示 / 改动即存 的接线
 *   - 11 种语言的 4 个新 key 齐全，中文四份是真翻译
 */
const fs = require('fs');
const path = require('path');
globalThis.self = globalThis;
require(path.join(__dirname, '..', 'src', 'lib', 'constants.js'));

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + label);
}

console.log('· 开关语义');
const { isIncognitoTrackingEnabled } = self;
ok(isIncognitoTrackingEnabled(undefined) === false, '没有 settings 时默认关闭');
ok(isIncognitoTrackingEnabled({}) === false, '没有 trackIncognito 时默认关闭');
ok(isIncognitoTrackingEnabled({ trackIncognito: false }) === false, '显式 false 关闭');
ok(isIncognitoTrackingEnabled({ trackIncognito: true }) === true, '显式 true 打开');
ok(isIncognitoTrackingEnabled({ trackIncognito: "true" }) === false, '只认布尔 true，不认字符串');
ok(isIncognitoTrackingEnabled({ trackIncognito: 1 }) === false, '只认布尔 true，不认数字');

console.log('· manifest');
const manifest = JSON.parse(read('src/manifest.json'));
ok(manifest.incognito === 'spanning', 'manifest 声明 incognito=spanning（无痕与普通窗口共用 SW 与 storage）');
ok(manifest.manifest_version === 3, '仍是 MV3');

console.log('· storage 默认值');
const storageSrc = read('src/lib/storage.js');
ok(/s\.trackIncognito\s*=.*s\.trackIncognito\s*:/.test(storageSrc), 'gSync 里给 trackIncognito 兜底');
ok(/s\.trackIncognito\s*=\s*typeof s\.trackIncognito === "boolean"[\s\S]{0,120}?:\s*false/.test(storageSrc),
  'trackIncognito 缺省为 false');

console.log('· 内容脚本闸门');
const trackerSrc = read('src/content/site-tracker.js');
ok(trackerSrc.includes('inIncognitoContext'), '用 chrome.extension.inIncognitoContext 判无痕');
ok(trackerSrc.includes('ffIncognitoTrackingOff'), '有 ffIncognitoTrackingOff 闸门变量');
ok(/ffIncognitoTrackingOff\s*=\s*_sync\.trackIncognito !== true/.test(trackerSrc), '按 settings.trackIncognito 判开关');
ok((trackerSrc.match(/ffIncognitoTrackingOff/g) || []).length >= 4,
  '心跳 / 可见性 / 媒体上报 / 隐藏回调都受闸门约束');
ok(trackerSrc.includes('next.trackIncognito !== true'), '无痕页监听 settings 变化，开关即时生效');

console.log('· Service Worker 闸门');
const swSrc = read('src/background/service-worker.js');
ok(swSrc.includes('async function incognitoTrackingBlocked'), '有 incognitoTrackingBlocked()');
ok(swSrc.includes('isIncognitoTrackingEnabled(settings)'), '闸门走纯函数 isIncognitoTrackingEnabled');
ok(swSrc.includes('chrome.storage.sync.get("settings"'), '无痕闸门直读 sync，绕开 gSync 缓存竞态');
ok(/incognitoTab\s*=\s*!!e\[0\]\.incognito/.test(swSrc), 'handleTabChange 读 Tab.incognito');
ok((swSrc.match(/incognitoTrackingBlocked\(!!\(e\.tab && e\.tab\.incognito\)\)/g) || []).length >= 4,
  'TRACKING_HEARTBEAT / HIDDEN / MEDIA_PING / VISIBLE 四条消息都先过闸门');
ok(swSrc.includes('senderTabId && o.tabId !== senderTabId'),
  '无痕中途关闭时只结算本标签页的会话，不碰普通窗口');

console.log('· 设置页');
const htmlSrc = read('src/dashboard/index.html');
ok(htmlSrc.includes('id="tog-incognito"'), '有 #tog-incognito 开关');
ok(htmlSrc.includes('id="incognito-access-status"'), '有 #incognito-access-status 状态行');
ok(htmlSrc.includes('data-i18n="incognitoTracking"'), '标题走 i18n');
const djsSrc = read('src/dashboard/dashboard.js');
ok(/\$\("tog-incognito"\)\s*&&\s*\(\$\("tog-incognito"\)\.checked\s*=\s*e\.trackIncognito === true\)/.test(djsSrc),
  'loadExtendedSettings 回填开关');
ok(/next\.trackIncognito\s*=\s*!!\$\("tog-incognito"\)\.checked/.test(djsSrc), '自动保存写 trackIncognito');
ok(/"tog-incognito"/.test(djsSrc), '开关进 FF_AUTOSAVE_IDS');
ok(djsSrc.includes('isAllowedIncognitoAccess'), '设置页检测「允许在无痕模式运行」');

console.log('· 11 种语言');
const KEYS = ['incognitoTracking', 'incognitoTrackingDesc', 'incognitoAccessAllowed', 'incognitoAccessNeeded'];
const localeDirs = fs.readdirSync(path.join(ROOT, 'src', '_locales')).filter((d) =>
  fs.statSync(path.join(ROOT, 'src', '_locales', d)).isDirectory());
ok(localeDirs.length === 11, '语言包数量为 11（实际 ' + localeDirs.length + '）');
const localeData = {};
for (const loc of localeDirs) {
  const data = JSON.parse(read('src/_locales/' + loc + '/messages.json'));
  localeData[loc] = data;
  for (const k of KEYS) {
    ok(data[k] && typeof data[k].message === 'string' && data[k].message.trim().length > 0,
      loc + ' 有非空 ' + k);
  }
}
for (const loc of ['zh_CN', 'zh_HK', 'zh_TW']) {
  ok(localeData[loc] && localeData[loc].incognitoTracking.message !== localeData.en.incognitoTracking.message,
    loc + ' 的标题是真翻译（不是英文回退）');
}
for (const loc of localeDirs) {
  const sameKeySet = Object.keys(localeData[loc]).length === Object.keys(localeData.en).length;
  ok(sameKeySet, loc + ' 键数与 en 一致');
}

console.log('\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail === 0 ? 0 : 1);
