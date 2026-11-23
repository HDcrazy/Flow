# CLAUDE.md

Flow（Chrome/Edge/Firefox MV3，屏幕使用时间 + 拦截）的**个人 fork 未压缩源码仓库**。上游是 [vishwa-vsr/Flow](https://github.com/vishwa-vsr/Flow)（GPL-3.0）。

**这个仓库是源码，不是 Chrome 加载目录。** 本机实际加载运行的是并列目录 `...\Project\Using\Flow-Chrome-Extension`（压缩产物 + 个人文档）。改了源码必须重新构建，再把 `dist/chrome` 同步过去才生效。

## 构建与加载

```bash
npm install
npm run build -- --yes     # 校验 11 语言 i18n → esbuild 压缩 → dist/{chrome,edge,firefox}
npm run zip                # 再出 release/*.zip（商店上架包）
npm run test:rules         # 规则引擎 + 宿主运行时 + A-D 走查
```

- 开发调试：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 **`src/`**。
- 本机正式使用：加载 `dist/chrome`。改完源码必须重新构建并同步。
- `dist/`、`release/`、`generated/`、`backup/` 是产物，已被 `.gitignore` 忽略，不要提交。
- 文档、注释、回复都用中文。不要整文件重排。提交信息用 Conventional Commits。

## 当前结构

- `src/background/service-worker.js`：唯一后台脚本。`importScripts` 引入 `lib/constants.js`、规则引擎五件套、`rule-host.js`、`engine-runtime.js`、`storage.js`、`db.js`。负责计时、DNR、消息、badge。
- `src/lib/rule-model.js`：规则元模型 / 字段归一化 / Target / 对象白名单 `exceptions` / 时间工具。
- `src/lib/rule-time.js`：时间层（5 类导航锁判定：番茄钟墙钟 x/y、闸门、计划锁定、锁定倒计时、限定时间；内容屏蔽 CONTENT 恒 INACTIVE；旧 BLACKLIST / WHITELIST / PERIODIC 兼容；跨天、DST、注入时钟、fail-closed）。
- `src/lib/rule-content.js`：内容屏蔽规则合成（`lockType=CONTENT` + 对象层 → 关键词并集 / 摩擦取最小屏数），SW 的 `CONTENT_PLAN_GET` 与内容脚本共用。
- `src/lib/rule-unlock.js`：提前解锁 + 突破限制守卫层（密码哈希、grant、每日次数 / 冷却、模拟缴费、`overrideConfig` 变更守卫）。
- `src/lib/rule-compose.js`：两层合成、多规则取最严、唯一主记录 / 唯一拦截页、动作计划。
- `src/lib/rule-summary.js`：卡片摘要、时间轴、当前生效面板数据。
- `src/lib/rule-host.js`：URL → Target、决策 → 页面 view、时钟异常检测、`ENGINE_*` 协议常量。
- `src/lib/engine-runtime.js`：SW 侧真实运行时（导航判定、拦截请求、解锁、突破、打开、原因落库、保护、旧规则迁移、boundary alarm）。
- `src/dashboard/`：规则页 = 锁定 → 规则里的 **`#engine-rules-card` 唯一规则 UI**；旧 Rule Manager / Block List / Allowlist / Never Track / 快速加规则卡 / 旧 Add Rule 弹窗已删除。规则弹窗第一段选 6 类锁定，第 3 段按类型切面板（计划锁定是 7×24 周历拖选；内容屏蔽隐藏时间 / 解锁 / 突破段）。
- `src/blocked/`：`?r=engine&req=` 引擎拦截页；旧普通拦截页逻辑保留。
- `src/_locales/<11 种语言>/messages.json`：新增 en 键后其它语言缺失会回退英文；构建只校验 en 键齐不齐。
- `tools/build.js`：唯一构建脚本。`tools/build-flow-config.js`：配置管线生成器。`tools/analytics-seed.js`：数据分析演示数据。

## 规则引擎（现行）

**契约**：`docs/rule-engine-contract.md`；**宿主协议**：`docs/rule-engine-host-protocol.md`。

- 一条规则 = 对象层 + 时间层 + 突破层 + 动作层。`timeModel` = `BLACKLIST` / `WHITELIST` / `PERIODIC`；`overrideConfig.mode` = `open` / `reason` / `locked` 三档。**强制锁定（ENFORCED）已彻底删除**。
- **6 类锁定 `lockType`**：`POMODORO`（每 x 分钟可用 y 分钟，每天从起点循环）、`GATE`（每次打开等 N 秒、每次 +M 秒、可隐藏数字、三种重新计时方式）、`SCHEDULE`（周历拖选，锁定 / 只放行两个方向）、`TIMED`（每天固定时刻锁 N 分钟 + 规则卡「立即锁定」）、`LIMIT`（每天累计可用 N 分钟，超出锁到次日 00:00）、`CONTENT`（内容屏蔽：关键词隐藏卡片 + 无限流滚到上限夹住，**不是导航锁**，不生成拦截页、不参与时间层，规则启用即生效）。`lockType` 为空 = 阶段 1 的旧三种判断方式，行为逐位不变；旧规则不自动迁移，用户切类型时才写新配置。
- **多规则叠加取严格**：同一网站命中多条规则时，导航层先取最严（BLOCK > ALLOW；多条 BLOCK 时突破档位 `locked` > `reason` > `open`、解锁次数取最小、自然解锁取最晚）；CONTENT 规则之间再单独叠加（关键词并集、任一开摩擦即开、屏数取最小）。导航锁与内容屏蔽同站时，导航拦截优先（页面根本打不开），内容屏蔽只在页面能打开时生效。
- **运行态**：`engineLimitUsage` / `engineGateOpens`（按「规则 + 站点家族」分桶）/ `engineGatePasses`（once 当天已拦）/ `engineTimedLocks`（local，按本地日归零）+ `engineGateSessions`（session，stay 当前站点）；`engine-runtime` 的 `_runtime` 缓存经 `clock().runtime()` 注入时间层；`TRACKING_HEARTBEAT` 结算后 fire-and-forget 调 `FFEngine.noteUsage()` 累计限时；`ENGINE_LOCK_NOW` 手动锁定；闸门页在拦截页显示倒计时，`ENGINE_OPEN` 未到点返回 `gateNotFinished`，等满写 pass / 会话。
- **对象白名单 `exceptions`**：只把网站 / 文件从**这一条规则**摘出去，不是全局 allowList；其它规则仍可拦。`ruleAppliesToTarget` 负责。
- **时间白名单 `timeModel=WHITELIST`**：默认 BLOCK，只在时间窗放行；与对象白名单是两件事。
- v2 规则**不生成 DNR**：`updateDNRRulesInternal` 跳过 `isEngineV2Rule`，由 `tabs.onUpdated` + heartbeat + `engine_boundary` alarm 判定。
- 旧规则在 SW 启动 / `blockRules` 变化时由 `migrateLegacyRules()` 迁移为 v2（`domain`/`urlPaths`/`instantBlock`/`schedules`/`activeDays`）。
- 合成顺序：BLOCK > ALLOW/INACTIVE；ALLOW 不覆盖 BLOCK。判定只剩 `ALLOW` / `NORMAL_BLOCK` / `TIME_ANOMALY`；多条规则同时 BLOCK 时突破档位取最严：`locked` > `reason` > `open`。
- 提前解锁只生成 grant，不修改规则；密码只存 `v3:iterations:salt:hash`；缴费只走 mock。
- 拦截页每 15s `ENGINE_REQUEST_STATUS`；自然解锁后按 actions 继续或 `ENGINE_OPEN`。
- 规则保护：`overrideConfig.mode=locked` 的规则，编辑 / 删除 / 关闭 / 改密码都要 `ENGINE_RULE_AUTH` 的 2 分钟 token；token 与规则绑定，验证通过后若会移除拦截时段先二次确认。locked 但没有密码 hash 的旧规则允许直接改（防锁死，console.warn）。
- 每日解锁次数按本地日归零（冷却可跨天）；只有时间层确实 BLOCK 时才允许解锁；`TIME_ANOMALY` 拒绝解锁且不扣次数、不显示解锁入口。
- 全局豁免与规则级 `exceptions` 是两件事：`allowList` 豁免所有 BLOCK（阶段 1 起没有强制锁定例外）；SSO 登录域名与 `settings.freeTimeHours` 对所有规则放行；`TIME_ANOMALY` 谁都不豁免。
- 突破 / 打开写入的 bypass（突破 30 分钟、普通放行 60 秒）只对 ALLOW / NORMAL_BLOCK 生效，`TIME_ANOMALY` 永远照拦；规则变更后清空 bypass。
- 时钟异常检测跨 SW 生命周期：`engineClock.lastWall` 落盘，回拨 > 2 分钟 → `TIME_ANOMALY`（fail-closed）。
- 日志：`engineLog`（local，最多 500）；突破记录 `engineOverrides`（local，最多 1000 条，供统计卡；`ENGINE_OVERRIDE_STATS` 聚合）；`engineRequests` / `engineAuth` 用 session；`engineGrants` / `engineUnlockUsage` / `engineRuleStates` / `engineClock` 用 local。
- 操作白名单（obj exceptions）的 UI 在规则弹窗「例外对象」；文件路径自动识别 `C:\` / `file://`。

## 必跑校验

1. `node tools/test-rule-model.js`（239）
2. `node tools/test-rule-time.js`（250）
3. `node tools/test-rule-unlock.js`（247）
4. `node tools/test-rule-compose.js`（173）
5. `node tools/test-rule-summary.js`（291）
6. `node tools/test-rule-host.js`（65）
7. `node tools/test-engine-runtime.js`（279，含旧规则迁移 / 全局豁免 / 时钟基线 / 突破 / 限时计数 / 闸门 / 立即锁定 / 5 类真实判定）
8. `node tools/rule-engine-walkthrough.js`（93，示例 A–D / B2 + 5 类锁定）
9. `node tools/test-domain-match.js`（84）
10. `node tools/test-incognito.js`（87）
11. `node tools/test-categories.js`（26，分类注册表 / 动态分类 / 删除恢复默认分类 / 兜底桶）
12. `node tools/test-rule-content.js`（42，CONTENT 计划：并集 / 最小屏数 / 每天总量 + 次数合并（0=不限）/ 白名单 / 通配 / 消息路由回归）
13. `npm run build -- --yes`
14. UI 冒烟（DSH 工具箱）：
    - `node ui-smoke.mjs targets/flow-engine-dashboard.mjs`（140：6 类锁定可视卡切换、每类表单、内容屏蔽面板与隐藏段、拦截/白名单两组对象列表、7×24 小时行周历 15 分钟拖选、立即锁定、今日状态行、最近事件已删、突破三档、密码守卫、1366×900 大弹窗不滚）
    - `node ui-smoke.mjs targets/flow-content-filter-probe.mjs`（30：CONTENT 规则驱动关键词隐藏 / shadow root / 内部容器夹住 / 多规则叠加取严格 / 刷新后前 X 屏仍可自由滚动 / 到点拦滚轮不闪 / 规则即时生效）
    - `node ui-smoke.mjs targets/flow-blocked-engine.mjs`（128：突破 open / reason / locked、解锁、自然解锁、时间异常、闸门有数字 / 无数字 / 到点继续 / 未到点拒绝 / 闸门徽章文案）
    - `node ui-smoke.mjs targets/flow-analytics.mjs`（127，数据分析页回归：三张大数卡 / 分类构成与趋势 / 总时长热力图 + 突破统计卡）
    - `node ui-smoke.mjs targets/flow-categories.mjs`（37，分类颜色 / 新建 / 删除默认分类与恢复 / ✕ 解除分类 / 浅色）
    - `node ui-smoke.mjs targets/flow-custom-categories.mjs`（9，自定义分类进入构成图例与网站榜 + 「其他」兜底）

## 已做的关键改动（别修回去）

- **删除锁定页「当前生效」板块（2026-11-08）**：`#engine-active-panel`（含标题 / 空态 / 「显示其余对象」折叠）整块从规则卡删除，`buildLocalActiveRows()` / `renderActivePanel()` / 刷新时的调用一并删除；`libsReady()` 不再要求 `buildActiveRulesPanel`。后台 `ENGINE_ACTIVE` 协议与 `rule-summary.buildActiveRulesPanel` 纯函数保留（无 UI 消费者，node 测试仍在跑）。冒烟 target 同步：`flow-engine-dashboard` 143/143（改成断言面板不存在）、`flow-engine-many-rules` 5/5、`flow-engine-ui-bugs` 6/6、`flow-ui-review` 8/8。
- **计划锁定时段列表一行化（2026-11-08）**：新建 / 编辑规则弹窗「时段列表（可精确修改）」原来每个时段三组「标签 + 输入框」竖着堆，一屏只能看两三条。现在每行 = 开始 / 结束 / 星期 / ×，标签内联在输入框左边；数字 16px 粗体 + `tabular-nums` 等宽。CSS 追加在 `dashboard.css` 末尾（`#engine-rule-modal .eng-seg-row` 四列 grid，`<620px` 才折两列）；冒烟 `flow-engine-dashboard` 加布局断言（同一行 top 差 ≤2、行高 ≤48、字号 ≥16），142→143 全绿。
- **删除「破戒账本」（2026-11-08）**：页面微调下的 `#bypass-ledger-card` / `#bypass-log-list`、`loadBypassLog()`、`GET_BYPASS_LOG`、`GRANT_UNLOCK` 里的 `bypassLog` 写库、`storage.js` 兜底键、11 语言 `bypassLog*` 3 个键（848→845）全部删除；SW 启动 `purgeRemovedLockFeature` 顺带清掉遗留 `bypassLog` 数据。拦截页「打字写理由换 N 分钟放行」的摩擦保留，理由只用于本次解锁、不再落库。
  - 校验：`flow-ui-tabs-audit` 9/9、`flow-engine-dashboard` 142/142、`flow-categories` 37/37、`npm run build -- --yes`（845 keys / 0 missing）。
- **网站分类简化 + 统计只看总时长（2026-11-08，覆盖下面所有「分类类型 / bucket / 未分类 / 周目标 / 专注分心」描述）**：
  - **分类类型彻底删除**：`CAT_BUCKETS` / `getCatBucket` / `DEFAULT_CAT_BUCKETS` / 分类弹窗的类型下拉全部移除。统计不再区分 focus / distraction：大数卡改成「总屏幕时间 / 日均 / 活跃天数（当天 ≥ 60s）」；构成条与趋势图都按分类堆叠；热力图按当天总屏幕时间分五档（≥5h / ≥3h / ≥1.5h / 其余 / 低于 `heatmapMinActive` 为灰），不再有「专注比例 / Wasted 红色」；连续记录 = 连续有记录（总时长 ≥ 阈值）的天数。**周目标整块删除**（`az-goal-metric` / `STATS_GET_WEEK` / popup `goal-section` / `weeklyGoalHours` 读取都不再使用）。
  - **「未分类」不再是分类**：`CAT_ORDER` 只有默认 4 类 + 自定义分类，不包含 `uncategorized`；`uncategorized` 变成内部兜底桶（`UNCATEGORIZED_CAT`），没归类 / 已删除分类 / 字典命中的已删分类都落这里，UI 显示成灰色「其他」（`catUncategorized` 文案改成 Other / 其他）。构成条 / 环图 / 趋势里的「其他」只在当天或区间有未归类时长时才显示，总时长不丢。
  - **默认分类也能删**：删除默认分类 = `customCategories[key].hidden = true`；`applyCustomCategories` 过滤 hidden 默认分类。分类页工具栏出现 `#btn-restore-categories`，点它清掉 hidden 标记恢复默认分类（站点仍留在「其他」，需要重新归类）。
  - **网站行 ✕ = 只解除分类**：`tagSite(dom, "uncategorized")`，站点从该分类分组消失，不再写 `hiddenDefaultSites`、也不再显示「已移到未分类」。重新归类从弹窗 / 数据分析网站榜的分类下拉走（下拉不再含「未分类」项）。
  - 常量/工具：`allCats()` 返回 CAT_ORDER（可能为空数组，用户删光分类时不要回退成默认 4 类）；`getEffectiveCat()` 与 SW `categorize()` 都把未注册分类归一成 `uncategorized`；`DEFAULT_CATS` 保留 5 项只是给内部兜底/迁移用。
  - 校验：`node tools/test-categories.js`（26）；`flow-categories` 37 / `flow-custom-categories` 9 / `flow-analytics` 127 / `flow-analytics-scenarios` 134 冒烟全绿；`npm run build -- --yes`（848 keys / 0 missing）。
- **倒计时闸门：三种重新计时方式 + 按站点分桶（2026-11-08）**：
  - `rule.gate.reopen`：`every`（缺省 = 每次新开标签页都重新计时，旧行为）/ `stay`（一直待在同一网站（含子域名）里不重新计时，切到别的网站再回来才重新计时）/ `once`（每个网站每天只拦一次，之后当天直接打开）。规则弹窗第 2 段三张卡可切换；新建规则默认 `stay`，缺字段的旧规则归一成 `every` 保持原行为。卡片摘要 / 今天状态行会追加一句模式说明。
  - `rule.gate` 归一化新增 `reopen`（`normalizeGateReopen`）；`ruleSiteFamily(rule, target)` 定义「站点家族」：命中规则的域名对象优先（`baidu.com` / `tieba.baidu.com` → `baidu.com`，`*.x.com` → `x.com`），`*.*` 这类通配退回主机名，文件退回路径。
  - **打开次数按「规则 + 站点」分桶**：`engineGateOpens["<ruleId>|<family>"]`，百度 / 哔哩哔哩不再互相叠加；读不到分桶 key 时回退旧 `engineGateOpens[ruleId]`（升级当天旧计数不清零）。`RULES_LIST.runtime.gateOpens` 取该规则今天各站点里的最大值。
  - 免计时状态：`stay` → `engineGateSessions`（session 存储，浏览器重启 = 重新计时；顶层导航到别的站点家族时由 `noteGateLeave` 清掉）；`once` → `engineGatePasses`（local，按本地日失效）。`ENGINE_OPEN` 等满后按 `gate.passes` 写入。
  - 闸门页 `blockPage.gate` 增加 `passes: [{ruleId, mode, family}]`（`publicGate` 只保留 stay / once）；合成层 `gatePassOf` 命中就按 `ALLOW` 放行（`reason="GATE_PASS"`），不进闸门页、不累计次数。
  - 校验：`test-rule-model` 239、`test-rule-compose` 173、`test-rule-summary` 291、`test-rule-host` 65、`test-engine-runtime` 279（新增分站叠加 / stay 切出去回来 / once 当天免计时 / RULES_LIST `gatePassed`）；`flow-engine-dashboard` 142（新增三选一卡、新建默认 stay、预览联动、保存 `reopen`）。契约：`docs/rule-engine-contract.md` §1.9 / §2.7.2 / §4.5 / §6.6。
- **锁定页 / 新建规则弹窗密度修订（2026-11-08）**：
  - 字号与间距：段标题 15→16、字段标签 13→13.5、说明 12.5→13（颜色 tx3→tx2）、类型卡描述 11.5→12；正文段间距 18→12、段内 gap 12→8、输入框高 42→38、段卡 padding 16/18→12/14、页脚收窄；6 张锁定类型卡改一行（窄屏 3 列 / 2 列）。
  - 文案去口语化：段标题「拦什么 / 什么时候 / 怎么提前解锁」→「作用对象 / 生效时间 / 提前解锁」；类型卡描述与各段说明改成中性书面语（如「每 N 分钟放行 M 分钟」「打开前等待 N 秒」「默认排除本地文件（file:// 或盘符路径）」）。只改 `E()` 的中文兜底，语言包键不变。
  - 术语：「白名单」（规则级例外）改称「例外对象」，行内徽章「例外」，规则卡摘要同步成「（例外：… 不受此规则控制）」。全局 allowList 仍叫白名单，两套概念不再同名。
  - 当前生效面板：删表头与「突破」列（locked 只留盾牌图标），规则名改为行内次要信息；非拦截行默认折叠成「显示其余 N 个对象（放行 / 未生效）」，可展开。实测 353px → 185px（8 条规则）。`.eng-active-row` 类名保留，旧冒烟按它计数。
  - 数字输入：`numField` 从 `type=number` 改 `type=text` + `inputmode=numeric`，输入只留整数（7.5→7）、失焦夹 min/max；CSS 全局隐藏 `input[type=number]` 的上下箭头。
  - 滚轮卡住根因：`.eng-target-list` / `.eng-cal-scroll` 上的 `overscroll-behavior: contain` 会在嵌套列表滚到底后吞掉滚轮，弹窗正文滚不动、只能拖滚动条。改回 `auto`，只保留 `.eng-modal-body` 的 `contain`。
  - 第二轮（同日）：字号再抬一档（段标题 17 / 标签 14 / 输入 15 / 说明 13.5 / 类型卡 14+13 / 预览 12.5+14 / 状态徽章 12、面板 12.5），间距再收（正文 gap 8、段内 6、段 padding 10/12、输入高 36）；「拦截对象 / 例外对象」改左右两列（≤900px 回到上下堆叠），第 2 段 326→184px，弹窗正文 2020px。
  - 校验：`npm run build -- --yes` 通过；`flow-engine-dashboard` 140、`flow-engine-many-rules` 5、`flow-content-filter-probe` 29、`flow-blocked-engine` 128、`flow-analytics` 108、`flow-categories` 20、`flow-custom-categories` 8 全绿；另用临时诊断 target 验证真实滚轮链 / 整数输入 / 折叠面板 8/8。


- **旧 v3 锁已全部删除**：`locks` / `lockSnapshot` / `lockAuth` / `LOCK_*` / `assertRuleLocks` / 书签标记 / 锁列表弹窗 / 摩擦垫 / 11 语言 165 个锁键。SW 只留 `purgeRemovedLockFeature()` 一次性清理。**别加回 `FFLocks` / `lock-modal` / `lock-pad`**。
- **旧规则 UI 已从 `index.html` 删除**：不再有 `#combined-list`、`#add-rule-modal`、`#batch-domains`、`#cat-rule-category`。规则页只放 `#engine-rules-card`。
- **规则页新 UI**：卡片（类型徽章 / 突破档位徽章 / 今日状态行 / 四层摘要 / 状态 / 下一切换 / 解锁次数 / 96 格时间轴）、新建 / 编辑 / 删除 / 开关、当前生效、密码授权、浅色主题。旧 `dashboard.js` 里还有未调用的旧规则函数，别再把 DOM 入口加回来。
- **锁页重做（2026-10-25，第二轮）**：
  - 锁定页副标题「按时间拦截网站：时段、例外对象、突破限制、提前解锁」；子 tab 改名「锁定规则 / 网站分类 / 页面微调」。
  - 去掉 `#engine-rules-card` 的外层大卡片，改成与数据分析 / 设置一致的平铺卡片：工具栏、每条规则、当前生效各是一张卡。
  - 每条规则卡按四层展开：对象 / 时间 / 强度 / 动作 / 解锁，右侧显示「下一切换」；时间轴放行段由绿色改成主题蓝，24h 条不再抢眼。`.eng-rule-summary` 仍保留在 DOM 里（测试点它），但视觉上隐藏，避免和四层摘要重复。
  - 编辑弹窗顶部加「规则预览」，随输入实时更新对象 / 时间 / 强度 / 动作 / 解锁；判断方式切换后立即反映。弹窗补实心底 + 边框 + 阴影，不再透出背后的页面。
  - 主页面上的「试一下」调试框移到「验证」按钮打开的弹窗里（`#engine-test-modal`），保持页面干净；验证逻辑不变（只模拟、不扣次数、不含全局豁免）。
  - 整张规则卡可点开编辑（按钮 / 开关 / 输入除外）；时间轴与摘要不再是纯摆设。
  - 编辑弹窗按 1 基本信息 / 2 拦什么 / 3 什么时候 / 4 怎么提前解锁 / 5 突破限制（含倒计时）分 5 段；判断方式加白话提示；PERIODIC 隐藏无意义的「其他时间」，WHITELIST 直接隐藏并固定返回拦截。
  - 设置页移除「网站 / 提交反馈 / 评价 5 星」三个 `aria-disabled` 假按钮；保留 GitHub / 帮助翻译 / 更新日志。
  - 验证：真扩展（Chrome for Testing headless + `--load-extension`）点验建规则 / 点卡 / 验证弹窗 / 子 tab / 设置，1366×900 截图核对，0 JS 错误；规则页冒烟 68 项。
- **数据分析页**：四档共用 `#az-hero` + 构成条 + 趋势 + 热力图 / 网站榜；天/周/月/年左图右榜、整页不滚；没有环图 / 24h 条 / 双色比例条 / 洞察行 / 自定义范围 / 展开按钮。新增通栏「突破限制」卡（`#az-ov-*`：总次数 / 今日 / 原因排行 / 最近记录，卡内滚，固定高 114）。
- **网站分类：完全自定义（2026-10-24）**：
  - 5 个默认分类只是起点，不是上限。`constants.js` 的 `CAT_ORDER` 是动态注册表：默认分类 + `customCategories` 里的自定义分类（key 形如 `cat_<base36>`），未分类永远排最后。`CAT_COLORS` / `CAT_LABELS` / `CAT_BUCKETS` 都由它派生；`allCats()` 必须读 `CAT_ORDER`，别再返回固定 5 个。
  - 每个分类有 `bucket`：`focus` / `distraction` / `neutral`。默认 productivity/learning = focus，distraction = distraction，communication/uncategorized = neutral。**大数卡、热力图、连续记录、周目标都按 bucket 算**：focus = 所有 focus 分类，distraction = 所有 distraction 分类；`goalCats` 设置已不再参与计算。
  - 分类页新增「新建分类」按钮，编辑弹窗支持改名 / 改色 / 改类型；自定义分类可删除。删除时当前 `siteCategories` 里的该分类站点改回 uncategorized，`categoryRules` 里的对应规则一并删除；历史统计读取时把已删除分类归到 uncategorized，不会丢总时长。默认分类不能删，只能 reset。
  - 统计层：`recalculateRangeStats()` 清空所有数字分类键后按当前 `siteCategories` 重算；`azCompute()` / `azEntryFocus()` / `azEntryDistraction()` / `azEntryTotal()` 都按 `azCats()` + bucket；服务端 `sumEntryCategories()` / `catsByBucket()` 同一口径。弹窗环图、网站榜、类别选择器都从 `CAT_ORDER` 动态渲染。
  - i18n 新增 `addCategory` / `newCategoryName` / `categoryType*` / `categoryTypeDesc` / `deleteCategory*` / `categoryAdded` / `categoryDeleted`（11 种语言，键数 833 → 844）；自定义分类名称直接存用户输入，不走翻译。**带参数的 message 必须写 `$label$` 这类命名占位符，不能写 `$1$`**（Chrome 加载 / 打包会报 `Variable $1$ used but not defined`，表现就是扩展无法加载 / 无法重新加载）。
  - 颜色体系保留：`DEFAULT_CAT_COLORS` / `CAT_COLOR_PRESETS` 仍是唯一色板来源；界面无 emoji。
  - 校验：`node tools/test-categories.js` 22 项；分类页冒烟 20 项；自定义分类分析页冒烟 8 项；`flow-analytics` 83、`flow-analytics-scenarios` 127 全过；`npm run build -- --yes`（844 keys / 0 missing）；另用 `chrome --pack-extension=<临时副本>` 验证 Chrome 能真正打包（exit 0）。导出 / 导入 JSON 现在也包含 `customCategories`。
- **网站分类旧颜色改造**：只靠颜色区分，无 emoji；分类卡可折叠；颜色在 `constants.js` 的 `DEFAULT_CAT_COLORS` / `CAT_COLOR_PRESETS`。
- **无痕追踪**：`manifest.incognito = spanning`；`settings.trackIncognito` 默认 false；内容脚本 + SW 双闸门；只关计时，不关拦截。
- **导航只剩** 数据分析 / 锁定 / 设置。隐私模式、旧番茄钟计时器、迁移导入、危险区域等已删（锁定页的「番茄钟」是新的按 x/y 墙钟锁定，不是旧计时器）。
- **拦截页是反摩擦设计**：logo + 一句格言 + 策略 + 突破卡（open 直接开 / reason 填原因 / locked 不允许）+ 关闭按钮；不加上游外链 / 建议 / 设置入口。
- **锁定机制修复（2026-10-24 晚）**：
  - 解锁次数跨天归零（`unlockInfo` / `summarizeUnlockBudget` / SW handleUnlock），冷却仍可跨天；只有时间层 BLOCK 才允许解锁（`NOT_LOCKED`）；`TIME_ANOMALY` 拒绝解锁、不扣次数、不显示解锁入口。
  - 多规则自然解锁取「最后一条解除」；任一规则不会自动解除 → `naturalUnlockAt=null`；拦截页按每条规则显示解锁剩余次数。
  - 心跳只处理真正的 BLOCK，不再每分钟把 ALLOW+倒计时/原因的标签页拉回动作页；主动打开写入的 bypass 只对 ALLOW / NORMAL_BLOCK 生效；规则变更清空 bypass。
  - 引擎补全局豁免：SSO 登录域名 + `settings.freeTimeHours` 对所有规则放行；历史 `allowList` 现在豁免所有 BLOCK，`TIME_ANOMALY` 除外。
  - 时钟基线 `engineClock.lastWall` 落盘并在 `loadContext` 前恢复，SW 重启后回拨 > 2 分钟仍判 `TIME_ANOMALY`。
  - 旧规则迁移：`activeDays` 0（周日）→ ISO 7；`paused` → `enabled=false`；过期 `expiresAt` → `enabled=false`；旧「永久拦截」保持不可跳过（旧页本来没有跳过按钮）。
  - 规则页：时间模型切换不再污染默认状态；编辑不会凭空加时间窗 / 长休息；`longBreakEvery=0` + 长休息>0 会校验；30s 自动刷新卡片；当前生效行可点开规则；SW 的 statuses / grants / anomaly 用于卡片与面板；密码验证通过后展示影响摘要并二次确认；保存不再双刷。
  - 拦截页：冷却按秒走字且不重建输入框；倒计时结束 `ENGINE_OPEN` 失败有重试；动作页 `countdownScope` 可在表单选「拦截时 / 放行前 / 两者」；突破档位 locked 选了「拦截时」且倒计时 >0 时保存自动改「两者」（否则永远不执行）。
  - 拦截页轮询发现突破档位变化（open / reason / locked / 出现时间异常）会整页重渲染，标题、突破卡、解锁入口不再停在旧决策。
  - 提前解锁：摘要「下一切换」= grant 到期，不再误写成「07:00 起拦截」；多规则整页自然解锁 = 所有 BLOCK 规则都解除，任一永不解除则 `null`。
  - 弹窗：识别 v2 规则；当前站被 v2 规则管理时不再显示旧「解除阻止」（会绕过 locked 规则密码），改为「打开锁定页」。
  - 例外对象：`C:/Docs/*` 这类大写盘符路径正确识别为 file，不再误存成 domain；最近事件的状态词（success/OPENED/…）显示中文。
- **本机运行目录不自动同步**：构建后要手动把 `dist/chrome` 复制到 `...\Project\Using\Flow-Chrome-Extension`。
- **锁定规则重构 · 阶段 2（2026-10-25）：5 类锁定 + 周历 + 限时**：
  - 新字段 `lockType` 与 `pomodoro` / `gate` / `schedule` / `timed` / `limit` 五组配置；`lockType` 空时旧行为不变；旧规则不改类型不迁移。
  - 时间层按类型分派：POMODORO 墙钟 x/y（毫秒边界 + nextChange/naturalUnlock）、GATE 恒 BLOCK、LIMIT 读运行态锁到次日 00:00、TIMED 段 + 手动锁覆盖、SCHEDULE 复用段；`sampleRuleState` 对 POMODORO/GATE/LIMIT 退回 `evaluateTimeLayer`。
  - 合成：纯 GATE 页面 `blockPage.gate={seconds,showDigits,endsAt,ruleIds}`（多规则取 max、opens 从运行态取、`seconds=base+inc*(opens-1)`）；混合 gate+真锁 → gate=null；gate 页无突破 / 解锁卡。
  - 拦截页 `#engine-gate-card`：显示数字或「请稍候…」+进度，到点出「继续」；`ENGINE_OPEN` 未到点返回 `gateNotFinished`。
  - 规则页：锁定类型下拉 + 5 套面板；计划锁定的 7×24 周历支持拖选（跨多天合并 `days`、向上拖跨午夜自动拆两段、单击删段）；TIMED 卡有「立即锁定」；GATE/LIMIT 无时间轴（`hasTimeline:false`）。
  - 弹窗 UI 重做（2026-10-26）：锁定类型改 5 张可视卡（原生 select 的下拉在暗色页会半透明叠字，已删）；弹窗 `min(1120px,96vw)` / `max-height:min(92vh,920px)`、段号 1–5、字号加大、页脚常驻；第 2 段改「拦截对象 / 白名单」两组列表（头像 + 类型徽章 + 增删，新建预填「本地文件」白名单，可删；文件/URL 在同一输入解析）；周历改 7×24 小时行 + 15 分钟拖动精度、色块可点删；突破三档改卡片、倒计时时机改 pill。
  - 规则卡「今天会怎样」状态行：LIMIT「今日已用 X / Y 分钟（超出锁到次日 00:00）」、GATE「今天已打开 N 次；下次等 M 秒」、TIMED「每天 HH:MM 锁 N 分钟（可立即锁定）+ 已锁定到」、POMODORO「每 N 分钟可用 M 分钟 + 下一切换」，SCHEDULE / 旧规则「今天：状态 · 下一切换」。**「最近事件」板块整块删除**（engineLog 仍写，UI 不再请求 / 展示）。
  - 修复（2026-10-26）：`file:*` 例外在 target 没有文件信息时退回域名匹配，等于把默认「本地文件白名单」变成「所有网站放行」，5 类锁定全线失效（定时锁定「没用」的根因）。现在只有目标确实是文件才比路径：接受 `file` 字段、`file://` URL、`kind=file` 的 `value`。
  - 校验：11 个 node 测试全绿（217 / 245 / 247 / 156 / 276 / 63 / 255 / 93 / 84 / 87 / 22）、build 通过、5 条冒烟 127 / 128 / 108 / 20 / 8 全绿；`RULE_ENGINE_VERSION=2.0`。
- **锁定规则重构 · 阶段 1（2026-10-25）：删强制锁定，改突破三档**：
  - 彻底删除 `RULE_ENFORCEMENT` / `enforcement` / `ENFORCED_BLOCK` / `actionConfig.skipNormalBlock` / `applyUserSkip` / `ENGINE_SKIP` / `engine-skip-card` / 11 语言锁页「强制锁定」文案。**别再加回来**。
  - 新字段 `rule.overrideConfig = { mode: "open" | "reason" | "locked", reasonMinChars }`；locked = 拦截页没有突破按钮 + 改设置要密码（任意内容变化都要 `ENGINE_RULE_AUTH` token）；新建 / 改成 locked 必须已有密码 hash。
  - 判定只剩 `ALLOW` / `NORMAL_BLOCK` / `TIME_ANOMALY`；`applyOverride` 取代 `applyUserSkip`；突破写 `engineLog.override_result` + `engineOverrides`；终态 `OPENED_AFTER_OVERRIDE`；方案 / 字段以 `docs/lock-redesign-phase1.md` 为准。
  - 拦截页 `#engine-override-card`（open / reason / 不允许）；规则弹窗第 5 段「突破限制」三 radio；数据分析页「突破限制」卡读 `ENGINE_OVERRIDE_STATS` 显示次数 / 原因排行 / 最近记录。
  - 旧数据迁移：ENFORCED / skip.allowed=false → locked，requireReason → reason；写回新形状并删旧键，幂等。
  - 校验：11 个 node 测试全绿（112 / 176 / 224 / 118 / 219 / 54 / 151 / 67 / 84 / 87 / 22）、`npm run build -- --yes` 通过、三条冒烟 85 / 88 / 108 全绿。
  - 阶段 2 已完成：5 类锁定（番茄钟 / 倒计时闸门 / 计划锁定周历 / 锁定倒计时 / 限定时间），见上面「锁定规则重构 · 阶段 2」。
- **弹窗当前站点工具条重做（2026-11-01）**：
  - 根因：`.bp-sm` / `.bs-sm` / `.bs-danger-sm` 只写了 padding / 字号，没带基样式；弹窗里又有大量 `<button class="bs-sm">` 只挂小号类、不挂 `.bs`，于是退回浏览器默认的浅灰白底按钮，暗色页里像半成品。现在 global.css 里 `.bp,.bp-sm` / `.bs,.bs-sm` / `.bs-danger,.bs-danger-sm` 各自成组带完整基样式，**以后别再把基样式只写在 `.bs` 上**。
  - 布局：`#current-site-action` 从站点名右侧的窄槽改成整行（`flex:1 0 100%`），主按钮「拦截此站点」在左、5 个图标 chip 在右，一行放得下、不再挤成两行乱换行；站点名改成 flex:1 省略号。
  - 图标：emoji ⏱⏰⏳⌛⋯ 全换成 `icons.js` 的 SVG（clock / calendar / timer / hourglass / more，新增 hourglass、more 两个），chip 用 `.qb-chip`（30×30、bg3 底、1px 边框、hover 变色、展开时 accent 高亮 + `aria-expanded`）；下拉菜单改成贴着被点的 chip 展开，不再死钉在卡片 48px 处。
  - 文案：zh_CN / zh_HK / zh_TW 的 `blockSite`（原「块站点 / 區塊站點」）改成「拦截此站点 / 攔截此站點」，`unblock` 改成「解除拦截 / 解除攔截」。
  - 校验：`flow-popup-audit` 6/6、新增 `flow-popup-chips` 点验（单行、无白底按钮、菜单可开、浅色主题），build 通过，node 测试全绿。
  - 布局固定一屏（2026-11-01 第二轮）：弹窗改成 `html,body{height:600px;overflow:hidden}` + `body{display:flex;flex-direction:column}`，页头 / tab / 当前站点卡 / 环图 / 目标卡都 `flex:0 0 auto`，`#dynamic-list` 改 `flex:1 1 auto;min-height:0;overflow-y:auto`（去掉原来的 `max-height:260px`）。**整页不再出现最右侧滚动条，只有网站列表内部滚**；列表头 `.list-hdr` 改 sticky（`background:var(--bg)`），滚到底时最后一行完整可见。`flow-popup-chips` 加断言：外层无滚动条、列表可滚到底、最后一行不裁切。
  - 删掉列表底部的 GitHub 外链块（2026-11-01 第三轮）：`#feedback-overlay` / `#feedback-close-btn` / 关闭后才露「显示所有站点」的联动全部删除，`#show-all-btn` 改成列表里直接可见（`t_('showAllSites', [count])`）。`flow-popup-chips` 断言：无 `#feedback-overlay`、显示全部按钮可见且带站点数（8/8）。
- **内容屏蔽成为第 6 类锁定（2026-11-07）**：内容屏蔽不再是「锁定规则」面板里的全局卡片，改成 `lockType=CONTENT` 的普通规则 —— 新建规则选「内容屏蔽」，和倒计时 / 计划锁定等平行，用规则自己的对象层指定管哪些网站。
  - **数据形状**：`rule.content = { keywords: [], scrollFriction: { enabled, screens } }`；`segments=[]`、`timeModel=BLACKLIST`、`defaultState=ALLOW`；不生成拦截页、不参与时间层 / 解锁 / 突破。`normalizeContentConfig` 在 `rule-model.js`（关键词小写 / ≥2 字 / 去重 / 上限 200，屏数 1–50）。
  - **合成**：`src/lib/rule-content.js` 的 `computeContentPlan(rules, target)` 叠加取严格 —— 关键词并集、任一开摩擦即开、屏数取最小；`rule-compose.js` 的 `evaluateOpenRequest` 明确过滤 CONTENT，导航判定与拦截页都不看它。`rule-time.js` 对 CONTENT 恒返回 `INACTIVE / CONTENT_ONLY`。
  - **实测无效的根因（2026-11-07 晚）**：计划消息原来叫 `ENGINE_CONTENT_PLAN`，而 SW 的 `handle()` 会先把**所有** `ENGINE_*` 交给 `engine-runtime.handleMessage`；不认识的类型直接返回 `{ok:false,error:"unknown"}`，永远到不了 SW 的 switch → 内容脚本拿不到计划，页面什么都不做。现在改名 `CONTENT_PLAN_GET`（非 `ENGINE_` 前缀），并加了静态回归断言。另外去掉了内容脚本对全局 `allowList` / `neverTrackDomains` 的豁免（那是拦截 / 计时的白名单，不该静默关掉内容屏蔽；站点范围只看 CONTENT 规则自己的对象层）。计划拉取失败会短退避重试 5 次，并在页面 console 打 `[FF][content]` 调试日志。
  - **内容脚本**：`content/content-filter.js` 不再读全局 `contentBlock`，改成问 SW：`CONTENT_PLAN_GET { host }` → 计划（**不要用 `ENGINE_` 前缀**：`handle()` 会把所有 `ENGINE_*` 先交给 `engine-runtime.handleMessage`，不认识的直接返回 `unknown`，永远到不了 SW 的 switch）；`blockRules` 变化即时重算（400ms 防抖），每 60s 兜底再拉一次。关键词隐藏（TreeWalker / 卡片高度与文字量限制 / open shadow root）与滚动夹住逻辑沿用 2026-11-02 版，`scrollFriction.screens` 由计划下发。
  - **规则编辑器**：第 1 段类型卡 6 张（新增「内容屏蔽」）；选中后显示 `#eng-panel-content`（关键词框 `#eng-f-content-keywords`、滚动摩擦 `#eng-f-content-scroll`、屏数 `#eng-f-content-screens`、清零今日用量 `#eng-clear-friction`），并整段隐藏第 3（时间）/ 4（解锁）/ 5（突破）段；保存时至少要有 1 个关键词或开摩擦。卡片徽章「内容屏蔽 · 无需突破」，摘要「隐藏 N 组关键词卡片 · 滚 N 屏停住」，今日行「内容屏蔽生效中」，不画时间轴、没有「立即锁定」。
  - **旧数据迁移**：SW 启动一次性把旧全局 `contentBlock` 迁成一条 CONTENT 规则（`migrateContentBlockToRule`，标记 `contentBlockMigratedV1`；all → 目标 `*.*`，list → 各域名），迁完删掉旧键。全局卡片 / `content-scope` / `btn-save-content` / `#content-save-hint` 全部删除，**别加回全局 contentBlock UI**。
  - **滚动语义（2026-11-08：每次上限 + 当天总量 + 次数 + 强制拦截）**：规则里三个数 —— `screens`（每次加载可自由滚动前 X 屏）、`dailyScreens`（当天该站总屏数，0 = 不限，缺省 = 5 × screens）、`dailyLoads`（当天最多打开几次，0 = 不限，缺省 0）。本次加载可滚 = `min(screens, dailyScreens - 今天已滚)`。
  - **屏数按整数记账**：本页滚进第 N 屏就算 N（`ceil(loadMaxDepth)`），`screens=1` 时每次加载固定 +1，避免 4.9 那种欠账。`contentFrictionUsage = { host: { date, screens, loads } }` 记当天已滚屏数 / 加载次数，滚动时按整屏节流写、`visibilitychange` / `pagehide` flush，14 天清理。
  - **耗尽 → 强制拦截**：当天屏数或次数用完，本次加载直接拦 —— 内容脚本发 `CONTENT_LIMIT_BLOCK`（**不能带 `ENGINE_` 前缀**），SW 用 `tabs.update` 跳 `blocked/index.html?r=friction&d=...`；SW 不可用 / 失败时退化成页面内全屏拦截层 `#ff-content-blocked`（无关闭按钮）。不再只是顶部小提示。
  - 多规则合成：`screens` / `dailyScreens` / `dailyLoads` 都只对 >0 取最小（0 不能放宽别人的封顶）。
  - **防闪烁（2026-11-08 第二轮）**：到上限前提前拦输入 —— `wheel`（capture, passive:false）/ `touchmove`（向下）/ `PageDown` 等按键在到点时 `preventDefault`；到点后把允许位置**锁成像素值**（`lockedPx` / `docLockedPx`，只在越界 >2px 时拉回），不再按屏幕比例反复 `setScrollTop`；位置用 `scrollTop` 直接赋值（绕开 CSS `scroll-behavior:smooth` 动画）；窗口 `resize` 时解锁重算；`overscroll-behavior: contain` 防滚动链。提示数字用 `Math.round(n*10)/10` 格式化，不再出现 `4.913959654921785` 这种长小数。往上看始终放行。
  - **刷新的取舍**：刷新后从顶部重新算「本次前 X 屏」，但当天总量（`dailyScreens`）继续累计；总量没耗尽前刷新仍能看前 X 屏，耗尽后停在顶部。两者叠加，既有自由滚动又防无限刷新。
  - 校验：新增 `node tools/test-rule-content.js`（42）；`test-rule-model` 239、`test-rule-time` 250、`test-rule-compose` 173、`test-rule-summary` 291；`flow-engine-dashboard` 140（6 类卡、内容屏蔽面板 / 隐藏段 / 保存落库 / 卡片文案）；`flow-content-filter-probe` 30（CONTENT 计划驱动 / 多规则取严格 / 刷新后前 X 屏自由滚动 / 当天总量封顶 / 到点拦滚轮不闪 / 规则即时生效）。旧 `flow-content-tools-save.mjs` 已删。

## DSH 工具箱

在 `C:\Users\Programmer Zha\.dsh\tools\` 下跑。`ui-smoke` target 是项目相关文件；改规则页 / 拦截页 / 数据分析页后跑上面三条。旧 `targets/flow-lock.mjs` 已失效，别再用。

## 已知边界

- 规则编辑器暴露 6 类锁定（番茄钟 / 倒计时 / 计划锁定周历 / 锁定倒计时 / 限定时间 / 内容屏蔽）与突破三档；内容屏蔽没有时间层（启用即全天生效）、没有解锁 / 突破；`once` / `dates` / `effectiveFrom/To` 引擎支持但无表单。
- 新引擎 UI 文案目前走中文兜底；语言包还没补 `engine*` 键。
- 管理员豁免只有协议位，UI 未开放 token。
- 直接改 devtools 里的 `blockRules` 没有存储层快照回写；UI / 消息路径有密码守卫。
- 旧复杂规则（timeLimit / sessionLimit / cooldown / hopGuard）迁移后只保留时间窗 / 对象 / 默认状态；配额 / 冷却字段不再由新引擎执行。
- 旧规则迁移后统一 `overrideConfig.mode=locked`（旧拦截页没有跳过按钮）；新建规则默认 `open`（可突破）。迁移来的 locked 大多没有密码 hash → 允许直接编辑 / 删除 / 关闭（防锁死，console.warn）。
- 引擎 UI 的 30s 自动刷新只覆盖卡片 / 面板；系统时间异常以 SW 判定为准，页面停留在旧快照时最多晚 30s 更新。
- 限时计数只来自 `TRACKING_HEARTBEAT`（约 10 秒一次）：关标签瞬间的最后一段最多少 10–15 秒；`noteUsage` 是 fire-and-forget，SW 被回收时可能丢尾段。
- 闸门页没有突破卡 / 提前解锁卡；等待中回拨系统时间会让等待变长（`endsAt` 不回锚）。
- 锁定页「最近事件」卡已删除（2026-10-26）；`engineLog` 仍写入（最多 500 条）但 UI 不再请求 / 展示，突破原因看数据分析页「突破限制」卡。
- 非必跑旧 ui-smoke target（`flow-engine-audit` / `flow-engine-create-variants` / `flow-engine-edit-variants` 等）仍按阶段 1 的「判断方式」DOM 写，未跟着更新。
- 旧 `categoryRules`（分类级规则，UI 已删）仍按老路径生成 DNR；同一 host 同时命中 v2 规则时 DNR 可能先拦（属遗留数据，清理该键即可）。
