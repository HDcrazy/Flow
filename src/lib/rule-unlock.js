// Flow — 强度层：提前解锁 / 密码哈希 / 规则变更保护（纯逻辑 + WebCrypto）
// 契约：docs/rule-engine-contract.md v2.1 §1.3 / §3 / §8.4。SW / dashboard / tools 共用。
// 依赖：rule-model.js（归一化与时间工具）、rule-time.js（isRuleTightening 用 evaluateTimeLayer）。
// 不做 I/O、不读 Date.now()（时间由调用方注入）、不把明文密码写入任何地方。
(function (root) {
  "use strict";

  root.RULE_UNLOCK_VERSION = "1.0";

  var DAY_MS = 86400000;
  var MINUTE_MS = 60000;
  var PASSWORD_ALGO = "PBKDF2-SHA256";
  var PASSWORD_SALT_BYTES = 16;
  var PASSWORD_BITS = 256;
  var PASSWORD_ITERATIONS_DEFAULT = 600000;
  var PASSWORD_ITERATIONS_MAX = 1000000;
  var DEFAULT_SAMPLE_DAYS = 14;
  var DEFAULT_SAMPLE_STEP_MINS = 5;
  var MAX_SAMPLE_DAYS = 366;
  var VIOLATION_ORDER = ["DISABLE", "DELETE", "RELAX_TIME", "CHANGE_TARGETS", "LOWER_OVERRIDE", "ADD_UNLOCK", "CONTENT_CHANGE"];
  // 突破档位严格度：locked > reason > open。
  var OVERRIDE_RANK = { open: 0, reason: 1, locked: 2 };

  var FALLBACK_ERRORS = Object.freeze({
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

  function errors() {
    return root.UNLOCK_ERROR || FALLBACK_ERRORS;
  }

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function clampInt(v, lo, hi, dflt) {
    var n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  }

  function isFiniteNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function normalizeRuleSafe(rule) {
    if (typeof root.normalizeRule === "function") return root.normalizeRule(rule || {});
    return isObj(rule) ? rule : {};
  }

  // 读规则的突破档位；旧数据（ENFORCED / 不可跳过 / 要求原因）也能推导。
  function overrideConfigOf(rule) {
    var r = isObj(rule) ? rule : {};
    var raw = r.overrideConfig;
    if (isObj(raw) && ["open", "reason", "locked"].indexOf(String(raw.mode || "").toLowerCase()) >= 0) {
      return {
        mode: String(raw.mode).toLowerCase(),
        reasonMinChars: clampInt(raw.reasonMinChars, 0, 500, 0),
      };
    }
    if (typeof root.normalizeOverrideConfig === "function") {
      return root.normalizeOverrideConfig(raw, r);
    }
    return { mode: "open", reasonMinChars: 0 };
  }

  function timezoneOf(ctx) {
    if (!ctx) return undefined;
    if (typeof ctx.timezone === "string" && ctx.timezone) return ctx.timezone;
    if (ctx.clock && typeof ctx.clock.timezone === "function") {
      try {
        var tz = ctx.clock.timezone();
        if (tz) return String(tz);
      } catch (_) { /* 忽略 */ }
    }
    return undefined;
  }

  function localDateOf(now, ctx) {
    if (ctx && typeof ctx.localDate === "string" && ctx.localDate) return ctx.localDate;
    if (typeof root.localDateKey === "function") {
      try { return root.localDateKey(now, timezoneOf(ctx)); } catch (_) { /* 忽略 */ }
    }
    return null;
  }

  // ── 字节 / 十六进制工具 ─────────────────────────────────────────────
  function isHex(s) {
    return typeof s === "string" && /^[0-9a-f]+$/i.test(s);
  }

  function hexOf(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    }
    return out;
  }

  function bytesFromHex(hex) {
    if (!isHex(hex) || hex.length % 2) return null;
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return out;
  }

  function utf8Bytes(str) {
    var s = String(str);
    if (typeof root.TextEncoder === "function") return new root.TextEncoder().encode(s);
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var c2 = s.charCodeAt(++i);
        var cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return new Uint8Array(out);
  }

  var _webcrypto = null;
  function getCrypto() {
    if (_webcrypto) return _webcrypto;
    var c = root.crypto;
    if (!c || !c.subtle) {
      try {
        // Node 18 及更早：webcrypto 只挂在 node:crypto 上（浏览器无 require，catch 掉）。
        // 用动态模块名，避免打包器把 node:crypto 当成浏览器依赖静态解析。
        var req = typeof require === "function" ? require : null;
        var nc = req ? req("node:" + "crypto") : null;
        if (nc && nc.webcrypto) c = nc.webcrypto;
      } catch (_) { /* 忽略 */ }
    }
    if (!c || !c.subtle) throw new Error("rule-unlock: WebCrypto (crypto.subtle) 不可用");
    _webcrypto = c;
    return c;
  }

  function pbkdf2Hex(password, saltBytes, iterations) {
    var c = getCrypto();
    return c.subtle
      .importKey("raw", utf8Bytes(password), { name: "PBKDF2" }, false, ["deriveBits"])
      .then(function (key) {
        return c.subtle.deriveBits({
          name: "PBKDF2",
          salt: saltBytes,
          iterations: iterations,
          hash: "SHA-256",
        }, key, PASSWORD_BITS);
      })
      .then(function (bits) {
        return hexOf(new Uint8Array(bits));
      });
  }

  // 常数时间比较：长度不同也要走完整循环；不提前 return。
  function constantTimeEqual(a, b) {
    var x = a == null ? "" : String(a);
    var y = b == null ? "" : String(b);
    var diff = x.length ^ y.length;
    var n = Math.max(x.length, y.length);
    for (var i = 0; i < n; i++) {
      var cx = i < x.length ? x.charCodeAt(i) : 0;
      var cy = i < y.length ? y.charCodeAt(i) : 0;
      diff |= cx ^ cy;
    }
    return diff === 0;
  }

  // ── 密码哈希 ───────────────────────────────────────────────────────
  function resolveSalt(opts) {
    opts = opts || {};
    var provided = null;
    if (typeof opts.saltHex === "string") provided = bytesFromHex(opts.saltHex);
    else if (opts.saltBytes != null) {
      var raw = opts.saltBytes;
      if (raw instanceof Uint8Array) provided = new Uint8Array(raw);
      else if (typeof raw.length === "number") provided = Uint8Array.from(raw);
    }
    if (provided) {
      if (provided.length < PASSWORD_SALT_BYTES) {
        throw new Error("rule-unlock: salt 至少 " + PASSWORD_SALT_BYTES + " byte");
      }
      return provided;
    }
    if (typeof opts.saltHex === "string" && opts.saltHex) {
      throw new Error("rule-unlock: saltHex 非法");
    }
    var out = new Uint8Array(PASSWORD_SALT_BYTES);
    if (typeof opts.rng === "function") {
      var r = opts.rng(PASSWORD_SALT_BYTES);
      if (!r || typeof r.length !== "number") {
        throw new Error("rule-unlock: opts.rng 必须返回字节数组");
      }
      for (var i = 0; i < out.length; i++) out[i] = Number(r[i]) & 255;
      return out;
    }
    var c = getCrypto();
    if (typeof c.getRandomValues !== "function") {
      throw new Error("rule-unlock: crypto.getRandomValues 不可用");
    }
    c.getRandomValues(out);
    return out;
  }

  // 返回 `v3:<iterations>:<saltHex>:<pbkdf2Sha256Hex>`；只产出哈希，不保存明文。
  function createPasswordHash(password, opts) {
    return Promise.resolve().then(function () {
      opts = opts || {};
      if (typeof password !== "string") {
        throw new TypeError("rule-unlock: password 必须是字符串");
      }
      var iterations = PASSWORD_ITERATIONS_DEFAULT;
      if (opts.iterations != null) {
        var rawIterations = Number(opts.iterations);
        if (!isFinite(rawIterations) || rawIterations < 1) {
          throw new Error("rule-unlock: iterations 必须 ≥ 1");
        }
        iterations = Math.min(Math.round(rawIterations), PASSWORD_ITERATIONS_MAX);
      }
      var salt = resolveSalt(opts);
      return pbkdf2Hex(password, salt, iterations).then(function (hex) {
        return "v3:" + iterations + ":" + hexOf(salt) + ":" + hex;
      });
    });
  }

  function parseFields(iterations, saltHex, hashHex) {
    if (!isFinite(iterations) || iterations < 1 || iterations > PASSWORD_ITERATIONS_MAX) return null;
    if (!isHex(saltHex) || saltHex.length % 2 || saltHex.length < PASSWORD_SALT_BYTES * 2) return null;
    if (!isHex(hashHex) || hashHex.length !== (PASSWORD_BITS / 4)) return null;
    var salt = bytesFromHex(saltHex);
    if (!salt) return null;
    return {
      algo: PASSWORD_ALGO,
      iterations: Math.round(iterations),
      salt: salt,
      saltHex: hexOf(salt),
      hash: hashHex.toLowerCase(),
    };
  }

  // 接受 `v3:` 字符串，也接受 normalizeUnlockConfig 的 { algo, iterations, salt, hash } 对象。
  // 非法 / 不支持的格式一律返回 null（fail-closed，不抛异常）。
  function parsePasswordHash(stored) {
    try {
      var raw = stored;
      if (isObj(raw)) {
        if (typeof raw.hash === "string" && raw.hash.indexOf("v3:") === 0) {
          raw = raw.hash;
        } else {
          var algo = String(raw.algo || PASSWORD_ALGO).toUpperCase();
          if (algo !== PASSWORD_ALGO) return null;
          return parseFields(Number(raw.iterations), String(raw.salt != null ? raw.salt : (raw.saltHex || "")), String(raw.hash || ""));
        }
      }
      if (typeof raw !== "string") return null;
      var parts = raw.split(":");
      if (parts.length !== 4 || parts[0] !== "v3") return null;
      return parseFields(Number(parts[1]), parts[2], parts[3]);
    } catch (_) {
      return null;
    }
  }

  // 常数时间比较；格式非法 / WebCrypto 不可用时 resolve(false)。
  function verifyPasswordHash(stored, password) {
    return Promise.resolve().then(function () {
      var parsed = parsePasswordHash(stored);
      if (!parsed) return false;
      if (typeof password !== "string") return false;
      return pbkdf2Hex(password, parsed.salt, parsed.iterations).then(function (hex) {
        return constantTimeEqual(hex, parsed.hash);
      });
    }).catch(function () {
      return false;
    });
  }

  // 把 `v3:` 字符串转成可放进 rule.unlockConfig.password 的对象。
  function passwordHashToConfig(stored) {
    var parsed = parsePasswordHash(stored);
    if (!parsed) return null;
    return {
      algo: PASSWORD_ALGO,
      iterations: parsed.iterations,
      salt: parsed.saltHex,
      hash: parsed.hash,
    };
  }

  // ── 解锁配置 / grant ────────────────────────────────────────────────
  function unlockConfigOf(rule) {
    var u = rule && rule.unlockConfig;
    if (typeof root.normalizeUnlockConfig === "function") {
      return root.normalizeUnlockConfig(isObj(u) ? u : {});
    }
    u = isObj(u) ? u : {};
    var methods = Array.isArray(u.methods) ? u.methods.slice() : [];
    return {
      enabled: u.enabled === true && methods.length > 0,
      methods: methods,
      dailyLimit: clampInt(u.dailyLimit, 0, 100, 1),
      cooldownMins: clampInt(u.cooldownMins, 0, 10080, 0),
      exemptionMins: clampInt(u.exemptionMins, 1, 1440, 5),
      scope: u.scope === "session" ? "session" : "segment",
      requireReason: u.requireReason === true,
      reasonMinChars: clampInt(u.reasonMinChars, 0, 500, 0),
      password: isObj(u.password) ? u.password : null,
      paymentMock: { enabled: !!(u.paymentMock && u.paymentMock.enabled), priceLabel: "" },
      timedExemption: { enabled: !!(u.timedExemption && u.timedExemption.enabled) },
      admin: { enabled: !!(u.admin && u.admin.enabled), tokenHash: "" },
    };
  }

  function requireNow(ctx) {
    if (!ctx || !isFinite(Number(ctx.now))) {
      throw new TypeError("rule-unlock: ctx.now 必须是有限 epoch ms");
    }
    return Number(ctx.now);
  }

  // 当前 BLOCK 的自然结束：优先用调用方传入的时间层结果，否则用注入时钟现算。
  // 拿不到返回 Infinity（grant.until 由 exemptionMins 封顶）。
  function resolveNaturalEnd(rule, ctx) {
    ctx = ctx || {};
    if (ctx.naturalUnlockAt != null && isFinite(Number(ctx.naturalUnlockAt))) return Number(ctx.naturalUnlockAt);
    if (ctx.timeResult && ctx.timeResult.naturalUnlockAt != null && isFinite(Number(ctx.timeResult.naturalUnlockAt))) {
      return Number(ctx.timeResult.naturalUnlockAt);
    }
    if (typeof root.evaluateTimeLayer !== "function") return Infinity;
    try {
      var clock = ctx.clock;
      if (!clock || typeof clock.now !== "function") {
        clock = sampleClock(
          { now: function () { return Number(ctx.now); }, timezone: function () { return timezoneOf(ctx); }, anomaly: function () { return null; }, runtime: function () { return null; } },
          Number(ctx.now)
        );
      }
      var tr = root.evaluateTimeLayer(normalizeRuleSafe(rule), clock);
      if (tr && tr.state === "BLOCK" && tr.naturalUnlockAt != null && isFinite(Number(tr.naturalUnlockAt))) {
        return Number(tr.naturalUnlockAt);
      }
    } catch (_) { /* 时间层不可信时按无自然结束处理 */ }
    return Infinity;
  }

  // grant.until = min(当前 BLOCK 自然结束, now + exemptionMins)；不修改规则。
  function makeGrant(rule, method, ctx) {
    ctx = ctx || {};
    var now = requireNow(ctx);
    var cfg = unlockConfigOf(rule);
    var naturalEnd = resolveNaturalEnd(rule, ctx);
    var byExemption = now + cfg.exemptionMins * MINUTE_MS;
    var until = Math.min(naturalEnd, byExemption);
    return {
      ruleId: String((rule && rule.id) || ""),
      method: String(method == null ? "" : method).toLowerCase(),
      grantedAt: now,
      until: isFinite(until) ? until : byExemption,
      scope: cfg.scope,
      exemptionMins: cfg.exemptionMins,
      localDate: localDateOf(now, ctx),
    };
  }

  function isGrantActive(grant, now) {
    if (!grant) return false;
    var until = Number(grant.until);
    var n = Number(now);
    if (!isFinite(until) || !isFinite(n)) return false;
    return until > n;
  }

  function fail(error, extra) {
    var out = { ok: false, error: error, counted: false };
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        if (extra[k] != null) out[k] = extra[k];
      });
    }
    return out;
  }

  function nextLocalDayStart(now, ctx) {
    if (typeof root.localDateKey !== "function" || typeof root.addDaysKey !== "function" ||
        typeof root.epochForLocalDateStart !== "function") return null;
    try {
      var key = root.localDateKey(now, timezoneOf(ctx));
      return root.epochForLocalDateStart(root.addDaysKey(key, 1), timezoneOf(ctx));
    } catch (_) {
      return null;
    }
  }

  // 提前解锁：只读规则 + 调用注入的 host 校验；失败返回 UNLOCK_ERROR 枚举，可重试。
  async function attemptEarlyUnlock(rule, method, credential, ctx) {
    ctx = ctx || {};
    var now = requireNow(ctx);
    var cfg = unlockConfigOf(rule);
    var E = errors();
    var m = String(method == null ? "" : method).toLowerCase();
    var cred = isObj(credential) ? credential : {};

    if (!cfg.enabled) return fail(E.UNLOCK_DISABLED);
    if (cfg.methods.indexOf(m) < 0) return fail(E.METHOD_NOT_ALLOWED);

    // 只有当前时间层确实是 BLOCK 才需要「提前解锁」；ALLOW / 已有 grant 时
    // 再解锁只会白白消耗当日次数，直接拒绝且不计数。
    var timeState = ctx.timeState != null ? String(ctx.timeState).toUpperCase()
      : (ctx.timeResult && ctx.timeResult.state ? String(ctx.timeResult.state).toUpperCase() : null);
    if (timeState && timeState !== "BLOCK") return fail(E.NOT_LOCKED);

    var used = Number(ctx.successCountToday);
    if (!isFinite(used) || used < 0) used = 0;
    if (cfg.dailyLimit <= 0 || used >= cfg.dailyLimit) {
      return fail(E.DAILY_LIMIT, { retryAt: nextLocalDayStart(now, ctx) });
    }

    var cooldownMs = cfg.cooldownMins * MINUTE_MS;
    var lastSuccessAt = Number(ctx.lastSuccessAt);
    if (cooldownMs > 0 && ctx.lastSuccessAt != null && isFinite(lastSuccessAt) &&
        now < lastSuccessAt + cooldownMs) {
      // 冷却内拒绝，不消耗次数、不接触凭据。
      return fail(E.COOLDOWN, { retryAt: lastSuccessAt + cooldownMs });
    }

    var host = isObj(ctx.host) ? ctx.host : {};

    if (m === "password") {
      if (!cfg.password) return fail(E.NO_PASSWORD);
      if (typeof cred.password !== "string") return fail(E.BAD_CREDENTIAL);
      var valid = false;
      try {
        valid = typeof host.verifyPassword === "function"
          ? await host.verifyPassword(cfg.password, cred.password)
          : await verifyPasswordHash(cfg.password, cred.password);
      } catch (_) {
        return fail(E.BAD_CREDENTIAL);
      }
      if (!valid) return fail(E.BAD_CREDENTIAL);
    } else if (m === "payment_mock") {
      if (!cfg.paymentMock.enabled) return fail(E.DISABLED);
      if (typeof host.requestMockPayment !== "function") return fail(E.DISABLED);
      var pay = null;
      try {
        pay = await host.requestMockPayment({
          ruleId: String((rule && rule.id) || ""),
          provider: "mock",
          method: "payment_mock",
          priceLabel: cfg.paymentMock.priceLabel,
          now: now,
        });
      } catch (_) {
        return fail(E.PAYMENT_CANCELLED);
      }
      if (!pay || pay.ok !== true) return fail(E.PAYMENT_CANCELLED);
    } else if (m === "timed_exemption") {
      if (!cfg.timedExemption.enabled) return fail(E.DISABLED);
    } else if (m === "admin") {
      if (!cfg.admin.enabled || !cfg.admin.tokenHash) return fail(E.BAD_ADMIN_TOKEN);
      if (typeof host.verifyAdminToken !== "function") return fail(E.BAD_ADMIN_TOKEN);
      var token = cred.adminToken != null ? cred.adminToken : cred.token;
      if (typeof token !== "string" || !token) return fail(E.BAD_ADMIN_TOKEN);
      var adminOk = false;
      try {
        adminOk = await host.verifyAdminToken(cfg.admin.tokenHash, token);
      } catch (_) {
        return fail(E.BAD_ADMIN_TOKEN);
      }
      if (!adminOk) return fail(E.BAD_ADMIN_TOKEN);
    } else {
      return fail(E.METHOD_NOT_ALLOWED);
    }

    return { ok: true, grant: makeGrant(rule, m, ctx), counted: true };
  }

  // ── 解锁预算（UI 用：今日剩余次数 / 冷却）────────────────────────────
  function usageEntryOf(usage, ruleId) {
    if (!isObj(usage)) return {};
    if (usage[ruleId] !== undefined) {
      var u = usage[ruleId];
      if (typeof u === "number") return { count: u, lastSuccessAt: null };
      if (isObj(u)) return u;
      return {};
    }
    return usage;
  }

  // 每日次数按「本地日」计：跨天后旧计数归零，但冷却仍按上次成功时刻跨天生效。
  function usageToday(entry, now, opts) {
    var e = isObj(entry) ? entry : {};
    var today = null;
    if (typeof opts === "string" && opts) today = opts;
    else if (isObj(opts) && typeof opts.localDate === "string" && opts.localDate) today = opts.localDate;
    else if (typeof root.localDateKey === "function") {
      try { today = root.localDateKey(Number(now), isObj(opts) ? opts.tz : undefined); } catch (_) { today = null; }
    }
    if (today && typeof e.date === "string" && e.date && e.date !== today) {
      return Object.assign({}, e, { count: 0, successCountToday: 0, usedToday: 0 });
    }
    return e;
  }

  function summarizeUnlockBudget(rule, usage, now, opts) {
    var cfg = unlockConfigOf(rule);
    var entry = usageToday(usageEntryOf(usage, String((rule && rule.id) || "")), now, opts);
    var used = entry.successCountToday != null ? entry.successCountToday
      : entry.usedToday != null ? entry.usedToday
      : entry.count;
    used = Number(used);
    if (!isFinite(used) || used < 0) used = 0;
    var current = Number(now);
    if (!isFinite(current)) current = 0;
    var lastSuccessAt = Number(entry.lastSuccessAt);
    var cooldownUntil = 0;
    if (cfg.cooldownMins > 0 && entry.lastSuccessAt != null && isFinite(lastSuccessAt)) {
      cooldownUntil = lastSuccessAt + cfg.cooldownMins * MINUTE_MS;
    }
    var inCooldown = cooldownUntil > current;
    var remainingToday = Math.max(0, cfg.dailyLimit - used);
    var reason = !cfg.enabled ? "UNLOCK_DISABLED"
      : remainingToday <= 0 ? "DAILY_LIMIT"
        : inCooldown ? "COOLDOWN" : null;
    return {
      enabled: cfg.enabled,
      methods: cfg.methods.slice(),
      dailyLimit: cfg.dailyLimit,
      usedToday: used,
      remainingToday: remainingToday,
      cooldownUntil: inCooldown ? cooldownUntil : 0,
      cooldownRemainingMins: inCooldown ? Math.ceil((cooldownUntil - current) / MINUTE_MS) : 0,
      exemptionMins: cfg.exemptionMins,
      scope: cfg.scope,
      canUnlock: cfg.enabled && remainingToday > 0 && !inCooldown,
      reason: reason,
    };
  }

  // ── 拦截页突破出口判定 ─────────────────────────────────────────────
  // overrideConfig.mode === "locked" 不给突破按钮；open / reason 给。
  // TIME_ANOMALY 一律按 locked 处理（时间不可信，fail-closed）。
  function blockPagePolicy(rule, decision, settings) {
    var r = isObj(rule) ? rule : {};
    var cfg = overrideConfigOf(r);
    var anomaly = String(decision == null ? "" : decision).toUpperCase() === "TIME_ANOMALY";
    var mode = anomaly ? "locked" : cfg.mode;
    var allowed = !anomaly && mode !== "locked";
    return {
      overrideAllowed: allowed,
      overrideMode: mode,
      overrideRequireReason: allowed && mode === "reason",
      overrideReasonMinChars: allowed && mode === "reason" ? cfg.reasonMinChars : 0,
      showUnlock: !anomaly && !!(r.unlockConfig && r.unlockConfig.enabled),
    };
  }

  // ── 采样工具（isRuleTightening / impact 共用）────────────────────────
  function sampleClock(base, t) {
    var tz = undefined;
    var anomaly = null;
    try {
      if (base && typeof base.timezone === "function") tz = base.timezone();
      if (base && typeof base.anomaly === "function") anomaly = base.anomaly();
    } catch (_) { /* 忽略 */ }
    return {
      now: function () { return t; },
      timezone: function () { return tz; },
      anomaly: function () { return anomaly; },
      runtime: function (key) {
        if (base && typeof base.runtime === "function") {
          try { return base.runtime(key); } catch (_) { return null; }
        }
        return null;
      },
    };
  }

  function sampleOptions(opts) {
    opts = isObj(opts) ? opts : {};
    var days = Number(opts.days != null ? opts.days : opts.sampleDays);
    if (!isFinite(days) || days <= 0) days = DEFAULT_SAMPLE_DAYS;
    days = Math.min(days, MAX_SAMPLE_DAYS);
    var stepMins = Number(opts.sampleStepMins != null ? opts.sampleStepMins : opts.stepMins);
    if (!isFinite(stepMins) || stepMins <= 0) stepMins = DEFAULT_SAMPLE_STEP_MINS;
    stepMins = Math.max(1, Math.min(stepMins, 1440));
    return { days: days, stepMs: Math.round(stepMins * MINUTE_MS) };
  }

  function requireTimeLayer(where) {
    if (typeof root.evaluateTimeLayer !== "function") {
      throw new Error(where + ": rule-time.js（evaluateTimeLayer）未加载");
    }
  }

  // 轻量单规则状态采样。evaluateTimeLayer 每次都会扫描未来 366 天的边界（契约 §2.3），
  // 14 天 × 5 分钟网格会让守卫卡死；这里对旧判定路径改用 rule-time 导出的细粒度原语
  // evaluateSegment / withinEffectiveRange，按契约 §2.2 的单规则合成取状态
  // （段语义仍完全来自时间层，不做第二套时间语义）。缺少原语时退回 evaluateTimeLayer。
  //
  // 阶段 2 的锁定类型里，POMODORO / GATE / LIMIT 的判定不来自 segments
  //（番茄钟是墙钟 x/y、闸门恒拦、限定时间看运行态额度），段采样会失真；
  // 这三类直接退回 evaluateTimeLayer —— 它们不会走 366 天边界扫描，单次很便宜，
  // 再由 lockSampleBucket 合并「状态必然相同」的采样点，避免整张网格重复判定。
  // SCHEDULE / TIMED / lockType 空仍走上面的轻量段路径（段语义与旧行为完全一致）。
  function lockSampleBucket(rule, lockType, clock, now) {
    var c = sampleClock(clock, now);
    var tz = c.timezone();
    var anomalyFlag = c.anomaly() ? "1" : "0";
    var hasRange = !!(rule.effectiveFrom || rule.effectiveTo);
    var parts = root.ruleTzParts(now, tz);
    var dateKey = parts.dateKey;
    var minuteOfDay = parts.hour * 60 + parts.minute;
    if (lockType === "POMODORO") {
      // 番茄钟状态只由本地墙钟分钟决定（边界都落在整分钟）；生效日期不同才需要分桶。
      return "POMODORO|" + anomalyFlag + "|" + (hasRange ? dateKey : "") + "|" + minuteOfDay;
    }
    if (lockType === "GATE") {
      // 闸门恒拦；只有生效日期会改变结果。
      return "GATE|" + anomalyFlag + "|" + (hasRange ? dateKey : "");
    }
    // LIMIT：状态只由「采样当天日期 + 运行态（日期 / 已用秒数）」决定。
    var rt = c.runtime("limit_" + rule.id);
    return "LIMIT|" + anomalyFlag + "|" + dateKey + "|" +
      String((rt && rt.date) || "") + "|" + String(rt ? Number(rt.secs) || 0 : 0);
  }

  // cache 只在 collectBlockRuns / removedBlockWindows 的单次遍历内复用，避免跨次污染。
  function sampleLockTypeState(rule, lockType, clock, now, cache) {
    requireTimeLayer("sampleRuleState");
    var c = sampleClock(clock, now);
    if (cache) {
      var bucket = lockSampleBucket(rule, lockType, c, now);
      if (cache.has(bucket)) return cache.get(bucket);
      var first = root.evaluateTimeLayer(rule, c);
      var state = first && first.state ? first.state : "INACTIVE";
      cache.set(bucket, state);
      return state;
    }
    var tr = root.evaluateTimeLayer(rule, c);
    return tr && tr.state ? tr.state : "INACTIVE";
  }

  function sampleRuleState(rule, clock, now, cache) {
    if (!rule || rule.enabled === false) return "INACTIVE";
    if (!Array.isArray(rule.segments)) rule = normalizeRuleSafe(rule);
    var lockType = String(rule.lockType || "").toUpperCase();
    if (lockType && lockType !== "SCHEDULE" && lockType !== "TIMED") {
      return sampleLockTypeState(rule, lockType, clock, now, cache);
    }
    if (typeof root.evaluateSegment === "function" && typeof root.withinEffectiveRange === "function") {
      var c = sampleClock(clock, now);
      var tz = c.timezone();
      var range = root.withinEffectiveRange(rule, now, tz);
      if (!range.active) return "INACTIVE";
      if (c.anomaly()) return "BLOCK"; // 与 rule-time 一致：时钟异常 fail-closed
      // 锁定倒计时：段语义仍是轻量路径，但「立即锁定」运行态覆盖段结果（rule-time §2.4）。
      if (lockType === "TIMED") {
        var timedRt = c.runtime("timed_" + rule.id);
        var timedUntil = timedRt ? Number(timedRt.until) : NaN;
        if (isFinite(timedUntil) && timedUntil > now) return "BLOCK";
      }
      var anyHit = false;
      var blocked = false;
      var segs = rule.segments || [];
      for (var i = 0; i < segs.length; i++) {
        var hit = root.evaluateSegment(segs[i], c);
        if (!hit) continue;
        anyHit = true;
        if (hit.state === "BLOCK") blocked = true;
      }
      if (blocked) return "BLOCK";
      if (anyHit) return "ALLOW";
      return rule.defaultState || "ALLOW";
    }
    requireTimeLayer("sampleRuleState");
    var tr = root.evaluateTimeLayer(rule, sampleClock(clock, now));
    return tr && tr.state ? tr.state : "INACTIVE";
  }

  function stateAt(rule, baseClock, t, cache) {
    return sampleRuleState(rule, baseClock, t, cache);
  }

  // 收集未来采样窗口内的 BLOCK 区间（把连续的采样点并成窗口）。
  function collectBlockRuns(rule, clock, opts) {
    var out = [];
    if (!rule || rule.enabled === false) return out;
    requireTimeLayer("collectBlockRuns");
    var so = sampleOptions(opts);
    var start = Number(clock.now());
    var end = start + so.days * DAY_MS;
    var open = null;
    var cache = new Map(); // 锁定类型的等价状态缓存（单次遍历内有效）
    for (var t = start; t < end; t += so.stepMs) {
      var blocked = stateAt(rule, clock, t, cache) === "BLOCK";
      if (blocked) {
        if (open && open.end === t) {
          open.end = Math.min(t + so.stepMs, end);
        } else {
          open = { start: t, end: Math.min(t + so.stepMs, end) };
          out.push(open);
        }
      } else {
        open = null;
      }
    }
    return out;
  }

  // before 为 BLOCK、after 不是 BLOCK 的采样区间 = 本次修改移除的拦截时段。
  function removedBlockWindows(before, after, clock, opts) {
    var out = [];
    if (!before || before.enabled === false) return out;
    requireTimeLayer("removedBlockWindows");
    var so = sampleOptions(opts);
    var start = Number(clock.now());
    var end = start + so.days * DAY_MS;
    var open = null;
    var cacheBefore = new Map();
    var cacheAfter = new Map();
    for (var t = start; t < end; t += so.stepMs) {
      var wasBlocked = stateAt(before, clock, t, cacheBefore) === "BLOCK";
      var stillBlocked = after && after.enabled !== false && stateAt(after, clock, t, cacheAfter) === "BLOCK";
      if (wasBlocked && !stillBlocked) {
        if (open && open.end === t) {
          open.end = Math.min(t + so.stepMs, end);
        } else {
          open = { start: t, end: Math.min(t + so.stepMs, end) };
          out.push(open);
        }
      } else {
        open = null;
      }
    }
    return out;
  }

  // ── 加严判定（契约 §1.5）────────────────────────────────────────────
  function targetKeys(rule) {
    var ts = rule && Array.isArray(rule.targets) ? rule.targets : [];
    return ts.map(function (t) {
      return String(t.kind || "domain") + "|" + String(t.value || "") + "|" + String(t.match || "");
    });
  }

  function exceptionKeys(rule) {
    var ex = rule && Array.isArray(rule.exceptions) ? rule.exceptions : [];
    return ex.map(function (t) {
      return String(t.kind || "domain") + "|" + String(t.value || "") + "|" + String(t.match || "");
    });
  }

  // 适用范围变小 = 加严的反面：
  //   - 目标少了 → 放宽
  //   - 对象白名单多了 → 放宽（更多对象脱离这条规则）
  function targetsShrunk(before, after) {
    var bk = targetKeys(before);
    var ak = targetKeys(after);
    for (var i = 0; i < bk.length; i++) {
      if (ak.indexOf(bk[i]) < 0) return true;
    }
    var be = exceptionKeys(before);
    var ae = exceptionKeys(after);
    for (var j = 0; j < ae.length; j++) {
      if (be.indexOf(ae[j]) < 0) return true;
    }
    return false;
  }

  function timeSignature(rule) {
    return JSON.stringify({
      // 阶段 2：锁定类型与类型配置同样属于「时间语义」，否则改 allowMins / dailyMins
      // 这类配置会被 sameTimeSignature 误判成「时间没变 = 加严」。
      lockType: rule.lockType || "",
      pomodoro: rule.pomodoro || null,
      gate: rule.gate || null,
      schedule: rule.schedule || null,
      timed: rule.timed || null,
      limit: rule.limit || null,
      timeModel: rule.timeModel,
      defaultState: rule.defaultState,
      segments: rule.segments || [],
      effectiveFrom: rule.effectiveFrom || null,
      effectiveTo: rule.effectiveTo || null,
    });
  }

  function sameTimeSignature(before, after) {
    return timeSignature(before) === timeSignature(after);
  }

  // 提前解锁能力是否被增强（增加 method / 提高 dailyLimit / 降低 cooldown / 延长豁免）。
  function unlockAbilityIncreased(before, after) {
    var bc = unlockConfigOf(before);
    var ac = unlockConfigOf(after);
    if (!ac.enabled) return false;
    if (!bc.enabled) return true;
    for (var i = 0; i < ac.methods.length; i++) {
      if (bc.methods.indexOf(ac.methods[i]) < 0) return true;
    }
    if (ac.dailyLimit > bc.dailyLimit) return true;
    if (ac.cooldownMins < bc.cooldownMins) return true;
    if (ac.exemptionMins > bc.exemptionMins) return true;
    return false;
  }

  // 未来 14 天采样：after 的 BLOCK 集合必须是 before 的超集；
  // 且解锁能力不增加、目标不缩小、强度不降低、规则仍启用。
  function isRuleTightening(before, after, clock, opts) {
    if (!before || !after) return false;
    var b = normalizeRuleSafe(before);
    var a = normalizeRuleSafe(after);
    if (a.enabled === false) return false;

    var bCfg = overrideConfigOf(b);
    var aCfg = overrideConfigOf(a);
    if ((OVERRIDE_RANK[aCfg.mode] || 0) < (OVERRIDE_RANK[bCfg.mode] || 0)) return false;
    if (targetsShrunk(b, a)) return false;
    if (unlockAbilityIncreased(b, a)) return false;
    if (sameTimeSignature(b, a)) return true;

    if (!clock || typeof clock.now !== "function") {
      throw new TypeError("isRuleTightening: clock 必填（需要未来 14 天采样）");
    }
    requireTimeLayer("isRuleTightening");
    // 系统时间异常时无法证明加严：fail-closed，按「不算加严」处理（需解锁）。
    if (typeof clock.anomaly === "function" && clock.anomaly()) return false;

    // after 的 BLOCK 集合是 before 的超集 ⇔ 没有「原先是 BLOCK、现在不是 BLOCK」的时段。
    return removedBlockWindows(b, a, clock, opts).length === 0;
  }

  // ── 规则变更保护（契约 §3.3 / 阶段 1 §4）────────────────────────────
  // 只有 overrideConfig.mode === "locked" 的规则受保护：任何内容变化（保存 / 删除 / 关闭）
  // 都要 ENGINE_RULE_AUTH token；open / reason 档不拦。
  function guardRuleChange(before, after, clock, opts) {
    var result = {
      allowed: true,
      needsUnlock: false,
      violations: [],
      impact: { blockWindowsRemoved: [] },
    };
    if (!before) return result;

    var b = normalizeRuleSafe(before);
    var bCfg = overrideConfigOf(b);
    if (bCfg.mode !== "locked") return result;

    if (!clock || typeof clock.now !== "function") {
      throw new TypeError("guardRuleChange: clock 必填");
    }

    opts = isObj(opts) ? opts : {};
    var anomaly = typeof clock.anomaly === "function" ? clock.anomaly() : null;
    var flags = [];
    var removed = null;
    var a = after == null ? null : normalizeRuleSafe(after);

    if (a === null) {
      flags.push("DELETE");
      // 时间不可信时不编造「影响哪些时段」。
      removed = anomaly ? [] : collectBlockRuns(b, clock, opts);
    } else if (ruleContentHash(b) === ruleContentHash(a)) {
      // 内容没变：不需要密码。
    } else if (a.enabled === false) {
      flags.push("DISABLE");
      removed = anomaly ? [] : collectBlockRuns(b, clock, opts);
    } else {
      // locked 规则任何内容变化都要解锁（含加严：避免借「只加个时段」绕过密码）。
      if (!sameTimeSignature(b, a)) {
        if (anomaly) {
          // 时间不可信时 fail-closed：无法证明只是加严，一律要求解锁。
          flags.push("RELAX_TIME");
        } else {
          removed = removedBlockWindows(b, a, clock, opts);
          if (removed.length > 0) flags.push("RELAX_TIME");
        }
      }
      if (targetsShrunk(b, a)) flags.push("CHANGE_TARGETS");
      if ((OVERRIDE_RANK[overrideConfigOf(a).mode] || 0) < (OVERRIDE_RANK[bCfg.mode] || 0)) {
        flags.push("LOWER_OVERRIDE");
      }
      if (unlockAbilityIncreased(b, a)) flags.push("ADD_UNLOCK");
      if (!flags.length) flags.push("CONTENT_CHANGE");
    }

    var violations = VIOLATION_ORDER.filter(function (v) { return flags.indexOf(v) >= 0; });
    result.violations = violations;
    result.needsUnlock = violations.length > 0;
    result.allowed = !result.needsUnlock;
    result.impact.blockWindowsRemoved = removed || [];
    return result;
  }

  // ── 规则变更日志（契约 §6.4，EN-18）────────────────────────────────
  function stableHash(str) {
    if (typeof root.ruleStableHash === "function") return root.ruleStableHash(str);
    var h = 2166136261;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function ruleHash(rule) {
    if (!rule) return null;
    var n = normalizeRuleSafe(rule);
    var sig = typeof root.ruleSignature === "function" ? root.ruleSignature(n) : JSON.stringify(n);
    // ruleSignature 不含 enabled（开关是运行态），变更日志的 before/afterHash 必须能区分开关切换。
    return stableHash(sig + "|enabled=" + (n.enabled !== false));
  }

  // 规则全内容哈希：locked 规则「任何内容变化」都要解锁，名字 / 动作 / 保护配置也算内容。
  function ruleContentHash(rule) {
    if (!rule) return null;
    var n = normalizeRuleSafe(rule);
    return stableHash(JSON.stringify({
      id: n.id,
      name: n.name,
      enabled: n.enabled !== false,
      overrideConfig: n.overrideConfig,
      // 阶段 2：锁定类型 / 类型配置也是内容，改 allowMins、闸门秒数、额度都要密码。
      lockType: n.lockType || "",
      pomodoro: n.pomodoro || null,
      gate: n.gate || null,
      schedule: n.schedule || null,
      timed: n.timed || null,
      limit: n.limit || null,
      timeModel: n.timeModel,
      defaultState: n.defaultState,
      targets: n.targets,
      exceptions: n.exceptions,
      segments: n.segments,
      effectiveFrom: n.effectiveFrom,
      effectiveTo: n.effectiveTo,
      unlockConfig: n.unlockConfig,
      actionConfig: n.actionConfig,
      protectionConfig: n.protectionConfig,
      logConfig: n.logConfig,
    }));
  }

  // 只记录 before/after 的哈希与影响时段；不含密码 / token 明文。
  function buildRuleChangeLog(before, after, opts) {
    opts = isObj(opts) ? opts : {};
    var clock = opts.clock || null;
    var guard = opts.guard || (clock ? guardRuleChange(before, after, clock, opts) : null);
    var b = before ? normalizeRuleSafe(before) : null;
    var a = after ? normalizeRuleSafe(after) : null;
    var kind = a === null ? "delete" : (b && b.enabled !== false && a.enabled === false ? "toggle" : "edit");
    var now = isFinite(Number(opts.now)) ? Number(opts.now)
      : (clock && typeof clock.now === "function" ? Number(clock.now()) : 0);
    return {
      ts: now,
      ruleId: (a && a.id) || (b && b.id) || null,
      actor: opts.actor != null ? String(opts.actor) : "user",
      kind: kind,
      beforeHash: ruleHash(before),
      afterHash: ruleHash(after),
      authMethod: opts.authMethod != null ? String(opts.authMethod) : null,
      needsUnlock: !!(guard && guard.needsUnlock),
      violations: guard && guard.violations ? guard.violations.slice() : [],
      impact: {
        blockWindowsRemoved: guard && guard.impact && guard.impact.blockWindowsRemoved
          ? guard.impact.blockWindowsRemoved.slice()
          : [],
      },
    };
  }

  // ── 导出 ───────────────────────────────────────────────────────────
  root.PASSWORD_ALGO = PASSWORD_ALGO;
  root.PASSWORD_SALT_BYTES = PASSWORD_SALT_BYTES;
  root.PASSWORD_ITERATIONS_DEFAULT = PASSWORD_ITERATIONS_DEFAULT;

  root.constantTimeEqual = constantTimeEqual;
  root.createPasswordHash = createPasswordHash;
  root.verifyPasswordHash = verifyPasswordHash;
  root.parsePasswordHash = parsePasswordHash;
  root.passwordHashToConfig = passwordHashToConfig;

  root.makeGrant = makeGrant;
  root.isGrantActive = isGrantActive;
  root.attemptEarlyUnlock = attemptEarlyUnlock;
  root.summarizeUnlockBudget = summarizeUnlockBudget;

  root.isRuleTightening = isRuleTightening;
  root.guardRuleChange = guardRuleChange;
  root.blockPagePolicy = blockPagePolicy;
  root.buildRuleChangeLog = buildRuleChangeLog;
  // 轻量状态采样（与 evaluateTimeLayer 同语义，供长窗口采样用；测试会逐点对照）。
  root.sampleRuleState = sampleRuleState;
})(typeof globalThis !== "undefined" ? globalThis : this);
