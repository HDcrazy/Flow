<!-- ============================================================
     本仓库是个人 fork，下面这段是本 fork 的说明；其余内容为上游原文。
     ============================================================ -->

# 这个仓库是什么

上游 [vishwa-vsr/Flow](https://github.com/vishwa-vsr/Flow)（GPL-3.0，v10.1.1.2，commit `8a1b29b`）的**个人 fork**：把原先只在压缩产物里做的本地改动，正式落到未压缩源码上，方便以后让 AI 直接改源码、重新构建。

## 相对上游的改动

1. **删除番茄钟 / 专注计时（Pomodoro / Focus timer）**：弹窗计时卡与预设栏、仪表盘专注预设/日程/历史、Service Worker 的计时状态机与 `FOCUS_*` / `PRESETS_*` 消息、11 种语言的 72 条相关文案、相关 CSS；`src/manifest.json` 不再申请 `notifications` 权限。
   - 保留物：`dashboard/modules/category-helpers.js` 里 `getPresetName()` 变成 `return name || id` 的空壳（dashboard / preset-editor 仍在 import）；规则编辑里的 `focusOnly` 字段仍在，但没有专注会话来触发它。
   - `getPresetName` / `focusOnly` 属于上游遗留接口，**不要当成 bug 清理**。
2. **B站界面精简（26 个开关）**：`src/lib/constants.js` 的 `GRANULAR_SITES` / `CSS_MAP` 新增 `bilibili.com`；其中 17 个默认开启的开关由 Service Worker 每次启动时"只补齐不存在的键"（删掉历史遗留键 `bb-topbar-center` 并对所有标签页 `removeCSS` 清理旧样式表）；`t.bilibili.com` 动态页另有 `src/content/bilibili-dynamic.js` 按文字 / `title` 兜底并自愈。
3. **配置管线**：`flow.config.json`（机器可读配置源）+ `tools/build-flow-config.js`（生成器）+ `配置文档.md`（人读说明）→ `generated/`（派生文件，已被 .gitignore 忽略）。
4. **规则引擎修复（相对上游）**：
   - **豁免名单可以摘出被拦父域的子域**：`allowList` 里写 `baike.baidu.com` 就能在 `baidu.com` 被拦的前提下放行它（旧行为做不到，只能整个父域放行）。实现方式是给名单生成**高优先级的 DNR `allow` 规则**（priority 2 > 拦截规则 1），JS 侧统一走 `resolveRuleForHost()`。
   - **支持通配规则**：`*.*`（全网，可替代 Night Block 扩展）、`*porn*`、`*.baidu.com` 等。普通域名仍用 `urlFilter: "||domain"`，含 `*` 的模式改用 DNR `regexFilter`（RE2），因为 `urlFilter` 对 `*.*` 的语义不可靠。
   - 顺带修正：每日限时按"规则覆盖的所有主机"合计用时（原来只统计裸域，子域的时间没算进去）；规则挑选统一为**精确 > 最长后缀 > 最长通配**。
   - 匹配语义集中在 `src/lib/constants.js`（`domainMatches` / `findMatchingPattern` / `domainToDnrCondition`），`node tools/test-domain-match.js` 有 45 项断言；Service Worker、内容脚本、弹窗共用同一套语义。
5. **拦截页（`src/blocked/`）极简 + "反摩擦"**：整页只有自己的 logo、**一句随机格言**（Manrope 500、行高放宽、不带引号）、**一条拦截策略**，以及「关闭此页面」蓝色按钮——标题、副标题、域名、顶部状态条全删了。格言从 `quote3` / `quote5` / `quote7` / `quote9` / `quote11` 里随机取（都是短句，11 种语言都有译文），这 5 句全是有出处的雅句 ——「自胜者强」（《道德经》）、「知止而后有定」（《礼记·大学》）、「锲而不舍，金石可镂」（《荀子·劝学》）、「功不唐捐」（佛典「福不唐捐」，胡适写作「功不唐捐」）、「君子慎独」（《礼记》），11 个语言包都配了对应译文；策略按拦截原因显示，例如「每日额度 · 已用 15 分钟」「拦截至 23:00」「休息中 · 2m30s 后解锁」；"显示搞笑拦截页"关掉时走 `neutralBlockHead`；旧的 `motto` 键（只有 4 种语言有）已删。**刻意没有**任何外链和"管理拦截规则"入口——想改规则得自己打开插件。别当成缺功能补回去。
6. **主题主色由绿改亮蓝**：CSS 变量 `--green*` → `--accent*`（深色 `#3B9BFF` / 浅色 `#1D6FE8`），productivity 分类色、图表与 Best Streak 卡片（改琥珀）一并去绿；`--blue` 保持不变（白字按钮对比度）。
7. **品牌与链接换成自己的**：图标 `src/assets/icons/icon{16,48,128}.png` 换成自己的标记（源文件 `logo.svg`：蓝色渐变圆角方块 + 斜体白 F），弹窗 / 仪表盘 / README 一起生效。外链整改：上游官网、Google 表单、应用商店评价一律**失效灰掉**（去掉 `href`，加 `aria-disabled` + `opacity:.45; cursor:not-allowed`），等自己的站点建好再指向；GitHub / CHANGELOG / TRANSLATING 改指 [`HDcrazy/Flow`](https://github.com/HDcrazy/Flow)，`Report Issue` 指向本仓库 issues；卸载后不跳任何落地页（`setUninstallURL("")` 清空，上游的 Google 卸载问卷已撤掉）。

## 构建与加载

```bash
npm install
npm run build -- --yes     # 校验 11 语言 i18n → esbuild 压缩 → dist/{chrome,edge,firefox}
npm run zip                # 追加 release/*.zip（商店上架包）
node tools/build-flow-config.js   # 由 flow.config.json 生成 generated/ 配置产物
```

- 开发调试：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 **`src/`**
- 本机正式使用：加载 `dist/chrome`，或把 `dist/chrome` 的内容同步到运行目录 `..\Flow-Chrome-Extension`
- 改配置：改 `flow.config.json` → `node tools/build-flow-config.js` → 用 `generated/apply-console.js`（零丢失）或 `generated/flow-config.json`（导入会清历史）

## 与上游同步

本机直连 `github.com` 的 git 协议不可用（连接被重置），需要代理或在别的机器上操作：

```bash
git remote add upstream https://github.com/vishwa-vsr/Flow.git
git fetch upstream && git rebase upstream/main
```

个人改动不要提 PR 给上游（上游有番茄钟这一核心功能、也有自己的导入导出设计）。若某个通用修复值得回馈，从 `upstream/main` 切一条干净分支单独提。

## 许可

GPL-3.0（见 [LICENSE](./LICENSE)）。对外分发（含上传商店）时必须保留 LICENSE 与出处，并提供对应源码。

---

<div align="center">
  <img src="src/assets/icons/icon128.png" width="96" height="96" alt="Flow Logo">
  <h1>Flow</h1>
  <p><b>Open-source browser extension for website blocking, screen time tracking, and Pomodoro focus sessions — 100% offline, no account required.</b></p>

  <p>
    <a href="https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp"><img src="https://developer.chrome.com/static/docs/webstore/branding/image/206x58-chrome-web-bcb82d15b2486.png" alt="Available in the Chrome Web Store" height="38"></a>
    <a href="https://microsoftedge.microsoft.com/addons/detail/jlcdkibfogehgkbhkkkglifbanenkmic"><img src="https://developer.microsoft.com/store/badges/images/English_get-it-from-MS.png" alt="Get it from Microsoft" height="38"></a>
    <a href="https://addons.mozilla.org/en-US/firefox/addon/flow-website-blocker/"><img src="https://blog.mozilla.org/addons/files/2020/04/get-the-addon-fx-apr-2020.svg" alt="Get the add-on" height="38"></a>
  </p>

  <p>
    <a href="https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp"><img src="https://img.shields.io/chrome-web-store/users/heinimoclnopjnkpicmonhgichbjejcp?style=flat-square&color=blue&label=users" alt="Active Users"></a>
    <a href="https://github.com/vishwa-vsr/Flow/stargazers"><img src="https://img.shields.io/github/stars/vishwa-vsr/Flow?style=flat-square&color=yellow" alt="GitHub Stars"></a>
    <a href="https://github.com/vishwa-vsr/Flow/issues"><img src="https://img.shields.io/github/issues/vishwa-vsr/Flow?style=flat-square&color=blue" alt="Open Issues"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg?style=flat-square" alt="License"></a>
  </p>

  <p align="center">
    <a href="#-overview">Overview</a> •
    <a href="#-key-features">Key Features</a> •
    <a href="#-comparison-with-alternatives">Comparison</a> •
    <a href="#-screenshots">Screenshots</a> •
    <a href="#-store-downloads">Store Downloads</a> •
    <a href="#️-manual-installation-developer-mode">Manual Install</a> •
    <a href="#-built-with--tech-stack">Tech Stack</a> •
    <a href="#-frequently-asked-questions">FAQ</a>
  </p>

  <br>
  <img src="media/flow_preview6.jpg" width="100%" alt="Flow Overview Banner" style="border-radius: 10px;">
  <br><br>
  <p>🌐 <b>Live preview & website:</b> <a href="https://vishwa-vsr.github.io/flow-website/"><b>https://vishwa-vsr.github.io/flow-website/</b></a></p>
</div>

---

## 📌 Overview

Flow is a free, local-first browser extension that blocks distracting websites, tracks your screen time, and runs Pomodoro focus sessions — all without sending a single byte to any server.

* **Local Storage Only:** All browsing data, rules, and history stay on your device in `chrome.storage.local`, `chrome.storage.sync` (for syncing settings across your browsers), and IndexedDB.
* **No Telemetry:** No analytics, no tracking pixels, no mandatory accounts.
* **Zero Cost:** No paid tiers, no feature gates, no ads.

---

## 🚀 Key Features

| Feature | Details |
| :--- | :--- |
| ⏱️ **Pomodoro Focus Timer** | 4 built-in presets — Pomodoro (25/5), Deep Work (90/15), Short Sprint (15/2), and a fully custom slot. Automatically blocks distracting sites during active work cycles. |
| 🚫 **Network-Level Website Blocker** | Blocks domains using Chrome's `declarativeNetRequest` API — blocked pages never load or consume bandwidth. SSO login pages (Google, Microsoft, Apple) are automatically excluded so you never get locked out. |
| 📊 **Screen Time Tracking** | Tracks active tab time using visibility heartbeats and idle detection. Visualizes daily usage by domain and category with Chart.js charts. Detects media playback so timers don't pause while you watch a video or lecture. |
| 🧹 **Feed & Distraction Hiding** | Per-site CSS tweaks to hide distracting elements on **YouTube** (Shorts, home feed, related videos, comments), **Reddit** (feed, popular, comments, communities), **Instagram** (Reels, explore, home feed, suggested), **X / Twitter** (timeline, trending, who-to-follow, promoted posts), **LinkedIn** (feed, news, promoted), and **Netflix** (autoplay previews, recommendations, billboard). |
| 🎨 **Black & White Mode** | Converts any supported site (YouTube, Reddit, Instagram, X, LinkedIn, Netflix) to grayscale to reduce visual dopamine triggers. |
| ⏳ **Cooldown & Nudge Warnings** | Optional "Take a breath" full-screen countdown before opening distracting sites (configurable: every visit, every 10 min, or once per day). Warning banner slides in when your daily time limit on a site is nearly exhausted. |
| 🔒 **PIN Lock Security** | Optional 4–6 digit PIN (hashed with SHA-256) to prevent impulsively changing block rules, stopping timers, or editing settings. |
| 📅 **365-Day Consistency Heatmap** | GitHub-style annual heatmap showing productive days versus distraction-heavy days over the course of the year. |
| 🏷️ **Domain Categorization** | Automatically and manually groups websites into Productivity, Learning, Communication, Distraction, or Uncategorized. Supports custom categories with user-defined colors and emoji. |
| 🌐 **11 Languages (i18n)** | Fully localized UI supporting English, Spanish, Simplified Chinese, Traditional Chinese (HK/TW), Japanese, German, Brazilian Portuguese, French, Korean, and Russian. |
| 💾 **Data Backup & Restore** | Full JSON data export/import. Backups save straight to a local `Flow Backups <date>.json` file — no hidden copies kept inside the extension. |
| 🌙 **Dark & Light Theme** | OLED-friendly dark mode and light mode, switchable from the popup. |

---

## 📸 Screenshots

> 下面这些是**本 fork 自己的界面**（亮蓝主题，已不含番茄钟）：由无头 Chrome 直接渲染 `dist/chrome` 的真实页面拍摄，不是设计稿。

<div align="center">
  <h3>Popup — 当前站点与界面精简开关（B站 26 个）</h3>
  <img src="media/flow_preview2.png" width="45%" alt="Flow Popup with per-site interface tweaks">
  <br><br>
  <h3>Site Manager — 拦截名单 / 豁免名单</h3>
  <img src="media/flow_preview3.jpg" width="85%" alt="Flow Block List and Allowlist">
  <br><br>
  <h3>Site Manager — 网站分类（决定统计怎么归类）</h3>
  <img src="media/flow_preview4.jpg" width="85%" alt="Flow Website Categories">
  <br><br>
  <h3>Analytics — 用时统计、专注/分心占比、365 天一致性热图</h3>
  <img src="media/flow_preview5.jpg" width="85%" alt="Flow Analytics Dashboard">
  <br><br>
  <h3>拦截页 — 反摩擦设计：只有「关闭此页面」与一句格言，没有跳设置的入口</h3>
  <img src="media/flow_preview1.png" width="42%" alt="Flow blocked page">
</div>

---

## 📥 Store Downloads

| Store | Release | User Rating | Active Users |
| :--- | :---: | :---: | :---: |
| **[Chrome Web Store](https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp)** | [![](https://img.shields.io/chrome-web-store/v/heinimoclnopjnkpicmonhgichbjejcp?style=flat-square&color=blue)](https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp) | [![](https://img.shields.io/chrome-web-store/rating/heinimoclnopjnkpicmonhgichbjejcp?style=flat-square&color=blue)](https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp) | [![](https://img.shields.io/chrome-web-store/users/heinimoclnopjnkpicmonhgichbjejcp?style=flat-square&color=blue)](https://chromewebstore.google.com/detail/flow-website-blocker-habi/heinimoclnopjnkpicmonhgichbjejcp) |
| **[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/jlcdkibfogehgkbhkkkglifbanenkmic)** | [![](https://img.shields.io/badge/dynamic/json?label=edge&prefix=v&query=%24.version&url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fjlcdkibfogehgkbhkkkglifbanenkmic&style=flat-square&color=blue)](https://microsoftedge.microsoft.com/addons/detail/jlcdkibfogehgkbhkkkglifbanenkmic) | [![](https://img.shields.io/badge/dynamic/json?label=rating&suffix=/5&query=%24.averageRating&url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fjlcdkibfogehgkbhkkkglifbanenkmic&style=flat-square&color=blue)](https://microsoftedge.microsoft.com/addons/detail/jlcdkibfogehgkbhkkkglifbanenkmic) | [![](https://img.shields.io/badge/dynamic/json?label=users&query=%24.activeInstallCount&url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fjlcdkibfogehgkbhkkkglifbanenkmic&style=flat-square&color=blue)](https://microsoftedge.microsoft.com/addons/detail/jlcdkibfogehgkbhkkkglifbanenkmic) |
| **[Firefox Add-ons (AMO)](https://addons.mozilla.org/en-US/firefox/addon/flow-website-blocker/)** | [![](https://img.shields.io/amo/v/flow-website-blocker?style=flat-square&color=orange)](https://addons.mozilla.org/en-US/firefox/addon/flow-website-blocker/) | [![](https://img.shields.io/amo/rating/flow-website-blocker?style=flat-square&color=orange)](https://addons.mozilla.org/en-US/firefox/addon/flow-website-blocker/) | [![](https://img.shields.io/amo/users/flow-website-blocker?style=flat-square&color=orange)](https://addons.mozilla.org/en-US/firefox/addon/flow-website-blocker/) |

---

## 🛠️ Manual Installation (Developer Mode)

You can clone the repository with Git, or download the latest source code as a ZIP:

<p>
  <a href="https://github.com/vishwa-vsr/Flow/archive/refs/heads/main.zip"><img src="https://img.shields.io/badge/Download-Latest_Source_ZIP-blue.svg?style=flat-square" alt="Download Source ZIP"></a>
</p>

### Chrome / Brave / Edge / Chromium:
1. Clone or download this repository.
2. Navigate to `chrome://extensions` (or `edge://extensions` in Microsoft Edge).
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** (top-left).
5. Select the **`src/`** directory (for raw source code) or **`dist/chrome/`** (for compiled code).

### Mozilla Firefox:
1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select the `manifest.json` file inside the **`src/`** directory or the compiled **`dist/firefox/`** directory.

---

## 💻 Building from Source

### Prerequisites
* **Node.js** (v18.0.0 or higher)
* **npm**

### Build Commands
```bash
# 1. Install dependencies
npm install

# 2. Build for Chrome, Edge, and Firefox → outputs to dist/
npm run build

# 3. Build + create store-ready .zip archives → outputs to release/
npm run zip

# 4. Re-bundle Chart.js into src/lib/chart.min.js (only needed if upgrading Chart.js)
npm run bundle-chart
```

> **Windows PowerShell Note:** If script execution is restricted on your system, run the build script directly with Node:
> ```powershell
> node tools/build.js --yes
> ```

---

## 🛠️ Built With / Tech Stack

* **Frontend & Logic:** Vanilla JavaScript (ES2022) with native DOM APIs.
* **Extension Standard:** WebExtensions API (Manifest V3) — `declarativeNetRequest`, `alarms`, `idle`, `storage`, `notifications`, `scripting`.
* **Data Visualization:** [Chart.js 4.5](https://www.chartjs.org/) (bundled locally in `src/lib/chart.min.js`, zero external CDN requests).
* **Storage Engine:** `chrome.storage.local` for block rules and local config, `chrome.storage.sync` for user settings and presets, and **IndexedDB** (`FocusFlowDB`) for daily and monthly browsing history.
* **Styling:** Pure CSS with custom design tokens, responsive layouts, and OLED dark mode.
* **Build Pipeline:** Node.js + `esbuild` for minification, with a multi-stage i18n parity validator that checks key coverage, case-insensitive duplicates, placeholder syntax, and untranslated strings across all 11 locales.

---

## 📂 Repository Structure

```text
Flow/
├── src/                         ← Extension source code (Manifest V3)
│    ├── manifest.json           ← Permissions, content scripts, service worker config
│    ├── _locales/               ← 11 localized translation directories (en, es, de, fr, ja, ko, ru, zh_CN, zh_HK, zh_TW, pt_BR)
│    ├── assets/                 ← Manrope font files and extension icons
│    ├── background/             ← Service worker (tab tracking, DNR rules, alarms, idle)
│    ├── blocked/                ← Block overlay page shown when a domain is blocked
│    ├── content/                ← Content script (active heartbeats, nudges, site tweaks)
│    ├── dashboard/              ← Full-page analytics, settings, heatmap, JSON backup/restore
│    │    └── modules/           ← Dashboard sub-modules (categories, PIN, presets, utils)
│    ├── lib/                    ← Shared modules
│    │    ├── constants.js       ← Default categories, site tweak maps, auto-categorization
│    │    ├── db.js              ← IndexedDB wrapper (FocusFlowDB)
│    │    ├── storage.js         ← chrome.storage helpers (local, sync, session)
│    │    ├── icons.js           ← FlowIcons SVG icon engine (44 icons)
│    │    ├── i18n.js            ← Localization helper and dynamic language switching
│    │    ├── utils.js           ← Shared utility functions
│    │    └── chart.min.js       ← Bundled Chart.js 4.5 (local, no CDN)
│    ├── popup/                  ← Toolbar popup (timer UI, quick controls, theme toggle)
│    └── styles/                 ← Global CSS variables & design tokens
├── tools/                       ← Build compiler (build.js) and Chart.js bundler
├── dist/                        ← Production build outputs (chrome/, edge/, firefox/)
├── release/                     ← Store-ready .zip archives (generated by npm run zip)
├── media/                       ← Store screenshots & preview images
├── docs/                        ← Additional documentation
├── .github/                     ← Issue templates (bug report, feature request) & PR template
├── package.json                 ← npm scripts and build dependencies
├── CONTRIBUTING.md              ← Contributor guide & architecture notes
├── TRANSLATING.md               ← Translation guide for i18n contributors
├── PRIVACY.md                   ← Privacy policy
├── CHANGELOG.md                 ← Release history
└── LICENSE                      ← GNU General Public License v3.0
```

---

## 🔒 Permissions

Flow requests only the permissions it needs. Here's what each one does:

| Permission | Why |
| :--- | :--- |
| `storage` | Save your settings, block lists, and timer presets locally in the browser. |
| `unlimitedStorage` | Store long-term browsing history in IndexedDB without hitting Chrome's storage caps. |
| `alarms` | Schedule Pomodoro timer phases, periodic heartbeats, and privacy mode timeouts. |
| `idle` | Detect when you step away so screen time tracking pauses automatically. |
| `notifications` | Show desktop alerts when a focus session or break ends. |
| `declarativeNetRequest` | Block websites at the network level (pages never download). |
| `scripting` | Inject per-site CSS tweaks (element hiding, Black & White mode) dynamically. |
| `favicon` | Display website favicons in the dashboard and popup (Chromium only). |
| `<all_urls>` (host) | Required for the content script to track active tab time and inject nudge overlays on any website. |

All data stays on your device. Read the full [Privacy Policy](PRIVACY.md).

---

## ❓ Frequently Asked Questions

<details>
  <summary><b>Does Flow send any data to external servers?</b></summary>
  <br>
  No. All browsing data, categories, blocking rules, and timer logs are stored locally on your device via <code>chrome.storage.local</code> and IndexedDB. Flow makes zero network requests.
  <br><br>
  <b>Note:</b> Flow stores user settings (like timer presets and category tags) in <code>chrome.storage.sync</code>. If you have Chrome Sync enabled in your browser, Chrome may sync these settings across your signed-in devices. This is standard Chrome behavior, not something Flow controls. Your browsing history and screen time data are never synced — they stay in local-only storage.
</details>

<details>
  <summary><b>Why does Flow request host permissions (<code>&lt;all_urls&gt;</code>)?</b></summary>
  <br>
  Host permissions allow the content script (<code>src/content/site-tracker.js</code>) to track active engagement on any website, show cooldown overlays and time-limit warnings, and inject per-site distraction element hiders (like hiding YouTube Shorts or Reddit sidebars).
</details>

<details>
  <summary><b>Will Flow block my login pages?</b></summary>
  <br>
  No. Flow automatically excludes Single Sign-On (SSO) domains — Google Accounts, Microsoft Login, Apple ID, and YouTube authentication pages are never blocked, even during active focus sessions.
</details>

<details>
  <summary><b>How can I transfer my data to another computer?</b></summary>
  <br>
  Open the Flow Dashboard, go to <b>Settings → Backup &amp; Restore</b>, and click <b>Download JSON</b>. Import that file on any other computer running Flow.
</details>

<details>
  <summary><b>The extension won't load in Developer Mode</b></summary>
  <br>
  <ul>
    <li>Make sure <b>Developer mode</b> is enabled in <code>chrome://extensions</code>.</li>
    <li>Select the <code>src/</code> folder (not a parent folder or a single file).</li>
    <li>Check the Extensions page for red error banners — click them for details.</li>
    <li>If you built from source, make sure <code>npm run build</code> completed without errors before loading <code>dist/chrome/</code>.</li>
  </ul>
</details>

---

## 👥 Contributors

Thanks to everyone who has contributed code or translations:

<a href="https://github.com/vishwa-vsr/Flow/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=vishwa-vsr/Flow" alt="Flow Contributors" />
</a>

Want to contribute? See our [Contributing Guide](CONTRIBUTING.md).
Want to help translate? See our [Translation Guide](TRANSLATING.md).

---

## 📄 License & Credits

* **Code:** Licensed under the [GNU General Public License v3.0 (GPLv3)](./LICENSE).
* **[Chart.js](https://www.chartjs.org/):** Used under the [MIT License](https://github.com/chartjs/Chart.js/blob/master/LICENSE.md) for data visualizations.
* **[Manrope Font](https://github.com/sharanda/manrope):** Designed by Mikhail Sharanda, used under the [SIL Open Font License 1.1](./src/assets/fonts/LICENSE.txt).
