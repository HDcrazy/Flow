// Flow — 拦截规则元模型（纯函数）
// 契约：docs/rule-engine-contract.md v2.1。SW / dashboard / tools 共用。
// 只做归一化与时间工具，不做 I/O，不读 Date.now()（时间由调用方注入）。
(function (root) {
  "use strict";

  // 代码 API 版本；契约文档版本见 docs/rule-engine-contract.md（当前 v2.1）。
  root.RULE_ENGINE_VERSION = "2.0";

  // 突破限制档位：锁定规则不显示突破按钮；开 / 需原因两档拦截页给出口。
  root.OVERRIDE_MODE = Object.freeze({ OPEN: "open", REASON: "reason", LOCKED: "locked" });
  root.TIME_MODEL = Object.freeze({
    BLACKLIST: "BLACKLIST",
    WHITELIST: "WHITELIST",
    PERIODIC: "PERIODIC",
  });
  root.TIME_STATE = Object.freeze({ ALLOW: "ALLOW", BLOCK: "BLOCK", INACTIVE: "INACTIVE" });
  // 阶段 2 锁定类型：空串 = 阶段 1 旧行为（按 timeModel + segments 判定）。
  root.LOCK_TYPE = Object.freeze({
    NONE: "",
    POMODORO: "POMODORO",
    GATE: "GATE",
    SCHEDULE: "SCHEDULE",
    TIMED: "TIMED",
    LIMIT: "LIMIT",
    CONTENT: "CONTENT",
  });
  root.SEGMENT_KIND = Object.freeze({
    ONCE: "once",
    DAILY: "daily",
    DATES: "dates",
    PERIODIC: "periodic",
  });
  root.PHASE_KIND = Object.freeze({
    FOCUS: "focus",
    SHORT_BREAK: "short_break",
    LONG_BREAK: "long_break",
    CUSTOM: "custom",
  });
  root.UNLOCK_METHOD = Object.freeze({
    PASSWORD: "password",
    PAYMENT_MOCK: "payment_mock",
    TIMED_EXEMPTION: "timed_exemption",
    ADMIN: "admin",
  });
  root.UNLOCK_ERROR = Object.freeze({
    UNLOCK_DISABLED: "UNLOCK_DISABLED",
    METHOD_NOT_ALLOWED: "METHOD_NOT_ALLOWED",
    NOT_LOCKED: "NOT_LOCKED",
    DAILY_LIMIT: "DAILY_LIMIT",
    COOLDOWN: "COOLDOWN",
    BAD_CREDENTIAL: "BAD_CREDENTIAL",
    PAYMENT_CANCELLED: "PAYMENT_CANCELLED",
    NO_PASSWORD: "NO_PASSWORD",
    DISABLED: "DISABLED",
    BAD_ADMIN_TOKEN: "BAD_ADMIN_TOKEN",
  });
  root.DECISION = Object.freeze({
    ALLOW: "ALLOW",
    NORMAL_BLOCK: "NORMAL_BLOCK",
    TIME_ANOMALY: "TIME_ANOMALY",
  });
  root.FINAL_OUTCOME = Object.freeze({
    OPENED: "OPENED",
    OPENED_AFTER_OVERRIDE: "OPENED_AFTER_OVERRIDE",
    OPENED_AFTER_UNLOCK: "OPENED_AFTER_UNLOCK",
    BLOCKED: "BLOCKED",
    CANCELLED: "CANCELLED",
    RETRYING: "RETRYING",
  });
  root.LOG_ACTION = Object.freeze({
    PAGE_SHOWN: "page_shown",
    OVERRIDE_ATTEMPT: "override_attempt",
    OVERRIDE_RESULT: "override_result",
    COUNTDOWN_START: "countdown_start",
    COUNTDOWN_CANCEL: "countdown_cancel",
    COUNTDOWN_END: "countdown_end",
    UNLOCK_ATTEMPT: "unlock_attempt",
    UNLOCK_RESULT: "unlock_result",
    NATURAL_UNLOCK: "natural_unlock",
    OPEN: "open",
    CANCEL: "cancel",
  });

  var DAY_MS = 86400000;

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  function copy(v) {
    if (Array.isArray(v)) return v.map(copy);
    if (isObj(v)) {
      var out = {};
      Object.keys(v).forEach(function (k) { out[k] = copy(v[k]); });
      return out;
    }
    return v;
  }
  function clampNum(v, lo, hi, dflt) {
    var n = Number(v);
    if (!isFinite(n)) n = dflt;
    return Math.max(lo, Math.min(hi, n));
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
  root.ruleStableHash = stableHash;

  // ── 时间工具（支持 IANA 时区；v1 默认宿主本地）────────────────────────
  var _fmtCache = {};
  function getFormatter(tz) {
    var key = tz || "";
    if (_fmtCache[key]) return _fmtCache[key];
    var opts = {
      timeZone: tz || undefined,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    };
    var fmt;
    try {
      fmt = new Intl.DateTimeFormat("en-CA", opts);
    } catch (_) {
      fmt = new Intl.DateTimeFormat("en-CA", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      });
    }
    _fmtCache[key] = fmt;
    return fmt;
  }

  function tzParts(ts, tz) {
    var p = getFormatter(tz).formatToParts(new Date(ts));
    var o = {};
    p.forEach(function (x) { if (x.type !== "literal") o[x.type] = x.value; });
    return {
      year: Number(o.year),
      month: Number(o.month),
      day: Number(o.day),
      hour: Number(o.hour) % 24,
      minute: Number(o.minute),
      second: Number(o.second),
      dateKey: o.year + "-" + o.month + "-" + o.day,
    };
  }
  root.ruleTzParts = tzParts;

  function localDateKey(ts, tz) {
    return tzParts(Number(ts) || 0, tz).dateKey;
  }
  root.localDateKey = localDateKey;

  function localMinutes(ts, tz) {
    var p = tzParts(Number(ts) || 0, tz);
    return p.hour * 60 + p.minute;
  }
  root.localMinutes = localMinutes;

  function tzOffsetMinutes(ts, tz) {
    var p = tzParts(ts, tz);
    var asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((asUTC - Math.floor(ts / 1000) * 1000) / 60000);
  }
  root.tzOffsetMinutes = tzOffsetMinutes;

  function isDateKey(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    var parts = v.split("-").map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return d.getUTCFullYear() === parts[0] && d.getUTCMonth() === parts[1] - 1 && d.getUTCDate() === parts[2];
  }
  root.isDateKey = isDateKey;

  function normalizeDate(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number" && isFinite(v)) return localDateKey(v, undefined);
    var s = String(v).trim();
    if (isDateKey(s)) return s;
    var ts = Date.parse(s);
    if (isFinite(ts)) return localDateKey(ts, undefined);
    return null;
  }
  root.normalizeRuleDate = normalizeDate;

  function hhmmToMins(v) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(v == null ? "" : v).trim());
    if (!m) return -1;
    var h = Number(m[1]), mi = Number(m[2]);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return -1;
    return h * 60 + mi;
  }
  root.hhmmToMins = hhmmToMins;

  function minsToHhmm(mins) {
    var m = ((Math.round(Number(mins) || 0) % 1440) + 1440) % 1440;
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }
  root.minsToHhmm = minsToHhmm;

  function normalizeHhmm(v, fallback) {
    var m = hhmmToMins(v);
    if (m < 0) return fallback;
    return minsToHhmm(m);
  }
  root.normalizeHhmm = normalizeHhmm;

  function localDayOfWeek(dateKey) {
    var p = String(dateKey).split("-").map(Number);
    var dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); // 0 Sun
    return ((dow + 6) % 7) + 1; // 1 Mon .. 7 Sun
  }
  root.localIsoDow = localDayOfWeek;

  function addDaysKey(dateKey, n) {
    var p = String(dateKey).split("-").map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    return d.getUTCFullYear() + "-" +
      String(d.getUTCMonth() + 1).padStart(2, "0") + "-" +
      String(d.getUTCDate()).padStart(2, "0");
  }
  root.addDaysKey = addDaysKey;

  function epochForLocal(dateKey, minutes, tz) {
    if (!isDateKey(dateKey)) return NaN;
    var p = String(dateKey).split("-").map(Number);
    var base = Date.UTC(p[0], p[1] - 1, p[2], 0, 0, 0, 0);
    var target = base + (Number(minutes) || 0) * 60000;
    var candidates = [];
    [-DAY_MS, 0, DAY_MS].forEach(function (delta) {
      var probe = target + delta;
      var c = target - tzOffsetMinutes(probe, tz) * 60000;
      if (candidates.indexOf(c) < 0) candidates.push(c);
    });
    var valid = candidates.filter(function (c) {
      var tp = tzParts(c, tz);
      return tp.dateKey === dateKey && tp.hour * 60 + tp.minute === Number(minutes) && tp.second === 0;
    });
    if (valid.length) return Math.min.apply(null, valid); // DST 重复时刻取较早
    // DST 不存在时刻：顺延到之后第一个有效分钟
    for (var i = 1; i <= 180; i++) {
      var c2 = target - tzOffsetMinutes(target, tz) * 60000 + i * 60000;
      var tp2 = tzParts(c2, tz);
      if (tp2.dateKey === dateKey && tp2.hour * 60 + tp2.minute === (Number(minutes) + i) % 1440) return c2;
    }
    return target - tzOffsetMinutes(target, tz) * 60000;
  }
  root.epochForLocal = epochForLocal;

  function epochForLocalDateStart(dateKey, tz) {
    return epochForLocal(dateKey, 0, tz);
  }
  root.epochForLocalDateStart = epochForLocalDateStart;

  function epochForLocalDateEnd(dateKey, tz) {
    return epochForLocalDateStart(addDaysKey(dateKey, 1), tz) - 1;
  }
  root.epochForLocalDateEnd = epochForLocalDateEnd;

  // ── 目标层 ──────────────────────────────────────────────────────────
  function targetMatchOf(kind, value) {
    if (kind === "domain") return value.indexOf("*") >= 0 ? "glob" : "suffix";
    if (kind === "url" || kind === "file") return value.indexOf("*") >= 0 ? "glob" : "prefix";
    return "exact";
  }

  function normalizeTarget(t) {
    if (typeof t === "string") {
      // 字符串按形态认：file:// / 盘符 / 反斜杠开头 = 文件；其余当域名。
      if (/^file:\/\//i.test(t) || /^[a-zA-Z]:[\\/]/.test(t) || /^\\\\/.test(t)) {
        t = { kind: "file", value: t };
      } else {
        t = { kind: "domain", value: t };
      }
    }
    if (!isObj(t)) return null;
    var kind = String(t.kind || "domain").toLowerCase();
    if (["domain", "url", "app", "feature", "file"].indexOf(kind) < 0) kind = "domain";
    var value = String(t.value == null ? "" : t.value).trim();
    if (!value) return null;
    if (kind === "domain") value = value.toLowerCase();
    if (kind === "file") value = normalizeFilePattern(value);
    var match = String(t.match || targetMatchOf(kind, value));
    if (["suffix", "glob", "prefix", "exact"].indexOf(match) < 0) match = targetMatchOf(kind, value);
    return {
      kind: kind,
      value: value,
      match: match,
      label: t.label ? String(t.label) : "",
    };
  }
  root.normalizeTarget = normalizeTarget;

  function normalizeTargets(input, legacyDomain, legacyPaths) {
    var out = [];
    function add(t) {
      var n = normalizeTarget(t);
      if (!n) return;
      var key = n.kind + "|" + n.value + "|" + n.match;
      if (out.some(function (x) { return x.kind + "|" + x.value + "|" + x.match === key; })) return;
      out.push(n);
    }
    if (Array.isArray(input)) input.forEach(add);
    if (legacyDomain) add({ kind: "domain", value: legacyDomain });
    (Array.isArray(legacyPaths) ? legacyPaths : []).forEach(function (p) {
      add({ kind: "url", value: p, match: "prefix" });
    });
    return out;
  }
  root.normalizeTargets = normalizeTargets;

  function matchDomain(pattern, host) {
    var p = String(pattern || "").toLowerCase().replace(/^www\./, "");
    var h = String(host || "").toLowerCase().replace(/^www\./, "");
    if (!p || !h) return false;
    if (p.indexOf("*") < 0) return h === p || h.slice(-(p.length + 1)) === "." + p;
    var re = new RegExp("^" + p.split("*").map(function (x) {
      return x.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }).join(".*") + "$", "i");
    return re.test(h);
  }

  function matchUrlPath(pathValue, url) {
    var p = String(pathValue || "");
    var u = String(url || "");
    if (!p) return true;
    if (p === "/") {
      try {
        var parsed = new URL(u);
        return (!parsed.pathname || parsed.pathname === "/") && !parsed.search && !parsed.hash;
      } catch (_) {
        return /^[a-z]+:\/\/[^/]+\/?(?:[?#]?)$/i.test(u);
      }
    }
    return u.toLowerCase().indexOf(p.toLowerCase()) >= 0;
  }

  // 文件路径统一成 C:/Docs/* 形态：去 file:// 前缀、反斜杠转正斜杠、去盘符前导斜杠。
  function normalizeFilePattern(v) {
    var s = String(v == null ? "" : v).trim().replace(/^file:\/\//i, "").replace(/\\/g, "/");
    if (/^\/[a-zA-Z]:\//.test(s)) s = s.slice(1);
    return s;
  }
  root.normalizeFilePattern = normalizeFilePattern;

  // 文件路径 / file:// URL：支持字面前缀与 * 通配；Windows 盘符大小写无关。
  function matchFilePath(pattern, fileValue) {
    var p = normalizeFilePattern(pattern).toLowerCase();
    var v = normalizeFilePattern(fileValue).toLowerCase();
    if (!p) return false;
    if (p.indexOf("*") >= 0) {
      var re = new RegExp("^" + p.split("*").map(function (x) {
        return x.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      }).join(".*") + "$", "i");
      return re.test(v);
    }
    return v === p || v.indexOf(p) === 0;
  }

  function targetMatchesOne(x, target) {
    if (!x) return false;
    var t = target || {};
    var tv = String(t.value || t.host || "").toLowerCase();
    var url = t.url ? String(t.url) : "";
    var file = t.file ? String(t.file) : "";
    if (x.kind === "domain") {
      var host = tv || (url ? hostOf(url) : "");
      return matchDomain(x.value, host);
    }
    if (x.kind === "url") {
      return !!(url || /^https?:/i.test(tv)) && matchUrlPath(x.value, url || tv);
    }
    if (x.kind === "file") {
      // 只有「当前目标确实是文件」时才拿文件路径去比：
      //   - 宿主适配层的 target 带 file / file:// URL；
      //   - compose normalizeTarget 只保留 {kind,value,url}，文件目标要从 value 取。
      // 旧写法在 target 没有文件信息时退回 tv（域名），导致 file:* 例外把所有网站都摘掉。
      var fv = file;
      if (!fv && String(t.kind || "").toLowerCase() === "file") fv = tv;
      if (!fv && /^file:/i.test(url)) fv = url;
      return !!fv && matchFilePath(x.value, fv);
    }
    return tv === x.value.toLowerCase();
  }
  root.targetMatchesOne = targetMatchesOne;

  function ruleMatchesTarget(rule, target) {
    if (!rule) return false;
    var t = typeof target === "string" ? { kind: "domain", value: target } : (target || {});
    var targets = Array.isArray(rule.targets) ? rule.targets : normalizeTargets(rule.targets, rule.domain, rule.urlPaths);
    if (!targets.length) return false;
    for (var i = 0; i < targets.length; i++) {
      if (targetMatchesOne(targets[i], t)) return true;
    }
    return false;
  }
  root.ruleMatchesTarget = ruleMatchesTarget;

  // 规则级对象白名单（exceptions）：命中 ≠ 全局 allowList。
  // 只把对象从「这一条规则」的适用范围里摘出去，其它规则照常判定。
  function ruleAppliesToTarget(rule, target) {
    if (!ruleMatchesTarget(rule, target)) return false;
    var t = typeof target === "string" ? { kind: "domain", value: target } : (target || {});
    var ex = Array.isArray(rule.exceptions) ? rule.exceptions : [];
    for (var i = 0; i < ex.length; i++) {
      if (targetMatchesOne(ex[i], t)) return false;
    }
    return true;
  }
  root.ruleAppliesToTarget = ruleAppliesToTarget;

  // 闸门「站点家族」：同一规则下把同一网站及其所有子域名归成一个 key。
  // 优先用命中的规则对象（不含通配）当家族；`*.x.com` 取 `x.com`；
  // 其它通配（`*.*` / `*porn*`）没有明确家族，退回主机名 —— 各主机分开算。
  function ruleSiteFamily(rule, target) {
    var t = typeof target === "string" ? { kind: "domain", value: target } : (target || {});
    var kind = String(t.kind || "domain").toLowerCase();
    if (kind === "file") {
      var f = t.file || (/^file:/i.test(String(t.url || "")) ? t.url : "") || t.value || "";
      return "file:" + normalizeFilePattern(f).toLowerCase();
    }
    var host = String(t.host || "").toLowerCase();
    if (!host) host = String(t.value || "").toLowerCase();
    if (!host && t.url) host = hostOf(t.url);
    if (!host) return "";
    var targets = rule && Array.isArray(rule.targets) ? rule.targets : [];
    var best = "";
    for (var i = 0; i < targets.length; i++) {
      var x = targets[i];
      if (!x || String(x.kind || "") !== "domain") continue;
      var pat = String(x.value || "").toLowerCase().trim();
      if (!pat) continue;
      var fam = pat;
      if (pat.indexOf("*") >= 0) {
        if (pat.indexOf("*.") !== 0 || pat.slice(2).indexOf("*") >= 0) continue;
        fam = pat.slice(2);
      }
      if (!fam) continue;
      var hit = typeof root.domainMatches === "function"
        ? root.domainMatches(fam, host)
        : (host === fam || host.slice(-(fam.length + 1)) === "." + fam);
      if (hit && fam.length > best.length) best = fam;
    }
    return best || host;
  }
  root.ruleSiteFamily = ruleSiteFamily;

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch (_) { return ""; }
  }
  root.ruleHostOf = hostOf;

  // ── 段归一化 ────────────────────────────────────────────────────────
  function normalizeDays(v) {
    if (v == null) return null;
    var arr = Array.isArray(v) ? v : [];
    var out = [];
    arr.forEach(function (d) {
      var n = Number(d);
      if (n >= 1 && n <= 7 && out.indexOf(n) < 0) out.push(n);
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }
  root.normalizeRuleDays = normalizeDays;

  function normalizePhase(p, idx) {
    if (!isObj(p)) return null;
    var kind = String(p.kind || "custom").toLowerCase();
    if (["focus", "short_break", "long_break", "custom"].indexOf(kind) < 0) kind = "custom";
    var state = String(p.state || "BLOCK").toUpperCase();
    if (state !== "ALLOW" && state !== "BLOCK") state = "BLOCK";
    var duration = clampNum(p.durationMins, 1, 1440, 1);
    return {
      name: String(p.name || (kind === "focus" ? "focus" : kind)),
      kind: kind,
      state: state,
      durationMins: duration,
      order: idx,
    };
  }

  function normalizeSegment(seg, index) {
    if (!isObj(seg)) return null;
    var kind = String(seg.kind || "").toLowerCase();
    if (!kind) {
      if (Array.isArray(seg.phases)) kind = "periodic";
      else if (seg.startAt || seg.endAt) kind = "once";
      else if (Array.isArray(seg.dates)) kind = "dates";
      else kind = "daily";
    }
    if (["once", "daily", "dates", "periodic"].indexOf(kind) < 0) return null;

    var id = String(seg.id || "").trim();
    if (!id) id = "seg_" + index + "_" + stableHash(JSON.stringify(seg));
    var out = {
      id: id,
      kind: kind,
      state: String(seg.state || "BLOCK").toUpperCase(),
      label: String(seg.label || ""),
      timezone: seg.timezone ? String(seg.timezone) : "",
    };
    if (out.state !== "ALLOW" && out.state !== "BLOCK") out.state = "BLOCK";

    if (kind === "once") {
      var s = Number(seg.startAt), e = Number(seg.endAt);
      if (!isFinite(s) && seg.startAt) s = Date.parse(seg.startAt);
      if (!isFinite(e) && seg.endAt) e = Date.parse(seg.endAt);
      if (!isFinite(s) || !isFinite(e) || e <= s) return null;
      out.startAt = s;
      out.endAt = e;
      return out;
    }

    if (kind === "daily") {
      var start = normalizeHhmm(seg.start, "22:00");
      var end = normalizeHhmm(seg.end, "07:00");
      out.start = start;
      out.end = end;
      out.days = normalizeDays(seg.days);
      return out;
    }

    if (kind === "dates") {
      var dates = (Array.isArray(seg.dates) ? seg.dates : []).map(normalizeDate).filter(Boolean);
      if (!dates.length) return null;
      out.dates = dates;
      out.start = normalizeHhmm(seg.start, "00:00");
      out.end = normalizeHhmm(seg.end, "23:59");
      return out;
    }

    // periodic
    var phases = (Array.isArray(seg.phases) ? seg.phases : []).map(normalizePhase).filter(Boolean);
    if (!phases.length) return null;
    var longBreak = seg.longBreak ? normalizePhase(seg.longBreak, 99) : null;
    if (longBreak) longBreak.kind = "long_break";
    var every = clampNum(seg.longBreakEvery, 0, 1000, 0);
    if (!longBreak) every = 0;
    out.startAt = normalizeHhmm(seg.startAt, "09:00");
    out.phases = phases;
    out.longBreakEvery = every;
    out.longBreak = longBreak;
    out.cycles = clampNum(seg.cycles, 1, 100, 1);
    out.deadline = seg.deadline ? normalizeHhmm(seg.deadline, null) : null;
    out.repeat = seg.repeat === "once" ? "once" : "daily";
    out.crossDay = seg.crossDay === true;
    out.onClockAnomaly = seg.onClockAnomaly === "pause" ? "pause" : "block";
    out.runtimeKey = String(seg.runtimeKey || ("periodic_" + id));
    return out;
  }
  root.normalizeSegment = normalizeSegment;

  // ── 锁定类型配置（阶段 2）───────────────────────────────────────────
  // 每类锁定一份配置；clamp 到规格 §1 的范围，非法输入记进 _configErrors。
  // 缺省值（规格没写死、这里自定）：番茄钟 25/20、闸门 10 秒 +0、倒计时 22:00 锁 60 分、
  // 限定时间 30 分。显式类型合法时优先，旧规则（lockType 空）一行不走这里。
  function normalizeLockType(v) {
    var s = String(v == null ? "" : v).trim().toUpperCase();
    if (s === "NONE" || s === "LEGACY" || s === "OFF") return "";
    var allowed = [];
    Object.keys(root.LOCK_TYPE).forEach(function (k) {
      var t = root.LOCK_TYPE[k];
      if (t) allowed.push(t);
    });
    return allowed.indexOf(s) >= 0 ? s : "";
  }
  root.normalizeLockType = normalizeLockType;

  var LOCK_CONFIG_KEYS = ["pomodoro", "gate", "schedule", "timed", "limit", "content"];

  function pushConfigError(errors, code) {
    if (Array.isArray(errors) && errors.indexOf(code) < 0) errors.push(code);
  }
  function rawNum(v) {
    if (v == null || v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function normalizePomodoroConfig(input, errors) {
    var c = isObj(input) ? input : {};
    var period = Math.round(clampNum(c.periodMins, 5, 1440, 25));
    if (period < 5) period = 5;
    if (period > 1440) period = 1440;
    var rawAllow = rawNum(c.allowMins);
    if (rawAllow != null && rawAllow >= period) pushConfigError(errors, "BAD_POMODORO");
    var allow = rawAllow == null ? Math.min(20, period - 1) : Math.round(rawAllow);
    if (!(allow >= 1)) allow = 1;
    if (allow >= period) allow = period - 1;
    return {
      periodMins: period,
      allowMins: allow,
      startAt: normalizeHhmm(c.startAt, "00:00"),
    };
  }
  root.normalizePomodoroConfig = normalizePomodoroConfig;

  // 闸门「重新计时方式」：
  //   every = 每次打开新标签页都重新计时（阶段 2 的旧行为，缺省值）
  //   stay  = 一直待在同一个网站（含子域名）里不重新计时，切到别的网站后回来才重新计时
  //   once  = 每个网站每天只拦一次，第一次等够之后当天直接打开
  var GATE_REOPEN_MODES = ["every", "stay", "once"];
  function normalizeGateReopen(v) {
    var s = String(v == null ? "" : v).trim().toLowerCase();
    return GATE_REOPEN_MODES.indexOf(s) >= 0 ? s : "every";
  }
  root.normalizeGateReopen = normalizeGateReopen;

  function normalizeGateConfig(input, errors) {
    var c = isObj(input) ? input : {};
    var rawSecs = rawNum(c.seconds);
    if (rawSecs != null && rawSecs < 1) pushConfigError(errors, "BAD_GATE");
    var rawInc = rawNum(c.incrementSeconds);
    return {
      seconds: Math.round(clampNum(rawSecs == null ? 10 : rawSecs, 1, 3600, 10)),
      incrementSeconds: Math.round(clampNum(rawInc == null ? 0 : rawInc, 0, 600, 0)),
      showDigits: c.showDigits !== false,
      reopen: normalizeGateReopen(c.reopen),
    };
  }
  root.normalizeGateConfig = normalizeGateConfig;

  function normalizeScheduleConfig(input) {
    var c = isObj(input) ? input : {};
    var dir = String(c.direction == null ? "" : c.direction).trim().toLowerCase();
    return { direction: dir === "allow" ? "allow" : "lock" };
  }
  root.normalizeScheduleConfig = normalizeScheduleConfig;

  function normalizeTimedConfig(input, errors) {
    var c = isObj(input) ? input : {};
    var rawDur = rawNum(c.durationMins);
    if (rawDur != null && rawDur < 1) pushConfigError(errors, "BAD_TIMED");
    return {
      scheduled: c.scheduled !== false,
      startAt: normalizeHhmm(c.startAt, "22:00"),
      durationMins: Math.round(clampNum(rawDur == null ? 60 : rawDur, 1, 1440, 60)),
      days: normalizeDays(c.days),
    };
  }
  root.normalizeTimedConfig = normalizeTimedConfig;

  function normalizeLimitConfig(input, errors) {
    var c = isObj(input) ? input : {};
    var raw = rawNum(c.dailyMins);
    if (raw != null && raw < 1) pushConfigError(errors, "BAD_LIMIT");
    return { dailyMins: Math.round(clampNum(raw == null ? 30 : raw, 1, 1440, 30)) };
  }
  root.normalizeLimitConfig = normalizeLimitConfig;

  // CONTENT（内容屏蔽）：隐藏命中关键词的卡片 + 无限流滚到上限就夹住。
  // 关键词统一小写、至少 2 字、去重；屏数 1–50；每天总量 0–10000（0 = 不限）。
  // 没写 dailyScreens 的一律按「5 × 每次屏数」补默认（老数据 / 迁移同口径）。
  // 这个默认值只在这里定义一次，UI / rule-content 从它派生；content script 不能
  // importScripts，才保留一份本地 clamp（见 content/content-filter.js）。
  function contentDefaultDailyScreens(screens) {
    return Math.max(1, Math.min(50, Math.round(Number(screens) || 3))) * 5;
  }
  root.contentDefaultDailyScreens = contentDefaultDailyScreens;

  function normalizeContentConfig(input, errors) {
    var c = isObj(input) ? input : {};
    var sf = isObj(c.scrollFriction) ? c.scrollFriction : {};
    var rawScreens = rawNum(sf.screens);
    if (rawScreens != null && (rawScreens < 1 || rawScreens > 50)) pushConfigError(errors, "BAD_CONTENT_SCREENS");
    var screens = Math.round(clampNum(rawScreens == null ? 3 : rawScreens, 1, 50, 3));
    var rawDaily = rawNum(sf.dailyScreens);
    if (rawDaily != null && (rawDaily < 0 || rawDaily > 10000)) pushConfigError(errors, "BAD_CONTENT_DAILY");
    var dailyScreens = rawDaily == null
      ? contentDefaultDailyScreens(screens)
      : Math.round(clampNum(rawDaily, 0, 10000, contentDefaultDailyScreens(screens)));
    var rawLoads = rawNum(sf.dailyLoads);
    if (rawLoads != null && (rawLoads < 0 || rawLoads > 10000)) pushConfigError(errors, "BAD_CONTENT_LOADS");
    var dailyLoads = Math.round(clampNum(rawLoads == null ? 0 : rawLoads, 0, 10000, 0));
    var keywords = (Array.isArray(c.keywords) ? c.keywords : [])
      .map(function (k) { return String(k == null ? "" : k).trim().toLowerCase(); })
      .filter(function (k) { return k.length >= 2; });
    keywords = keywords.filter(function (k, i) { return keywords.indexOf(k) === i; }).slice(0, 200);
    return {
      keywords: keywords,
      scrollFriction: {
        enabled: sf.enabled === true,
        screens: screens,
        dailyScreens: dailyScreens,
        dailyLoads: dailyLoads,
      },
    };
  }
  root.normalizeContentConfig = normalizeContentConfig;

  // TIMED：scheduled=true 时把「每天 HH:MM 锁 N 分钟」翻译成一条 daily 段（跨天由段语义处理）。
  function timedSegments(cfg) {
    if (!cfg || cfg.scheduled === false) return [];
    var anchor = hhmmToMins(cfg.startAt);
    if (anchor < 0) anchor = 0;
    var seg = normalizeSegment({
      kind: "daily",
      state: "BLOCK",
      start: minsToHhmm(anchor),
      end: minsToHhmm(anchor + cfg.durationMins),
      days: cfg.days,
    }, 0);
    return seg ? [seg] : [];
  }

  // ── 配置归一化 ──────────────────────────────────────────────────────
  function normalizeUnlockConfig(u) {
    u = isObj(u) ? u : {};
    var methods = (Array.isArray(u.methods) ? u.methods : []).map(function (m) {
      return String(m || "").toLowerCase();
    }).filter(function (m) {
      return ["password", "payment_mock", "timed_exemption", "admin"].indexOf(m) >= 0;
    });
    methods = methods.filter(function (m, i) { return methods.indexOf(m) === i; });
    // 10000 是旧格式（缺 iterations 字段时）的兼容缺省，不是当前强度：
    // 新密码一律由 rule-unlock.createPasswordHash 显式生成 600000 次迭代的 v3 串，
    // 校验时 verifyPasswordHash 从存储串内读真实迭代数，因此旧哈希仍可验证。
    var password = null;
    if (isObj(u.password) && u.password.hash) {
      password = {
        algo: String(u.password.algo || "PBKDF2-SHA256"),
        iterations: clampNum(u.password.iterations, 1, 1000000, 10000),
        salt: String(u.password.salt || ""),
        hash: String(u.password.hash || ""),
      };
    } else if (typeof u.password === "string" && u.password) {
      password = { algo: "PBKDF2-SHA256", iterations: 10000, salt: "", hash: u.password };
    } else if (typeof u.passwordHash === "string" && u.passwordHash) {
      password = { algo: "PBKDF2-SHA256", iterations: 10000, salt: "", hash: u.passwordHash };
    }
    return {
      enabled: u.enabled === true && methods.length > 0,
      methods: methods,
      dailyLimit: clampNum(u.dailyLimit, 0, 100, 1),
      cooldownMins: clampNum(u.cooldownMins, 0, 10080, 0),
      exemptionMins: clampNum(u.exemptionMins, 1, 1440, 5),
      scope: u.scope === "session" ? "session" : "segment",
      requireReason: u.requireReason === true,
      reasonMinChars: clampNum(u.reasonMinChars, 0, 500, 0),
      password: password,
      paymentMock: {
        enabled: !!(u.paymentMock && u.paymentMock.enabled),
        priceLabel: String((u.paymentMock && u.paymentMock.priceLabel) || ""),
        provider: "mock",
        receiptTtlMins: clampNum(u.paymentMock && u.paymentMock.receiptTtlMins, 1, 1440, 5),
      },
      timedExemption: {
        enabled: !!(u.timedExemption && u.timedExemption.enabled),
        mins: clampNum(u.timedExemption && u.timedExemption.mins, 1, 1440, 5),
      },
      admin: {
        enabled: !!(u.admin && u.admin.enabled),
        tokenHash: String((u.admin && u.admin.tokenHash) || ""),
      },
    };
  }
  root.normalizeUnlockConfig = normalizeUnlockConfig;

  // 动作层：只保留倒计时与提醒。跳过 / 原因已迁到 overrideConfig（突破限制）。
  function normalizeActionConfig(a) {
    a = isObj(a) ? a : {};
    return {
      countdownSeconds: clampNum(a.countdownSeconds, 0, 3600, 0),
      countdownScope: ["block", "allow", "both"].indexOf(a.countdownScope) >= 0 ? a.countdownScope : "block",
      reminder: {
        enabled: !!(a.reminder && a.reminder.enabled),
        beforeMins: clampNum(a.reminder && a.reminder.beforeMins, 0, 1440, 5),
      },
    };
  }
  root.normalizeActionConfig = normalizeActionConfig;

  // 突破限制配置。legacy 传原始规则：旧 ENFORCED / skip.allowed=false → locked，
  // 旧 actionConfig.requireReason → reason，其余 open。显式 overrideConfig.mode 优先。
  function normalizeOverrideConfig(o, legacy) {
    var src = isObj(o) ? o : {};
    var l = isObj(legacy) ? legacy : {};
    var action = isObj(l.actionConfig) ? l.actionConfig : {};
    var skip = isObj(action.skipNormalBlock) ? action.skipNormalBlock : {};
    var mode = String(src.mode || "").toLowerCase();
    if (["open", "reason", "locked"].indexOf(mode) < 0) {
      if (String(l.enforcement || "").toUpperCase() === "ENFORCED") mode = "locked";
      else if (skip.allowed === false) mode = "locked";
      else if (action.requireReason === true) mode = "reason";
      else mode = "open";
    }
    var minChars = src.reasonMinChars;
    if (minChars == null || !isFinite(Number(minChars))) minChars = action.reasonMinChars;
    return {
      mode: mode,
      reasonMinChars: clampNum(minChars, 0, 500, 0),
    };
  }
  root.normalizeOverrideConfig = normalizeOverrideConfig;

  // enforceLocked：overrideConfig.mode === "locked" 时四项保护必须全开。
  function normalizeProtectionConfig(p, enforceLocked) {
    p = isObj(p) ? p : {};
    var locked = enforceLocked === true;
    return {
      protectToggle: locked ? true : p.protectToggle !== false,
      editPolicy: locked ? "unlock_required"
        : (p.editPolicy === "unlock_required" ? "unlock_required" : "tighten_only"),
      protectDelete: locked ? true : p.protectDelete !== false,
      requireAuthForUnlock: locked ? true : p.requireAuthForUnlock !== false,
      protectTargets: p.protectTargets !== false,
      protectTime: p.protectTime !== false,
    };
  }
  root.normalizeProtectionConfig = normalizeProtectionConfig;

  function normalizeLogConfig(l) {
    l = isObj(l) ? l : {};
    return {
      enabled: l.enabled !== false,
      fields: Array.isArray(l.fields) ? l.fields.map(String) : null,
      includeReasonText: l.includeReasonText !== false,
      retentionDays: clampNum(l.retentionDays, 1, 3650, 90),
    };
  }
  root.normalizeLogConfig = normalizeLogConfig;

  // ── 规则归一化 ──────────────────────────────────────────────────────
  // 旧规则 activeDays 用 JS 0–6（0=周日），v2 用 ISO 1–7（7=周日）。
  function legacyDays(input) {
    var v = input.activeDays;
    if (v == null) return null;
    if (!Array.isArray(v)) return v;
    return v.map(function (d) { return Number(d) === 0 ? 7 : Number(d); });
  }

  function legacySegments(input) {
    var out = [];
    var schedules = Array.isArray(input.schedules) ? input.schedules : [];
    if (!schedules.length && (input.scheduleStart || input.scheduleEnd)) {
      schedules = [{ start: input.scheduleStart, end: input.scheduleEnd || "23:59" }];
    }
    schedules.forEach(function (s, i) {
      var seg = normalizeSegment({
        id: "legacy_sched_" + i,
        kind: "daily",
        state: "BLOCK",
        start: s.start,
        end: s.end,
        days: legacyDays(input),
      }, i);
      if (seg) out.push(seg);
    });
    return out;
  }

  function normalizeRule(input) {
    var src = isObj(input) ? input : {};
    var out = copy(src);
    var errors = [];

    out.id = String(src.id || ("rule_" + stableHash(JSON.stringify(src))));
    out.name = String(src.name || src.domain || out.id);
    out.enabled = src.enabled !== false;
    out.createdAt = Number(src.createdAt) || 0;
    out.updatedAt = Number(src.updatedAt) || 0;

    var timeModel = String(src.timeModel || "").toUpperCase();
    if (["BLACKLIST", "WHITELIST", "PERIODIC"].indexOf(timeModel) < 0) {
      timeModel = Array.isArray(src.segments) && src.segments.some(function (s) { return s && s.kind === "periodic"; })
        ? "PERIODIC" : "BLACKLIST";
    }
    out.timeModel = timeModel;

    var targets = normalizeTargets(src.targets, src.domain, src.urlPaths);
    out.targets = targets;
    if (!targets.length) errors.push("NO_TARGETS");

    // 规则级对象白名单：这些对象不归这条规则管；不是全局 allowList。
    var rawExceptions = Array.isArray(src.exceptions) ? src.exceptions
      : (Array.isArray(src.targetExceptions) ? src.targetExceptions
        : (Array.isArray(src.whitelistTargets) ? src.whitelistTargets
          : (Array.isArray(src.whitelist) ? src.whitelist : [])));
    out.exceptions = normalizeTargets(rawExceptions);
    if (!Array.isArray(out.exceptions)) out.exceptions = [];

    var defaultState = String(src.defaultState || "").toUpperCase();
    if (defaultState !== "ALLOW" && defaultState !== "BLOCK") {
      defaultState = (src.instantBlock || src.mode === "always") ? "BLOCK" : "ALLOW";
    }
    if (timeModel === "WHITELIST") defaultState = "BLOCK";
    out.defaultState = defaultState;

    var segments = (Array.isArray(src.segments) ? src.segments : []).map(normalizeSegment).filter(Boolean);
    if (!segments.length) segments = legacySegments(src);

    // 锁定类型（阶段 2）：显式合法类型优先，替换旧的 timeModel / segments 语义；
    // lockType 为空则完全保持阶段 1 的旧归一化结果。
    var lockType = normalizeLockType(src.lockType);
    out.lockType = lockType;
    LOCK_CONFIG_KEYS.forEach(function (k) { delete out[k]; });
    if (lockType === "POMODORO") {
      out.pomodoro = normalizePomodoroConfig(src.pomodoro, errors);
      segments = [];
      timeModel = "PERIODIC"; // 只为兼容展示，判定按 lockType 走
      defaultState = "ALLOW";
    } else if (lockType === "GATE") {
      out.gate = normalizeGateConfig(src.gate, errors);
      segments = [];
      timeModel = "BLACKLIST";
      defaultState = "BLOCK";
    } else if (lockType === "SCHEDULE") {
      out.schedule = normalizeScheduleConfig(src.schedule);
      var scheduleAllow = out.schedule.direction === "allow";
      timeModel = scheduleAllow ? "WHITELIST" : "BLACKLIST";
      defaultState = scheduleAllow ? "BLOCK" : "ALLOW";
      // 周历只认 daily 段：direction=lock → 选中时段 BLOCK；allow → 选中时段 ALLOW。
      segments = segments.filter(function (s) { return s.kind === "daily"; })
        .map(function (s) { return Object.assign({}, s, { state: scheduleAllow ? "ALLOW" : "BLOCK" }); });
    } else if (lockType === "TIMED") {
      out.timed = normalizeTimedConfig(src.timed, errors);
      timeModel = "BLACKLIST";
      defaultState = "ALLOW";
      segments = timedSegments(out.timed);
    } else if (lockType === "LIMIT") {
      out.limit = normalizeLimitConfig(src.limit, errors);
      segments = [];
      timeModel = "BLACKLIST";
      defaultState = "ALLOW";
    } else if (lockType === "CONTENT") {
      // 内容屏蔽不是导航锁：时间层一律不参与（enabled 即可生效），
      // 也不生成拦截页；真正的页面处理在 content-filter.js（按规则合成）。
      out.content = normalizeContentConfig(src.content, errors);
      segments = [];
      timeModel = "BLACKLIST";
      defaultState = "ALLOW";
    }
    out.timeModel = timeModel;
    out.defaultState = defaultState;
    out.segments = segments;
    // 新类型允许空 segments（番茄钟 / 闸门 / 限定时间 / 仅手动锁定的锁定倒计时）；
    // 旧规则（lockType 空）保持阶段 1 的 NO_SEGMENTS 校验。
    if (!segments.length && timeModel !== "BLACKLIST" && !lockType) errors.push("NO_SEGMENTS");

    out.effectiveFrom = normalizeDate(src.effectiveFrom);
    out.effectiveTo = normalizeDate(src.effectiveTo);
    if (out.effectiveFrom && out.effectiveTo && out.effectiveFrom > out.effectiveTo) {
      errors.push("EFFECTIVE_RANGE_INVALID");
    }

    // 突破限制：旧 ENFORCED / 不可跳过 / 要求原因的数据在这里推导成三档。
    out.overrideConfig = normalizeOverrideConfig(src.overrideConfig, src);
    out.unlockConfig = normalizeUnlockConfig(src.unlockConfig);
    out.actionConfig = normalizeActionConfig(src.actionConfig);
    out.protectionConfig = normalizeProtectionConfig(src.protectionConfig,
      out.overrideConfig.mode === "locked");
    out.logConfig = normalizeLogConfig(src.logConfig);
    // 归一化输出不带旧 enforcement：旧值只在 normalizeOverrideConfig 里做一次迁移推导。
    delete out.enforcement;
    out._configErrors = errors;
    out._engineV2 = isEngineV2Rule(src);
    return out;
  }
  root.normalizeRule = normalizeRule;

  // 只有显式带新模型字段的规则走新引擎；旧规则保持原判定路径。
  function isEngineV2Rule(raw) {
    if (!isObj(raw)) return false;
    return ["timeModel", "segments", "enforcement", "effectiveFrom", "effectiveTo",
      "unlockConfig", "actionConfig", "protectionConfig", "logConfig", "exceptions",
      "targetExceptions", "whitelistTargets", "lockType", "pomodoro", "gate",
      "schedule", "timed", "limit", "content"].some(function (k) {
      return Object.prototype.hasOwnProperty.call(raw, k);
    });
  }
  root.isEngineV2Rule = isEngineV2Rule;

  // ── 规则加严比较用的采样窗口 ────────────────────────────────────────
  function ruleSignature(rule) {
    var r = normalizeRule(rule);
    return JSON.stringify({
      overrideConfig: r.overrideConfig,
      lockType: r.lockType,
      pomodoro: r.pomodoro,
      gate: r.gate,
      schedule: r.schedule,
      timed: r.timed,
      limit: r.limit,
      content: r.content,
      timeModel: r.timeModel,
      defaultState: r.defaultState,
      segments: r.segments,
      targets: r.targets,
      exceptions: r.exceptions,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
      unlock: r.unlockConfig,
    });
  }
  root.ruleSignature = ruleSignature;

  root.RULE_DAY_MS = DAY_MS;
})(typeof globalThis !== "undefined" ? globalThis : this);
