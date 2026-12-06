# 规则引擎宿主接线协议 v2.1（冻结）

> 契约：`docs/rule-engine-contract.md` v2.1。本文只定义 SW ↔ dashboard ↔ blocked 的消息与视图结构。
> 引擎纯函数在 `src/lib/rule-*.js`；宿主适配在 `src/lib/rule-host.js`；SW 运行时在 `src/lib/engine-runtime.js`。
> 目标：6 类锁定（番茄钟 / 倒计时闸门 / 计划锁定 / 锁定倒计时 / 限定时间 / 内容屏蔽，`lockType` 空 = 阶段 1 旧行为）在真实浏览器里可用。**所有拦截统一由新引擎判定，不再生成 DNR / 不申请 `declarativeNetRequest` 权限**；旧 `blockRules` / `categoryRules` 在 SW 启动时单向迁移为 v2。

## 1. 数据与运行时

| 键 | 位置 | 内容 |
|---|---|---|
| `blockRules` | local | 规则本体；新规则是 v2 字段（含 `overrideConfig`），旧规则保持原样。 |
| `engineGrants` | local | `[{ruleId, method, grantedAt, until, scope, exemptionMins, localDate}]`，只影响本次/本时段，不修改规则。 |
| `engineUnlockUsage` | local | `{[ruleId]: {date:"YYYY-MM-DD", count, lastSuccessAt, attempts}}` |
| `engineLog` | local | 最近 500 条事件；`{ts, type, requestId?, ruleId?, ...}`。 |
| `engineAuth` | session | `{[token]: {ruleId, until}}`，2 分钟；只用于 `locked` 规则变更。 |
| `engineRequests` | session | `{[requestId]: {view, tabId, savedAt}}`，最多 30 条；拦截页读取。 |
| `engineBypass` | local | `[{tabId, url, host, until}]`；普通打开 60 秒，突破后 30 分钟；规则变更清空。 |
| `engineRuleStates` | local | `{[ruleId]: "BLOCK"/"ALLOW"/"INACTIVE"}`，用于自然解锁日志。 |
| `engineClock` | local | `{lastWall}`，跨 SW 启动的时钟基线；`lastWall` 明显回拨即 `TIME_ANOMALY`（fail-closed）。单调时钟基线 `lastMono` 只在内存维护，不持久化。 |
| `engineOverrides` | local | 突破记录数组，最多 1000 条，满了丢最旧；形状见 §2.6。 |
| `engineLimitUsage` | local | `{[ruleId]: {date:"YYYY-MM-DD", secs, notifiedDate?}}`，`lockType=LIMIT` 当日累计秒；按本地日归零，`notifiedDate` 用于 `limit_reached` 当天防重。 |
| `engineGateOpens` | local | `{[ruleId]: {date:"YYYY-MM-DD", count}}`，闸门当日打开次数；按本地日归零。 |
| `engineTimedLocks` | local | `{[ruleId]: {until, startedAt}}`，`lockType=TIMED` 的「立即锁定」到期时刻；不按天归零，过期即失效。 |

## 2. 消息

所有消息走 `chrome.runtime.sendMessage`，返回 `{ok:boolean, ...}`。

### 2.1 打开请求 / 拦截页

| 消息 | 入参 | 返回 |
|---|---|---|
| `ENGINE_REQUEST_GET` | `{id}` | `{ok, view, targetUrl, tabId}`；读 session，必要时重算（grant 过期 / 自然解锁）。 |
| `ENGINE_REQUEST_STATUS` | `{id}` | 同上；拦截页每 15 秒轮询用。 |
| `ENGINE_UNLOCK` | `{id, ruleId, method, password?, mockApproved?}` | `{ok, view?, error?, retryAt?}`；成功写 grant + usage + 日志，返回新 view。 |
| `ENGINE_OVERRIDE` | `{id, reason}` | `{ok, view, actions}`；仅 `NORMAL_BLOCK` 且页面档位非 `locked`、且不是闸门页面时成功；失败 `{ok:false,error:"OVERRIDE_NOT_ALLOWED"}` 或 `{ok:false,error:"reasonTooShort",minChars}`。写 `override_result` + `engineOverrides`。 |
| `ENGINE_OPEN` | `{id, reason?}` | `{ok}`；把当前 tab 导航回目标 URL，写最终记录；不允许时 `{ok:false,error:"blocked"\|"reasonTooShort"}`；闸门页面没到点 `{ok:false,error:"gateNotFinished",retryAt}`。允许条件见下。 |
| `ENGINE_CANCEL` | `{id}` | `{ok}`；写 `CANCELLED`，关闭当前 tab。 |
| `ENGINE_LOCK_NOW` | `{ruleId}` | `{ok, until, ruleId, ruleName, durationMins}`；仅 `lockType="TIMED"` 且启用，不需要密码；失败 `{ok:false,error:"notFound"\|"notTimed"}`。见 §2.5。 |

`view` 结构（`engineDecisionView`）：

```ts
{
  id, requestId,
  decision: "ALLOW" | "NORMAL_BLOCK" | "TIME_ANOMALY",
  now, target: {kind,value,url}, targetUrl,
  mode: "block" | "actions" | "open",
  overrideAllowed, overrideMode: "open"|"reason"|"locked",
  overrideRequireReason, overrideReasonMinChars,
  overrideApplied: boolean,
  overrideReason?: string,          // ENGINE_OVERRIDE 成功后保留
  unlockSuccess?: boolean,          // ENGINE_UNLOCK 成功后置 true
  anomaly: null | {code,expectedAt,actualAt,detectedAt,until?},
  actions: {countdownSeconds, reminder, steps:[{kind:"countdown", seconds}]},
  rules: [{
    ruleId, ruleName, lockType, timeModel, state, reason, segmentId,
    naturalUnlockAt, nextChangeAt, phase,
    override: {mode, reasonMinChars},
    unlock, anomaly, grant
  }],
  blockingRuleIds: string[],
  naturalUnlockAt,
  unlock: {enabled, methods:string[], remainingToday, perRule:[{ruleId,ruleName,unlock}]},
  gate: null | {seconds, showDigits, endsAt, ruleIds:string[],
                passes:Array<{ruleId, mode:"stay"|"once", family}>},  // 纯闸门页面才有，见 §2.5
  log
}
```

- `mode=block`：展示拦截页；`mode=actions`：有倒计时步骤，展示动作页；`mode=open`：突破成功且无后续动作，拦截页可直接 `ENGINE_OPEN`。
- `TIME_ANOMALY`：`overrideAllowed=false`、`overrideMode="locked"`、`naturalUnlockAt=null`、`unlock.enabled=false`；不显示突破入口，也不提供提前解锁入口。
- `overrideAllowed`：页面级 `overrideMode !== "locked"` 且不是时间异常、且不是闸门页面（纯闸门页面固定 `false`）。
- `overrideMode` 是多条命中 BLOCK 规则合并后的档位：任一 `locked` → `locked`；否则任一 `reason` → `reason`；否则 `open`。
- `rules` 是每条命中规则自己的明细；每条有自己的 `override` 档位，不随页面级改变。
- `naturalUnlockAt` 来自 `blockPage`：所有命中 BLOCK 的规则都解除才给时间（取最晚），任一规则不会自动解除则为 `null`。
- `gate` 来自 `blockPage.gate`：只在「所有命中 BLOCK 的规则都是 `lockType="GATE"`」时非空（多规则取最大等待秒数、`showDigits` 任一 false → false、`ruleIds` 列出全部）；混合 `GATE` + 非 `GATE` 或时间异常时为 `null`。`endsAt` 是首次判定时锚定的绝对时刻，轮询 / 重算不会往后推（命中规则集变了才重算）。`passes` 是等满之后要写的免计时状态：`stay` 写会话（当前站点家族），`once` 写当天标记；`reopen="every"`（缺省）没有 pass。
- `lockType` 为空串 = 阶段 1 旧规则；6 类锁定取 `"POMODORO"` / `"GATE"` / `"SCHEDULE"` / `"TIMED"` / `"LIMIT"` / `"CONTENT"`。CONTENT 不产生拦截页 / 时间层参与，只走 `CONTENT_PLAN_GET`。
- `actions` 只含倒计时 / 提醒；页面级 `locked` 时 `steps=[]`。
- `ENGINE_OVERRIDE` 成功后返回的 view 带 `overrideApplied=true`，并保留 `overrideReason`；有动作步骤时 `mode="actions"`，否则 `mode="open"`。

`ENGINE_OPEN` 允许条件：

1. `decision === "ALLOW"`；或
2. `decision === "NORMAL_BLOCK"` 且 `view.overrideApplied === true`；或
3. 提前解锁成功后重新判定为 `ALLOW`（`unlockSuccess` / 规则 `reason="EARLY_UNLOCK"`）→ 终态 `OPENED_AFTER_UNLOCK`；或
4. 闸门页面（`view.gate` 非空且 `decision !== "ALLOW"`）：`now >= view.gate.endsAt`。

`TIME_ANOMALY` 一律返回 `{ok:false,error:"blocked"}`；`NORMAL_BLOCK` 且未突破返回 `{ok:false,error:"blocked"}`。`reason` 档还会在主机侧按 `overrideReasonMinChars` 二次校验，不足返回 `{ok:false,error:"reasonTooShort",minChars}`。闸门页面没到点返回 `{ok:false,error:"gateNotFinished",retryAt: <endsAt>}`；拦截页以 `retryAt` 重锚倒计时后再重试。

### 2.2 当前生效 / 规则列表

| 消息 | 入参 | 返回 |
|---|---|---|
| `ENGINE_ACTIVE` | — | `{ok, now, rows:[{target, state, reason, ruleId, ruleName, overrideMode, nextChangeAt, naturalUnlockAt, grantUntil}]}`；按对象合并，状态取最严，状态相同时 `locked > reason > open`。 |
| `ENGINE_RULES_LIST` | — | `{ok, rules:[normalized], statuses:{ruleId:{state,reason,nextChangeAt,naturalUnlockAt,phase,overrideMode}}, usage, grants, runtime}`；`runtime` 形状见 §2.5。 |
| `ENGINE_LOG_GET` | `{limit?}` | `{ok, log:[...]}`；默认 50，最多 500，按时间倒序。 |

### 2.3 规则变更 / 保护

| 消息 | 入参 | 返回 |
|---|---|---|
| `ENGINE_RULE_AUTH` | `{ruleId, password}` | `{ok, token}`；规则必须已设密码；TTL 2 分钟，token 与 `ruleId` 绑定。 |
| `ENGINE_RULE_SAVE` | `{rule, authToken?}` | `{ok, rule?, error?}`；新建 / 编辑；`locked` 规则走 `guardRuleChange`。 |
| `ENGINE_RULE_DELETE` | `{id, authToken?}` | `{ok, error?}`；`locked` 删除需 token。 |
| `ENGINE_RULE_TOGGLE` | `{id, enabled, authToken?}` | `{ok, error?}`；`locked` 关闭需 token。 |

- 规则变更错误码：`needsAuth` / `invalid` / `notFound` / `noPassword` / `badPassword` / `internal` / `unknown`；`ENGINE_UNLOCK` 另有 `ruleNotFound` / `TIME_ANOMALY` / 解锁错误码，`ENGINE_OPEN` / `ENGINE_OVERRIDE` 见 §2.1；`ENGINE_LOCK_NOW` 另有 `notFound` / `notTimed`。
- 新建或改成 `locked` 时必须已有密码 hash，否则保存返回 `error:"noPassword"`；前端提示先设密码。
- 旧数据里已经是 `locked` 但没有密码的规则：允许编辑 / 删除 / 关闭（`console.warn`，不写 auth），UI 明确提示，避免把人锁死。
- `locked` 规则任何内容变化都要 token；`open` / `reason` 档改设置、关闭、删除都不要密码。
- `guardRuleChange` 的 `impact.blockWindowsRemoved` 返回在 `error.detail`，UI 提示影响时段并二次确认。

### 2.4 内部

- 开关 / 删除 / 保存 `locked` 规则：`ENGINE_RULE_AUTH` 的 token 与签发规则绑定；验证通过后若 `impact.blockWindowsRemoved` 非空，UI 先展示影响摘要并二次确认，再调用 `ENGINE_RULE_SAVE/DELETE/TOGGLE`。
- 全局豁免（与规则级 `exceptions` 不同）：`allowList` 对所有 BLOCK 生效（时间异常除外）；SSO 登录域名（`accounts.*` 名单）与 `settings.freeTimeHours` 对所有规则放行，且不建请求 / 不写日志。
- 突破 / 打开成功写入的 `engineBypass` 只对 `ALLOW` / `NORMAL_BLOCK` 生效；命中 `TIME_ANOMALY` 时忽略 bypass。规则保存 / 删除 / 开关后清空 bypass。
- 时钟异常：`engineClock.lastWall` 节流落盘（约 30s）；`loadContext` 先恢复基线，明显回拨（>2 分钟）→ `TIME_ANOMALY`，保持 10 分钟。`TIME_ANOMALY` 时拒绝提前解锁且不消耗次数。
- SW 收到导航 → `FFEngine.handleNavigation(tabId, url)`：
  1. 只处理 `http(s)` / `file:`，不处理扩展页。
  2. `engineTargetForUrl` → 载入 v2 规则 / grants / settings → `evaluateOpenRequest`。
  3. `ALLOW` 且无动作 → 不动；`ALLOW` 有动作 → 存 view(mode=actions) → 跳 `blocked/index.html?r=engine&req=<id>`。
  4. `NORMAL_BLOCK` / `TIME_ANOMALY` → 存 view(mode=block) → 跳拦截页；纯闸门页面（`view.gate` 非空）先对每个闸门规则按「规则 + 站点家族」累计当天打开次数、按新次数重算 `seconds` / `endsAt`，再存 view 跳闸门页。等满后 `ENGINE_OPEN` 按 `gate.passes` 写 `engineGatePasses` / `engineGateSessions`。
- 不再有 DNR 规则循环：`updateDNRRules()` 只触发旧数据迁移 + 刷新 badge，不调用任何 `declarativeNetRequest` API；所有规则由 JS 导航判定。
- 每分钟 heartbeat 调 `FFEngine.enforceOpenTabs()`：扫描普通 tab，对 v2 规则重算，应拦就跳拦截页；记录自然解锁。**纯闸门页面（`blockPage.gate` 非空）跳过**：否则每分钟把打开次数 +1、等待时间越滚越长，还会反复把标签页拉走；混合页面（`gate=null`，含真锁）仍按普通拦截处理。
- 请求记录被重算（`ENGINE_REQUEST_STATUS` / 解锁后）时，若前后都是同一组闸门规则，`gate.endsAt` 保留首次锚定值；规则集变了才换新的。
- 拦截页关闭/跳转后写主记录 + 动作日志；`engineRequests` 保留到最终操作。
- `ENGINE_OVERRIDE` 会按当前存储重算决策再调 `applyOverride`；成功后写 `engineLog.override_result` 与 `engineOverrides`。
- `ENGINE_OPEN` 的最终日志：`{type:"final", requestId, target, outcome, reason}`；`outcome` = `OPENED_AFTER_OVERRIDE`（突破）/ `OPENED_AFTER_UNLOCK`（提前解锁）/ `OPENED`。

### 2.5 锁定类型运行时（阶段 2）

**`ENGINE_LOCK_NOW`**（dashboard → SW）

| 项目 | 内容 |
|---|---|
| 入参 | `{ruleId}`（兼容 `{id}`）。 |
| 返回 | `{ok:true, until, ruleId, ruleName, durationMins}`；失败 `{ok:false,error:"notFound"\|"notTimed"}`。 |
| 条件 | 规则必须 `lockType="TIMED"` 且 `enabled !== false`；从 `now` 起锁 `timed.durationMins` 分钟；**不需要密码**。 |
| 副作用 | 写 `engineTimedLocks[ruleId]={until, startedAt}` → `enforceOpenTabs()` → 写 `engineLog {type:"manual_lock", ruleId, ruleName, until, durationMins}`。 |

`RULES_LIST.runtime` 形状：

```ts
runtime: {
  [ruleId]: {
    limitSecs: number,   // 今天累计秒；跨日归零
    limitDate: string,   // 今天 "YYYY-MM-DD"
    gateOpens: number,   // 今天打开次数（规则盖多个站点时取各站点里最多的那次）；跨日归零
    gateDate: string,    // 今天 "YYYY-MM-DD"
    timedUntil: number,  // 立即锁定到期时刻；已过期给 0
  }
}
```

dashboard 用它构造 `clock.runtime(key)`（`runtimeForKey`）：`limit_<id>` → `{date:limitDate, secs:limitSecs}`；`gate_<id>` → `{date:gateDate, count:gateOpens}`；`timed_<id>` → `{until:timedUntil}`。时间层按同一前缀读运行态（`limit_` / `gate_` / `timed_`），见契约 §2.7 / §6.6。

**限时累计接线**：SW `TRACKING_HEARTBEAT` 在 `safeFlush` 结算成功后 fire-and-forget 调 `FFEngine.noteUsage(domain, secs)`（不 `await`、失败吞掉）；`noteUsage` 只累计启用且命中该域名的 `LIMIT` 规则，越过 `dailyMins*60` 时写 `limit_reached` 并 `enforceOpenTabs()`（同一天只记一次）。无痕被挡时心跳先 return，不计数。

**日志事件**：

| 事件 | 字段 |
|---|---|
| `limit_reached` | `ts`、`ruleId`、`ruleName`、`secs`。 |
| `manual_lock` | `ts`、`ruleId`、`ruleName`、`until`、`durationMins`。 |

### 2.6 突破统计

`ENGINE_OVERRIDE_STATS` 读 `engineOverrides` 聚合，返回：

```ts
{
  ok: true,
  total: number,
  today: number,
  byDay: [{ date: "YYYY-MM-DD", count }],   // 最近 30 天，升序
  topReasons: [{ reason, count, lastAt }],  // 按次数降序，最多 10 条；空原因归 "（未填写）"
  perRule: [{ ruleId, ruleName, count, lastAt }],
  recent: [{ at, target, ruleNames, reason }] // 最近 20 条，降序
}
```

`engineOverrides` 单条记录：

```ts
{ at: number, requestId: string, target: string, targetUrl: string,
  ruleIds: string[], ruleNames: string[], reason: string }
```

## 3. UI 责任

| 页面 | 必须做 |
|---|---|
| `blocked` | 读 view；突破卡（`open` 直接打开 / `reason` 填原因 / `locked` 显示不允许）；自然解锁轮询；解锁方法（密码/模拟缴费/限时/管理员）；倒计时；突破后按 actions 继续或 `ENGINE_OPEN`；终态日志；时间异常不显示突破。闸门页面（`view.gate` 非空）：显示 `#engine-gate-card`（`showDigits` 大号秒数 / 否则「请稍候…」+ 进度条），到 `endsAt` 出现「继续」`#engine-gate-continue` → `ENGINE_OPEN`；不显示突破 / 解锁 / 动作 / 自然解锁行；`gateNotFinished` 用 `retryAt` 重锚倒计时。 |
| `dashboard` | 规则卡片（类型徽章 + 突破徽章、类型摘要、四层、状态、解锁次数、时间轴）；新建/编辑/删除（第 1 段 6 张锁定类型卡 + 第 3 段按类型切面板、计划锁定 7×24 周历拖选、对象白名单、突破档位、动作、解锁）；`locked` 密码验证 + 影响二次确认；TIMED 卡片「立即锁定」；GATE / CONTENT 隐藏解锁 / 突破段，GATE / LIMIT / CONTENT 不画时间轴；突破限制统计卡；验证弹窗用 `RULES_LIST.runtime` 构造 `clock.runtime`。 |
| SW | 判定、grant、usage、日志、`engineOverrides`、保护守卫、导航、自然解锁、运行态三键（限时累计 / 闸门次数 / 立即锁定）、`noteUsage` 心跳接线。 |

dashboard 的 6 类锁定 UI 要点（字段与 DOM id 见契约 §7.8）：

- 第 1 段「锁定类型」6 张可视卡（`#eng-f-lock-type` 已删除）：番茄钟 / 倒计时 / 计划锁定 / 锁定倒计时 / 限定时间 / 内容屏蔽；旧规则多一个临时项（旧判断方式），改选新类型前确认「会清除旧时段 / 周期设置」。
- 第 3 段按类型切 6 套面板：番茄钟（周期 / 可用 / 起点）、倒计时（基础秒 / 每次 +秒 / 显示数字）、计划锁定（方向 radio + 7×24 周历拖选 + 段列表）、锁定倒计时（每天固定时刻 + 时刻 / 时长 / 星期）、限定时间（每天可用分钟）、内容屏蔽（关键词 / 滚动摩擦 / 屏数 / 每日总量 / 次数）。
- 计划锁定周历：7 列 × 24h、15 分钟一格；拖选生成时段，跨多天合并 `days`，向上拖过起点自动拆两条（跨午夜），单击已有块删除（toast）。
- GATE / CONTENT 隐藏第 4 段（解锁）/ 第 5 段（突破），保存强制 `overrideMode="open"` / `unlockEnabled=false` / `countdownSeconds=0`。
- 卡片：类型徽章 + 类型摘要；TIMED 卡「立即锁定」→ `ENGINE_LOCK_NOW`；GATE / LIMIT / CONTENT 不画时间轴（`buildTimelineModel().hasTimeline===false`）；TIMED 手动锁生效时摘要追加「已锁定到 HH:MM」。
- 验证弹窗用 `RULES_LIST.runtime` 构造 `clock.runtime`：gate 显示「会先等 N 秒」、limit 显示「今日已用 X / Y 分钟」。

## 4. 文件

- `src/lib/rule-host.js`：`engineTargetForUrl` / `engineDecisionView` / `enginePublicGate` / `createAnomalyDetector` / `ENGINE_PROTOCOL`。
- `src/lib/engine-runtime.js`：`FFEngine` 运行时 + `ENGINE_*` 消息处理 + 运行态三键（`engineLimitUsage` / `engineGateOpens` / `engineTimedLocks`）。
- `src/blocked/*`：引擎拦截页（含闸门卡 `#engine-gate-card`）。
- `src/dashboard/*`：引擎规则页（6 类锁定 UI，拆到 `modules/engine-rules-ui.js`）+ 数据分析页突破统计卡。
- 测试：`tools/test-rule-host.js` + `tools/test-engine-runtime.js` + `tools/rule-engine-walkthrough.js`（示例 A–I）。
