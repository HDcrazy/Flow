// Flow — 规则摘要 / 24h 时间轴 / 当前生效面板数据（纯函数）
// 契约：docs/rule-engine-contract.md v2.1 §7（交互线框）、§8.5（SM-01..08）。
// 不依赖 chrome.i18n，不直接读 Date.now()：时间戳 / 时钟全部由调用方注入。
// opts.t(key, subs) 可注入翻译函数；缺省走本文件内置中文模板。
// 只面向展示：时间语义仍以 rule-time 的 evaluateTimeLayer 为准；本文件的时间轴
// 是把规则结构投影成当日 24h 的绘图数据，调用方可传 opts.stateAt(ts) 让判定
// 走权威引擎。
(function (root) {
  "use strict";

  var DAY_MS = 86400000;

  var STATUS_KEY = Object.freeze({
    BLOCK: "ruleSummaryStatusBlocking",
    ALLOW: "ruleSummaryStatusAllowing",
    INACTIVE: "ruleSummaryStatusInactive",
  });
  root.RULE_SUMMARY_STATUS_KEY = STATUS_KEY;

  // 中文默认模板。{0}/{1} 是 opts.t 的占位符（subs 下标）。
  var TEXT = Object.freeze({
    // 突破档位徽章（可突破 / 需原因 / 不可突破）
    ruleSummaryBadgeOpen: "可突破",
    ruleSummaryBadgeReason: "需原因",
    ruleSummaryBadgeLocked: "不可突破",
    // 突破档位说明（规则卡动作层 / 预览用）
    ruleSummaryOverrideOpen: "可突破限制",
    ruleSummaryOverrideReason: "需写原因（至少 {0} 字）",
    ruleSummaryOverrideReasonNoMin: "需写原因",
    ruleSummaryOverrideLocked: "不可突破",
    // 当前状态
    ruleSummaryStatusBlocking: "拦截中",
    ruleSummaryStatusAllowing: "放行中",
    ruleSummaryStatusInactive: "未生效",
    // 黑名单：{0}=时段，{1}=对象
    ruleSummaryBlacklistDaily: "每天 {0} 拦截 {1}",
    ruleSummaryBlacklist: "{0} 拦截 {1}",
    ruleSummaryBlacklistNoSegments: "不拦截 {0}",
    // 白名单 / 默认全拦
    ruleSummaryWhitelistDaily: "每天 {0} 允许使用 {1}，其余时间拦截",
    ruleSummaryWhitelist: "{0} 允许使用 {1}，其余时间拦截",
    ruleSummaryWhitelistNoSegments: "没有放行时段，全天拦截 {0}",
    ruleSummaryObjectUnknown: "（未设置对象）",
    ruleSummaryTargetUnknown: "（未指定对象）",
    ruleSummaryExceptions: "（例外：{0} 不受此规则控制）",
    // 时长 / 星期：英文界面不能出现「小时 / 分 / 周一」
    ruleSummaryDurationHourMin: "{0} 小时 {1} 分",
    ruleSummaryDurationHour: "{0} 小时",
    ruleSummaryDurationMinSec: "{0} 分 {1} 秒",
    ruleSummaryDurationMin: "{0} 分",
    ruleSummaryDurationSec: "{0} 秒",
    ruleSummaryDayMon: "周一",
    ruleSummaryDayTue: "周二",
    ruleSummaryDayWed: "周三",
    ruleSummaryDayThu: "周四",
    ruleSummaryDayFri: "周五",
    ruleSummaryDaySat: "周六",
    ruleSummaryDaySun: "周日",
    ruleSummaryDatesMore: "{0} 等 {1} 天",
    ruleSummaryPeriodicFrom: "{0} 起 {1}",
    // 周期
    ruleSummaryPhaseFocus: "专注 {0} 分",
    ruleSummaryPhaseShortBreak: "短休息 {0} 分",
    ruleSummaryPhaseLongBreak: "长休息 {0} 分",
    ruleSummaryPhaseCustom: "{0} {1} 分",
    ruleSummaryLongBreakEvery: "每 {0} 轮长休息 {1} 分",
    ruleSummaryDeadline: "{0} 截止",
    ruleSummaryPhaseTail: "当前第 {0} 轮{1}（剩 {2}）。",
    ruleSummaryPhaseTailNoRemain: "当前第 {0} 轮{1}。",
    // 状态尾句
    ruleSummaryStateTail: "当前{0}，{1}。",
    ruleSummaryAnomalyTail: "系统时间异常，已暂停判定，请先校正时间。",
    ruleSummaryInactiveTail: "当前未生效（{0}）。",
    // 未生效原因
    ruleSummaryInactiveDisabled: "已关闭",
    ruleSummaryInactiveNotStarted: "未开始",
    ruleSummaryInactiveExpired: "已过期",
    ruleSummaryInactiveConfig: "配置异常",
    ruleSummaryInactiveUnknown: "未生效",
    // 下一变化
    ruleSummaryNextUnlock: "{0} 后自动解除（还剩 {1}）",
    ruleSummaryNextUnlockPlain: "{0} 后自动解除",
    ruleSummaryNextBlock: "{0} 起拦截（还剩 {1}）",
    ruleSummaryNextBlockPlain: "{0} 起拦截",
    ruleSummaryNextChange: "{0} 后状态变化（还剩 {1}）",
    ruleSummaryNextChangePlain: "{0} 后状态变化",
    ruleSummaryPhaseEnd: "{0} 后阶段结束（还剩 {1}）",
    ruleSummaryPhaseEndPlain: "{0} 后阶段结束",
    ruleSummaryNoAutoUnlock: "不会自动解除",
    ruleSummaryNoAutoChange: "不会自动变化",
    ruleSummaryAnomalyText: "系统时间异常，判定已暂停",
    ruleSummaryEarlyUnlock: "提前解锁至 {0}",
    // 提前解锁
    ruleSummaryUnlockNone: "无提前解锁",
    ruleSummaryUnlockRemaining: "{0} · 今日剩余 {1} 次",
    ruleSummaryUnlockExhausted: "{0} · 今日次数已用完",
    ruleSummaryUnlockCooldown: "{0} · 冷却中（剩 {1}）",
    ruleSummaryMethodPassword: "密码",
    ruleSummaryMethodPaymentMock: "模拟缴费",
    ruleSummaryMethodTimedExemption: "限时豁免",
    ruleSummaryMethodAdmin: "管理员豁免",
    // 时间轴
    ruleTimelineBlock: "拦截",
    ruleTimelineAllow: "放行",
    // 锁定类型（阶段 2）：徽章 = 类型名 + 突破档位
    ruleSummaryTypePomodoro: "番茄钟",
    ruleSummaryTypeGate: "倒计时",
    ruleSummaryTypeSchedule: "计划锁定",
    ruleSummaryTypeTimed: "锁定倒计时",
    ruleSummaryTypeLimit: "限定时间",
    ruleSummaryModelPomodoro: "每 {0} 分钟可用 {1} 分钟（起点 {2}）",
    ruleSummaryModelGate: "每次打开等 {0} 秒（每次 +{1} 秒）",
    ruleSummaryModelGateNoInc: "每次打开等 {0} 秒",
    ruleSummaryGateReopenStay: "（离开网站后重新计时）",
    ruleSummaryGateReopenOnce: "（每个网站每天只拦一次）",
    ruleSummaryModelSchedule: "周历 {0} 段，{1}",
    ruleSummaryModelScheduleLock: "锁定选中时段",
    ruleSummaryModelScheduleAllow: "只放行选中时段",
    ruleSummaryModelTimed: "每天 {0} 锁 {1} 分钟（可立即锁定）",
    ruleSummaryModelTimedManual: "手动「立即锁定」{0} 分钟",
    ruleSummaryModelLimit: "每天可用 {0} 分钟，超出锁到次日",
    ruleSummaryTypeContent: "内容屏蔽",
    ruleSummaryModelContentKw: "隐藏 {0} 组关键词卡片",
    ruleSummaryModelContentScroll: "滚 {0} 屏停住",
    ruleSummaryModelContentDaily: "每天 {0} 屏",
    ruleSummaryModelContentLoads: "每天 {0} 次",
    ruleSummaryModelContentEmpty: "未设置内容策略",
    ruleSummaryStatusContent: "内容屏蔽生效中",
    ruleSummaryStatusContentOff: "内容屏蔽已关闭",
    ruleSummaryBadgeNone: "无需突破",
    // 面板
    ruleSummaryPanelNoRule: "—",
  });
  root.RULE_SUMMARY_DEFAULT_TEXT = TEXT;

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  function numOrNull(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function pad2(n) {
    return String(n).padStart(2, "0");
  }
  function _t(opts, key, subs) {
    var fn = opts && opts.t;
    if (typeof fn === "function") {
      var v = fn(key, subs);
      if (v != null && v !== "") return String(v);
    }
    var s = TEXT[key] != null ? TEXT[key] : key;
    if (Array.isArray(subs)) {
      s = s.replace(/\{(\d+)\}/g, function (m, i) {
        return subs[Number(i)] != null ? String(subs[Number(i)]) : "";
      });
    }
    return s;
  }
  // 中英文标点：默认全角；调用方用 opts.punct 显式指定。
  var PUNCT = { colon: "：", semi: "；", comma: "，", open: "（", close: "）", list: "、" };
  var PUNCT_ASCII = { colon: ": ", semi: "; ", comma: ", ", open: " (", close: ")", list: ", " };
  function _p(opts, key) {
    var p = opts && opts.punct;
    if (p && p[key] != null) return p[key];
    // 注入翻译函数但没给标点：按英文接口返回 ASCII，避免中文标点混进英文。
    if (opts && typeof opts.t === "function") return PUNCT_ASCII[key];
    return PUNCT[key];
  }

  function _norm(rule) {
    if (!rule) return null;
    if (typeof root.normalizeRule === "function") return root.normalizeRule(rule);
    return rule;
  }
  function _normSeg(seg) {
    if (!seg) return null;
    if (typeof root.normalizeSegment === "function") return root.normalizeSegment(seg, 0);
    return seg;
  }

  // 突破档位（locked > reason > open）；旧数据也按同规则推导。
  function _overrideCfg(rule) {
    if (!isObj(rule)) return { mode: "open", reasonMinChars: 0 };
    var raw = rule.overrideConfig;
    if (isObj(raw) && ["open", "reason", "locked"].indexOf(String(raw.mode || "").toLowerCase()) >= 0) {
      var min = Number(raw.reasonMinChars);
      if (!isFinite(min) || min < 0) min = 0;
      return { mode: String(raw.mode).toLowerCase(), reasonMinChars: Math.min(500, Math.round(min)) };
    }
    if (typeof root.normalizeOverrideConfig === "function") return root.normalizeOverrideConfig(raw, rule);
    return { mode: "open", reasonMinChars: 0 };
  }

  function _badgeKeyOf(mode) {
    if (mode === "locked") return "ruleSummaryBadgeLocked";
    if (mode === "reason") return "ruleSummaryBadgeReason";
    return "ruleSummaryBadgeOpen";
  }

  function _overrideTextOf(mode, minChars, opts) {
    if (mode === "locked") return _t(opts, "ruleSummaryOverrideLocked");
    if (mode === "reason") {
      return Number(minChars) > 0
        ? _t(opts, "ruleSummaryOverrideReason", [Number(minChars)])
        : _t(opts, "ruleSummaryOverrideReasonNoMin");
    }
    return _t(opts, "ruleSummaryOverrideOpen");
  }

  // ── 锁定类型（阶段 2）───────────────────────────────────────────────
  // lockType 为空 = 阶段 1 旧摘要（完全保持不变）；类型清单从 RULE_MODEL 派生，
  // i18n 键按 `ruleSummaryType<PascalCase>` 约定生成，避免再维护第二份枚举。
  var LOCK_TYPE_TEXT_KEYS = (function () {
    var out = {};
    var types = root.LOCK_TYPE || {};
    Object.keys(types).forEach(function (k) {
      var v = types[k];
      if (!v) return;
      out[v] = "ruleSummaryType" + v.charAt(0) + v.slice(1).toLowerCase();
    });
    return out;
  })();

  function _lockTypeOf(rule) {
    var lt = String((rule && rule.lockType) || "").toUpperCase();
    return LOCK_TYPE_TEXT_KEYS[lt] ? lt : "";
  }

  function _typeTextOf(lockType, opts) {
    if (!lockType) return "";
    return _t(opts, LOCK_TYPE_TEXT_KEYS[lockType]);
  }

  function _pomodoroNumbers(rule) {
    var c = isObj(rule.pomodoro) ? rule.pomodoro : {};
    var period = numOrNull(c.periodMins);
    if (period == null || period < 5) period = 25;
    if (period > 1440) period = 1440;
    var allow = numOrNull(c.allowMins);
    if (allow == null) allow = Math.min(20, period - 1);
    if (allow < 1) allow = 1;
    if (allow >= period) allow = period - 1;
    return { periodMins: period, allowMins: allow, startAt: String(c.startAt || "00:00") };
  }

  function _gateNumbers(rule) {
    var c = isObj(rule.gate) ? rule.gate : {};
    var seconds = numOrNull(c.seconds);
    if (seconds == null || seconds < 1) seconds = 10;
    if (seconds > 3600) seconds = 3600;
    var inc = numOrNull(c.incrementSeconds);
    if (inc == null || inc < 0) inc = 0;
    if (inc > 600) inc = 600;
    return {
      seconds: seconds,
      incrementSeconds: inc,
      showDigits: c.showDigits !== false,
      reopen: typeof root.normalizeGateReopen === "function"
        ? root.normalizeGateReopen(c.reopen) : "every",
    };
  }

  function _gateReopenSuffix(reopen, opts) {
    if (reopen === "stay") return _t(opts, "ruleSummaryGateReopenStay");
    if (reopen === "once") return _t(opts, "ruleSummaryGateReopenOnce");
    return "";
  }

  function _scheduleDirection(rule) {
    var c = isObj(rule.schedule) ? rule.schedule : {};
    return String(c.direction || "").toLowerCase() === "allow" ? "allow" : "lock";
  }

  function _timedNumbers(rule) {
    var c = isObj(rule.timed) ? rule.timed : {};
    var dur = numOrNull(c.durationMins);
    if (dur == null || dur < 1) dur = 60;
    if (dur > 1440) dur = 1440;
    return {
      scheduled: c.scheduled !== false,
      startAt: String(c.startAt || "22:00"),
      durationMins: dur,
      days: Array.isArray(c.days) ? c.days : null,
    };
  }

  function _contentNumbers(rule) {
    var c = isObj(rule.content) ? rule.content : {};
    var sf = isObj(c.scrollFriction) ? c.scrollFriction : {};
    var keywords = (Array.isArray(c.keywords) ? c.keywords : []).map(function (k) {
      return String(k == null ? "" : k).trim().toLowerCase();
    }).filter(function (k) { return k.length >= 2; });
    var screens = numOrNull(sf.screens);
    if (screens == null || screens < 1) screens = 3;
    if (screens > 50) screens = 50;
    var daily = numOrNull(sf.dailyScreens);
    if (daily == null || daily < 0) daily = screens * 5;
    if (daily > 10000) daily = 10000;
    var loads = numOrNull(sf.dailyLoads);
    if (loads == null || loads < 0) loads = 0;
    if (loads > 10000) loads = 10000;
    return {
      keywords: keywords, scrollEnabled: sf.enabled === true,
      screens: screens, dailyScreens: daily, dailyLoads: loads,
    };
  }

  function _limitMinutes(rule) {
    var c = isObj(rule.limit) ? rule.limit : {};
    var m = numOrNull(c.dailyMins);
    if (m == null || m < 1) m = 30;
    if (m > 1440) m = 1440;
    return m;
  }

  function _lockTypePhrase(rule, opts) {
    var lockType = _lockTypeOf(rule);
    if (lockType === "POMODORO") {
      var p = _pomodoroNumbers(rule);
      return _t(opts, "ruleSummaryModelPomodoro", [p.periodMins, p.allowMins, p.startAt]);
    }
    if (lockType === "GATE") {
      var g = _gateNumbers(rule);
      var gateText = g.incrementSeconds > 0
        ? _t(opts, "ruleSummaryModelGate", [g.seconds, g.incrementSeconds])
        : _t(opts, "ruleSummaryModelGateNoInc", [g.seconds]);
      return gateText + _gateReopenSuffix(g.reopen, opts);
    }
    if (lockType === "SCHEDULE") {
      var dir = _scheduleDirection(rule);
      var count = (Array.isArray(rule.segments) ? rule.segments : []).filter(function (s) {
        return s && s.kind === "daily" && !(Array.isArray(s.days) && !s.days.length);
      }).length;
      var dirText = _t(opts, dir === "allow"
        ? "ruleSummaryModelScheduleAllow" : "ruleSummaryModelScheduleLock");
      return _t(opts, "ruleSummaryModelSchedule", [count, dirText]);
    }
    if (lockType === "TIMED") {
      var t = _timedNumbers(rule);
      if (!t.scheduled) return _t(opts, "ruleSummaryModelTimedManual", [t.durationMins]);
      var text = _t(opts, "ruleSummaryModelTimed", [t.startAt, t.durationMins]);
      if (Array.isArray(t.days) && t.days.length) text = _daysText(t.days, opts) + " " + text;
      return text;
    }
    if (lockType === "LIMIT") {
      return _t(opts, "ruleSummaryModelLimit", [_limitMinutes(rule)]);
    }
    if (lockType === "CONTENT") {
      var cc = _contentNumbers(rule);
      var parts = [];
      if (cc.keywords.length) parts.push(_t(opts, "ruleSummaryModelContentKw", [cc.keywords.length]));
      if (cc.scrollEnabled) {
        parts.push(_t(opts, "ruleSummaryModelContentScroll", [cc.screens]));
        if (cc.dailyScreens > 0) parts.push(_t(opts, "ruleSummaryModelContentDaily", [cc.dailyScreens]));
        if (cc.dailyLoads > 0) parts.push(_t(opts, "ruleSummaryModelContentLoads", [cc.dailyLoads]));
      }
      return parts.join(" · ") || _t(opts, "ruleSummaryModelContentEmpty");
    }
    return "";
  }

  // ── 时间格式化 ──────────────────────────────────────────────────────
  function _tzParts(ts, tz) {
    if (root.ruleTzParts) return root.ruleTzParts(ts, tz);
    var d = new Date(ts);
    if (isNaN(d.getTime())) return null;
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      dateKey: d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()),
    };
  }

  function formatClock(ts, timezone) {
    var t = numOrNull(ts);
    if (t == null) return "";
    var p = _tzParts(t, timezone);
    if (!p) return "";
    return pad2(p.hour) + ":" + pad2(p.minute);
  }

  // 剩余时间短文案；opts.t 存在时走语言包（英文用 h/min/s）。
  function formatDuration(ms, opts) {
    if (ms == null || ms === "" || typeof ms === "boolean") return "";
    var n = Number(ms);
    if (!isFinite(n)) return "";
    var totalSec = n <= 0 ? 0 : Math.ceil(n / 1000);
    var hours = Math.floor(totalSec / 3600);
    var mins = Math.floor((totalSec % 3600) / 60);
    var secs = totalSec % 60;
    if (hours > 0) {
      if (mins > 0) return _t(opts, "ruleSummaryDurationHourMin", [hours, mins]);
      return _t(opts, "ruleSummaryDurationHour", [hours]);
    }
    if (mins > 0) {
      if (secs > 0) return _t(opts, "ruleSummaryDurationMinSec", [mins, secs]);
      return _t(opts, "ruleSummaryDurationMin", [mins]);
    }
    return _t(opts, "ruleSummaryDurationSec", [secs]);
  }

  var DAY_KEYS = [
    "ruleSummaryDayMon", "ruleSummaryDayTue", "ruleSummaryDayWed", "ruleSummaryDayThu",
    "ruleSummaryDayFri", "ruleSummaryDaySat", "ruleSummaryDaySun"
  ];
  function _daysText(days, opts) {
    if (!Array.isArray(days) || !days.length) return "";
    return days.map(function (d) {
      var n = Number(d);
      return _t(opts, DAY_KEYS[n - 1] || "ruleSummaryDaySun");
    }).join(_p(opts, "list"));
  }

  function _dateClock(ts, tz) {
    var t = numOrNull(ts);
    if (t == null) return null;
    var p = _tzParts(t, tz);
    if (!p) return null;
    return {
      dateKey: p.dateKey,
      monthDay: pad2(p.month) + "-" + pad2(p.day),
      clock: pad2(p.hour) + ":" + pad2(p.minute),
    };
  }

  // 单个段的时段文案（不含「每天」，由摘要模板决定是否加）。
  // opts.timezone 缺省时用段自带时区 / 宿主本地。
  function formatTimeRange(seg, opts) {
    opts = opts || {};
    var s = _normSeg(seg);
    if (!s) return "";
    var tz = opts.timezone || s.timezone || undefined;
    if (s.kind === "daily") {
      var range = s.start + "–" + s.end;
      var days = _daysText(s.days, opts);
      return days ? days + " " + range : range;
    }
    if (s.kind === "dates") {
      var dates = Array.isArray(s.dates) ? s.dates : [];
      if (!dates.length) return "";
      var head = String(dates[0]).slice(5) + " " + s.start + "–" + s.end;
      if (dates.length > 1) head = _t(opts, "ruleSummaryDatesMore", [head, dates.length]);
      return head;
    }
    if (s.kind === "once") {
      var a = _dateClock(s.startAt, tz);
      var b = _dateClock(s.endAt, tz);
      if (!a || !b) return "";
      if (a.dateKey === b.dateKey) return a.monthDay + " " + a.clock + "–" + b.clock;
      return a.monthDay + " " + a.clock + "–" + b.monthDay + " " + b.clock;
    }
    if (s.kind === "periodic") {
      var plan = _periodicPlan(s, opts);
      return s.startAt ? _t(opts, "ruleSummaryPeriodicFrom", [s.startAt, plan]) : plan;
    }
    return "";
  }

  // ── 摘要 ────────────────────────────────────────────────────────────
  function _targetsText(rule, opts) {
    var out = [];
    var targets = Array.isArray(rule.targets) ? rule.targets : [];
    targets.forEach(function (t) {
      var v = t && (t.label || t.value);
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    var text = out.length ? out.join(_p(opts, "list")) : _t(opts, "ruleSummaryObjectUnknown");
    var ex = Array.isArray(rule.exceptions) ? rule.exceptions : [];
    if (ex.length) {
      var exNames = [];
      ex.forEach(function (t) {
        var v = t && (t.label || t.value);
        if (v && exNames.indexOf(v) < 0) exNames.push(v);
      });
      if (exNames.length) text += _t(opts, "ruleSummaryExceptions", [exNames.join(_p(opts, "list"))]);
    }
    return text;
  }

  function _periodicSegment(rule) {
    var segs = Array.isArray(rule.segments) ? rule.segments : [];
    for (var i = 0; i < segs.length; i++) {
      if (segs[i] && segs[i].kind === "periodic") return segs[i];
    }
    return null;
  }

  function _periodicPlan(seg, opts) {
    var phases = Array.isArray(seg.phases) ? seg.phases : [];
    var parts = phases.map(function (p) {
      if (p.kind === "focus") return _t(opts, "ruleSummaryPhaseFocus", [p.durationMins]);
      if (p.kind === "short_break") return _t(opts, "ruleSummaryPhaseShortBreak", [p.durationMins]);
      if (p.kind === "long_break") return _t(opts, "ruleSummaryPhaseLongBreak", [p.durationMins]);
      return _t(opts, "ruleSummaryPhaseCustom", [p.name || p.kind || "", p.durationMins]);
    });
    var text = parts.join(" → ");
    if (seg.longBreakEvery > 0 && isObj(seg.longBreak)) {
      text += _p(opts, "comma") + _t(opts, "ruleSummaryLongBreakEvery", [seg.longBreakEvery, seg.longBreak.durationMins]);
    }
    if (seg.deadline) text += _p(opts, "comma") + _t(opts, "ruleSummaryDeadline", [seg.deadline]);
    return text;
  }

  function _stateSegments(rule, state) {
    var segs = Array.isArray(rule.segments) ? rule.segments : [];
    return segs.filter(function (s) {
      if (!s || s.kind === "periodic" || s.state !== state) return false;
      // days=[] = 永不生效，摘要里不能当成「每天」写出来
      if (s.kind === "daily" && Array.isArray(s.days) && !s.days.length) return false;
      return true;
    });
  }

  function _scheduleText(segs, opts) {
    var allDaily = segs.length > 0 && segs.every(function (s) {
      return s.kind === "daily" && !s.days;
    });
    var text = segs.map(function (s) {
      return formatTimeRange(s, opts);
    }).filter(Boolean).join(_p(opts, "list"));
    return { daily: allDaily, text: text };
  }

  function _modelPhrase(rule, opts) {
    if (rule.timeModel === "PERIODIC") {
      var pseg = _periodicSegment(rule);
      if (pseg) return _periodicPlan(pseg, opts);
    }
    var objectText = _targetsText(rule, opts);
    if (rule.defaultState === "BLOCK") {
      var allow = _stateSegments(rule, "ALLOW");
      if (!allow.length) return _t(opts, "ruleSummaryWhitelistNoSegments", [objectText]);
      var allowWrap = _scheduleText(allow, opts);
      return _t(opts, allowWrap.daily ? "ruleSummaryWhitelistDaily" : "ruleSummaryWhitelist",
        [allowWrap.text, objectText]);
    }
    var block = _stateSegments(rule, "BLOCK");
    if (!block.length) return _t(opts, "ruleSummaryBlacklistNoSegments", [objectText]);
    var blockWrap = _scheduleText(block, opts);
    return _t(opts, blockWrap.daily ? "ruleSummaryBlacklistDaily" : "ruleSummaryBlacklist",
      [blockWrap.text, objectText]);
  }

  function _inactiveReason(rule, tr, opts) {
    if (rule.enabled === false) return _t(opts, "ruleSummaryInactiveDisabled");
    var reason = String(tr.reason || "").toUpperCase();
    if (reason === "DISABLED") return _t(opts, "ruleSummaryInactiveDisabled");
    if (reason === "EFFECTIVE_FROM") return _t(opts, "ruleSummaryInactiveNotStarted");
    if (reason === "EFFECTIVE_TO") return _t(opts, "ruleSummaryInactiveExpired");
    if (reason === "CONFIG_ERROR") return _t(opts, "ruleSummaryInactiveConfig");
    return _t(opts, "ruleSummaryInactiveUnknown");
  }

  function _phaseLength(phase, now, opts) {
    if (!phase || phase.endsAt == null || now == null) return null;
    return formatDuration(Number(phase.endsAt) - now, opts);
  }

  function _phaseTail(phase, now, opts) {
    var name = phase.name || "";
    var remain = _phaseLength(phase, now, opts);
    if (remain != null) return _t(opts, "ruleSummaryPhaseTail", [phase.cycle, name, remain]);
    return _t(opts, "ruleSummaryPhaseTailNoRemain", [phase.cycle, name]);
  }

  function _boundaryText(key, plainKey, ts, tz, now, opts) {
    var clock = formatClock(ts, tz);
    if (now != null) return _t(opts, key, [clock, formatDuration(Number(ts) - now, opts)]);
    return _t(opts, plainKey, [clock]);
  }

  function _nextChangeText(rule, tr, state, anomaly, tz, now, opts) {
    if (anomaly) return _t(opts, "ruleSummaryAnomalyText");
    if (state === "INACTIVE") return _inactiveReason(rule, tr, opts);
    if (rule.timeModel === "PERIODIC" && isObj(tr.phase) && tr.phase.endsAt != null) {
      return _boundaryText("ruleSummaryPhaseEnd", "ruleSummaryPhaseEndPlain",
        tr.phase.endsAt, tz, now, opts);
    }
    if (state === "BLOCK") {
      if (tr.naturalUnlockAt != null) {
        return _boundaryText("ruleSummaryNextUnlock", "ruleSummaryNextUnlockPlain",
          tr.naturalUnlockAt, tz, now, opts);
      }
      if (tr.nextChangeAt != null) {
        return _boundaryText("ruleSummaryNextChange", "ruleSummaryNextChangePlain",
          tr.nextChangeAt, tz, now, opts);
      }
      return _t(opts, "ruleSummaryNoAutoUnlock");
    }
    if (tr.nextChangeAt != null) {
      return _boundaryText("ruleSummaryNextBlock", "ruleSummaryNextBlockPlain",
        tr.nextChangeAt, tz, now, opts);
    }
    return _t(opts, "ruleSummaryNoAutoChange");
  }

  var METHOD_KEYS = {
    password: "ruleSummaryMethodPassword",
    payment_mock: "ruleSummaryMethodPaymentMock",
    timed_exemption: "ruleSummaryMethodTimedExemption",
    admin: "ruleSummaryMethodAdmin",
  };

  function _unlockText(rule, tr, now, opts) {
    // 普通规则也可以开提前解锁；只有「没有解锁能力」才显示「无提前解锁」。
    var u = rule.unlockConfig;
    if (!u || !u.enabled || !Array.isArray(u.methods) || !u.methods.length) {
      return _t(opts, "ruleSummaryUnlockNone");
    }
    var methods = u.methods.map(function (m) {
      return _t(opts, METHOD_KEYS[m] || "ruleSummaryMethodPassword");
    }).join(" / ");
    var info = isObj(opts.unlock) ? opts.unlock : (isObj(tr.unlock) ? tr.unlock : {});
    var remaining = info.remainingToday != null ? Number(info.remainingToday) : null;
    if (remaining == null) {
      var used = info.successCountToday != null
        ? Number(info.successCountToday)
        : (opts.successCountToday != null ? Number(opts.successCountToday) : 0);
      remaining = Number(u.dailyLimit) - (isFinite(used) ? used : 0);
    }
    if (!(Number(u.dailyLimit) > 0) || !isFinite(remaining) || remaining <= 0) {
      return _t(opts, "ruleSummaryUnlockExhausted", [methods]);
    }
    var cooldownUntil = numOrNull(info.cooldownUntil);
    if (now != null && cooldownUntil != null && cooldownUntil > now) {
      return _t(opts, "ruleSummaryUnlockCooldown",
        [methods, formatDuration(cooldownUntil - now, opts)]);
    }
    return _t(opts, "ruleSummaryUnlockRemaining", [methods, remaining]);
  }

  function buildRuleSummary(rule, timeResult, opts) {
    opts = isObj(opts) ? opts : {};
    var r = _norm(rule);
    if (!r) {
      return { badge: "", summary: "", status: "", nextChangeText: "", unlockText: "", overrideText: "", statusKey: "" };
    }
    // 内容屏蔽：不拦页面，时间层对它永远是 INACTIVE；这里单独给卡片文案。
    if (_lockTypeOf(r) === "CONTENT") {
      var cOn = r.enabled !== false;
      var cPhrase = _lockTypePhrase(r, opts);
      var cType = _typeTextOf("CONTENT", opts);
      var cBadge = cType + " · " + _t(opts, "ruleSummaryBadgeNone");
      var cTargets = (Array.isArray(r.targets) && r.targets.length) ? _p(opts, "open") + _targetsText(r, opts) + _p(opts, "close") : "";
      var cTail = cOn ? _t(opts, "ruleSummaryStatusContent") : _t(opts, "ruleSummaryStatusContentOff");
      return {
        badge: cBadge,
        summary: cBadge + _p(opts, "colon") + cPhrase + cTargets + _p(opts, "semi") + cTail,
        status: cTail,
        nextChangeText: "",
        unlockText: _t(opts, "ruleSummaryUnlockNone"),
        overrideText: _t(opts, "ruleSummaryBadgeNone"),
        statusKey: cOn ? STATUS_KEY.ALLOW : STATUS_KEY.INACTIVE,
        lockType: "CONTENT",
        typeText: cType,
      };
    }
    var tr = isObj(timeResult) ? timeResult : {};
    var state = String(tr.state || "").toUpperCase();
    if (state !== "ALLOW" && state !== "BLOCK" && state !== "INACTIVE") {
      state = r.enabled === false ? "INACTIVE" : r.defaultState;
    }
    var anomaly = !!tr.anomaly || String(tr.reason || "").toUpperCase() === "TIME_ANOMALY";
    if (anomaly) state = "BLOCK";

    var tz = opts.timezone;
    if (!tz && opts.clock && typeof opts.clock.timezone === "function") tz = opts.clock.timezone();
    var now = numOrNull(opts.now);
    if (now == null && opts.clock && typeof opts.clock.now === "function") {
      now = numOrNull(opts.clock.now());
    }

    var cfg = _overrideCfg(r);
    var lockType = _lockTypeOf(r);
    var typeText = _typeTextOf(lockType, opts);
    var overrideBadge = _t(opts, _badgeKeyOf(cfg.mode));
    // 阶段 2 卡片徽章 = 类型名 + 突破档位；旧规则（lockType 空）保持只有档位。
    var badge = typeText ? typeText + " · " + overrideBadge : overrideBadge;
    var status = state === "BLOCK" ? _t(opts, "ruleSummaryStatusBlocking")
      : state === "ALLOW" ? _t(opts, "ruleSummaryStatusAllowing")
        : _t(opts, "ruleSummaryStatusInactive");
    var statusKey = state === "BLOCK" ? STATUS_KEY.BLOCK
      : state === "ALLOW" ? STATUS_KEY.ALLOW : STATUS_KEY.INACTIVE;

    var phrase = lockType ? _lockTypePhrase(r, opts) : _modelPhrase(r, opts);
    var nextChangeText = _nextChangeText(r, tr, state, anomaly, tz, now, opts);
    var unlockText = _unlockText(r, tr, now, opts);
    var earlyUntil = numOrNull(tr.grantUntil != null ? tr.grantUntil : (tr.grant && tr.grant.until));
    if (!anomaly && earlyUntil != null) {
      // 提前解锁时「下一切换」是 grant 到期；不要用 ALLOW 的默认「X 起拦截」文案
      //（07:00 自然放行时那会写成「07:00 起拦截」，是反的）。
      nextChangeText = _t(opts, "ruleSummaryEarlyUnlock", [formatClock(earlyUntil, tz)]);
    }

    var summary = badge + (phrase ? _p(opts, "colon") + phrase : "");
    if (lockType && Array.isArray(r.targets) && r.targets.length) {
      summary += _p(opts, "open") + _targetsText(r, opts) + _p(opts, "close");
    }
    if (anomaly) {
      summary += _p(opts, "semi") + _t(opts, "ruleSummaryAnomalyTail");
    } else if (state === "INACTIVE") {
      summary += _p(opts, "semi") + _t(opts, "ruleSummaryInactiveTail", [_inactiveReason(r, tr, opts)]);
    } else if (r.timeModel === "PERIODIC" && isObj(tr.phase)) {
      summary += _p(opts, "semi") + _phaseTail(tr.phase, now, opts);
    } else {
      summary += _p(opts, "semi") + _t(opts, "ruleSummaryStateTail", [status, nextChangeText]);
    }

    return {
      badge: badge,
      summary: summary,
      status: status,
      nextChangeText: nextChangeText,
      unlockText: unlockText,
      overrideText: _overrideTextOf(cfg.mode, cfg.reasonMinChars, opts),
      statusKey: statusKey,
      lockType: lockType,
      typeText: typeText,
    };
  }

  // ── 时间轴（当日 24h 投影）──────────────────────────────────────────
  function _activeDaily(seg, ts, tz) {
    var today = root.localDateKey(ts, tz);
    var mins = root.localMinutes(ts, tz);
    var start = root.hhmmToMins(seg.start);
    var end = root.hhmmToMins(seg.end);
    if (start < 0 || end < 0) return false;
    if (start === end) return true; // 00:00–00:00 = 全天
    var days = seg.days;
    if (end > start) {
      var dowToday = root.localIsoDow(today);
      return (!days || days.indexOf(dowToday) >= 0) && mins >= start && mins < end;
    }
    var startedToday = (!days || days.indexOf(root.localIsoDow(today)) >= 0) && mins >= start;
    var yKey = root.addDaysKey(today, -1);
    var startedYesterday = (!days || days.indexOf(root.localIsoDow(yKey)) >= 0) && mins < end;
    return startedToday || startedYesterday;
  }

  function _dateWindow(dateKey, startMins, endMins, tz) {
    if (startMins === endMins) {
      return {
        startAt: root.epochForLocal(dateKey, 0, tz),
        endAt: root.epochForLocal(root.addDaysKey(dateKey, 1), 0, tz),
      };
    }
    if (endMins > startMins) {
      return {
        startAt: root.epochForLocal(dateKey, startMins, tz),
        endAt: root.epochForLocal(dateKey, endMins, tz),
      };
    }
    return {
      startAt: root.epochForLocal(dateKey, startMins, tz),
      endAt: root.epochForLocal(root.addDaysKey(dateKey, 1), endMins, tz),
    };
  }

  function _activeDates(seg, ts, tz) {
    var dates = Array.isArray(seg.dates) ? seg.dates : [];
    var start = root.hhmmToMins(seg.start);
    var end = root.hhmmToMins(seg.end);
    if (start < 0 || end < 0) return false;
    for (var i = 0; i < dates.length; i++) {
      var w = _dateWindow(dates[i], start, end, tz);
      if (ts >= w.startAt && ts < w.endAt) return true;
    }
    return false;
  }

  // 一次周期会话的阶段时间线（秒/毫秒精确，不含暂停 / 休眠的宿主运行态）。
  function _periodicTimeline(seg, dateKey, tz) {
    var startMins = root.hhmmToMins(seg.startAt);
    if (startMins < 0) return [];
    var sessionStart = root.epochForLocal(dateKey, startMins, tz);
    var deadlineAt = null;
    if (seg.deadline) {
      var dm = root.hhmmToMins(seg.deadline);
      if (dm >= 0) {
        deadlineAt = root.epochForLocal(dateKey, dm, tz);
        if (deadlineAt <= sessionStart) deadlineAt += DAY_MS; // 跨天截止
      }
    }
    var phases = Array.isArray(seg.phases) ? seg.phases : [];
    if (!phases.length) return [];
    var cycles = Math.max(1, Number(seg.cycles) || 1);
    var out = [];
    var t = sessionStart;
    var index = 0;
    for (var c = 1; c <= cycles; c++) {
      for (var i = 0; i < phases.length; i++) {
        var p = phases[i];
        var dur = Math.max(1, Number(p.durationMins) || 1) * 60000;
        out.push({
          cycle: c,
          index: index++,
          name: p.name || "",
          kind: p.kind || "custom",
          state: p.state === "ALLOW" ? "ALLOW" : "BLOCK",
          startAt: t,
          endAt: t + dur,
          durationMins: Number(p.durationMins) || 1,
        });
        t += dur;
      }
      if (seg.longBreakEvery > 0 && isObj(seg.longBreak) && c % seg.longBreakEvery === 0) {
        var lb = seg.longBreak;
        var lbDur = Math.max(1, Number(lb.durationMins) || 1) * 60000;
        out.push({
          cycle: c,
          index: index++,
          name: lb.name || "",
          kind: "long_break",
          state: lb.state === "ALLOW" ? "ALLOW" : "BLOCK",
          startAt: t,
          endAt: t + lbDur,
          durationMins: Number(lb.durationMins) || 1,
        });
        t += lbDur;
      }
    }
    if (deadlineAt != null) {
      out.forEach(function (p) { p.endAt = Math.min(p.endAt, deadlineAt); });
    }
    return out.filter(function (p) { return p.startAt < p.endAt; });
  }

  function _periodicPhaseAt(seg, ts, tz) {
    var key = root.localDateKey(ts, tz);
    var dates = [key];
    if (seg.crossDay) {
      dates.push(root.addDaysKey(key, -1));
      dates.push(root.addDaysKey(key, -2));
    }
    for (var d = 0; d < dates.length; d++) {
      var tl = _periodicTimeline(seg, dates[d], tz);
      for (var i = 0; i < tl.length; i++) {
        if (ts >= tl[i].startAt && ts < tl[i].endAt) {
          // 时间层 phase 契约字段是 endsAt（§2.3）
          return Object.assign({}, tl[i], { endsAt: tl[i].endAt });
        }
      }
    }
    return null;
  }

  function _segmentStateAt(seg, ts, tz) {
    if (!seg) return null;
    if (seg.kind === "once") {
      if (ts >= seg.startAt && ts < seg.endAt) return { state: seg.state };
      return null;
    }
    if (seg.kind === "daily") {
      return _activeDaily(seg, ts, tz) ? { state: seg.state } : null;
    }
    if (seg.kind === "dates") {
      return _activeDates(seg, ts, tz) ? { state: seg.state } : null;
    }
    if (seg.kind === "periodic") {
      var phase = _periodicPhaseAt(seg, ts, tz);
      return phase ? { state: phase.state, phase: phase } : null;
    }
    return null;
  }

  // §2.2 合成：任一 BLOCK → BLOCK；否则任一 ALLOW → ALLOW；否则 defaultState。
  function _stateAt(rule, ts, tz) {
    var hits = [];
    (Array.isArray(rule.segments) ? rule.segments : []).forEach(function (seg) {
      var hit = _segmentStateAt(seg, ts, tz);
      if (hit) hits.push({ seg: seg, state: hit.state, phase: hit.phase || null });
    });
    var blocks = hits.filter(function (h) { return h.state === "BLOCK"; });
    if (blocks.length) {
      return {
        state: "BLOCK",
        segmentId: blocks[0].seg.id || null,
        label: blocks[0].seg.label || (blocks[0].phase && blocks[0].phase.name) || "",
      };
    }
    var allows = hits.filter(function (h) { return h.state === "ALLOW"; });
    if (allows.length) {
      return {
        state: "ALLOW",
        segmentId: allows[0].seg.id || null,
        label: allows[0].seg.label || (allows[0].phase && allows[0].phase.name) || "",
      };
    }
    return { state: rule.defaultState, segmentId: null, label: "" };
  }

  function _addBound(acc, ts, lo, hi) {
    var n = numOrNull(ts);
    if (n == null || n <= lo || n >= hi) return;
    acc.push(n);
  }

  function _collectBoundaries(rule, lo, hi, tz) {
    var todayKey = root.localDateKey(lo, tz);
    var yKey = root.addDaysKey(todayKey, -1);
    var acc = [lo, hi];
    (Array.isArray(rule.segments) ? rule.segments : []).forEach(function (seg) {
      if (!seg) return;
      if (seg.kind === "daily") {
        var sm = root.hhmmToMins(seg.start);
        var em = root.hhmmToMins(seg.end);
        if (sm < 0 || em < 0 || sm === em) return;
        var cross = em <= sm;
        var todayWin = _dateWindow(todayKey, sm, em, tz);
        _addBound(acc, todayWin.startAt, lo, hi);
        _addBound(acc, todayWin.endAt, lo, hi);
        if (cross) {
          // 昨天开始的跨天段：结束边界落在今天
          _addBound(acc, root.epochForLocal(todayKey, em, tz), lo, hi);
        }
        // 昨晚的跨天段还要覆盖今天 00:00 起的整段，起点在 lo 之前，不必再加
        return;
      }
      if (seg.kind === "once") {
        _addBound(acc, seg.startAt, lo, hi);
        _addBound(acc, seg.endAt, lo, hi);
        return;
      }
      if (seg.kind === "dates") {
        var startM = root.hhmmToMins(seg.start);
        var endM = root.hhmmToMins(seg.end);
        if (startM < 0 || endM < 0) return;
        (Array.isArray(seg.dates) ? seg.dates : []).forEach(function (d) {
          var w = _dateWindow(d, startM, endM, tz);
          _addBound(acc, w.startAt, lo, hi);
          _addBound(acc, w.endAt, lo, hi);
        });
        return;
      }
      if (seg.kind === "periodic") {
        [todayKey, yKey].forEach(function (d, idx) {
          if (idx === 1 && !seg.crossDay) return;
          _periodicTimeline(seg, d, tz).forEach(function (p) {
            _addBound(acc, p.startAt, lo, hi);
            _addBound(acc, p.endAt, lo, hi);
          });
        });
      }
    });
    acc = acc.filter(function (v, i) { return acc.indexOf(v) === i; });
    acc.sort(function (a, b) { return a - b; });
    return acc;
  }

  function _currentPhase(rule, now, tz) {
    if (rule.enabled === false) return null;
    var segs = Array.isArray(rule.segments) ? rule.segments : [];
    for (var i = 0; i < segs.length; i++) {
      if (segs[i] && segs[i].kind === "periodic") {
        var p = _periodicPhaseAt(segs[i], now, tz);
        if (p) return p;
      }
    }
    return null;
  }

  // 番茄钟：当日 24h 投影边界。墙钟口径 pos = ((tod - anchor) mod 1440) mod period；
  // 边界出现在 pos==0 与 pos==allow 处（从 elapsed 反推 tod，跨天尾巴也覆盖）。
  function _pomodoroBoundaries(rule, startAt, endAt, tz) {
    var cfg = _pomodoroNumbers(rule);
    var anchor = root.hhmmToMins(cfg.startAt);
    if (anchor < 0) anchor = 0;
    var dayKey = root.localDateKey(startAt, tz);
    var acc = [startAt, endAt];
    function addTod(todMins) {
      var m = ((Math.round(todMins) % 1440) + 1440) % 1440;
      if (m === 0) return; // 与 startAt / endAt 重合
      var ep = root.epochForLocal(dayKey, m, tz);
      if (ep > startAt && ep < endAt) acc.push(ep);
    }
    for (var elapsed = 0; elapsed < 1440; elapsed += cfg.periodMins) {
      addTod(anchor + elapsed);
      if (elapsed + cfg.allowMins < 1440) addTod(anchor + elapsed + cfg.allowMins);
    }
    acc = acc.filter(function (v, i) { return acc.indexOf(v) === i; });
    acc.sort(function (a, b) { return a - b; });
    return acc;
  }

  function _pomodoroStateAt(rule, ts, tz) {
    var cfg = _pomodoroNumbers(rule);
    var anchor = root.hhmmToMins(cfg.startAt);
    if (anchor < 0) anchor = 0;
    var mins = root.localMinutes(ts, tz);
    var elapsed = ((mins - anchor) % 1440 + 1440) % 1440;
    var pos = elapsed % cfg.periodMins;
    return { state: pos < cfg.allowMins ? "ALLOW" : "BLOCK", segmentId: null, label: "" };
  }

  function buildTimelineModel(rule, clock, opts) {
    opts = isObj(opts) ? opts : {};
    var empty = { startAt: 0, endAt: 0, segments: [], cursor: 0, phase: null, cycle: null, overrideMode: null, overrideText: "" };
    var r = _norm(rule);
    if (!r) return empty;
    var tz = opts.timezone;
    if (!tz && clock && typeof clock.timezone === "function") tz = clock.timezone();
    var now = numOrNull(opts.now);
    if (now == null) now = clock && typeof clock.now === "function" ? numOrNull(clock.now()) : null;
    if (now == null) return empty;
    var todayKey = root.localDateKey(now, tz);
    var startAt = root.epochForLocalDateStart(todayKey, tz);
    var endAt = root.epochForLocalDateStart(root.addDaysKey(todayKey, 1), tz);
    var lockType = _lockTypeOf(r);
    var typeText = _typeTextOf(lockType, opts);
    var cfg = _overrideCfg(r);
    var stateAt = typeof opts.stateAt === "function" ? opts.stateAt : null;
    var meta = {
      startAt: startAt,
      endAt: endAt,
      cursor: now,
      phase: null,
      cycle: null,
      lockType: lockType,
      typeText: typeText,
      overrideMode: cfg.mode,
      overrideText: _overrideTextOf(cfg.mode, cfg.reasonMinChars, opts),
    };
    // 闸门 / 限定时间 / 内容屏蔽没有可投影的时间窗：返回空时间轴（UI 据此隐藏时间轴）。
    if (lockType === "GATE" || lockType === "LIMIT" || lockType === "CONTENT") {
      meta.segments = [];
      meta.hasTimeline = false;
      return meta;
    }
    var bounds = lockType === "POMODORO"
      ? _pomodoroBoundaries(r, startAt, endAt, tz)
      : _collectBoundaries(r, startAt, endAt, tz);
    var segments = [];
    for (var i = 0; i < bounds.length - 1; i++) {
      var s = bounds[i];
      var e = bounds[i + 1];
      if (!(e > s)) continue;
      var info;
      if (stateAt) {
        // 权威判定注入：只取 BLOCK/ALLOW；INACTIVE 投影成默认状态
        var st = String(stateAt(s) || "").toUpperCase();
        info = (st === "BLOCK" || st === "ALLOW")
          ? { state: st, segmentId: null, label: "" }
          : { state: r.defaultState, segmentId: null, label: "" };
      } else if (lockType === "POMODORO") {
        info = _pomodoroStateAt(r, s, tz);
      } else {
        info = _stateAt(r, s, tz);
      }
      var prev = segments[segments.length - 1];
      if (prev && prev.state === info.state && prev.segmentId === (info.segmentId || null)) {
        prev.endAt = e;
        continue;
      }
      var label = info.label || _t(opts,
        info.state === "BLOCK" ? "ruleTimelineBlock" : "ruleTimelineAllow");
      segments.push({
        state: info.state,
        startAt: s,
        endAt: e,
        label: label,
        segmentId: info.segmentId || null,
      });
    }
    var phase = lockType ? null : _currentPhase(r, now, tz);
    return {
      startAt: startAt,
      endAt: endAt,
      segments: segments,
      cursor: now,
      phase: phase,
      cycle: phase ? phase.cycle : null,
      lockType: lockType,
      typeText: typeText,
      hasTimeline: true,
      overrideMode: cfg.mode,
      overrideText: _overrideTextOf(cfg.mode, cfg.reasonMinChars, opts),
    };
  }

  // ── 当前生效规则面板（§7.4）─────────────────────────────────────────
  function _targetLabel(target, rule) {
    if (typeof target === "string" && target) return target;
    if (isObj(target)) {
      if (target.label) return String(target.label);
      if (target.value) return String(target.value);
      if (target.host) return String(target.host);
    }
    if (rule && Array.isArray(rule.targets) && rule.targets.length) {
      var t = rule.targets[0];
      return String(t.label || t.value || "");
    }
    return "";
  }

  function _entryDetail(entry, opts) {
    if (!isObj(entry)) return null;
    if (entry.rule) {
      // compose 的判定明细把状态字段拍平在 entry 上（同时挂着 rule）；
      // 摘要页也可能传 { rule, timeResult }。两种都吃。
      var rule = _norm(entry.rule);
      var tr = isObj(entry.timeResult) ? entry.timeResult : entry;
      var cfg = _overrideCfg(rule);
      var lockType = _lockTypeOf(rule);
      return {
        target: _targetLabel(entry.target, rule),
        ruleName: rule ? rule.name : "",
        lockType: lockType,
        typeText: _typeTextOf(lockType, opts),
        overrideMode: cfg.mode,
        overrideReasonMinChars: cfg.reasonMinChars,
        state: String(tr.state || "").toUpperCase() || (rule && rule.enabled === false ? "INACTIVE" : (rule ? rule.defaultState : "INACTIVE")),
        naturalUnlockAt: numOrNull(tr.naturalUnlockAt),
        nextChangeAt: numOrNull(tr.nextChangeAt),
        phaseEndsAt: isObj(tr.phase) ? numOrNull(tr.phase.endsAt) : null,
        anomaly: !!tr.anomaly || String(tr.reason || "").toUpperCase() === "TIME_ANOMALY",
      };
    }
    if ("state" in entry || "ruleName" in entry || "timeResult" in entry) {
      var dtr = isObj(entry.timeResult) ? entry.timeResult : entry;
      var mode = entry.overrideMode;
      if (["open", "reason", "locked"].indexOf(String(mode || "").toLowerCase()) < 0) {
        mode = isObj(entry.override) && ["open", "reason", "locked"].indexOf(String(entry.override.mode || "").toLowerCase()) >= 0
          ? String(entry.override.mode).toLowerCase() : "open";
      }
      var min = isObj(entry.override) ? numOrNull(entry.override.reasonMinChars) : null;
      var flatLockType = _lockTypeOf(entry.rule || entry);
      return {
        target: _targetLabel(entry.target, entry.rule || null),
        ruleName: String(entry.ruleName || (entry.rule && entry.rule.name) || ""),
        lockType: flatLockType,
        typeText: _typeTextOf(flatLockType, opts),
        overrideMode: mode,
        overrideReasonMinChars: min == null ? 0 : min,
        state: String(dtr.state || "").toUpperCase() || "INACTIVE",
        naturalUnlockAt: numOrNull(dtr.naturalUnlockAt),
        nextChangeAt: numOrNull(dtr.nextChangeAt),
        phaseEndsAt: isObj(dtr.phase) ? numOrNull(dtr.phase.endsAt) : null,
        anomaly: !!dtr.anomaly || String(dtr.reason || "").toUpperCase() === "TIME_ANOMALY",
      };
    }
    return null;
  }

  function _rank(d) {
    if (d.state === "BLOCK") {
      if (d.overrideMode === "locked") return 4;
      if (d.overrideMode === "reason") return 3;
      return 2;
    }
    if (d.state === "ALLOW") return 1;
    return 0;
  }

  function _maxOrNull(values) {
    var out = null;
    for (var i = 0; i < values.length; i++) {
      var v = numOrNull(values[i]);
      if (v == null) return null; // 任一条没有结束边界 → 对象不能承诺自动切换
      if (out == null || v > out) out = v;
    }
    return out;
  }

  function _minOrNull(values) {
    var out = null;
    for (var i = 0; i < values.length; i++) {
      var v = numOrNull(values[i]);
      if (v == null) continue;
      if (out == null || v < out) out = v;
    }
    return out;
  }

  function _blockEnd(d) {
    if (d.phaseEndsAt != null) return d.phaseEndsAt;
    if (d.naturalUnlockAt != null) return d.naturalUnlockAt;
    return d.nextChangeAt;
  }

  // entries: [{ rule, timeResult, target? }] 或已拍平的判定明细。
  // 同一对象合并一行：不可突破 BLOCK > 需原因 BLOCK > 可突破 BLOCK > ALLOW > INACTIVE。
  function buildActiveRulesPanel(entries, opts) {
    opts = isObj(opts) ? opts : {};
    var list = (Array.isArray(entries) ? entries : []).map(function (e) {
      return _entryDetail(e, opts);
    }).filter(Boolean);
    var groups = {};
    var order = [];
    list.forEach(function (d) {
      var key = String(d.target || d.ruleName || "").toLowerCase() || ("#" + order.length);
      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(d);
    });

    return order.map(function (key) {
      var group = groups[key];
      var target = group[0].target || _t(opts, "ruleSummaryTargetUnknown");
      var blocking = group.filter(function (d) { return d.state === "BLOCK"; });
      if (blocking.length) {
        var rep = blocking.slice().sort(function (a, b) {
          if (_rank(a) !== _rank(b)) return _rank(b) - _rank(a);
          var ae = _blockEnd(a);
          var be = _blockEnd(b);
          if (ae == null) return 1;
          if (be == null) return -1;
          return ae - be;
        })[0];
        return {
          target: target,
          state: _t(opts, "ruleSummaryStatusBlocking"),
          ruleName: rep.ruleName || _t(opts, "ruleSummaryPanelNoRule"),
          lockType: rep.lockType || "",
          typeText: rep.typeText || "",
          nextChangeAt: _maxOrNull(blocking.map(_blockEnd)),
          overrideMode: rep.overrideMode || "open",
          overrideText: _overrideTextOf(rep.overrideMode || "open", rep.overrideReasonMinChars, opts),
        };
      }
      var allowing = group.filter(function (d) { return d.state === "ALLOW"; });
      if (allowing.length) {
        return {
          target: target,
          state: _t(opts, "ruleSummaryStatusAllowing"),
          ruleName: _t(opts, "ruleSummaryPanelNoRule"),
          lockType: allowing[0].lockType || "",
          typeText: allowing[0].typeText || "",
          nextChangeAt: _minOrNull(allowing.map(function (d) { return d.nextChangeAt; })),
          overrideMode: null,
          overrideText: "",
        };
      }
      return {
        target: target,
        state: _t(opts, "ruleSummaryStatusInactive"),
        ruleName: _t(opts, "ruleSummaryPanelNoRule"),
        lockType: group[0].lockType || "",
        typeText: group[0].typeText || "",
        nextChangeAt: _minOrNull(group.map(function (d) { return d.nextChangeAt; })),
        overrideMode: null,
        overrideText: "",
      };
    });
  }

  root.buildRuleSummary = buildRuleSummary;
  root.formatDuration = formatDuration;
  root.formatClock = formatClock;
  root.formatTimeRange = formatTimeRange;
  root.buildTimelineModel = buildTimelineModel;
  root.buildActiveRulesPanel = buildActiveRulesPanel;
})(typeof globalThis !== "undefined" ? globalThis : this);
