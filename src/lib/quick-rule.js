// Flow — 弹窗快捷规则构造器（纯函数）
// 目标：弹窗（popup）只调用 buildQuickRule() 得到一条**完整 v2 规则**，不再写
// 旧配额字段（限时 / 番茄钟 / 冷却 / hopGuard）。旧字段会被 SW 启动迁移成 v2 后
// 失效，导致「每天 15 分钟」变成永远放行（P0-1）。
//
// 契约：docs/rule-engine-contract.md §1、§1.9。
//   LIMIT      → lockType=LIMIT + limit.dailyMins
//   POMODORO   → lockType=POMODORO + pomodoro.periodMins/allowMins
//   GATE       → lockType=GATE + gate.seconds/incrementSeconds/showDigits/reopen
//   SCHEDULE   → lockType=SCHEDULE + segments[]（daily + state=BLOCK）
//   临时屏蔽 / 永久拦截 / 首页黑洞 → lockType=""，但带 targets / overrideConfig /
//   instantBlock（v2 引擎仍读 expiresAt，语义与旧弹窗一致）。
//
// 与 rule-model.js 一样挂 root，浏览器（popup / dashboard）与 node 测试共用。
(function (root) {
  "use strict";

  var PRESETS = {
    LIMIT15: "limit15",
    LIMIT30: "limit30",
    LIMIT60: "limit60",
    POMODORO5OF15: "pomodoro5of15",
    GATE10: "gate10",
    GATE20: "gate20",
    SCHEDULE_NIGHT: "scheduleNight",
    SCHEDULE_WORK: "scheduleWork",
    SCHEDULE_MORNING: "scheduleMorning",
    TEMP_1H: "temp1h",
    TEMP_TONIGHT: "tempTonight",
    TEMP_TOMORROW: "tempTomorrow",
    ALWAYS: "always",
    HOMEPAGE: "homepage",
  };

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function stableHash(str) {
    var h = 2166136261;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function cleanDomain(v) {
    var s = String(v == null ? "" : v).trim().toLowerCase();
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  }

  function targetFor(domain) {
    var d = cleanDomain(domain);
    return {
      kind: "domain",
      value: d,
      match: d.indexOf("*") >= 0 ? "glob" : "suffix",
      label: "",
    };
  }

  // 本地时刻：以 now 为基准取当天 hh:00；已经过了就顺延到下一次（只用于临时屏蔽）。
  function atLocal(nowMs, hour, dayOffset) {
    var d = new Date(Number(nowMs) || Date.now());
    d.setDate(d.getDate() + (Number(dayOffset) || 0));
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  }

  function baseRule(domain, category, now, name, preset) {
    var ts = Number(now) || Date.now();
    return {
      // id 由 now + 域名 + preset 稳定派生：同一个调用得到同一条规则，便于测试与去重。
      id: "qr_" + stableHash([cleanDomain(domain), preset, ts].join("|")),
      name: String(name || (cleanDomain(domain) + " · " + preset)),
      domain: cleanDomain(domain),
      category: category || "distraction",
      enabled: true,
      createdAt: ts,
      updatedAt: ts,
      targets: [],
      exceptions: [],
      timeModel: "BLACKLIST",
      defaultState: "ALLOW",
      segments: [],
      lockType: "",
      overrideConfig: { mode: "open", reasonMinChars: 0 },
      unlockConfig: {
        enabled: false,
        methods: [],
        dailyLimit: 1,
        cooldownMins: 0,
        exemptionMins: 5,
        scope: "segment",
        requireReason: false,
        reasonMinChars: 0,
        password: null,
      },
      actionConfig: {
        countdownSeconds: 0,
        countdownScope: "block",
        reminder: { enabled: false, beforeMins: 5 },
      },
      protectionConfig: {
        protectToggle: true,
        editPolicy: "tighten_only",
        protectDelete: true,
        requireAuthForUnlock: true,
        protectTargets: true,
        protectTime: true,
      },
      logConfig: {
        enabled: true,
        fields: null,
        includeReasonText: true,
        retentionDays: 90,
      },
      instantBlock: false,
    };
  }

  // 计划锁定时段：daily + 选中时段 BLOCK；days=null 表示每天，[1..7] 是 ISO 周几。
  function scheduleSegment(start, end, days) {
    var seg = {
      kind: "daily",
      state: "BLOCK",
      start: start,
      end: end,
      label: "",
      timezone: "",
    };
    if (Array.isArray(days) && days.length) seg.days = days.slice();
    else seg.days = null;
    return seg;
  }

  function buildQuickRule(input) {
    var o = isObj(input) ? input : {};
    var domain = cleanDomain(o.domain);
    if (!domain) throw new Error("buildQuickRule: domain is required");
    var preset = String(o.preset || "").trim();
    var now = Number(o.now) || Date.now();
    var rule = baseRule(domain, o.category, now, o.name, preset);
    rule.targets = [targetFor(domain)];

    switch (preset) {
      case PRESETS.LIMIT15:
      case PRESETS.LIMIT30:
      case PRESETS.LIMIT60: {
        var mins = preset === PRESETS.LIMIT15 ? 15 : (preset === PRESETS.LIMIT30 ? 30 : 60);
        rule.lockType = "LIMIT";
        rule.limit = { dailyMins: mins };
        break;
      }

      case PRESETS.POMODORO5OF15:
        rule.lockType = "POMODORO";
        // 每 15 分钟可用 5 分钟：不是「每天额度」，规则卡 / 状态行按墙钟 x/y 展示。
        rule.pomodoro = { periodMins: 15, allowMins: 5 };
        break;

      case PRESETS.GATE10:
      case PRESETS.GATE20:
        rule.lockType = "GATE";
        rule.gate = {
          seconds: preset === PRESETS.GATE10 ? 10 : 20,
          incrementSeconds: 0,
          showDigits: true,
          reopen: "every",
        };
        break;

      case PRESETS.SCHEDULE_NIGHT:
        rule.lockType = "SCHEDULE";
        rule.schedule = { direction: "lock" };
        rule.segments = [scheduleSegment("22:00", "23:59", null)];
        break;

      case PRESETS.SCHEDULE_WORK:
        rule.lockType = "SCHEDULE";
        rule.schedule = { direction: "lock" };
        rule.segments = [scheduleSegment("09:00", "18:00", [1, 2, 3, 4, 5])];
        break;

      case PRESETS.SCHEDULE_MORNING:
        rule.lockType = "SCHEDULE";
        rule.schedule = { direction: "lock" };
        rule.segments = [scheduleSegment("06:00", "09:00", null)];
        break;

      case PRESETS.TEMP_1H:
        rule.instantBlock = true;
        rule.expiresAt = now + 60 * 60 * 1000;
        break;

      case PRESETS.TEMP_TONIGHT: {
        var tonight = atLocal(now, 23, 0);
        rule.instantBlock = true;
        rule.expiresAt = now < tonight ? tonight : atLocal(now, 23, 1);
        break;
      }

      case PRESETS.TEMP_TOMORROW:
        rule.instantBlock = true;
        rule.expiresAt = atLocal(now, 8, 1);
        break;

      case PRESETS.ALWAYS:
        rule.instantBlock = true;
        break;

      case PRESETS.HOMEPAGE:
        // 只拦首页：v2 用 url 目标表达；domain 目标会变成整站，不能同时写。
        rule.domain = null;
        rule.targets = [{ kind: "url", value: "/", match: "prefix", label: "" }];
        rule.urlPaths = ["/"];
        rule.instantBlock = true;
        break;

      default:
        throw new Error("buildQuickRule: unknown preset \"" + preset + "\"");
    }

    if (rule.instantBlock) rule.defaultState = "BLOCK";
    if (rule.lockType === "GATE") rule.defaultState = "BLOCK";
    return rule;
  }

  root.QUICK_RULE_PRESETS = Object.freeze(PRESETS);
  root.buildQuickRule = buildQuickRule;
})(typeof globalThis !== "undefined" ? globalThis : this);
