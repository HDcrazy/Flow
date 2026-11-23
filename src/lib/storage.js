// FocusFlow shared storage + date helpers — single source of truth.
// Loaded via importScripts() in the service worker AND via <script src> in pages.
// Exposes: gSync, sSync, gLocal, sLocal, todayKey on globalThis.
(function (root) {
  // Polyfill chrome.storage for environment safety (file://, local testing, or unsupported browsers)
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.sync) {
    const memoryStore = {};
    root.chrome = root.chrome || {};
    root.chrome.storage = root.chrome.storage || {};
    root.chrome.storage.sync = {
      get: (keys, cb) => {
        let res = {};
        if (!keys) res = { ...memoryStore };
        else if (typeof keys === "string") res[keys] = memoryStore[keys];
        else if (Array.isArray(keys)) keys.forEach(k => res[k] = memoryStore[k]);
        else if (typeof keys === "object") {
          Object.keys(keys).forEach(k => res[k] = memoryStore[k] !== undefined ? memoryStore[k] : keys[k]);
        }
        if (cb) setTimeout(() => cb(res), 0);
        return Promise.resolve(res);
      },
      set: (obj, cb) => {
        if (obj && typeof obj === "object") Object.assign(memoryStore, obj);
        if (cb) setTimeout(() => cb(), 0);
        return Promise.resolve();
      }
    };
    root.chrome.storage.local = root.chrome.storage.sync;
    root.chrome.storage.onChanged = { addListener: () => {}, removeListener: () => {} };
  }

  // Polyfill chrome.storage.session with chrome.storage.local if session storage is unsupported (like in Firefox)
  if (typeof chrome !== "undefined" && chrome.storage && !chrome.storage.session) {
    chrome.storage.session = chrome.storage.local;
  }

  function _logErr(label) {
    try {
      const err = chrome.runtime.lastError;
      if (err) console.warn("[FF storage]", label, err.message);
    } catch (_) {}
  }

  // FF v6.18: Smart Memory Cache to prevent 48x redundant disk reads of sync settings
  let _syncCache = null;
  let _syncCachePromise = null;
  const _cachedSyncKeys = new Set();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "sync" && (changes.settings || changes.customCategories)) {
        _syncCache = null;
        _cachedSyncKeys.clear();
      }
    });
  } catch (_) {}

  root.gSync = function (keys) {
    if (_syncCache) {
      if (!keys) return Promise.resolve(_syncCache);
      const resObj = {};
      const keysArr = Array.isArray(keys) ? keys : [keys];
      let hit = true;
      keysArr.forEach(k => {
        if (!_cachedSyncKeys.has(k)) hit = false;
        else if (_syncCache[k] !== undefined) resObj[k] = _syncCache[k];
      });
      if (hit) return Promise.resolve(resObj);
    }

    if (_syncCachePromise) {
      return _syncCachePromise.then(() => {
        if (_syncCache) {
          if (!keys) return _syncCache;
          const resObj = {};
          const keysArr = Array.isArray(keys) ? keys : [keys];
          let hit = true;
          keysArr.forEach(k => {
            if (!_cachedSyncKeys.has(k)) hit = false;
            else if (_syncCache[k] !== undefined) resObj[k] = _syncCache[k];
          });
          if (hit) return resObj;
        }
        return root.gSync(keys);
      });
    }

    const p = new Promise((res) => {
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
          chrome.storage.sync.get(keys, (r) => {
            _logErr("gSync");
            const data = r || {};
            if (data.settings !== undefined) {
              let s = data.settings;
              if (typeof s !== "object" || s === null || Array.isArray(s)) s = {};
              s.idleTimeout = typeof s.idleTimeout === "number" ? s.idleTimeout : 30;
              s.passcodeEnabled = typeof s.passcodeEnabled === "boolean" ? s.passcodeEnabled : false;
              s.passcodeHash = typeof s.passcodeHash === "string" ? s.passcodeHash : "";
              s.freeTimeHours = Array.isArray(s.freeTimeHours) ? s.freeTimeHours : [];
              s.timeWarningEnabled = typeof s.timeWarningEnabled === "boolean" ? s.timeWarningEnabled : true;
              s.timeWarningSecs = typeof s.timeWarningSecs === "number" ? s.timeWarningSecs : 60;
              s.maxGapSecs = typeof s.maxGapSecs === "number" ? s.maxGapSecs : 300;
              s.trackMedia = typeof s.trackMedia === "boolean" ? s.trackMedia : true;
              s.minVisitSecs = typeof s.minVisitSecs === "number" ? s.minVisitSecs : 0;
              s.trackLocalFiles = typeof s.trackLocalFiles === "boolean" ? s.trackLocalFiles : false;
              // 无痕追踪默认关闭；打开后无痕窗口的用时并进同一份统计（见 SW 的
              // isIncognitoTrackingDisabled）。无痕下拦截/DNR 不受这个开关影响。
              s.trackIncognito = typeof s.trackIncognito === "boolean" ? s.trackIncognito : false;
              s.dayRolloverHour = typeof s.dayRolloverHour === "number" ? s.dayRolloverHour : 0;
              s.dataRetentionDays = typeof s.dataRetentionDays === "number" ? s.dataRetentionDays : 365;
              s.autoBackupEnabled = typeof s.autoBackupEnabled === "boolean" ? s.autoBackupEnabled : false;
              s.showIdleBadge = typeof s.showIdleBadge === "boolean" ? s.showIdleBadge : false;
              // v10.2：拦截页「打字写理由才解锁」——解锁需要输入的字数 + 放行分钟数
              s.unlockReasonChars = typeof s.unlockReasonChars === "number" ? s.unlockReasonChars : 20;
              s.unlockReasonMins = typeof s.unlockReasonMins === "number" ? s.unlockReasonMins : 5;
              s.lockAdjustTime = typeof s.lockAdjustTime === "boolean" ? s.lockAdjustTime : true;
              const lockFlags = ["lockDash", "lockSettings", "lockRules", "lockFreetime", "lockTweaks", "lockAdjustTime"];
              lockFlags.forEach(f => { s[f] = typeof s[f] === "boolean" ? s[f] : (f !== "lockDash" && f !== "lockSettings"); });
              data.settings = s;
            }
            _syncCache = { ...(_syncCache || {}), ...data };
            if (keys) {
              const keysArr = Array.isArray(keys) ? keys : [keys];
              keysArr.forEach(k => _cachedSyncKeys.add(k));
            } else {
              Object.keys(data).forEach(k => _cachedSyncKeys.add(k));
            }
            res(data);
          });
        } else {
          res({});
        }
      } catch (e) {
        res({});
      }
    });

    _syncCachePromise = p;
    p.finally(() => { _syncCachePromise = null; });
    return p;
  };

  root.sSync = function (obj) {
    if (obj && (obj.settings !== undefined)) {
      _syncCache = null;
      _cachedSyncKeys.clear();
    }
    return new Promise((res) => {
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
          chrome.storage.sync.set(obj, (r) => {
            _logErr("sSync");
            res(r || {});
          });
        } else {
          res({});
        }
      } catch (e) {
        res({});
      }
    });
  };
  root.gLocal = function (keys) {
    return new Promise((res) =>
      chrome.storage.local.get(keys, (r) => {
        _logErr("gLocal");
        const data = r || {};
        
        // Data Guard: Sanitize cooldownConfig shape and types
        if (data.cooldownConfig !== undefined) {
          let cc = data.cooldownConfig;
          if (typeof cc !== "object" || cc === null || Array.isArray(cc)) {
            cc = {};
          }
          cc.domains = Array.isArray(cc.domains) ? cc.domains : [];
          cc.settings = (typeof cc.settings === "object" && cc.settings !== null && !Array.isArray(cc.settings)) ? cc.settings : {};
          for (const key of Object.keys(cc.settings)) {
            if (cc.settings[key] && typeof cc.settings[key] === "object") {
              let freq = cc.settings[key].frequency;
              if (freq === "always") {
                cc.settings[key].frequency = "everyVisit";
              } else if (freq === "daily") {
                cc.settings[key].frequency = "oncePerDay";
              } else if (freq === "session") {
                cc.settings[key].frequency = "every10min";
              }
              if (root.COOLDOWN_FREQS && !root.COOLDOWN_FREQS.includes(cc.settings[key].frequency)) {
                cc.settings[key].frequency = "every10min";
              }
            }
          }
          cc.reasons = (typeof cc.reasons === "object" && cc.reasons !== null && !Array.isArray(cc.reasons)) ? cc.reasons : {};
          data.cooldownConfig = cc;
        }
        if (data.lastBackupAt === undefined) data.lastBackupAt = 0;
        if (data.blockPresets === undefined) {
          data.blockPresets = [];
        }
        // v10.2：新策略的存储兜底（SW / 内容脚本 / 三个页面都靠这里拿到可用形状）
        if (!Array.isArray(data.categoryRules)) data.categoryRules = [];
        // 旧「锁」功能已删除；遗留 locks 键由 SW 启动时清理。
        if (typeof data.hopGuardState !== "object" || data.hopGuardState === null || Array.isArray(data.hopGuardState)) data.hopGuardState = {};
        if (typeof data.unlockWindows !== "object" || data.unlockWindows === null || Array.isArray(data.unlockWindows)) data.unlockWindows = {};
        if (typeof data.cooldownEscalation !== "object" || data.cooldownEscalation === null || Array.isArray(data.cooldownEscalation)) data.cooldownEscalation = {};
        if (typeof data.tabLimitSeen !== "object" || data.tabLimitSeen === null || Array.isArray(data.tabLimitSeen)) data.tabLimitSeen = {};
        if (typeof data.contentBlock !== "object" || data.contentBlock === null || Array.isArray(data.contentBlock)) {
          data.contentBlock = { enabled: false, keywords: [], scrollFriction: { enabled: false, screens: 3 }, targets: { mode: "all", domains: [] } };
        } else {
          if (typeof data.contentBlock.enabled !== "boolean") data.contentBlock.enabled = false;
          if (!Array.isArray(data.contentBlock.keywords)) data.contentBlock.keywords = [];
          const sf = data.contentBlock.scrollFriction;
          if (typeof sf !== "object" || sf === null || Array.isArray(sf)) {
            data.contentBlock.scrollFriction = { enabled: false, screens: 3 };
          } else {
            if (typeof sf.enabled !== "boolean") sf.enabled = false;
            sf.screens = typeof sf.screens === "number" && sf.screens > 0 ? Math.min(50, sf.screens) : 3;
          }
          // v10.3：适用范围（所有网站 / 指定网站）；老配置没有 targets = 所有网站
          const tg = data.contentBlock.targets;
          if (typeof tg !== "object" || tg === null || Array.isArray(tg)) {
            data.contentBlock.targets = { mode: "all", domains: [] };
          } else {
            tg.mode = tg.mode === "list" ? "list" : "all";
            tg.domains = (Array.isArray(tg.domains) ? tg.domains : [])
              .map(d => String(d || "").trim().toLowerCase())
              .filter(Boolean)
              .slice(0, 500);
          }
        }
        if (data.sessionLimitsState === undefined) data.sessionLimitsState = {};
        res(data);
      })
    );
  };
  root.sLocal = function (obj) {
    return new Promise((res) =>
      chrome.storage.local.set(obj, (r) => {
        _logErr("sLocal");
        res(r);
      })
    );
  };

  // FF v6.6: session storage helpers — data cleared automatically when browser closes.
  // Use for transient runtime state (activeSession, wentIdleAt, lastMediaPing).
  root.gSession = function (keys) {
    return new Promise((res) =>
      chrome.storage.session.get(keys, (r) => {
        _logErr("gSession");
        res(r || {});
      })
    );
  };
  root.sSession = function (obj) {
    return new Promise((res) =>
      chrome.storage.session.set(obj, (r) => {
        _logErr("sSession");
        res(r);
      })
    );
  };

  root.todayKey = function (rolloverHour) {
    if (typeof rolloverHour !== "number") {
      rolloverHour = 0;
      if (_syncCache && _syncCache.settings && typeof _syncCache.settings.dayRolloverHour === "number") {
        rolloverHour = _syncCache.settings.dayRolloverHour;
      }
    }
    const d = new Date();
    if (rolloverHour > 0 && rolloverHour <= 23) {
      d.setHours(d.getHours() - rolloverHour);
    }
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  };
})(typeof self !== "undefined" ? self : this);
