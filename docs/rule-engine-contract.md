# 屏幕使用时间拦截规则引擎 · 唯一契约 v2.1

> 状态：**冻结（2026-11-23，v2.1：6 类锁定 `lockType`，新增 CONTENT 内容屏蔽；突破限制三档保留）**。实现、测试、示例走查、UI 文案都以本文为准。
> 范围：只定义「规则元模型 + 时间层（含 6 类锁定）+ 强度层 + 两层合成判定 + 必要交互 + 日志 + 验收」。
> 不重新设计插件形态、技术选型、完整产品架构；宿主识别能力（域名 / URL / 应用 / 设备功能）视为已提供。
>
> 一句话：**每条规则 = 对象层 + 时间层 + 强度层 + 动作层。时间层是唯一时间语义来源，`lockType`（番茄钟 / 倒计时闸门 / 计划锁定 / 锁定倒计时 / 限定时间 / 内容屏蔽，空串 = 旧行为）决定判定模型；一条规则「能不能突破限制」是它自己的属性（`overrideConfig.mode` = `open` / `reason` / `locked`），不是独立策略。**

---

## 0. 术语与不变量

| 术语 | 含义 |
|---|---|
| 对象层 | 规则作用对象：网站域名、URL 规则、应用进程、设备功能。引擎只消费宿主适配层给出的目标标识。 |
| 时间层 | 规则在某一时刻处于 `ALLOW` / `BLOCK` / `INACTIVE` 的唯一判定来源。 |
| 强度层 | 突破限制档位：`open` / `reason` / `locked`，存在规则字段 `overrideConfig.mode`。三档不是独立策略对象。 |
| 动作层 | 拦截页、打开前倒计时、提醒等交互配置。原因填写已并入强度层（`reason` 档），不再是规则级动作字段。 |
| 自然解锁 | 时间层从 `BLOCK` 进入 `ALLOW`，或规则进入 `INACTIVE`。 |
| 提前解锁 | 通过密码 / 模拟缴费 / 限时豁免 / 管理员豁免，在自然解锁前获得一次「本次 / 本时段」放行。 |
| 突破限制 | 拦截页的出口：`open` 点「突破限制」直接打开；`reason` 必须填写原因后打开；`locked` 不显示按钮。成功写日志并计入 `engineOverrides`。 |
| 普通拦截 | 时间层 `BLOCK` 的统一决策 `NORMAL_BLOCK`；能否突破由页面级突破档位（多规则取最严）决定。 |
| 主记录 | 一次打开请求只产生一条主记录；每条命中规则的判定是它的明细。 |
| 拦截页 | 一次打开请求最多展示一次；多规则合并展示，页面只有一个突破档位。 |
| 锁定类型 | 规则字段 `lockType`：`POMODORO` / `GATE` / `SCHEDULE` / `TIMED` / `LIMIT` / `CONTENT`；空串 = 阶段 1 旧判定（`timeModel` + `segments`，行为逐位不变）。见 §1.9。 |
| 规则运行态 | 宿主持久化的当日计数：`engineLimitUsage` / `engineGateOpens` / `engineGatePasses` / `engineGateSessions` / `engineTimedLocks`，经注入时钟 `clock.runtime()` 进入时间层，不进规则本身。 |
| 闸门 | `lockType=GATE`：每次打开先等 N 秒才出现「继续」；纯闸门页面没有突破 / 提前解锁出口。 |
| 立即锁定 | `lockType=TIMED` 的手动锁定：从现在起锁 `durationMins` 分钟，一次性，不需要密码。 |

**不变量**

1. 时间判断只来自时间层；不得在动作层、UI 层、强度层另写一套时间语义。
2. `ALLOW` 不能覆盖任何规则的 `BLOCK`。
3. 同一对象多条规则：任一规则 `BLOCK` → 决策 `NORMAL_BLOCK`；都没有 `BLOCK` → `ALLOW`。页面级突破档位取最严：`locked > reason > open`。
4. `locked` 规则在 `BLOCK` 时段不显示突破按钮；只有自然解锁或提前解锁成功才进入后续流程。
5. `TIME_ANOMALY` 一律 fail-closed：页面不可突破、不提供提前解锁入口、不展示虚假的自然解锁时间。
6. 所有时间判断接受可注入时钟；系统时间异常必须提示并按 fail-closed 处理，不得静默放行。
7. 密码只存哈希；缴费只走可插拔模拟接口，不接真实支付。
8. 拦截发生后，倒计时不是出口；只有突破限制、提前解锁或自然解锁之后才进入后续动作。
9. `lockType` 为空时完全走阶段 1 旧行为（`timeModel` + `segments`）；旧 DNR 规则 / `categoryRules` / 旧配额字段在 SW 启动或存储变化时**单向、幂等**迁移为 v2，迁移后不再保留旧字段。
10. 6 类锁定的时间判定只在时间层完成；额度 / 闸门次数 / 手动锁这类运行态只能经注入时钟 `clock.runtime()` 读到，不得在 UI / 合成层另算一套时间语义。
11. 纯闸门页面（所有命中 BLOCK 的规则都是 `GATE`）没有突破卡 / 提前解锁卡 / 动作区，页面级 `overrideAllowed=false`；混合页面（GATE + 非 GATE）按真实锁定处理，`gate=null`。

---

## 1. 规则元模型字段表

### 1.1 顶层字段

| 字段 | 类型 | 必填 | 默认 | 语义 / 约束 |
|---|---|---|---|---|
| `id` | string | 是 | — | 稳定唯一标识（新建时由宿主生成）。 |
| `name` | string | 是 | — | 展示名；摘要模板使用。 |
| `enabled` | boolean | 否 | `true` | 关闭规则；`false` 时时间层判 `INACTIVE`。 |
| `createdAt` | number | 否 | 归一化时刻 | epoch ms。 |
| `updatedAt` | number | 否 | 归一化时刻 | epoch ms；每次规则变更更新。 |
| `targets` | `Target[]` | 是 | — | 对象层：这条规则要管的对象。 |
| `exceptions` | `Target[]` | 否 | `[]` | **规则级对象白名单**：这些对象不归这条规则管，不是全局 allowList；其它规则仍照常判定。 |
| `overrideConfig` | `OverrideConfig` | 否 | `{mode:"open",reasonMinChars:0}` | 强度层：突破限制三档；见 1.4。 |
| `timeModel` | `"BLACKLIST"` \| `"WHITELIST"` \| `"PERIODIC"` | 是 | `BLACKLIST` | 时间层模型。 |
| `defaultState` | `"ALLOW"` \| `"BLOCK"` | 否 | 见约束 | 没有命中任何 `segments` 时的状态；`PERIODIC` 为会话外状态。`WHITELIST` 必须为 `BLOCK`。`BLACKLIST` 通常为 `ALLOW`；为 `BLOCK` 表示「默认全拦，只在时间段放行」。 |
| `segments` | `Segment[]` | 否 | `[]` | 时间段 / 周期阶段；见 1.8。 |
| `effectiveFrom` | `"YYYY-MM-DD"` \| null | 否 | `null` | 本地日期，**含**当天 00:00 起生效。 |
| `effectiveTo` | `"YYYY-MM-DD"` \| null | 否 | `null` | 本地日期，**含**当天 23:59:59.999 前有效。 |
| `unlockConfig` | `UnlockConfig` | 否 | 见 1.3 | 提前解锁；任何突破档位都可配置。 |
| `actionConfig` | `ActionConfig` | 否 | 见 1.5 | 动作层；只剩倒计时 / 提醒。 |
| `protectionConfig` | `ProtectionConfig` | 否 | 见 1.6 | 规则变更保护；`locked` 时归一化强制四项。 |
| `logConfig` | `LogConfig` | 否 | 见 1.7 | 日志开关与字段。 |
| `lockType` | `""` \| `"POMODORO"` \| `"GATE"` \| `"SCHEDULE"` \| `"TIMED"` \| `"LIMIT"` \| `"CONTENT"` | 否 | `""` | 锁定类型；空 = 阶段 1 旧判定（`timeModel` + `segments`）。见 §1.9。 |
| `pomodoro` / `gate` / `schedule` / `timed` / `limit` / `content` | object | 否 | 见 §1.9 | 当前锁定类型的配置；`normalizeRule` 输出只保留 `lockType` 对应的一个键，其余五个删除。 |

**归一化约束**

- `WHITELIST` 强制 `defaultState = BLOCK`。
- `exceptions` 是**规则级对象白名单**：对象命中 exception 时，这条规则不参与判定（等同该规则对此对象不存在）；**不是**全局 allowList，其它规则仍可拦截同一对象。增加 exception = 放宽；`locked` 规则改对象白名单要过 `guardRuleChange`。
- `PERIODIC` 至少一个 `periodic` 段；`segments` 中混入其它类型时按普通段处理（不推荐）。
- `effectiveFrom > effectiveTo` → 规则判 `INACTIVE`，并产生 `CONFIG_ERROR` 日志，不静默放行。
- `overrideConfig` 旧数据迁移（`normalizeRule` 内完成）：显式合法 `mode` 优先；否则旧 `enforcement` 值为老模型的强制档 → `locked`；否则旧 `actionConfig.skipNormalBlock.allowed===false` → `locked`；否则 `actionConfig.requireReason===true` → `reason`；否则 `open`。`reasonMinChars` 先取显式值，再取旧 `actionConfig.reasonMinChars`，clamp 0..500。
- `normalizeRule` 输出**不得再带** `enforcement`、`actionConfig.skipNormalBlock`、`actionConfig.requireReason`、`actionConfig.reasonMinChars`、`protectionConfig.blockPage`。
- `mode==="locked"` 时强制 `protectionConfig`：`protectToggle=true`、`protectDelete=true`、`requireAuthForUnlock=true`、`editPolicy="unlock_required"`；其它档位保持默认。
- `mode==="locked"` 且规则没有密码 hash：新建 / 修改保存返回 `error:"noPassword"`（先设密码）。旧数据里已经是 `locked` 却没有密码的规则例外：允许编辑 / 删除 / 关闭（无法验密码，不能把人锁死），前端给提示，宿主 `console.warn`，不写 auth。
- `isEngineV2Rule` 的历史键表仍包含 `enforcement`（用于识别尚未迁移的旧规则），但 `normalizeRule` 输出不带该键。
- `enabled=false` 不删除规则，只判 `INACTIVE`。
- `lockType` 显式合法时优先：归一化会按 §1.9 重写 `timeModel` / `defaultState` / `segments`；`lockType=""` 时阶段 1 规则一行不改。
- `normalizeRule` 输出只保留当前类型的 config 键（`pomodoro` / `gate` / `schedule` / `timed` / `limit`），另外四个一律删除。
- `_configErrors` 增加 `BAD_POMODORO` / `BAD_GATE` / `BAD_TIMED` / `BAD_LIMIT`（没有 `BAD_SCHEDULE`）；只标记「显式填了非法值」，配置仍被 clamp 后继续判定。

### 1.2 Target（对象层）

| 字段 | 类型 | 必填 | 默认 | 语义 |
|---|---|---|---|---|
| `kind` | `"domain"` \| `"url"` \| `"app"` \| `"feature"` \| `"file"` | 是 | — | 对象类型。 |
| `value` | string | 是 | — | 域名模式 / URL 路径前缀 / 应用标识 / 功能标识 / 文件路径或 file:// 模式。 |
| `match` | `"suffix"` \| `"glob"` \| `"prefix"` \| `"exact"` | 否 | 按 kind | `domain`：不含 `*` 用 `suffix`（含自身与子域），含 `*` 用 `glob`；`url` / `file` 用 `prefix`（含 `*` 时 `glob`）；`app`/`feature` 用 `exact`。 |
| `label` | string | 否 | — | 展示用；不参与判定。 |

兼容：旧规则字段 `domain` + `urlPaths` 在归一化时映射为 `targets`；`domain`/`urlPaths` 保留写回，供匹配层使用。应用 / 设备功能 / 文件目标在 v1 只定义接口，由宿主适配层实现识别；引擎不猜测。

**对象白名单（`exceptions`）与时间白名单（`timeModel=WHITELIST`）是两件事**：
- `exceptions`：对象层面「不归这条规则管」，例如规则管全网、但 `study.example` / `C:\Docs\*` 例外。它不影响其它规则。
- `timeModel=WHITELIST`：时间层面「默认 BLOCK，只在指定时间窗放行」，例如每天 15 分钟。
- 可同时使用：对象白名单决定规则管不管这个对象；时间白名单决定管的时候什么时候放行。`exceptions` 命中时直接排除该规则，不再算时间层。

### 1.3 UnlockConfig（提前解锁）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `enabled` | boolean | `false` | 是否开放提前解锁。 |
| `methods` | `UnlockMethod[]` | `[]` | 可用方式；空数组 = 没有提前出口。 |
| `dailyLimit` | number | `1` | 每条规则每本地日成功解锁次数上限（0 = 不允许）。 |
| `cooldownMins` | number | `0` | 两次**成功**提前解锁之间的最小间隔；冷却内显示剩余时间，不消耗次数。 |
| `exemptionMins` | number | `5` | 限时豁免时长上限；实际放行到 `min(本次 BLOCK 自然结束, now + exemptionMins)`。 |
| `scope` | `"segment"` \| `"session"` | `"segment"` | 放行作用域：当前 BLOCK 时段 / 当前周期会话。 |
| `requireReason` | boolean | `false` | 提前解锁是否必须填写原因。 |
| `reasonMinChars` | number | `0` | 原因最少字符数。 |
| `password` | `{ hash, iterations, salt, algo }` \| null | `null` | 只存哈希，格式见 1.3.1；不得出现明文。 |
| `paymentMock` | `{ enabled, priceLabel, provider: "mock", receiptTtlMins }` | 关闭 | 模拟缴费；宿主注入模拟结果，引擎不处理真实支付。 |
| `timedExemption` | `{ enabled, mins }` | 关闭 | 限时豁免；受 `dailyLimit` / `cooldownMins` 约束。 |
| `admin` | `{ enabled, tokenHash }` | 关闭 | 管理员豁免；只接受宿主验证后的 token。 |

**UnlockMethod 枚举**：`"password"` / `"payment_mock"` / `"timed_exemption"` / `"admin"`。

**1.3.1 密码哈希格式**

`v3:<iterations>:<saltHex>:<pbkdf2Sha256Hex>`，PBKDF2-SHA256，256 bit，盐至少 16 byte。校验用常数时间比较（或等价的比较函数）。禁止把用户输入、明文密码写入任何存储 / 日志 / URL。

### 1.4 OverrideConfig（突破限制）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `mode` | `"open"` \| `"reason"` \| `"locked"` | `"open"` | 突破限制档位。 |
| `reasonMinChars` | number | `0` | 原因最少字符数，0..500；仅 `mode="reason"` 有意义，`0` = 任意非空原因。 |

语义：

- `open`：拦截页显示「突破限制」按钮；点击后直接打开，原因记空。
- `reason`：拦截页显示文本域；原因 `trim()` 后非空且长度 ≥ `reasonMinChars`；不足返回 `reasonTooShort`（带 `minChars`）。
- `locked`：不显示突破按钮；改 / 删 / 关这条规则都要密码；拦截页只留自然解锁 / 提前解锁（若配置了）。
- 严格度：`locked` > `reason` > `open`。多条规则同时 `BLOCK` 时，页面级只取最严的一档；页面级 `locked` 时即使某条规则是 `open` / `reason` 也不给突破入口。
- 突破入口只在 `NORMAL_BLOCK` 且页面档位非 `locked` 时成立；`TIME_ANOMALY` 页面一律按 `locked` 处理。
- `reasonMinChars` 显式值优先，其次旧 `actionConfig.reasonMinChars`，clamp 0..500；`ruleSignature` 包含 `overrideConfig`。

### 1.5 ActionConfig（动作层）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `countdownSeconds` | number | `0` | 打开前倒计时，0..3600；0 = 不启用。 |
| `countdownScope` | `"block"` \| `"allow"` \| `"both"` | `"block"` | 倒计时在拦截后 / 放行前 / 两者都执行。 |
| `reminder` | `{ enabled, beforeMins }` | 关闭 | 进入 BLOCK 前提醒；只提醒，不改判定。 |

约束：

- 动作层**只剩**以上三项；原因填写已并入 `overrideConfig`（`reason` 档），不再是动作字段。
- `BLOCK` 时倒计时不是绕过出口：只有突破限制、提前解锁或自然解锁成功后，才执行合并后的动作。
- 多规则合并：`countdownSeconds` 取最长；`reminder.beforeMins` 取最早。

### 1.6 ProtectionConfig（规则变更保护）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `protectToggle` | boolean | `true` | 关闭规则需解锁；`locked` 归一化恒 `true`。 |
| `editPolicy` | `"tighten_only"` \| `"unlock_required"` | `"tighten_only"` | `locked` 归一化恒 `"unlock_required"`；`open` / `reason` 档不受保护。 |
| `protectDelete` | boolean | `true` | 删除规则需解锁；`locked` 归一化恒 `true`。 |
| `requireAuthForUnlock` | boolean | `true` | 提前解锁必须验证对应方式；`locked` 归一化恒 `true`。 |
| `protectTargets` | boolean | `true` | 字段保留；`locked` 时任何目标变化都要 token（不区分加严 / 放宽）。 |
| `protectTime` | boolean | `true` | 字段保留；`locked` 时任何时间变化都要 token（不区分加严 / 放宽）。 |

- **只有 `overrideConfig.mode==="locked"` 的规则受 `guardRuleChange` 保护**。`open` / `reason` 档修改、关闭、删除都不需要密码。
- `locked` 规则的**任何内容变化**（保存 / 删除 / 关闭 / 改名 / 对象 / 时间 / 动作 / 保护配置 / 解锁能力 / 档位降低）都要 `ENGINE_RULE_AUTH` 的 2 分钟 token；token 与 `ruleId` 绑定。加严也要，避免借「只加个时段」绕过密码。
- 「加严」的可判定定义（结构 + 采样）：`after` 在未来 14 天内产生的 BLOCK 时间集合是 `before` 的超集，且提前解锁能力不增加、目标集合不缩小、突破档位不降低、规则仍启用。任一不满足即视为放宽。`isRuleTightening(before, after, clock)` 保留为纯函数，供影响摘要 / 测试使用；`locked` 规则不靠它放行。
- `impact.blockWindowsRemoved` 用于「编辑前提示影响哪些时段」。

### 1.7 LogConfig

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `enabled` | boolean | `true` | 字段保留；当前 SW 的 `engineLog` 恒定记录，不读该开关。 |
| `fields` | string[] | 见 §6 | 字段保留；当前 SW 未按它裁剪明细。 |
| `includeReasonText` | boolean | `true` | 字段保留；当前 SW 的日志恒定记录突破原因（不按此裁剪）。 |
| `retentionDays` | number | `90` | 字段保留；当前 `engineLog` 用固定 500 条上限，不按天数清理。 |

### 1.8 Segment（时间层）

公共字段：

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `id` | string | 是 | 段标识；日志与 UI 使用。 |
| `kind` | `"once"` \| `"daily"` \| `"dates"` \| `"periodic"` | 是 | 段类型。 |
| `state` | `"ALLOW"` \| `"BLOCK"` | 是 | 该段状态（`periodic` 由阶段决定）。 |
| `label` | string | 否 | 展示名。 |
| `timezone` | string | 否 | IANA 时区；缺省宿主本地时区。v1 只要求支持宿主本地时区。 |

#### 1.8.1 `once` 单次时间窗

| 字段 | 类型 | 语义 |
|---|---|---|
| `startAt` | ISO 8601 字符串 / epoch ms | 开始时刻。 |
| `endAt` | 同上 | 结束时刻；必须 `> startAt`。 |

半开区间 `[startAt, endAt)`。

#### 1.8.2 `daily` 每日重复时间窗（支持跨天 + 指定星期）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `start` | `"HH:mm"` | 必填 | 当天开始。 |
| `end` | `"HH:mm"` | 必填 | 结束；`end <= start` 表示跨天。 |
| `days` | number[] \| null | `null` | ISO 星期 1=周一 … 7=周日；`null` = 每天；`[]` = 永不生效。**星期指段开始那天**。 |

例：`days:[1], start:"22:00", end:"07:00"` → 周一 22:00 到周二 07:00；周二凌晨仍命中（即使 `days` 不含周二）。

#### 1.8.3 `dates` 指定日期时间窗

| 字段 | 类型 | 语义 |
|---|---|---|
| `dates` | `"YYYY-MM-DD"[]` | 本地日期。 |
| `start` / `end` | `"HH:mm"` | 同 daily；`end <= start` 跨天。 |

#### 1.8.4 `periodic` 周期时间表（番茄钟同构）

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `startAt` | `"HH:mm"` | 必填 | 会话锚点（本地时间）；每天该时刻开启新会话。 |
| `phases` | `PeriodicPhase[]` | 必填 | 一个周期内的阶段；顺序执行。 |
| `longBreakEvery` | number | `0` | 每 N 个周期后插入长休息；0 = 不插。 |
| `longBreak` | `PeriodicPhase` \| null | `null` | 长休息阶段；`longBreakEvery > 0` 时必填。 |
| `cycles` | number | `1` | 周期数；会话在完成 `cycles` 个周期后结束。 |
| `deadline` | `"HH:mm"` | `null` | 会话最晚结束时刻；超过则按 `defaultState` 处理。 |
| `repeat` | `"daily"` \| `"once"` | `"daily"` | 每天重开 / 只在当天。 |
| `crossDay` | boolean | `false` | 会话是否允许跨天（如 23:00 开始）。 |
| `onClockAnomaly` | `"pause"` \| `"block"` | `"block"` | 系统时间异常时暂停推进 / 直接按 BLOCK（fail-closed）。 |
| `runtimeKey` | string | 必填 | 宿主持久化会话运行态的键（阶段游标 / 暂停 / 完成）。 |

`PeriodicPhase`：

| 字段 | 类型 | 语义 |
|---|---|---|
| `name` | string | 展示名（专注 / 短休息 / 长休息…）。 |
| `kind` | `"focus"` \| `"short_break"` \| `"long_break"` \| `"custom"` | 语义类型。 |
| `state` | `"ALLOW"` \| `"BLOCK"` | 该阶段的时间层状态。 |
| `durationMins` | number | 时长，> 0。 |

**阶段边界半开**：`[phaseStart, phaseEnd)`；边界时刻属于下一阶段。会话总时长 = 周期内阶段总时长 × `cycles` + 插入的长休息；`deadline` 截断。所有阶段（包括休息）都按自身 `state` 走时间层；BLOCK 休息段同样受突破档位约束（`locked` 时没有突破出口）；ALLOW 休息段正常放行。

### 1.9 锁定类型（`lockType`）与六组配置

`lockType` 是「这条规则用哪种锁定模型」的开关；空串 = 阶段 1 旧行为（§1.8 `segments` + `timeModel` 判定，逐位不变）。显式合法值时，类型配置替换旧的 `timeModel` / `segments` 语义。

```js
rule.lockType = "" | "POMODORO" | "GATE" | "SCHEDULE" | "TIMED" | "LIMIT" | "CONTENT"
rule.pomodoro = { periodMins: 5..1440, allowMins: 1..periodMins-1, startAt: "HH:MM" }
rule.gate     = { seconds: 1..3600, incrementSeconds: 0..600, showDigits: boolean,
                  reopen: "every" | "stay" | "once" }   // 缺省 "every" = 每次新开标签页都重新计时
rule.schedule = { direction: "lock" | "allow" }
rule.timed    = { scheduled: boolean, startAt: "HH:MM", durationMins: 1..1440, days: null | [1..7] }
rule.limit    = { dailyMins: 1..1440 }
rule.content  = { keywords: string[], scrollFriction: {
                    enabled: boolean, screens: 1..50,
                    dailyScreens: 0..10000,   // 0 = 不限；缺省 5 × screens
                    dailyLoads: 0..10000 } }  // 0 = 不限
```

| 类型 | 语义 | 归一化缺省（`normalizeRule`） | 归一化后 `timeModel` / `defaultState` / `segments` |
|---|---|---|---|
| `""`（旧） | 阶段 1：`timeModel` + `segments` 判定 | — | 完全保持阶段 1 结果 |
| `POMODORO` | 每 `periodMins` 分钟里前 `allowMins` 分钟放行，其余拦截；每天从 `startAt` 起按墙钟循环 | `periodMins=25`、`allowMins=min(20, periodMins-1)`、`startAt="00:00"` | `PERIODIC` / `ALLOW` / `[]`（只为兼容展示，判定按 `lockType` 走） |
| `GATE` | 每次打开先等 `seconds` 秒才出现「继续」；当天第 n 次等 `seconds + incrementSeconds*(n-1)` | `seconds=10`、`incrementSeconds=0`、`showDigits=true` | `BLACKLIST` / `BLOCK` / `[]` |
| `SCHEDULE` | 周历拖选的 daily 段；`direction=lock` 选中时段拦截，`allow` 选中时段放行 | `direction="lock"` | lock：`BLACKLIST` / `ALLOW` / 段 state=`BLOCK`；allow：`WHITELIST` / `BLOCK` / 段 state=`ALLOW` |
| `TIMED` | 每天固定时刻锁 `durationMins`（`scheduled=true`）+ 规则卡「立即锁定」（运行态） | `scheduled=true`、`startAt="22:00"`、`durationMins=60`、`days=null` | `BLACKLIST` / `ALLOW` / `scheduled` 时一条 daily 段 `[startAt, startAt+durationMins)`（跨天由段语义处理）；`scheduled=false` 时 `[]` |
| `LIMIT` | 每天累计前台使用 `dailyMins` 分钟，用完锁到次日 00:00；没有 M 参数 | `dailyMins=30` | `BLACKLIST` / `ALLOW` / `[]` |
| `CONTENT` | 内容屏蔽：隐藏命中关键词的卡片 + 无限流滚到上限夹住；**不是导航锁**，不生成拦截页、不参与时间层 / 解锁 / 突破，规则启用即生效 | `keywords=[]`、`scrollFriction.enabled=false`、`screens=3`、`dailyScreens=5×screens`、`dailyLoads=0` | `BLACKLIST` / `ALLOW` / `[]`（另带 `content` 配置） |

归一化细节（字段名以源码为准）：

- `normalizeLockType`：`trim().toUpperCase()`；`"NONE"` / `"LEGACY"` / `"OFF"` 与任何非法值都归一成 `""`。
- 数值配置先 `clamp` 到上表范围再取整；`allowMins >= periodMins` 时 clamp 到 `periodMins-1`。
- `_configErrors` 只标记显式非法值：`BAD_POMODORO`（`allowMins >= periodMins`）、`BAD_GATE`（`seconds < 1`）、`BAD_TIMED`（`durationMins < 1`）、`BAD_LIMIT`（`dailyMins < 1`）；`direction` 非法直接回落 `lock`，不记错。
- `normalizeRule` 输出只保留当前类型的 config 键，另外五个删除；`lockType=""` 时六个键全部删除。
- 新类型允许 `segments=[]`；阶段 1 的 `NO_SEGMENTS` 校验只在 `lockType=""` 时保留。
- `TIMED` 的 daily 段由 `timedSegments(cfg)` 生成，`days` 透传；`startAt+durationMins` 超过 24:00 由段语义自动跨天。
- `SCHEDULE` 归一化只保留 `kind="daily"` 段，并把段 `state` 强制改成方向对应的状态（其余段类型丢弃）。
- 新建弹窗的预填值和归一化缺省不完全相同（番茄钟 30/5、倒计时每次 +5 秒、限定时间 60 分）；表单总会把预填值显式写回，最终仍以归一化结果为准。
- 旧规则在 SW 启动 / 存储变化时由 `migrateLegacyRules()` 单向迁移为 v2：旧配额 `timeLimitEnabled` → `LIMIT`、`sessionLimitEnabled` → `POMODORO`、`cooldownEnabled` → `GATE`；一条规则多特性时拆成多条；`hopGuardEnabled` 无 v2 等价语义，丢弃并记日志。`categoryRules` 同期展开为 v2 规则并删除旧键。迁移幂等。

### 1.10 规则 JSON 示例（示例 A）

```json
{
  "id": "r_night_douyin",
  "name": "晚间禁刷抖音",
  "enabled": true,
  "targets": [{ "kind": "domain", "value": "douyin.com", "match": "suffix" }],
  "overrideConfig": { "mode": "locked", "reasonMinChars": 0 },
  "timeModel": "BLACKLIST",
  "defaultState": "ALLOW",
  "segments": [{
    "id": "seg_night",
    "kind": "daily",
    "state": "BLOCK",
    "start": "22:00",
    "end": "07:00",
    "days": null
  }],
  "effectiveFrom": null,
  "effectiveTo": null,
  "unlockConfig": {
    "enabled": true,
    "methods": ["password"],
    "dailyLimit": 1,
    "cooldownMins": 0,
    "exemptionMins": 5,
    "scope": "segment",
    "password": { "algo": "PBKDF2-SHA256", "iterations": 600000, "salt": "…", "hash": "…" }
  },
  "actionConfig": {
    "countdownSeconds": 10,
    "countdownScope": "block",
    "reminder": { "enabled": false, "beforeMins": 5 }
  },
  "protectionConfig": {
    "protectToggle": true,
    "editPolicy": "unlock_required",
    "protectDelete": true,
    "requireAuthForUnlock": true,
    "protectTargets": true,
    "protectTime": true
  },
  "logConfig": { "enabled": true, "includeReasonText": true, "retentionDays": 90 }
}
```

---

## 2. 时间层状态枚举与判定

### 2.1 枚举

```ts
type TimeState = "ALLOW" | "BLOCK" | "INACTIVE";
```

| 状态 | 触发 |
|---|---|
| `INACTIVE` | `enabled=false`；当前本地日期不在 `[effectiveFrom, effectiveTo]`；配置非法（`effectiveFrom > effectiveTo`）；对象命中 `exceptions`（规则不适用，直接不参与判定）。 |
| `BLOCK` | 有效期内，合成后命中任一 BLOCK 段；或没有命中段且 `defaultState=BLOCK`；或系统时间异常且规则命中目标；`PERIODIC` 会话内阶段状态为 BLOCK；`POMODORO` 落在周期拦截段；`GATE` 恒拦；`LIMIT` 当日额度用完；`TIMED` 命中 daily 段或处于「立即锁定」窗口。 |
| `ALLOW` | 有效期内，没有 BLOCK；命中 ALLOW 段；或没有命中段且 `defaultState=ALLOW`；`PERIODIC` 会话外且 `defaultState=ALLOW` / 会话内阶段为 ALLOW；`POMODORO` 落在放行段；`LIMIT` 当日未超额。 |

**原因枚举（`reason`）在阶段 1 基础上增加**：`SEGMENT`（POMODORO 也用它）、`GATE`、`LIMIT`、`UNDER_LIMIT`、`MANUAL_LOCK`。

### 2.2 合成优先级

1. `INACTIVE` 是规则级结果；只看规则是否启用 / 生效日期 / 配置合法，不看段。
2. 在有效期内收集所有命中的段状态。
2. 在有效期内收集所有命中的段状态；对象命中 `exceptions` 的规则不进入这一步（见 §4.1 步骤 1）。
3. 任一命中段为 `BLOCK` → `BLOCK`（多个 BLOCK 合并，不重复提示）。
4. 否则任一命中段为 `ALLOW` → `ALLOW`。
5. 否则 → `defaultState`。
6. `INACTIVE` 不是段状态；段不能把规则变成 `INACTIVE`。
7. `lockType` 非空时由 §2.7 的类型判定接管：`POMODORO` / `GATE` / `LIMIT` 不读 `segments`；`SCHEDULE` / `TIMED` 仍复用上面的段优先级（`TIMED` 的手动锁定覆盖段结果）。

### 2.3 时间层计算伪代码

```ts
type Clock = {
  now(): number;                 // epoch ms
  timezone(): string;            // IANA，默认宿主本地
  anomaly(): null | {            // 宿主时钟监测结果
    code: "clock_backwards" | "clock_jump" | "timezone_changed";
    expectedAt: number;
    actualAt: number;
    detectedAt: number;
  };
  runtime?(key: string): object | null;  // 阶段 2 规则运行态（§2.7 / §6.6）；缺省返回 null
};

type TimeResult = {
  state: "ALLOW" | "BLOCK" | "INACTIVE";
  reason:
    | "DEFAULT" | "SEGMENT" | "EFFECTIVE_FROM" | "EFFECTIVE_TO"
    | "DISABLED" | "CONFIG_ERROR" | "PERIODIC_PHASE" | "PERIODIC_OUTSIDE"
    | "TIME_ANOMALY" | "GATE" | "LIMIT" | "UNDER_LIMIT" | "MANUAL_LOCK";
  segmentId: string | null;
  activeSegmentIds: string[];
  nextChangeAt: number | null;      // 下一次状态可能变化；null = 不会自动变
  naturalUnlockAt: number | null;   // 当前 BLOCK 的自然结束；ALLOW/INACTIVE 为 null
  phase?: { cycle: number; name: string; kind: string; index: number; endsAt: number };
  anomaly: Clock["anomaly"];
};

function evaluateTimeLayer(rule: NormalizedRule, clock: Clock): TimeResult {
  const now = clock.now();
  const anomaly = clock.anomaly();

  if (!rule.enabled) return inactive("DISABLED");

  if (!withinEffectiveRange(rule, now, clock.timezone())) {
    return inactive("EFFECTIVE_FROM" /* 或 EFFECTIVE_TO */);
  }
  if (rule.effectiveFrom && rule.effectiveTo &&
      localDateKey(rule.effectiveFrom) > localDateKey(rule.effectiveTo)) {
    return inactive("CONFIG_ERROR"); // 只提示，不放行
  }

  // 系统时间异常：命中目标的规则一律按 BLOCK，合成层判 TIME_ANOMALY（页面不可突破）
  if (anomaly) {
    return block("TIME_ANOMALY", null, {
      naturalUnlockAt: null,        // 时间不可信，不能给“自动解除”承诺
      nextChangeAt: null,
      anomaly
    });
  }

  const hits: { segment: Segment; state: TimeState; phase?: PhaseInfo }[] = [];
  // 阶段 2：lockType 分派；空串继续走阶段 1 的段判定（一行不改）。
  switch (rule.lockType) {
    case "POMODORO": return pomodoroResult(rule, now, clock);   // §2.7.1
    case "GATE": return block("GATE", null, { nextChangeAt: null, naturalUnlockAt: null });
    case "LIMIT": return limitResult(rule, now, clock);         // §2.7.3
    case "TIMED": {
      const until = manualTimedUntil(rule, clock);              // §2.7.4
      if (until != null && until > now) {
        return block("MANUAL_LOCK", null, { nextChangeAt: until, naturalUnlockAt: until });
      }
      break; // 没有手动锁定 → 继续走 scheduled 段判定
    }
    case "SCHEDULE": break; // 完全复用段判定（§2.7.5）
  }
  for (const seg of rule.segments) {
    const hit = evaluateSegment(seg, now, clock.timezone());
    if (hit) hits.push(hit);
  }

  let state: TimeState = rule.defaultState;
  let reason = "DEFAULT";
  const blockHits = hits.filter(h => h.state === "BLOCK");
  if (blockHits.length) {
    state = "BLOCK"; reason = "SEGMENT";
  } else if (hits.length) {
    state = "ALLOW"; reason = "SEGMENT";
  }

  const activeSegmentIds = hits.map(h => h.segment.id);
  const nextChangeAt = computeNextChange(rule, now, state, clock);
  const naturalUnlockAt = state === "BLOCK"
    ? (reason === "SEGMENT" ? earliestBlockEnd(blockHits, now, clock) : null)
    : null;

  return { state, reason, segmentId: blockHits[0]?.segment.id ?? null,
           activeSegmentIds, nextChangeAt, naturalUnlockAt,
           phase: phaseOfHits(hits), anomaly: null };
}
```

`computeNextChange` 的做法：收集未来候选边界（段开始 / 段结束 / 跨天段的次日边界 / 周期阶段结束 / 周期会话开始或 deadline / `effectiveFrom` / `effectiveTo`），按升序逐个用「边界 + 1ms」重新判定；返回第一个状态与当前不同的边界。最多向后扫描 366 天；找不到返回 `null`。`ALLOW → BLOCK` 的边界同样要返回，倒计时 / 提醒使用它。

阶段 2 的 6 类锁定先走 §2.7.6 的分派：`POMODORO` / `LIMIT` 直接返回类型判定的 `nextChangeAt`，`GATE` 恒 `null`，`TIMED` 有手动锁时返回 `until`；`SCHEDULE` 与无手动锁的 `TIMED` 才用上面的边界扫描。

### 2.4 段判定伪代码

```ts
function evaluateSegment(seg, now, tz) {
  switch (seg.kind) {
    case "once": {
      if (now < seg.startAt || now >= seg.endAt) return null;
      return { segment: seg, state: seg.state };
    }
    case "daily": {
      if (!dayMatchesYesterday(seg, now, tz) && !dayMatchesToday(seg, now, tz)) return null;
      if (activeDaily(seg, now, tz)) return { segment: seg, state: seg.state };
      return null;
    }
    case "dates": {
      for (const d of seg.dates) {
        if (activeOnDate(seg, d, now, tz)) return { segment: seg, state: seg.state };
      }
      return null;
    }
    case "periodic": {
      const p = resolvePeriodicPhase(seg, now, tz); // 见 §3
      if (!p) return null;                            // 会话外 → 交给 defaultState
      return { segment: seg, state: p.phase.state, phase: p };
    }
  }
}

// 当日段：end <= start 视为跨天；跨天段用「开始日 + 次日凌晨」两段判定
function activeDaily(seg, now, tz) {
  const today = localDateKey(now, tz);
  const mins = localMinutes(now, tz);
  const start = hhmmToMins(seg.start), end = hhmmToMins(seg.end);
  if (start === end) return true;                    // 00:00–00:00 = 全天
  if (end > start) {
    return (seg.days == null || seg.days.includes(isoDow(today)))
        && mins >= start && mins < end;
  }
  // 跨天：今天开始的后半段（mins >= start），或昨天开始的前半段（mins < end）
  const startedToday = (seg.days == null || seg.days.includes(isoDow(today)))
        && mins >= start;
  const startedYesterday = (seg.days == null || seg.days.includes(isoDow(addDays(today, -1))))
        && mins < end;
  return startedToday || startedYesterday;
}
```

边界：开始时刻算命中；结束时刻算不命中。因此 `15:15:00.000` 立即回到 BLOCK（白名单窗口结束立即拦截）。

### 2.5 周期（PERIODIC）阶段解析

```ts
function resolvePeriodicPhase(seg, now, tz) {
  const session = sessionWindow(seg, now, tz);   // 今天（或昨天，若 crossDay）的锚点
  if (!session) return null;                     // 会话外 → defaultState
  const deadline = session.deadlineAt;
  if (now < session.startAt) return null;
  if (deadline != null && now >= deadline) return null;

  const elapsedMs = now - session.startAt;       // 默认 wall-clock；暂停由 runtime 扣除
  const timeline = buildPhaseTimeline(seg, session); // 预计算 [start,end) 列表
  const hit = timeline.find(p => now >= p.startAt && now < p.endAt);
  if (!hit) return null;                         // 完成全部 cycle 或超出 deadline
  if (deadline != null && now >= deadline) return null;
  return hit;
}

// 一次会话的时间线（墙钟）
function buildPhaseTimeline(seg, session) {
  const out = [];
  let t = session.startAt;
  for (let cycle = 1; cycle <= seg.cycles; cycle++) {
    for (const phase of seg.phases) {
      out.push({ ...phase, cycle, startAt: t, endAt: t + phase.durationMins * 60000 });
      t += phase.durationMins * 60000;
    }
    if (seg.longBreakEvery > 0 && cycle % seg.longBreakEvery === 0 && seg.longBreak) {
      out.push({ ...seg.longBreak, cycle, startAt: t, endAt: t + seg.longBreak.durationMins * 60000 });
      t += seg.longBreak.durationMins * 60000;
    }
  }
  if (session.deadlineAt != null) {
    for (const p of out) p.endAt = Math.min(p.endAt, session.deadlineAt);
  }
  return out.filter(p => p.startAt < p.endAt);
}
```

**运行态（由宿主持久化，`runtimeKey` 标识）**

```ts
type PeriodicRuntime = {
  date: string;              // 会话归属本地日期
  startedAt: number;         // 实际开始（锚点或手动开始）
  pausedAt: number | null;   // 暂停时刻
  pausedTotalMs: number;     // 累计暂停
  completedAt: number | null;
  interruptedAt: number | null;
  interruptReason: string;
  phaseBounds: { index: number; startAt: number; endAt: number }[]; // 首次启动时固化
  clockAnomalyAt: number | null;
};
```

- **暂停**：`pausedAt != null` 时时间线冻结在 `pausedAt`；恢复时把暂停时长累加进 `pausedTotalMs`，后续阶段整体平移。暂停期间按当前阶段状态处理（BLOCK 仍然拦；ALLOW 仍然放行）。
- **系统休眠 / 唤醒**：默认 wall-clock，唤醒后按真实时间重新定位；若跨过多个阶段，不补交互，只记录 `skippedPhases`。可选 `active_time` 语义（只累计前台活动时长），由宿主开关决定，v1 默认 wall-clock。
- **跨天会话**：`crossDay=true` 且当前时间在 `[startAt, startAt+总时长)` 的次日凌晨时，会话归属前一天；会话记录带 `date`。
- **手动改系统时间**：宿主时钟监测发现回拨 / 跳变 → `anomaly()` 非空。`onClockAnomaly="block"` 时按 fail-closed 处理；`"pause"` 时冻结会话并提示，时间修正后继续。不得静默把阶段往前推。
- **完成 / 中断**：完成全部周期或到达 deadline → `completedAt`；提前中断 → `interruptedAt` + 原因。会话记录见 §6。

### 2.6 注入时钟

```ts
const clock = createClock({
  now: () => fakeNow,
  timezone: () => "Asia/Shanghai",
  anomaly: () => null,
});
```

- 生产环境：`createClock()` 读 `Date.now()` + `Intl.DateTimeFormat().resolvedOptions().timeZone`；异常检测由宿主适配层实现（持久化 `lastSeenAt` + `performance.now()` 单调增量；回拨 > 2 分钟、跳变 > 10 分钟、时区变化 → 异常）。
- 测试环境：直接传固定时刻 / 固定时区 / 人工异常。**所有时间逻辑不得直接调用 `Date.now()` 或 `new Date()` 作为判定输入。**
- 阶段 2 新增 `runtime`：`createClock({ now, timezone, anomaly, runtime })`；`runtime` 可以是 `(key) => object | null` 或对象映射，时间层用 `limit_<id>` / `gate_<id>` / `timed_<id>` 读取运行态（§6.6）。不传时一律返回 `null`（按 0 秒 / 第 1 次打开 / 无手动锁处理）。
- 时区：段 `timezone` 缺省宿主本地；v1 只保证宿主本地时区正确。DST 不存在时刻顺延到之后第一个有效时刻，重复时刻取较早者；测试覆盖。
- 时钟异常时：命中的规则按 `BLOCK` + `TIME_ANOMALY`，由合成层判为 `TIME_ANOMALY`（页面不可突破），展示「系统时间异常」提示与修复指引；`naturalUnlockAt=null`（不承诺自动解除）。

### 2.7 锁定类型判定（阶段 2）

`evaluateTimeLayer` 在 `enabled` / 生效日期 / 时钟异常检查之后、收集段之前按 `lockType` 分派；`lockType=""` 继续走 §2.3 的段判定。时钟注入新增 `runtime(key)`（§2.3 `Clock` 扩展为可带 `runtime`），运行态键前缀见 §6.6。

#### 2.7.1 POMODORO

```
anchor = hhmmToMins(startAt)            // 缺省 0
todMs  = 本地墙钟「当天毫秒」（时*3600+分*60+秒）*1000 + 毫秒
elapsed = ((todMs - anchor*60000) % DAY_MS + DAY_MS) % DAY_MS   // DAY_MS = 86400000
pos = elapsed % (periodMins*60000)
allow = pos < allowMins*60000
state = allow ? ALLOW : BLOCK，reason = "SEGMENT"
nextChangeAt = 墙钟 todMs + (allow ? allowMs - pos : periodMs - pos) 对应的绝对时刻
naturalUnlockAt = BLOCK ? nextChangeAt : null
```

- 用 `now` 的秒 / 毫秒把边界算到毫秒；边界都落在整分钟（配置是整分钟 + 起点 `HH:MM`）。
- 跨天 / DST 都按本地墙钟分钟算：DST 重复时段取 `now` 之后那一次，不存在的时刻顺延到之后第一个有效分钟。
- `scanTransitions` 不用于 POMODORO，直接给 `nextChangeAt`。

#### 2.7.2 GATE

- 始终 `state="BLOCK"`、`reason="GATE"`、`nextChangeAt=null`、`naturalUnlockAt=null`。
- 等待秒数不在时间层算；由合成层读运行态 `clock.runtime("gate_<ruleId>|<站点家族>")` 算（§4.5）。
- 合成层还有两种免计时运行态：`stay` 读 `clock.runtime("gatesess_<ruleId>")`（当前停留的站点家族），`once` 读 `clock.runtime("gatepass_<ruleId>|<站点家族>")`（当天已拦过）。命中就按 `ALLOW` 放行，不进闸门页。

#### 2.7.3 LIMIT

- 运行态：`clock.runtime("limit_<ruleId>")` → `{ date: "YYYY-MM-DD", secs: number }`；没有运行态视为 0 秒。
- `date === 今天` 且 `secs >= dailyMins*60` → `BLOCK`，`reason="LIMIT"`，`nextChangeAt = naturalUnlockAt = 次日 00:00`（本地）。
- 否则 `ALLOW`，`reason="UNDER_LIMIT"`，`nextChangeAt=null`、`naturalUnlockAt=null`。
- 跨日归零由读运行态时「日期不符按 0 秒」实现；额度只由 `secs` 决定，不看窗口。

#### 2.7.4 TIMED

1. 先按 §2.3 的段判定跑 `scheduled` 段（`normalizeRule` 已把「每天 HH:MM 锁 N 分钟」翻译成一条 daily 段）。
2. 再读 `clock.runtime("timed_<ruleId>")`：若 `until > now` → 强制 `BLOCK`、`reason="MANUAL_LOCK"`、`nextChangeAt = naturalUnlockAt = until`，覆盖段结果。
3. 否则沿用段结果（含 `scanTransitions` 给的 `nextChangeAt` / `naturalUnlockAt`）。
4. `scheduled=false` 且没有手动锁 → `segments=[]`、`defaultState=ALLOW` → `ALLOW`。

#### 2.7.5 SCHEDULE

- 完全复用现有段判定（`evalCore` / `scanTransitions`），不做新逻辑；`normalizeRule` 已按 `direction` 把段 `state` 写好、把 `defaultState` 定好。

#### 2.7.6 下一变化 / 能否自然解除 / 采样

- `canEverLeaveBlock(rule)`：`GATE` / `LIMIT` → `false`（闸门永远拦；限时的解除时刻由时间层直接给 `naturalUnlockAt`，不需要扫描）；`POMODORO` → `true`；其它类型沿用阶段 1 判断（默认 BLOCK 且没有 ALLOW 段 / `effectiveTo` 等）。
- `computeNextChange(rule, now, clock)`：`POMODORO` → `pomodoro.nextChangeAt`；`GATE` → `null`；`LIMIT` → `limit.nextChangeAt`；`TIMED` 有手动锁 → `until`，否则段扫描；`SCHEDULE` → 段扫描；`lockType=""` 路径一行不改。
- `sampleRuleState(rule, clock, now, cache)`（`rule-unlock` 的 14 天采样）：`lockType` 为 `POMODORO` / `GATE` / `LIMIT` 时**退回 `evaluateTimeLayer`**（这三类判定不来自 `segments`，段采样会失真）；同一次遍历内用「等价状态」缓存（POMODORO 按墙钟分钟、GATE 只看生效日期、LIMIT 看当天日期 + 运行态秒数）避免重复判定。`SCHEDULE` / `TIMED` / `lockType=""` 仍走轻量段采样；`TIMED` 额外检查 `timed_<id>` 的 `until > now` → `BLOCK`。
- 采样时钟透传 `runtime(key)`，保证额度 / 次数 / 手动锁与真实判定同一口径；时钟异常时仍 fail-closed 按 `BLOCK` 采样。

---

## 3. 突破限制与保护逻辑

### 3.1 `locked` 档必须提供的保护

| # | 保护 | 判定 / 行为 |
|---|---|---|
| 1 | 规则开关保护 | `overrideConfig.mode==="locked"`：关闭规则必须通过 `ENGINE_RULE_AUTH` token；否则拒绝并记录。 |
| 2 | 修改保护 | `locked` 规则的任何内容变化（保存 / 删除 / 关闭 / 改名 / 对象 / 时间 / 动作 / 解锁能力 / 降低档位）都要 token；加严也要。`open` / `reason` 档不受此保护。 |
| 3 | 拦截出口保护 | `locked` 的 BLOCK 拦截页不出现突破按钮；`blockPage.overrideAllowed=false`、`overrideMode="locked"`。 |
| 4 | 提前解锁 | 可配置密码 / 模拟缴费 / 限时豁免 / 管理员；受每日次数 + 冷却限制。 |
| 5 | 解锁作用域 | 只影响「本次 / 本时段」结果，不修改 `segments` / `enabled` / `defaultState`，不关闭规则。 |
| 6 | ALLOW 段保护 | `locked` 规则在 ALLOW 段正常放行，但开关 / 删除 / 修改仍受保护。 |
| 7 | 密码存储 | 只存 `v3:` 哈希；日志 / 导出不得包含明文。 |
| 8 | 缴费模拟 | 只调用 `requestMockPayment()`；不接真实支付，不校验真实收款。 |
| 9 | 无密码的旧 locked 数据 | 无法验密码 → 允许编辑 / 删除 / 关闭（`console.warn`，不写 auth），避免锁死；新建 / 改成 `locked` 必须已有密码 hash，否则 `error:"noPassword"`。 |
| 10 | 闸门页出口 | 纯 `GATE` 页面没有突破卡 / 提前解锁卡 / 动作区，`blockPage.gate` 非空、`overrideAllowed=false`；只有等满 `endsAt` 后 `ENGINE_OPEN` 才放行（§4.5）。 |

### 3.2 提前解锁流程

```ts
type UnlockContext = {
  now: number;
  localDate?: string;            // 本地日期，可省略（由注入时钟推）
  successCountToday: number;
  lastSuccessAt: number | null;
  timeState: "ALLOW" | "BLOCK" | "INACTIVE";  // 当前时间层，只有 BLOCK 才可解锁
  naturalUnlockAt: number | null;
  host: {
    verifyPassword(hash, input): Promise<boolean>;
    requestMockPayment(req): Promise<{ ok: boolean; receiptId?: string }>;
    verifyAdminToken(tokenHash, token): Promise<boolean>;
  };
};

async function attemptEarlyUnlock(rule, method, credential, ctx): Promise<UnlockResult> {
  if (!rule.unlockConfig.enabled) return fail("UNLOCK_DISABLED");
  if (!rule.unlockConfig.methods.includes(method)) return fail("METHOD_NOT_ALLOWED");
  if (ctx.timeState && ctx.timeState !== "BLOCK") return fail("NOT_LOCKED");
  if (ctx.successCountToday >= rule.unlockConfig.dailyLimit) return fail("DAILY_LIMIT");
  if (ctx.lastSuccessAt && ctx.now < ctx.lastSuccessAt + rule.unlockConfig.cooldownMins * 60000)
    return fail("COOLDOWN", { retryAt: ... });

  switch (method) {
    case "password":
      if (!rule.unlockConfig.password) return fail("NO_PASSWORD");
      if (!await ctx.host.verifyPassword(rule.unlockConfig.password, credential.password))
        return fail("BAD_CREDENTIAL");
      break;
    case "payment_mock":
      if (!rule.unlockConfig.paymentMock?.enabled) return fail("DISABLED");
      const pay = await ctx.host.requestMockPayment({ ruleId: rule.id, priceLabel: ... });
      if (!pay.ok) return fail("PAYMENT_CANCELLED");
      break;
    case "timed_exemption":
      if (!rule.unlockConfig.timedExemption?.enabled) return fail("DISABLED");
      break;
    case "admin":
      if (!await ctx.host.verifyAdminToken(...)) return fail("BAD_ADMIN_TOKEN");
      break;
  }

  const naturalEnd = ctx.naturalUnlockAt ?? currentBlockNaturalEnd(rule, ctx.now);
  const until = Math.min(naturalEnd ?? Infinity,
                         ctx.now + rule.unlockConfig.exemptionMins * 60000);
  return {
    ok: true,
    grant: {
      ruleId: rule.id, method, grantedAt: ctx.now, until,
      scope: rule.unlockConfig.scope, exemptionMins: rule.unlockConfig.exemptionMins,
      localDate: ctx.localDate,
      // 不修改规则本身
    },
    counted: true,
  };
}
```

- 成功解锁生成 `UnlockGrant`，只保存在存储 / 内存；TTL = `min(naturalEnd, now + exemptionMins)`。
- 只有当前时间层确实是 `BLOCK` 才允许提前解锁；当前 `ALLOW` / `INACTIVE` / 已有有效 grant 时返回 `NOT_LOCKED`，不消耗次数。
- 系统时间异常（`TIME_ANOMALY`）时提前解锁没有意义：宿主在调用前直接返回 `{ok:false,error:"TIME_ANOMALY"}`，不消耗次数，拦截页不展示解锁入口。
- 合成判定时，若某规则当前 BLOCK 但存在有效 grant，则该规则结果改为 `ALLOW`，`reason="EARLY_UNLOCK"`，`nextChangeAt` 改成 grant 到期时刻（不是本段原结束时间）；`naturalUnlockAt` 仍保留（用于提示）。`locked` 档的保护不因 grant 解除。
- 每日次数按「规则 + 本地日期」计数，跨天归零；冷却按上次成功时刻，可跨天继续生效。
- 闸门规则（`lockType=GATE`）的拦截页不显示提前解锁入口（等够时间本来就放行）；其余 4 类锁定与旧规则照旧。
- 失败原因枚举（`UNLOCK_ERROR`）：`UNLOCK_DISABLED` / `METHOD_NOT_ALLOWED` / `NOT_LOCKED` / `DAILY_LIMIT` / `COOLDOWN` / `BAD_CREDENTIAL` / `PAYMENT_CANCELLED` / `NO_PASSWORD` / `DISABLED` / `BAD_ADMIN_TOKEN`；`TIME_ANOMALY` 由宿主额外拒绝。失败可重试（冷却内显示剩余秒数），不是终态。

### 3.3 规则变更保护（纯函数）

```ts
type GuardResult = {
  allowed: boolean;
  needsUnlock: boolean;
  violations: ("DISABLE" | "DELETE" | "RELAX_TIME" | "CHANGE_TARGETS"
             | "LOWER_OVERRIDE" | "ADD_UNLOCK" | "CONTENT_CHANGE")[];
  impact: { blockWindowsRemoved: { start: number; end: number }[] };
};

function guardRuleChange(before, after, clock, opts): GuardResult;
```

- `before.overrideConfig.mode !== "locked"` → 允许（`open` / `reason` 档改设置不要密码）。
- `locked` 规则内容哈希相同 → 允许（无变化）。
- 删除规则（`after === null`）→ 需解锁（`DELETE`）。
- `after.enabled === false` → 需解锁（`DISABLE`）。
- 其它内容变化 → 需解锁，并按实际变化给出 `violations`：
  - 时间签名变化且采样窗口内移除了 BLOCK 时段 → `RELAX_TIME`；系统时间异常时无法证明只是加严，直接 `RELAX_TIME`（fail-closed）。
  - 目标集合缩小，或**增加对象白名单 exception** → `CHANGE_TARGETS`。
  - 突破档位降低（`locked` → `reason` / `open`）→ `LOWER_OVERRIDE`。
  - 提前解锁能力增加（增加 method / 提高 `dailyLimit` / 降低 `cooldownMins` / 延长 `exemptionMins`）→ `ADD_UNLOCK`。
  - 以上都不命中但内容确实变了（改名、动作、保护配置、加严等）→ `CONTENT_CHANGE`，仍要 token。
- `timeSignature`（时间签名）包含 `lockType` 与六组类型配置，因此改 `allowMins` / `seconds` / `dailyMins` 这类类型参数也会被当作时间语义变化，不会被误判成「时间没变 = 加严」。
- 返回的 `impact.blockWindowsRemoved` 用于「编辑前提示影响哪些时段」；删除 / 关闭时返回当前全部 BLOCK 区间，时钟异常时返回空数组（不编造）。
- 授权令牌 TTL 2 分钟、与 `ruleId` 绑定；`guardRuleChange` 本身不做 I/O。

### 3.4 拦截页突破出口判定

```ts
function blockPagePolicy(rule, decision) {
  const cfg = overrideConfigOf(rule);        // 旧数据也按迁移规则推导
  const anomaly = decision === "TIME_ANOMALY";
  const mode = anomaly ? "locked" : cfg.mode;
  const allowed = !anomaly && mode !== "locked";
  return {
    overrideAllowed: allowed,
    overrideMode: mode,
    overrideRequireReason: allowed && mode === "reason",
    overrideReasonMinChars: allowed && mode === "reason" ? cfg.reasonMinChars : 0,
    showUnlock: !anomaly && !!rule.unlockConfig.enabled,
  };
}
```

多规则时页面级档位由合成层用 `mergeOverrideMode(blocking)` 取最严（`locked > reason > open`）；`TIME_ANOMALY` 页面固定 `overrideAllowed=false, overrideMode="locked"`。纯闸门页面的 `overrideAllowed=false` 由合成层的 `blockPage` 直接给出（§4.5），`blockPagePolicy` 仍只负责单条规则的档位判定。

---

## 4. 两层状态合成判定

### 4.1 判定顺序

1. 找出命中目标对象的所有 `enabled` 规则：`targets` 命中且**不在 `exceptions` 里**（对象层由宿主适配层完成）。命中 exception 的对象直接排除这条规则，但仍参与其它规则的判定。
2. 逐条计算时间层状态；有有效 grant 且当前 `BLOCK` 的规则改为 `ALLOW` + `reason="EARLY_UNLOCK"`（只改本次结果，不改规则）。
3. 系统时间异常且存在命中规则 → 决策 `TIME_ANOMALY`，页面不可突破；否则任一规则 `BLOCK` → `NORMAL_BLOCK`；否则 `ALLOW`。
4. 页面级突破档位由所有 `BLOCK` 规则合并：任一 `locked` → `locked`；否则任一 `reason` → `reason`；否则 `open`。`TIME_ANOMALY` 固定 `locked`。
5. `locked` 页面不生成动作计划（没有突破出口，倒计时 / 原因永远不可达）；`open` / `reason` 页面的动作计划只包含倒计时 / 提醒，突破成功后执行。
6. `ALLOW` 且规则配了 `countdownScope="allow"|"both"` 时执行放行前倒计时。
7. 同一打开请求只生成一条主记录，各规则判定作为明细；`ALLOW` 不能覆盖 `BLOCK`。
8. 拦截页只展示一次，列出所有命中规则及各自突破档位 / 解锁条件。
9. 多规则自然解锁 = 所有命中 BLOCK 的规则都解除（取最晚 `naturalUnlockAt`）；任一规则不会自动解除则 `naturalUnlockAt=null`。
10. 突破 / 打开写入的 bypass 只对 `ALLOW` / `NORMAL_BLOCK` 生效，`TIME_ANOMALY` 永远不认；规则保存 / 删除 / 开关后清空。
11. 每条判定明细带 `lockType`；页面级 `gate` 只在「所有命中 BLOCK 的规则都是 `GATE`」时生成（§4.5）。混合页面 `gate=null`，按真实锁定处理（突破 / 解锁按页面档位）。
12. 纯闸门页面不生成动作计划、不列提前解锁入口；唯一出口是等满 `gate.endsAt` 后 `ENGINE_OPEN`。

### 4.2 合成伪代码

```ts
type Decision = {
  requestId: string;
  target: TargetRef;
  now: number;
  decision: "ALLOW" | "NORMAL_BLOCK" | "TIME_ANOMALY";
  matched: RuleDetail[];            // 所有命中的 enabled 规则（含 INACTIVE / ALLOW）
  blocking: RuleDetail[];           // 时间层 BLOCK 的规则
  actions: ActionPlan;              // { countdownSeconds, reminder, steps }
  anomaly: null | ClockAnomaly;
  details: RuleDetail[];            // 内部明细（带规则引用）
  log: OpenRequestRecord;           // 唯一主记录
  blockPage: BlockPageModel | null; // 仅拦截时；纯闸门页含 gate（§4.5）
  overrideApplied?: boolean;        // applyOverride 后置 true
  unlockGrant?: Grant;
};

type RuleDetail = {
  ruleId, ruleName, lockType, timeModel,
  state: "ALLOW" | "BLOCK" | "INACTIVE",
  reason, segmentId,
  naturalUnlockAt, nextChangeAt, phase,
  override: { mode: "open"|"reason"|"locked", reasonMinChars: number },
  unlock, anomaly, grant,
};

function evaluateOpenRequest(opts): Decision {
  const { target, rules, clock, grants, unlockUsage } = opts;
  const now = clock.now();
  const anomaly = clock.anomaly();
  const requestId = opts.requestId || makeRequestId(now);
  const matched = rules.map(ensureRule)
    .filter(r => r.enabled !== false && ruleAppliesToTarget(r, target));

  const details = matched.map(rule => {
    let t = evaluateTimeLayer(rule, clock);
    let grant = null;
    if (t.state === "BLOCK") {
      grant = grantFor(grants, rule.id, now);
      if (grant) {
        // grant 到期后回到 BLOCK：下一切换看 grant.until。
        t = { ...t, state: "ALLOW", reason: "EARLY_UNLOCK",
              nextChangeAt: grant.until };
      }
    }
    return {
      ruleId: rule.id, ruleName: rule.name, lockType: rule.lockType || "",
      timeModel: rule.timeModel,
      state: t.state, reason: t.reason, segmentId: t.segmentId,
      naturalUnlockAt: t.naturalUnlockAt, nextChangeAt: t.nextChangeAt,
      phase: t.phase || null, override: overrideOf(rule),
      unlock: unlockInfo(rule, unlockUsage, now, clock),
      anomaly: t.anomaly || null, grant, rule,
    };
  });

  // 系统时间异常：命中规则一律 fail-closed，页面不可突破
  if (anomaly && matched.length) {
    details.forEach(d => {
      d.state = "BLOCK"; d.reason = "TIME_ANOMALY";
      d.naturalUnlockAt = null; d.nextChangeAt = null; d.anomaly = anomaly;
      d.unlock = { enabled: false, methods: [], remainingToday: 0 };
    });
    return finish({ decision: "TIME_ANOMALY", details, requestId, now, target,
                    anomaly, pageShown: true });
  }

  const blocking = details.filter(d => d.state === "BLOCK");
  return finish({
    decision: blocking.length ? "NORMAL_BLOCK" : "ALLOW",
    details, requestId, now, target, anomaly,
    pageShown: blocking.length > 0,
  });
}

function finish(base) {
  const { decision, details, requestId, now, target, anomaly, pageShown } = base;
  const blocking = details.filter(d => d.state === "BLOCK");
  const pageMode = mergeOverrideMode(blocking); // locked > reason > open
  let actions = emptyActionPlan();
  if (decision === "ALLOW") {
    actions = mergeActionPlans(details, "ALLOW");
  } else if (decision === "NORMAL_BLOCK" && pageMode.mode !== "locked") {
    // 页面级 locked 没有突破出口，后续倒计时 / 动作不可达，不生成动作计划。
    actions = mergeActionPlans(details, "NORMAL_BLOCK");
  }
  const log = makeOpenRequestRecord({ requestId, now, target, decision, details, anomaly, pageShown });
  const out = { requestId, target, now, decision, matched: details, blocking,
                actions, anomaly, details, log };
  out.blockPage = pageShown ? makeBlockPageModel(out) : null;
  return out;
}

// 用户点了「突破限制」：二次校验原因，通过后写日志并返回后续动作。
function applyOverride(decision, { now, reason }) {
  if (!decision || decision.decision !== "NORMAL_BLOCK") {
    return { ok: false, error: "OVERRIDE_NOT_ALLOWED" };
  }
  const page = decision.blockPage || {};
  if (page.overrideMode === "locked" || page.overrideAllowed === false) {
    return { ok: false, error: "OVERRIDE_NOT_ALLOWED" };
  }
  let r = String(reason || "").trim();
  if (page.overrideMode === "reason") {
    const min = Math.max(0, Number(page.overrideReasonMinChars) || 0);
    if (!r || r.length < min) return { ok: false, error: "reasonTooShort", minChars: min };
  } else {
    r = ""; // open：点了直接打开，原因留空
  }
  decision.overrideApplied = true;
  decision.log.overrideAttempted = true;
  decision.log.overrideResult = "allowed";
  decision.log.override = { reason: r, ruleIds: decision.blocking.map(d => d.ruleId) };
  decision.log.finalOutcome = "OPENED_AFTER_OVERRIDE";
  decision.log.userActions.push({ action: "override_attempt", ts: now, result: "allowed" });
  decision.actions = mergeActionPlans(decision.details, "NORMAL_BLOCK");
  return { ok: true, actions: decision.actions, requireReason: page.overrideMode === "reason" };
}
```

### 4.3 合并规则

| 场景 | 结果 |
|---|---|
| 同对象多条规则：一条 `locked` BLOCK + 一条 `open` / `reason` BLOCK | 决策 `NORMAL_BLOCK`；页面级 `locked`；只出一个拦截页；列出两条；其它规则不重复弹窗；没有突破入口。 |
| 一条 ALLOW + 一条 BLOCK | `NORMAL_BLOCK`（ALLOW 不覆盖 BLOCK）。 |
| 一条 INACTIVE + 一条 ALLOW | `ALLOW`。 |
| 所有 BLOCK 都是 `open` | 页面 `open`；可突破；突破后执行合并后的动作。 |
| 多条 BLOCK：无 `locked`、至少一条 `reason` | 页面 `reason`；必须填写原因，字数门槛取最严。 |
| `locked` + `open` / `reason` | 页面 `locked`；只留自然解锁 / 提前解锁。 |
| 时间异常 + 命中规则 | `TIME_ANOMALY`；页面 `locked`；无突破、无提前解锁入口。 |
| 同一请求多次判定（页面刷新 / 回退） | 复用 / 新建一条请求记录；`pageShownCount ≤ 1`；不得生成多个拦截页实例。 |
| 多条规则同时 BLOCK，自然解锁时间 | 取「最后一条规则解除」的时刻；任一命中规则不会自动解除（`naturalUnlockAt=null`）→ 页面不承诺自然解锁时间。 |
| 突破 / 打开后再次导航 | 写入 bypass：普通打开 60 秒，突破后 30 分钟；只对 `ALLOW` / `NORMAL_BLOCK` 生效，`TIME_ANOMALY` 永远不认；规则变更清空。 |
| 提前解锁 grant 生效 | 该规则 `ALLOW` + `EARLY_UNLOCK`；其它规则仍按各自状态；`locked` 档保护不因 grant 解除。 |
| 纯闸门页面（所有 BLOCK 都是 `GATE`） | `NORMAL_BLOCK`；`blockPage.gate={seconds,showDigits,endsAt,ruleIds,passes}`；`overrideAllowed=false`；无突破 / 解锁 / 动作；等满后 `ENGINE_OPEN`。 |
| 多条闸门规则 | `seconds` 取各规则等待的最大值；`showDigits` 任一 `false` → `false`；`ruleIds` 列出全部；打开次数按「规则 + 站点」各自运行态取。 |
| GATE + 非 GATE 同时 BLOCK | `gate=null`；真实锁定优先，按普通拦截页处理（突破 / 解锁按页面档位，不再展示闸门卡）。 |
| 时间异常 + 闸门规则 | `gate=null`；`TIME_ANOMALY`；无突破、无提前解锁。 |

### 4.4 动作层合并

- `countdownSeconds = max(适用规则的 countdownSeconds)`；按决策看 `countdownScope`：`ALLOW` 看 `allow` / `both`，`NORMAL_BLOCK` 看 `block` / `both`。
- `reminder` 取 `beforeMins` 最早的一条；只提醒，不改判定。
- 页面级 `locked`：`actions = { countdownSeconds: 0, reminder: null, steps: [] }`，只显示提前解锁入口。
- 突破成功：重新合并 `NORMAL_BLOCK` 的动作；有步骤 → 拦截页切到动作页，没有步骤 → 直接 `ENGINE_OPEN`。
- 放行（`ALLOW`）但有 `allow` / `both` 倒计时：进动作页，倒计时结束后 `ENGINE_OPEN`。
- 倒计时期间页面关闭 / 用户取消 → 终态 `CANCELLED`，不打开目标。
- 原因不足（`reason` 档）→ 内联错误 + 可重试，不进入终态。

### 4.5 闸门页面（`lockType=GATE`）

- 生成条件：命中 BLOCK 的规则**全部**是 `lockType="GATE"`；任一非 GATE → `gate=null`（真实锁定优先）。
- `blockPage.gate`：

```js
{ seconds: number, showDigits: boolean, endsAt: number, ruleIds: string[],
  passes: Array<{ ruleId: string, mode: "stay" | "once", family: string }> }
```

- `seconds = max(base + incrementSeconds*(opens-1), base)`：`base / incrementSeconds / showDigits` 取规则 `gate` 配置；`opens` 取 `clock.runtime("gate_<ruleId>|<站点家族>")` 的当天次数（缺省 1，跨日按 1；没有分桶 key 时回退旧版 `gate_<ruleId>`，升级当天的旧计数不清零）。多规则取 `max(seconds)`；`showDigits` 任一 `false` → `false`。
- **站点家族**：同一条规则下「同一网站及其所有子域名」共用一个 key（`ruleSiteFamily`）。`baidu.com` / `tieba.baidu.com` / `www.baidu.com` 都是 `baidu.com`；`*.x.com` 取 `x.com`；`*.*` / `*porn*` 这类没有明确家族的通配按主机名分开。**打开次数按「规则 + 站点」分桶，不同网站不再互相叠加**（百度第 2 次是 5+2 秒，哔哩哔哩第 1 次仍是 5 秒）。
- **重新计时方式 `reopen`**：`every`（缺省，每次新开标签页都计时）/ `stay`（一直待在该站点家族里就免计时，切到别的网站再回来重新计时）/ `once`（每个站点每天第一次拦过之后，当天直接打开）。`stay` / `once` 的免计时状态由 `passes` 描述，`ENGINE_OPEN` 等满后写入。
- `endsAt = now + seconds*1000`；SW 在请求记录里固定它，轮询 / 重算不会把倒计时往后推（命中规则集变了才换新的）。
- 页面级 `overrideAllowed=false`，不生成动作计划、不列提前解锁；`applyOverride` 对闸门页返回 `{ok:false,error:"OVERRIDE_NOT_ALLOWED"}`。
- `TIME_ANOMALY` 页面 `gate=null`，按 fail-closed 处理。
- 闸门次数只由真实导航累加（§6.6）；心跳 / `enforceOpenTabs` 不处理纯闸门页面，避免每分钟把次数 +1、把标签页反复拉走。
- `stay` 会话清空时机：任何真实顶层导航的目标不属于该规则的站点家族时清掉（切到别的网站 = 切出去）；换页 / 新开同一站点标签页不清。会话存 `chrome.storage.session`（无 session 存储时退回 local 私有前缀），浏览器重启 = 重新计时。
- `once` 标记按本地日有效，切出去再回来当天仍然免计时；隔天重新拦一次。

---

## 5. 示例 A–I 判定走查

> 统一时钟：2026-10-24（周六，`Asia/Shanghai`）。示例只展示关键判定；实际实现必须由同一套 `evaluateTimeLayer` / `evaluateOpenRequest` 产出。示例 E–I 是阶段 2 的 6 类锁定，与 `tools/rule-engine-walkthrough.js` 的断言一一对应。
> 「自然解锁时间」= 当前 BLOCK 结束、状态变为 ALLOW 的时刻；「提前解锁条件」= 规则 `unlockConfig` 的方法 + 次数 + 冷却。

### 示例 A：每天 22:00–07:00 不可突破地锁抖音，其余放行；提前解锁每日 1 次密码

配置：`targets=[douyin.com]`、`overrideConfig={mode:"locked", reasonMinChars:0}`、`timeModel=BLACKLIST`、`defaultState=ALLOW`、`segments=[daily 22:00–07:00 BLOCK, days=null]`、`unlockConfig={enabled, methods:[password], dailyLimit:1, cooldownMins:0, exemptionMins:5, scope:segment}`、`actionConfig={countdownSeconds:10}`。

| 时刻 | 时间层 | 命中规则（突破档位） | 突破出口 | 自然解锁 | 提前解锁条件 |
|---|---|---|---|---|---|
| 2026-10-24 21:59 | `ALLOW`（默认） | 无 BLOCK | — | — | — |
| 2026-10-24 22:00:00 | `BLOCK`（段开始，边界算命中） | 晚间禁刷抖音（`locked`） | **不可突破**（无按钮） | 2026-10-25 07:00 | 密码；今日 0/1 次；冷却 0；成功后可放行到 `min(07:00, now+5min)` |
| 2026-10-24 23:00 | `BLOCK` | 同上 | 不可突破 | 2026-10-25 07:00 | 同上，今日剩余 1 次 |
| 2026-10-25 06:12 | `BLOCK`（跨天段后半段） | 同上 | 不可突破 | 2026-10-25 07:00 | 同上；若 06:58 使用，放行到 07:00（自然解锁先到） |
| 2026-10-25 07:00:00 | `ALLOW`（段结束，边界算不命中） | 无 BLOCK | —（无拦截） | — | — |
| 2026-10-24 23:01 + 密码 grant | `ALLOW`（`EARLY_UNLOCK`） | 同上（提前解锁） | — | — | grant 到 23:05（本段 07:00 与 `now+5min` 取较早） |

判定走查：`evaluateOpenRequest` 找到 1 条命中规则 → 时间层 `BLOCK` → 决策 `NORMAL_BLOCK` → 页面级 `overrideMode="locked"`、`overrideAllowed=false`、`overrideRequireReason=false`、`actions=[]` → 拦截页只列这一条，显示「这条规则不允许突破限制」、自然解除 07:00、密码入口与今日剩余次数。`applyOverride` 返回 `{ok:false,error:"OVERRIDE_NOT_ALLOWED"}`；即使配了 10 秒倒计时也不执行。密码验证成功 → 生成 grant 到 07:00（或 5 分钟后，取较早）→ 重新判定变 `ALLOW`（`reason="EARLY_UNLOCK"`、`nextChangeAt=grant.until`）→ 进入后续打开流程，最终 `OPENED_AFTER_UNLOCK`。规则本身不变，07:00 后仍按时间表恢复 ALLOW。

### 示例 B：规则级对象白名单——全网不可突破，但指定网站 / 文件不归这条规则管

配置：`targets=[domain:*.*, file:*]`、`exceptions=[study.example, file:C:\Docs\*]`、`overrideConfig={mode:"locked"}`、`timeModel=BLACKLIST`、`defaultState=BLOCK`、`segments=[]`。

| 对象 | 时刻 | 时间层 | 命中规则 | 突破出口 | 自然解锁 | 提前解锁条件 |
|---|---|---|---|---|---|---|
| `news.example` | 12:00 | `BLOCK`（默认） | 全网不可突破（`locked`） | 不可突破 | —（无时间表，持续拦） | 按 unlockConfig |
| `study.example` | 12:00 | —（规则不适用） | 无（不在明细） | — | — | — |
| `C:\Docs\report.pdf` | 12:00 | —（规则不适用） | 无（不在明细） | — | — | — |
| `C:\Other\a.txt` | 12:00 | `BLOCK` | 全网不可突破（`locked`） | 不可突破 | — | 按 unlockConfig |
| `study.example.evil.com` | 12:00 | `BLOCK` | 全网不可突破（`locked`） | 不可突破 | — | 按 unlockConfig |

判定走查：`ruleAppliesToTarget` 先看 `targets` 命中，再看 `exceptions`。命中 exception 的对象**不进入这条规则的判定**（明细里也不出现），但**不是全局放行**：如果另一条规则也管 `study.example`，它照样按自己的时间层拦截。增加 / 删除 exception 属于放宽 / 加严，`locked` 规则要过 `guardRuleChange`（需 `ENGINE_RULE_AUTH` token）；其它结果仍是 `NORMAL_BLOCK` + 页面级 `locked`。

### 示例 B2：时间层白名单——每天只有 15 分钟自由使用某应用，其余不可突破

配置：`targets=[app:com.example.game]`（宿主适配层识别应用进程；浏览器域名同理）、`overrideConfig={mode:"locked"}`、`timeModel=WHITELIST`、`defaultState=BLOCK`、`segments=[daily 15:00–15:15 ALLOW, days=null]`、`unlockConfig={enabled:false, methods:[]}`（示例只走自然解锁）。

| 时刻 | 时间层 | 命中规则 | 突破出口 | 自然解锁 | 提前解锁条件 |
|---|---|---|---|---|---|
| 2026-10-24 14:59:59 | `BLOCK`（默认） | 每日 15 分钟自由使用（`locked`） | 不可突破 | 2026-10-24 15:00 | 无（示例未开提前解锁） |
| 2026-10-24 15:00:00 | `ALLOW`（ALLOW 段开始） | 同上（ALLOW） | —（正常放行） | — | — |
| 2026-10-24 15:14:59.999 | `ALLOW` | 同上 | — | — | — |
| 2026-10-24 15:15:00.000 | `BLOCK`（ALLOW 段结束，立即回到默认 BLOCK） | 同上（`locked`） | 不可突破 | 2026-10-25 15:00 | 无 |
| 2026-10-24 15:15 之后任意 | `BLOCK` | 同上 | 不可突破 | 次日 15:00 | 无 |

判定走查：时间白名单的「15 分钟」是**固定窗口**（本契约默认；见 §11 问题 1）。窗口内时间层 `ALLOW`，正常放行；窗口结束的同一毫秒 `evaluateSegment` 返回 null，合成回到 `defaultState=BLOCK`，决策 `NORMAL_BLOCK`，页面级 `locked`。`naturalUnlockAt` 指向次日 15:00。若用户在 15:10 打开，放行到 15:15，不延长；窗口未使用不累积、不补发。**它与对象白名单无关**：对象白名单是「这条规则不管哪些对象」，时间白名单是「这条规则管的时候什么时候放行」。

### 示例 C：番茄钟 25 分钟专注 BLOCK + 5 分钟短休息 BLOCK + 每 4 轮长休息 15 分钟 ALLOW，不可突破，循环 4 轮或到 18:00 截止

配置：`overrideConfig={mode:"locked"}`、`timeModel=PERIODIC`、`defaultState=ALLOW`（会话外放行）、`segments=[periodic { startAt:"13:00", phases:[{focus,25,BLOCK},{short_break,5,BLOCK}], longBreakEvery:4, longBreak:{long_break,15,ALLOW}, cycles:4, deadline:"18:00" }]`、`unlockConfig={enabled, methods:[password], dailyLimit:2, exemptionMins:5}`。

时间线（13:00 开始）：

| 区间 | 阶段 | 状态 | 说明 |
|---|---|---|---|
| 13:00–13:25 | 专注 1 | `BLOCK` | 不可突破；无按钮 |
| 13:25–13:30 | 短休息 1 | `BLOCK` | 休息也不能碰；同样不可突破 |
| 13:30–13:55 | 专注 2 | `BLOCK` | |
| 13:55–14:00 | 短休息 2 | `BLOCK` | |
| 14:00–14:25 | 专注 3 | `BLOCK` | |
| 14:25–14:30 | 短休息 3 | `BLOCK` | |
| 14:30–14:55 | 专注 4 | `BLOCK` | |
| 14:55–15:00 | 短休息 4 | `BLOCK` | |
| 15:00–15:15 | 长休息 | `ALLOW` | 每 4 轮插入；正常放行 |
| 15:15 之后 | 会话结束 | `ALLOW`（defaultState） | 4 轮完成；18:00 截止未触发 |

| 时刻 | 时间层 | 命中规则 | 突破出口 | 自然解锁 | 提前解锁条件 |
|---|---|---|---|---|---|
| 13:12 | `BLOCK`（专注 1） | 番茄钟（`locked`） | 不可突破 | 13:25（进入短休息，但仍 BLOCK）→ 实际连续 BLOCK 到 15:00 | 密码 + 冷却 / 次数；成功 grant 到本阶段结束（13:25）或 5 分钟，取较早 |
| 13:27 | `BLOCK`（短休息 1） | 同上 | 不可突破 | 13:30（专注 2，仍 BLOCK） | 同上；休息段若配置 BLOCK 同样受保护 |
| 14:58 | `BLOCK`（短休息 4） | 同上 | 不可突破 | 15:00（长休息 ALLOW） | 同上 |
| 15:05 | `ALLOW`（长休息） | 同上（ALLOW） | —（正常放行） | — | — |
| 15:15 | `ALLOW`（会话结束） | 无 BLOCK | — | — | — |
| 17:59（若 17:00 才手动开始） | `BLOCK`（专注 1 进行中） | 同上 | 不可突破 | 18:00（deadline 截断） | 密码；成功后只到 18:00 |

判定走查：`resolvePeriodicPhase` 在 13:12 命中专注 1 → `BLOCK`；13:25 边界进入短休息（半开区间），仍是 `BLOCK`；15:00 进入长休息 `ALLOW`；15:15 完成 4 轮 + 长休息后会话结束，按 `defaultState=ALLOW`。BLOCK 阶段页面级 `overrideMode="locked"`，`applyOverride` 一律拒绝；提前解锁成功只生成 grant，不修改规则。若启动晚于 16:00，`buildPhaseTimeline` 的阶段会被 `deadline=18:00` 截断，18:00 后会话外 `ALLOW`；截止前的最后一个阶段仍按自身状态。暂停 / 休眠 / 跨天 / 改系统时间：暂停冻结在 `pausedAt`；唤醒按 wall-clock 重定位并记录被跨过的阶段；跨天会话归属开始日；时钟异常 fail-closed（`BLOCK` + `TIME_ANOMALY`）。

### 示例 D：普通拦截，每天 20:00–22:00 拦截游戏，需填写原因后突破并记录

配置：`overrideConfig={mode:"reason", reasonMinChars:10}`、`timeModel=BLACKLIST`、`defaultState=ALLOW`、`segments=[daily 20:00–22:00 BLOCK, days=null]`、`actionConfig={countdownSeconds:10, countdownScope:"both"}`。

| 时刻 / 动作 | 时间层 | 命中规则 | 突破出口 | 自然解锁 | 提前解锁条件 |
|---|---|---|---|---|---|
| 2026-10-24 19:59 | `ALLOW` | 无 BLOCK | — | — | — |
| 2026-10-24 20:30 | `BLOCK` | 游戏时段（`reason`） | **需填写原因（≥10 字）**；10 秒倒计时 | 2026-10-24 22:00 | 无（示例未配提前解锁） |
| 2026-10-24 20:31 原因「太短」 | `BLOCK`（未突破） | 同上 | 拒绝：`reasonTooShort`，`minChars=10`，可重试 | — | — |
| 2026-10-24 20:31 原因达标 | → `OPENED_AFTER_OVERRIDE` | 同上 | 成功：写 `override_result` + `engineOverrides` → 10 秒倒计时 → 打开 | — | — |
| 2026-10-24 22:00:00 | `ALLOW`（段结束） | 无 BLOCK | — | — | — |

判定走查：合成结果 `NORMAL_BLOCK`；页面级 `overrideMode="reason"`、`overrideAllowed=true`、`overrideRequireReason=true`、`overrideReasonMinChars=10`。拦截页显示文本域 + 字数提示 +「提交原因并打开」；原因 `trim()` 后不足 10 字 → `applyOverride` 返回 `{ok:false,error:"reasonTooShort",minChars:10}`，内联错误、可重试；达标 → `overrideApplied=true`、`log.finalOutcome="OPENED_AFTER_OVERRIDE"`、`log.override={reason,ruleIds}`，按 `countdownScope="both"` 执行 10 秒倒计时后 `ENGINE_OPEN`。同一次请求仍只有一条主记录，规则明细一条。若用户关闭拦截页 → `CANCELLED`；倒计时期间取消 → `CANCELLED`；22:00 自然解锁后时间层回到 `ALLOW`。

### 示例 E：番茄钟——每 25 分钟前 20 分钟放行，其余拦截（`lockType=POMODORO`）

配置：`targets=[study.example]`、`lockType="POMODORO"`、`pomodoro={periodMins:25, allowMins:20, startAt:"00:00"}`、`overrideConfig={mode:"locked"}`。

| 时刻（2026-10-24） | 墙钟位置 | 时间层 | 突破出口 | 自然解锁 |
|---|---|---|---|---|
| 08:05 | 第 1 个周期第 20 分钟内（pos<20） | `ALLOW` | — | — |
| 08:25 | 第 2 个周期 pos=0 | `ALLOW` | — | — |
| 08:40 | 第 2 个周期 pos=15…24 的拦截段 | `BLOCK` | 不可突破 | 08:45（下一周期开始） |
| 08:50 | 第 3 个周期放行段 | `ALLOW` | — | — |

判定走查：`elapsed = ((todMs - 0) % 1440*60000)`，`pos = elapsed % 25*60000`；`pos < 20*60000` 放行。08:40 的 `pos = 15 分钟` → 拦截，`nextChangeAt = 本地墙钟 08:45`，BLOCK 时 `naturalUnlockAt` 同值；08:50 的 `pos = 0`（新周期）→ 放行。`applyOverride` 被拒；提前解锁只生成 grant，不修改规则。

### 示例 F：倒计时闸门——每次打开等 N 秒，当天次数递增（`lockType=GATE`）

配置：`targets=[video.example]`、`lockType="GATE"`、`gate={seconds:30, incrementSeconds:10, showDigits:false, reopen:"every"}`、`overrideConfig={mode:"open"}`（闸门页不显示突破入口）。

| 当天第几次打开 | 运行态 `gate_<id>\|<站点>` | 时间层 | `blockPage.gate` | 突破 / 解锁 |
|---|---|---|---|---|
| 第 1 次（12:00） | `{date:"2026-10-24", count:1}` | `BLOCK`（`GATE`） | `{seconds:30, showDigits:false, endsAt:now+30000}` | 都没有 |
| 第 3 次（12:10） | `{date:"2026-10-24", count:3}` | `BLOCK`（`GATE`） | `{seconds:50, endsAt:now+50000}` | 都没有 |
| 次日第 1 次 | `{date:"2026-10-25", count:1}` | `BLOCK`（`GATE`） | `{seconds:30}`（跨日归零） | 都没有 |

判定走查：时间层恒 `BLOCK` / `reason="GATE"` / `nextChangeAt=naturalUnlockAt=null`。合成层只在这条规则命中 BLOCK 时给 `gate`：`seconds = max(30 + 10*(opens-1), 30)`；`endsAt = now + seconds*1000`。拦截页显示「请稍候…」+ 进度条（`showDigits=false`），到 `endsAt` 出现「继续」→ `ENGINE_OPEN`；未到点 SW 返回 `gateNotFinished`。真实导航时先累计当天次数再重算秒数；心跳不处理闸门页。

同一规则盖多个网站时次数分开：`targets=[baidu.com, bilibili.com]`、第 1 次百度（30 秒）、第 2 次百度（40 秒）、再第 1 次哔哩哔哩仍是 30 秒。`reopen="stay"` 时等满后写 `engineGateSessions`，只要还在同一站点家族里新开标签页都直接放行；顶层导航到别的网站会清掉会话，回来重新计时。`reopen="once"` 时等满后写 `engineGatePasses`，该站点当天之后的打开都直接放行（切出去再回来也算当天已拦过）。

### 示例 G：计划锁定——周历选中 09:00–12:00 拦截（`lockType=SCHEDULE`，`direction=lock`）

配置：`targets=[game.example]`、`lockType="SCHEDULE"`、`schedule={direction:"lock"}`、`segments=[daily 09:00–12:00 BLOCK, days=null]`、`overrideConfig={mode:"locked"}`。

| 时刻（2026-10-24） | 时间层 | 突破出口 | 自然解锁 |
|---|---|---|---|
| 10:00 | `BLOCK`（命中 daily 段） | 不可突破 | 12:00 |
| 13:00 | `ALLOW`（无段命中，`defaultState=ALLOW`） | — | — |

判定走查：`normalizeRule` 把 `timeModel` 设为 `BLACKLIST`、`defaultState="ALLOW"`、段 `state="BLOCK"`；判定完全复用阶段 1 的 `evalCore` / `scanTransitions`，不做新逻辑。若方向改成 `allow`：`timeModel=WHITELIST`、`defaultState="BLOCK"`、选中时段 `state="ALLOW"`，选中时段放行、其余时间拦截。

### 示例 H：锁定倒计时——每天 22:00 锁 60 分钟 + 立即锁定（`lockType=TIMED`）

配置：`targets=[shorts.example]`、`lockType="TIMED"`、`timed={scheduled:true, startAt:"22:00", durationMins:60, days:null}`、`overrideConfig={mode:"locked"}`。

| 时刻 / 动作（2026-10-24） | 时间层 | 自然解锁 | 备注 |
|---|---|---|---|
| 22:30 | `BLOCK`（daily 段 `[22:00,23:00)`） | 23:00 | 段由 `timed` 生成 |
| 23:30 | `ALLOW`（段外，`defaultState=ALLOW`） | — | — |
| 20:05 点「立即锁定」→ `until=20:35` | `BLOCK`（`reason="MANUAL_LOCK"`） | 20:35 | 运行态 `timed_<id>={until, startedAt}` 覆盖段结果 |

判定走查：先按 daily 段判定；再读 `timed_<id>.until`，若 `until > now` 则强制 `BLOCK`、`nextChangeAt=naturalUnlockAt=until`（覆盖段结果）。「立即锁定」由 `ENGINE_LOCK_NOW` 写入运行态（`until = now + durationMins*60000`），不需要密码，写 `manual_lock` 日志并把开着的标签页拉到拦截页。

### 示例 I：限定时间——每天累计 30 分钟，用完锁到次日 00:00（`lockType=LIMIT`）

配置：`targets=[feed.example]`、`lockType="LIMIT"`、`limit={dailyMins:30}`、`overrideConfig={mode:"open"}`。

| 运行态 `limit_<id>`（2026-10-24 12:00） | 时间层 | 突破出口 | 自然解锁 |
|---|---|---|---|
| `{date:"2026-10-24", secs:600}`（已用 10 分钟） | `ALLOW`（`reason="UNDER_LIMIT"`） | — | — |
| `{date:"2026-10-24", secs:1800}`（已用 30 分钟，`>=30*60`） | `BLOCK`（`reason="LIMIT"`） | 可突破（页面档位 `open`） | 2026-10-25 00:00 |
| `{date:"2026-10-23", secs:1800}`（昨天用满、今天还没用） | `ALLOW` | — | — |

判定走查：时间层只读 `clock.runtime("limit_<id>")`；`date` 不是今天就按 0 秒。额度用完时 `nextChangeAt = naturalUnlockAt = 次日 00:00`（本地）。前台累计来自 SW 心跳结算后的 `FFEngine.noteUsage(domain, secs)`：只累计命中该域名、`enabled` 的 LIMIT 规则；越过 `dailyMins*60` 时写 `limit_reached` 并 `enforceOpenTabs()`（同一天只记一次）。没有 M 参数。

---

## 6. 日志字段

### 6.1 打开请求主记录（每次请求一条）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 请求 id（`requestId`）。 |
| `ts` | number | 判定时刻。 |
| `target` | object | `{kind, value, url}`。 |
| `decision` | enum | `ALLOW` / `NORMAL_BLOCK` / `TIME_ANOMALY`。 |
| `overrideMode` | `"open"` \| `"reason"` \| `"locked"` \| null | 页面级突破档位；没有 BLOCK 时为 `null`。 |
| `blockingRuleIds` | string[] | 命中的 BLOCK 规则。 |
| `matchedRuleIds` | string[] | 所有实际参与判定的规则（含 ALLOW / INACTIVE）。命中 `exceptions` 的规则不计入。 |
| `overrideAttempted` | boolean | 是否尝试突破。 |
| `overrideResult` | `"allowed"` \| `"denied"` \| `"none"` | 突破结果。 |
| `override` | object \| undefined | 突破成功后 `{reason, ruleIds}`；原因可为空串（`open` 档）。 |
| `pageShownCount` | number | 拦截页展示次数；固定 ≤ 1。 |
| `finalOutcome` | enum | `OPENED` / `OPENED_AFTER_OVERRIDE` / `OPENED_AFTER_UNLOCK` / `BLOCKED` / `CANCELLED` / `RETRYING`。 |
| `anomaly` | object \| null | 时钟异常。 |
| `durationMs` | number | 从展示到终态。 |
| `details` | RuleDetail[] | 规则判定明细（见 6.2）。 |
| `userActions` | object[] | 用户动作明细（见 6.3）。 |

### 6.2 规则判定明细（每次请求 × 每条规则一条）

`ruleId`、`ruleName`、`lockType`、`timeModel`、`state`、`reason`、`segmentId`、`naturalUnlockAt`、`nextChangeAt`、`phase{cycle,name,kind,index,endsAt}`、`override{mode,reasonMinChars}`、`unlock{enabled,methods,dailyLimit,usedToday,remainingToday,cooldownUntil,exemptionMins,scope}`、`anomaly`、`grant{ruleId,method,grantedAt,until,scope,exemptionMins,localDate}`。

明细不再有旧强度层字段（历史命名不再出现）。

### 6.3 用户动作明细

`ts`、`action`、`ruleId?`、`reasonText?`、`grantUntil?`、`errorCode?`。

动作枚举（`LOG_ACTION`）：`page_shown`、`override_attempt`、`override_result`、`countdown_start`、`countdown_cancel`、`countdown_end`、`unlock_attempt`、`unlock_result`、`natural_unlock`、`open`、`cancel`。突破成功时 `applyOverride` 写入 `{action:"override_attempt", ts, result:"allowed"}`；终态 `finalizeOutcome` 写 `open` / `cancel`。

### 6.4 事件日志（`engineLog`，local，最多 500 条）

| 事件（`type`） | 字段 |
|---|---|
| 拦截判定 `request` | `ts`、`requestId`、`target`、`targetUrl`、`decision`、`overrideMode`、`blockingRuleIds`、`matchedRuleIds`、`anomaly`。 |
| 突破 `override_result` | `ts`、`requestId`、`target`、`targetUrl`、`ruleIds`、`ruleNames`、`reason`、`result`（`"allowed"`）。 |
| 最终结果 `final` | `ts`、`requestId`、`target`、`outcome`（`OPENED` / `OPENED_AFTER_OVERRIDE` / `OPENED_AFTER_UNLOCK` / `CANCELLED`）、`reason`（突破原因，截断 500）。 |
| 提前解锁 `unlock_result` | `ts`、`requestId`、`ruleId`、`method`、`result`（`success`/`fail`）、`error?`、`grantUntil?`、`dailyCountAfter?`。 |
| 自然解锁 `natural_unlock` | `ts`、`ruleId`、`ruleName`、`from`（`BLOCK`）、`to`（`ALLOW`/`INACTIVE`）、`segmentId`。 |
| 规则变更 `rule_change` | `ts`、`kind`（`create`/`edit`/`delete`/`toggle`）、`ruleId`、`ruleName?`、`overrideMode?`、`enabled?`、`auth`（是否带 token）。 |
| 时钟异常 `time_anomaly` | `ts`、`target`、`requestId`。 |
| 旧规则迁移 `migrate_legacy_rules` | `ts`、`count`。 |
| 限额用尽 `limit_reached` | `ts`、`ruleId`、`ruleName`、`secs`（累计秒）；同一本地日只记一次，用 `engineLimitUsage[ruleId].notifiedDate` 防重。 |
| 立即锁定 `manual_lock` | `ts`、`ruleId`、`ruleName`、`until`、`durationMins`。 |

周期会话运行态（阶段游标 / 暂停 / 完成）由时间层运行态保存，不写入 `engineLog`。

### 6.5 突破记录（`engineOverrides`，local，最多 1000 条）

每次成功突破追加一条；超过 1000 条丢最旧：

```ts
{ at: number, requestId: string, target: string, targetUrl: string,
  ruleIds: string[], ruleNames: string[], reason: string }
```

`ENGINE_OVERRIDE_STATS` 从该数组聚合：`total` / `today` / 最近 30 天 `byDay`（升序）/ `topReasons`（按次数降序，最多 10 条，空原因归「（未填写）」）/ `perRule` / `recent`（最近 20 条，降序）。数据形状见宿主协议 §2.6。

要求：同一打开请求的主记录只写一条；明细可多条；`override_result` / `final` 带突破原因（`final` 截断 500）；密码 / token 永不落日志。

### 6.6 规则运行态存储（阶段 2，local / session）

| 键 | 形状 | 归零规则 |
|---|---|---|
| `engineLimitUsage` | `{[ruleId]: { date: "YYYY-MM-DD", secs: number, notifiedDate?: "YYYY-MM-DD" }}` | 读时 `date !== 今天` 视为 0 秒；写入时先归零。`notifiedDate` 用于 `limit_reached` 当天防重。 |
| `engineGateOpens` | `{["ruleId\|站点家族"]: { date: "YYYY-MM-DD", count: number }}` | 读时 `date !== 今天` 视为第 0 次（合成按第 1 次算）；写入时先归零。 |
| `engineGatePasses` | `{["ruleId\|站点家族"]: { date: "YYYY-MM-DD", at: number }}` | `once` 模式当天已拦过；读时 `date !== 今天` 无效。 |
| `engineGateSessions`（session） | `{[ruleId]: { family: string, date: "YYYY-MM-DD", at: number }}` | `stay` 模式当前停留的站点家族；切到别的网站 / 浏览器重启即失效。 |
| `engineTimedLocks` | `{[ruleId]: { until: number, startedAt: number }}` | 不按天归零；`until <= now` 即视为没有手动锁定。 |

- 读取：`engine-runtime` 的 `loadContext()` 一次读入模块级 `_runtime`（`engineGateSessions` 从 session 存储读）；`clock()` 的 `runtime(key)` 按前缀返回：`limit_<ruleId>` → `{date,secs}`；`gate_<ruleId>` → `{date,count}`（`count<=0` 返回 `null`，让合成按第 1 次算）；`gatepass_<ruleId>|<家族>` → `{date,at}`；`gatesess_<ruleId>` → `{family,at}`；`timed_<ruleId>` → `{until,startedAt}`。跨日按「今天还没用过」处理，由时间层 / 合成层回落。
- 写入串行化：心跳累计、闸门计数、闸门免计时状态、立即锁定都是读-改-写，经同一条 Promise 链串行，避免并发互相覆盖。
- 限时累计：`FFEngine.noteUsage(domain, secs)` 由 SW `TRACKING_HEARTBEAT` 在 `safeFlush` 结算成功后 **fire-and-forget** 调用（不 `await`，失败吞掉，不挡住心跳返回）。只累计 `enabled`、`lockType="LIMIT"`、且 `ruleAppliesToTarget(rule,{kind:"domain",value:domain})` 的规则；`secs` 是本次增量秒。`domain` 为空 / `secs<=0` 返回 `{ok:false,error:"invalid"}`。累计越过 `dailyMins*60`（`>=`）时写一条 `limit_reached` 并 `enforceOpenTabs()`；同一天不重复记。无痕标签页被挡时心跳直接 return，不累计。
- 立即锁定：`ENGINE_LOCK_NOW {ruleId}` → 规则必须 `lockType="TIMED"` 且启用 → 写 `engineTimedLocks[ruleId]={until: now+durationMins*60000, startedAt: now}` → `enforceOpenTabs()` → `{ok:true, until, ruleId, ruleName, durationMins}`；找不到 / 类型不对返回 `notFound` / `notTimed`；不需要密码。写 `manual_lock` 日志。
- 闸门计数：真实导航首次判定命中纯闸门页面时，对每个闸门规则按「规则 + 站点家族」`engineGateOpens["<ruleId>|<family>"].count += 1`（跨日先归零），再按新次数重算 `seconds` 并存 view；`enforceOpenTabs()` 跳过纯闸门页面。等满后 `ENGINE_OPEN` 按 `gate.passes` 写 `engineGatePasses`（once）/ `engineGateSessions`（stay）。顶层导航到别的站点家族时清掉对应 `engineGateSessions`。

---

## 7. 交互线框说明

### 7.1 规则卡片（列表固定展示）

```
┌──────────────────────────────────────────────────────────┐
│ [不可突破] 晚间禁刷抖音                           [开关]  │
│ 每天 22:00–07:00 拦截 douyin.com                          │
│ 当前：拦截中 · 07:00 后自动解除（还剩 7h 46m）            │
│ 突破：不可突破 · 修改 / 关闭需密码                        │
│ 提前解锁：密码 · 今日剩余 1 次                            │
└──────────────────────────────────────────────────────────┘
```

固定元素：
1. 类型徽章 + 突破徽章：6 类锁定显示类型名（番茄钟 / 倒计时 / 计划锁定 / 锁定倒计时 / 限定时间 / 内容屏蔽，见 §7.8），旧规则不显示类型徽章；突破徽章 `可突破` / `需原因` / `不可突破`（与 `overrideConfig.mode` 一一对应）。GATE 卡片徽章显示「无需突破」；CONTENT 显示「内容屏蔽 · 无需突破」。
2. 一句话摘要（模板生成，不让用户读配置项）。
3. 当前状态：`拦截中` / `放行中` / `未生效`。
4. 下一状态切换时间或剩余时间（如「06:12 后自动解除」「下一阶段 13:25 短休息」「已锁定到 22:30」）。
5. 提前解锁剩余次数（无解锁能力时显示「无提前解锁」）。
6. 规则卡四层摘要（对象 / 时间 / 强度 / 动作 / 解锁）：强度层显示突破档位（直接打开 / 需写原因（至少 n 字）/ 不可突破），动作层显示倒计时；GATE 的强度行写「闸门：等够时间自动放行」、动作行写「闸门页面不显示突破」。
7. `不可突破` 卡片旁写「修改 / 关闭需密码」；`可突破` / `需原因` 卡片写「关闭不要密码」。整卡可点开编辑。
8. `TIMED` 卡片额外有「立即锁定」按钮：调用 `ENGINE_LOCK_NOW`（不需要密码），成功后刷新卡片并 toast「已锁定到 HH:MM」。

摘要模板（实现于 `rule-summary` 模块，`badge` 前缀 + `summary`）：
- 黑名单：`{可突破|需原因|不可突破}：每天 {时段} 拦截 {对象}；当前{状态}，{下一变化}。`
- 时间白名单：`{可突破|需原因|不可突破}：每天 {时段} 允许使用 {对象}，其余时间拦截；当前{状态}，{下一变化}。`
- 对象白名单：在对象后追加 `（白名单 {网站/文件} 不受此规则控制）`；其它规则仍会拦这些对象。
- 周期：`{可突破|需原因|不可突破}：{专注 N 分 → 短休息 M 分，每 K 轮长休息 L 分，T 截止}；当前第 R 轮{阶段}（剩 X）。`
- 未生效：`…；当前未生效（{原因}）。`
- 时间异常：`…；系统时间异常，已暂停判定，请先校正时间。`
- 阶段 2 的 6 类（`lockType` 非空时摘要主体换成类型文案，徽章 = `{类型名} · {突破档位}`）：
  - 番茄钟：`每 x 分钟可用 y 分钟（起点 HH:MM）`；
  - 倒计时：`每次打开等 N 秒（每次 +M 秒）`（M=0 时省略「每次 +0 秒」）；
  - 计划锁定：`周历 N 段，锁定选中时段` / `周历 N 段，只放行选中时段`；
  - 锁定倒计时：`每天 HH:MM 锁 N 分钟（可立即锁定）` / 手动锁定生效时追加「已锁定到 HH:MM」；`scheduled=false` 时写 `手动「立即锁定」N 分钟`；
  - 限定时间：`每天可用 N 分钟，超出锁到次日`；
  - 内容屏蔽：`隐藏 N 组关键词卡片 · 滚 N 屏停住`，无时间轴 / 解锁 / 突破。

### 7.2 规则详情（时间轴）

```
晚间禁刷抖音                                    [编辑] [删除]
[不可突破]  每天 22:00–07:00 拦截 douyin.com
保护：不可突破 · 修改 / 关闭需密码 · 提前解锁 1 次/日

24h 时间轴（本地时区）
00    03    06    09    12    15    18    21    24
██████████████████████████████                  ████████
        ▲ 当前 23:14（红色 = BLOCK，蓝色 = ALLOW）
下一状态：07:00 自动解除（7h 46m）
自然解锁：07:00    提前解锁：密码（剩余 1 次）

周期规则（PERIODIC）额外显示：
轮次 2 / 4 · 阶段 专注 · 剩余 18m32s
阶段条：[专注 25m][短休息 5m][专注 25m][短休息 5m]… [长休息 15m ALLOW]
```

要求：BLOCK 红、ALLOW 主题蓝、当前时间游标；周期规则显示当前轮次 / 阶段；悬停段显示起止与状态；编辑 / 关闭 / 删除 `不可突破` 规则前先走密码验证，并提示「本次修改影响哪些时段」。

阶段 2 的 6 类锁定：

- 番茄钟：没有 `segments`，时间轴由 UI 按墙钟 x/y 直接投影 96 格（放行 / 拦截 + 当前游标），底部写「当前：拦截中 / 可用中」+ 类型摘要。
- 计划锁定 / 锁定倒计时：仍用 `buildTimelineModel` 的 daily 段投影（锁定倒计时含 `scheduled` 段）。
- 倒计时（GATE）/ 限定时间（LIMIT）：没有可投影的时间窗，`buildTimelineModel().hasTimeline===false`，UI 显示「{类型}：没有可投影的时间窗」，不画 96 格（避免看起来像全天拦截）。
- 内容屏蔽（CONTENT）：不是导航锁，没有时间轴、没有解锁 / 突破段；卡片只显示「隐藏 N 组关键词 · 滚 N 屏停住」和当天用量。
- 锁定倒计时：手动锁定生效时，卡片摘要追加「已锁定到 HH:MM」，时间轴投影不把运行态画成固定段。

### 7.3 拦截页

**不可突破（`locked`）**

```
┌──────────────────────────────────────────────┐
│                  Flow                        │
│  “知止而后有定”                               │
│                                              │
│  命中规则：晚间禁刷抖音（不可突破）             │
│  原因：每天 22:00–07:00 拦截 douyin.com        │
│  突破限制：这条规则不允许突破限制。             │
│  可以等自然解锁，或用密码提前解锁。             │
│  自然解除：07:00（还剩 7h 46m）                │
│  提前解锁：密码 · 今日剩余 1 次                │
│  [ 输入密码 ]  [ 解锁本次 ]                    │
│                                              │
│              [ 关闭此页面 ]                    │
└──────────────────────────────────────────────┘
```

**可突破（`open` / `reason`）的突破卡**（`#engine-override-card`）

```
突破限制
[open]   [ 突破限制并打开 ]
        这次突破会记录在日志里。
[reason] 原因（至少 10 字）：[________________]
        0/10  至少 10 个字
        [ 提交原因并打开 ]
```

- `open`：按钮点击 → `ENGINE_OVERRIDE` → 无动作步骤直接 `ENGINE_OPEN`；有倒计时 → 动作页。
- `reason`：原因 `trim()` 后不足 `overrideReasonMinChars` → 内联错误「至少 N 字」，可重试；达标才发 `ENGINE_OVERRIDE`。
- 不允许（`locked` 或时间异常）：只显示禁用文案，不出现输入框 / 按钮。
- 错误映射：`reasonTooShort` → 「原因至少需要 N 个字。」；`OVERRIDE_NOT_ALLOWED` → 这条规则不允许突破限制；其它 → 「突破失败，请重试」。
- 成功后：`view.mode==="actions"` 且有步骤 → 动作页（标题「已突破限制 · 完成下面步骤后继续」）；否则直接打开，终态 `OPENED_AFTER_OVERRIDE`。
- 多规则：列表逐条展示「规则名 / 本规则突破档位 / 状态 / 解锁条件」；页面只有一个突破档位（最严）。
- 系统时间异常：显示「系统时间异常」+ 修复指引，`naturalUnlockAt` 不显示虚假时间；无突破、无提前解锁入口。
- 错误：密码错误 → 内联错误 + 可重试；冷却 → 显示剩余秒数；次数用尽 → 显示「今日次数已用完」；支付模拟取消 → 可重试。

**倒计时闸门（`view.gate` 非空）**

```
┌──────────────────────────────────────────────┐
│                  Flow                        │
│  “知止而后有定”                               │
│                                              │
│  命中规则：打开闸门（倒计时闸门）             │
│  等够 30 秒自动可以继续                       │
│                                              │
│                  30                          │
│               秒后可以继续                     │
│              [ 继续 ]（到点前隐藏）            │
│                                              │
│              [ 关闭此页面 ]                    │
└──────────────────────────────────────────────┘
```

- 卡片 `#engine-gate-card`，标题「请稍等」；页面标题 / 策略文案「打开 {host} 前先等 {n} 秒」。
- `showDigits=true`：大号剩余秒数 `#engine-gate-count` 每 250ms 更新 +「秒后可以继续」；`false`：「请稍候…」`#engine-gate-wait` + 进度条 `#engine-gate-progress` / `#engine-gate-bar`（从 `endsAt - seconds*1000` 走到 `endsAt`）。
- 到 `endsAt` 后显示「继续」`#engine-gate-continue` → `ENGINE_OPEN`；没到点（页面时钟比 SW 早）SW 返回 `{ok:false,error:"gateNotFinished",retryAt}` → 内联提示「还没到可以继续的时间，请稍候。」并以 `retryAt` 重锚倒计时。
- 闸门页面：不显示突破卡 / 解锁卡 / 动作区 / 自然解锁行；规则行徽章「倒计时闸门」、状态行「等够 N 秒自动可以继续」；关闭按钮保留。
- 页面每 15s `ENGINE_REQUEST_STATUS`；`gate.endsAt` 变化（命中规则集变了）才整页重渲染，否则保留倒计时。

### 7.4 当前生效规则面板（已删除）

规则页的「当前生效」板块已从 UI 删除（`#engine-active-panel` 不再渲染）。后台
`ENGINE_ACTIVE` 协议与 `rule-summary.buildActiveRulesPanel` 纯函数保留给测试 / 未来复用，
不再有 UI 消费者。**不要按本节旧线框把面板加回来。**

### 7.5 编辑 / 关闭不可突破规则

- 点开关 / 删除 / 保存任意修改 → 先弹密码验证（`ENGINE_RULE_AUTH`，2 分钟 token，绑定 `ruleId`）。
- 验证通过 → 显示影响摘要：「将移除 2 个拦截时段：每天 22:00–07:00、周六 20:00–22:00」→ 二次确认 → 带 token 写入 + 日志。
- `不可突破` 规则连加严（新增 BLOCK 段、扩大对象）也要密码，避免借「只加一段」绕过；验证失败 / 冷却 → 可重试，不关闭弹窗、不修改规则。
- 新建 / 改成 `不可突破`：保存前必须已设置密码 hash，否则表单报 `noPassword`（先设密码）。
- 旧数据里 `不可突破` 但没有密码的规则：无法验密码，允许编辑 / 删除 / 关闭，UI 明确提示（防止把人锁死）；不写 auth。
- `可突破` / `需原因`：改设置、关闭、删除都不需要密码。

### 7.6 状态机与终态

```
DISPLAYED ──关闭 / 取消──────────────► CANCELLED
    │
    ├─(不可突破)─ 提前解锁成功 ───────► OPENED_AFTER_UNLOCK
    │                └─ 失败 ───────► RETRYING（可重试）
    ├─(不可突破)─ 自然解锁到点 ───────► ALLOW → 后续动作 / OPENED
    │
    ├─(可突破 open)─ 突破 ───────────► 动作（如有）→ OPENED_AFTER_OVERRIDE
    ├─(需原因 reason)─ 原因达标突破 ──► 动作（如有）→ OPENED_AFTER_OVERRIDE
    │                └─ 原因不足 ───► RETRYING（内联错误，可重试）
    │
    ├─(放行 + 倒计时)─ 倒计时结束 ────► OPENED
    │                └─ 取消 ───────► CANCELLED
    │
    └─(时间异常)─ 只能等待或关闭 ─────► BLOCKED / CANCELLED
```

主记录在拦截时初始 `finalOutcome="BLOCKED"`（用户关闭拦截页时改写为 `CANCELLED`）；所有终态必须落日志：`CANCELLED`（关闭 / 取消）、`OPENED*`（成功）、`BLOCKED`（拦截但未解锁 / 未突破，主记录初始值）、`RETRYING`（可重试，不算终态但要有记录）。

### 7.7 数据分析页「突破限制」卡

- 打开数据分析页时请求 `ENGINE_OVERRIDE_STATS`；失败静默显示空态，不弹错。
- 卡 `#az-ov-card`：总次数 / 今日、原因排行（top 5，含次数）、最近 5 条（时间 · 规则 · 站点 · 原因）；空原因显示「（未填写）」。
- 空态：「这段时间没有突破记录」。
- 版式：放在 `#az-main-grid` 下方通栏，内部列表限高滚动；1366×900 下保持整页不滚。
- 锁定页「最近事件」：`override_result` / `final(outcome=OPENED_AFTER_OVERRIDE)` 显示中文并带原因（超长截断）；`limit_reached` 显示「限额用尽」、`manual_lock` 显示「立即锁定」（带锁到几点）。

### 7.8 锁定类型 UI（dashboard，阶段 2）

**第 1 段「锁定类型」6 张可视卡**（旧下拉 `#eng-f-lock-type` 已删除）

- 6 个选项：番茄钟 / 倒计时 / 计划锁定 / 锁定倒计时 / 限定时间 / 内容屏蔽；新建规则默认选中「计划锁定」（预填一条 22:00–07:00 段）。
- 旧规则（`lockType=""`）额外显示一个临时项（时段拦截（旧）/ 时段放行（旧）/ 番茄钟（旧））；不改类型 = 旧行为，能直接保存。
- 旧规则改选任何新类型时先确认：「切换类型会清除旧的时段 / 周期设置，确定继续？」；确认后才切换。类型切换即时切换第 3 段面板与规则预览。

**第 3 段「什么时候」按类型**（面板 id 与字段名固定）

| 类型 | 面板 | 字段 |
|---|---|---|
| 番茄钟 | `#eng-panel-pomodoro` | 周期分钟 `#eng-f-pomo-period`（5..1440）、可用分钟 `#eng-f-pomo-allow`（1..1439，必须 < 周期）、每天起点 `#eng-f-pomo-start` |
| 倒计时 | `#eng-panel-gate` | 基础等待秒 `#eng-f-gate-seconds`（1..3600）、每次打开 +秒 `#eng-f-gate-inc`（0..600）、显示数字 `#eng-f-gate-digits` |
| 计划锁定 | `#eng-panel-schedule` | 方向 radio `name="eng-sched-direction"`（`lock` / `allow`）+ 周历 + 段列表 |
| 锁定倒计时 | `#eng-panel-timed` | 每天固定时刻 `#eng-f-timed-scheduled`、锁定时刻 `#eng-f-timed-start`、锁定时长 `#eng-f-timed-duration`、星期 `#eng-f-timed-days` |
| 限定时间 | `#eng-panel-limit` | 每天可用分钟 `#eng-f-limit-mins`（1..1440） |

- 第 4 段「提前解锁」/ 第 5 段「突破限制」：GATE 类型整段隐藏（`#eng-sec-unlock` / `#eng-sec-override`），保存时强制 `overrideConfig.mode="open"`、`unlockConfig.enabled=false`、`countdownSeconds=0`；其它 4 类照旧。
- 计划锁定周历：7 列（周一…周日）× 24 小时、15 分钟一格（96 格）。
  - 拖选：按下起点 → 拖到终点 → 松开生成时段；同一时间范围跨多天 → 合成一条 `days=[...]`；7 天全选 → `days=null`。
  - 向上拖过起点 = 跨午夜：自动拆成 `[起点, 24:00)` + `[00:00, 终点)` 两条（终点写 `00:00`）。
  - 单击已有块 = 删除（不弹二次确认，toast「时段已删除」）。
  - 已有段以半透明块显示；下方段列表可精确改开始 / 结束 / 星期 / 删除；数据仍存 `segments`（daily + `days`），不新建存储格式。
- 保存：只写当前类型 `lockType` + 对应 config，另外四个 config 键删除（旧规则不改类型时保持阶段 1 字段不动）；`normalizeRule()._configErrors` 非空 → 表单错误「规则配置不合法 (BAD_X)」。
- 验证弹窗用 `ENGINE_RULES_LIST` 返回的 `runtime` 构造 `clock.runtime`（`limit_` / `gate_` / `timed_` 前缀映射，见宿主协议 §2.2 / §2.5）：gate 显示「会先等 N 秒」，limit 显示「今日已用 X / Y 分钟」，纯闸门命中显示「闸门页面不显示突破卡」。

---

## 8. 测试用例清单

> 纯逻辑模块没有单测不验收。测试使用注入时钟 / 固定时区 `Asia/Shanghai`；覆盖正常、边界、异常。实现文件与用例文件的对应关系见 §10。

### 8.1 时间层（TL）

| ID | 场景 | 期望 |
|---|---|---|
| TL-01 | BLACKLIST 默认 ALLOW，无段命中 | `ALLOW`，`naturalUnlockAt=null` |
| TL-02 | BLACKLIST 22:00–07:00，23:00 | `BLOCK`，自然解锁次日 07:00 |
| TL-03 | 同上，07:00:00.000 | `ALLOW`（结束边界不算命中） |
| TL-04 | 同上，06:59:59.999 | `BLOCK` |
| TL-05 | 跨天段，周一段，周二 01:00 | `BLOCK`（开始日规则） |
| TL-06 | 跨天段，周二 08:00 | `ALLOW` |
| TL-07 | `days=[]` | 永不命中 |
| TL-08 | `days=null` | 每天命中 |
| TL-09 | 指定星期，非指定日 | 不命中 |
| TL-10 | `once` 开始前 / 区间内 / 结束后 | 不命中 / 命中 / 不命中 |
| TL-11 | `dates` 指定日期跨天 | 次日凌晨命中 |
| TL-12 | 同一规则 BLOCK + ALLOW 重叠 | `BLOCK`（BLOCK 优先） |
| TL-13 | 两个 BLOCK 重叠 | 合并为一个 BLOCK，不重复提示 |
| TL-14 | WHITELIST 15:00–15:15，15:14:59.999 | `ALLOW` |
| TL-15 | 同上，15:15:00.000 | `BLOCK`（窗口结束立即拦截） |
| TL-16 | WHITELIST 无 ALLOW 段 | `defaultState=BLOCK` |
| TL-17 | `effectiveFrom` 当天 00:00 | 生效 |
| TL-18 | `effectiveTo` 当天 23:59:59.999 | 生效 |
| TL-19 | 超过 `effectiveTo` 次日 00:00 | `INACTIVE` |
| TL-20 | `effectiveFrom > effectiveTo` | `INACTIVE` + `CONFIG_ERROR` |
| TL-21 | `enabled=false` | `INACTIVE` |
| TL-22 | 注入时钟异常 | `BLOCK` + `TIME_ANOMALY`，`naturalUnlockAt=null` |
| TL-23 | 时区 DST 不存在时刻 | 顺延，不崩溃 |
| TL-24 | 时区 DST 重复时刻 | 取较早者，不重复命中 |
| TL-25 | 下一状态切换计算（含跨天） | 返回正确边界；边界 +1ms 状态变化 |
| TL-26 | 无未来边界 | `nextChangeAt=null` |

### 8.2 周期（旧 `PERIODIC`，PD）

> 阶段 2 的「番茄钟」是 `lockType=POMODORO`（墙钟 x/y），见 §8.8 LT-08/09 与示例 E；这里的 PD 用例只覆盖旧 `timeModel=PERIODIC` 段，两者不要混用。

| ID | 场景 | 期望 |
|---|---|---|
| PD-01 | 专注 25 / 短休息 5，13:12 | 专注阶段，`BLOCK`，阶段结束 13:25 |
| PD-02 | 13:25:00.000 | 短休息阶段，`BLOCK` |
| PD-03 | 短休息 13:27 | `BLOCK`（休息段配置 BLOCK） |
| PD-04 | 长休息段 | `ALLOW`（按配置） |
| PD-05 | 每 4 轮后插入长休息 | 第 4 轮后出现长休息 |
| PD-06 | 完成 `cycles` 个周期 | 会话结束，`defaultState` |
| PD-07 | `deadline=18:00`，会话跨过 | 18:00 后会话外，按 `defaultState` |
| PD-08 | 阶段边界 13:25:00.000 | 属于下一阶段（半开区间） |
| PD-09 | 暂停 / 恢复 | 时间线冻结后平移，不跳阶段 |
| PD-10 | 休眠跨多个阶段 | 唤醒后重定位，记录 skippedPhases |
| PD-11 | 跨天会话 | 归属开始日，次日仍正确 |
| PD-12 | 手动改系统时间 | 时钟异常 fail-closed / 暂停，不静默推进 |
| PD-13 | 中断专注（提前解锁） | 记录中断原因，grant 只到本阶段 / 5 分钟 |
| PD-14 | 会话记录字段 | 阶段 / 开始结束 / 完成 / 中断 / 被跨过阶段齐全 |

### 8.3 合成判定（CP）

| ID | 场景 | 期望 |
|---|---|---|
| CP-01 | 单条 `locked` BLOCK | `NORMAL_BLOCK`；`overrideAllowed=false`、`overrideMode="locked"`；动作计划为空 |
| CP-02 | 单条 `open` BLOCK | `NORMAL_BLOCK`；`overrideAllowed=true`、`overrideMode="open"` |
| CP-03 | 单条 `reason` BLOCK | `NORMAL_BLOCK`；`overrideRequireReason=true`、`overrideReasonMinChars` 正确 |
| CP-04 | `locked` BLOCK + `reason` BLOCK | 页面级 `locked`；一条主记录；一个拦截页；两条明细 |
| CP-05 | ALLOW + BLOCK | `NORMAL_BLOCK`（ALLOW 不覆盖 BLOCK） |
| CP-06 | 一条 INACTIVE + 一条 ALLOW | `ALLOW` |
| CP-07 | 多条 `open` BLOCK | 页面 `open`；`applyOverride` 成功；终态 `OPENED_AFTER_OVERRIDE` |
| CP-08 | 多条 BLOCK、无 `locked`、至少一条 `reason` | 页面 `reason`；`reasonMinChars` 取最严 |
| CP-09 | `locked` 页面配了倒计时 / 提醒 | 不生成动作；突破被拒；不能放行 |
| CP-10 | `locked` + `open` / `reason` 同时 BLOCK | 只出一个拦截页；`locked` 优先；普通规则不重复弹窗 |
| CP-11 | 对 `ALLOW` / `TIME_ANOMALY` 调 `applyOverride` | `{ok:false,error:"OVERRIDE_NOT_ALLOWED"}` |
| CP-12 | 同一请求重复判定 | 复用请求记录；`pageShownCount ≤ 1` |
| CP-13 | 时间异常 + 命中规则 | `TIME_ANOMALY`；页面 `locked`；`overrideAllowed=false`；`naturalUnlockAt=null`；`unlock.enabled=false` |
| CP-14 | 提前解锁 grant 生效 | 该规则 `ALLOW` + `EARLY_UNLOCK`；其他规则仍按各自状态 |
| CP-15 | grant 过期 / 自然解锁先到 | 恢复 `BLOCK` / `ALLOW`；不修改规则 |
| CP-16 | 规则管全网，对象在 `exceptions` 里 | 该规则不参与判定；其它规则仍可拦截 |
| CP-17 | 对象不在 `exceptions` 里 | 正常按该规则时间层判定 |
| CP-18 | `exceptions` 只对本规则生效 | 另一条同对象规则仍产生自己的拦截结果 |
| CP-19 | 白名单相似域名（`safe.example.evil.com`） | 不被 `safe.example` exception 放行 |
| CP-20 | `open` 档突破、原因为空 | 成功；`log.override.reason=""`；终态 `OPENED_AFTER_OVERRIDE` |
| CP-21 | `reason` 档原因不足 | `{ok:false,error:"reasonTooShort",minChars}`；终态 `RETRYING` |
| CP-22 | 纯 `GATE` 页面（当天第 1 次打开） | `NORMAL_BLOCK`；`blockPage.gate={seconds:base, showDigits, endsAt:now+base*1000, ruleIds}`；`overrideAllowed=false` |
| CP-23 | 多条 `GATE` 规则同时 BLOCK | `seconds` 取 max；`showDigits` 任一 `false` → `false`；`ruleIds` 全列；各自 opens 从运行态取 |
| CP-24 | 闸门次数递增（第 3 次打开） | `seconds = base + 2*incrementSeconds`；`endsAt` 按递增后的秒数 |
| CP-25 | `GATE` + 非 `GATE` 同时 BLOCK | `blockPage.gate=null`；按普通拦截页处理（真实锁定优先） |
| CP-26 | 对闸门页调 `applyOverride` | `{ok:false,error:"OVERRIDE_NOT_ALLOWED"}` |
| CP-27 | 时间异常 + `GATE` 规则 | `TIME_ANOMALY`；`gate=null`；无突破 / 无提前解锁 |
| CP-28 | 明细带 `lockType` | 新类型明细为类型名；旧规则（`lockType=""`）明细为空串 |
| CP-29 | 纯闸门页面的动作 / 解锁 | `actions.steps=[]`；`unlock.perRule` 不生成入口（页面不显示解锁卡） |

### 8.4 突破限制 / 保护（EN）

| ID | 场景 | 期望 |
|---|---|---|
| EN-01 | `locked` 关闭规则 | 需 token；失败则拒绝（`DISABLE`） |
| EN-02 | `locked` 删除规则 | 需 token（`DELETE`） |
| EN-03 | `locked` 放宽时间 | 需 token；`RELAX_TIME` + 影响时段 |
| EN-04 | `locked` 加严（新增 BLOCK 段） | 仍需 token（`CONTENT_CHANGE`），不能绕过密码 |
| EN-05 | `locked` 修改对象（缩小 / 增加 exception） | 需 token（`CHANGE_TARGETS`） |
| EN-05b | `locked` 删除对象白名单 exception | 仍需 token（`CONTENT_CHANGE`） |
| EN-06 | `locked` → `reason` / `open` | 需 token（`LOWER_OVERRIDE`） |
| EN-07 | ALLOW 段内关闭 `locked` 规则 | 仍需 token |
| EN-08 | `locked` 拦截页 | `overrideAllowed=false`；无突破按钮 |
| EN-09 | `open` / `reason` 规则改设置 / 关闭 / 删除 | 允许；不需要 token |
| EN-10 | 新建或改成 `locked` 但没有密码 hash | 保存返回 `error:"noPassword"` |
| EN-10b | 旧数据 `locked` 无密码：编辑 / 删除 / 关闭 | 允许（`console.warn`，不写 auth），UI 提示 |
| EN-11 | token TTL 2 分钟 / 绑定 `ruleId` | 过期或拿去改别的规则 → `needsAuth` |
| EN-12 | `blockPagePolicy`：locked / reason / open | 返回正确 `overrideAllowed` / `overrideMode` / `overrideRequireReason` / `overrideReasonMinChars` |
| EN-13 | 时间异常调 `blockPagePolicy` | `overrideAllowed=false`、`overrideMode="locked"`、`showUnlock=false` |
| EN-14 | 每日解锁次数上限 | 超限拒绝；次日重置 |
| EN-15 | 冷却时间内再次解锁 | 拒绝并给剩余时间；不消耗次数 |
| EN-16 | 密码正确 / 错误 | 成功 / 失败可重试 |
| EN-17 | 密码存储 | 存储 / 日志 / 导出无明文 |
| EN-18 | 模拟缴费成功 / 取消 | 成功 grant / 取消可重试 |
| EN-19 | 管理员豁免 | 仅宿主验证 token 后成功 |
| EN-20 | 解锁作用域 | grant 只到本段 / 本会话；不修改规则 |
| EN-21 | 解锁失败 | 明确错误 + 可重试；不打开目标 |
| EN-22 | 规则变更日志 | ruleId / kind / overrideMode / auth / 影响时段齐全 |

### 8.5 摘要 / UI 数据（SM）

| ID | 场景 | 期望 |
|---|---|---|
| SM-01 | 黑名单 `locked` 摘要 | 徽章「不可突破」；含「每天 22:00–07:00 拦截」「当前拦截中」「07:00 后自动解除」 |
| SM-02 | 白名单摘要 | 含「每天 15:00–15:15 允许使用」「其余时间拦截」 |
| SM-03 | 周期摘要 | 含轮次 / 阶段 / 剩余时间 |
| SM-04 | 未生效摘要 | 含原因（未开始 / 已过期 / 已关闭） |
| SM-05 | 时间异常摘要 | 含「系统时间异常」；不承诺自动解除 |
| SM-06 | 剩余解锁次数 | 正确显示 / 用尽 / 冷却文案 |
| SM-07 | 时间轴数据 | BLOCK/ALLOW 段、当前游标、周期阶段、`overrideMode` / `overrideText` 齐全 |
| SM-08 | 当前生效面板 | 按对象合并；`locked > reason > open`；下一切换正确 |
| SM-09 | 规则预览 | 「突破」行为直接打开 / 需写原因（至少 n 字）/ 不可突破 |
| SM-10 | 徽章三档 | `open` →「可突破」、`reason` →「需原因」、`locked` →「不可突破」 |
| SM-11 | 6 类徽章 / 类型摘要 | 徽章 =「类型名 · 突破档位」；摘要分别是「每 25 分钟可用 15 分钟（起点 09:00）」「每次打开等 10 秒（每次 +5 秒）」「周历 2 段，锁定选中时段」「每天 22:00 锁 60 分钟（可立即锁定）」「每天可用 30 分钟，超出锁到次日」「隐藏 N 组关键词卡片 · 滚 N 屏停住」 |
| SM-12 | GATE / LIMIT 时间轴 | `buildTimelineModel(...).hasTimeline===false`、`segments=[]`；UI 显示「没有可投影的时间窗」 |
| SM-13 | POMODORO 时间轴 | UI 直接按墙钟 x/y 投影 96 格；当前时刻落在放行段 / 拦截段与时间层一致 |
| SM-14 | TIMED 时间轴 / 立即锁定 | `scheduled` 段投影 3 段（含 22:30 BLOCK）；手动锁生效时摘要追加「已锁定到 HH:MM」 |
| SM-15 | 验证弹窗运行态 | `RULES_LIST.runtime` → `clock.runtime` 映射正确：gate 显示「会先等 N 秒」、limit 显示「今日已用 X / Y 分钟」 |
| SM-16 | 最近事件 | `limit_reached` →「限额用尽」、`manual_lock` →「立即锁定」（带 until） |

### 8.6 端到端示例（INT）

| ID | 场景 | 期望 |
|---|---|---|
| INT-A | 示例 A 22:00 / 06:12 / 07:00 / 23:01+grant | 不可突破；自然解锁 07:00；`OVERRIDE_NOT_ALLOWED`；倒计时不执行；密码 1 次/日 → `OPENED_AFTER_UNLOCK` |
| INT-B | 示例 B 对象白名单：`news.example` / `study.example` / `C:\Docs\report.pdf` | 非白名单不可突破拦截；白名单对象不受该规则控制；白名单不误伤相似域名 |
| INT-B2 | 示例 B2 时间白名单 15:14:59 / 15:15:00 | 放行 / 立即不可突破拦截；次日 15:00 自然解锁 |
| INT-C | 示例 C 13:12 / 13:27 / 14:58 / 15:05 / 15:15 | 专注 BLOCK / 短休息 BLOCK / 短休息 BLOCK / 长休息 ALLOW / 会话结束 ALLOW；`locked` 无突破 |
| INT-D | 示例 D 20:30 / 原因不足 / 原因达标 | `reason` 档；`reasonTooShort` 可重试；达标突破 → 倒计时 → `OPENED_AFTER_OVERRIDE` |
| INT-M | 多规则 `locked` + `reason` 同时命中 | 页面取 `locked`；一个拦截页；突破被拒 |
| INT-X | 时间异常命中任意规则 | `TIME_ANOMALY`；无突破 / 无提前解锁 |
| INT-E | 示例 E POMODORO 08:05 / 08:40 / 08:45 / 08:50 | 放行 / 拦截（自然解锁 08:45）/ 放行；`locked` 无突破 |
| INT-F | 示例 F GATE 第 1 次 / 第 3 次 / 次日第 1 次 | 等 30 / 50 / 30 秒；`showDigits=false`；`overrideAllowed=false`；未到点 `ENGINE_OPEN` → `gateNotFinished` |
| INT-G | 示例 G SCHEDULE lock 10:00 / 13:00；allow 方向 | 选中时段拦截（自然解锁 12:00）/ 段外放行；allow 方向选中时段放行、其余拦截 |
| INT-H | 示例 H TIMED 22:30 / 23:30 / 立即锁定 20:05 | 定时段拦截（23:00 解除）/ 段外放行 / `MANUAL_LOCK` 到 20:35 |
| INT-I | 示例 I LIMIT 10/30 → 30/30 → 跨日归零 | 放行 `UNDER_LIMIT` / 拦截 `LIMIT`（次日 00:00）/ 新的一天重新放行 |
| INT-GATE | 真实导航打开闸门站点 | 先累计 `engineGateOpens` 再重算 `seconds`；拦截页倒计时到点「继续」→ 打开并写 bypass；心跳不重复计数 |

### 8.7 日志（LOG）

| ID | 场景 | 期望 |
|---|---|---|
| LOG-01 | 一次 `locked` 拦截 | 一条主记录 + 明细；`overrideMode="locked"`；初始 `finalOutcome="BLOCKED"` |
| LOG-02 | 一次 `open` 突破 | `overrideAttempted/overrideResult` + `override_attempt`；终态 `OPENED_AFTER_OVERRIDE` |
| LOG-03 | 一次 `reason` 突破 | `override_result` 事件带 `reason`；`engineLog` + `engineOverrides` 各一条 |
| LOG-04 | 解锁成功 / 失败 | 方法、结果、错误码、grantUntil |
| LOG-05 | 自然解锁 | 事件含 from/to/segmentId |
| LOG-06 | 规则关闭 / 编辑 / 删除 | 记录 kind、overrideMode、auth、影响时段 |
| LOG-07 | `engineOverrides` 超过 1000 条 | 丢最旧；`ENGINE_OVERRIDE_STATS` 聚合正确 |
| LOG-08 | 突破原因为空 | `engineLog.reason=""`；统计归「（未填写）」 |
| LOG-09 | 密码 / token | 永不出现在日志 |
| LOG-10 | 限时额度刚好用尽 | `engineLog` 写一条 `limit_reached`（带 `ruleId` / `ruleName` / `secs`）；同一天继续累计但不再重复记 |
| LOG-11 | 立即锁定 | `engineLog` 写 `manual_lock`（带 `ruleId` / `ruleName` / `until` / `durationMins`） |
| LOG-12 | 跨日 / 心跳接线 | 跨日 `engineLimitUsage` / `engineGateOpens` 归零；`noteUsage` 在 `safeFlush` 之后 fire-and-forget，无痕被挡不计数 |

### 8.8 锁定类型（LT）

| ID | 场景 | 期望 |
|---|---|---|
| LT-01 | `lockType` 大小写 / 非法值 / `"NONE"` / `"OFF"` | 归一为大写合法值；非法与 `NONE` / `OFF` → `""` |
| LT-02 | `lockType` 显式 POMODORO | 六组 config 只保留 `pomodoro`；`segments=[]`；`timeModel=PERIODIC`、`defaultState=ALLOW` |
| LT-03 | `allowMins >= periodMins` | `_configErrors` 含 `BAD_POMODORO`；clamp 到 `periodMins-1` |
| LT-04 | `gate.seconds < 1` / `timed.durationMins < 1` / `limit.dailyMins < 1` | 分别 `BAD_GATE` / `BAD_TIMED` / `BAD_LIMIT`；clamp 到下限 |
| LT-05 | `SCHEDULE` lock / allow | lock：`BLACKLIST` / `ALLOW` / 段 `BLOCK`；allow：`WHITELIST` / `BLOCK` / 段 `ALLOW` |
| LT-06 | `TIMED` scheduled true / false | true：一条 daily 段 `[startAt, startAt+durationMins)`；false：`segments=[]` |
| LT-07 | `lockType=""` 旧规则 | 归一化 / 判定 / 摘要逐位不变；允许 `once` / `dates` / 周期段 |
| LT-08 | POMODORO 墙钟 x/y 边界 | 08:05 放行 / 08:40 拦截（自然解锁 08:45）/ 08:50 放行；毫秒边界准确 |
| LT-09 | POMODORO 起点 / DST / 跨天 | 按本地墙钟循环；不存在时刻顺延、重复时刻取较早者 |
| LT-10 | GATE 任意时刻 | 恒 `BLOCK`、`reason="GATE"`、`nextChangeAt=naturalUnlockAt=null`；关闭 / 过期规则仍 `INACTIVE` |
| LT-11 | LIMIT 读运行态 | 未超额 `ALLOW` + `UNDER_LIMIT`；超额 `BLOCK` + `LIMIT` + 次日 00:00；无运行态按 0 秒 |
| LT-12 | LIMIT 跨日 | 运行态 `date` 不是今天 → 视为 0 秒 |
| LT-13 | TIMED 手动锁覆盖 | `timed_<id>.until > now` → `BLOCK` + `MANUAL_LOCK`；`nextChangeAt=naturalUnlockAt=until`；段外也拦 |
| LT-14 | TIMED 无手动锁 | 沿用 `scheduled` 段结果（含自然解锁） |
| LT-15 | SCHEDULE 判定 | 复用段判定，无新逻辑；`naturalUnlockAt` 由段扫描给出 |
| LT-16 | `canEverLeaveBlock` | GATE / LIMIT → `false`；POMODORO → `true`；旧类型按段判断 |
| LT-17 | `computeNextChange` | POMODORO / LIMIT 直接给类型结果；GATE → `null`；TIMED 手动锁 → `until`；SCHEDULE → 段扫描 |
| LT-18 | `sampleRuleState` | POMODORO / GATE / LIMIT 与 `evaluateTimeLayer` 同值（含时钟异常 fail-closed）；SCHEDULE / TIMED / 旧规则仍走轻量段采样 |
| LT-19 | 时钟注入 `runtime(key)` | `limit_` / `gate_` / `timed_` 前缀返回运行态；缺省 / 跨日按空处理 |
| LT-20 | `ruleSignature` / `timeSignature` | 含 `lockType` 与六组 config，改类型参数被视为时间语义变化 |

---

## 9. 实现模块契约（跨模块边界）

只有以下接口允许跨模块调用；不得各自实现「合成判定 / 多规则优先级 / 拦截状态机」。

| 文件 | 责任 | 导出（挂 `globalThis`） | 单测 |
|---|---|---|---|
| `src/lib/rule-model.js` | 字段归一化 / 枚举 / 时间工具 / 规则匹配 / 对象白名单 / 突破档位推导 / 6 类锁定类型与配置归一化 | `RULE_ENGINE_VERSION`、`LOCK_TYPE`、`OVERRIDE_MODE`、`DECISION`、`FINAL_OUTCOME`、`LOG_ACTION`、`normalizeRule`、`normalizeSegment`、`normalizeLockType`、`normalizePomodoroConfig`、`normalizeGateConfig`、`normalizeScheduleConfig`、`normalizeTimedConfig`、`normalizeLimitConfig`、`normalizeOverrideConfig`、`normalizeProtectionConfig`、`ruleSignature`、`ruleMatchesTarget`、`ruleAppliesToTarget`、`localDateKey`、`hhmmToMins` 等 | `tools/test-rule-model.js` |
| `src/lib/rule-time.js` | 时间层：段判定、重叠、有效日期、下一变化、周期阶段、6 类锁定判定（`lockType` 分派）、运行态经 `clock.runtime` 读取 | `evaluateTimeLayer`、`evaluateSegment`、`resolvePeriodicPhase`、`buildPhaseTimeline`、`computeNextChange`、`createClock` | `tools/test-rule-time.js` |
| `src/lib/rule-compose.js` | 两层合成、优先级、单主记录、动作计划、拦截页模型（含纯闸门 `gate`）、突破 | `evaluateOpenRequest`、`composeDecision`、`mergeActionPlans`、`mergeOverrideMode`、`makeBlockPageModel`、`applyOverride`、`finalizeOutcome`、`recordUserAction`、`reEvaluateWithGrant` | `tools/test-rule-compose.js` |
| `src/lib/rule-unlock.js` | 解锁配置、密码哈希、次数 / 冷却、模拟缴费、grant、规则变更保护、拦截页突破出口判定、14 天采样（6 类锁定的 `sampleRuleState`） | `verifyPasswordHash`、`createPasswordHash`、`attemptEarlyUnlock`、`summarizeUnlockBudget`、`sampleRuleState`、`guardRuleChange`、`isRuleTightening`、`blockPagePolicy`、`makeGrant`、`buildRuleChangeLog` | `tools/test-rule-unlock.js` |
| `src/lib/rule-summary.js` | 摘要 / 徽章 / 状态 / 时间轴 / 当前生效面板数据（含 6 类类型文案与 `hasTimeline`） | `buildRuleSummary`、`buildTimelineModel`、`buildActiveRulesPanel`、`formatClock`、`formatDuration`、`formatTimeRange` | `tools/test-rule-summary.js` |
| `src/lib/rule-host.js` | URL → 目标、决策 → 页面 view（含 `gate` 透传）、时钟异常检测、协议常量 | `engineTargetForUrl`、`engineRuleList`、`engineRuleStatus`、`engineDecisionView`、`enginePublicGate`、`createAnomalyDetector`、`ENGINE_PROTOCOL` | `tools/test-rule-host.js` |
| `src/lib/rule-content.js` | CONTENT 计划合成：关键词并集、滚动摩擦取最小、每日总量 / 次数 | `computeContentPlan` | `tools/test-rule-content.js` |
| `src/lib/quick-rule.js` | 弹窗快捷项 → 完整 v2 规则（不写旧字段） | `buildQuickRule` | `tools/test-quick-rule.js` |
| `src/lib/engine-runtime.js` | SW 侧运行时：导航判定、拦截请求、解锁、突破、打开、日志、保护、旧规则迁移、运行态（限时 / 闸门次数 / 立即锁定） | `FFEngine.{install, handleMessage, handleNavigation, enforceOpenTabs, getRecord, loadContext, evaluateTarget, noteUsage, clock, logEvent, migrateLegacyRules, isEngineRule}` | `tools/test-engine-runtime.js` |

集成层（SW / 拦截页 / 规则页）只消费以上导出；示例 A–I 端到端在 `tools/rule-engine-walkthrough.js`（E–I 对应 6 类锁定）。

加载顺序：`constants.js` → `rule-model.js` → `rule-time.js` → `rule-unlock.js` → `rule-compose.js` → `rule-summary.js` → `rule-host.js` → `engine-runtime.js`（SW `importScripts` / 页面 `<script>` / 测试 `require` 一致）。

---

## 10. 验收标准映射

| # | 验收标准 | 证明 |
|---|---|---|
| 1 | 每条规则可独立配置时间层和突破限制档位 | 字段表 §1；`normalizeRule` 测试；示例 A–I |
| 2 | `locked` 规则不能被直接关闭 / 修改，BLOCK 拦截不能被绕过 | `guardRuleChange` EN-01..07；`blockPagePolicy` EN-08/12/13；INT-A/C |
| 3 | `locked` BLOCK 时倒计时 / 原因不能放行 | `evaluateOpenRequest` CP-09；INT-A |
| 4 | 时间白名单 15 分钟计算正确，窗口结束立即拦截；对象白名单只对本规则生效 | TL-14/15；CP-16..19；INT-B/B2 |
| 5 | 番茄多周期状态正确，BLOCK/ALLOW 按配置 | PD-01..14；INT-C |
| 6 | 多规则命中有唯一合并拦截页，突破档位取最严 | CP-04/07/08/10/12；`makeBlockPageModel` |
| 7 | 自然解锁 / 提前解锁 / 突破可追溯 | LOG-02/03/04/05；grant 测试 |
| 8 | 跨天、时区、系统时间异常有处理 | TL-03..06/22..24；PD-10..12 |
| 9 | 所有判定有单测，覆盖正常、边界、异常 | §8 全表 + 端到端 |
| 10 | 密码不明文；缴费为模拟接口 | EN-16/17/18；日志 LOG-09 |
| 11 | 突破原因进入日志与统计 | LOG-03/07；`ENGINE_OVERRIDE_STATS` |
| 12 | 6 类锁定可配置、归一化正确、旧规则行为不变 | §1.9；LT-01..07；§8.8 全表 |
| 13 | 番茄钟墙钟 x/y、边界毫秒、`nextChangeAt` / `naturalUnlockAt` 正确 | LT-08/09/16/17；INT-E |
| 14 | 纯闸门页面唯一出口 = 等满时间；混合页面按真锁；未到点拒绝打开 | CP-22..29；INT-F / INT-GATE |
| 15 | 限定时间按前台累计、用完锁到次日 00:00、跨日归零 | LT-11/12；LOG-10/12；INT-I |
| 16 | 计划锁定周历 / 锁定倒计时 + 立即锁定可用 | LT-05/06/13/14；SM-14；INT-G/H |
| 17 | 运行态 3 键 / `clock.runtime` 映射 / `RULES_LIST.runtime` 一致 | LT-19；LOG-12；SM-15；INT-GATE |

---

## 11. 需要确认的问题（附建议默认）

1. **白名单的语义已确认**：白名单 = **规则级对象例外**（`exceptions`），不是全局 allowList。规则可以管全网 / 全部文件，但列出的网站或文件不归这条规则管；其它规则仍可拦截它们。时间层的「每天 15 分钟」是**时间白名单**（`timeModel=WHITELIST`），与对象白名单分开；固定窗口，不累计、不补发。
2. **周期会话如何开始？** 建议每天 `startAt` 自动开始（示例 13:00）；手动开始作为可选扩展。暂停 / 恢复由宿主持久化。
3. **休眠 / 唤醒按墙钟还是活跃时长？** 建议默认墙钟（番茄钟语义），宿主可切 `active_time`；两者都要测。
4. **系统时间异常时所有命中规则都按 `TIME_ANOMALY` fail-closed 拦截？** 已确认是；页面不可突破、不提供提前解锁入口，未命中规则的请求只记异常日志。
5. **`locked` 规则的编辑策略？** 已确认：任何内容变化（保存 / 删除 / 关闭 / 加严）都要 `ENGINE_RULE_AUTH` token，token 2 分钟且绑定 `ruleId`；`open` / `reason` 档不要密码。
6. **应用进程 / 设备功能目标 v1 是否实现识别？** 建议只定义 `Target` 接口 + mock 适配器，真实识别由宿主提供；本任务只验收域名 / URL。
7. **模拟缴费的 UI 文案与流程？** 建议明确标注「模拟缴费，不接真实支付」，取消可重试，成功只发 grant。
8. **时区粒度？** 建议 v1 只支持宿主本地时区；每段 `timezone` 字段保留，跨时区统一换算到宿主本地。
9. **旧锁定数据如何处理？** 按用户要求：全部删除、不迁移、不保留备份；首次启动清理旧 `locks` / 书签标记 / 旧令牌。
10. **新规则默认突破档位？** 默认 `open`（可突破）；用户显式选 `reason` / `locked`。新建或改成 `locked` 必须先设密码，否则保存返回 `noPassword`。
11. **6 类锁定与旧判断方式的关系？** 已确认：互斥开关 `lockType`；空串 = 阶段 1 旧行为（逐位不变）。旧 DNR 规则 / 旧配额字段在 SW 启动时单向、幂等迁移为 v2；用户在 UI 改选类型时写新配置（先确认「会清除旧时段 / 周期设置」）。
12. **闸门次数什么时候 +1？** 已确认：只由真实导航触发（先累计再重算秒数）；心跳 / `enforceOpenTabs` 跳过纯闸门页面，避免每分钟刷次数。
13. **限时累计口径？** 已确认：只算网站在前台可见的时间（`TRACKING_HEARTBEAT` 结算成功后 `noteUsage`），心跳约 10 秒一次；关标签瞬间最后一段最多少 10–15 秒，`noteUsage` fire-and-forget 可能丢尾段。
14. **「立即锁定」要不要密码？** 已确认：不要（加严操作）；只对启用的 `TIMED` 规则有效。

---

## 12. 实现状态（2026-11-23，v2.1）

| 模块 | 文件 | 单测 | 结果 |
|---|---|---|---|
| 元模型 / 时间工具 / 对象白名单 / 突破档位 / 6 类锁定归一化 | `src/lib/rule-model.js` | `tools/test-rule-model.js` | 239 passed |
| 时间层 / 周期 / 6 类锁定判定 | `src/lib/rule-time.js` | `tools/test-rule-time.js` | 250 passed |
| 突破限制 / 提前解锁 / 守卫 / 类型采样 | `src/lib/rule-unlock.js` | `tools/test-rule-unlock.js` | 247 passed |
| 两层合成 / 优先级 / 主记录 / 突破 / 闸门页面 | `src/lib/rule-compose.js` | `tools/test-rule-compose.js` | 173 passed |
| 摘要 / 时间轴 / 面板数据 / 类型文案 | `src/lib/rule-summary.js` | `tools/test-rule-summary.js` | 291 passed |
| 宿主适配 / SW 运行时 / 运行态 / 旧规则迁移 | `src/lib/rule-host.js` / `src/lib/engine-runtime.js` | `tools/test-rule-host.js` / `tools/test-engine-runtime.js` | 65 + 344 passed |
| 弹窗快捷规则 → 完整 v2 | `src/lib/quick-rule.js` | `tools/test-quick-rule.js` | 389 passed |
| 内容屏蔽计划合成 | `src/lib/rule-content.js` | `tools/test-rule-content.js` | 42 passed |
| 示例 A–D / B2 + 示例 E–I（6 类锁定）/ 多规则 / 时间异常端到端 | `tools/rule-engine-walkthrough.js` | 同文件 | 93 passed |

- 旧 v3「锁」功能已全部删除（存储键 / 消息 / 物化规则 / 书签标记 / UI / 11 语言 165 个键 / 旧测试与旧方案文档），SW 启动时一次性清理遗留数据。
- **已接线可用**：SW `importScripts` 加载规则引擎与 `engine-runtime.js`；**所有规则都不生成 DNR**（manifest 不申请 `declarativeNetRequest`），由 `tabs.onUpdated` + 每分钟 heartbeat + `engine_boundary` alarm 统一判定；`ENGINE_*` 消息负责请求 / 解锁 / 突破 / 打开 / 保护 / 立即锁定。旧 DNR 运行时已删除。
- **运行态**：`engineLimitUsage` / `engineGateOpens` / `engineGatePasses` / `engineTimedLocks`（local）+ `engineGateSessions`（session）经 `_runtime` 缓存 → `clock().runtime()` 注入时间层 / 合成；`TRACKING_HEARTBEAT` 结算后 fire-and-forget 调 `FFEngine.noteUsage()`；`ENGINE_LOCK_NOW` 写 `engineTimedLocks` 并 `enforceOpenTabs()`；纯闸门页面导航时按「规则 + 站点家族」累计 `engineGateOpens`，心跳跳过；等满后 `ENGINE_OPEN` 写 pass / 会话。
- **拦截页**：`?r=engine&req=<id>` 展示命中规则、突破限制三档、自然解锁轮询、密码/模拟缴费/限时豁免、倒计时；`locked` 与 `TIME_ANOMALY` 无突破入口；`view.gate` 非空时显示 `#engine-gate-card`（数字 / 「请稍候…」+ 进度条 / 到点「继续」），未到点 `ENGINE_OPEN` 返回 `gateNotFinished`；旧普通拦截页仍保留。
- **规则页**：锁定 → 规则里的「规则引擎」卡是**唯一规则 UI**；第 1 段选 6 类锁定，第 3 段按类型切面板（计划锁定 7×24 周历拖选），TIMED 卡有「立即锁定」，GATE / CONTENT 隐藏解锁 / 突破段，GATE / LIMIT / CONTENT 无时间轴；旧规则（`lockType=""`）保持旧判断方式，旧 Rule Manager / Block List / Allowlist / Never Track / 快速加规则卡 / 旧 Add Rule 弹窗已从 `index.html` 删除，旧规则在 SW 启动或 storage 变化时自动迁移为 v2。引擎 UI 已拆到 `src/dashboard/modules/engine-rules-ui.js`，卡片骨架静态声明在 `index.html`。
- **数据分析页**：「突破限制」统计卡（`az-ov-*`）读取 `ENGINE_OVERRIDE_STATS`：总次数 / 今日、原因排行、最近记录；空态静默。
- 协议见 `docs/rule-engine-host-protocol.md`（v2.1）。`ENGINE_*` 用 session 存请求 / auth，local 存 grants / usage / log / overrides / 运行态三键。
- 已知取舍：`isRuleTightening` 用未来 14 天、默认 5 分钟采样（纯 `evaluateTimeLayer` 每次会扫未来边界，太慢）；短于步长的 BLOCK 窗口可能漏判，UI 侧应异步执行。管理员豁免只保留协议位，UI 未开放 token 入口。限时计数只来自约 10 秒一次的心跳（尾段可能丢 10–15 秒）；闸门等待中回拨系统时间会让等待变长（`endsAt` 不回锚）；非必跑旧 ui-smoke target（`flow-engine-audit` / create-variants / edit-variants 等）仍按阶段 1 的「判断方式」DOM 写，未跟着更新。
- 冒烟（DSH 工具箱，`--root` 指向本项目 `src`）：`flow-engine-dashboard` 146、`flow-blocked-engine` 131、`flow-analytics` 129、`flow-categories` 37、`flow-custom-categories` 9、`flow-content-filter-probe` 30、`flow-popup-audit` 6、`flow-settings-audit` 4，均需全绿；`RULE_ENGINE_VERSION="2.0"`。旧 `targets/flow-lock.mjs` 已随锁功能失效。

## 13. 冻结签名

- 契约版本：`v2.1`
- 冻结时间：2026-11-23（v1.0 冻结于 2026-10-24；v1.1 把强度层从旧两档改为突破限制三档 `open` / `reason` / `locked`；v2.0 把「判断方式」改为 6 类锁定 `lockType`；v2.1 补齐 CONTENT 内容屏蔽、删除 DNR 第二套拦截、把旧配额迁移写进契约）
- 变更流程：任何字段 / 判定顺序 / 枚举变更，必须先改本文并重新跑 §8 全表；子代理不得自行改契约。
