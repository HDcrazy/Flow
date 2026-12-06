// =====================================================================
// 规则引擎（v2）仪表盘界面 —— 锁定 → 规则 面板里的「规则引擎」卡
//   由 dashboard.js 顶部 import { init } 注入依赖；不再有 window 全局桥。
//   契约：docs/rule-engine-contract.md / docs/rule-engine-host-protocol.md
//   判定只走 rule-time / rule-summary 的展示模型；
//   本文件不重新实现时间语义，只做卡片、弹窗、消息与刷新。
// =====================================================================
let deps = {};
// 用 var 声明依赖：init() 之前的 typeof 守卫不能落进 TDZ。
var $, toast, t_, escHTML, setSafeHTML, msg, gLocal, sLocal, showConfirm, FlowIcons, getLocale;

/**
 * dashboard 侧依赖注入。只传真正用到的函数，避免把整个 dashboard 作用域搬进来。
 * @param {object} d { $, toast, t_, escHTML, setSafeHTML, msg, gLocal, sLocal,
 *                     showConfirm, FlowIcons }
 */
export function init(d) {
    deps = d || {};
    $ = deps.$;
    toast = deps.toast;
    t_ = deps.t_;
    escHTML = deps.escHTML;
    setSafeHTML = deps.setSafeHTML;
    msg = deps.msg;
    gLocal = deps.gLocal;
    sLocal = deps.sLocal;
    showConfirm = deps.showConfirm;
    FlowIcons = deps.FlowIcons;
    getLocale = deps.getLocale;
    return api;
}


    var PROTOCOL = window.ENGINE_PROTOCOL || {
        ACTIVE: "ENGINE_ACTIVE",
        RULES_LIST: "ENGINE_RULES_LIST",
        RULE_SAVE: "ENGINE_RULE_SAVE",
        RULE_DELETE: "ENGINE_RULE_DELETE",
        RULE_TOGGLE: "ENGINE_RULE_TOGGLE",
        RULE_AUTH: "ENGINE_RULE_AUTH",
        LOG_GET: "ENGINE_LOG_GET",
        LOCK_NOW: "ENGINE_LOCK_NOW"
    };
    // 字段名 / 语义见 docs/rule-engine-contract.md §1.4 / §1.1（原 phase1 文档已删除）。
    // 枚举一律从引擎模型注册表派生，UI 不再保存第二份硬编码；缺模型时用旧全局兜底。
    function enumValues(map, fallback) {
        var vals = map && Object.keys(map).map(function (k) { return map[k]; }).filter(Boolean);
        return vals && vals.length ? vals : fallback;
    }
    var MODEL_REG = window.RULE_MODEL || {};
    var OVERRIDE_MODES = enumValues(MODEL_REG.OVERRIDE_MODE || window.OVERRIDE_MODE, ["open", "reason", "locked"]);
    var TIME_MODELS = enumValues(MODEL_REG.TIME_MODEL || window.TIME_MODEL, ["BLACKLIST", "WHITELIST", "PERIODIC"]);
    var LOCK_TYPES = enumValues(MODEL_REG.LOCK_TYPE || window.LOCK_TYPE, []);
    var CARD_ID = "engine-rules-card";

    var state = {
        rules: [],
        rawById: {},
        times: {},
        summaries: {},
        usage: {},
        runtime: {},
        grants: [],
        statuses: {},
        localDate: "",
        now: Date.now(),
        tz: undefined,
        clock: null,
        seq: 0,
        loading: false,
        pending: false,
        loaded: false,
        source: "local",
        modalExisting: null,
        modalLockType: "SCHEDULE",
        modalTypeCfg: {},
        modalSegs: [],
        modalScheduleDirection: "lock",
        modalTargets: { block: [], allow: [] },
        calDrag: null,
        authRuleId: "",
        authResolve: null,
        suppressStorageUntil: 0,
        debounce: null
    };

    // ── 文案：优先语言包，缺键时用中文兜底（语言包由 Lead 统一补键）──
    function trans(key, subs) {
        try {
            if (typeof t_ === "function") return t_(key, subs);
        } catch (_) {}
        return "";
    }
    function ET(key, fallback, subs) {
        var v = trans(key, subs);
        if (v && v !== key) return v;
        var s = fallback == null ? "" : String(fallback);
        var arr = subs == null ? [] : (Array.isArray(subs) ? subs : [subs]);
        arr.forEach(function (x, i) { s = s.split("{" + i + "}").join(String(x)); });
        return s;
    }
    function E(key, fallback) { return ET(key, fallback, []); }

    // buildRuleSummary 的 opts.t：缺键返回空串，让 rule-summary 用自己的中文模板兜底
    function summaryText(key, subs) {
        var v = trans(key, subs);
        return (v && v !== key) ? v : "";
    }
    // 英文界面用 ASCII 标点；中文（含 HK/TW）保留全角。
    function punctOpts() {
        try {
            if (/^zh/i.test(String(getLocale && getLocale() || ""))) {
                return { colon: "：", semi: "；", comma: "，", open: "（", close: "）", list: "、" };
            }
        } catch (_) {}
        return { colon: ": ", semi: "; ", comma: ", ", open: " (", close: ")", list: ", " };
    }

    function esc(v) {
        try {
            if (typeof escHTML === "function") return escHTML(v == null ? "" : String(v));
        } catch (_) {}
        return String(v == null ? "" : v).replace(/[&<>'"]/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c];
        });
    }
    function icon(name, size) {
        try {
            if (window.FlowIcons && typeof window.FlowIcons.get === "function") {
                return window.FlowIcons.get(name, { size: size || 14 });
            }
        } catch (_) {}
        return "";
    }
    function clampInt(v, lo, hi, dflt) {
        var n = parseInt(v, 10);
        if (!isFinite(n)) return dflt;
        return Math.max(lo, Math.min(hi, n));
    }
    // 内容屏蔽「每天最多屏数」默认 = 5 × 每次屏数；只在 rule-model 定义，这里只调用。
    function contentDefaultDaily(screens) {
        var fn = (window.RULE_MODEL && window.RULE_MODEL.contentDefaultDailyScreens)
            || window.contentDefaultDailyScreens;
        if (typeof fn === "function") return fn(screens);
        return clampInt(screens, 1, 50, 3) * 5;
    }

    // ── 突破限制三档（open / reason / locked）──────────────────────────
    function normalizeOverrideMode(m) {
        var v = String(m == null ? "" : m).toLowerCase();
        return OVERRIDE_MODES.indexOf(v) >= 0 ? v : "open";
    }
    function overrideModeOf(rule) {
        // 旧数据兜底：normalizeRule 已经迁移过；这里只防「未迁移快照」。
        if (rule && rule.overrideConfig && rule.overrideConfig.mode) {
            return normalizeOverrideMode(rule.overrideConfig.mode);
        }
        if (rule && rule.enforcement === "ENFORCED") return "locked";
        var a = (rule && rule.actionConfig) || {};
        if (a.requireReason === true) return "reason";
        if (a.skipNormalBlock && a.skipNormalBlock.allowed === false) return "locked";
        return "open";
    }
    function overrideReasonMinChars(rule) {
        var cfg = (rule && rule.overrideConfig) || {};
        if (cfg.reasonMinChars != null) return clampInt(cfg.reasonMinChars, 0, 500, 0);
        var a = (rule && rule.actionConfig) || {};
        return clampInt(a.reasonMinChars, 0, 500, 0);
    }
    function overrideBadgeText(mode) {
        if (mode === "locked") return E("engineBadgeLocked", "不可突破");
        if (mode === "reason") return E("engineBadgeReason", "需原因");
        return E("engineBadgeOpen", "可突破");
    }
    function overrideStrengthText(rule) {
        var mode = overrideModeOf(rule);
        if (mode === "locked") return E("engineAnatomyLocked", "不可突破 · 关闭需密码");
        if (mode === "reason") return E("engineAnatomyReasonMode", "需原因 · 关闭不要密码");
        return E("engineAnatomyOpen", "可突破 · 关闭不要密码");
    }
    function stricterOverrideMode(a, b) {
        var rank = { "": 0, open: 1, reason: 2, locked: 3 };
        return (rank[b] || 0) > (rank[a] || 0) ? b : a;
    }
    function selectedOverrideMode() {
        var el = document.querySelector('input[name="eng-override-mode"]:checked');
        return normalizeOverrideMode(el && el.value);
    }
    function libsReady() {
        return typeof window.normalizeRule === "function" &&
            typeof window.evaluateTimeLayer === "function" &&
            typeof window.buildRuleSummary === "function" &&
            typeof window.buildTimelineModel === "function";
    }
    function engineLibMissingText() { return E("engineLibMissing", "规则模块未加载，请刷新页面"); }
    // RULES_LIST.runtime 是 { [ruleId]: { limitSecs, limitDate, gateOpens, gateDate, timedUntil } }；
    // 时间层按 "limit_" / "gate_" / "timed_" + ruleId 读运行态。
    function runtimeForKey(key) {
        var s = String(key == null ? "" : key);
        var pref = s.indexOf("limit_") === 0 ? "limit_"
            : s.indexOf("gate_") === 0 ? "gate_"
                : s.indexOf("timed_") === 0 ? "timed_" : "";
        if (!pref) return null;
        var entry = (state.runtime || {})[s.slice(pref.length)];
        if (!entry || typeof entry !== "object") return null;
        if (pref === "limit_") return { date: entry.limitDate || "", secs: Number(entry.limitSecs) || 0 };
        if (pref === "gate_") return { date: entry.gateDate || "", count: Number(entry.gateOpens) || 0 };
        return { until: Number(entry.timedUntil) || 0 };
    }
    function runtimeOfRule(rule) {
        return (rule && state.runtime && state.runtime[rule.id]) || {};
    }
    function ruleByIdInState(id) {
        for (var i = 0; i < state.rules.length; i++) {
            if (String(state.rules[i].id) === String(id)) return state.rules[i];
        }
        return null;
    }
    // 闸门等待秒数：第 n 次打开 = base + inc*(n-1)，多规则取最大。
    function gateWaitSecondsFor(rule) {
        var cfg = lockTypeCfg(rule, "GATE");
        var base = clampInt(cfg.seconds, 1, 3600, 10);
        var inc = clampInt(cfg.incrementSeconds, 0, 600, 0);
        var opens = Math.max(1, Number(runtimeOfRule(rule).gateOpens) || 1);
        return Math.max(base + inc * (opens - 1), base);
    }
    function limitUsageMinsFor(rule) {
        return Math.floor((Number(runtimeOfRule(rule).limitSecs) || 0) / 60);
    }
    function makeClock() {
        if (typeof window.createClock !== "function") return null;
        var tz = "";
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
        state.tz = tz || undefined;
        return window.createClock({
            now: function () { return Date.now(); },
            timezone: function () { return tz || undefined; },
            anomaly: function () { return null; },
            runtime: runtimeForKey
        });
    }
    function fmtClock(ts) {
        try {
            if (window.formatClock) return window.formatClock(ts, state.tz) || "";
        } catch (_) {}
        return "";
    }
    function fmtDur(ms) {
        try {
            if (window.formatDuration) return window.formatDuration(ms, { t: t_, punct: punctOpts() }) || "";
        } catch (_) {}
        return "";
    }
    function isEngineV2(raw) {
        try {
            if (typeof window.isEngineV2Rule === "function") return window.isEngineV2Rule(raw);
        } catch (_) {}
        return !!(raw && ["timeModel", "segments", "overrideConfig", "enforcement", "unlockConfig", "actionConfig",
            "protectionConfig", "logConfig", "exceptions"].some(function (k) {
            return Object.prototype.hasOwnProperty.call(raw, k);
        }));
    }
    function periodSegmentOf(rule) {
        var segs = (rule && rule.segments) || [];
        for (var i = 0; i < segs.length; i++) {
            if (segs[i] && segs[i].kind === "periodic") return segs[i];
        }
        return null;
    }
    function targetLabel(t) {
        if (!t) return "";
        if (typeof t === "string") return t;
        var v = String(t.label || t.value || "");
        if (t.kind === "domain" && v === "*.*") return v + " (" + E("engineAllWeb", "全网") + ")";
        if (t.kind === "file") return "file:" + v;
        return v;
    }
    function statusClassOf(statusKey) {
        if (statusKey === "ruleSummaryStatusBlocking") return "st-block";
        if (statusKey === "ruleSummaryStatusAllowing") return "st-allow";
        return "st-inactive";
    }
    function localizeState(st) {
        var s = String(st || "").toUpperCase();
        if (s === "BLOCK") return E("engineStatusBlocking", "拦截中");
        if (s === "ALLOW") return E("engineStatusAllowing", "放行中");
        if (s === "INACTIVE") return E("engineStatusInactive", "未生效");
        return st ? String(st) : "—";
    }

    // ── 锁定类型（阶段 2）────────────────────────────────────────────
    function lockTypeOf(rule) {
        var t = String((rule && rule.lockType) || "").toUpperCase();
        return LOCK_TYPES.indexOf(t) >= 0 ? t : "";
    }
    function lockTypeLabel(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoro", "番茄钟");
        if (t === "GATE") return E("engineLockTypeGate", "倒计时");
        if (t === "SCHEDULE") return E("engineLockTypeSchedule", "计划锁定");
        if (t === "TIMED") return E("engineLockTypeTimed", "锁定倒计时");
        if (t === "LIMIT") return E("engineLockTypeLimit", "限定时间");
        if (t === "CONTENT") return E("engineLockTypeContent", "内容屏蔽");
        return "";
    }
    function lockTypeDesc(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoroDesc", "每 X 分钟里可用 Y 分钟，其余时间拦截；按每天起点循环。");
        if (t === "GATE") return E("engineLockTypeGateDesc", "每次打开先等几秒才出现「继续」；等够时间就放行，所以没有解锁 / 突破设置。");
        if (t === "SCHEDULE") return E("engineLockTypeScheduleDesc", "在周历上拖选时段：锁定选中时段，或只放行选中时段。");
        if (t === "TIMED") return E("engineLockTypeTimedDesc", "每天固定时刻锁一段时间；规则卡上也可以随时点「立即锁定」。");
        if (t === "LIMIT") return E("engineLockTypeLimitDesc", "每天累计使用到上限就锁到次日 00:00；只算网站在前台可见的时间。");
        if (t === "CONTENT") return E("engineLockTypeContentDesc", "不拦页面：按关键词隐藏卡片；无限流滚到上限就停住。当天额度按站累计，刷新不清零。");
        return E("engineLockTypeLegacyDesc", "旧规则沿用原来的判断方式；改选新类型会替换掉旧的时段 / 周期设置。");
    }
    function legacyModelLabel(rule) {
        var m = String((rule && rule.timeModel) || "BLACKLIST").toUpperCase();
        if (m === "WHITELIST") return E("engineLegacyWhitelist", "时段放行（旧）");
        if (m === "PERIODIC") return E("engineLegacyPeriodic", "番茄钟（旧）");
        return E("engineLegacyBlacklist", "时段拦截（旧）");
    }
    // 闸门「重新计时方式」：every（旧行为）/ stay / once。
    function gateReopenOf(v) {
        return v === "stay" || v === "once" ? v : "every";
    }
    function gateReopenShort(v) {
        if (v === "stay") return E("engineGateReopenShortStay", "离开网站后重新计时");
        if (v === "once") return E("engineGateReopenShortOnce", "每个网站每天只拦一次");
        return E("engineGateReopenShortEvery", "每次新开标签页都重新计时");
    }
    function lockTypeCfg(rule, t) {
        var cfg = {};
        if (t === "POMODORO") {
            cfg = Object.assign({ periodMins: 30, allowMins: 5, startAt: "00:00" }, (rule && rule.pomodoro) || {});
        } else if (t === "GATE") {
            cfg = Object.assign({
                seconds: 10, incrementSeconds: 5, showDigits: true,
                // 新建规则默认「离开网站后重新计时」；老规则缺字段保持旧行为 every。
                reopen: rule ? "every" : "stay"
            }, (rule && rule.gate) || {});
            cfg.reopen = gateReopenOf(cfg.reopen);
        } else if (t === "SCHEDULE") {
            var dir = (rule && rule.schedule && rule.schedule.direction) || (rule && rule.timeModel === "WHITELIST" ? "allow" : "lock");
            cfg = { direction: dir === "allow" ? "allow" : "lock" };
        } else if (t === "TIMED") {
            cfg = Object.assign({ scheduled: true, startAt: "22:00", durationMins: 60, days: null }, (rule && rule.timed) || {});
            if (cfg.scheduled == null) cfg.scheduled = true;
            if (!Array.isArray(cfg.days) || !cfg.days.length) cfg.days = null;
        } else if (t === "LIMIT") {
            cfg = Object.assign({ dailyMins: 60 }, (rule && rule.limit) || {});
        } else if (t === "CONTENT") {
            var cc = (rule && rule.content) || {};
            var csf = cc.scrollFriction || {};
            var csScreens = clampInt(csf.screens, 1, 50, 3);
            cfg = {
                keywords: Array.isArray(cc.keywords) ? cc.keywords.slice() : [],
                scrollEnabled: csf.enabled === true,
                screens: csScreens,
                dailyScreens: clampInt(csf.dailyScreens, 0, 10000, contentDefaultDaily(csScreens)),
                dailyLoads: clampInt(csf.dailyLoads, 0, 10000, 0)
            };
        }
        return cfg;
    }
    // 卡片 / 验证弹窗共用的「类型摘要」；字段缺失时给安全默认值。
    function typeSummaryText(rule) {
        var t = lockTypeOf(rule);
        var cfg = lockTypeCfg(rule, t);
        if (t === "POMODORO") {
            return ET("engineTypeSummaryPomodoro", "每 {0} 分钟可用 {1} 分钟（起点 {2}）",
                [clampInt(cfg.periodMins, 5, 1440, 30), clampInt(cfg.allowMins, 1, 1439, 5), cfg.startAt || "00:00"]);
        }
        if (t === "GATE") {
            var base = clampInt(cfg.seconds, 1, 3600, 10);
            var inc = clampInt(cfg.incrementSeconds, 0, 600, 0);
            var gateText = inc > 0
                ? ET("engineTypeSummaryGateInc", "每次打开等 {0} 秒（每次 +{1} 秒）", [base, inc])
                : ET("engineTypeSummaryGate", "每次打开等 {0} 秒", [base]);
            var gMode = gateReopenOf(cfg.reopen);
            if (gMode !== "every") gateText += wrapParen(gateReopenShort(gMode));
            return gateText;
        }
        if (t === "SCHEDULE") {
            var segs = (rule && rule.segments || []).filter(function (s) { return s && s.kind === "daily"; });
            return ET("engineTypeSummarySchedule", "周历 {0} 段，{1}选中时段",
                [segs.length, cfg.direction === "allow" ? E("engineScheduleAllowShort", "只放行") : E("engineScheduleLockShort", "锁定")]);
        }
        if (t === "TIMED") {
            if (cfg.scheduled === false) {
                return ET("engineTypeSummaryTimedManual", "手动「立即锁定」{0} 分钟",
                    [clampInt(cfg.durationMins, 1, 1440, 60)]);
            }
            return ET("engineTypeSummaryTimed", "每天 {0} 锁 {1} 分钟（可立即锁定）",
                [cfg.startAt || "22:00", clampInt(cfg.durationMins, 1, 1440, 60)]);
        }
        if (t === "LIMIT") {
            return ET("engineTypeSummaryLimit", "每天可用 {0} 分钟，超出锁到次日",
                [clampInt(cfg.dailyMins, 1, 1440, 60)]);
        }
        if (t === "CONTENT") {
            var kwCount = Array.isArray(cfg.keywords) ? cfg.keywords.length : 0;
            var parts = [];
            if (kwCount) parts.push(ET("engineTypeSummaryContentKw", "隐藏 {0} 组关键词卡片", [kwCount]));
            if (cfg.scrollEnabled) {
                parts.push(ET("engineTypeSummaryContentScroll", "滚 {0} 屏停住", [cfg.screens]));
                if (Number(cfg.dailyScreens) > 0) {
                    parts.push(ET("engineTypeSummaryContentDaily", "每天 {0} 屏", [cfg.dailyScreens]));
                }
                if (Number(cfg.dailyLoads) > 0) {
                    parts.push(ET("engineTypeSummaryContentLoads", "每天 {0} 次", [cfg.dailyLoads]));
                }
            }
            return parts.join(" · ") || E("engineTypeSummaryContentEmpty", "未设置内容策略");
        }
        return "";
    }
    function timedLockUntil(rule) {
        var until = Number(runtimeOfRule(rule).timedUntil) || 0;
        return until > state.now ? until : 0;
    }
    // 规则卡上的「今天到底会怎样」：只用 RULES_LIST 现有的 rules / statuses / runtime。
    function todayStatusText(rule) {
        var t = lockTypeOf(rule);
        var sum = state.summaries[rule.id] || {};
        var tr = state.times[rule.id] || {};
        var rt = runtimeOfRule(rule);
        if (t === "LIMIT") {
            var limitCfg = lockTypeCfg(rule, "LIMIT");
            var total = clampInt(limitCfg.dailyMins, 1, 1440, 30);
            var used = Math.floor((Number(rt.limitSecs) || 0) / 60);
            return ET("engineTodayLimit", "今日已用 {0} / {1} 分钟（超出锁到次日 00:00）", [used, total]);
        }
        if (t === "GATE") {
            var gateCfg = lockTypeCfg(rule, "GATE");
            var base = clampInt(gateCfg.seconds, 1, 3600, 10);
            var inc = clampInt(gateCfg.incrementSeconds, 0, 600, 0);
            var opens = Math.max(0, Number(rt.gateOpens) || 0);
            var todayMode = gateReopenOf(gateCfg.reopen);
            var text;
            if (todayMode === "once" && rt.gatePassed) {
                text = E("engineTodayGateOncePassed", "今天已拦过；之后直接打开（每个网站每天只拦一次）");
            } else {
                text = ET("engineTodayGate", "今天已打开 {0} 次；下次等 {1} 秒", [opens, base + inc * opens]);
                if (todayMode !== "every") text += wrapParen(gateReopenShort(todayMode));
            }
            if (gateCfg.showDigits === false) text += wrapParen(E("engineGateNoDigits", "不显示数字"));
            return text;
        }
        if (t === "TIMED") {
            var timedText = typeSummaryText(rule);
            var until = timedLockUntil(rule);
            return until
                ? timedText + "；" + ET("engineLockedNow", "已锁定到 {0}", [fmtClock(until)])
                : timedText;
        }
        if (t === "CONTENT") {
            if (rule.enabled === false) return E("engineTodayContentOff", "内容屏蔽已关闭");
            return ET("engineTodayContent", "内容屏蔽生效中：{0}", [typeSummaryText(rule)]);
        }
        if (t === "POMODORO") {
            var parts = [typeSummaryText(rule)];
            var pomoNext = sum.nextChangeText || (tr.nextChangeAt ? fmtClock(tr.nextChangeAt) : "");
            if (pomoNext) parts.push(ET("engineTodayNext", "下一切换：{0}", [pomoNext]));
            return parts.join(" · ");
        }
        // 计划锁定 / 旧规则：今天的状态 + 下一切换。
        if (tr.state === "INACTIVE") return E("engineTodayInactive", "今天不生效（规则已关闭）");
        var stateText = localizeState(tr.state);
        var nextText = sum.nextChangeText || (tr.nextChangeAt ? fmtClock(tr.nextChangeAt) : "");
        return nextText
            ? ET("engineTodayGenericNext", "今天：{0} · {1}", [stateText, nextText])
            : ET("engineTodayGeneric", "今天：{0}", [stateText]);
    }

    // ── 消息 / 错误 ─────────────────────────────────────────────────────
    async function sendEngine(type, payload) {
        try {
            return await msg(type, payload || {});
        } catch (_) {
            return null;
        }
    }
    function resErrorCode(res) {
        if (!res) return "";
        var e = res.error;
        if (typeof e === "string") return e;
        if (e && typeof e === "object") return String(e.code || e.error || e.reason || "");
        return String(res.code || res.errorCode || "");
    }
    function resErrorDetail(res) {
        var e = res && res.error;
        if (e && typeof e === "object") return e.detail || e.impact || null;
        return (res && (res.detail || res.impact)) || null;
    }
    function resNeedsAuth(res) { return resErrorCode(res) === "needsAuth"; }
    function impactText(detail) {
        if (detail && Array.isArray(detail.blockWindowsRemoved) && detail.blockWindowsRemoved.length) {
            return ET("engineImpactWindows", "{0} 个拦截时段将被移除", [detail.blockWindowsRemoved.length]);
        }
        return "";
    }
    function engineErrorText(res, key, fallback) {
        if (!res) return E("engineMessageFailed", "与后台通信失败，请重试");
        var code = resErrorCode(res);
        var map = {
            invalid: ["engineInvalid", "规则配置不合法"],
            notFound: ["engineNotFound", "规则不存在或已被删除"],
            noPassword: ["engineNoPassword", "这条规则没有设置密码，无法验证"],
            badPassword: ["engineBadPassword", "密码错误"],
            guarded: ["engineGuarded", "这条规则不允许突破，修改 / 关闭 / 删除都要先验证密码"],
            needsAuth: ["engineNeedAuth", "需要密码验证"],
            notTimed: ["engineErrNotTimed", "这条规则不是「锁定倒计时」，不能立即锁定"]
        };
        var base = map[code] ? E(map[code][0], map[code][1]) : E(key, fallback);
        var impact = impactText(resErrorDetail(res));
        if (impact) base += " · " + impact;
        return base;
    }
    function showInlineError(text) {
        var el = $("engine-inline-error");
        if (!el) return;
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
    }
    function hideInlineError() { showInlineError(""); }
    function showError(text) {
        showInlineError(text);
        try { toast(text, "err"); } catch (_) {}
    }

    // ── 读数据 + 刷新卡片 ───────────────────────────────────────────────
    async function readRules() {
        var res = null;
        try { res = await msg(PROTOCOL.RULES_LIST); } catch (_) { res = null; }
        if (res && res.ok && Array.isArray(res.rules)) {
            return {
                rules: res.rules,
                usage: res.usage || {},
                runtime: res.runtime && typeof res.runtime === "object" ? res.runtime : {},
                grants: Array.isArray(res.grants) ? res.grants : [],
                statuses: res.statuses && typeof res.statuses === "object" ? res.statuses : {},
                source: "engine"
            };
        }
        // 后台尚未接线时退回本地 blockRules（v2 规则本来也存在同一个键里）
        var local = {};
        try { local = (await gLocal(["blockRules", "engineUnlockUsage", "engineGrants"])) || {}; } catch (_) { local = {}; }
        var list = (local.blockRules || []).filter(function (r) { return isEngineV2(r); });
        return {
            rules: list,
            usage: local.engineUnlockUsage || {},
            runtime: {},
            grants: Array.isArray(local.engineGrants) ? local.engineGrants : [],
            statuses: {},
            source: "local"
        };
    }

    function unlockBudget(rule) {
        try {
            if (typeof window.summarizeUnlockBudget === "function") {
                return window.summarizeUnlockBudget(rule, state.usage, state.now, {
                    localDate: state.localDate,
                    tz: state.tz
                });
            }
        } catch (_) {}
        var u = (rule && rule.unlockConfig) || {};
        return {
            enabled: !!u.enabled,
            methods: u.methods || [],
            remainingToday: u.dailyLimit,
            cooldownUntil: 0
        };
    }

    async function refreshCard(manual) {
        var list = $("engine-rules-list");
        if (!list) return;
        if (state.loading) { state.pending = true; return; }
        state.loading = true;
        var seq = ++state.seq;
        if (!state.loaded) {
            setSafeHTML(list, '<div class="eng-empty-line">' + esc(E("engineLoading", "正在加载规则…")) + '</div>');
        }
        try {
            if (!libsReady()) throw new Error(engineLibMissingText());
            var clock = makeClock();
            if (!clock) throw new Error(engineLibMissingText());
            var data = await readRules();
            if (seq !== state.seq) return;
            state.now = clock.now();
            state.clock = clock;
            try {
                state.localDate = (typeof window.localDateKey === "function"
                    ? window.localDateKey(state.now, state.tz) : "");
            } catch (_) { state.localDate = ""; }
            state.usage = data.usage || {};
            state.runtime = data.runtime || {};
            state.grants = (data.grants || []).filter(function (g) {
                return g && Number(g.until) > state.now;
            });
            state.statuses = data.statuses || {};
            state.source = data.source;
            var rules = [], rawById = {}, times = {}, summaries = {};
            (data.rules || []).forEach(function (raw) {
                if (!raw || typeof raw !== "object") return;
                var n = null;
                try { n = window.normalizeRule(raw); } catch (_) { n = null; }
                if (!n || !n.id) return;
                var tr = state.statuses[n.id] || null;
                if (tr) {
                    tr = Object.assign({}, tr);
                    if (String(tr.reason || "").toUpperCase() === "TIME_ANOMALY") tr.anomaly = tr.anomaly || { code: "clock_jump" };
                } else {
                    try { tr = window.evaluateTimeLayer(n, clock); } catch (_) { tr = null; }
                }
                // SW 的 statuses 也不含 grant；提前解锁只影响「这一次请求」，但卡片要能看出来。
                var grant = null;
                for (var gi = 0; gi < state.grants.length; gi++) {
                    if (String(state.grants[gi].ruleId) === String(n.id)) { grant = state.grants[gi]; break; }
                }
                if (grant && tr && tr.state === "BLOCK") {
                    tr = Object.assign({}, tr, {
                        state: "ALLOW",
                        reason: "EARLY_UNLOCK",
                        grantUntil: grant.until,
                        nextChangeAt: Number(grant.until) || tr.nextChangeAt
                    });
                }
                var sum = {};
                try {
                    sum = window.buildRuleSummary(n, tr, {
                        t: summaryText,
                        punct: punctOpts(),
                        clock: clock,
                        now: state.now,
                        unlock: unlockBudget(n)
                    }) || {};
                } catch (_) { sum = {}; }
                rules.push(n);
                rawById[n.id] = raw;
                times[n.id] = tr;
                summaries[n.id] = sum;
            });
            state.rules = rules;
            state.rawById = rawById;
            state.times = times;
            state.summaries = summaries;
            state.loaded = true;
            renderRules();
            hideInlineError();
            if (manual) toast(E("engineRefreshed", "规则已刷新"), "ok");
        } catch (err) {
            showInlineError((err && err.message) || E("engineLoadFailed", "加载规则失败"));
        } finally {
            state.loading = false;
            if (state.pending) {
                state.pending = false;
                refreshCard(false);
            }
        }
    }

    // ── 规则列表 ────────────────────────────────────────────────────────
    function renderRules() {
        var list = $("engine-rules-list");
        if (!list) return;
        if (!state.rules.length) {
            setSafeHTML(list, '<div class="eng-empty">' +
                '<div class="eng-empty-title">' + esc(E("engineEmpty", "还没有规则")) + '</div>' +
                '<div class="eng-empty-hint">' + esc(E("engineEmptyHint", "点「新建规则」开始；建好后用上面的「验证」模拟一次判定。")) + '</div>' +
                '</div>');
            return;
        }
        list.textContent = "";
        state.rules.forEach(function (rule) {
            var card = document.createElement("div");
            card.className = "eng-rule" +
                (overrideModeOf(rule) === "locked" ? " is-enforced" : "") +
                (rule.enabled === false ? " is-off" : "");
            card.setAttribute("data-rule-id", rule.id);
            setSafeHTML(card, ruleCardHTML(rule));
            list.appendChild(card);
            bindRuleCard(card, rule);
        });
    }

    // 规则四层（对象 / 时间 / 强度 / 动作）的人话描述。卡片和弹窗预览共用。
    function anatomyRow(k, v, extra) {
        return '<div class="eng-anatomy-row">' +
            '<span class="eng-anatomy-k">' + esc(k) + '</span>' +
            '<span class="eng-anatomy-v">' + esc(v) + '</span>' +
            (extra ? '<span class="eng-anatomy-extra">' + esc(extra) + '</span>' : '<span></span>') +
            '</div>';
    }
    function anatomyHTML(rows) {
        return '<div class="eng-anatomy">' + rows.join("") + '</div>';
    }
    function wrapParen(text) { var p = punctOpts(); return p.open + text + p.close; }
    function joinList(arr) { return arr.join(punctOpts().list); }
    var DAY_KEYS = ["ruleSummaryDayMon", "ruleSummaryDayTue", "ruleSummaryDayWed", "ruleSummaryDayThu", "ruleSummaryDayFri", "ruleSummaryDaySat", "ruleSummaryDaySun"];
    function dayName(n) { return t_(DAY_KEYS[Math.max(0, Math.min(6, Number(n) - 1))]) || ""; }
    function daysText(days) {
        if (!Array.isArray(days) || !days.length || days.length === 7) return E("engineEveryDay", "每天");
        var set = days.map(Number).sort(function (a, b) { return a - b; });
        if (set.join(",") === "1,2,3,4,5") return E("engineWeekdays", "工作日");
        if (set.join(",") === "6,7") return E("engineWeekend", "周末");
        return joinList(set.map(function (n) { return dayName(n === 7 ? 7 : n); }));
    }
    function ruleTargetText(rule) {
        var ts = (rule && rule.targets) || [];
        if (!ts.length) return E("engineAnatomyNoTarget", "未设置对象");
        var names = ts.map(targetLabel).filter(Boolean);
        if (names.length > 3) return joinList(names.slice(0, 3)) + " " + ET("engineMoreTargets", "等 {0} 个", [names.length]);
        return joinList(names);
    }
    function ruleTimeText(rule) {
        var lockType = lockTypeOf(rule);
        if (lockType) return typeSummaryText(rule);
        if (rule.timeModel === "PERIODIC") {
            var pseg = periodSegmentOf(rule);
            var phases = (pseg && pseg.phases) || [];
            var focus = 25, brk = 5;
            phases.forEach(function (p) {
                if (p.kind === "focus") focus = Number(p.durationMins) || focus;
                if (p.kind === "short_break") brk = Number(p.durationMins) || brk;
            });
            var text = ET("engineAnatomyPeriodic", "专注 {0} 分 → 休息 {1} 分", [focus, brk]);
            if (pseg && pseg.longBreak && Number(pseg.longBreak.durationMins) > 0 && Number(pseg.longBreakEvery) > 0) {
                text += ET("engineAnatomyPeriodicLong", "；每 {0} 轮长休息 {1} 分", [pseg.longBreakEvery, pseg.longBreak.durationMins]);
            }
            return text;
        }
        var segs = (rule.segments || []).filter(function (s) { return s && s.kind !== "periodic"; });
        var white = rule.timeModel === "WHITELIST";
        var restBlock = white || (rule.defaultState || "ALLOW") === "BLOCK";
        if (!segs.length) {
            return restBlock ? E("engineAnatomyAllBlock", "全天拦截")
                : E("engineAnatomyNoBlock", "不拦截");
        }
        var text = "";
        if (segs.length === 1) {
            text = daysText(segs[0].days) + " " + (segs[0].start || "22:00") + "–" + (segs[0].end || "07:00");
        } else {
            text = ET("engineAnatomySegs", "{0} 个时段", [segs.length]);
        }
        text += " " + (white ? E("engineAnatomyAllow", "放行") : E("engineAnatomyBlock", "拦截"));
        text += restBlock ? E("engineAnatomyOtherBlock", "；其余时间拦截") : E("engineAnatomyOtherAllow", "；其余时间放行");
        return text;
    }
    function ruleStrengthText(rule) {
        if (lockTypeOf(rule) === "GATE") return E("engineGateStrength", "闸门：等够时间自动放行");
        if (lockTypeOf(rule) === "CONTENT") return E("engineContentStrength", "页面内处理：不拦页面");
        return overrideStrengthText(rule);
    }
    function ruleCardHTML(rule) {
        var sum = state.summaries[rule.id] || {};
        var tr = state.times[rule.id] || {};
        var mode = overrideModeOf(rule);
        var locked = mode === "locked";
        var lockType = lockTypeOf(rule);
        var statusKey = sum.statusKey || (tr.state === "BLOCK" ? "ruleSummaryStatusBlocking"
            : tr.state === "ALLOW" ? "ruleSummaryStatusAllowing" : "ruleSummaryStatusInactive");
        var statusClass = statusClassOf(statusKey);
        var modelLabel = lockType ? lockTypeLabel(lockType) : testModelLabel(rule.timeModel);
        // 阶段 2 卡片 = 类型徽章 + 突破档位徽章；summary 里的类型前缀不重复显示。
        var badge = lockType ? overrideBadgeText(mode) : (sum.badge || overrideBadgeText(mode));
        if (lockType === "GATE" || lockType === "CONTENT") badge = E("engineGateNoBadge", "无需突破");
        if (lockType === "CONTENT") {
            statusKey = rule.enabled === false ? "ruleSummaryStatusInactive" : "ruleSummaryStatusAllowing";
        }
        // 摘要优先用 rule-summary 的类型文案（与库同一份写法）；库缺类型文案时退回本地模板。
        var summary = lockType ? (sum.summary || typeSummaryText(rule)) : (sum.summary || "");
        var todayText = todayStatusText(rule);
        var ex = (rule.exceptions || []).length;
        var targetExtra = ex ? ET("engineAnatomyExceptions", "例外 {0} 个", [ex]) : "";
        // 密度：只保留对象 / 时间 / 强度三行。
        // 「动作」「解锁」删掉——突破档位并进强度行，解锁次数只在今日状态行出现一次；
        // 「下一切换」也不再单独占一行（POMODORO 的切换时间已写在今日行）。
        var strengthLine = ruleStrengthText(rule);
        var countdownSecs = Number((rule.actionConfig || {}).countdownSeconds) || 0;
        if (countdownSecs > 0 && lockType !== "GATE" && lockType !== "CONTENT") {
            strengthLine += " · " + ET("engineAnatomyCountdown", "倒计时 {0} 秒", [countdownSecs]);
        }
        var rows = [
            anatomyRow(E("engineLayerTarget", "对象"), ruleTargetText(rule), targetExtra),
            anatomyRow(E("engineLayerTime", "时间"), ruleTimeText(rule), ""),
            anatomyRow(E("engineLayerStrength", "强度"), strengthLine, "")
        ];
        var actions = [
            '<button type="button" class="bs eng-edit-btn">' + icon("edit", 12) + '<span>' + esc(E("engineEdit", "编辑")) + '</span></button>',
            '<button type="button" class="bs-danger eng-del-btn">' + icon("trash", 12) + '<span>' + esc(E("engineDelete", "删除")) + '</span></button>'
        ];
        if (lockType === "TIMED") {
            actions.unshift('<button type="button" class="bp eng-locknow-btn" title="' +
                esc(E("engineLockNowTitle", "立刻从现在起锁住，不用等到固定时刻")) + '">' +
                icon("shield", 12) + '<span>' + esc(E("engineLockNow", "立即锁定")) + '</span></button>');
        }
        return [
            '<div class="eng-rule-top">',
            (lockType ? '<span class="eng-type-badge eng-type-' + lockType.toLowerCase() + '">' + esc(lockTypeLabel(lockType)) + '</span>' : ''),
            '<span class="eng-badge ' + (locked ? "enf" : "norm") + '">' + (locked ? icon("shield", 12) : "") +
            '<span>' + esc(badge) + '</span></span>',
            '<span class="eng-rule-name">' + esc(rule.name || rule.id) + '</span>',
            '<span class="eng-model">' + esc(modelLabel) + '</span>',
            '<span class="eng-state ' + statusClass + ' eng-rule-status">' + esc(sum.status || "") + '</span>',
            '<span class="eng-rule-onoff">' + esc(rule.enabled === false ? E("engineStateOff", "已关闭") : "") + '</span>',
            '<label class="tog eng-switch" title="' + esc(locked
                ? E("engineToggleProtectedTitle", "关闭需密码")
                : E("engineToggleTitle", "启用 / 关闭规则")) + '"><input type="checkbox" class="eng-toggle-cb"' +
            (rule.enabled !== false ? " checked" : "") + '><span class="ttrack"></span></label>',
            '</div>',
            '<div class="eng-rule-summary">' + esc(summary) + '</div>',
            '<div class="eng-rule-today eng-today-' + (lockType ? lockType.toLowerCase() : "legacy") + '">' + esc(todayText) + '</div>',
            anatomyHTML(rows),
            '<div class="eng-timeline">',
            '<div class="eng-tl-head"><span>' + esc(E("engineTimelineTitle", "24 小时")) + '</span>' +
            '<span class="eng-tl-now">' + esc(E("engineTimelineNow", "当前")) + ' ' + esc(fmtClock(state.now)) + '</span></div>',
            timelineHTML(rule),
            '</div>',
            '<div class="eng-rule-actions">',
            actions.join(""),
            '</div>'
        ].join("");
    }

    function localMinsNow() {
        try {
            if (typeof window.localMinutes === "function") return window.localMinutes(state.now, state.tz);
        } catch (_) {}
        var d = new Date(state.now);
        return d.getHours() * 60 + d.getMinutes();
    }
    // 番茄钟没有 segments（阶段 2 归一化后 segments=[]），时间轴直接按墙钟周期投影。
    function pomodoroTimelineHTML(rule) {
        var cfg = lockTypeCfg(rule, "POMODORO");
        var period = clampInt(cfg.periodMins, 5, 1440, 30);
        var allow = Math.max(1, Math.min(period - 1, clampInt(cfg.allowMins, 1, 1439, 5)));
        var anchor = 0;
        try {
            var a = window.hhmmToMins ? window.hhmmToMins(cfg.startAt) : -1;
            if (a >= 0) anchor = a;
        } catch (_) {}
        function stateAt(mins) {
            var elapsed = ((mins - anchor) % 1440 + 1440) % 1440;
            return (elapsed % period) < allow ? "ALLOW" : "BLOCK";
        }
        var slots = [];
        for (var i = 0; i < 96; i++) {
            var st = stateAt(i * 15);
            var isBlock = st === "BLOCK";
            slots.push('<span class="eng-tl-slot ' + (isBlock ? "is-block" : "is-allow") + '" title="' +
                esc(window.minsToHhmm ? window.minsToHhmm(i * 15) : "") + " · " +
                esc(isBlock ? E("engineTimelineBlock", "拦截") : E("engineTimelineAllow", "放行")) + '"></span>');
        }
        var cursorMins = localMinsNow();
        var pct = Math.max(0, Math.min(100, cursorMins / 1440 * 100));
        var nowBlock = stateAt(cursorMins) === "BLOCK";
        var foot = ET("enginePhaseNow", "当前：{0}", [nowBlock ? E("enginePhaseBlockNow", "拦截中") : E("enginePhaseAllowNow", "可用中")]) +
            " · " + typeSummaryText(rule);
        if (rule.enabled === false) foot = E("engineTimelineDisabled", "规则已关闭");
        return '<div class="eng-tl-bar">' + slots.join("") +
            '<span class="eng-tl-cursor" style="left:' + pct.toFixed(2) + '%"></span></div>' +
            '<div class="eng-tl-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>' +
            '<div class="eng-tl-foot">' + esc(foot) + '</div>';
    }
    function timelineHTML(rule) {
        if (lockTypeOf(rule) === "POMODORO") return pomodoroTimelineHTML(rule);
        var model = null;
        try {
            model = window.buildTimelineModel(rule, state.clock, { t: summaryText, punct: punctOpts(), timezone: state.tz });
        } catch (_) { model = null; }
        if (!model || !(model.endAt > model.startAt)) {
            return '<div class="eng-empty-line">' + esc(E("engineTimelineUnavailable", "时间轴不可用")) + '</div>';
        }
        // 闸门 / 限定时间没有可投影的时间窗：不画 96 格，免得看起来像「全天拦截」。
        if (model.hasTimeline === false) {
            return '<div class="eng-empty-line">' +
                esc(ET("engineTimelineNoWindow", "{0}：没有可投影的时间窗", [lockTypeLabel(lockTypeOf(rule)) || ""])) + '</div>';
        }
        var slots = [];
        var total = 96;
        var step = (model.endAt - model.startAt) / total;
        var segs = model.segments || [];
        var blockText = E("engineTimelineBlock", "拦截");
        var allowText = E("engineTimelineAllow", "放行");
        for (var i = 0; i < total; i++) {
            var t = model.startAt + i * step;
            var st = rule.defaultState || "ALLOW";
            for (var j = 0; j < segs.length; j++) {
                if (t >= segs[j].startAt && t < segs[j].endAt) { st = segs[j].state; break; }
            }
            var isBlock = st === "BLOCK";
            slots.push('<span class="eng-tl-slot ' + (isBlock ? "is-block" : "is-allow") + '" title="' +
                esc(fmtClock(t) + " · " + (isBlock ? blockText : allowText)) + '"></span>');
        }
        var pct = 0;
        if (model.cursor >= model.startAt && model.cursor <= model.endAt) {
            pct = (model.cursor - model.startAt) / (model.endAt - model.startAt) * 100;
        }
        var foot = "";
        var tr = state.times[rule.id] || {};
        if (tr.anomaly || String(tr.reason || "").toUpperCase() === "TIME_ANOMALY") {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineAnomaly", "系统时间异常，时间轴仅供参考")) + '</div>';
        } else if (periodSegmentOf(rule) && model.phase) {
            var pseg = periodSegmentOf(rule);
            foot = '<div class="eng-tl-foot">' + esc(E("enginePeriodicPhase", "轮次")) + " " + esc(model.phase.cycle) +
                (pseg ? " / " + esc(pseg.cycles) : "") +
                " · " + esc(model.phase.name || model.phase.kind || "") +
                (model.phase.endsAt ? " · " + esc(E("engineRemaining", "剩余")) + " " + esc(fmtDur(model.phase.endsAt - state.now)) : "") +
                '</div>';
        } else if (rule.enabled === false) {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineDisabled", "规则已关闭")) + '</div>';
        } else if (tr.state === "INACTIVE") {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineInactive", "未生效，仅预览")) + '</div>';
        }
        return '<div class="eng-tl-bar">' + slots.join("") +
            '<span class="eng-tl-cursor" style="left:' + pct.toFixed(2) + '%"></span></div>' +
            '<div class="eng-tl-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>' +
            foot;
    }

    function bindRuleCard(card, rule) {
        var toggle = card.querySelector(".eng-toggle-cb");
        if (toggle) toggle.addEventListener("change", function () { toggleRule(rule, toggle); });
        var edit = card.querySelector(".eng-edit-btn");
        if (edit) edit.addEventListener("click", function () { openRuleModal(rule); });
        var del = card.querySelector(".eng-del-btn");
        if (del) del.addEventListener("click", function () { deleteRule(rule); });
        var lockNow = card.querySelector(".eng-locknow-btn");
        if (lockNow) lockNow.addEventListener("click", function () { lockRuleNow(rule, lockNow); });
        // 整张卡可点开编辑（按钮 / 开关 / 输入自己处理，别重复触发）。
        card.addEventListener("click", function (e) {
            if (e.target && e.target.closest && e.target.closest("button, a, input, label, select, textarea")) return;
            openRuleModal(rule);
        });
    }

    // ── 立即锁定（锁定倒计时专用，无需密码）────────────────────────────
    async function lockRuleNow(rule, btn) {
        if (btn && btn.disabled) return;
        if (btn) btn.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.LOCK_NOW, { ruleId: rule.id });
            if (!res || !res.ok) {
                showError(engineErrorText(res, "engineLockNowFailed", "立即锁定失败"));
                return;
            }
            var until = Number(res.until) || 0;
            toast(ET("engineLockedNow", "已锁定到 {0}", [until ? fmtClock(until) : "—"]), "ok");
            await refreshCard(false);
        } catch (err) {
            showError((err && err.message) || E("engineLockNowFailed", "立即锁定失败"));
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ── 开关 / 删除 ─────────────────────────────────────────────────────
    async function afterMutation() {
        // 自己刚写完 storage：拦掉随后由同一次写入触发的 onChanged 二次刷新。
        state.suppressStorageUntil = Date.now() + 800;
        await refreshCard(false);
    }

    async function toggleRule(rule, input) {
        var next = !!input.checked;
        input.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.RULE_TOGGLE, { id: rule.id, enabled: next });
            res = await ensureAuth(res, rule, function (token) {
                return sendEngine(PROTOCOL.RULE_TOGGLE, { id: rule.id, enabled: next, authToken: token });
            });
            if (!res || !res.ok) {
                if (!(res && res.cancelled)) showError(engineErrorText(res, "engineToggleFailed", "开关规则失败"));
                input.checked = !next;
                return;
            }
            toast(E("engineToggled", "规则开关已更新"), "ok");
            await afterMutation();
        } catch (err) {
            input.checked = !next;
            showError((err && err.message) || E("engineToggleFailed", "开关规则失败"));
        } finally {
            input.disabled = false;
        }
    }

    async function deleteRule(rule) {
        var ok = false;
        try {
            ok = await showConfirm(
                E("engineDeleteConfirm", "删除规则"),
                ET("engineDeleteConfirmMsg", "确定删除「{0}」？", [rule.name || rule.id]),
                { isDestructive: true, confirmText: E("engineDelete", "删除") }
            );
        } catch (_) { ok = false; }
        if (!ok) return;
        try {
            var res = await sendEngine(PROTOCOL.RULE_DELETE, { id: rule.id });
            res = await ensureAuth(res, rule, function (token) {
                return sendEngine(PROTOCOL.RULE_DELETE, { id: rule.id, authToken: token });
            });
            if (!res || !res.ok) {
                if (!(res && res.cancelled)) showError(engineErrorText(res, "engineDeleteFailed", "删除规则失败"));
                return;
            }
            toast(E("engineDeleted", "规则已删除"), "ok");
            await afterMutation();
        } catch (err) {
            showError((err && err.message) || E("engineDeleteFailed", "删除规则失败"));
        }
    }

    // ── 密码授权（needsAuth → ENGINE_RULE_AUTH → 重试）─────────────────
    function ensureAuthModal() {
        var overlay = $("engine-auth-modal");
        if (overlay) return overlay;
        overlay = document.createElement("div");
        overlay.className = "overlay hide";
        overlay.id = "engine-auth-modal";
        overlay.style.zIndex = "100002";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        setSafeHTML(overlay, [
            '<div class="card eng-modal eng-modal-sm">',
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(E("engineAuthTitle", "需要解锁验证")) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineAuthDesc", "输入当前密码确认。")) + '</p>' +
            '<p class="eng-hint" id="engine-auth-note" style="display:none"></p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-field"><label for="engine-auth-password">' + esc(E("engineAuthPassword", "密码")) + '</label>' +
            '<input type="password" class="inp" id="engine-auth-password" autocomplete="current-password"></div>',
            '<div class="eng-form-error" id="engine-auth-error" style="display:none"></div>',
            '</div>',
            '<div class="eng-modal-foot">',
            '<button type="button" class="bs" id="engine-auth-cancel">' + esc(E("engineCancel", "取消")) + '</button>',
            '<button type="button" class="bp" id="engine-auth-submit">' + esc(E("engineAuthSubmit", "验证")) + '</button>',
            '</div>',
            '</div>'
        ].join(""));
        document.body.appendChild(overlay);
        var x = overlay.querySelector(".eng-modal-x");
        if (x) x.addEventListener("click", function () { finishAuth(null); });
        var cancel = $("engine-auth-cancel");
        if (cancel) cancel.addEventListener("click", function () { finishAuth(null); });
        var submit = $("engine-auth-submit");
        if (submit) submit.addEventListener("click", function () { submitAuth(); });
        var input = $("engine-auth-password");
        if (input) {
            input.addEventListener("keydown", function (e) {
                if (e.key === "Enter") { e.preventDefault(); submitAuth(); }
                else if (e.key === "Escape") { e.preventDefault(); finishAuth(null); }
            });
        }
        overlay.addEventListener("click", function (e) { if (e.target === overlay) finishAuth(null); });
        return overlay;
    }
    function showAuthError(text) {
        var el = $("engine-auth-error");
        if (!el) { showError(text); return; }
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
    }
    function promptAuth(ruleId, note) {
        var overlay = ensureAuthModal();
        var input = $("engine-auth-password");
        if (input) input.value = "";
        showAuthError("");
        var noteEl = $("engine-auth-note");
        if (noteEl) {
            noteEl.textContent = note || "";
            noteEl.style.display = note ? "block" : "none";
        }
        state.authRuleId = ruleId || "";
        overlay.classList.remove("hide");
        setTimeout(function () { if (input) input.focus(); }, 30);
        return new Promise(function (resolve) { state.authResolve = resolve; });
    }
    function finishAuth(token) {
        var resolve = state.authResolve;
        state.authResolve = null;
        state.authRuleId = "";
        var overlay = $("engine-auth-modal");
        if (overlay) overlay.classList.add("hide");
        if (resolve) resolve(token || null);
    }
    async function submitAuth() {
        var input = $("engine-auth-password");
        var password = input ? input.value : "";
        if (!password) { showAuthError(E("engineErrPassword", "请输入密码")); return; }
        var btn = $("engine-auth-submit");
        if (btn) btn.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.RULE_AUTH, { ruleId: state.authRuleId, password: password });
            if (res && res.ok && res.token) {
                showAuthError("");
                finishAuth(String(res.token));
                return;
            }
            var code = resErrorCode(res);
            showAuthError(code === "badPassword"
                ? E("engineBadPassword", "密码错误")
                : engineErrorText(res, "engineAuthFailed", "验证失败，请重试"));
        } catch (err) {
            showAuthError((err && err.message) || E("engineAuthFailed", "验证失败，请重试"));
        } finally {
            if (btn) btn.disabled = false;
        }
    }
    async function ensureAuth(res, rule, retry) {
        if (!resNeedsAuth(res)) return res;
        // 契约 §7.5：放宽 / 关闭 / 删除前先把「会移除哪些时段」告诉用户。
        var detail = resErrorDetail(res);
        var removed = detail && Array.isArray(detail.blockWindowsRemoved) ? detail.blockWindowsRemoved : [];
        var token = await promptAuth(rule && rule.id, impactText(detail));
        if (!token) return { ok: false, cancelled: true };
        // 验证通过后、真正写入前，再给一次看到影响摘要的确认机会。
        if (removed.length) {
            var go = false;
            try {
                go = await showConfirm(
                    E("engineImpactTitle", "确认放宽锁定规则"),
                    ET("engineImpactConfirm", "这次修改会移除 {0} 个拦截时段。", [removed.length]),
                    { isDestructive: true, confirmText: E("engineImpactConfirmBtn", "确认修改") }
                );
            } catch (_) { go = false; }
            if (!go) return { ok: false, cancelled: true };
        }
        try {
            return await retry(token);
        } catch (_) {
            return null;
        }
    }

    // ── 新建 / 编辑弹窗 ────────────────────────────────────────────────
    function ensureRuleFormModal() {
        var overlay = $("engine-rule-modal");
        if (overlay) return overlay;
        overlay = document.createElement("div");
        overlay.className = "overlay hide";
        overlay.id = "engine-rule-modal";
        overlay.style.zIndex = "100001";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        var inner = document.createElement("div");
        inner.className = "card eng-modal";
        overlay.appendChild(inner);
        document.body.appendChild(overlay);
        overlay.addEventListener("click", function (e) { if (e.target === overlay) closeRuleModal(); });
        // 周历拖选：按下在格子上，移动 / 松开挂在 document 上（拖出弹窗也不丢）。
        document.addEventListener("mousemove", function (e) { if (state.calDrag) onCalPointerMove(e); });
        document.addEventListener("mouseup", function () { if (state.calDrag) onCalPointerUp(); });
        return overlay;
    }
    function closeRuleModal() {
        var overlay = $("engine-rule-modal");
        if (overlay) overlay.classList.add("hide");
        try { document.documentElement.classList.remove("eng-modal-open"); } catch (_) {}
        state.modalExisting = null;
    }
    function sel(cond) { return cond ? " selected" : ""; }
    function chk(cond) { return cond ? " checked" : ""; }

    // 计划锁定的段数据仍然存 segments（daily + days）；弹窗内部先用一份可编辑副本。
    function scheduleSegsOf(rule) {
        var out = [];
        ((rule && rule.segments) || []).forEach(function (s) {
            if (!s || s.kind !== "daily") return;
            out.push({
                start: s.start || "00:00",
                end: s.end || "00:00",
                rawDays: Array.isArray(s.days) && s.days.length ? s.days.join(",") : ""
            });
        });
        return out;
    }
    function openRuleModal(rule) {
        ensureRuleFormModal();
        var overlay = $("engine-rule-modal");
        var inner = overlay.firstElementChild;
        state.modalExisting = rule || null;
        // 旧规则（lockType 空）保留临时「旧判断方式」项；新规则默认计划锁定。
        state.modalLockType = lockTypeOf(rule) || (rule ? "" : "SCHEDULE");
        state.modalTypeCfg = {};
        LOCK_TYPES.forEach(function (t) { state.modalTypeCfg[t] = lockTypeCfg(rule, t); });
        state.modalSegs = scheduleSegsOf(rule);
        state.modalScheduleDirection = (rule && rule.schedule && rule.schedule.direction)
            ? (rule.schedule.direction === "allow" ? "allow" : "lock")
            : (rule && rule.timeModel === "WHITELIST" ? "allow" : "lock");
        state.calDrag = null;
        // 第 2 段两组对象列表：新建规则预填一条「本地文件」白名单。
        state.modalTargets = {
            block: ((rule && rule.targets) || []).map(function (t) {
                return { kind: t.kind || "domain", value: t.value };
            }),
            allow: ((rule && rule.exceptions) || []).map(function (t) {
                return { kind: t.kind || "domain", value: t.value };
            })
        };
        if (!rule) state.modalTargets.allow = [{ kind: "file", value: "*" }];
        var unlock = (rule && rule.unlockConfig) || {};
        var action = (rule && rule.actionConfig) || {};
        var segs = (rule && rule.segments) || [];
        var pseg = periodSegmentOf(rule);
        var windows = segs.filter(function (s) { return s && s.kind === "daily"; });
        var methods = (unlock.methods && unlock.methods.length) ? unlock.methods : ["password"];
        var values = {
            name: (rule && rule.name) || "",
            lockType: state.modalLockType,
            legacyLabel: legacyModelLabel(rule),
            overrideMode: overrideModeOf(rule),
            timeModel: (rule && rule.timeModel) || "BLACKLIST",
            defaultState: (rule && rule.defaultState) || "ALLOW",
            hasPassword: !!(unlock.password),
            methods: methods,
            unlockEnabled: unlock.enabled === true,
            dailyLimit: unlock.dailyLimit != null ? unlock.dailyLimit : 1,
            cooldownMins: unlock.cooldownMins != null ? unlock.cooldownMins : 0,
            exemptionMins: unlock.exemptionMins != null ? unlock.exemptionMins : 5,
            countdownSeconds: action.countdownSeconds != null ? action.countdownSeconds : 0,
            countdownScope: action.countdownScope || "block",
            reasonMinChars: overrideReasonMinChars(rule),
            periodic: pseg || { startAt: "09:00", phases: [], cycles: 4, deadline: null },
            windows: windows,
            pomodoro: state.modalTypeCfg.POMODORO,
            gate: state.modalTypeCfg.GATE,
            scheduleDirection: state.modalScheduleDirection,
            timed: state.modalTypeCfg.TIMED,
            limit: state.modalTypeCfg.LIMIT,
            content: state.modalTypeCfg.CONTENT
        };
        setSafeHTML(inner, ruleFormHTML(values));
        var rowsHost = $("eng-window-rows");
        if (rowsHost) {
            // 只有新建规则才预填一条默认窗口。编辑时「0 个时间窗」是合法配置
            // （defaultState=BLOCK 表示全天拦截 / ALLOW 表示不拦），不能凭编辑动作加窗。
            if (!rule) {
                if (state.modalLockType === "SCHEDULE" && !state.modalSegs.length) {
                    state.modalSegs = [{ start: "22:00", end: "07:00", rawDays: "" }];
                }
            } else if (values.timeModel !== "PERIODIC" || !state.modalLockType) {
                windows.forEach(function (w) {
                    rowsHost.appendChild(createWindowRow({
                        start: w.start,
                        end: w.end,
                        days: Array.isArray(w.days) && w.days.length ? w.days.join(",") : null
                    }));
                });
            }
        }
        bindRuleForm(inner);
        renderTargetLists();
        syncTargetHiddenFields();
        // 弹窗 DOM 复用：先清掉上一轮记住的时间模型 / 默认状态，避免跨规则串数据。
        if (inner.dataset) {
            delete inner.dataset.prevDefaultState;
            inner.dataset.timeModel = values.timeModel;
            inner.dataset.lockType = state.modalLockType;
        }
        syncTimeModelUI(inner);
        applyTypePanel(state.modalLockType);
        syncOverrideUI(inner);
        syncTypeUI(inner);
        refreshRulePreview();
        overlay.classList.remove("hide");
        // 弹窗打开时锁住页面滚动，避免背后规则列表跟着滚。
        try { document.documentElement.classList.add("eng-modal-open"); } catch (_) {}
        setTimeout(function () { var name = $("eng-f-name"); if (name) name.focus(); }, 30);
    }

    function numField(id, label, value, min, max, wrapId) {
        // 用 text + inputmode：没有右侧上下箭头、不会滚轮改值、也不接受小数。
        return '<div class="eng-field"' + (wrapId ? ' id="' + esc(wrapId) + '"' : '') + '><label for="' + id + '">' + esc(label) + '</label>' +
            '<input class="inp eng-num" id="' + id + '" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" data-min="' + min + '" data-max="' + max + '" value="' + esc(value) + '"></div>';
    }
    function timeField(id, label, value) {
        return '<div class="eng-field"><label for="' + id + '">' + esc(label) + '</label>' +
            '<input class="inp" id="' + id + '" type="time" value="' + esc(value || "") + '"></div>';
    }
    function lockTypeTileDesc(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoroTile", "每 N 分钟放行 M 分钟");
        if (t === "GATE") return E("engineLockTypeGateTile", "打开前等待 N 秒");
        if (t === "SCHEDULE") return E("engineLockTypeScheduleTile", "按周历时段锁定或放行");
        if (t === "TIMED") return E("engineLockTypeTimedTile", "定时锁定，可手动立即锁");
        if (t === "LIMIT") return E("engineLockTypeLimitTile", "每日额度用满即锁");
        if (t === "CONTENT") return E("engineLockTypeContentTile", "隐藏卡片并限制滚动");
        return "";
    }
    // 锁定类型 = 可视化卡片（原生 select 在暗色页面上会被截成半透明叠层）。
    function typeTilesHTML(v) {
        var html = "";
        if (state.modalExisting && !lockTypeOf(state.modalExisting)) {
            html += '<button type="button" class="eng-type-tile eng-type-tile-legacy' +
                (v.lockType === "" ? " is-active" : "") + '" data-lock-type="" role="radio" aria-checked="' +
                (v.lockType === "" ? "true" : "false") + '">' +
                '<span class="eng-type-tile-check">✓</span>' +
                '<span class="eng-type-tile-title">' + esc(E("engineLockTypeLegacy", "旧判断方式")) + '</span>' +
                '<span class="eng-type-tile-desc">' + esc(v.legacyLabel || legacyModelLabel(state.modalExisting)) + '</span></button>';
        }
        LOCK_TYPES.forEach(function (t) {
            html += '<button type="button" class="eng-type-tile eng-type-tile-' + t.toLowerCase() +
                (v.lockType === t ? " is-active" : "") + '" data-lock-type="' + t + '" role="radio" aria-checked="' +
                (v.lockType === t ? "true" : "false") + '">' +
                '<span class="eng-type-tile-check">✓</span>' +
                '<span class="eng-type-tile-title">' + esc(lockTypeLabel(t)) + '</span>' +
                '<span class="eng-type-tile-desc">' + esc(lockTypeTileDesc(t)) + '</span></button>';
        });
        return html;
    }
    function scheduleHoursHTML() {
        var out = [];
        for (var h = 0; h < 24; h++) {
            out.push('<span class="eng-cal-hour">' + (h < 10 ? "0" : "") + h + '</span>');
        }
        return out.join("");
    }

    function ruleFormHTML(v) {
        var isEdit = !!state.modalExisting;
        var title = isEdit ? E("engineEditTitle", "编辑规则") : E("engineCreateTitle", "新建规则");
        var phases = (v.periodic && v.periodic.phases) || [];
        var focus = 25, short = 5;
        phases.forEach(function (p) {
            if (p.kind === "focus" && focus === 25) focus = p.durationMins;
            if (p.kind === "short_break" && short === 5) short = p.durationMins;
        });
        // 编辑已有周期规则时按原配置回填：没有长休息就是 0 / 0，保存不能凭空加长休息。
        var hasPeriodic = !!periodSegmentOf(state.modalExisting);
        var longM = hasPeriodic
            ? ((v.periodic && v.periodic.longBreak) ? v.periodic.longBreak.durationMins : 0)
            : 15;
        var longEvery = hasPeriodic
            ? ((v.periodic && v.periodic.longBreakEvery) ? v.periodic.longBreakEvery : 0)
            : 4;
        var cycles = (v.periodic && v.periodic.cycles) ? v.periodic.cycles : 4;
        var startAt = (v.periodic && v.periodic.startAt) || "09:00";
        var deadline = (v.periodic && v.periodic.deadline) || "";

        function methodCb(m, label) {
            return '<label class="eng-check"><input type="checkbox" class="eng-method-cb" value="' + m + '"' +
                chk(v.methods.indexOf(m) >= 0) + '><span>' + esc(label) + '</span></label>';
        }
        return [
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(title) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineModalDesc", "保存后立即生效。")) + '</p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-form-error" id="eng-form-error" style="display:none"></div>',
            '<div class="eng-live" id="eng-live">',
            '<div class="eng-live-head"><span class="eng-live-title">' + esc(E("engineLiveTitle", "规则预览")) + '</span>' +
            '<span class="eng-live-sub">' + esc(E("engineLiveSub", "随输入实时更新，保存前请先核对。")) + '</span></div>',
            '<div class="eng-live-rows" id="eng-live-rows"></div>',
            '</div>',

            '<div class="eng-form-sec">',
            '<div class="eng-sec-title"><span class="eng-sec-num">1</span><span>' + esc(E("engineSecBasic", "基本信息")) + '</span></div>',
            '<div class="eng-field"><label for="eng-f-name">' + esc(E("engineFieldName", "规则名称")) + '</label>' +
            '<input class="inp" id="eng-f-name" type="text" autocomplete="off" value="' + esc(v.name) + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineFieldLockType", "锁定类型")) + '</label>' +
            '<div class="eng-type-tiles" id="eng-lock-type-tiles" role="radiogroup" aria-label="' +
            esc(E("engineFieldLockType", "锁定类型")) + '">' + typeTilesHTML(v) + '</div>' +
            '<input type="hidden" id="eng-f-lock-type" value="' + esc(v.lockType) + '"></div>',
            '<div class="eng-hint" id="eng-lock-type-hint"></div>',
            '</div>',

            '<div class="eng-form-sec">',
            '<div class="eng-sec-title"><span class="eng-sec-num">2</span><span>' + esc(E("engineSecTargets", "作用对象")) + '</span></div>',
            '<div class="eng-target-cols">',
            '<div class="eng-target-group">',
            '<div class="eng-target-head">' +
            '<span class="eng-target-title">' + esc(E("engineTargetsBlock", "拦截对象")) + '</span>' +
            '<span class="eng-target-count" id="eng-targets-block-count">0</span>' +
            '<span class="eng-target-group-hint">' + esc(E("engineTargetsBlockHint", "命中时按锁定类型处理")) + '</span>' +
            '</div>',
            '<div class="eng-target-input-row">' +
            '<input class="inp" id="eng-target-block-input" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTargetPlaceholder", "youtube.com、*.*、/watch、C:\\Docs\\*")) + '">' +
            '<button type="button" class="bp" id="eng-target-block-add">' + esc(E("engineTargetAdd", "添加")) + '</button>' +
            '</div>',
            '<div class="eng-target-list" id="eng-targets-block" data-kind="block"></div>',
            '</div>',
            '<div class="eng-target-group">',
            '<div class="eng-target-head">' +
            '<span class="eng-target-title">' + esc(E("engineTargetsAllow", "例外对象")) + '</span>' +
            '<span class="eng-target-count" id="eng-targets-allow-count">0</span>' +
            '<span class="eng-target-group-hint">' + esc(E("engineTargetsAllowHint", "不受本规则控制，其它规则仍可拦截")) + '</span>' +
            '</div>',
            '<div class="eng-target-input-row">' +
            '<input class="inp" id="eng-target-allow-input" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTargetAllowPlaceholder", "study.example、C:\\Docs\\*")) + '">' +
            '<button type="button" class="bp" id="eng-target-allow-add">' + esc(E("engineTargetAdd", "添加")) + '</button>' +
            '</div>',
            '<div class="eng-target-list" id="eng-targets-allow" data-kind="allow"></div>',
            '<div class="eng-hint eng-target-allow-hint">' + esc(E("engineTargetsAllowNote", "默认排除本地文件（file:// 或盘符路径），避免误拦电脑中的文档；不需要可删除。")) + '</div>',
            '</div>',
            '</div>',
            // 旧读取路径（预览 / 保存兜底）仍然读这几个 hidden 字段，列表变化时同步。
            '<div class="eng-hidden-fields" aria-hidden="true" style="display:none">' +
            '<textarea id="eng-f-domains"></textarea><textarea id="eng-f-files"></textarea>' +
            '<textarea id="eng-f-urls"></textarea><textarea id="eng-f-exceptions"></textarea>' +
            '</div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-time">',
            '<div class="eng-sec-title"><span class="eng-sec-num">3</span><span>' + esc(E("engineSecTime", "生效时间")) + '</span></div>',
            '<div id="eng-legacy-panel" class="eng-type-panel" style="display:none">',
            '<div class="eng-grid-2">',
            '<div class="eng-field"><label for="eng-f-time-model">' + esc(E("engineFieldTimeModel", "旧判断方式")) + '</label>' +
            '<select class="sel" id="eng-f-time-model">' +
            '<option value="BLACKLIST"' + sel(v.timeModel === "BLACKLIST") + '>' + esc(E("engineTimeModelBlacklist", "时段内拦截（黑名单）")) + '</option>' +
            '<option value="WHITELIST"' + sel(v.timeModel === "WHITELIST") + '>' + esc(E("engineTimeModelWhitelist", "时段内放行（白名单）")) + '</option>' +
            '<option value="PERIODIC"' + sel(v.timeModel === "PERIODIC") + '>' + esc(E("engineTimeModelPeriodic", "番茄钟（旧）")) + '</option>' +
            '</select></div>',
            '<div class="eng-field" id="eng-field-default-state"><label for="eng-f-default-state">' + esc(E("engineFieldDefaultState", "其他时间")) + '</label>' +
            '<select class="sel" id="eng-f-default-state">' +
            '<option value="ALLOW"' + sel(v.defaultState !== "BLOCK") + '>' + esc(E("engineDefaultAllow", "放行")) + '</option>' +
            '<option value="BLOCK"' + sel(v.defaultState === "BLOCK") + '>' + esc(E("engineDefaultBlock", "拦截")) + '</option>' +
            '</select></div>',
            '</div>',
            '<div class="eng-hint" id="eng-time-hint"></div>',
            '<div id="eng-window-section">',
            '<div class="eng-field"><label>' + esc(E("engineFieldWindows", "时间窗")) + '</label>' +
            '<div class="eng-window-rows" id="eng-window-rows"></div></div>',
            '<div class="eng-chip-row" style="margin-top:8px;">',
            '<button type="button" class="bs" id="eng-add-window">' + icon("plus", 12) + '<span>' + esc(E("engineAddWindow", "添加时段")) + '</span></button>',
            '<span class="eng-hint">' + esc(E("engineDaysHint", "1–7，留空为每天")) + '</span>',
            '</div>',
            '</div>',
            '<div id="eng-periodic-section" style="display:none">',
            '<div class="eng-grid-3">',
            timeField("eng-f-periodic-start", E("enginePeriodicStartAt", "会话开始时刻"), startAt),
            numField("eng-f-focus", E("enginePhaseFocus", "专注分钟"), focus, 1, 1440),
            numField("eng-f-short", E("enginePhaseShort", "休息分钟"), short, 1, 1440),
            '</div>',
            '<div class="eng-grid-3" style="margin-top:10px;">',
            numField("eng-f-long", E("enginePhaseLong", "长休息分钟"), longM, 0, 1440),
            numField("eng-f-long-every", E("engineLongBreakEvery", "长休息间隔（轮）"), longEvery, 0, 100),
            numField("eng-f-cycles", E("engineCycles", "周期数"), cycles, 1, 100),
            '</div>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            timeField("eng-f-deadline", E("engineDeadline", "截止时刻（可空）"), deadline),
            '<div class="eng-hint" style="align-self:end;">' + esc(E("enginePeriodicHint", "专注/休息拦截，长休息放行")) + '</div>',
            '</div>',
            '</div>',
            '</div>',

            '<div id="eng-panel-pomodoro" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-pomodoro"></div>',
            '<div class="eng-grid-3">',
            numField("eng-f-pomo-period", E("enginePomoPeriod", "周期分钟"), v.pomodoro.periodMins, 5, 1440),
            numField("eng-f-pomo-allow", E("enginePomoAllow", "可用分钟"), v.pomodoro.allowMins, 1, 1439),
            timeField("eng-f-pomo-start", E("enginePomoStart", "每天起点"), v.pomodoro.startAt || "00:00"),
            '</div>',
            '<div class="eng-hint">' + esc(E("enginePomoHint", "以每天起点为锚，每个周期先放行 M 分钟、其余时间拦截，循环执行。")) + '</div>',
            '</div>',

            '<div id="eng-panel-gate" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-gate"></div>',
            '<div class="eng-grid-3">',
            numField("eng-f-gate-seconds", E("engineGateSeconds", "基础等待（秒）"), v.gate.seconds, 1, 3600),
            numField("eng-f-gate-inc", E("engineGateIncrement", "每次打开 +秒"), v.gate.incrementSeconds, 0, 600),
            '<label class="eng-check" style="align-self:end;"><input type="checkbox" id="eng-f-gate-digits"' +
            chk(v.gate.showDigits !== false) + '><span>' + esc(E("engineGateShowDigits", "显示数字倒计时")) + '</span></label>',
            '</div>',
            '<div class="eng-dir-cards" role="radiogroup" aria-label="' +
            esc(E("engineGateReopen", "倒计时什么时候重新开始")) + '">',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-stay" value="stay"' +
            chk(v.gate.reopen === "stay") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenStay", "只有离开网站后")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenStayDesc",
                "一直待在这个网站（含子域名）时，新开标签页不再计时；切到别的网站再回来才重新计时。")) + '</span></label>' +
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-every" value="every"' +
            chk(v.gate.reopen === "every") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenEvery", "每次新开标签页")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenEveryDesc",
                "每打开一个新的标签页都要重新计时，等待时间按「每次 +秒」累加。")) + '</span></label>' +
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-once" value="once"' +
            chk(v.gate.reopen === "once") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenOnce", "每个网站每天只拦一次")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenOnceDesc",
                "每个网站每天第一次打开计时一次，之后当天直接打开。")) + '</span></label>',
            '</div>',
            '<div class="eng-hint">' + esc(E("engineGateHint", "打开次数按网站分开算，百度 / 哔哩哔哩不会互相叠加；次数每天 00:00 归零；等待结束后出现「继续」。闸门页不提供解锁或突破。")) + '</div>',
            '</div>',

            '<div id="eng-panel-schedule" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-schedule"></div>',
            '<div class="eng-dir-cards" role="radiogroup" aria-label="' + esc(E("engineScheduleDirection", "计划锁定方向")) + '">',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-sched-direction" id="eng-sched-lock" value="lock"' +
            chk(v.scheduleDirection !== "allow") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineScheduleLock", "锁定选中时段")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineScheduleLockDesc", "选中的时间拦截，其余放行")) + '</span></label>',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-sched-direction" id="eng-sched-allow" value="allow"' +
            chk(v.scheduleDirection === "allow") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineScheduleAllow", "只放行选中时段")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineScheduleAllowDesc", "选中的时间放行，其余拦截")) + '</span></label>',
            '</div>',
            '<div class="eng-cal-wrap">',
            '<div class="eng-cal-head"><span class="eng-cal-hour-col">' + esc(E("engineCalHour", "时")) + '</span>' +
            CAL_DAYS.map(function (d) { return '<span>' + esc(calDayLabel(d)) + '</span>'; }).join("") + '</div>',
            '<div class="eng-cal-scroll">',
            '<div class="eng-cal-grid" id="eng-cal-body"></div>',
            '</div>',
            '</div>',
            '<div class="eng-hint">' + esc(E("engineScheduleGridHint", "按住拖选时段（15 分钟精度）；跨多天自动合并；向上拖过起点可跨午夜，自动拆为两段；单击已有色块删除。")) + '</div>',
            '<div class="eng-field"><label>' + esc(E("engineScheduleSegs", "时段列表（可精确修改）")) + '</label>' +
            '<div class="eng-seg-rows" id="eng-seg-rows"></div></div>',
            '<div class="eng-chip-row">',
            '<button type="button" class="bs" id="eng-add-seg">' + icon("plus", 12) + '<span>' + esc(E("engineAddWindow", "添加时段")) + '</span></button>',
            '<span class="eng-hint">' + esc(E("engineDaysHint", "1–7，留空为每天")) + '</span>',
            '</div>',
            '</div>',

            '<div id="eng-panel-timed" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-timed"></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-timed-scheduled"' +
            chk(v.timed.scheduled !== false) + '><span>' + esc(E("engineTimedScheduled", "每天固定时刻自动锁")) + '</span></label>',
            '<div id="eng-timed-fields">',
            '<div class="eng-grid-3">',
            timeField("eng-f-timed-start", E("engineTimedStartAt", "锁定时刻"), v.timed.startAt || "22:00"),
            numField("eng-f-timed-duration", E("engineTimedDuration", "锁定时长（分钟）"), v.timed.durationMins, 1, 1440),
            '<div class="eng-field"><label for="eng-f-timed-days">' + esc(E("engineWindowDays", "星期")) + '</label>' +
            '<input class="inp" id="eng-f-timed-days" type="text" autocomplete="off" placeholder="' +
            esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' +
            esc(Array.isArray(v.timed.days) && v.timed.days.length ? v.timed.days.join(",") : "") + '"></div>',
            '</div>',
            '</div>',
            '<div class="eng-hint" id="eng-timed-hint"></div>',
            '</div>',

            '<div id="eng-panel-limit" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-limit"></div>',
            '<div class="eng-grid-2">',
            numField("eng-f-limit-mins", E("engineLimitDaily", "每天可用分钟"), v.limit.dailyMins, 1, 1440),
            '<div class="eng-hint" style="align-self:end;">' + esc(E("engineLimitHint", "只统计页面在前台可见的时长；用满后锁到次日 00:00。")) + '</div>',
            '</div>',
            '</div>',
            '</div>',

            '<div id="eng-panel-content" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-content"></div>',
            '<div class="eng-field"><label for="eng-f-content-keywords">' + esc(E("engineContentKeywords", "隐藏命中关键词的卡片")) + '</label>' +
            '<textarea class="inp" id="eng-f-content-keywords" rows="2" placeholder="' +
            esc(E("engineContentKeywordsPlaceholder", "短视频, 推荐, 猜你喜欢（逗号 / 空格 / 换行分隔）")) + '"></textarea>' +
            '<div class="eng-hint">' + esc(E("engineContentKeywordsHint", "页面中文字包含关键词的卡片会被隐藏；整段过长的不视为卡片。")) + '</div></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-content-scroll"><span>' +
            esc(E("engineContentScroll", "无限流滚动摩擦：滚到上限就停住")) + '</span></label>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            numField("eng-f-content-screens", E("engineContentScreens", "滚几屏后停住"), v.content ? v.content.screens : 3, 1, 50),
            numField("eng-f-content-daily", E("engineContentDaily", "每天最多滚几屏（0 = 不限）"), v.content ? v.content.dailyScreens : 15, 0, 10000),
            numField("eng-f-content-loads", E("engineContentLoads", "每天最多打开几次（0 = 不限）"), v.content ? v.content.dailyLoads : 0, 0, 10000),
            '</div>',
            '<div class="eng-hint">' + esc(E("engineContentUsageHint", "每次加载可自由滚动前 N 屏；「每天最多」为该站点当天所有加载的总上限（默认 5×N）。用量耗尽后刷新也只能停在顶部，次日 00:00 重置。")) + '</div>',
            '<div class="eng-chip-row" style="margin-top:8px;">',
            '<button type="button" class="bs" id="eng-clear-friction">' + esc(E("engineContentClearUsage", "清零今日统计")) + '</button>',
            '<span class="eng-hint">' + esc(E("engineContentNoNav", "内容屏蔽不拦截页面，不会生成拦截页。")) + '</span>',
            '</div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-unlock">',
            '<div class="eng-sec-title"><span class="eng-sec-num">4</span><span>' + esc(E("engineSecUnlock", "提前解锁")) + '</span></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-unlock-enabled"' + chk(v.unlockEnabled) + '><span>' +
            esc(E("engineUnlockEnabled", "开放提前解锁")) + '</span></label>',
            '<div class="eng-chip-row">' +
            methodCb("password", E("engineMethodPassword", "密码")) +
            methodCb("payment_mock", E("engineMethodPaymentMock", "模拟缴费")) +
            methodCb("timed_exemption", E("engineMethodTimedExemption", "限时豁免")) +
            '</div>',
            '<div class="eng-grid-3">',
            numField("eng-f-daily-limit", E("engineDailyLimit", "每日次数上限"), v.dailyLimit, 0, 100),
            numField("eng-f-cooldown", E("engineCooldown", "冷却分钟"), v.cooldownMins, 0, 10080),
            numField("eng-f-exemption", E("engineExemption", "豁免（分钟）"), v.exemptionMins, 1, 1440),
            '</div>',
            '<div class="eng-field"><label for="eng-f-password">' + esc(E("enginePassword", "密码")) + '</label>' +
            '<input class="inp" id="eng-f-password" type="password" autocomplete="new-password" placeholder="' +
            esc(v.hasPassword ? E("enginePasswordKeepHint", "留空 = 不修改现有密码") : E("enginePasswordSetHint", "设置密码")) + '">' +
            '<div class="eng-hint" id="eng-password-hint">' +
            esc(v.hasPassword ? E("enginePasswordKeptHint", "留空 = 不改密码。") : E("enginePasswordNewHint", "用于解锁和修改规则。")) +
            '</div></div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-override">',
            '<div class="eng-sec-title"><span class="eng-sec-num">5</span><span>' + esc(E("engineSecOverride", "突破限制")) + '</span></div>',
            '<div class="eng-ov-cards" role="radiogroup" aria-label="' + esc(E("engineSecOverride", "突破限制")) + '">',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-open" value="open"' +
            chk(v.overrideMode === "open") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideOpenShort", "直接打开")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideOpenDesc", "点「突破限制」立即放行")) + '</span></label>',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-reason" value="reason"' +
            chk(v.overrideMode === "reason") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideReasonShort", "必须写原因")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideReasonDesc", "够字数才放行")) + '</span></label>',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-locked" value="locked"' +
            chk(v.overrideMode === "locked") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideLockedShort", "不显示按钮")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideLockedDesc", "拦截页只留解锁")) + '</span></label>',
            '</div>',
            numField("eng-f-reason-min", E("engineReasonMinChars", "原因最少字数"), v.reasonMinChars, 0, 500, "eng-field-reason-min"),
            '<div class="eng-hint" id="eng-override-hint"></div>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            numField("eng-f-countdown", E("engineCountdownSeconds", "倒计时（秒）"), v.countdownSeconds, 0, 3600),
            '<div class="eng-field" id="eng-field-countdown-scope"><label>' + esc(E("engineCountdownScope", "倒计时时机")) + '</label>' +
            '<div class="eng-pills" id="eng-countdown-scope-pills" role="radiogroup" aria-label="' +
            esc(E("engineCountdownScope", "倒计时时机")) + '">' +
            '<button type="button" class="eng-pill" data-scope="block" role="radio">' + esc(E("engineCountdownScopeBlock", "拦截时")) + '</button>' +
            '<button type="button" class="eng-pill" data-scope="allow" role="radio">' + esc(E("engineCountdownScopeAllow", "放行前")) + '</button>' +
            '<button type="button" class="eng-pill" data-scope="both" role="radio">' + esc(E("engineCountdownScopeBoth", "两者")) + '</button>' +
            '</div>' +
            '<input type="hidden" id="eng-f-countdown-scope" value="' + esc(v.countdownScope || "block") + '"></div>',
            '</div>',
            '</div>',
            '</div>',

            '<div class="eng-modal-foot">',
            '<button type="button" class="bs" id="eng-form-cancel">' + esc(E("engineCancel", "取消")) + '</button>',
            '<button type="button" class="bp" id="eng-form-save">' + esc(E("engineSave", "保存")) + '</button>',
            '</div>'
        ].join("");
    }

    function createWindowRow(values) {
        var row = document.createElement("div");
        row.className = "eng-window-row";
        var v = values || {};
        setSafeHTML(row, [
            '<div class="eng-field"><label>' + esc(E("engineWindowStart", "开始")) + '</label>' +
            '<input class="inp eng-win-start" type="time" value="' + esc(v.start || "22:00") + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineWindowEnd", "结束")) + '</label>' +
            '<input class="inp eng-win-end" type="time" value="' + esc(v.end || "07:00") + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineWindowDays", "星期")) + '</label>' +
            '<input class="inp eng-win-days" type="text" autocomplete="off" placeholder="' +
            esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' +
            esc(v.days == null ? "" : String(v.days)) + '"></div>',
            '<button type="button" class="bs eng-win-del" title="' + esc(E("engineRemove", "移除")) + '">' + icon("close", 12) + '</button>'
        ].join(""));
        var del = row.querySelector(".eng-win-del");
        if (del) del.addEventListener("click", function () { row.remove(); refreshRulePreview(); });
        return row;
    }

    // ── 计划锁定：7×24 周历（小时行 + 15 分钟拖动精度）+ 段列表 ─────
    var CAL_SLOT_MINS = 15;
    var CAL_DAYS = [1, 2, 3, 4, 5, 6, 7];
    var CAL_ROW_H = 27;
    var CAL_H = 24 * CAL_ROW_H;
    function fmtMins(mins) {
        var m = ((Math.round(Number(mins) || 0) % 1440) + 1440) % 1440;
        var h = Math.floor(m / 60), mi = m % 60;
        return (h < 10 ? "0" : "") + h + ":" + (mi < 10 ? "0" : "") + mi;
    }
    function calDayLabel(day) { return dayName(day); }
    function currentScheduleDirection() {
        var el = document.querySelector('input[name="eng-sched-direction"]:checked');
        return el && el.value === "allow" ? "allow" : "lock";
    }
    function currentGateReopen() {
        var el = document.querySelector('input[name="eng-gate-reopen"]:checked');
        return gateReopenOf(el && el.value);
    }
    function segDaysOf(seg) {
        var d = null;
        try { d = parseDays(seg && seg.rawDays); } catch (_) { d = undefined; }
        return d === undefined ? [] : d; // null = 每天；[] = 星期填错（不高亮）
    }
    function segStartMins(seg) {
        try { return window.hhmmToMins ? window.hhmmToMins(seg && seg.start) : -1; } catch (_) { return -1; }
    }
    function segEndMins(seg) {
        try { return window.hhmmToMins ? window.hhmmToMins(seg && seg.end) : -1; } catch (_) { return -1; }
    }
    function segRanges(seg) {
        var s = segStartMins(seg), e = segEndMins(seg);
        if (s < 0 || e < 0) return [];
        if (s === e) return [[0, 1440]]; // 全天
        if (s < e) return [[s, e]];
        return [[s, 1440], [0, e]]; // 跨午夜
    }
    function rangeTop(r) { return r[0] / 1440 * CAL_H; }
    function rangeHeight(r) { return Math.max(5, (r[1] - r[0]) / 1440 * CAL_H); }
    function renderScheduleGrid() {
        var body = $("eng-cal-body");
        if (!body) return;
        var scroll = body.parentNode;
        var keepTop = scroll ? scroll.scrollTop : 0;
        var dir = state.modalScheduleDirection === "allow" ? "allow" : "lock";
        var html = ['<div class="eng-cal-hours">' + scheduleHoursHTML() + '</div>'];
        CAL_DAYS.forEach(function (day) {
            var blocks = [];
            state.modalSegs.forEach(function (seg, idx) {
                var days = segDaysOf(seg);
                if (days && days.length && days.indexOf(day) < 0) return;
                segRanges(seg).forEach(function (r) {
                    if (!(r[1] > r[0])) return;
                    var label = fmtMins(r[0]) + "–" + (r[1] >= 1440 ? "24:00" : fmtMins(r[1]));
                    blocks.push('<div class="eng-cal-block is-' + dir + (rangeHeight(r) < 16 ? " is-thin" : "") +
                        '" data-seg="' + idx + '" style="top:' + rangeTop(r).toFixed(2) +
                        'px;height:' + rangeHeight(r).toFixed(2) + 'px" title="' +
                        esc(calDayLabel(day) + " " + label) + '">' + esc(label) + '</div>');
                });
            });
            var cells = [];
            for (var h = 0; h < 24; h++) {
                cells.push('<span class="eng-cal-cell" data-day="' + day + '" data-hour="' + h + '"></span>');
            }
            html.push('<div class="eng-cal-col" data-day="' + day + '">' + cells.join("") + blocks.join("") + '</div>');
        });
        setSafeHTML(body, html.join(""));
        if (scroll) scroll.scrollTop = keepTop;
    }
    function renderSegRows() {
        var host = $("eng-seg-rows");
        if (!host) return;
        host.textContent = "";
        if (!state.modalSegs.length) {
            setSafeHTML(host, '<div class="eng-empty-line">' + esc(E("engineScheduleNoSeg", "还没有时段：在上面的周历里拖选。")) + '</div>');
            return;
        }
        state.modalSegs.forEach(function (seg, idx) {
            var row = document.createElement("div");
            row.className = "eng-seg-row";
            row.setAttribute("data-idx", String(idx));
            setSafeHTML(row, [
                '<label class="eng-seg-field"><span class="eng-seg-lbl">' + esc(E("engineWindowStart", "开始")) + '</span>' +
                '<input class="inp eng-seg-start" type="text" autocomplete="off" placeholder="22:00" value="' + esc(seg.start || "") + '"></label>',
                '<label class="eng-seg-field"><span class="eng-seg-lbl">' + esc(E("engineWindowEnd", "结束")) + '</span>' +
                '<input class="inp eng-seg-end" type="text" autocomplete="off" placeholder="07:00" value="' + esc(seg.end || "") + '"></label>',
                '<label class="eng-seg-field eng-seg-field-days"><span class="eng-seg-lbl">' + esc(E("engineWindowDays", "星期")) + '</span>' +
                '<input class="inp eng-seg-days" type="text" autocomplete="off" placeholder="' +
                esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' + esc(seg.rawDays || "") + '"></label>',
                '<button type="button" class="bs eng-seg-del" title="' + esc(E("engineRemove", "移除")) + '">' + icon("close", 12) + '</button>'
            ].join(""));
            host.appendChild(row);
        });
    }
    function readSegRowsFromDom() {
        var out = [];
        var rows = document.querySelectorAll("#eng-seg-rows .eng-seg-row");
        for (var i = 0; i < rows.length; i++) {
            out.push({
                start: String((rows[i].querySelector(".eng-seg-start") || {}).value || "").trim(),
                end: String((rows[i].querySelector(".eng-seg-end") || {}).value || "").trim(),
                rawDays: String((rows[i].querySelector(".eng-seg-days") || {}).value || "").trim()
            });
        }
        return out;
    }
    function syncSegsFromRows() {
        state.modalSegs = readSegRowsFromDom();
        renderScheduleGrid();
    }
    function mergeDaysInto(a, b) {
        // null = 每天；合并后只要有一边是每天，结果还是每天。
        if (a == null || b == null) return null;
        var out = [];
        a.concat(b).forEach(function (n) { if (out.indexOf(n) < 0) out.push(n); });
        out.sort(function (x, y) { return x - y; });
        return out;
    }
    function addScheduleSeg(start, end, days) {
        var rawDays = Array.isArray(days) && days.length ? days.join(",") : "";
        for (var i = 0; i < state.modalSegs.length; i++) {
            var s = state.modalSegs[i];
            if (s.start === start && s.end === end) {
                var merged = mergeDaysInto(segDaysOf(s), days);
                s.rawDays = merged == null ? "" : merged.join(",");
                return;
            }
        }
        state.modalSegs.push({ start: start, end: end, rawDays: rawDays });
    }
    // 拖选高亮：每次只重画覆盖层，不重建整个周历。
    function paintCalSelection(drag) {
        var body = $("eng-cal-body");
        if (!body) return;
        Array.prototype.forEach.call(body.querySelectorAll(".eng-cal-sel"), function (el) { el.remove(); });
        if (!drag) return;
        var startM = drag.mins0, endM = drag.mins1;
        if (startM === endM) endM = Math.min(1440, startM + CAL_SLOT_MINS);
        var ranges = startM <= endM ? [[startM, endM]] : [[startM, 1440], [0, endM]];
        var dayMin = Math.min(drag.day0, drag.day1), dayMax = Math.max(drag.day0, drag.day1);
        for (var d = dayMin; d <= dayMax; d++) {
            var col = body.querySelector('.eng-cal-col[data-day="' + d + '"]');
            if (!col) continue;
            ranges.forEach(function (r) {
                if (!(r[1] > r[0])) return;
                var sel = document.createElement("div");
                sel.className = "eng-cal-sel";
                sel.style.top = rangeTop(r).toFixed(2) + "px";
                sel.style.height = rangeHeight(r).toFixed(2) + "px";
                col.appendChild(sel);
            });
        }
    }
    function calColFromEvent(e) {
        var t = e && e.target;
        var col = t && t.closest ? t.closest(".eng-cal-col") : null;
        if (col) return col;
        try {
            var el = document.elementFromPoint(e.clientX, e.clientY);
            return el && el.closest ? el.closest(".eng-cal-col") : null;
        } catch (_) { return null; }
    }
    function calMinsFromClientY(col, clientY) {
        var rect = col.getBoundingClientRect();
        var ratio = (Number(clientY) - rect.top) / (rect.height || CAL_H);
        var mins = Math.round((ratio * 1440) / CAL_SLOT_MINS) * CAL_SLOT_MINS;
        return Math.max(0, Math.min(1440, mins));
    }
    function calMinsFromEvent(col, e) {
        if (e && isFinite(Number(e.clientY)) && Number(e.clientY) > 0) {
            return calMinsFromClientY(col, e.clientY);
        }
        // 合成事件没给坐标时，退回格子 / 色块自身的位置（冒烟测试用）。
        var t = e && e.target;
        var cell = t && t.closest ? t.closest(".eng-cal-cell") : null;
        if (cell) return Number(cell.getAttribute("data-hour")) * 60 + 30;
        var block = t && t.closest ? t.closest(".eng-cal-block") : null;
        if (block) {
            var top = parseFloat(block.style.top || "0") || 0;
            return Math.round((top / CAL_H * 1440) / CAL_SLOT_MINS) * CAL_SLOT_MINS;
        }
        return 0;
    }
    function onCalPointerDown(e) {
        if (e.button != null && e.button !== 0) return;
        var col = calColFromEvent(e);
        if (!col || !col.closest("#eng-cal-body")) return;
        e.preventDefault();
        var mins = calMinsFromEvent(col, e);
        var blockEl = e.target && e.target.closest ? e.target.closest(".eng-cal-block") : null;
        state.calDrag = {
            day0: Number(col.getAttribute("data-day")),
            mins0: mins,
            day1: Number(col.getAttribute("data-day")),
            mins1: mins,
            moved: false,
            blockIdx: blockEl ? Number(blockEl.getAttribute("data-seg")) : -1
        };
        paintCalSelection(state.calDrag);
    }
    function onCalPointerMove(e) {
        if (!state.calDrag) return;
        var col = calColFromEvent(e);
        if (!col) return;
        var d = Number(col.getAttribute("data-day"));
        var mins = calMinsFromEvent(col, e);
        if (d !== state.calDrag.day1 || mins !== state.calDrag.mins1) {
            state.calDrag.day1 = d;
            state.calDrag.mins1 = mins;
            state.calDrag.moved = true;
            paintCalSelection(state.calDrag);
        }
    }
    function onCalPointerUp() {
        if (!state.calDrag) return;
        var drag = state.calDrag;
        state.calDrag = null;
        paintCalSelection(null);
        if (!drag.moved) {
            // 单击已有色块 = 删除（要 toast；不弹二次确认）。
            if (drag.blockIdx >= 0 && state.modalSegs[drag.blockIdx]) {
                state.modalSegs.splice(drag.blockIdx, 1);
                renderSegRows();
                renderScheduleGrid();
                refreshRulePreview();
                try { toast(E("engineSegDeleted", "时段已删除"), "ok"); } catch (_) {}
            }
            return;
        }
        var startM = drag.mins0, endM = drag.mins1;
        if (startM === endM) endM = Math.min(1440, startM + CAL_SLOT_MINS);
        var dayMin = Math.min(drag.day0, drag.day1), dayMax = Math.max(drag.day0, drag.day1);
        var days = [];
        for (var d = dayMin; d <= dayMax; d++) days.push(d);
        if (days.length === 7) days = null;
        var ranges = startM <= endM ? [[startM, endM]] : [[startM, 1440], [0, endM]];
        ranges.forEach(function (r) {
            if (!(r[1] > r[0])) return;
            addScheduleSeg(fmtMins(r[0]), r[1] >= 1440 ? "00:00" : fmtMins(r[1]), days);
        });
        renderSegRows();
        renderScheduleGrid();
        refreshRulePreview();
        try { toast(E("engineSegAdded", "已添加时段"), "ok"); } catch (_) {}
    }
    // ── 第 2 段：拦截对象 / 白名单列表编辑器 ──────────────────────────
    function targetKindLabel(kind) {
        if (kind === "url") return E("engineTargetKindUrl", "URL");
        if (kind === "file") return E("engineTargetKindFile", "文件");
        return E("engineTargetKindSite", "网站");
    }
    function targetKindClass(kind) {
        return kind === "url" ? "eng-kind-url" : kind === "file" ? "eng-kind-file" : "eng-kind-site";
    }
    function targetAvatarText(t) {
        var v = String((t && t.value) || "");
        if (t && t.kind === "file") {
            var fm = /[a-zA-Z]/.exec(v);
            return fm ? fm[0].toUpperCase() : "F";
        }
        var m = /[a-z0-9]/i.exec(v.replace(/^[\s*._-]+/, ""));
        return m ? m[0].toUpperCase() : "?";
    }
    function targetDisplayValue(t) {
        if (t && t.kind === "file" && String(t.value) === "*") {
            return E("engineTargetLocalFile", "本地文件 · file:// / 盘符路径");
        }
        return String((t && t.value) || "");
    }
    // 输入解析：文件优先，其次以 / 开头或 host/path 形态 → url，其余当网站。
    function parseTargetLine(raw) {
        var v = String(raw == null ? "" : raw).trim();
        if (!v) return null;
        if (/^file:\/\//i.test(v) || /^[a-zA-Z]:[\\/]/.test(v) || /^\\\\/.test(v)) {
            return { kind: "file", value: v };
        }
        if (/^https?:\/\//i.test(v)) {
            try {
                var u = new URL(v);
                var path = (u.pathname || "/") + (u.search || "");
                if ((!u.pathname || u.pathname === "/") && !u.search) {
                    return { kind: "domain", value: u.hostname };
                }
                return { kind: "url", value: path };
            } catch (_) {
                return { kind: "domain", value: v };
            }
        }
        if (v.charAt(0) === "/") return { kind: "url", value: v };
        // host/path 形态（youtube.com/shorts）：按 URL 前缀匹配。
        if (v.indexOf("/") > 0 && !/\s/.test(v)) return { kind: "url", value: v };
        return { kind: "domain", value: v };
    }
    function renderTargetLists() {
        renderTargetList("block");
        renderTargetList("allow");
    }
    function renderTargetList(group) {
        var host = $(group === "allow" ? "eng-targets-allow" : "eng-targets-block");
        if (!host) return;
        var arr = (state.modalTargets && state.modalTargets[group]) || [];
        var countEl = $(group === "allow" ? "eng-targets-allow-count" : "eng-targets-block-count");
        if (countEl) countEl.textContent = String(arr.length);
        host.textContent = "";
        if (!arr.length) {
            setSafeHTML(host, '<div class="eng-target-empty">' + esc(group === "allow"
                ? E("engineTargetsAllowEmpty", "没有例外对象：所有对象都按这条规则处理")
                : E("engineTargetsBlockEmpty", "还没有拦截对象")) + '</div>');
            return;
        }
        arr.forEach(function (t, idx) {
            var row = document.createElement("div");
            row.className = "eng-target-row";
            row.setAttribute("data-kind", t.kind);
            row.setAttribute("data-idx", String(idx));
            var badge = group === "allow" ? E("engineTargetsAllowBadge", "例外") : targetKindLabel(t.kind);
            setSafeHTML(row, [
                '<span class="eng-target-avatar ' + targetKindClass(t.kind) + '">' + esc(targetAvatarText(t)) + '</span>',
                '<span class="eng-target-value" title="' + esc(t.value) + '">' + esc(targetDisplayValue(t)) + '</span>',
                '<span class="eng-target-badge ' + targetKindClass(t.kind) + '">' + esc(badge) + '</span>',
                '<button type="button" class="eng-target-del" title="' + esc(E("engineRemove", "移除")) + '" aria-label="' +
                esc(E("engineRemove", "移除")) + '">×</button>'
            ].join(""));
            host.appendChild(row);
        });
    }
    function syncTargetHiddenFields() {
        function put(id, val) { var el = $(id); if (el) el.value = val; }
        var block = (state.modalTargets && state.modalTargets.block) || [];
        var allow = (state.modalTargets && state.modalTargets.allow) || [];
        put("eng-f-domains", block.filter(function (t) { return t.kind === "domain"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-files", block.filter(function (t) { return t.kind === "file"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-urls", block.filter(function (t) { return t.kind === "url"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-exceptions", allow.map(function (t) { return t.value; }).join("\n"));
    }
    function addTargetEntry(group) {
        var input = $(group === "allow" ? "eng-target-allow-input" : "eng-target-block-input");
        if (!input) return;
        var entry = parseTargetLine(input.value);
        if (!entry) return;
        var arr = state.modalTargets[group];
        var dup = arr.some(function (t) {
            return t.kind === entry.kind && String(t.value).toLowerCase() === String(entry.value).toLowerCase();
        });
        if (dup) {
            input.value = "";
            try { toast(E("engineTargetExists", "这个对象已经在列表里"), "err"); } catch (_) {}
            return;
        }
        arr.push(entry);
        input.value = "";
        renderTargetLists();
        syncTargetHiddenFields();
        refreshRulePreview();
    }
    function removeTargetEntry(group, idx) {
        var arr = state.modalTargets && state.modalTargets[group];
        if (!arr || !arr[idx]) return;
        arr.splice(idx, 1);
        renderTargetLists();
        syncTargetHiddenFields();
        refreshRulePreview();
    }

    // ── 可视化单选卡片的选中态 ─────────────────────────────────────────
    function syncTypeTileUI() {
        var hidden = $("eng-f-lock-type");
        var cur = hidden ? String(hidden.value || "") : "";
        Array.prototype.forEach.call(document.querySelectorAll("#eng-lock-type-tiles .eng-type-tile"), function (tile) {
            var t = tile.getAttribute("data-lock-type") || "";
            var on = t === cur;
            tile.classList.toggle("is-active", on);
            tile.setAttribute("aria-checked", on ? "true" : "false");
        });
        // 旧规则临时卡：只有还在旧类型（cur === ""）时才显示；改选新类型后隐藏。
        var legacyTile = document.querySelector("#eng-lock-type-tiles .eng-type-tile-legacy");
        if (legacyTile) {
            var hasLegacy = state.modalExisting && !lockTypeOf(state.modalExisting);
            legacyTile.style.display = (hasLegacy && cur === "") ? "" : "none";
        }
    }
    function syncDirectionCards() {
        Array.prototype.forEach.call(document.querySelectorAll(".eng-dir-card"), function (card) {
            var input = card.querySelector('input[name="eng-sched-direction"]');
            card.classList.toggle("is-active", !!(input && input.checked));
        });
    }
    function syncScopePills() {
        var hidden = $("eng-f-countdown-scope");
        var cur = hidden ? String(hidden.value || "block") : "block";
        Array.prototype.forEach.call(document.querySelectorAll("#eng-countdown-scope-pills .eng-pill"), function (btn) {
            var on = btn.getAttribute("data-scope") === cur;
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-checked", on ? "true" : "false");
        });
    }
    function syncOverrideCards() {
        Array.prototype.forEach.call(document.querySelectorAll("#eng-sec-override .eng-ov-card"), function (card) {
            var input = card.querySelector('input[name="eng-override-mode"]');
            card.classList.toggle("is-active", !!(input && input.checked));
        });
    }

    function toggleTimedFields() {
        var box = $("eng-f-timed-scheduled");
        var host = $("eng-timed-fields");
        if (host) host.style.display = box && box.checked ? "" : "none";
    }

    // ── 类型面板：切换时保存 / 恢复每类表单值 ───────────────────────────
    function currentLockType() {
        var el = $("eng-f-lock-type");
        if (!el) return state.modalLockType || "SCHEDULE";
        var v = String(el.value || "");
        if (v === "") return "";
        return LOCK_TYPES.indexOf(v) >= 0 ? v : "SCHEDULE";
    }
    function captureTypePanel(t) {
        if (!t || !state.modalTypeCfg[t]) return;
        var cfg = state.modalTypeCfg[t];
        if (t === "POMODORO") {
            cfg.periodMins = clampInt(formValue("eng-f-pomo-period"), 5, 1440, 30);
            cfg.allowMins = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
            cfg.startAt = formValue("eng-f-pomo-start") || "00:00";
        } else if (t === "GATE") {
            cfg.seconds = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
            cfg.incrementSeconds = clampInt(formValue("eng-f-gate-inc"), 0, 600, 0);
            cfg.showDigits = formChecked("eng-f-gate-digits");
            cfg.reopen = currentGateReopen();
        } else if (t === "SCHEDULE") {
            state.modalScheduleDirection = currentScheduleDirection();
            state.modalSegs = readSegRowsFromDom();
        } else if (t === "TIMED") {
            cfg.scheduled = formChecked("eng-f-timed-scheduled");
            cfg.startAt = formValue("eng-f-timed-start") || "22:00";
            cfg.durationMins = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
            var d = null;
            try { d = parseDays(formValue("eng-f-timed-days")); } catch (_) { d = null; }
            cfg.days = d === undefined ? null : d;
        } else if (t === "LIMIT") {
            cfg.dailyMins = clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60);
        } else if (t === "CONTENT") {
            cfg.keywords = String(formValue("eng-f-content-keywords") || "")
                .split(/[\s,;，、]+/)
                .map(function (k) { return k.trim().toLowerCase(); })
                .filter(function (k) { return k.length >= 2; });
            cfg.scrollEnabled = formChecked("eng-f-content-scroll");
            cfg.screens = clampInt(formValue("eng-f-content-screens"), 1, 50, 3);
            cfg.dailyScreens = clampInt(formValue("eng-f-content-daily"), 0, 10000, contentDefaultDaily(cfg.screens));
            cfg.dailyLoads = clampInt(formValue("eng-f-content-loads"), 0, 10000, 0);
        }
    }
    function setFieldValue(id, v) {
        var el = $(id);
        if (el) el.value = v == null ? "" : String(v);
    }
    function applyTypePanel(t) {
        var cfg = state.modalTypeCfg[t] || {};
        if (t === "POMODORO") {
            setFieldValue("eng-f-pomo-period", clampInt(cfg.periodMins, 5, 1440, 30));
            setFieldValue("eng-f-pomo-allow", clampInt(cfg.allowMins, 1, 1439, 5));
            setFieldValue("eng-f-pomo-start", cfg.startAt || "00:00");
        } else if (t === "GATE") {
            setFieldValue("eng-f-gate-seconds", clampInt(cfg.seconds, 1, 3600, 10));
            setFieldValue("eng-f-gate-inc", clampInt(cfg.incrementSeconds, 0, 600, 0));
            var digits = $("eng-f-gate-digits");
            if (digits) digits.checked = cfg.showDigits !== false;
            var gReopen = gateReopenOf(cfg.reopen);
            ["stay", "every", "once"].forEach(function (mode) {
                var radio = $("eng-gate-reopen-" + mode);
                if (radio) radio.checked = mode === gReopen;
            });
        } else if (t === "SCHEDULE") {
            state.modalScheduleDirection = cfg.direction === "allow" ? "allow" : "lock";
            var lockRadio = $("eng-sched-lock"), allowRadio = $("eng-sched-allow");
            if (lockRadio) lockRadio.checked = state.modalScheduleDirection !== "allow";
            if (allowRadio) allowRadio.checked = state.modalScheduleDirection === "allow";
            renderScheduleGrid();
            renderSegRows();
        } else if (t === "TIMED") {
            var box = $("eng-f-timed-scheduled");
            if (box) box.checked = cfg.scheduled !== false;
            setFieldValue("eng-f-timed-start", cfg.startAt || "22:00");
            setFieldValue("eng-f-timed-duration", clampInt(cfg.durationMins, 1, 1440, 60));
            setFieldValue("eng-f-timed-days", Array.isArray(cfg.days) && cfg.days.length ? cfg.days.join(",") : "");
            toggleTimedFields();
        } else if (t === "LIMIT") {
            setFieldValue("eng-f-limit-mins", clampInt(cfg.dailyMins, 1, 1440, 60));
        } else if (t === "CONTENT") {
            var kwEl = $("eng-f-content-keywords");
            if (kwEl) kwEl.value = Array.isArray(cfg.keywords) ? cfg.keywords.join(", ") : "";
            var scEl = $("eng-f-content-scroll");
            if (scEl) scEl.checked = cfg.scrollEnabled === true;
            setFieldValue("eng-f-content-screens", clampInt(cfg.screens, 1, 50, 3));
            var contentDailyEl = $("eng-f-content-daily");
            var contentScreensNow = clampInt(cfg.screens, 1, 50, 3);
            setFieldValue("eng-f-content-daily", clampInt(cfg.dailyScreens, 0, 10000, contentDefaultDaily(contentScreensNow)));
            setFieldValue("eng-f-content-loads", clampInt(cfg.dailyLoads, 0, 10000, 0));
            if (contentDailyEl) contentDailyEl.dataset.lastAuto = String(contentDefaultDaily(contentScreensNow));
        }
    }
    function syncTypeUI(inner) {
        var t = currentLockType();
        var panels = {
            "": "eng-legacy-panel",
            POMODORO: "eng-panel-pomodoro",
            GATE: "eng-panel-gate",
            SCHEDULE: "eng-panel-schedule",
            TIMED: "eng-panel-timed",
            LIMIT: "eng-panel-limit",
            CONTENT: "eng-panel-content"
        };
        Object.keys(panels).forEach(function (k) {
            var el = $(panels[k]);
            if (el) el.style.display = k === t ? "flex" : "none";
        });
        // GATE 等够时间就放行：整段隐藏第 4（解锁）/ 第 5（突破）。
        // CONTENT 不拦页面：时间 / 解锁 / 突破都没有意义，整段隐藏。
        var isGate = t === "GATE";
        var isContent = t === "CONTENT";
        var secTime = $("eng-sec-time");
        if (secTime) secTime.style.display = isContent ? "none" : "";
        var secUnlock = $("eng-sec-unlock");
        if (secUnlock) secUnlock.style.display = (isGate || isContent) ? "none" : "";
        var secOverride = $("eng-sec-override");
        if (secOverride) secOverride.style.display = (isGate || isContent) ? "none" : "";
        var hint = $("eng-lock-type-hint");
        if (hint) hint.textContent = lockTypeDesc(t);
        if (t === "") syncTimeModelUI(inner);
        if (t === "TIMED") toggleTimedFields();
        syncTypeTileUI();
        syncDirectionCards();
        syncScopePills();
        if (inner && inner.dataset) inner.dataset.lockType = t;
    }

    function syncTimeModelUI(inner) {
        var model = ($("eng-f-time-model") || {}).value || "BLACKLIST";
        var wrap = $("eng-window-section");
        var periodic = $("eng-periodic-section");
        if (wrap) wrap.style.display = model === "PERIODIC" ? "none" : "block";
        if (periodic) periodic.style.display = model === "PERIODIC" ? "block" : "none";
        var defField = $("eng-field-default-state");
        if (defField) defField.style.display = (model === "PERIODIC" || model === "WHITELIST") ? "none" : "";
        var hint = $("eng-time-hint");
        if (hint) {
            hint.textContent = model === "WHITELIST"
                ? E("engineTimeHintWhitelist", "只在下面的时段放行；其余时间始终拦截。")
                : model === "PERIODIC"
                    ? E("engineTimeHintPeriodic", "按专注 / 休息轮换：专注时段拦截，长休息放行。")
                    : E("engineTimeHintBlacklist", "只在下面的时段拦截；其余时间放行。");
        }
        var def = $("eng-f-default-state");
        var prevModel = inner && inner.dataset ? inner.dataset.timeModel : "";
        if (def) {
            if (model === "WHITELIST") {
                // 进入白名单前记住原来的默认状态，切回黑名单时还原；
                // 否则「切一下模型再保存」会把黑名单规则悄悄变成全天拦截。
                if (inner && inner.dataset && prevModel && prevModel !== "WHITELIST") {
                    inner.dataset.prevDefaultState = def.value;
                }
                def.value = "BLOCK";
                def.disabled = true;
            } else {
                def.disabled = false;
                if (prevModel === "WHITELIST" && inner && inner.dataset) {
                    def.value = inner.dataset.prevDefaultState || "ALLOW";
                }
            }
        }
        if (inner && inner.dataset) inner.dataset.timeModel = model;
    }
    function syncOverrideUI(inner) {
        var mode = selectedOverrideMode();
        var reasonField = $("eng-field-reason-min");
        if (reasonField) reasonField.style.display = mode === "reason" ? "" : "none";
        var hint = $("eng-override-hint");
        if (hint) {
            hint.textContent = mode === "locked"
                ? E("engineOverrideHintLocked", "拦截页不显示突破按钮；改 / 删 / 关这条规则都要密码。")
                : mode === "reason"
                    ? E("engineOverrideHintReason", "拦截页要写够原因才放行；修改规则不需要密码。")
                    : E("engineOverrideHintOpen", "拦截页点「突破限制」直接打开；修改规则不需要密码。");
            hint.style.color = mode === "locked" ? "var(--red)" : "";
        }
        syncOverrideCards();
        if (inner && inner.dataset) inner.dataset.overrideMode = mode;
    }

    function formValue(id) {
        var el = $(id);
        return el ? String(el.value || "") : "";
    }
    function formChecked(id) {
        var el = $(id);
        return !!(el && el.checked);
    }
    function previewWindowRows() {
        var out = [];
        var rows = document.querySelectorAll("#eng-window-rows .eng-window-row");
        for (var i = 0; i < rows.length; i++) {
            out.push({
                start: String((rows[i].querySelector(".eng-win-start") || {}).value || ""),
                end: String((rows[i].querySelector(".eng-win-end") || {}).value || ""),
                rawDays: String((rows[i].querySelector(".eng-win-days") || {}).value || "").trim()
            });
        }
        return out;
    }
    function previewTimeText() {
        var lockType = currentLockType();
        if (lockType === "POMODORO") {
            return ET("engineTypeSummaryPomodoro", "每 {0} 分钟可用 {1} 分钟（起点 {2}）", [
                formValue("eng-f-pomo-period") || "30",
                formValue("eng-f-pomo-allow") || "5",
                formValue("eng-f-pomo-start") || "00:00"
            ]);
        }
        if (lockType === "GATE") {
            var gBase = formValue("eng-f-gate-seconds") || "10";
            var gInc = Number(formValue("eng-f-gate-inc")) || 0;
            var gText = gInc > 0
                ? ET("engineTypeSummaryGateInc", "每次打开等 {0} 秒（每次 +{1} 秒）", [gBase, gInc])
                : ET("engineTypeSummaryGate", "每次打开等 {0} 秒", [gBase]);
            var gPreviewMode = currentGateReopen();
            if (gPreviewMode !== "every") gText += wrapParen(gateReopenShort(gPreviewMode));
            if (!formChecked("eng-f-gate-digits")) gText += wrapParen(E("engineGateNoDigits", "不显示数字"));
            return gText;
        }
        if (lockType === "SCHEDULE") {
            var segs2 = readSegRowsFromDom();
            return ET("engineTypeSummarySchedule", "周历 {0} 段，{1}选中时段", [
                segs2.length,
                currentScheduleDirection() === "allow"
                    ? E("engineScheduleAllowShort", "只放行") : E("engineScheduleLockShort", "锁定")
            ]);
        }
        if (lockType === "TIMED") {
            if (!formChecked("eng-f-timed-scheduled")) {
                return ET("engineTypeSummaryTimedManual", "手动「立即锁定」{0} 分钟",
                    [formValue("eng-f-timed-duration") || "60"]);
            }
            return ET("engineTypeSummaryTimed", "每天 {0} 锁 {1} 分钟（可立即锁定）", [
                formValue("eng-f-timed-start") || "22:00",
                formValue("eng-f-timed-duration") || "60"
            ]);
        }
        if (lockType === "LIMIT") {
            return ET("engineTypeSummaryLimit", "每天可用 {0} 分钟，超出锁到次日",
                [formValue("eng-f-limit-mins") || "60"]);
        }
        var model = formValue("eng-f-time-model") || "BLACKLIST";
        if (model === "PERIODIC") {
            var focus = formValue("eng-f-focus") || "25";
            var brk = formValue("eng-f-short") || "5";
            var text = ET("engineAnatomyPeriodic", "专注 {0} 分 → 休息 {1} 分", [focus, brk]);
            if (Number(formValue("eng-f-long")) > 0 && Number(formValue("eng-f-long-every")) > 0) {
                text += ET("engineAnatomyPeriodicLong", "；每 {0} 轮长休息 {1} 分",
                    [formValue("eng-f-long-every"), formValue("eng-f-long")]);
            }
            return text;
        }
        var segs = previewWindowRows();
        var white = model === "WHITELIST";
        var restBlock = white || formValue("eng-f-default-state") === "BLOCK";
        if (!segs.length) {
            return restBlock ? E("engineAnatomyAllBlock", "全天拦截")
                : E("engineAnatomyNoBlock", "不拦截");
        }
        var text = "";
        if (segs.length === 1) {
            var parsed = parseDays(segs[0].rawDays);
            var dtxt = parsed === null ? E("engineEveryDay", "每天")
                : parsed === undefined ? segs[0].rawDays : daysText(parsed);
            text = dtxt + " " + (segs[0].start || "22:00") + "–" + (segs[0].end || "07:00");
        } else {
            text = ET("engineAnatomySegs", "{0} 个时段", [segs.length]);
        }
        text += " " + (white ? E("engineAnatomyAllow", "放行") : E("engineAnatomyBlock", "拦截"));
        text += restBlock ? E("engineAnatomyOtherBlock", "；其余时间拦截") : E("engineAnatomyOtherAllow", "；其余时间放行");
        return text;
    }
    function syncActionFields() {
        var scopeField = $("eng-field-countdown-scope");
        if (scopeField) scopeField.style.display = Number(formValue("eng-f-countdown")) > 0 ? "" : "none";
    }
    function setTextContent(id, text) {
        var el = $(id);
        if (el) el.textContent = text || "";
    }
    // 每类面板顶部的一句白话说明（随输入里的数字实时更新）。
    function refreshTypeLeads() {
        var pomoAllow = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
        var gateSecs = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
        var timedMins = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
        var limitMins = clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60);
        setTextContent("eng-lead-pomodoro", ET("engineLeadPomodoro",
            "周期内先放行 {0} 分钟，剩下时间拦截，循环", [pomoAllow]));
        setTextContent("eng-lead-gate", ET("engineLeadGate",
            "每次打开先等 {0} 秒，等够出现「继续」", [gateSecs]));
        setTextContent("eng-lead-schedule", E("engineLeadSchedule",
            "周历里选中的时段按方向拦截或放行"));
        setTextContent("eng-lead-timed", ET("engineLeadTimed",
            "每天固定时刻自动锁 {0} 分钟，也可以在规则卡上点「立即锁定」马上锁", [timedMins]));
        setTextContent("eng-lead-limit", ET("engineLeadLimit",
            "每天累计用满 {0} 分钟后锁到次日 00:00", [limitMins]));
        setTextContent("eng-timed-hint", ET("engineTimedManualHint",
            "不勾也能在规则卡上点「立即锁定」马上锁 {0} 分钟", [timedMins]));
    }
    function refreshRulePreview() {
        var host = $("eng-live-rows");
        if (!host) return;
        syncActionFields();
        refreshTypeLeads();
        var targets = [];
        lines($("eng-f-domains")).forEach(function (v) {
            targets.push(v === "*.*" ? v + wrapParen(E("engineAllWeb", "全网")) : v);
        });
        lines($("eng-f-files")).forEach(function (v) { targets.push("file:" + v); });
        lines($("eng-f-urls")).forEach(function (v) { targets.push(v); });
        var exCount = lines($("eng-f-exceptions")).length;
        var targetText = targets.length
            ? (targets.length > 3 ? joinList(targets.slice(0, 3)) + " " + ET("engineMoreTargets", "等 {0} 个", [targets.length])
                : joinList(targets))
            : E("engineAnatomyNoTarget", "未设置对象");
        if (exCount) targetText += wrapParen(ET("enginePreviewAllowCount", "例外 {0} 个", [exCount]));
        var mode = selectedOverrideMode();
        var modeMin = clampInt(formValue("eng-f-reason-min"), 0, 500, 0);
        var strength = mode === "locked" ? E("engineAnatomyLocked", "不可突破 · 关闭需密码")
            : mode === "reason" ? E("engineAnatomyReasonMode", "需原因 · 关闭不要密码")
                : E("engineAnatomyOpen", "可突破 · 关闭不要密码");
        var overrideText = mode === "locked" ? E("engineOverrideLocked", "不可突破")
            : mode === "reason"
                ? (modeMin > 0 ? ET("engineAnatomyReason", "需写原因 ≥{0} 字", [modeMin]) : E("engineAnatomyReasonAny", "需写原因"))
                : E("engineOverrideOpen", "可突破");
        if (currentLockType() === "GATE") {
            strength = E("engineGateStrength", "闸门：等够时间自动放行");
            overrideText = E("engineGateNoOverride", "闸门页面不显示突破");
        }
        var actions = [];
        var cd = Number(formValue("eng-f-countdown"));
        if (cd > 0) {
            var scope = formValue("eng-f-countdown-scope");
            var scopeText = scope === "allow" ? E("engineCountdownScopeAllow", "放行前")
                : scope === "both" ? E("engineCountdownScopeBoth", "两者")
                    : E("engineCountdownScopeBlock", "拦截时");
            actions.push(ET("engineAnatomyCountdown", "倒计时 {0} 秒", [cd]) + wrapParen(scopeText));
        }
        var actionText = actions.length ? actions.join(" · ") : E("engineAnatomyDirect", "直接拦截");
        var unlockText = E("engineUnlockNone", "无提前解锁");
        if (formChecked("eng-f-unlock-enabled")) {
            var methods = [];
            var cbs = document.querySelectorAll(".eng-method-cb");
            for (var i = 0; i < cbs.length; i++) {
                if (cbs[i].checked) methods.push(testMethodLabel(cbs[i].value));
            }
            unlockText = (methods.join(" / ") || E("engineMethodPassword", "密码")) +
                " · " + ET("engineDailyLimitShort", "每日 {0} 次", [formValue("eng-f-daily-limit") || "1"]);
        }
        var rows = [
            [E("engineLayerTarget", "对象"), targetText],
            [E("engineLayerTime", "时间"), previewTimeText()],
            [E("engineLayerStrength", "强度"), strength],
            [E("engineLayerAction", "动作"), actionText],
            [E("engineLayerUnlock", "解锁"), unlockText],
            [E("engineLayerOverride", "突破"), overrideText]
        ];
        setSafeHTML(host, rows.map(function (r) {
            return '<span class="eng-live-k">' + esc(r[0]) + '</span>' +
                '<span class="eng-live-v">' + esc(r[1]) + '</span>';
        }).join(""));
    }

    // 「开放提前解锁」未勾选时，密码 / 模拟缴费 / 限时豁免三个勾选框禁用；
    // 只是视觉 + disabled，不改变已勾选状态（重新勾上父项还能恢复）。
    function syncUnlockAvailability() {
        var on = !!($("eng-f-unlock-enabled") && $("eng-f-unlock-enabled").checked);
        Array.prototype.forEach.call(document.querySelectorAll(".eng-method-cb"), function (cb) {
            cb.disabled = !on;
            var label = cb.closest ? cb.closest(".eng-check") : null;
            if (label) label.classList.toggle("is-disabled", !on);
        });
        // 子字段（次数 / 冷却 / 豁免 / 密码）也只在开放解锁时可编辑，
        // 否则界面看起来能填、实际保存时被忽略。
        ["eng-f-daily-limit", "eng-f-cooldown", "eng-f-exemption", "eng-f-password"].forEach(function (id) {
            var el = $(id);
            if (!el) return;
            el.disabled = !on;
            var field = el.closest ? el.closest(".eng-field") : null;
            if (field) field.classList.toggle("is-disabled", !on);
        });
    }
    function formError(text) {
        var el = $("eng-form-error");
        if (!el) { showError(text); return; }
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
        try { toast(text, "err"); } catch (_) {}
    }
    function setFormBusy(busy) {
        var btn = $("eng-form-save");
        if (!btn) return;
        btn.disabled = !!busy;
        btn.textContent = busy ? E("engineSaving", "保存中…") : E("engineSave", "保存");
    }

    function bindRuleForm(inner) {
        var cancel = $("eng-form-cancel");
        if (cancel) cancel.addEventListener("click", closeRuleModal);
        var x = inner.querySelector(".eng-modal-x");
        if (x) x.addEventListener("click", closeRuleModal);
        inner.addEventListener("input", function (e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains("eng-num")) return;
            // 只允许整数：输入 7.5 时截断成 7，不把点号吃掉拼成 75。
            var clean = String(t.value || "").split(".")[0].replace(/[^\d]/g, "");
            if (clean !== t.value) t.value = clean;
        });
        inner.addEventListener("blur", function (e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains("eng-num")) return;
            if (t.value === "") return;
            var n = parseInt(t.value, 10);
            var lo = parseInt(t.getAttribute("data-min"), 10);
            var hi = parseInt(t.getAttribute("data-max"), 10);
            if (isNaN(n)) n = isNaN(lo) ? 0 : lo;
            if (!isNaN(lo) && n < lo) n = lo;
            if (!isNaN(hi) && n > hi) n = hi;
            t.value = String(n);
            refreshRulePreview();
        }, true);
        var add = $("eng-add-window");
        if (add) {
            add.addEventListener("click", function () {
                var host = $("eng-window-rows");
                if (host) host.appendChild(createWindowRow(null));
                refreshRulePreview();
            });
        }
        var model = $("eng-f-time-model");
        if (model) model.addEventListener("change", function () { syncTimeModelUI(inner); refreshRulePreview(); });
        // 锁定类型下拉：旧规则改选新类型时先确认「会清掉旧时段 / 周期设置」。
        var typeSel = $("eng-f-lock-type");
        if (typeSel) {
            typeSel.dataset.prevType = state.modalLockType;
            typeSel.addEventListener("change", async function () {
                var prev = typeSel.dataset.prevType != null ? typeSel.dataset.prevType : "";
                var next = currentLockType();
                if (prev === "" && next !== "") {
                    typeSel.value = "";
                    syncTypeUI(inner);
                    refreshRulePreview();
                    var ok = false;
                    try {
                        ok = await showConfirm(
                            E("engineTypeSwitchTitle", "切换锁定类型"),
                            E("engineTypeSwitchMsg", "切换类型会清除旧的时段 / 周期设置，确定继续？"),
                            { isDestructive: true, confirmText: E("engineTypeSwitchBtn", "切换类型") }
                        );
                    } catch (_) { ok = false; }
                    if (!ok) return;
                    typeSel.value = next;
                }
                captureTypePanel(prev);
                typeSel.dataset.prevType = next;
                applyTypePanel(next);
                syncTypeUI(inner);
                syncUnlockAvailability();
                refreshRulePreview();
            });
        }
        // 锁定类型卡片：写回 hidden input，复用原来的 change 流程（含旧规则确认）。
        Array.prototype.forEach.call(inner.querySelectorAll("#eng-lock-type-tiles .eng-type-tile"), function (tile) {
            tile.addEventListener("click", function () {
                var hidden = $("eng-f-lock-type");
                var val = tile.getAttribute("data-lock-type") || "";
                if (!hidden || hidden.value === val) return;
                hidden.value = val;
                hidden.dispatchEvent(new Event("change"));
            });
        });
        // 计划锁定：方向 / 周历 / 段列表
        Array.prototype.forEach.call(inner.querySelectorAll('input[name="eng-sched-direction"]'), function (radio) {
            radio.addEventListener("change", function () {
                state.modalScheduleDirection = currentScheduleDirection();
                syncDirectionCards();
                renderScheduleGrid();
                refreshRulePreview();
            });
        });
        var calBody = $("eng-cal-body");
        if (calBody) calBody.addEventListener("mousedown", onCalPointerDown);
        var addSeg = $("eng-add-seg");
        if (addSeg) {
            addSeg.addEventListener("click", function () {
                state.modalSegs.push({ start: "22:00", end: "07:00", rawDays: "" });
                renderSegRows();
                renderScheduleGrid();
                refreshRulePreview();
            });
        }
        var segRows = $("eng-seg-rows");
        if (segRows) {
            segRows.addEventListener("change", function (e) {
                if (e.target && e.target.closest && e.target.closest(".eng-seg-row")) syncSegsFromRows();
            });
            segRows.addEventListener("click", function (e) {
                var btn = e.target && e.target.closest ? e.target.closest(".eng-seg-del") : null;
                if (!btn) return;
                var row = btn.closest(".eng-seg-row");
                if (row) {
                    row.remove();
                    syncSegsFromRows();
                    refreshRulePreview();
                }
            });
        }
        var unlockBox = $("eng-f-unlock-enabled");
        if (unlockBox) unlockBox.addEventListener("change", function () { syncUnlockAvailability(); refreshRulePreview(); });
        syncUnlockAvailability();
        var timedBox = $("eng-f-timed-scheduled");
        if (timedBox) timedBox.addEventListener("change", function () { toggleTimedFields(); refreshRulePreview(); });
        // 内容屏蔽：改「每次屏数」时，若「每天总量」还是自动值（5×），自动跟着改。
        var contentScreensInput = $("eng-f-content-screens");
        if (contentScreensInput) {
            contentScreensInput.addEventListener("input", function () {
                var sc = clampInt(contentScreensInput.value, 1, 50, 3);
                var auto = String(contentDefaultDaily(sc));
                var dailyEl = $("eng-f-content-daily");
                if (dailyEl && (!dailyEl.value || dailyEl.value === dailyEl.dataset.lastAuto)) {
                    dailyEl.value = auto;
                    dailyEl.dataset.lastAuto = auto;
                    dailyEl.dispatchEvent(new Event("input", { bubbles: true }));
                } else if (dailyEl) {
                    dailyEl.dataset.lastAuto = auto;
                }
            });
        }
        // 内容屏蔽：清零「按站按天」的滚动用量（全局一张表，和具体规则无关）。
        var clearFriction = $("eng-clear-friction");
        if (clearFriction) clearFriction.addEventListener("click", async function () {
            try {
                await sLocal({ contentFrictionUsage: {} });
                toast(E("engineContentCleared", "今日统计已清零"), "ok");
            } catch (_) {}
        });
        // 第 2 段：两组对象列表（添加按钮 / 回车 / 删除）。列表在 #eng-targets-* 里动态渲染。
        function wireTargetGroup(group, inputId, addId, listId) {
            var input = $(inputId), addBtn = $(addId), list = $(listId);
            if (addBtn) addBtn.addEventListener("click", function () { addTargetEntry(group); });
            if (input) {
                input.addEventListener("keydown", function (e) {
                    if (e.key === "Enter") { e.preventDefault(); addTargetEntry(group); }
                });
            }
            if (list) {
                list.addEventListener("click", function (e) {
                    var btn = e.target && e.target.closest ? e.target.closest(".eng-target-del") : null;
                    if (!btn) return;
                    var row = btn.closest(".eng-target-row");
                    if (!row) return;
                    removeTargetEntry(group, Number(row.getAttribute("data-idx")));
                });
            }
        }
        wireTargetGroup("block", "eng-target-block-input", "eng-target-block-add", "eng-targets-block");
        wireTargetGroup("allow", "eng-target-allow-input", "eng-target-allow-add", "eng-targets-allow");
        // 倒计时时机：3 个 pill。
        Array.prototype.forEach.call(inner.querySelectorAll("#eng-countdown-scope-pills .eng-pill"), function (btn) {
            btn.addEventListener("click", function () {
                var hidden = $("eng-f-countdown-scope");
                if (hidden) hidden.value = btn.getAttribute("data-scope") || "block";
                syncScopePills();
                refreshRulePreview();
            });
        });
        Array.prototype.forEach.call(inner.querySelectorAll('input[name="eng-override-mode"]'), function (radio) {
            radio.addEventListener("change", function () { syncOverrideUI(inner); refreshRulePreview(); });
        });
        var save = $("eng-form-save");
        if (save) save.addEventListener("click", function () { submitRuleForm(); });
        inner.addEventListener("input", refreshRulePreview);
        inner.addEventListener("change", refreshRulePreview);
    }

    function lines(el) {
        if (!el) return [];
        return String(el.value || "").split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    // 返回 null = 每天；数组 = 指定星期；undefined = 格式错误
    function parseDays(text) {
        var s = String(text == null ? "" : text).trim();
        if (!s) return null;
        var parts = s.split(/[,，\s]+/);
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i];
            if (!p) continue;
            if (!/^[1-7]$/.test(p)) return undefined;
            var n = Number(p);
            if (out.indexOf(n) < 0) out.push(n);
        }
        out.sort(function (a, b) { return a - b; });
        return out.length ? out : null;
    }
    function normHhmm(v, dflt) {
        try {
            var m = window.hhmmToMins ? window.hhmmToMins(v) : -1;
            if (m < 0) return dflt;
            return window.minsToHhmm ? window.minsToHhmm(m) : v;
        } catch (_) { return dflt; }
    }
    function targetKindOfLine(v) {
        var s = String(v || "").trim().toLowerCase();
        if (s.indexOf("file:") === 0) return "file";
        if (/^[a-z]:[\\/]/i.test(v) || v.charAt(0) === "/" || v.indexOf("\\\\") === 0) return "file";
        return "domain";
    }

    async function submitRuleForm() {
        var existing = state.modalExisting;
        var raw = {};
        try { raw = existing ? (state.rawById[existing.id] || {}) : {}; } catch (_) { raw = {}; }
        var name = (($("eng-f-name") || {}).value || "").trim();
        var lockType = currentLockType();
        var overrideMode = selectedOverrideMode();
        var overrideReasonMin = clampInt(($("eng-f-reason-min") || {}).value, 0, 500, 0);
        var timeModel = ($("eng-f-time-model") || {}).value || "BLACKLIST";
        if (TIME_MODELS.indexOf(timeModel) < 0) timeModel = "BLACKLIST";
        var defaultState = ($("eng-f-default-state") || {}).value === "BLOCK" ? "BLOCK" : "ALLOW";
        if (timeModel === "WHITELIST") defaultState = "BLOCK";
        // 闸门等够时间就放行：第 4 / 5 段整段隐藏，参数按默认（可突破 / 不解锁）保存。
        // 内容屏蔽不拦页面，同样不需要解锁 / 突破。
        if (lockType === "GATE" || lockType === "CONTENT") { overrideMode = "open"; overrideReasonMin = 0; }

        // 对象层直接读两组列表（kind 由输入解析决定；白名单保留原 kind）。
        var targets = ((state.modalTargets && state.modalTargets.block) || []).map(function (t) {
            return { kind: t.kind, value: t.value };
        });
        var exceptions = ((state.modalTargets && state.modalTargets.allow) || []).map(function (t) {
            return { kind: t.kind, value: t.value };
        });
        if (!targets.length && !exceptions.length && (!state.modalTargets || !state.modalTargets.block)) {
            // 兜底：state 丢失时退回旧 hidden 字段，保证读取路径不炸。
            lines($("eng-f-domains")).forEach(function (v) { targets.push({ kind: "domain", value: v }); });
            lines($("eng-f-files")).forEach(function (v) { targets.push({ kind: "file", value: v }); });
            lines($("eng-f-urls")).forEach(function (v) { targets.push({ kind: "url", value: v }); });
            exceptions = lines($("eng-f-exceptions")).map(function (v) {
                return { kind: targetKindOfLine(v), value: v };
            });
        }
        if (!name) { formError(E("engineErrNoName", "请填写规则名称")); return; }
        if (!targets.length) { formError(E("engineErrNoTarget", "请至少填写一个对象域名、文件路径或 URL 路径")); return; }

        var segments = [];
        var typeConfig = {};
        if (!lockType) {
            // 旧规则 / 旧行为：timeModel + 时间窗 / 旧周期完全照阶段 1 保存，一行语义不改。
            if (timeModel === "PERIODIC") {
                var pseg = periodSegmentOf(existing);
                var focus = clampInt(($("eng-f-focus") || {}).value, 1, 1440, 25);
                var shortM = clampInt(($("eng-f-short") || {}).value, 1, 1440, 5);
                var longM = clampInt(($("eng-f-long") || {}).value, 0, 1440, 15);
                var longEvery = clampInt(($("eng-f-long-every") || {}).value, 0, 100, 4);
                var cycles = clampInt(($("eng-f-cycles") || {}).value, 1, 100, 4);
                var deadlineVal = ($("eng-f-deadline") || {}).value || "";
                var startAt = normHhmm(($("eng-f-periodic-start") || {}).value, "09:00");
                if (!(focus > 0)) { formError(E("engineErrPeriodic", "专注时长必须大于 0 分钟")); return; }
                if (longM > 0 && longEvery < 1) {
                    formError(E("engineErrLongBreakEvery", "设置了长休息时，间隔至少 1 轮"));
                    return;
                }
                segments.push({
                    id: pseg && pseg.id ? pseg.id : undefined,
                    kind: "periodic",
                    state: "BLOCK",
                    startAt: startAt,
                    phases: [
                        { name: E("enginePhaseFocusName", "专注"), kind: "focus", state: "BLOCK", durationMins: focus },
                        { name: E("enginePhaseShortName", "短休息"), kind: "short_break", state: "BLOCK", durationMins: shortM }
                    ],
                    longBreakEvery: longEvery,
                    longBreak: longM > 0
                        ? { name: E("enginePhaseLongName", "长休息"), kind: "long_break", state: "ALLOW", durationMins: longM }
                        : null,
                    cycles: cycles,
                    deadline: deadlineVal ? normHhmm(deadlineVal, "") : null,
                    repeat: "daily",
                    crossDay: false,
                    onClockAnomaly: "block",
                    runtimeKey: pseg && pseg.runtimeKey ? pseg.runtimeKey : undefined
                });
            } else {
                var rows = Array.prototype.slice.call(document.querySelectorAll("#eng-window-rows .eng-window-row"));
                // 允许 0 个时间窗：defaultState=BLOCK 时表示「全天拦截」（对象白名单/全网强制）；
                // defaultState=ALLOW 时表示永不进入 BLOCK（等价停用时间层）。
                for (var i = 0; i < rows.length; i++) {
                    var sv = (rows[i].querySelector(".eng-win-start") || {}).value || "";
                    var ev2 = (rows[i].querySelector(".eng-win-end") || {}).value || "";
                    var dv = (rows[i].querySelector(".eng-win-days") || {}).value || "";
                    var sm = window.hhmmToMins ? window.hhmmToMins(sv) : -1;
                    var em = window.hhmmToMins ? window.hhmmToMins(ev2) : -1;
                    if (sm < 0 || em < 0) { formError(E("engineErrWindow", "时间窗的开始 / 结束必须是 HH:mm")); return; }
                    var days = parseDays(dv);
                    if (days === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
                    segments.push({
                        kind: "daily",
                        state: timeModel === "WHITELIST" ? "ALLOW" : "BLOCK",
                        start: window.minsToHhmm ? window.minsToHhmm(sm) : sv,
                        end: window.minsToHhmm ? window.minsToHhmm(em) : ev2,
                        days: days
                    });
                }
            }
        } else if (lockType === "SCHEDULE") {
            var dir = currentScheduleDirection();
            timeModel = dir === "allow" ? "WHITELIST" : "BLACKLIST";
            defaultState = dir === "allow" ? "BLOCK" : "ALLOW";
            var segRows2 = readSegRowsFromDom();
            for (var si = 0; si < segRows2.length; si++) {
                var segRow = segRows2[si];
                var sMins = window.hhmmToMins ? window.hhmmToMins(segRow.start) : -1;
                var eMins = window.hhmmToMins ? window.hhmmToMins(segRow.end) : -1;
                if (sMins < 0 || eMins < 0) {
                    formError(E("engineErrSegTime", "时段的开始 / 结束必须是 HH:mm（24:00 请写 00:00）"));
                    return;
                }
                var segDays = parseDays(segRow.rawDays);
                if (segDays === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
                segments.push({
                    kind: "daily",
                    state: dir === "allow" ? "ALLOW" : "BLOCK",
                    start: window.minsToHhmm ? window.minsToHhmm(sMins) : segRow.start,
                    end: window.minsToHhmm ? window.minsToHhmm(eMins) : segRow.end,
                    days: segDays
                });
            }
            typeConfig.schedule = { direction: dir };
        } else if (lockType === "POMODORO") {
            timeModel = "PERIODIC";
            defaultState = "ALLOW";
            var periodMins = clampInt(formValue("eng-f-pomo-period"), 5, 1440, 30);
            var allowMins = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
            if (allowMins >= periodMins) {
                formError(E("engineErrPomodoro", "可用分钟必须小于周期分钟"));
                return;
            }
            typeConfig.pomodoro = {
                periodMins: periodMins,
                allowMins: allowMins,
                startAt: normHhmm(formValue("eng-f-pomo-start"), "00:00")
            };
        } else if (lockType === "GATE") {
            timeModel = "BLACKLIST";
            defaultState = "BLOCK";
            var gateSeconds = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
            var gateInc = clampInt(formValue("eng-f-gate-inc"), 0, 600, 0);
            if (gateSeconds < 1) { formError(E("engineErrGate", "基础等待至少 1 秒")); return; }
            typeConfig.gate = {
                seconds: gateSeconds,
                incrementSeconds: gateInc,
                showDigits: formChecked("eng-f-gate-digits"),
                reopen: currentGateReopen()
            };
        } else if (lockType === "TIMED") {
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            var timedScheduled = formChecked("eng-f-timed-scheduled");
            var timedStart = normHhmm(formValue("eng-f-timed-start"), "22:00");
            var timedDuration = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
            var timedDays = parseDays(formValue("eng-f-timed-days"));
            if (timedDays === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
            if (timedScheduled) {
                var timedStartM = window.hhmmToMins ? window.hhmmToMins(timedStart) : 0;
                var timedEndM = (timedStartM + timedDuration) % 1440;
                segments.push({
                    kind: "daily",
                    state: "BLOCK",
                    start: window.minsToHhmm ? window.minsToHhmm(timedStartM) : timedStart,
                    end: window.minsToHhmm ? window.minsToHhmm(timedEndM) : "00:00",
                    days: timedDays
                });
            }
            typeConfig.timed = {
                scheduled: timedScheduled,
                startAt: timedStart,
                durationMins: timedDuration,
                days: timedDays
            };
        } else if (lockType === "LIMIT") {
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            typeConfig.limit = { dailyMins: clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60) };
        } else if (lockType === "CONTENT") {
            // 内容屏蔽不拦页面：没有时段 / 解锁 / 突破。
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            var contentKeywords = String(formValue("eng-f-content-keywords") || "")
                .split(/[\s,;，、]+/)
                .map(function (k) { return k.trim().toLowerCase(); })
                .filter(function (k) { return k.length >= 2; });
            var contentScroll = formChecked("eng-f-content-scroll");
            if (!contentKeywords.length && !contentScroll) {
                formError(E("engineErrContentEmpty", "请至少填一个关键词，或打开滚动摩擦"));
                return;
            }
            var contentScreens = clampInt(formValue("eng-f-content-screens"), 1, 50, 3);
            typeConfig.content = {
                keywords: contentKeywords,
                scrollFriction: {
                    enabled: contentScroll,
                    screens: contentScreens,
                    dailyScreens: clampInt(formValue("eng-f-content-daily"), 0, 10000, contentDefaultDaily(contentScreens)),
                    dailyLoads: clampInt(formValue("eng-f-content-loads"), 0, 10000, 0)
                }
            };
        }

        var methods = Array.prototype.slice.call(document.querySelectorAll(".eng-method-cb:checked"))
            .map(function (cb) { return cb.value; });
        var unlockEnabled = !!($("eng-f-unlock-enabled") && $("eng-f-unlock-enabled").checked);
        if (lockType === "GATE" || lockType === "CONTENT") unlockEnabled = false;
        // 未开放提前解锁时，不把界面上残留的勾选方法写进规则。
        if (!unlockEnabled) methods = [];
        var passwordCfg = (existing && existing.unlockConfig && existing.unlockConfig.password) || null;
        var pwInput = $("eng-f-password");
        var pw = pwInput ? pwInput.value : "";
        if (pw) {
            try {
                if (typeof window.createPasswordHash !== "function") {
                    throw new Error(engineLibMissingText());
                }
                var hashStr = await window.createPasswordHash(pw);
                if (typeof window.passwordHashToConfig === "function") {
                    passwordCfg = window.passwordHashToConfig(hashStr) || passwordCfg;
                }
            } catch (err) {
                formError((err && err.message) || E("enginePasswordHashFailed", "密码哈希失败"));
                return;
            }
            if (!passwordCfg) { formError(E("enginePasswordHashFailed", "密码哈希失败")); return; }
        }
        // 不可突破的规则，改 / 删 / 关都要密码：没密码就先拦在表单里。
        if (overrideMode === "locked" && !passwordCfg) {
            formError(E("engineErrLockedPassword", "「不可突破」规则要先设置密码，否则无法验证就改不回来了"));
            return;
        }
        // 开了提前解锁却没有可选方式 / 选了密码却没设密码，保存后拦截页会给出一个点了必失败的按钮。
        if (unlockEnabled && !methods.length) {
            formError(E("engineErrUnlockMethods", "请至少选择一种解锁方式"));
            return;
        }
        if (unlockEnabled && methods.indexOf("password") >= 0 && !passwordCfg) {
            formError(E("engineErrUnlockPassword", "选择了密码解锁，请先设置密码"));
            return;
        }

        var base = {};
        try { base = raw ? JSON.parse(JSON.stringify(raw)) : {}; } catch (_) { base = {}; }
        if (base.targets) { delete base.domain; delete base.urlPaths; }
        // 阶段 1 删除的旧字段不要跟着旧快照回写。
        delete base.enforcement;
        if (base.protectionConfig) delete base.protectionConfig.blockPage;
        var now = Date.now();
        var exemptionMinsValue = clampInt(($("eng-f-exemption") || {}).value, 1, 1440, 5);
        var dailyLimitValue = clampInt(($("eng-f-daily-limit") || {}).value, 0, 100, 1);
        var hasPayment = methods.indexOf("payment_mock") >= 0;
        var hasTimed = methods.indexOf("timed_exemption") >= 0;
        if (unlockEnabled && dailyLimitValue < 1) {
            formError(E("engineErrDailyLimit", "每日次数至少 1；不想解锁就关掉提前解锁"));
            return;
        }
        var countdownScope = ($("eng-f-countdown-scope") || {}).value;
        if (["block", "allow", "both"].indexOf(countdownScope) < 0) countdownScope = "block";
        var countdownSecondsValue = clampInt(($("eng-f-countdown") || {}).value, 0, 3600, 0);
        if (lockType === "GATE") countdownSecondsValue = 0;
        // 不可突破的规则没有「拦截时」动作区（拦截页只有解锁入口）；
        // 用户设了倒计时却选「拦截时」= 永远不执行。保存时改成「两者」，
        // 让它在解锁成功 / ALLOW 段打开时真的生效。
        if (overrideMode === "locked" && countdownSecondsValue > 0 && countdownScope === "block") {
            countdownScope = "both";
        }
        var draft = Object.assign(base, {
            id: base.id || ("engine_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 7)),
            name: name,
            enabled: base.enabled !== false,
            overrideConfig: {
                mode: overrideMode,
                reasonMinChars: overrideMode === "reason" ? overrideReasonMin : 0
            },
            timeModel: timeModel,
            defaultState: defaultState,
            targets: targets,
            exceptions: exceptions,
            segments: segments,
            unlockConfig: {
                enabled: unlockEnabled,
                methods: methods,
                dailyLimit: dailyLimitValue,
                cooldownMins: clampInt(($("eng-f-cooldown") || {}).value, 0, 10080, 0),
                exemptionMins: exemptionMinsValue,
                scope: (base.unlockConfig && base.unlockConfig.scope) || "segment",
                requireReason: !!(base.unlockConfig && base.unlockConfig.requireReason),
                reasonMinChars: (base.unlockConfig && base.unlockConfig.reasonMinChars) || 0,
                password: passwordCfg,
                paymentMock: { enabled: hasPayment, priceLabel: E("engineMethodPaymentMock", "模拟缴费"), provider: "mock" },
                timedExemption: { enabled: hasTimed, mins: exemptionMinsValue },
                admin: { enabled: false }
            },
            actionConfig: {
                countdownSeconds: countdownSecondsValue,
                countdownScope: countdownScope,
                reminder: base.actionConfig && base.actionConfig.reminder
            },
            createdAt: Number(base.createdAt) || now,
            updatedAt: now
        });
        // 阶段 2：只保留当前锁定类型的配置；旧规则不改类型时（lockType 空）保持阶段 1 字段不动。
        if (lockType) {
            draft.lockType = lockType;
            ["pomodoro", "gate", "schedule", "timed", "limit", "content"].forEach(function (k) { delete draft[k]; });
            Object.assign(draft, typeConfig);
        } else {
            delete draft.lockType;
            ["pomodoro", "gate", "schedule", "timed", "limit", "content"].forEach(function (k) { delete draft[k]; });
        }

        var normalized = null;
        try { normalized = window.normalizeRule(draft); } catch (_) { normalized = null; }
        if (!normalized) { formError(E("engineInvalid", "规则配置不合法")); return; }
        if (normalized._configErrors && normalized._configErrors.length) {
            formError(E("engineInvalid", "规则配置不合法") + " (" + normalized._configErrors.join(", ") + ")");
            return;
        }

        setFormBusy(true);
        var res = await sendEngine(PROTOCOL.RULE_SAVE, { rule: draft });
        res = await ensureAuth(res, normalized, function (token) {
            return sendEngine(PROTOCOL.RULE_SAVE, { rule: draft, authToken: token });
        });
        setFormBusy(false);
        if (!res || !res.ok) {
            if (res && res.cancelled) return;
            formError(engineErrorText(res, "engineSaveFailed", "保存规则失败"));
            return;
        }
        closeRuleModal();
        toast(existing ? E("engineSaved", "规则已保存") : E("engineCreated", "规则已创建"), "ok");
        await afterMutation();
    }

    // ── 规则测试器：不改设置、不真的拦截，只回答「这个网址 + 这个时间会怎样」──
    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function datetimeLocalValue(ts) {
        try {
            var d = new Date(ts);
            return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
                "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
        } catch (_) { return ""; }
    }
    function testModelLabel(m) {
        if (m === "WHITELIST") return E("engineTestModelWhitelist", "时段放行");
        if (m === "PERIODIC") return E("engineTestModelPeriodic", "番茄钟");
        return E("engineTestModelBlacklist", "时段拦截");
    }
    function testMethodLabel(m) {
        if (m === "password") return E("engineMethodPassword", "密码");
        if (m === "payment_mock") return E("engineMethodPaymentMock", "模拟缴费");
        if (m === "timed_exemption") return E("engineMethodTimedExemption", "限时豁免");
        return m;
    }
    function runRuleTest() {
        var out = $("eng-test-out");
        if (!out) return;
        var raw = (($("eng-test-url") || {}).value || "").trim();
        if (!raw) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(E("engineTestNeedUrl", "先填一个网址。")) + '</div>');
            return;
        }
        var url = raw;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
        var parsed = null;
        try { parsed = new URL(url); } catch (_) {}
        if (!parsed || !parsed.hostname) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(E("engineTestBadUrl", "网址格式不对，试试 youtube.com/watch?v=...")) + '</div>');
            return;
        }
        if (typeof window.evaluateOpenRequest !== "function" || typeof window.createClock !== "function") {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(engineLibMissingText()) + '</div>');
            return;
        }
        var timeVal = (($("eng-test-time") || {}).value || "");
        var ts = timeVal ? new Date(timeVal).getTime() : Date.now();
        if (!isFinite(ts)) ts = Date.now();
        var tz = "";
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
        var clock = window.createClock({
            now: function () { return ts; },
            timezone: function () { return tz || undefined; },
            anomaly: function () { return null; },
            runtime: runtimeForKey
        });
        var host = String(parsed.hostname || "").replace(/^www\./, "").toLowerCase();
        var decision = null;
        try {
            decision = window.evaluateOpenRequest({
                target: { kind: "domain", value: host, url: parsed.href },
                rules: state.rules,
                clock: clock,
                grants: state.grants,
                unlockUsage: state.usage,
                settings: {}
            });
        } catch (err) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc((err && err.message) || E("engineTestFailed", "测试失败")) + '</div>');
            return;
        }
        renderRuleTest(out, decision, ts, host, parsed.href);
    }
    function renderRuleTest(out, decision, ts, host, fullUrl) {
        var verdict = decision.decision;
        var isAllow = verdict === "ALLOW";
        var isAnomaly = verdict === "TIME_ANOMALY";
        var cls = isAllow ? "is-allow" : "is-block";
        var label = isAllow ? E("engineTestAllow", "会放行")
            : isAnomaly ? E("engineTestAnomaly", "会拦截（系统时间异常）")
                : E("engineTestBlock", "会拦截");
        // 合并后的突破档位：locked > reason > open。
        var pageMode = "";
        var pageMin = 0;
        var bp = decision.blockPage || null;
        if (bp && bp.overrideMode) {
            pageMode = normalizeOverrideMode(bp.overrideMode);
            pageMin = clampInt(bp.overrideReasonMinChars, 0, 500, 0);
        }
        if (!pageMode && !isAllow) {
            (decision.details || []).forEach(function (d) {
                if (!d || d.state !== "BLOCK") return;
                var m = overrideModeOf({ overrideConfig: d.override });
                pageMode = stricterOverrideMode(pageMode, m);
                if (m === "reason") pageMin = Math.max(pageMin, clampInt(d.override && d.override.reasonMinChars, 0, 500, 0));
            });
        }
        if (!decision.details.length) {
            setSafeHTML(out, [
                '<div class="eng-test-verdict is-allow">' + esc(label) + '</div>',
                '<div class="eng-test-meta">' + esc(fmtClock(ts)) + ' · ' + esc(host) + '</div>',
                '<div class="eng-test-empty">' + esc(E("engineTestNoRule", "没有规则适用于这个地址（已关闭的规则不参与）。")) + '</div>',
                '<div class="eng-test-note">' + esc(E("engineTestNote", "仅按规则模拟，不会真的拦截，也不会消耗解锁次数。")) + '</div>'
            ].join(""));
            return;
        }
        var rows = [];
        decision.details.forEach(function (d) {
            var mode = overrideModeOf({ overrideConfig: d.override });
            var locked = mode === "locked";
            var block = d.state === "BLOCK";
            var rule = ruleByIdInState(d.ruleId) || {};
            var lockType = String(d.lockType || rule.lockType || "").toUpperCase();
            if (LOCK_TYPES.indexOf(lockType) < 0) lockType = "";
            var note = lockType ? lockTypeLabel(lockType) : testModelLabel(d.timeModel);
            if (lockType === "GATE") {
                note += " · " + ET("engineTestGateWait", "会先等 {0} 秒", [gateWaitSecondsFor(rule)]);
            } else if (lockType === "LIMIT") {
                var limitTotal = clampInt((lockTypeCfg(rule, "LIMIT") || {}).dailyMins, 1, 1440, 60);
                note += " · " + ET("engineTestLimitUsage", "今日已用 {0} / {1} 分钟",
                    [limitUsageMinsFor(rule), limitTotal]);
            }
            if (d.phase && (d.phase.name || d.phase.kind)) note += " · " + (d.phase.name || d.phase.kind);
            if (d.reason === "EARLY_UNLOCK") note += " · " + E("engineTestGranted", "提前解锁中");
            if (d.nextChangeAt) note += " · " + fmtClock(d.nextChangeAt) + " " + E("engineTestSwitch", "切换");
            else note += " · " + E("engineTestNoSwitch", "不会自动切换");
            if (block && d.unlock && d.unlock.enabled) {
                var ms = (d.unlock.methods || []).map(testMethodLabel);
                note += " · " + E("engineTestUnlock", "解锁") + "：" + (ms.join(" / ") || "—") +
                    wrapParen(E("engineTestRemaining", "今日剩") + " " + d.unlock.remainingToday + " " + E("engineTestTimes", "次"));
            }
            rows.push('<div class="eng-test-rule">' +
                '<span class="eng-badge ' + (locked ? "enf" : "norm") + '">' +
                esc(overrideBadgeText(mode)) + '</span>' +
                '<span class="eng-test-rule-name">' + esc(d.ruleName || d.ruleId) + '</span>' +
                '<span class="eng-state ' + (block ? "st-block" : "st-allow") + '">' +
                esc(block ? E("engineStatusBlocking", "拦截中") : E("engineStatusAllowing", "放行中")) + '</span>' +
                '<span class="eng-test-rule-note">' + esc(note) + '</span>' +
                '</div>');
        });
        var acts = [];
        var act = decision.actions || {};
        if (!isAllow) {
            if (Number(act.countdownSeconds) > 0) acts.push(E("engineTestCountdown", "倒计时") + " " + act.countdownSeconds + " " + E("engineTestSeconds", "秒"));
            var gateSecs = 0;
            decision.details.forEach(function (d) {
                if (!d || d.state !== "BLOCK") return;
                var gr = ruleByIdInState(d.ruleId) || {};
                var glt = String(d.lockType || gr.lockType || "").toUpperCase();
                if (glt === "GATE") gateSecs = Math.max(gateSecs, gateWaitSecondsFor(gr));
            });
            if (gateSecs > 0) acts.push(ET("engineTestGateWait", "会先等 {0} 秒", [gateSecs]));
            // 闸门页面本来就不显示突破卡：只有 gate 规则命中时别写「可以突破」。
            var blockDetails = decision.details.filter(function (d) { return d && d.state === "BLOCK"; });
            var gateOnly = blockDetails.length > 0 && blockDetails.every(function (d) {
                var gr2 = ruleByIdInState(d.ruleId) || {};
                return String(d.lockType || gr2.lockType || "").toUpperCase() === "GATE";
            });
            if (gateOnly) {
                acts.push(E("engineTestGateNoOverride", "闸门页面不显示突破卡"));
            } else if (isAnomaly) {
                acts.push(E("engineTestCannotOverrideAnomaly", "时间异常时不能突破"));
            } else if (pageMode === "locked") {
                acts.push(E("engineTestCannotOverride", "不可突破"));
            } else if (pageMode === "reason") {
                acts.push(pageMin > 0
                    ? ET("engineTestOverrideReasonMin", "需写原因 ≥{0} 字", [pageMin])
                    : E("engineTestOverrideReason", "需写原因"));
            } else if (pageMode === "open") {
                acts.push(E("engineTestCanOverride", "可以突破"));
            }
        }
        setSafeHTML(out, [
            '<div class="eng-test-verdict ' + cls + '">' + esc(label) + '</div>',
            '<div class="eng-test-meta">' + esc(fmtClock(ts)) + ' · ' + esc(host) + '</div>',
            rows.join(""),
            acts.length ? '<div class="eng-test-actions">' + esc(acts.join(" · ")) + '</div>' : '',
            '<div class="eng-test-note">' + esc(E("engineTestNote", "仅按规则模拟，不会真的拦截，也不会消耗解锁次数。")) +
            ' ' + esc(E("engineTestExemptNote", "不含登录域名豁免与全局白名单。")) + '</div>'
        ].join(""));
    }

    function ensureTestModal() {
        var ov = $("engine-test-modal");
        if (ov) return ov;
        ov = document.createElement("div");
        ov.id = "engine-test-modal";
        ov.className = "overlay hide";
        setSafeHTML(ov, [
            '<div class="eng-modal eng-test-modal" role="dialog" aria-modal="true">',
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(E("engineTestTitle", "验证规则")) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineTestSub", "输入网址和时间，看规则会怎么判；不会真的拦截。")) + '</p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-test-form">',
            '<input class="inp" id="eng-test-url" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTestUrlPlaceholder", "https://www.youtube.com/watch?v=...")) + '">',
            '<input class="inp" id="eng-test-time" type="datetime-local">',
            '<button type="button" class="bp" id="eng-test-run">' + esc(E("engineTestRun", "测试")) + '</button>',
            '</div>',
            '<div id="eng-test-out" class="eng-test-out"></div>',
            '</div>',
            '</div>'
        ].join(""));
        document.body.appendChild(ov);
        ov.querySelector(".eng-modal-x").addEventListener("click", closeTestModal);
        ov.addEventListener("click", function (e) { if (e.target === ov) closeTestModal(); });
        ov.querySelector("#eng-test-run").addEventListener("click", runRuleTest);
        ov.querySelector("#eng-test-url").addEventListener("keydown", function (e) {
            if (e.key === "Enter") { e.preventDefault(); runRuleTest(); }
        });
        var t = ov.querySelector("#eng-test-time");
        t.addEventListener("focus", function () { if (!t.value) t.value = datetimeLocalValue(Date.now()); });
        return ov;
    }
    function openTestModal() {
        var ov = ensureTestModal();
        var t = $("eng-test-time");
        if (t && !t.value) t.value = datetimeLocalValue(Date.now());
        ov.classList.remove("hide");
        setTimeout(function () { var u = $("eng-test-url"); if (u) u.focus(); }, 30);
    }
    function closeTestModal() {
        var ov = $("engine-test-modal");
        if (ov) ov.classList.add("hide");
    }

    // ── 卡片外壳 + 入口 ────────────────────────────────────────────────
    // index.html 里已经静态写出 #engine-rules-card（规则页 #sm-pane-rules）；
    // 这里只负责填充内容，不再运行时创建 / 替换整张卡。
    function createCard() {
        var card = document.getElementById(CARD_ID);
        if (!card) {
            card = document.createElement("div");
            card.id = CARD_ID;
            var host = document.getElementById("sm-pane-rules") || document.getElementById("tab-sitemanager");
            if (host) host.appendChild(card);
            else return null;
        }
        card.className = "card eng-stack";
        setSafeHTML(card, [
            '<div class="eng-head">',
            '<div class="eng-title-wrap">',
            '<div class="ctit eng-ctit">' + icon("shield", 18) + '<span>' + esc(E("engineRulesTitle", "规则引擎")) + '</span></div>',
            '<div class="eng-sub">' + esc(E("engineRulesDesc", "按时间拦截网站；点卡片可编辑。")) + '</div>',
            '</div>',
            '<div class="eng-head-actions">',
            '<button type="button" class="bs eng-test-btn" id="engine-test-btn" title="' + esc(E("engineTestTitle", "验证规则")) + '">' +
            icon("play", 13) + '<span>' + esc(E("engineTestOpen", "验证")) + '</span></button>',
            '<button type="button" class="bs eng-refresh-btn" id="engine-refresh-btn" title="' + esc(E("engineRefreshTitle", "重新读取规则与状态")) + '">' +
            icon("refresh", 13) + '<span>' + esc(E("engineRefresh", "刷新")) + '</span></button>',
            '<button type="button" class="bp eng-new-btn" id="engine-new-btn">' + icon("plus", 14) + '<span>' + esc(E("engineNewRule", "新建规则")) + '</span></button>',
            '</div>',
            '</div>',
            '<div id="engine-inline-error" class="eng-inline-error" style="display:none"></div>',
            '<div id="engine-rules-list" class="eng-rules-list"></div>'
        ].join(""));
        var newBtn = card.querySelector(".eng-new-btn");
        if (newBtn) newBtn.addEventListener("click", function () { openRuleModal(null); });
        var refreshBtn = card.querySelector(".eng-refresh-btn");
        if (refreshBtn) refreshBtn.addEventListener("click", function () { refreshCard(true); });
        var testOpen = card.querySelector("#engine-test-btn");
        if (testOpen) testOpen.addEventListener("click", openTestModal);
        // 卡进 DOM 后下一拍再刷新（弹窗 / 授权层的 id 查找依赖真实节点）。
        setTimeout(function () { refreshCard(false); }, 0);
        ensureAutoRefresh();
        return card;
    }

    // 卡片上的状态 / 时间轴 / 下一切换都是按时刻算的：页面一直开着也要跟着走，
    // 否则过了一个 BLOCK 边界仍显示「放行中」。30s 一次，页面隐藏时跳过。
    var autoRefreshTimer = null;
    function ensureAutoRefresh() {
        if (autoRefreshTimer) return;
        autoRefreshTimer = setInterval(function () {
            if (!document.getElementById(CARD_ID)) return;
            if (document.visibilityState === "hidden") return;
            refreshCard(false);
        }, 30000);
        try {
            document.addEventListener("visibilitychange", function () {
                if (!document.hidden && document.getElementById(CARD_ID)) refreshCard(false);
            });
        } catch (_) {}
    }

    // 外部（旧规则表保存 / storage 变化）改到 blockRules 时自动刷新卡片
    try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener(function (changes, area) {
                if (area !== "local") return;
                // 今日状态（限时用量 / 闸门次数 / 手动锁定）变化也要刷新卡片。
                if (!changes.blockRules && !changes.engineGrants && !changes.engineUnlockUsage &&
                    !changes.engineLimitUsage && !changes.engineGateOpens && !changes.engineTimedLocks) return;
                if (!$("engine-rules-card")) return;
                if (state.suppressStorageUntil && Date.now() < state.suppressStorageUntil) return;
                if (state.debounce) clearTimeout(state.debounce);
                state.debounce = setTimeout(function () {
                    state.debounce = null;
                    if (state.suppressStorageUntil && Date.now() < state.suppressStorageUntil) return;
                    refreshCard(false);
                }, 150);
            });
        }
    } catch (_) {}

    var api = (window.FFEngineRules = {
        createCard: createCard,
        refresh: function () { return refreshCard(false); },
        openNew: function () { openRuleModal(null); },
        open: function (rule) { openRuleModal(rule || null); },
        state: state
    });
    // 旧「快速加规则」入口（类别页 / 网站榜）统一改开新规则引擎弹窗。
    window.openAddOrEditModal = function () { openRuleModal(null); };
