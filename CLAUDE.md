# Flow 开发契约（CLAUDE.md）

> 这份文件是**开发契约**，不是变更日志。历史改动写进 `CHANGELOG.md`，引擎语义写进
> `docs/rule-engine-contract.md`。任何人（包括 AI 代理）改动本仓库前必须先读完本文
> 和 `docs/rule-engine-contract.md` 的相关章节。
>
> 目标：让「改对」是可验证的，而不是靠记忆。本文的每一条约束都尽量由脚本或测试兜底；
> 不能自动检查的，写进最后的独立审查协议。

---

## 1. 仓库与环境

Flow 是 Chrome / Edge / Firefox MV3 扩展的**未压缩源码仓库**，个人 fork（上游 GPL-3.0）。

- 本仓库是源码，不是 Chrome 加载目录。本机运行目录是并列的
  `...\Project\Using\Flow-Chrome-Extension`（压缩产物）。
- 改源码 → `npm run build -- --yes` → 把 `dist/chrome` 同步到运行目录。不要直接改运行目录。
- 产物 `dist/`、`release/`、`generated/`、`backup/` 已被 `.gitignore` 忽略，**永不提交**。

```bash
npm install
npm run build -- --yes     # 11 语言校验 → 契约检查 → esbuild 压缩 → dist/{chrome,edge,firefox}
npm run check              # 只跑契约静态检查
npm test                   # 全部 node 测试
```

Node 在部分 MSYS shell 里不在 PATH；需要时用 DSH 运行时自带的
`...\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`。
**不要**把个人机器的绝对路径写进仓库脚本。

---

## 2. 目录与所有权

| 路径 | 职责 | 禁止 |
|---|---|---|
| `src/lib/rule-model.js` | 规则元模型、字段归一化、枚举、Target、时间工具 | I/O、DOM、`Date.now()`（时间由调用方注入） |
| `src/lib/rule-time.js` | 时间层唯一实现：6 类锁定判定、跨天、DST、fail-closed | 读写存储、读系统时间 |
| `src/lib/rule-compose.js` | 多规则合成、取最严、唯一拦截页 / 动作计划 | 另写时间语义 |
| `src/lib/rule-unlock.js` | 提前解锁、密码哈希、grant、突破守卫 | 接真实支付 |
| `src/lib/rule-summary.js` | 卡片摘要、时间轴、面板数据（纯函数） | DOM / i18n 副作用 |
| `src/lib/rule-host.js` | URL → Target、决策 → 页面 view、协议常量 | 拦截逻辑 |
| `src/lib/rule-content.js` | CONTENT 计划合成（关键词并集 / 屏数取最小） | 导航锁判定 |
| `src/lib/quick-rule.js` | 弹窗快捷规则 → **完整 v2 规则** | 旧配额字段 |
| `src/lib/engine-runtime.js` | SW 侧真实运行时、消息、迁移、运行态 | DOM |
| `src/background/service-worker.js` | 计时、消息路由、badge、tabLimit、生命周期 | **第二套拦截引擎**、DNR 拦截 |
| `src/dashboard/dashboard.js` | 页面编排、分类、设置、轻量 UI | 时间语义、规则元模型 |
| `src/dashboard/modules/engine-rules-ui.js` | 规则卡 / 规则弹窗 / 引擎 UI | 时间语义、直接改存储之外的状态 |
| `src/blocked/` | 只渲染引擎给的决策（`?r=engine`）；旧页只保留 tabLimit | 自行判定放行 / 拦截 |
| `src/content/content-filter.js` | 按 `CONTENT_PLAN_GET` 执行内容屏蔽 | 自行发明规则 |

**一个文件同一时刻只有一个写者。** 多个代理并行时，先划文件所有权；跨文件改动由 lead
集成并复核 diff。不要让两个代理同时改 `dashboard.js`。

---

## 3. 架构不变量（违反即视为回归）

1. **唯一时间语义**：任何「现在该不该拦」的判断只能来自 `rule-time`（经
   `rule-compose` 合成）。UI、拦截页、内容脚本、SW 计时器都不得另写一套。
2. **唯一导航拦截路径**：`engine-runtime` 的 `tabs.onUpdated` + heartbeat +
   `engine_boundary` alarm。**不得使用 `declarativeNetRequest` 拦截页面**；
   manifest 不申请该权限。tabLimit 是独立的标签页计数功能，不是拦截引擎。
3. **唯一规则形状**：所有新写入的规则必须是 v2（含 `targets` / `timeModel` /
   `overrideConfig`；有类型时含 `lockType` 与对应配置）。**禁止再写**
   `timeLimitEnabled` / `dailyLimitSecs` / `sessionLimitEnabled` / `cooldownEnabled` /
   `hopGuardEnabled` 等旧字段。旧数据只允许经 `migrateLegacyRules()` 单向迁移。
4. **锁定类型只有一份枚举**：`RULE_MODEL.LOCK_TYPE`（`POMODORO` / `GATE` /
   `SCHEDULE` / `TIMED` / `LIMIT` / `CONTENT`）。`normalizeLockType`、UI 类型卡、
   摘要都从它派生；禁止再复制数组或硬编码字符串列表。
5. **CONTENT 不是导航锁**：不生成拦截页、不参与时间层、不参与解锁 / 突破；
   规则启用即生效，只由 `CONTENT_PLAN_GET` 下发给内容脚本。
6. **多规则取最严**：`ALLOW` 不覆盖任何 `BLOCK`；突破档位 `locked > reason > open`；
   多条 `BLOCK` 时自然解锁取最晚；CONTENT 之间关键词并集、屏数 / 每日上限取最小
   （0 = 不限，不能放宽别人的封顶）。
7. **TIME_ANOMALY fail-closed**：时钟回拨 > 2 分钟一律按异常处理；不显示虚假的自然
   解锁时间，不提供解锁入口，任何全局豁免都不生效。
8. **对象白名单 ≠ 全局白名单**：`rule.exceptions` 只把对象从这一条规则摘出去；
   全局 `allowList` 才豁免所有 BLOCK。两者不得混用字段或文案。
9. **迁移幂等**：`migrateLegacyRules()` / `categoryRules` 迁移 / 旧设置清理重复执行
   结果不变；不得因迁移丢 `instantBlock`、`expiresAt`、时段、对象。
10. **拦截页只渲染决策**：不得在页面里重新判断时间或放宽档位；`locked` /
    `TIME_ANOMALY` 不出现突破入口。
11. **规则保护**：`overrideConfig.mode=locked` 的编辑 / 删除 / 关闭 / 改密码必须走
    `ENGINE_RULE_AUTH` 的 2 分钟 token（无密码的迁移规则允许直接改，防锁死，并
    `console.warn`）。

---

## 4. 数据与兼容

- 运行态键：`engineLimitUsage` / `engineGateOpens`（按「规则 + 站点家族」分桶）/
  `engineGatePasses` / `engineTimedLocks`（local）/ `engineGateSessions`（session）。
  运行态只经 `clock.runtime()` 进入时间层。
- 日志：`engineLog`（≤500）、`engineOverrides`（≤1000）；`engineRequests` /
  `engineAuth` 用 session。
- 密码只存 `v3:iterations:salt:hash`；缴费只走 mock。
- 删除功能时必须同时：删 UI、删消息分支、删存储键、删 i18n 键、加一次性 purge。
- 旧数据清理必须幂等，且不能误删用户仍在用的数据。

---

## 5. i18n 规则

- 新增用户可见文案必须走 `t_()` / `trans()` / `ET()`；不允许硬编码中文。
  （引擎卡片 / 拦截页的历史中文兜底也必须补键。）
- **每个 `ET("key", ...)` 的 key 必须在 11 个语言包都存在**；缺失由构建硬失败。
  非英文语言暂未翻译时写英文占位，不写中文。
- 带参数的 message 只能使用 `$name$` 命名占位符；`$1$` 会导致扩展无法加载。
- 改 key 名视为破坏性变更：必须同步 11 个文件与所有调用点。

---

## 6. UI 规则

- 主界面的骨架必须声明在 HTML 里；**禁止用运行时 JS 注入整块主 UI**
  （`#engine-rules-card` 必须直接出现在 `index.html`）。
- 页面文件按职责拆模块；`dashboard.js` 只做编排，目标 ≤ 4500 行。
- 密度：1366×900 下规则卡 ≤ 260px；同一信息只出现一次（今日状态 / 下一切换 /
  突破档位 / 解锁次数不得重复）。
- 弹窗：header 实底 + 阴影；`body` 底部留出页脚高度；未启用某能力时禁用其子选项。
- 数据口径：日均 = 区间总时长 ÷ 区间自然天数；单日视图不显示「日均」；同一指标只
  保留一组数字。
- 空状态：没有内容就不渲染整张卡，不要留空壳。

---

## 7. AI 开发流程

### 开始前

1. 读本文 + `docs/rule-engine-contract.md` 相关章节 + 目标文件。
2. `git status` 必须干净或明确知道现有改动；不要覆盖别人的未提交改动。
3. 跑一次相关基线测试 / 冒烟，记下通过数；失败先报告，不要盲改。
4. 声明文件所有权。跨模块改动先写清计划，再动手。

### 编辑中

- 小步改，先删后加；删除前用 `grep` 证明无消费者（含 HTML 内联事件、`window.*`、
  字符串引用）。
- 不整文件重排；不引入新依赖，除非有明确理由并说明。
- 不把一次性的诊断脚本、回复文件、截图、临时 target 留在仓库。
- 发现契约本身有问题：先改文档 + 测试，再改实现。

### 完成前（Definition of Done）

1. 相关 node 测试全过；新增行为有测试。
2. `npm run check` 通过。
3. `npm run build -- --yes` 通过（不是「构建打印成功但走了 fallback」）。
4. 相关 UI 冒烟全过，0 JS 错误。
5. `git status` 只包含预期文件；无临时文件、无产物。
6. 报告：改了哪些文件、设计取舍、每条验证的真实数字、遗留风险。

### 提交

- Conventional Commits；一个逻辑变更一个 commit。
- 引擎契约、实现、测试、文档同一次提交。
- 提交前 `git diff` 自审；不要提交 `dist/`、`release/`、`generated/`。

---

## 8. 验证门禁

| 改动范围 | 必跑 |
|---|---|
| `rule-model` / `rule-time` / `rule-compose` / `rule-unlock` / `rule-summary` / `rule-host` | 对应 `tools/test-rule-*.js` + build |
| `engine-runtime` / `service-worker` / 迁移 | `test-engine-runtime` + `rule-engine-walkthrough` + build |
| popup / quick-rule | `test-quick-rule` + popup 冒烟 |
| dashboard / 规则卡 / 弹窗 | `flow-engine-dashboard` 冒烟 + build |
| 数据分析 | `flow-analytics` 冒烟 |
| 拦截页 | `flow-blocked-engine` 冒烟 |
| 内容屏蔽 | `test-rule-content` + `flow-content-filter-probe` 冒烟 |
| i18n | 11 语言 JSON 解析 + 构建校验 |
| 任何改动 | `npm run check` |

UI 冒烟在 DSH 工具箱 `C:\Users\Programmer Zha\.dsh\tools` 下：

```bash
node ui-smoke.mjs targets/<target>.mjs --root "C:/Users/Programmer Zha/Documents/Project/Flow/src"
```

target 必须支持 `FLOW_SRC` / `SMOKE_ROOT` 覆盖，**不得硬编码某个人的项目路径**。

---

## 9. 文件卫生

- 仓库根只放：源码、构建 / 测试脚本、契约与说明文档、上游社区文件。
- 不提交：审查回复、临时脚本（`tmp-*`）、`*-review*`、截图、构建副本、演示数据。
- `docs/` 只保留长期有效的文档：引擎契约、宿主协议。
- 历史设计稿（已被契约取代的 phase 文档）、过期截图、过期配置管线一律删除。
- 删除文件前确认没有构建 / 测试 / 文档引用。

---

## 10. 文档规则

- `docs/rule-engine-contract.md` 是**唯一引擎规格**；代码与测试以它为准。
  改语义必须同一次改它，并更新文末验收计数。
- 本文只写**稳定约束与流程**，不写「某天改了什么」。历史写 `CHANGELOG.md`。
- README 只写用户可见的安装 / 使用 / 构建；不写内部实现细节和过期设计。
- 注释用中文，解释「为什么」，不要复述代码。

---

## 11. 独立审查协议（收尾必做）

开发完成后，必须由一个**干净、独立、未参与实现**的子代理执行只读复审。
把下面这段原样发给它（或让它读本节）：

> 你是独立审查者。不要修改任何文件，不要 commit；需要构建时复制到 `%TEMP%` 再跑。
> 先读 `CLAUDE.md` 与 `docs/rule-engine-contract.md`，然后按以下步骤出报告：
>
> 1. **基线**：`git status`、`git log -1`、源码总行数、`dashboard.js` 行数。
> 2. **功能**：跑全部 node 测试与指定 UI 冒烟，记录每个套件的真实通过数；
>    在临时副本跑 `npm run build -- --yes`，确认产物不是 fallback（看压缩后体积）。
> 3. **架构**（逐条给文件:行号证据）：
>    - 是否还有 DNR 拦截 / 第二套引擎；
>    - 是否还有旧规则字段写入；
>    - `LOCK_TYPE` 是否只有一份；
>    - 主 UI 是否静态声明、是否还有死代码 / 运行时注入；
>    - 迁移是否幂等；
>    - `dashboard.js` 是否 ≤4500 行。
> 4. **i18n**：每个 `ET()` 键是否 11 语言齐全；占位符是否命名式。
> 5. **UI**：1366×900 与 900×700 截图核对：规则卡高度 / 信息重复、弹窗 header
>    遮挡、页脚遮正文、拦截页空卡、分析页口径、设置页假控件。
> 6. **工程**：构建失败是否硬失败、测试是否有硬编码路径、仓库是否有临时文件、
>    文档是否与代码一致。
> 7. **结论**：按「功能 / 架构 / UI / 发布建议」四轴给通过或不通过；每个问题标
>    P0/P1/P2 + 证据 + 建议；不要只给主观评价。
>
> 判定标准：任一 P0、任一测试 / 冒烟失败、构建 fallback、契约违例 → 不通过。

---

## 12. 已知边界（不是 bug）

- 限时计数来自约 10 秒一次的心跳；关标签瞬间最后 10–15 秒可能不计。
- 闸门等待中回拨系统时间会让等待变长（`endsAt` 不回锚）；时钟异常由 time layer 兜底。
- 旧迁移来的 `locked` 规则若没有密码 hash，允许直接编辑 / 删除（防锁死，留 warning）。
- `engineLog` 仍写入但规则页不展示；突破原因在数据分析页看。
- 管理员豁免只有协议位，UI 未开放 token。
