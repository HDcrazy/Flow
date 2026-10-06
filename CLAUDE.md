# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Flow（Chrome/Edge/Firefox MV3，屏幕使用时间 + 拦截）的**个人 fork 未压缩源码仓库**。上游是 [vishwa-vsr/Flow](https://github.com/vishwa-vsr/Flow)（GPL-3.0）。

**这个仓库是源码，不是 Chrome 加载目录。** 本机实际加载运行的是并列目录 `..\Flow-Chrome-Extension`（压缩产物 + 个人文档）。改了源码必须重新构建，再把 `dist/chrome` 同步过去才生效。

## 构建与加载

```bash
npm install
npm run build -- --yes     # 校验 11 语言 i18n → esbuild 压缩 → dist/{chrome,edge,firefox}
npm run zip                # 再出 release/*.zip（商店上架包）
```

- 开发调试：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 **`src/`**
- 本机正式使用：加载 `dist/chrome`
- **没有自动化测试**。收尾方式：改完 `npm run build -- --yes`（它会校验 i18n 键齐不齐），再重载扩展 + 刷新页面实测。
- `dist/`、`release/`、`generated/`、`backup/` 都是产物，已被 `.gitignore` 忽略，不要提交。

## 目录

- `src/background/service-worker.js`：唯一后台脚本，`importScripts` 引入 `lib/constants.js`、`lib/storage.js`、`lib/db.js`；负责用时计算、DNR 拦截规则、`granularRules` 默认值播种、消息处理（`BACKUP_*` 等）。
- `src/content/site-tracker.js`：注入所有站点上报用时；`src/content/bilibili-dynamic.js`：只注入 `*://t.bilibili.com/*`，按文字/`title` 兜底隐藏动态页元素并自愈。
- `src/lib/`：`constants.js`（站点开关定义 `GRANULAR_SITES` / CSS 片段 `CSS_MAP`）、`storage.js`、`db.js`（IndexedDB `FocusFlowDB`）、`icons.js`（`FlowIcons`，**禁止写内联 `<svg>`，用 `<span data-icon="名字">`**）、`i18n.js`。
- `src/popup/`、`src/dashboard/`（`options_page`）、`src/blocked/`：三个 UI 页面。
- `src/_locales/<11 种语言>/messages.json`：界面文案，新增键必须 11 种语言齐全（`npm run build` 会校验），HTML 里用 `data-i18n`。
- `tools/build.js`：唯一的构建脚本（esbuild + 自写 HTML 压缩 + Firefox manifest 调整）。改构建行为改这里。
- `tools/build-flow-config.js`：配置管线生成器（见下）。

## 配置管线（本项目主要工作流）

人写 `配置文档.md`（自然语言）→ AI 改 `flow.config.json`（机器可读源，唯一手改处）→ `node tools/build-flow-config.js` → `generated/`：

- `generated/flow-config.json`：插件「Restore from JSON」导入用（**会清空历史统计并整体替换站点分类**）。
- `generated/apply-console.js`：贴进 Flow 的 Service Worker 控制台，零丢失（不清历史），主推。
- `generated/规则清单.md`：生成结果预览，用来核对条数与明细。

改配置时同步更新 `配置文档.md` 的说明（现状表、条数、取舍）。配置引擎的坑：`schedules` 表示"这些时段内**拦截**"（要写补集）；`activeDays: []` = 永不生效，要"每天"必须 `null`；同一域名只能有一条规则；`domain` 走 `urlFilter: "||"+domain`，`localhost` 不被 `*.*` 命中；判定顺序 `focusOnly → instantBlock → schedule → timeLimit → sessionLimit → cooldown`。

## 已做的改动（别当成 bug 修回去）

- **番茄钟 / 专注计时已彻底删除**：计时状态机与 `FOCUS_*` / `PRESETS_*` 消息、focus alarms / 通知、弹窗计时卡与预设栏、仪表盘专注预设/日程/历史、11 种语言里的 72 条相关文案、相关 CSS；`src/manifest.json` 不再申请 `notifications`；`src/dashboard/modules/preset-editor.js` 已删除。
  - 遗留接口：`category-helpers.js` 的 `getPresetName()` 是 `return name || id` 的空壳（`dashboard.js` 仍 import）；规则里的 `focusOnly` 字段仍保留但永远不会触发。**不要清理这两处**，除非同时改所有引用点。
- **B站界面精简 26 个开关**：`src/lib/constants.js` 的 `GRANULAR_SITES` / `CSS_MAP` 里的 `bilibili.com` 段；17 个默认开启的开关由 Service Worker 启动时"只补齐不存在的键"（并删掉历史残留键 `bb-topbar-center`、对该开关注入过的旧样式表做 `removeCSS` 清理）；顶栏一律用 `visibility:hidden` 保留占位（`display:none` 会改变 B站原有排列），内容类用 `display:none`。选择器失效的排查与改法见 `配置文档.md`。
- **拦截页是"反摩擦"设计**：`src/blocked/` 只有「关闭此页面」按钮 + 底部格言（`motto`），**没有**外链建议、没有直达设置的入口——这是刻意的，别补回去。文案大改后 `en` / `zh_CN` / `zh_HK` / `zh_TW` 已重写；`motto` 与 `closePageBtn` 目前只有这 4 种语言有键，其余 7 种会回退到 `index.html` 的静态文本（构建出现"locale 缺 2 个 key"的黄色警告属预期）。

## 规则引擎（域名匹配）

匹配语义集中在 `src/lib/constants.js`，Service Worker、内容脚本、弹窗/仪表盘共用一套：

- `domainMatches(pattern, host)`：不含 `*` 时命中"该域名及其所有子域"；含 `*` 时按通配匹配整个主机名（`*.*` = 任何带点的域名、`*porn*` = 含 porn、`*.baidu.com` = 只匹配子域）。
- `findMatchingPattern(host, patterns)`：挑最具体的一个（精确 > 最长后缀 > 最长通配）。
- `domainToDnrCondition(pattern, extra)`：普通域名 → `urlFilter: "||domain"`；含 `*` → DNR `regexFilter`（RE2）。**不要**给通配模式硬写 `urlFilter`，Chrome 对 `||*.*` 的语义不可靠。
- `allowList` 是**主机级豁免**，能摘出被拦父域的子域：SW 会给名单生成 priority 2 的 DNR `allow` 规则（拦截规则是 priority 1），JS 侧统一走 `resolveRuleForHost(host, ruleMap, allowList)`，任何"主机 → 规则"的查找都必须走它，别自己写 `endsWith("." + domain)`。
- `src/content/site-tracker.js` 里有一份**等价的最小实现**（content script 不能 importScripts）；改匹配语义时两处都要改。
- 改完跑 `node tools/test-domain-match.js`（45 项断言，纯 Node，不需要 Chrome）。

## 上游同步与 PR 纪律

- 本机 git 直连 github.com 会被重置，需要代理；详见 `README.md` 顶部的 fork 说明。
- 个人改动**不要**给上游提 PR（上游有番茄钟这一核心功能，也有自己的导入导出设计）。值得回馈的通用修复：从 `upstream/main` 切一条干净分支，单独提一个小 PR。
- 应用上游更新：`git fetch upstream && git rebase upstream/main`。

## 约定

- 文档、注释、回复都用中文。
- 不要整文件重新格式化（上游 CONTRIBUTING 明确禁止全文件 format，PR 评审会拒绝）；改动保持最小。
- 图标走 `FlowIcons`；提交信息用 Conventional Commits（`feat:` / `fix:` / `docs:` / `refactor:`）。
