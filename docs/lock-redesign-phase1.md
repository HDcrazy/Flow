# 锁定规则重构 · 阶段 1 规格（冻结）

目标：彻底删除「强制锁定（ENFORCED）」，改为每条规则自带「突破限制」三档；突破原因进日志与统计。
阶段 2（本文件不含）：锁定类型 5 类（番茄钟 / 倒计时 / 计划锁定 / 锁定倒计时 / 限定时间）、周历拖选、使用时长配额。

所有实现必须按本文件的字段名与形状。字段名一旦定下，三个工作流不得私自改名。

## 1. 数据模型

### 1.1 新增规则字段 `overrideConfig`

```js
rule.overrideConfig = {
  mode: "open" | "reason" | "locked", // 默认 "open"
  reasonMinChars: 0                   // 0..500，仅 mode="reason" 时有意义；0 = 任意非空
};
```

语义：

- `open`：拦截页显示「突破限制」按钮，点了直接打开（记录事件，原因空）。
- `reason`：显示按钮，点击后必须填写原因；原因去空白后非空，且长度 ≥ `reasonMinChars`。
- `locked`：不显示按钮；拦截页只留自然解锁 / 提前解锁（若配置了）。**改这条规则（含关闭、删除、放宽）都要密码**。

严格度：`locked` > `reason` > `open`。多条规则同时 BLOCK 时取最严的一档（合并后 page 级只有一个档位）。

### 1.2 旧字段处理（normalizeRule 内迁移）

删除 `enforcement` 概念。`normalizeRule` 输出里**不得再有** `enforcement`、`actionConfig.skipNormalBlock`、`actionConfig.requireReason`、`actionConfig.reasonMinChars`、`protectionConfig.blockPage`。

旧数据 → `overrideConfig`：

1. 显式 `overrideConfig.mode` 合法 → 用它。
2. 否则 `enforcement === "ENFORCED"` → `"locked"`。
3. 否则 `actionConfig.skipNormalBlock.allowed === false` → `"locked"`。
4. 否则 `actionConfig.requireReason === true` → `"reason"`，`reasonMinChars` 取旧值。
5. 否则 `"open"`。

`reasonMinChars`：显式值优先，其次旧 `actionConfig.reasonMinChars`，clamp 0..500。

`normalizeProtectionConfig(p, enforceLocked)`：
- `mode === "locked"` 时强制 `protectToggle=true`、`protectDelete=true`、`requireAuthForUnlock=true`、`editPolicy="unlock_required"`。
- 其它 mode 保持旧默认（protectToggle/protectDelete/requireAuthForUnlock 默认 true）。
- `blockPage` 子对象整个删除。

`normalizeActionConfig`：只留 `countdownSeconds`、`countdownScope`、`reminder`。删掉 skip / reason 三个字段。

`ruleSignature` 增加 `overrideConfig`（不含密码明文以外的东西；密码本来就在 unlock 里）。signature 用于加严判断与变更日志。

`isEngineV2Rule` 的键列表保留 `"enforcement"`（用于识别尚未迁移的旧规则），但新 normalize 输出不带该键。

### 1.3 常量

- `DECISION`：只留 `ALLOW`、`NORMAL_BLOCK`、`TIME_ANOMALY`。删除 `ENFORCED_BLOCK`。
  - 兼容期：任何地方读到 `"ENFORCED_BLOCK"` 一律当 `"NORMAL_BLOCK"` 处理，不再产生该值。
- `FINAL_OUTCOME`：`OPENED`、`OPENED_AFTER_OVERRIDE`、`OPENED_AFTER_UNLOCK`、`BLOCKED`、`CANCELLED`、`RETRYING`。删除 `OPENED_AFTER_SKIP`。
- `LOG_ACTION`：删除 `SKIP_ATTEMPT` / `SKIP_RESULT` / `REASON_SUBMIT` / `REASON_INVALID`；新增 `OVERRIDE_ATTEMPT`、`OVERRIDE_RESULT`。
- 删除 `RULE_ENFORCEMENT`。

## 2. 判定与页面模型

### 2.1 单规则 detail（compose / host publicRule）

```js
{
  ruleId, ruleName, timeModel, state, reason, segmentId,
  naturalUnlockAt, nextChangeAt, phase,
  override: { mode, reasonMinChars },
  unlock: {...}, anomaly, grant
}
```

不再有 `enforcement`、`canSkip`、`skipAllowed`。

### 2.2 决策输出（evaluateOpenRequest）

- `decision`：`ALLOW | NORMAL_BLOCK | TIME_ANOMALY`。
- 顶层字段：`requestId,target,now,decision,matched,blocking,actions,anomaly,details,log,blockPage`。
- 删除 `enforcedBlocking`、`skipAllowed`。
- `blockPage`：

```js
{
  requestId, decision, target, now,
  overrideAllowed: boolean,          // 合并后 mode !== "locked"
  overrideMode: "open"|"reason"|"locked",
  overrideRequireReason: boolean,    // mode === "reason"
  overrideReasonMinChars: number,
  naturalUnlockAt, anomaly,
  unlock: { enabled, methods, remainingToday, perRule:[...] },
  rules: [...], blockingRuleIds: [...]
}
```

合并规则：所有命中 BLOCK 的规则里，任一 `locked` → page `locked`；否则任一 `reason` → `reason`；否则 `open`。`TIME_ANOMALY` 页面：`overrideAllowed=false, overrideMode="locked"`。

### 2.3 用户突破

- `root.applyOverride(decision, { now, reason })`（替代 `applyUserSkip`）：
  - 非 `NORMAL_BLOCK` → `{ ok:false, error:"OVERRIDE_NOT_ALLOWED" }`。
  - page `overrideMode === "locked"` → `{ ok:false, error:"OVERRIDE_NOT_ALLOWED" }`。
  - `reason` 模式：trim 后非空且长度 ≥ `overrideReasonMinChars`，否则 `{ ok:false, error:"reasonTooShort", minChars }`。
  - 成功：`decision.overrideApplied=true`；`decision.log.finalOutcome="OPENED_AFTER_OVERRIDE"`；`decision.log.override={reason, ruleIds}`；返回 `{ ok:true, actions, requireReason }`（actions = 拦截页后续倒计时等，与旧 skip 一致）。
- `applyUserSkip` 删除（不留别名）。

### 2.4 拦截页视图（engineDecisionView）

字段：`id,requestId,decision,now,target,targetUrl,mode,anomaly,actions,rules,blockingRuleIds,naturalUnlockAt,unlock,log`，新增 `overrideAllowed,overrideMode,overrideRequireReason,overrideReasonMinChars`，删除 `skipAllowed,noSkip`。

## 3. 宿主协议

`ENGINE_PROTOCOL`：

- 删除 `SKIP`；新增 `OVERRIDE: "ENGINE_OVERRIDE"`、`OVERRIDE_STATS: "ENGINE_OVERRIDE_STATS"`。
- `ENGINE_OVERRIDE { id, reason }` → `{ ok:true, view }`（`view.overrideApplied=true`）。
- `ENGINE_OPEN`：允许条件改为 `decision==="ALLOW"` 或 `decision==="NORMAL_BLOCK" && view.overrideApplied===true`；`TIME_ANOMALY` 一律拒绝；`reason` 仍需按 override 的 minChars 校验（主机侧二次校验）。
- `ENGINE_OVERRIDE_STATS {}` → 见 §5。

## 4. 运行时（engine-runtime.js）

- 请求日志：`enforcementHit` 删除；`request` 事件加 `overrideMode`。
- 全局豁免：`allowList` 现在对**所有** BLOCK 生效（不再为强制锁定留例外）；`hardGlobalExempt`（SSO + 自由时间）不变。
- bypass：所有 BLOCK 的突破 / 打开都写 bypass（TTL 沿用 30 分钟）；规则变更清空。
- `handleSkip` → `handleOverride`：调 `applyOverride`，写日志 `{type:"override_result", requestId, target, targetUrl, ruleIds, ruleNames, reason, result:"allowed"}`，并把记录追加到 `engineOverrides`（local，最多 1000 条，满了丢最旧）：

```js
{ at, requestId, target, targetUrl, ruleIds:[], ruleNames:[], reason }
```

- `handleOpen`：`final` 事件带 `outcome`，突破时 `OPENED_AFTER_OVERRIDE`，并带 `reason`。
- 规则保护（`guardRuleChange` 语义）：`before.overrideConfig.mode === "locked"` 时，**任何**内容变化（保存 / 删除 / 关闭）都要 `ENGINE_RULE_AUTH` token；token 仍与 ruleId 绑定；`reason`/`open` 模式不受此保护。
- 保存校验：`mode === "locked"` 且规则没有密码 hash → `{ ok:false, error:"noPassword" }`。旧数据里 locked 但没有密码：允许编辑（无法验密码，不能把人锁死），UI 给提示；其余情况必须密码。
- `migrateLegacyRules`：旧 ENFORCED → `overrideConfig.mode="locked"` 并删除 `enforcement`；`skipNormalBlock.allowed===false` → locked；`actionConfig.requireReason` → reason。迁移写回新形状，不再写 `enforcement`。
- `handleActive` / `handleRulesList`：去掉 enforcement 字段，改带 `overrideMode`；同一对象多规则时 locked 优先。
- 事件日志 UI 需要的新类型：`override_result`、`final(outcome=OPENED_AFTER_OVERRIDE)`。

## 5. 突破统计

`ENGINE_OVERRIDE_STATS` 返回：

```js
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

## 6. UI

### 6.1 规则弹窗（dashboard.js）

- 删除「锁定强度」下拉与提示。
- 第 5 段改名「5 突破限制」，内容：
  - 三选一 radio（`name=eng-override-mode`）：`open` 直接打开 / `reason` 必须写原因 / `locked` 不显示按钮。
  - `reason` 时显示「原因最少字数」（0..500）。
  - `locked` 时显示红字提示：不显示突破按钮；改 / 删 / 关这条规则要密码。保存时没密码 → 表单报错 `noPassword`（提示先设密码）。
  - 倒计时字段（秒 + 时机）保留在同一段，位置在突破档位之后。
  - 旧「要求填写原因」「原因最少字数」与「可跳过」相关 UI 全删。
- 规则预览（`#eng-live`）加一行「突破」：直接打开 / 需写原因（≥n 字）/ 不可突破。
- 规则卡：徽章由「强制 / 普通」改成「可突破 / 需原因 / 不可突破」；四层摘要的动作层显示突破档位 + 倒计时。
- 编辑 locked 规则：保存时若后台返回 `needsAuth`，走现有密码验证弹窗后带 token 重试；不得为了省事在前端放行。
- 「当前生效」面板、验证弹窗（试一下）同步改字段名与文案。

### 6.2 拦截页（src/blocked）

- 删除 `engine-skip-card` 与所有「强制锁定 / 不能跳过」文案。
- 新卡 `engine-override-card`：
  - `overrideAllowed`：标题「突破限制」；`open` → 按钮「突破限制并打开」；`reason` → 文本域（`#engine-override-reason`）+ 字数提示 + 按钮「提交原因并打开」。
  - 不允许：一句「这条规则不允许突破限制。」+ 提示用自然解锁 / 密码解锁。
  - 成功：`ENGINE_OVERRIDE` → 若 `view.mode==="actions"` 且 actions 有步骤 → 走现有动作页；否则 `ENGINE_OPEN`。
- `index.html` 静态骨架、标题、卡片顺序同步；id 全部改名，旧 id 不留。
- TIME_ANOMALY：不显示突破，文案保持。

### 6.3 数据分析页（dashboard.js）

- 新增「突破限制」卡（id 前缀 `az-ov-`）：总次数 / 今日、原因排行（top 5，含次数）、最近 5 条（时间 · 规则 · 站点 · 原因）。空态一句「这段时间没有突破记录」。
- 必须维持「整页不滚」版式：卡片放在 `#az-main-grid` 下方通栏，内部列表限高滚动；1366×900 下不得出现页面纵向滚动。若放不下，改为紧凑横排卡片。
- 打开数据分析页时请求 `ENGINE_OVERRIDE_STATS`；失败静默显示空态。
- 锁定页「最近事件」：`override_result` / `OPENED_AFTER_OVERRIDE` 显示中文并带原因（超长截断）。

## 7. 测试（全部要改到绿）

- `tools/test-rule-model.js`：enforcement 断言换成 overrideConfig 推导 / 保护强制 / signature。
- `tools/test-rule-compose.js`：删除 ENFORCED_BLOCK / skipAllowed 用例；新增三档合并取最严、applyOverride 校验、TIME_ANOMALY 无突破。
- `tools/test-rule-unlock.js`：blockPagePolicy 改 locked 语义；guardRuleChange 对 locked 任意修改要 auth、对 open/reason 不拦。
- `tools/test-rule-summary.js`：徽章 / 摘要 / 生效面板改突破档位。
- `tools/test-rule-host.js`：ENGINE_PROTOCOL 改名、view 字段。
- `tools/test-engine-runtime.js`：跳过 → 突破（open / reason / locked）、原因统计写入、locked 规则改设置要 token、迁移。
- `tools/rule-engine-walkthrough.js`：A–D 场景按新模型改写。
- `tools/test-rule-time.js`、`test-domain-match.js`、`test-incognito.js`、`test-categories.js` 预期不变；若因本次改动失败，先查是否误改公共接口。
- UI 冒烟：`flow-engine-dashboard.mjs`、`flow-blocked-engine.mjs`、`flow-analytics.mjs` 三个 target 必须改到全绿（断言里的「强制/跳过」改「突破」）。

## 8. 文件所有权（禁止越界）

| 工作流 | 写范围 |
| --- | --- |
| engine-libs | `src/lib/rule-model.js`、`rule-compose.js`、`rule-unlock.js`、`rule-summary.js`；`tools/test-rule-model.js`、`test-rule-compose.js`、`test-rule-unlock.js`、`test-rule-summary.js` |
| runtime-blocked | `src/lib/engine-runtime.js`、`rule-host.js`；`src/blocked/**`；`tools/test-engine-runtime.js`、`test-rule-host.js`、`rule-engine-walkthrough.js`；`C:\Users\Programmer Zha\.dsh\tools\targets\flow-blocked-engine.mjs` |
| dashboard-analytics | `src/dashboard/dashboard.js`、`src/dashboard/index.html`；`C:\Users\Programmer Zha\.dsh\tools\targets\flow-engine-dashboard.mjs`、`flow-analytics.mjs` |

- 谁都不跑 `npm run build`（Lead 统一构建，避免 dist 冲突）；`node tools/test-*.js` 各自跑自己的。
- `rule-time.js` 本阶段不动；必须动时先找 Lead。
- 语言包本阶段不动（现有 engine UI 本来就走中文兜底，`src/_locales` 里没有 engine 键）。

## 9. 阶段 2 预留（届时另开规格）

5 类锁定、周历拖选、使用时长配额、打开倒计时闸门；本阶段不得提前加半成品字段。
