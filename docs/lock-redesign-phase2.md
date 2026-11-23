# 锁定规则重构 · 阶段 2 规格（冻结）

在阶段 1（突破限制三档 + 原因统计）之上，把「判断方式」改成 5 类锁定。字段名以本文件为准，三个工作流不得改名。冲突时以「源码 + 本文件」为准；本文件没写清的细节先问 Lead。

## 0. 已确认的产品决策

1. **番茄钟 POMODORO**：每 `periodMins` 分钟里，前 `allowMins` 分钟放行，其余拦截；墙钟周期，每天从 `startAt`（默认 00:00）起循环；`1 ≤ allowMins < periodMins`。
2. **倒计时闸门 GATE**：每次打开命中站点，先等 `seconds` 秒才出现「继续」；第 n 次打开（当天）等待 `seconds + incrementSeconds*(n-1)`；`showDigits=false` 时不显示数字只显示等待；每天 00:00 归零。
3. **计划锁定 SCHEDULE**：周历 7×24 拖选时段，可多段、可跨天；方向 `lock`（选中时段拦截，其余放行）或 `allow`（选中时段放行，其余拦截）。
4. **锁定倒计时 TIMED**：两者都要：① 每天固定时刻自动锁 `durationMins`（可配星期）；② 规则卡「立即锁定」按钮，点一次从现在锁 `durationMins`（一次性）。
5. **限定时间 LIMIT**：每天累计使用 `dailyMins` 分钟（网站在前台可见时累计），用完后锁到次日 00:00；**没有 M 参数**。
6. 5 类都沿用阶段 1 的 `overrideConfig` 三档。例外：GATE 不显示「突破限制」卡、不显示「提前解锁」卡（等够时间本来就放行）；其余 4 类正常。

## 1. 数据模型

```js
rule.lockType = "" | "POMODORO" | "GATE" | "SCHEDULE" | "TIMED" | "LIMIT"
rule.pomodoro = { periodMins: 5..1440, allowMins: 1..periodMins-1, startAt: "HH:MM" }
rule.gate = { seconds: 1..3600, incrementSeconds: 0..600, showDigits: true }
rule.schedule = { direction: "lock" | "allow" }
rule.timed = { scheduled: true, startAt: "HH:MM", durationMins: 1..1440, days: null | [1..7] }
rule.limit = { dailyMins: 1..1440 }
```

- `lockType` 缺省（`""`）= 阶段 1 的旧行为（按 `timeModel` + `segments` 判定），旧规则必须继续可用。
- `SCHEDULE` 归一化时把 `timeModel` 设为 `WHITELIST`（direction=allow）或 `BLACKLIST`（lock），`segments` 沿用 daily 窗口：lock → 窗口 state=BLOCK、defaultState=ALLOW；allow → 窗口 state=ALLOW、defaultState=BLOCK。
- `TIMED` 归一化：`scheduled=true` 时由 `timed` 生成一条 daily 段 `[startAt, startAt+durationMins)`（跨天由段语义处理），窗口 state=BLOCK，defaultState=ALLOW，`timeModel=BLACKLIST`。`scheduled=false` 时 segments 为空。
- `POMODORO` / `GATE` / `LIMIT` 归一化后 `segments=[]`；`timeModel` 分别记 `PERIODIC` / `BLACKLIST` / `BLACKLIST`（只为兼容展示，判定按 lockType 走）。
- `lockType` 显式合法时优先；显式 POMODORO 会**替换**掉旧 periodic segments（旧周期规则迁移 = 用户重新选类型时）。
- `_configErrors` 增加：`BAD_POMODORO`（allowMins ≥ periodMins）、`BAD_GATE`（seconds<1）、`BAD_LIMIT`（dailyMins<1）、`BAD_TIMED`（durationMins<1）。

## 2. 时间层（rule-time.js）

`evaluateTimeLayer` 在 effective / anomaly 检查之后，按 `lockType` 分派；`lockType===""` 走现有逻辑，一行不改。

### 2.1 POMODORO

```
anchor = hhmmToMins(startAt)  // 默认 0
minsNow = local hour*60+minute
elapsed = ((minsNow - anchor) % 1440 + 1440) % 1440
pos = elapsed % periodMins
state = pos < allowMins ? ALLOW : BLOCK，reason = "SEGMENT"
```
- 秒级精度：用 `now` 的秒数把边界算到毫秒；`nextChangeAt` = 下一个 pos==0 或 pos==allowMins 的时刻；BLOCK 时 `naturalUnlockAt` = 下一个 pos==0 的时刻。
- 跨天、DST 都按本地墙钟分钟算；`scanTransitions` 不用于 POMODORO（直接给 nextChangeAt）。

### 2.2 GATE

- 始终 `state=BLOCK`，`reason="GATE"`，`nextChangeAt=null`，`naturalUnlockAt=null`。
- 等待秒数不在时间层算；由 compose 读运行态（见 §3）。

### 2.3 LIMIT

- 运行态来自 `clock.runtime("limit_" + rule.id)`：`{ date: "YYYY-MM-DD", secs: number }`。
- `date === 今天` 且 `secs >= dailyMins*60` → `BLOCK`，`reason="LIMIT"`，`naturalUnlockAt = 次日 00:00 的时间戳`，`nextChangeAt` 同值。
- 否则 `ALLOW`，`reason="UNDER_LIMIT"`，`nextChangeAt=null`。
- 没有运行态时视为 0 秒。

### 2.4 TIMED

- 先按现有 `evalCore(rule, now, tz, clock)` 判 scheduled 段。
- 再看 `clock.runtime("timed_" + rule.id)`：若 `until > now` → 强制 `BLOCK`，`reason="MANUAL_LOCK"`，`naturalUnlockAt=until`，`nextChangeAt=until`（覆盖段结果）。
- 否则沿用段结果（含 `naturalUnlockAt` 的段扫描）。

### 2.5 SCHEDULE

- 完全复用现有段判定（`evalCore` / `scanTransitions`），不做新逻辑。

### 2.6 其它

- `canEverLeaveBlock`：GATE / LIMIT 视为「不会自动解除」（GATE 永远拦；LIMIT 的解除靠 next midnight，已直接给 naturalUnlockAt）。POMODORO 有 ALLOW 段，可解除。
- `computeNextChange` 同步支持新类型。

## 3. 合成（rule-compose.js）

- detail 增加 `lockType`。
- 闸门：所有命中 BLOCK 的规则都是 `lockType==="GATE"` 时，页面 `gate` =
  ```js
  { seconds: number, showDigits: boolean, endsAt: number /* now + seconds*1000 */ }
  ```
  `seconds = max(base + inc*(opens-1), base)`，其中 `base/inc/showDigits` 取规则配置，`opens` 取 `clock.runtime("gate_"+ruleId)` 的当天次数（缺省 1）。多规则取 `max(seconds)`；`showDigits` 任一 false → false。
  - 混合 gate + 非 gate 的 BLOCK → `gate=null`（真实锁定优先，闸门忽略）。
  - `blockPage.gate = null | {seconds,showDigits,endsAt,ruleIds}`；`overrideAllowed` 在 gate 页面为 false（拦截页不显示突破卡）。
- LIMIT 命中的 `naturalUnlockAt` 走时间层给值；多规则仍取最晚。
- 其余不变（决策仍是 ALLOW / NORMAL_BLOCK / TIME_ANOMALY）。

## 4. 运行时（engine-runtime.js + service-worker.js）

### 4.1 运行态存储（local）

```js
engineLimitUsage = { [ruleId]: { date: "YYYY-MM-DD", secs: number } }
engineGateOpens  = { [ruleId]: { date: "YYYY-MM-DD", count: number } }
engineTimedLocks = { [ruleId]: { until: number, startedAt: number } }
```

- 三者每天按本地日重置（读时 date 不符即归零）。
- `engine-runtime` 增加模块级 `_runtime` 缓存，`loadContext()` 里一起读取；`clock().runtime` 按 key 返回：
  - `"limit_"+ruleId` → `{date,secs}`
  - `"gate_"+ruleId` → `{date,count}`
  - `"timed_"+ruleId` → `{until}`
- `FFEngine.noteUsage(domain, secs)`：SW `TRACKING_HEARTBEAT` 结算成功后调用（`domain` 是结算的域名，`secs` 是本次增量）。
  - 遍历 v2 规则里 `lockType==="LIMIT"` 且 `enabled` 且 `ruleAppliesToTarget(rule,{kind:"domain",value:domain})` 的规则，给 `engineLimitUsage[ruleId].secs += secs`（date 不符先归零）。
  - 累计后若某条规则刚好越过 `dailyMins*60`，调 `enforceOpenTabs()` 把已开着的标签页拉去拦截页；写 `engineLog {type:"limit_reached", ruleId, ruleName, secs}`（同一天只记一次，用 `engineLimitUsage[ruleId].notifiedDate` 防重）。
  - 心跳 10 秒一次，`secs ≤ 15`，不得阻塞返回（fire-and-forget + catch）。
- SW 心跳 hook 写在 `case "TRACKING_HEARTBEAT"` 的 `safeFlush` 之后，只传 `domainStr` 与 `flushSecs`；不可以在无痕被挡时计数。

### 4.2 GATE 计数

- `handleNavigation` 首次判定命中 gate 页面时：对每个 gate 规则 `engineGateOpens[ruleId]` 当天 count+1（date 不符归零），然后重新判定一次（或按新 opens 重算 seconds），再存 view 跳拦截页。
- `enforceOpenTabs()` 不处理 gate 页面（避免每分钟刷 count / 把标签页反复拉走）；gate 只由真实导航触发。
- `ENGINE_OPEN`：`view.gate` 存在时要求 `now() >= view.gate.endsAt`，否则 `{ok:false,error:"gateNotFinished"}`；之后正常打开（写 bypass 60 秒）。
- 拦截页动作：闸门页面倒计时从 0 走到 `endsAt`，到点显示「继续」→ `ENGINE_OPEN`。

### 4.3 立即锁定

- 新协议 `ENGINE_LOCK_NOW`：`{ ruleId }` → 规则必须 `lockType==="TIMED"` 且启用 → 写 `engineTimedLocks[ruleId] = {until: now + durationMins*60000, startedAt: now}` → `enforceOpenTabs()` → `{ok:true, until}`。无需密码（加严）。找不到 / 类型不对 → `{ok:false,error:"notTimed"|"notFound"}`。
- 写 `engineLog {type:"manual_lock", ruleId, ruleName, until}`。

### 4.4 规则列表 / 视图

- `engineRulesList` 返回增加 `runtime: { [ruleId]: { limitSecs, limitDate, gateOpens, gateDate, timedUntil } }`（dashboard 验证弹窗 / 卡片显示用）。
- view 增加 `gate` 字段；`engineDecisionView` 透传 `blockPage.gate`。
- `ENGINE_PROTOCOL` 增加 `LOCK_NOW: "ENGINE_LOCK_NOW"`。

### 4.5 迁移

- 旧规则（lockType 空）不迁移、不丢字段；UI 编辑时若用户切到某个类型才写新配置。
- WHITELIST → 用户首次编辑时归一化成 SCHEDULE+allow。

## 5. 拦截页（src/blocked）

- `view.gate` 存在：显示 `#engine-gate-card`：
  - 标题「稍等一下」；`showDigits=true`：大号剩余秒数，每秒更新；`false`：「请稍候…」+ 进度条。
  - 到 `endsAt` 显示按钮「继续」(`#engine-gate-continue`) → `ENGINE_OPEN`。
  - 不显示突破卡、解锁卡、动作区；关闭按钮保留。
- `view.gate` 为空：现有逻辑不变。
- 闸门页面标题/策略文案：「打开 {host} 前先等 {n} 秒」。

## 6. 规则页 UI（dashboard）

### 6.1 类型选择

- 第 1 段「判断方式」→「锁定类型」下拉，5 项：番茄钟 / 倒计时 / 计划锁定 / 锁定倒计时 / 限定时间。
- 旧规则（lockType 空）：下拉显示旧判断方式（时段拦截 / 时段放行 / 番茄钟（旧））作为临时项；用户改选任何新类型时，保存会**替换**旧配置，弹确认「切换类型会清除旧的时段/周期设置」。旧规则不改类型时保持旧行为、可保存。
- 类型切换即时切换第 3 段面板与预览。

### 6.2 第 3 段「什么时候」按类型

- 番茄钟：周期分钟、可用分钟、每天起点（time）。
- 倒计时：基础秒、每次 +秒、显示数字 checkbox。
- 计划锁定：方向 radio（锁定选中时段 / 只放行选中时段）+ 周历 + 段列表。
- 锁定倒计时：勾选「每天固定时刻」+ 时刻 + 时长 + 星期；提示「规则卡上可以点『立即锁定』随时开始」。
- 限定时间：每天可用分钟 + 一句说明「用完锁到次日 00:00；只算网站在前台可见的时间」。
- 第 4 段解锁 / 第 5 段突破：GATE 类型整段隐藏；其它类型照旧。

### 6.3 周历（计划锁定）

- 7 列（周一…周日）× 24 小时，15 分钟一格；拖选：按下起点 → 拖到终点 → 松开生成时段；同一时间范围跨多天 → 合成一条 `days=[...]` 段；跨午夜自动拆成两条（23:xx–24:00 + 00:00–xx）。单击已有块删除（二次确认可不加，但要 toast）。
- 已有段以半透明块显示；底部保留段列表（开始/结束/星期/删除），供精确修改。
- 数据仍存 `segments`（daily，含 days），不新建存储格式。

### 6.4 规则卡 / 验证 / 生效面板

- 卡片徽章 = 类型名 + 突破档位；摘要按类型（见下）；TIMED 卡加「立即锁定」按钮（点后调 `ENGINE_LOCK_NOW`，刷新卡片，toast「已锁定到 HH:MM」）。
- 摘要：番茄钟「每 x 分钟可用 y 分钟（起点 HH:MM）」；倒计时「每次打开等 N 秒（每次 +M 秒）」；计划锁定「周历 N 段，锁定/放行选中时段」；锁定倒计时「每天 HH:MM 锁 N 分钟」/「每天固定时刻 + 立即锁定」；限定时间「每天可用 N 分钟，超出锁到次日」。
- 验证弹窗：用 `RULES_LIST.runtime` 构造 clock.runtime，支持 5 类；gate 显示「会先等 N 秒」，limit 显示「今日已用 X / Y 分钟」。
- 最近事件：`limit_reached` / `manual_lock` 显示中文。

## 7. 兼容与验收

- 旧的 3 种判断方式在 lockType 空时行为完全不变；所有阶段 1 的突破 / 统计 / 保护继续绿。
- 新增 node 断言：model（类型归一化 / config 校验）、time（5 类判定 / nextChange / 运行时注入）、compose（gate 页面 / 混合）、summary（类型文案）、engine-runtime（usage 累计 / gate 计数 / 立即锁定 / runtime 返回）。
- UI 冒烟：dashboard（类型切换、番茄钟 / 倒计时 / 限定时间表单、周历拖选、立即锁定按钮、旧规则兼容）、blocked（闸门倒计时 + 继续、showDigits=false）、analytics 回归不变。
- 全部 node 测试 + `npm run build -- --yes` + 5 条 ui-smoke 必须绿；最后 Lead 同步 `dist/chrome` 到本机运行目录。

## 8. 文件所有权

| 工作流 | 写范围 |
| --- | --- |
| engine-core | `src/lib/rule-model.js`、`rule-time.js`、`rule-summary.js`；`tools/test-rule-model.js`、`test-rule-time.js`、`test-rule-summary.js` |
| runtime-gate | `src/lib/engine-runtime.js`、`rule-host.js`、`src/background/service-worker.js`、`src/blocked/**`；`tools/test-engine-runtime.js`、`test-rule-host.js`、`rule-engine-walkthrough.js`；`targets/flow-blocked-engine.mjs` |
| dashboard-types | `src/dashboard/dashboard.js`、`index.html`、`dashboard.css`；`targets/flow-engine-dashboard.mjs`、`flow-analytics.mjs` |
| 文档 | 最后统一由 docs 工作流改契约 |

- 不要互相改文件；不要跑 `npm run build`；不要 commit；`rule-unlock.js` / `rule-compose.js` 由 engine-core 负责（compose 会动 gate 页面）；`rule-unlock.js` 预计不动。
