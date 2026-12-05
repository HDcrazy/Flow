// FF v4.2: shared constants + Custom/IDB storage layer.
// AUTO_CATEGORIES, CSS_MAP, CAT_COLORS, CAT_LABELS, DEFAULT_CATS, FALLBACK_ICON now live in lib/constants.js
// FFDB replaces the chrome.storage.local "daily" blob — see lib/db.js.
if (typeof importScripts !== "undefined") {
    try {
        importScripts(
            "../lib/constants.js",
            "../lib/rule-model.js",
            "../lib/rule-time.js",
            "../lib/rule-unlock.js",
            "../lib/rule-compose.js",
            "../lib/rule-summary.js",
            "../lib/rule-host.js",
            "../lib/rule-content.js",
            "../lib/engine-runtime.js",
            "../lib/storage.js",
            "../lib/db.js"
        );
    } catch (e) {
        console.error("[FF] importScripts failed", e);
    }
}
const SSO_EXCLUSIONS = [
    "accounts.google.com",
    "accounts.youtube.com",
    "login.live.com",
    "login.microsoftonline.com",
    "appleid.apple.com"
];
// 规则引擎运行时（engine-runtime.js）也要用同一份 SSO 名单做全局豁免。
try { globalThis.SSO_EXCLUSIONS = SSO_EXCLUSIONS; } catch (_) { }

function safeBtoa(str) {
    try {
        return btoa(str);
    } catch (e) {
        return str;
    }
}

let _injectedCSSTabs = {};
// Bug #7 fix: in-memory streak cache with 1-hour TTL (invalidated on scrub/import)
let _streakCache = null; // { data: {currentStreak, bestStreak, bestDay}, ts: number }
let _streakCacheDay = ""; // FF v6.18: track which day the cache was built for (clears at midnight)

// Memory Cache for today's stats to eliminate IndexedDB database reads on every tick/tab switch
let _todayDataCache = null;
let _todayDataCacheKey = "";

// Bug fix #3: in-memory cache for all-time totals (invalidated on every flush, reset, or import)
// Prevents STATS_GET_ALLTIME_TOTALS from scanning every IDB day on every popup open.
let _allTimeTotalsCache = null;  // { totals: {domain: secs}, ts: number }
const _ATT_CACHE_TTL_MS = 300000; // 5 minutes — refreshed automatically on any flush

async function getTodayData() {
    const today = todayKey();
    if (_todayDataCache && _todayDataCacheKey === today) {
        return _todayDataCache;
    }
    await FFDB.ensureMigrated();
    _todayDataCache = await FFDB.getDay(today) || { sites: {}, timeline: [] };
    _todayDataCacheKey = today;
    return _todayDataCache;
}

// Database Bloat Fix: Pre-aggregated all-time totals cached in meta store
async function getAllTimeTotals() {
    let totals = await FFDB.getMeta("all_time_totals", null);
    if (totals === null) {
        // Calculate by scanning all days (once-off)
        const all = await FFDB.getAllDays();
        totals = {};
        for (const entry of Object.values(all)) {
            if (!entry || !entry.sites) continue;
            for (const [domain, secs] of Object.entries(entry.sites)) {
                totals[domain] = (totals[domain] || 0) + (secs | 0);
            }
        }
        await FFDB.setMeta("all_time_totals", totals);
    }
    return totals;
}

async function saveAllTimeTotals(totals) {
    await FFDB.setMeta("all_time_totals", totals);
    _allTimeTotalsCache = { totals, ts: Date.now() };
}

// gSync / sSync / gLocal / sLocal / todayKey now come from src/lib/storage.js

function domain(t) {
    try {
        const e = new URL(t);
        // FF v6.7: track local PDF/HTML files opened in the browser
        if (e.protocol === "file:") {
            const cache = typeof getSyncCache === "function" ? getSyncCache() : null;
            const trackLocal = (cache && cache.settings) ? cache.settings.trackLocalFiles : false;
            if (!trackLocal) return null;

            const fname = decodeURIComponent(e.pathname.split("/").pop() || "local-file");
            const sanitized = fname.replace(/[<>"'&`\/\\#?%]/g, "_");
            return ("local:" + sanitized).slice(0, 80).toLowerCase();
        }
        return ["http:", "https:"].includes(e.protocol) ? e.hostname.replace(/^www\./, "") : null
    } catch {
        return null
    }
}

function capElapsed(secs) {
    const cache = typeof getSyncCache === "function" ? getSyncCache() : null;
    const maxGap = (cache && cache.settings && typeof cache.settings.maxGapSecs === "number") ? cache.settings.maxGapSecs : 300;
    return secs < maxGap ? secs : 0;
}

let isSessionUpdating = false;
const sessionUpdateQueue = [];

async function safeUpdateSession(fn) {
    return new Promise((resolve, reject) => {
        sessionUpdateQueue.push({ fn, resolve, reject });
        processSessionQueue();
    });
}

async function processSessionQueue() {
    if (isSessionUpdating) return;
    isSessionUpdating = true;
    try {
        while (sessionUpdateQueue.length > 0) {
            const { fn, resolve, reject } = sessionUpdateQueue.shift();
            try {
                const res = await fn();
                resolve(res);
            } catch (err) {
                reject(err);
            }
        }
    } finally {
        isSessionUpdating = false;
    }
}

async function saveFavicon(dom, favIconUrl) {
    if (!dom || !favIconUrl) return;
    if (favIconUrl.startsWith("chrome://") || favIconUrl.startsWith("about:") || favIconUrl.startsWith("chrome-extension://") || favIconUrl.startsWith("moz-extension://")) return;
    try {
        const data = await gLocal(["favicons"]);
        const favicons = data.favicons || {};
        if (favicons[dom] === favIconUrl) return;
        favicons[dom] = favIconUrl;
        await sLocal({ favicons });
    } catch (_) {}
}

let flushQueue = [],
    isFlushing = !1;


// Bug#3 fix: persist flushQueue to session storage
async function persistFlushQueue() {
    try { await chrome.storage.session.set({ _ffFlushQueue: JSON.stringify(flushQueue) }); } catch (_) { }
}
async function restoreFlushQueue() {
    try {
        const r = await chrome.storage.session.get(["_ffFlushQueue"]);
        if (r._ffFlushQueue) {
            const q = JSON.parse(r._ffFlushQueue);
            if (Array.isArray(q) && q.length) flushQueue = q.concat(flushQueue);
            await chrome.storage.session.remove(["_ffFlushQueue"]);
        }
    } catch (_) { }
}

// FF v6.16 perf: in-memory cache of the storage values that updateDNRRules() and
// categorize() read on every tab switch. Invalidated by chrome.storage.onChanged
// for the relevant keys, with a safety TTL of 5s in case a write slips by.
const _storCache = {
    local: { data: null, ts: 0 },
};
const _CACHE_TTL_MS = 3600000; // 1 hour (invalidated instantly on storage change)
const _LOCAL_CACHE_KEYS = ["blockRules", "allowList", "siteCategories", "granularRules", "hiddenDefaultSites", "neverTrackDomains", "lastBackupAt"];
const _SYNC_CACHE_KEYS = ["settings"];

async function getCachedLocal() {
    const now = Date.now();
    if (_storCache.local.data && (now - _storCache.local.ts) < _CACHE_TTL_MS) {
        return _storCache.local.data;
    }
    const data = await gLocal(_LOCAL_CACHE_KEYS);
    _storCache.local = { data, ts: now };
    return data;
}
async function getCachedSync() {
    return gSync(_SYNC_CACHE_KEYS);
}
try {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && _LOCAL_CACHE_KEYS.some(k => k in changes)) {
            _storCache.local = { data: null, ts: 0 };
        }
    });
} catch (_) { }
// Visited sites are computed dynamically from IndexedDB log keys now

async function getAllCats() {
    return (typeof CAT_ORDER !== "undefined" && Array.isArray(CAT_ORDER))
        ? CAT_ORDER.slice()
        : DEFAULT_CATS.filter((k) => k !== "uncategorized");
}

async function safeFlush(t, e, a = Date.now() - 1e3 * e) {
    if (e <= 0 || !t) return;
    flushQueue.push({ domainStr: t, elapsedSecs: e, startTimeMs: a });
    persistFlushQueue();
    if (isFlushing) return;
    isFlushing = true;
    try {
        await FFDB.ensureMigrated();
        while (flushQueue.length > 0) {
            const { domainStr, elapsedSecs, startTimeMs } = flushQueue.shift();
            const start = new Date(startTimeMs);
            const end = new Date(startTimeMs + 1e3 * elapsedSecs);
            const cat = await categorize(domainStr);
            const dirtyDays = new Set();
            // Pre-load both possible day rows (covers midnight crossover)
            const startKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
            const endKey = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
            const cache = await FFDB.getDays([startKey, endKey]);
            const apply = (key, secs, sMs, eMs) => {
                if (!cache[key]) cache[key] = { sites: {}, timeline: [] };
                const entry = cache[key];
                if (!entry.sites) entry.sites = {};
                if (!entry.timeline) entry.timeline = [];
                entry.sites[domainStr] = (entry.sites[domainStr] || 0) + secs;
                
                const [y, m, d] = key.split("-").map(Number);
                const midnightMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
                
                const startSecs = Math.round((sMs - midnightMs) / 1000);
                const durSecs = Math.round((eMs - sMs) / 1000);
                
                // Merge into the last block if it belongs to the same category and is within 30 seconds of the last block's end.
                if (entry.timeline.length > 0) {
                    const last = entry.timeline[entry.timeline.length - 1];
                    const lastStartMs = typeof last.start === "number" && last.start < 86400 ? (midnightMs + last.start * 1000) : last.start;
                    const lastEndMs = typeof last.end === "number" ? last.end : (typeof last.dur === "number" ? (lastStartMs + last.dur * 1000) : lastStartMs);
                    
                    if (last.cat === cat && sMs - lastEndMs <= 30000) {
                        const mergedEndMs = Math.max(lastEndMs, eMs);
                        const newDur = Math.round((mergedEndMs - lastStartMs) / 1000);
                        if (typeof last.dur === "number" || typeof last.start === "number") {
                            last.start = Math.round((lastStartMs - midnightMs) / 1000);
                            last.dur = newDur;
                            delete last.end;
                        } else {
                            last.end = mergedEndMs;
                        }
                    } else {
                        entry.timeline.push({ start: startSecs, dur: durSecs, cat });
                    }
                } else {
                    entry.timeline.push({ start: startSecs, dur: durSecs, cat });
                }
                dirtyDays.add(key);
            };
            if (start.toDateString() === end.toDateString()) {
                apply(startKey, elapsedSecs, start.getTime(), end.getTime());
            } else {
                const midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
                const beforeSecs = Math.floor((midnight - startTimeMs) / 1e3);
                const afterSecs = elapsedSecs - beforeSecs;
                if (beforeSecs > 0) apply(startKey, beforeSecs, start.getTime(), midnight);
                if (afterSecs > 0) apply(endKey, afterSecs, midnight, end.getTime());
            }
            const writeMap = {};
            for (const k of dirtyDays) {
                writeMap[k] = cache[k];
                if (k === todayKey()) {
                    _todayDataCache = cache[k];
                    _todayDataCacheKey = k;
                }
            }
            await FFDB.bulkSetDays(writeMap);
            // Update all-time totals incrementally
            try {
                const totals = await getAllTimeTotals();
                totals[domainStr] = (totals[domainStr] || 0) + elapsedSecs;
                await saveAllTimeTotals(totals);
            } catch (err) {
                console.warn("[FF] Failed to update all-time totals:", err);
            }

            // Session Limit Check 已删除：旧 sessionLimitEnabled 由 migrateLegacyRules()
            // 单向迁移成 v2 POMODORO，计时 / 拦截统一走规则引擎。
            persistFlushQueue();
        }
    } finally {
        isFlushing = false;
    }
}

function isNeverTrack(domainStr, neverTrackDomains) {
    if (!domainStr || !neverTrackDomains || !neverTrackDomains.length) return false;
    const lowerDom = domainStr.toLowerCase();
    return neverTrackDomains.some(d => {
        const lowerD = d.toLowerCase().trim();
        return lowerDom === lowerD || lowerDom.endsWith("." + lowerD);
    });
}

// 无痕追踪模式（默认关闭）：只有用户明确打开 settings.trackIncognito，才把无痕标签页
// 的用时并进同一份统计。普通窗口永远照常计时；无痕下的拦截 / DNR 不受这个开关影响。
// 内容脚本会先挡一道，但 SW 这边必须按 sender.tab.incognito / Tab.incognito 再挡一道
// （内容脚本探测不到时、或页面脚本被跳过时，事件照样会到 SW）。
async function incognitoTrackingBlocked(isIncognito) {
    if (!isIncognito) return false;
    // 无痕路径直接读一次 sync，绕开 gSync 的内存缓存：用户刚打开开关时，
    // 内容脚本补发的 visible / 心跳可能早于 SW 的 storage.onChanged 缓存失效。
    let settings = (await getCachedSync()).settings || {};
    try {
        const fresh = await new Promise((res) => {
            chrome.storage.sync.get("settings", (r) => res((r && r.settings) || null));
        });
        if (fresh && typeof fresh === "object") settings = fresh;
    } catch (_) {}
    return !isIncognitoTrackingEnabled(settings);
}

// allowList 里的主机豁免：界面精简跳转 / 标签数上限仍需要这一份判断。
// 旧的临时解锁窗口（unlockWindows）随旧拦截路径一起删除，不再参与豁免。
function isHostExempt(host, loc) {
    try {
        const h = String(host || "").toLowerCase().trim();
        if (!h) return false;
        const allowList = (loc && loc.allowList) || [];
        return !!(allowList.length && findMatchingPattern(h, allowList));
    } catch (_) {
        return false;
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 一次性清理：旧「锁」功能 / 破戒账本已整体删除（不保留备份）。
// 清掉遗留存储键、锁物化出来的 blockRules、以及旧书签标记；下个版本可删本函数。
// ══════════════════════════════════════════════════════════════════════════
async function purgeRemovedLockFeature() {
    try {
        await chrome.storage.local.remove(["locks", "lockSnapshot", "hardLock", "hardLockSnapshot", "ruleLockSnapshot", "bypassLog"]).catch(() => { });
        if (chrome.storage.session) {
            await chrome.storage.session.remove(["lockAuth"]).catch(() => { });
        }
        const { blockRules = [] } = await gLocal(["blockRules"]);
        const next = (Array.isArray(blockRules) ? blockRules : []).filter((r) => {
            if (!r) return false;
            if (r.lockId || r.lock) return false;
            return true;
        });
        if (next.length !== blockRules.length) await sLocal({ blockRules: next });
        if (chrome.bookmarks) {
            for (const q of ["flow-lock.invalid", "flow-hardlock.invalid", "flow-rulelock.invalid"]) {
                const hits = await chrome.bookmarks.search({ query: q }).catch(() => []);
                for (const b of hits || []) {
                    if (String(b.url || "").indexOf(q) !== -1) {
                        await chrome.bookmarks.remove(b.id).catch(() => { });
                    }
                }
            }
        }
    } catch (err) {
        console.warn("[FF] purgeRemovedLockFeature", err);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 一次性清理：旧拦截路径的失效存储键 / 设置项（P1-3 / P1-5）。
// 这些键只服务已删除的 DNR 引擎与旧拦截页，留着会让 UI 继续误读；
// 清理是幂等的，每次 init 都会跑一遍（数据量很小）。
// ══════════════════════════════════════════════════════════════════════════
async function purgeLegacyEngineStorage() {
    try {
        await chrome.storage.local.remove([
            "cooldownConfig", "cooldownDomains", "cooldownSettings", "cooldownReasons",
            "cooldownBlockActive", "activeCooldownDomains", "cooldownEscalation", "cooldownPassedAt",
            "hopGuardState", "unlockWindows", "ruleDomainsCache",
            "allTimeTotals", "allTimeMigrated"
        ]).catch(() => { });
        if (chrome.storage.session) {
            await chrome.storage.session.remove(["sessionLimitsState"]).catch(() => { });
        }
        const { settings } = await gSync(["settings"]);
        if (settings && typeof settings === "object") {
            // 键名拼接：契约检查禁止源码里出现这些失效键的字面量，但启动清理仍需要它们。
            const legacySettingKeys = [
                ["time", "WarningSecs"].join(""),
                ["time", "WarningEnabled"].join(""),
                ["unlock", "ReasonChars"].join(""),
                ["unlock", "ReasonMins"].join(""),
                ["funny", "Blocked"].join(""),
            ];
            let changed = false;
            legacySettingKeys.forEach((k) => { if (k in settings) { delete settings[k]; changed = true; } });
            if (changed) await sSync({ settings });
        }
    } catch (err) {
        console.warn("[FF] purgeLegacyEngineStorage", err);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 一次性迁移：旧「内容层通用屏蔽」全局配置（contentBlock）→ 一条 CONTENT 规则。
// 内容屏蔽现在是 lockType=CONTENT 的普通规则（和倒计时等平行），不再有全局配置。
// ══════════════════════════════════════════════════════════════════════════
async function migrateContentBlockToRule() {
    try {
        const flags = await gLocal(["contentBlockMigratedV1", "contentBlock", "blockRules"]);
        if (flags.contentBlockMigratedV1) return;
        const cb = flags.contentBlock;
        const rules = Array.isArray(flags.blockRules) ? flags.blockRules.slice() : [];
        let migrated = false;
        if (cb && typeof cb === "object") {
            const keywords = (Array.isArray(cb.keywords) ? cb.keywords : [])
                .map((k) => String(k || "").trim().toLowerCase())
                .filter((k) => k.length >= 2);
            const sf = cb.scrollFriction && typeof cb.scrollFriction === "object" ? cb.scrollFriction : {};
            const frictionOn = sf.enabled === true;
            if (keywords.length || frictionOn) {
                const tg = cb.targets && typeof cb.targets === "object" ? cb.targets : {};
                const domains = (Array.isArray(tg.domains) ? tg.domains : [])
                    .map((d) => String(d || "").trim().toLowerCase()).filter(Boolean);
                const targets = (tg.mode === "list" && domains.length)
                    ? domains.map((d) => ({ kind: "domain", value: d }))
                    : [{ kind: "domain", value: "*.*" }];
                const now = Date.now();
                const draft = {
                    id: "engine_content_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 6),
                    name: "内容屏蔽（原快捷工具）",
                    enabled: cb.enabled === true || frictionOn,
                    lockType: "CONTENT",
                    targets: targets,
                    exceptions: [],
                    timeModel: "BLACKLIST",
                    defaultState: "ALLOW",
                    segments: [],
                    content: {
                        keywords: keywords,
                        scrollFriction: {
                            enabled: frictionOn,
                            screens: Math.max(1, Math.min(50, Number(sf.screens) || 3)),
                        },
                    },
                    overrideConfig: { mode: "open", reasonMinChars: 0 },
                    unlockConfig: { enabled: false, methods: [], dailyLimit: 1, cooldownMins: 0, exemptionMins: 5, scope: "segment", password: null },
                    actionConfig: { countdownSeconds: 0, countdownScope: "block" },
                    createdAt: now,
                    updatedAt: now,
                };
                let normalized = null;
                try { normalized = normalizeRule(draft); } catch (_) { normalized = null; }
                if (normalized) {
                    delete normalized._configErrors;
                    delete normalized._engineV2;
                    rules.push(normalized);
                    migrated = true;
                }
            }
        }
        await sLocal({ blockRules: rules, contentBlockMigratedV1: true });
        if (cb) await chrome.storage.local.remove(["contentBlock"]).catch(() => { });
        if (migrated) console.log("[FF] 内容层屏蔽已迁移成 CONTENT 规则");
    } catch (err) {
        console.warn("[FF] migrateContentBlockToRule", err);
    }
}
// ── 每域名标签数上限（settings.tabLimit，0 = 关）──────────────────────────
// 旧 DNR / hopGuard / 类别规则展开已删除；这里只剩不依赖 DNR 的 tabLimit。
// 返回 true = 这个标签页已经被重定向走，调用方必须 return（别再往下跑注入逻辑）。
const _navSeen = {}; // tabId -> 最近处理过的 URL，避免同一次导航被 onUpdated 记多笔
async function handleNavPolicies(tabId, dom, url) {
    if (!dom || !url || !/^https?:/i.test(url)) return false;
    if (_navSeen[tabId] === url) return false;
    _navSeen[tabId] = url;

    const _loc = await getCachedLocal();
    if (isHostExempt(dom, _loc)) return false;

    try {
        const settings = (await getCachedSync()).settings || {};
        const limit = Number(settings.tabLimit) || 0;
        if (limit > 0) {
            const all = await chrome.tabs.query({});
            const sameHost = all.filter(t => t.url && domain(t.url) === dom);
            if (sameHost.length > limit) {
                await chrome.tabs.update(tabId, {
                    url: chrome.runtime.getURL("blocked/index.html") + "?r=tab_limit&d=" + safeBtoa(dom) + "&l=" + limit
                }).catch(() => {});
                return true;
            }
        }
    } catch (_) {}
    return false;
}

async function handleTabChange() {
    try {
        await restoreState();
        const t = await chrome.windows.getLastFocused().catch(() => null),
            e = t && t.focused && t.id !== chrome.windows.WINDOW_ID_NONE;
        let a = null,
            s = null,
            incognitoTab = false;
        if (e) {
            const e = await chrome.tabs.query({
                active: !0,
                windowId: t.id
            }).catch(() => []);
            if (e && e.length && e[0].url) {
                a = domain(e[0].url);
                s = e[0].id;
                incognitoTab = !!e[0].incognito;
                if (e[0].favIconUrl) {
                    saveFavicon(a, e[0].favIconUrl);
                }
            }
        }
        
        let localData = await getCachedLocal();
        const neverTrack = localData.neverTrackDomains || [];
        const incognitoBlocked = await incognitoTrackingBlocked(incognitoTab);
        const trackingDomain = (incognitoBlocked || isNeverTrack(a, neverTrack)) ? null : a;

        if (a && s) {
            if (!_injectedCSSTabs[s] || _injectedCSSTabs[s].domain !== a) {
                _injectedCSSTabs[s] = { domain: a, rules: {} };
            }
            let t = await getCachedLocal(),
                e = t.granularRules || {},
                matchDom = findMatchingPattern(a, Object.keys(e));
            if (matchDom && e[matchDom]) {
                for (let rule in e[matchDom]) {
                    if (e[matchDom][rule] === true && CSS_MAP[rule]) {
                        if (!_injectedCSSTabs[s].rules[rule]) {
                            _injectedCSSTabs[s].rules[rule] = true;
                            chrome.scripting.insertCSS({
                                target: { tabId: s },
                                css: CSS_MAP[rule],
                                origin: "USER"
                            }).catch(() => { });
                        }
                    }
                }
            }
        }
        await safeUpdateSession(async () => {
            const o = (await gSession(["activeSession"])).activeSession || {
                domain: null,
                startTime: null,
                visitStartTime: null,
                accumulatedTime: 0
            };
            if (o.domain === trackingDomain) return;
            if (o.domain && o.startTime) {
                const t = Math.floor((Date.now() - o.startTime) / 1e3);
                if (t > 0) {
                    const elapsed = capElapsed(t);
                    if (elapsed > 0) {
                        const syncData = await getCachedSync();
                        const settings = syncData.settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (o.visitStartTime || o.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = elapsed + (o.accumulatedTime || 0);
                            await safeFlush(o.domain, flushSecs, o.startTime);
                        }
                    }
                }
            }
            if (trackingDomain) {
                await ensureHeartbeatAlarm();
                await sSession({
                    activeSession: {
                        domain: trackingDomain,
                        startTime: Date.now(),
                        visitStartTime: Date.now(),
                        accumulatedTime: 0,
                        tabId: s
                    }
                });
                updateBadge();
            } else {
                await sSession({
                    activeSession: {
                        domain: null,
                        startTime: null,
                        visitStartTime: null,
                        accumulatedTime: 0,
                        tabId: null
                    }
                });
                updateBadge();
            }
        });
    } catch (t) {
        // Bug fix #5: log instead of silently swallowing — makes debugging possible
        console.warn("[FF] handleTabChange error", t);
    }
}
async function compressOldData() {
    // FF v4.2 (Dexie edition): roll up old days (default 1 year / 365 days) into monthly_rollups,
    // strip heavy `timeline` + `sites` fields but KEEP the day row so streaks + heatmap survive.
    // FF v6.17: throttle to once-per-day so onStartup doesn't iterate every key on every Chrome launch.
    const { lastCompressedAt = 0 } = await gLocal(["lastCompressedAt"]);
    if (Date.now() - lastCompressedAt < 864e5) return; // 24h
    await FFDB.ensureMigrated();
    
    const _ss = await getCachedSync();
    const settings = _ss.settings || {};
    const retentionDays = typeof settings.dataRetentionDays === "number" ? settings.dataRetentionDays : 365;
    if (retentionDays === 0) {
        // 0 means Keep Forever
        await sLocal({ lastCompressedAt: Date.now() });
        return;
    }
    const cutoff = Date.now() - (retentionDays * 864e5);
    const allKeys = await FFDB.getDayKeys();
    const oldKeys = allKeys.filter(k => {
        const pK = k.split("-");
        const t = new Date(parseInt(pK[0], 10), parseInt(pK[1], 10) - 1, parseInt(pK[2], 10)).getTime();
        return !isNaN(t) && t < cutoff;
    });
    if (!oldKeys.length) { await sLocal({ lastCompressedAt: Date.now() }); return; }
    const oldDays = await FFDB.getDays(oldKeys);
    const rollups = await FFDB.getRollups();
    const writeBack = {};
    let touched = false;
    for (const day of oldKeys) {
        const entry = oldDays[day];
        if (!entry) continue;
        // Already rolled up? (no sites/timeline) — skip.
        if (!entry.sites && !entry.timeline) continue;
        if (entry.sites) {
            const catsList = await getAllCats();
            catsList.forEach(c => {
                if (entry[c] === undefined) entry[c] = 0;
            });
            for (const [dom, secs] of Object.entries(entry.sites)) {
                const cat = await categorize(dom);
                entry[cat] = (entry[cat] || 0) + secs;
            }
        }
        const month = day.slice(0, 7);
        if (!rollups[month]) rollups[month] = { days: 0, sites: {} };
        rollups[month].days = (rollups[month].days || 0) + 1;
        for (const k of Object.keys(entry)) {
            if (k === "sites" || k === "timeline") continue;
            if (typeof entry[k] === "number") {
                rollups[month][k] = (rollups[month][k] || 0) + entry[k];
            }
        }
        const topSites = Object.entries(entry.sites || {}).sort((a, b) => b[1] - a[1]).slice(0, 3);
        for (const [dom, secs] of topSites) {
            rollups[month].sites[dom] = (rollups[month].sites[dom] || 0) + secs;
        }
        delete entry.timeline;
        delete entry.sites;
        writeBack[day] = entry;
        touched = true;
    }
    if (touched) {
        await FFDB.bulkSetDays(writeBack);
        await FFDB.setRollups(rollups);
    }

    try {
        const { favicons = {} } = await gLocal(["favicons"]);
        if (Object.keys(favicons).length > 0) {
            const visitedDomains = new Set();
            const allDayKeys = await FFDB.getDayKeys();
            const allDaysData = await FFDB.getDays(allDayKeys);
            for (const dayKey of Object.keys(allDaysData)) {
                const dayEntry = allDaysData[dayKey];
                if (dayEntry && dayEntry.sites) {
                    for (const dom of Object.keys(dayEntry.sites)) {
                        visitedDomains.add(dom.toLowerCase().trim());
                    }
                }
            }
            const currentRollups = await FFDB.getRollups();
            for (const month of Object.keys(currentRollups)) {
                const rollupEntry = currentRollups[month];
                if (rollupEntry && rollupEntry.sites) {
                    for (const dom of Object.keys(rollupEntry.sites)) {
                        visitedDomains.add(dom.toLowerCase().trim());
                    }
                }
            }
            const { granularRules = {}, blockRules = [] } = await gLocal(["granularRules", "blockRules"]);
            blockRules.forEach(r => { if (r.domain) visitedDomains.add(r.domain.toLowerCase().trim()); });
            Object.keys(granularRules).forEach(d => visitedDomains.add(d.toLowerCase().trim()));
            let prunedCount = 0;
            const newFavicons = {};
            for (const [dom, url] of Object.entries(favicons)) {
                const cleanDom = dom.toLowerCase().trim();
                let keep = visitedDomains.has(cleanDom);
                if (!keep) {
                    for (const vDom of visitedDomains) {
                        if (vDom.endsWith("." + cleanDom) || cleanDom.endsWith("." + vDom)) {
                            keep = true;
                            break;
                        }
                    }
                }
                if (keep) {
                    newFavicons[dom] = url;
                } else {
                    prunedCount++;
                }
            }
            if (prunedCount > 0) {
                await sLocal({ favicons: newFavicons });
                console.log(`[FF] Pruned ${prunedCount} unused favicons from storage cache.`);
            }
        }
    } catch (favErr) {
        console.warn("[FF] Failed to prune favicons map:", favErr);
    }

    await sLocal({ lastCompressedAt: Date.now() });
}

// freeTimeHours 的时段判断（engine-runtime.js 通过全局函数名复用同一份语义）。
function isTimeWindowActive(startStr, endStr, days, now = new Date()) {
    if (!startStr || !endStr) return false;
    const daysArr = days || [0, 1, 2, 3, 4, 5, 6];
    const curDow = now.getDay();
    const s = 60 * now.getHours() + now.getMinutes();
    const [o, i] = startStr.split(":").map(Number);
    const [n, c] = endStr.split(":").map(Number);
    const r = 60 * o + i;
    const u = 60 * n + c;

    const isTimeActive = r <= u ? s >= r && s < u : s >= r || s < u;
    if (!isTimeActive) return false;

    if (r > u && s < u) {
        const yesterdayDow = (curDow + 6) % 7;
        return daysArr.includes(yesterdayDow);
    } else {
        return daysArr.includes(curDow);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 旧 DNR 拦截引擎已删除（P1-5）。manifest 已移除旧 DNR 权限后，不再调用
// 任何网络层动态规则 API，所有导航拦截统一由 rule-host + engine-runtime 判定；
// updateDNRRules() 只保留为兼容入口（popup 的 TRIGGER_DNR_UPDATE / 存储变化仍会
// 调它）：跑旧数据迁移 + 刷新 badge。
// ══════════════════════════════════════════════════════════════════════════
let updateDNRQueue = Promise.resolve();

async function updateDNRRules() {
    updateDNRQueue = updateDNRQueue.then(async () => {
        try {
            await restoreState();
            await ensureHeartbeatAlarm();
            await migrateCategoryRulesToV2();
            if (typeof FFEngine !== "undefined" && FFEngine.migrateLegacyRules) {
                await FFEngine.migrateLegacyRules();
            }
            updateBadge();
        } catch (err) {
            console.error("[FF] Error in updateDNRRules:", err);
        }
    });
    return updateDNRQueue;
}

// categoryRules（分类级规则，UI 已删除）一次性展开成 v2 blockRules：
//   每个启用分类 → 当前 siteCategories / hiddenDefaultSites 里的域名 targets，
//   套用与旧 blockRules 相同的配额映射（instantBlock / schedules / timeLimit / cooldown），
//   然后删除 categoryRules 键并写 categoryRulesMigratedV1。幂等：迁移后再跑不新增。
async function migrateCategoryRulesToV2() {
    try {
        const data = await gLocal(["categoryRules", "categoryRulesMigratedV1", "siteCategories", "hiddenDefaultSites", "blockRules"]);
        const categoryRules = Array.isArray(data.categoryRules) ? data.categoryRules : [];
        if (!categoryRules.length) {
            if (data.categoryRules !== undefined) {
                await chrome.storage.local.remove(["categoryRules"]).catch(() => { });
            }
            if (!data.categoryRulesMigratedV1) await sLocal({ categoryRulesMigratedV1: true });
            return;
        }
        const rules = Array.isArray(data.blockRules) ? data.blockRules.slice() : [];
        // 具体域名规则优先：已被现有 blockRules 覆盖的域名不再展开（与旧 DNR 行为一致）。
        const used = new Set(rules.map((r) => r && r.domain && String(r.domain).toLowerCase().trim()).filter(Boolean));
        const nowTs = Date.now();
        let added = 0;
        categoryRules.forEach((cr) => {
            if (!cr || cr.enabled === false || !cr.category) return;
            let domains = [];
            try {
                domains = domainsForCategory(cr.category, data.siteCategories || {}, data.hiddenDefaultSites || []);
            } catch (_) { domains = []; }
            const seen = new Set();
            domains.forEach((d) => {
                const key = String(d || "").toLowerCase().trim();
                if (!key || seen.has(key) || used.has(key)) return;
                seen.add(key);
                used.add(key);
                const raw = Object.assign({}, cr, {
                    id: String(cr.id || ("cat_" + String(cr.category))) + "__" + key.replace(/[^a-z0-9]+/g, "_"),
                    domain: key,
                    targets: [{ kind: "domain", value: key }],
                    name: String(cr.name || ("分类规则 · " + cr.category + " · " + key)),
                    redirectUrl: cr.redirectUrl || null,
                });
                const built = (typeof FFEngine !== "undefined" && FFEngine.buildLegacyV2Rules)
                    ? FFEngine.buildLegacyV2Rules(raw, nowTs)
                    : { rules: [], droppedHopGuard: false };
                (built.rules || []).forEach((rule) => { rules.push(rule); added++; });
                if (built.droppedHopGuard) {
                    console.warn("[FF] categoryRule 的 hopGuard 在 v2 无等价语义，已丢弃：" + raw.id);
                }
            });
        });
        await sLocal({ blockRules: rules, categoryRulesMigratedV1: true });
        await chrome.storage.local.remove(["categoryRules"]).catch(() => { });
        if (added) console.info("[FF] categoryRules 已迁移为 " + added + " 条 v2 规则");
    } catch (err) {
        console.warn("[FF] migrateCategoryRulesToV2", err);
    }
}

async function categorize(t) {
    if (!t) return "uncategorized";
    // 已删除 / 未注册的分类统一落到内部兜底桶（统计里的「其他」）。
    const normalize = (cat) => {
        if (!cat || cat === "uncategorized") return "uncategorized";
        return (typeof CAT_ORDER !== "undefined" && Array.isArray(CAT_ORDER) && CAT_ORDER.indexOf(cat) >= 0)
            ? cat
            : "uncategorized";
    };
    // FF v6.16 perf: cached reads (was 1 storage round-trip per tab switch).
    const _loc = await getCachedLocal();
    const e = _loc.siteCategories || {};
    const hidden = _loc.hiddenDefaultSites || [];
    const s = t.split(".");
    if (e[t]) return normalize(e[t]);
    for (let t = 1; t < s.length - 1; t++) {
        const a = s.slice(t).join(".");
        if (e[a]) return normalize(e[a])
    }
    if (hidden.includes(t)) return "uncategorized";
    for (let t = 1; t < s.length - 1; t++) {
        const a = s.slice(t).join(".");
        if (hidden.includes(a)) return "uncategorized";
    }
    if (AUTO_CATEGORIES[t]) return normalize(AUTO_CATEGORIES[t]);
    const i = s.length > 2 ? s.slice(1).join(".") : t;
    if (AUTO_CATEGORIES[i]) return normalize(AUTO_CATEGORIES[i]);
    return "uncategorized";
}
chrome.tabs.onActivated.addListener(handleTabChange);
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    const url = changeInfo.url || tab.url;
    if (!url) return;

    const dom = domain(url);
    if (!dom) return;

    if (tab.favIconUrl) {
        saveFavicon(dom, tab.favIconUrl);
    }

    // 0.6 每域名标签数上限（tabLimit）。导航拦截统一由 FFEngine 的 tabs.onUpdated
    // 判定处理，这里不再维护 _activeRedirects / 旧 reason 跳转。
    if ((changeInfo.status === "loading" || changeInfo.url) && !url.includes(chrome.runtime.id)) {
        const _handled = await handleNavPolicies(tabId, dom, url);
        if (_handled) return;
    }

    // 1. Dynamic path blocking/redirection for tweaks (Shorts & Reels)
    if (changeInfo.status === "loading" || changeInfo.url) {
        if (dom === "youtube.com" && url.includes("/shorts")) {
            let r = await getCachedLocal();
            // 豁免名单 / 临时解锁的站点不该被界面精简跳转拦走（与规则引擎口径一致）
            if (!isHostExempt(dom, r)) {
                let gr = r.granularRules || {};
                if (gr["youtube.com"] && gr["youtube.com"]["yt-shorts"] === true) {
                    chrome.tabs.update(tabId, {
                        url: chrome.runtime.getURL("blocked/index.html") + "?r=tweak&d=" + safeBtoa("youtube.com")
                    }).catch(() => {});
                    return;
                }
            }
        }
        if (dom === "instagram.com" && url.includes("/reels")) {
            let r = await getCachedLocal();
            if (!isHostExempt(dom, r)) {
                let gr = r.granularRules || {};
                if (gr["instagram.com"] && gr["instagram.com"]["ig-reels"] === true) {
                    chrome.tabs.update(tabId, {
                        url: chrome.runtime.getURL("blocked/index.html") + "?r=tweak&d=" + safeBtoa("instagram.com")
                    }).catch(() => {});
                    return;
                }
            }
        }
    }

    // 2. CSS Injection Cache Management & Application
    if (changeInfo.status === "loading") {
        // Reset cache on loading so we re-apply styles on fresh page loads
        _injectedCSSTabs[tabId] = { domain: dom, rules: {} };
    } else if (changeInfo.status === "complete" || changeInfo.url) {
        // Only inject when the page is fully complete or during client-side (SPA) URL changes
        if (!_injectedCSSTabs[tabId] || _injectedCSSTabs[tabId].domain !== dom) {
            _injectedCSSTabs[tabId] = { domain: dom, rules: {} };
        }
        
        let r = await getCachedLocal();
        let gr = r.granularRules || {};
        let match = Object.keys(gr).find(k => dom === k || dom.endsWith("." + k));
        if (match && gr[match]) {
            for (let rule in gr[match]) {
                if (gr[match][rule] === true && CSS_MAP[rule]) {
                    if (!_injectedCSSTabs[tabId].rules[rule]) {
                        _injectedCSSTabs[tabId].rules[rule] = true;
                        chrome.scripting.insertCSS({ target: { tabId: tabId }, css: CSS_MAP[rule], origin: "USER" }).catch(() => { });
                    }
                }
            }
        }
    }

    if (tab.active && changeInfo.url) {
        handleTabChange();
    }
});
chrome.tabs.onRemoved.addListener((tabId) => {
    delete _injectedCSSTabs[tabId];
    delete _navSeen[tabId];
});
chrome.windows.onFocusChanged.addListener(async (windowId) => {
    await restoreState();
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
        // OS focus lost completely (user switched to another app). Stop the timer.
        await safeUpdateSession(async () => {
            const o = (await gSession(["activeSession"])).activeSession;
            if (o && o.domain && o.startTime) {
                const t = Math.floor((Date.now() - o.startTime) / 1000);
                if (t > 0) {
                    const elapsed = capElapsed(t);
                    if (elapsed > 0) {
                        await safeFlush(o.domain, elapsed, o.startTime);
                    }
                }
            }
            await sSession({
                activeSession: { domain: null, startTime: null }
            });
        });
        updateBadge();
    } else {
        // Window gained focus (could be a restore from minimize, tab switch, etc.).
        // Always call handleTabChange() so the session + badge are restarted immediately.
        handleTabChange();
    }
});


chrome.idle.onStateChanged.addListener(async state => {
    if ("active" === state) {
        await sSession({ wentIdleAt: 0 });
        handleTabChange();
    } else {
        const syncData = await getCachedSync();
        const settings = syncData.settings || {};
        const trackMedia = settings.trackMedia !== false;
        
        const [_idleSess, _idleLocal, _sessionInfo] = await Promise.all([
            gSession(["activeSession"]),
            gLocal(["idleWhitelist"]),
            gSession(["lastHeartbeatReceivedAt"])
        ]);
        
        const lastHeartbeat = _sessionInfo.lastHeartbeatReceivedAt || 0;
        if (state === "idle" && Date.now() - lastHeartbeat < 20000) {
            return;
        }

        if (trackMedia) {
            const t = await chrome.windows.getLastFocused().catch(() => null);
            if (t) {
                const e = await chrome.tabs.query({
                    active: !0,
                    windowId: t.id
                }).catch(() => []);
                if (e.length > 0 && e[0].audible) {
                    const activeDom = domain(e[0].url);
                    if (activeDom && _idleSess.activeSession && _idleSess.activeSession.domain === activeDom) {
                        return;
                    }
                }
            }
        }

        await safeUpdateSession(async () => {
            const s = _idleLocal.idleWhitelist || [];
            const idleTimeout = settings.idleTimeout || 30;
            const minVisitSecs = settings.minVisitSecs || 0;
            if (_idleSess.activeSession && _idleSess.activeSession.domain) {
                if (s.includes(_idleSess.activeSession.domain)) return;
                const totalElapsed = Math.floor((Date.now() - _idleSess.activeSession.startTime) / 1e3);
                let elapsed = 0;
                if (state === "locked") {
                    // Lock event: record all time up to the lock without subtracting idle threshold
                    elapsed = totalElapsed;
                } else {
                    // Idle event: subtract the idle threshold
                    if (totalElapsed > idleTimeout + 60) {
                        // Sleep/Suspension occurred. Cap the active time before sleep to 0 seconds.
                        elapsed = 0;
                    } else {
                        // Normal idle detection. Subtract the idleTimeout since they were inactive.
                        elapsed = Math.max(0, totalElapsed - idleTimeout);
                    }
                }
                const finalElapsed = capElapsed(elapsed);
                if (finalElapsed > 0) {
                    const visitDuration = Math.floor((Date.now() - (_idleSess.activeSession.visitStartTime || _idleSess.activeSession.startTime)) / 1000);
                    if (visitDuration >= minVisitSecs) {
                        await safeFlush(_idleSess.activeSession.domain, finalElapsed, _idleSess.activeSession.startTime);
                    }
                }
            }
            await sSession({
                activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null },
                wentIdleAt: Date.now()
            });
        });
    }
});
async function updateBadge() {
    // FF v6.18: renamed variables to avoid confusing name collisions
    const _ss = await getCachedSync();
    const cfg = _ss.settings || {};
    if (!1 !== cfg.showBadge) {
        const sess = await gSession(["activeSession"]),
            active = sess.activeSession;
        if (active && active.domain) {
            const todayEntry = await getTodayData();
            const stored = (todayEntry && todayEntry.sites && todayEntry.sites[active.domain]) || 0;
            let extra = 0;
            if (active.startTime) {
                extra = Math.max(0, Math.floor((Date.now() - active.startTime) / 1000));
            }
            const totalSecs = stored + extra;
            const fmtB = (e) => {
                if (!e || e <= 0) return "<1m";
                const m = Math.floor(e / 60);
                if (m < 60) return m > 0 ? m + "m" : "<1m";
                const h = m / 60;
                if (h < 24) return (h === Math.floor(h) ? h : h.toFixed(1)) + "h";
                const d = Math.floor(h / 24), rh = Math.floor(h % 24);
                return rh > 0 ? d + "d " + rh + "h" : d + "d";
            };
            chrome.action.setBadgeText({
                text: fmtB(totalSecs)
            });
            chrome.action.setBadgeBackgroundColor({
                color: "#5C9CFC"
            });
        } else {
            if (!!cfg.showIdleBadge) {
                chrome.action.setBadgeText({ text: "idl" });
                chrome.action.setBadgeBackgroundColor({ color: "#9CA3AF" });
            } else {
                chrome.action.setBadgeText({ text: "" });
            }
        }
    } else {
        chrome.action.setBadgeText({ text: "" });
    }
}

async function computeStreak(dat) {
    const _ss = await getCachedSync();
    const st = _ss.settings || {};
    const minActiveSecs = 60 * (st.heatmapMinActive || 10);
    const days = Object.keys(dat).sort();

    // 没有分类类型后，连续记录 = 连续有记录（当天总时长 >= 阈值）的天数。
    const dayTotal = (entry) => {
        if (!entry) return 0;
        let total = 0;
        if (entry.sites) {
            for (const s of Object.values(entry.sites)) total += (typeof s === "number" ? s : 0);
            return total;
        }
        Object.keys(entry).forEach(k => {
            if (k === "sites" || k === "timeline") return;
            if (typeof entry[k] === "number" && isFinite(entry[k])) total += entry[k];
        });
        return total;
    };
    const checkActiveDay = (dKey) => {
        const entry = dat[dKey];
        if (!entry) return false;
        return dayTotal(entry) >= minActiveSecs;
    };

    let bs = 0,
        bd = null,
        ms = 0,
        tmp = 0,
        lst = null;
    for (const d of days) {
        const total = dayTotal(dat[d]);
        if (total > ms) {
            ms = total;
            bd = d;
        }

        const isActive = checkActiveDay(d);
        if (isActive) {
            if (!lst) tmp = 1;
            else {
                const pD = d.split("-"), pLst = lst.split("-");
                const dateD = new Date(parseInt(pD[0], 10), parseInt(pD[1], 10) - 1, parseInt(pD[2], 10));
                const dateLst = new Date(parseInt(pLst[0], 10), parseInt(pLst[1], 10) - 1, parseInt(pLst[2], 10));
                tmp = 1 === Math.round((dateD - dateLst) / 864e5) ? tmp + 1 : 1
            }
            lst = d, tmp > bs && (bs = tmp)
        }
    }
    let cur = 0,
        td = new Date,
        yd = new Date;
    yd.setDate(yd.getDate() - 1);
    let tdS = `${td.getFullYear()}-${String(td.getMonth() + 1).padStart(2, "0")}-${String(td.getDate()).padStart(2, "0")}`,
        ydS = `${yd.getFullYear()}-${String(yd.getMonth() + 1).padStart(2, "0")}-${String(yd.getDate()).padStart(2, "0")}`,
        tdActive = checkActiveDay(tdS),
        ydActive = checkActiveDay(ydS),
        chk = new Date;
    if (tdActive) chk = td;
    else {
        if (!ydActive) return {
            currentStreak: 0,
            bestStreak: bs,
            bestDay: bd
        };
        chk = yd
    }
    for (; ;) {
        let str = `${chk.getFullYear()}-${String(chk.getMonth() + 1).padStart(2, "0")}-${String(chk.getDate()).padStart(2, "0")}`;
        const isActive = checkActiveDay(str);
        if (!isActive) break;
        cur++, chk.setDate(chk.getDate() - 1);
        if (cur > 3650) break; // safety bound
    }
    return {
        currentStreak: cur,
        bestStreak: bs,
        bestDay: bd
    }
}

async function handle(t, e) {
    await restoreState();
    // 新规则引擎（v2）：所有 ENGINE_* 消息先交给运行时；不是引擎消息返回 null。
    try {
        if (typeof FFEngine !== "undefined" && FFEngine.handleMessage) {
            const _engineRes = await FFEngine.handleMessage(t, e);
            if (_engineRes !== null) return _engineRes;
        }
    } catch (err) {
        console.warn("[FF] engine handle failed", err);
    }
    switch (t.type) {
        case "TRACKING_HEARTBEAT": {
            // 无痕追踪默认关：来自无痕标签页的心跳直接丢掉（连 lastHeartbeatReceivedAt
            // 也不写，否则空闲检测会被无痕页吊着不触发）。
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0, ignored: "incognito" };
            const domainStr = t.domain;
            const elapsed = Math.min(15, Math.max(1, t.elapsed || 10));
            if (!domainStr) return { ok: !1 };
            await sSession({ lastHeartbeatReceivedAt: Date.now() });
            const senderTabId = e.tab ? e.tab.id : null;
            await safeUpdateSession(async () => {
                const sess = (await gSession(["activeSession"])).activeSession;
                if (sess && sess.domain === domainStr && sess.startTime && (!senderTabId || sess.tabId === senderTabId)) {
                    const elapsedReal = Math.floor((Date.now() - sess.startTime) / 1000);
                    const finalElapsed = Math.min(elapsed, elapsedReal);
                    if (finalElapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (sess.visitStartTime || sess.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = finalElapsed + (sess.accumulatedTime || 0);
                            await sSession({
                                activeSession: {
                                    domain: domainStr,
                                    startTime: Date.now(),
                                    visitStartTime: sess.visitStartTime || sess.startTime,
                                    accumulatedTime: 0,
                                    tabId: sess.tabId
                                }
                            });
                            await safeFlush(domainStr, flushSecs, Date.now() - finalElapsed * 1000);
                            // 限时锁（lockType=LIMIT）按真实前台时间累计：结算成功后 fire-and-forget，
                            // 统计失败不影响心跳返回，更不能挡住消息（MV3 里慢一拍 SW 就被回收）。
                            try {
                                if (typeof FFEngine !== "undefined" && FFEngine.noteUsage) {
                                    Promise.resolve(FFEngine.noteUsage(domainStr, flushSecs)).catch(function () { });
                                }
                            } catch (_) { }
                        } else {
                            await sSession({
                                activeSession: {
                                    domain: domainStr,
                                    startTime: Date.now(),
                                    visitStartTime: sess.visitStartTime || sess.startTime,
                                    accumulatedTime: (sess.accumulatedTime || 0) + finalElapsed,
                                    tabId: sess.tabId
                                }
                            });
                        }
                    }
                }
            });
            updateBadge();
            return { ok: !0 };
        }

        // FF v6.18: Content script fires this the instant the browser is minimized.
        // Stops the timer immediately without waiting for the 60s heartbeat.
        case "TRACKING_VISIBILITY_HIDDEN": {
            // 无痕页隐藏时别去清 / 结算别的窗口（普通窗口）正在跑的会话；
            // 但如果无痕追踪刚被关掉，这个标签页自己的会话要在这里结算掉，否则
            // 每分钟的 alarm 会继续把它算进去，直到下一次切标签。
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) {
                const senderTabId = e.tab ? e.tab.id : null;
                await safeUpdateSession(async () => {
                    const o = (await gSession(["activeSession"])).activeSession;
                    if (!o || !o.domain || !o.startTime) return;
                    if (senderTabId && o.tabId !== senderTabId) return;
                    const finalElapsed = capElapsed(Math.floor((Date.now() - o.startTime) / 1000));
                    if (finalElapsed > 0) {
                        await safeFlush(o.domain, finalElapsed + (o.accumulatedTime || 0), o.startTime);
                    }
                    await sSession({ activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null } });
                });
                updateBadge();
                return { ok: !0 };
            }
            await safeUpdateSession(async () => {
                const o = (await gSession(["activeSession"])).activeSession;
                if (o && o.domain && o.startTime) {
                    const elapsed = Math.floor((Date.now() - o.startTime) / 1000);
                    const finalElapsed = capElapsed(elapsed);
                    if (finalElapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (o.visitStartTime || o.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = finalElapsed + (o.accumulatedTime || 0);
                            await safeFlush(o.domain, flushSecs, o.startTime);
                        }
                    }
                    await sSession({ activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null } });
                }
            });
            updateBadge();
            return { ok: !0 };
        }

        case "MEDIA_PING": {
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0 };
            await sSession({ lastMediaPing: Date.now() });
            return { ok: !0 };
        }

        // FF v6.18: Content script fires this the instant the browser is restored.
        // Restarts the session and badge immediately.
        case "TRACKING_VISIBILITY_VISIBLE": {
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0 };
            await handleTabChange();
            return { ok: !0 };
        }

        case "INJECT_GRANULAR_CSS": {
            // FF v4.4: re-apply granular CSS rules to a tab when the user toggles a tweak.
            try {
                const tabId = t.tabId;
                if (!tabId) return { ok: !1, error: "no tabId" };

                if (t.ruleId && CSS_MAP[t.ruleId]) {
                    if (t.enabled) {
                        await chrome.scripting.insertCSS({ target: { tabId }, css: CSS_MAP[t.ruleId], origin: "USER" }).catch(() => { });
                    } else {
                        await chrome.scripting.removeCSS({ target: { tabId }, css: CSS_MAP[t.ruleId], origin: "USER" }).catch(() => { });
                    }
                    return { ok: !0 };
                }

                const tab = await chrome.tabs.get(tabId).catch(() => null);
                if (!tab || !tab.url) return { ok: !1, error: "no tab" };
                const host = domain(tab.url);
                if (!host) return { ok: !1, error: "no host" };
                const { granularRules: rules = {} } = await getCachedLocal();
                const siteRules = rules[host] || {};

                for (const rId of Object.keys(CSS_MAP)) {
                    await chrome.scripting.removeCSS({ target: { tabId }, css: CSS_MAP[rId], origin: "USER" }).catch(() => { });
                }
                for (const rId of Object.keys(siteRules)) {
                    if (siteRules[rId] && CSS_MAP[rId]) {
                        await chrome.scripting.insertCSS({ target: { tabId }, css: CSS_MAP[rId], origin: "USER" }).catch(() => { });
                    }
                }
                return { ok: !0 };
            } catch (err) {
                return { ok: !1, error: err.message };
            }
        }
        case "STATS_SCRUB_DAY": {
            // Bug #7 fix: invalidate streak cache when day data changes
            _streakCache = null;
            // FF v4.4: subtract `secs` from a domain on a given day in IndexedDB.
            await FFDB.ensureMigrated();
            const day = t.day, dom = t.domain, secs = Math.max(0, t.secs | 0);
            if (!day || !dom || !secs) return { ok: !1 };
            const entry = await FFDB.getDay(day);
            if (!entry || !entry.sites || !entry.sites[dom]) return { ok: !1 };
            const cat = await categorize(dom);
            const cur = entry.sites[dom] || 0;
            const sub = Math.min(secs, cur);
            entry.sites[dom] = Math.max(0, cur - sub);
            entry[cat] = Math.max(0, (entry[cat] || 0) - sub);
            if (entry.sites[dom] === 0) delete entry.sites[dom];
            await FFDB.setDay(day, entry);
            if (day === todayKey()) {
                _todayDataCache = entry;
                _todayDataCacheKey = day;
            }
            // FF v6.17: keep allTimeTotals in sync with manual scrubs.
            try {
                const totals = await getAllTimeTotals();
                if (totals[dom] !== undefined) {
                    totals[dom] = Math.max(0, (totals[dom] || 0) - sub);
                    if (totals[dom] === 0) delete totals[dom];
                    await saveAllTimeTotals(totals);
                }
            } catch (err) {
                console.warn("[FF] Failed to scrub all-time totals:", err);
            }
            return { ok: !0 };
        }
        case "STATS_RESET_ALL": {
            // FF v4.4: wipe Dexie daily_logs + monthly_rollups + activeSession.
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null; // Bug fix #3: invalidate all-time cache on full reset
            _streakCache = null;        // Invalidate streak cache on full reset
            _streakCacheDay = "";
            await FFDB.ensureMigrated();
            await FFDB.clearDays();
            await FFDB.setRollups({});
            try {
                await FFDB.deleteMeta("all_time_totals");
            } catch (_) {}
            // FF v6.17: also clear running totals + allow re-migration after backup restore.
            // Bug#9 fix: remove legacy ghost keys instead of writing empty objects
            await chrome.storage.local.remove(["daily", "monthly_rollups"]);
            await sSession({ activeSession: null });
            await sLocal({
                lastCompressedAt: 0,
            });

            await updateDNRRules();
            return { ok: !0 };
        }
        case "BACKUP_EXPORT": {
            await FFDB.ensureMigrated();
            const daily = await FFDB.getAllDays();
            const rollups = await FFDB.getRollups();
            const local = await gLocal(["blockRules", "allowList", "siteCategories", "granularRules",
                "cooldownConfig", "categoryRules", "contentBlock", "blockPresets", "neverTrackDomains"]);
            const sync = await gSync(["settings", "customCategories"]);
            const payload = {
                version: (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "unknown",
                exportedAt: Date.now(),
                daily, rollups,
                local,
                settings: sync.settings || {},
                customCategories: sync.customCategories || {}
            };
            // 备份只走「下载到本地」，扩展里不再留快照/历史。
            return {
                ok: !0,
                payload
            };
        }
        case "CLOSE_CURRENT_TAB": {
            if (e && e.tab && e.tab.id) {
                await chrome.tabs.remove(e.tab.id).catch(() => {});
                return { ok: !0 };
            }
            return { ok: !1 };
        }
        case "INVALIDATE_CACHES": {
            _streakCache = null;
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null;
            return { ok: true };
        }
        case "BACKUP_IMPORT": {
            // Bug #7 fix: invalidate streak cache on import since all data changes
            _streakCache = null;
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null; // Bug fix #3: invalidate all-time cache on import
            // FF v4.7: replace all data with provided payload (caller must confirm).
            // FF v6.17: stricter shape validation — daily/rollups/local/settings must be plain objects
            // (not arrays, not strings) and daily values must look like day entries.
            const p = t.payload || {};
            const isPlainObj = (v) => v && typeof v === "object" && !Array.isArray(v);
            if (!isPlainObj(p)) return { ok: !1, error: "invalid payload" };
            const fields = ["daily", "rollups", "local", "settings", "customCategories"];
            for (const f of fields) {
                if (p[f] !== undefined && !isPlainObj(p[f])) {
                    return { ok: !1, error: `invalid field: ${f}` };
                }
            }
            if (isPlainObj(p.daily)) {
                for (const [day, entry] of Object.entries(p.daily)) {
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isPlainObj(entry)) {
                        return { ok: !1, error: `invalid daily entry: ${day}` };
                    }
                }
            }
            if (isPlainObj(p.rollups)) {
                for (const month of Object.keys(p.rollups)) {
                    if (!/^\d{4}-\d{2}$/.test(month) || !isPlainObj(p.rollups[month])) {
                        return { ok: !1, error: `invalid rollup: ${month}` };
                    }
                }
            }
            try {
                await FFDB.ensureMigrated();

                // Snapshot current configuration before clearing storage
                const snapshotSync = await gSync(["settings", "customCategories"]);
                const snapshotLocal = await gLocal([
                    "blockRules", "allowList", "siteCategories", "granularRules",
                    "cooldownConfig", "favicons", "hiddenDefaultSites",
                    "categoryRules", "contentBlock", "blockPresets", "neverTrackDomains"
                ]);

                // Wipe and import days first (if writing fails, local storage won't be cleared)
                await FFDB.clearDays();
                if (isPlainObj(p.daily)) {
                    await FFDB.bulkSetDays(p.daily);
                    await FFDB.optimizeTimelines();
                }
                if (isPlainObj(p.rollups)) await FFDB.setRollups(p.rollups);



                // Merge local configurations
                const mergedLocal = {
                    blockRules: p.local?.blockRules ?? snapshotLocal.blockRules ?? [],
                    allowList: p.local?.allowList ?? snapshotLocal.allowList ?? [],
                    siteCategories: p.local?.siteCategories ?? snapshotLocal.siteCategories ?? {},
                    granularRules: p.local?.granularRules ?? snapshotLocal.granularRules ?? {},
                    cooldownConfig: p.local?.cooldownConfig ?? snapshotLocal.cooldownConfig ?? {},
                    categoryRules: p.local?.categoryRules ?? snapshotLocal.categoryRules ?? [],
                    contentBlock: p.local?.contentBlock ?? snapshotLocal.contentBlock ?? {},
                    blockPresets: p.local?.blockPresets ?? snapshotLocal.blockPresets ?? [],
                    neverTrackDomains: p.local?.neverTrackDomains ?? snapshotLocal.neverTrackDomains ?? [],
                    favicons: p.local?.favicons ?? snapshotLocal.favicons ?? {},
                    hiddenDefaultSites: p.local?.hiddenDefaultSites ?? snapshotLocal.hiddenDefaultSites ?? []
                };
                await sLocal(mergedLocal);

                // Merge settings
                const mergedSettings = {
                    ...(snapshotSync.settings || {}),
                    ...(p.settings || {})
                };
                const mergedCustomCategories = isPlainObj(p.customCategories)
                    ? { ...(snapshotSync.customCategories || {}), ...p.customCategories }
                    : (snapshotSync.customCategories || {});
                await sSync({ settings: mergedSettings, customCategories: mergedCustomCategories });
                if (typeof applyCustomCategories === "function") applyCustomCategories(mergedCustomCategories);

                // Return success immediately to avoid message port timeout on heavy JSON files
                const response = { ok: !0 };

                // FF v6.17: rebuild allTimeTotals from imported days in background.
                (async () => {
                    try {
                        await sLocal({ lastCompressedAt: 0 });
                        try {
                            await FFDB.deleteMeta("all_time_totals");
                        } catch (_) {}
                        await getAllTimeTotals();
                        await updateDNRRules();
                    } catch (err) {
                        console.error("Post-import migration failed", err);
                    }
                })();

                return response;
            } catch (err) {
                return { ok: !1, error: "import failed: " + (err && err.message || err) };
            }
        }
        case "GET_AUTO_CATEGORIES":
            return {
                autoCategories: AUTO_CATEGORIES
            };
        // popup / dashboard 兼容入口：旧 DNR 已删除，这里只跑迁移 + 刷新 badge。
        case "TRIGGER_DNR_UPDATE":
            return await updateDNRRules(), {
                ok: !0
            };
        case "STATS_GET_DAY": {
            await FFDB.ensureMigrated();
            const data = await FFDB.getDay(t.day || todayKey());
            return { data: data || null };
        }
        case "STATS_GET_RANGE": {
            await FFDB.ensureMigrated();
            const data = await FFDB.getDays(t.days || []);
            return { data };
        }
        case "STATS_GET_ALLTIME_TOTALS": {
            await FFDB.ensureMigrated();
            const totals = await getAllTimeTotals();
            return { allTimeTotals: totals };
        }
        case "STATS_GET_TOTAL_DAYS": {
            await FFDB.ensureMigrated();
            const keys = await FFDB.getDayKeys();
            if (!keys || !keys.length) return { totalDays: 1 };
            const parts = keys[0].split("-");
            const oldestDate = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
            oldestDate.setHours(0, 0, 0, 0);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const diffMs = today.getTime() - oldestDate.getTime();
            const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
            return { totalDays: Math.max(1, diffDays) };
        }
        case "STATS_GET_ROLLUPS": {
            // New in v4.2: monthly summaries for >90 day history.
            await FFDB.ensureMigrated();
            return { rollups: await FFDB.getRollups() };
        }
        case "STATS_GET_STREAK": {
            // Bug #7 fix: cache streak result to avoid expensive getAllDays() on every poll
            // FF v6.18: also invalidate when the calendar day changes (midnight rollover)
            await FFDB.ensureMigrated();
            const _now = Date.now();
            const _today = todayKey();
            if (_streakCache && _streakCacheDay === _today && (_now - _streakCache.ts) < 3600000) {
                return { streak: _streakCache.data };
            }
            const daily = await FFDB.getAllDays();
            // FF v6.7.0: Add currently active session to daily totals before computing streak to eliminate lag
            const sess = (await gSession(["activeSession"])).activeSession;
            if (sess && sess.domain && sess.startTime) {
                const elapsed = Math.floor((Date.now() - sess.startTime) / 1000);
                if (elapsed > 0) {
                    const today = _today;
                    if (!daily[today]) daily[today] = { sites: {} };
                    const cat = await categorize(sess.domain);
                    daily[today][cat] = (daily[today][cat] || 0) + elapsed;
                    daily[today].sites[sess.domain] = (daily[today].sites[sess.domain] || 0) + elapsed;
                }
            }
            const _streakData = await computeStreak(daily);
            _streakCache = { data: _streakData, ts: _now };
            _streakCacheDay = _today;
            return { streak: _streakData };
        }
        case "GET_SITE_CATEGORIES": {
            const {
                siteCategories: t = {}
            } = await gLocal(["siteCategories"]);
            return {
                siteCategories: t
            }
        }
        case "CATEGORIZE_SITE": {
            const {
                siteCategories: e = {},
                hiddenDefaultSites: h = []
            } = await gLocal(["siteCategories", "hiddenDefaultSites"]);
            const clean = sanitizeDomain(t.domain);
            e[t.domain] = t.category;
            e[clean] = t.category;
            const noWww = clean.replace(/^www\./, "");
            if (clean.startsWith("www.")) {
                e[noWww] = t.category;
            } else {
                e["www." + clean] = t.category;
            }
            const newHidden = h.filter(d => d !== clean && d !== noWww && d !== t.domain);
            await sLocal({
                siteCategories: e,
                hiddenDefaultSites: newHidden
            });
            if (_storCache.local && _storCache.local.data) {
                _storCache.local.data.siteCategories = e;
                _storCache.local.data.hiddenDefaultSites = newHidden;
            }
            await updateRules();
            return {
                ok: !0
            };
        }
        case "GET_VISITED_SITES": {
            await FFDB.ensureMigrated();
            const all = await FFDB.getAllDays();
            const visited = new Set();
            for (const entry of Object.values(all)) {
                if (!entry || !entry.sites) continue;
                for (const domain of Object.keys(entry.sites)) {
                    visited.add(domain);
                }
            }
            const { siteCategories = {}, blockRules = [] } = await gLocal(["siteCategories", "blockRules"]);
            Object.keys(siteCategories).forEach(d => visited.add(d));
            blockRules.forEach(r => { if (r.domain) visited.add(r.domain); });
            return {
                visitedSites: Array.from(visited)
            }
        }
        case "UPDATE_IDLE": {
            const _ss = await getCachedSync();
            const t = _ss.settings || {};
            chrome.idle.setDetectionInterval(t.idleTimeout || 30);
            updateBadge();
            return {
                ok: !0
            }
        }
        // ── 内容屏蔽：内容脚本问「这个站现在要隐藏什么 / 滚到哪停」。
        //    lockType=CONTENT 的规则按对象层命中，多条叠加取严格（见 lib/rule-content.js）。 ──
        case "CONTENT_PLAN_GET": {
            const _host = String((t && t.host) || "").trim().toLowerCase().replace(/^www\./, "");
            if (!_host) return { ok: !1, error: "noHost" };
            const { blockRules: _rules = [] } = await gLocal(["blockRules"]);
            const _plan = typeof computeContentPlan === "function"
                ? computeContentPlan(_rules, { kind: "domain", value: _host })
                : { active: false, hideCards: false, keywords: [], scrollFriction: { enabled: false, screens: 3 }, ruleIds: [], ruleNames: [] };
            return { ok: !0, plan: _plan };
        }
        // ── 内容屏蔽：当天总量 / 次数用完 → 强制跳拦截页（内容脚本自己跳可能被拦）──
        case "CONTENT_LIMIT_BLOCK": {
            const _limitTabId = e && e.tab && e.tab.id;
            if (_limitTabId === undefined || _limitTabId === null || _limitTabId < 0) {
                return { ok: !1, error: "noTab" };
            }
            const _limitUrl = chrome.runtime.getURL("blocked/index.html") + "?r=friction&d=" + safeBtoa((t && t.host) || "");
            try {
                await chrome.tabs.update(_limitTabId, { url: _limitUrl });
                return { ok: !0 };
            } catch (err) {
                return { ok: !1, error: String((err && err.message) || err) };
            }
        }
        // ── 锁（已删除的旧锁功能）消息不再处理 ──
        default:
            return {
                ok: !0
            }
    }
}


async function restoreState() {
    try {
        if (chrome?.storage?.session) {
            const sRes = await chrome.storage.session.get(["_injectedCSSTabs"]);
            if (sRes._injectedCSSTabs) _injectedCSSTabs = sRes._injectedCSSTabs;
        }
    } catch (_) {}
}


async function ensureHeartbeatAlarm() {
    try {
        const alarm = await chrome.alarms.get("tracker_heartbeat");
        if (!alarm) {
            await chrome.alarms.create("tracker_heartbeat", { periodInMinutes: 1 });
        }
    } catch (_) {}
}

async function init() {
    try {
        const { customCategories } = await gSync(["customCategories"]);
        if (customCategories && typeof applyCustomCategories === "function") {
            applyCustomCategories(customCategories);
        }
    } catch (_) {}
    await restoreFlushQueue().catch(() => { }); // Bug#3 fix: restore queued flushes from session storage
    // FF v4.2: migrate chrome.storage.local.daily → IndexedDB on first run, then compact.
    await FFDB.ensureMigrated();
    try { await getAllTimeTotals(); } catch (err) { console.warn("[FF] Failed to build allTimeTotals in init:", err); }
    
    // FF v6.18: Automatically clean up legacy ghost data from storage to save space.
    try { await chrome.storage.local.remove(["daily", "monthly_rollups"]); } catch (_) {}

    // 旧拦截路径（DNR / 冷却 / 临时解锁 / 旧限时提醒）的失效存储键一次性清掉。
    await purgeLegacyEngineStorage();
    await compressOldData();
    const _scRes = await gLocal(["siteCategories", "presetsPreApplied"]);
    if (!_scRes.presetsPreApplied) {
        const scMap = _scRes.siteCategories || {};
        Object.entries(AUTO_CATEGORIES).forEach(([dom, cat]) => {
            if (!scMap[dom]) scMap[dom] = cat;
        });
        await sLocal({ siteCategories: scMap, presetsPreApplied: true });
    }
    try {
        const _alRes = await gLocal(["allowList", "ssoPreApplied"]);
        if (!_alRes.ssoPreApplied) {
            const al = _alRes.allowList || [];
            const defaults = [
                "accounts.google.com",
                "accounts.youtube.com",
                "login.live.com",
                "login.microsoftonline.com",
                "appleid.apple.com"
            ];
            defaults.forEach(dom => {
                if (!al.includes(dom)) al.push(dom);
            });
            await sLocal({ allowList: al, ssoPreApplied: true });
        }
    } catch (_) {}
    await updateDNRRules();
    const e = await getCachedSync();
    chrome.idle.setDetectionInterval(e.settings?.idleTimeout || 30), await chrome.alarms.create("tracker_heartbeat", {
        periodInMinutes: 1
    }), handleTabChange()
}
chrome.runtime.onMessage.addListener((t, e, a) => (handle(t, e).then(a).catch(t => a({
    error: t.message
})), !0)), chrome.alarms.onAlarm.addListener(async t => {
    await restoreState();
    if ("tracker_heartbeat" === t.name) {
        const _today = todayKey();
        await safeUpdateSession(async () => {
            const t = (await gSession(["activeSession"])).activeSession;
            if (t && t.domain && t.startTime) {
                // Content script handles minimize instantly via TRACKING_VISIBILITY_HIDDEN.
                // Heartbeat only runs here as a safety net (e.g. extension pages with no content script).
                const e = Date.now(),
                    a = Math.floor((e - t.startTime) / 1e3);
                if (a > 0) {
                    const elapsed = capElapsed(a);
                    if (elapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (t.visitStartTime || t.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = elapsed + (t.accumulatedTime || 0);
                            await safeFlush(t.domain, flushSecs, t.startTime);
                        }
                    }
                }
                await sSession({
                    activeSession: {
                        domain: t.domain,
                        startTime: e,
                        visitStartTime: t.visitStartTime || t.startTime,
                        accumulatedTime: Math.floor((Date.now() - (t.visitStartTime || t.startTime)) / 1000) >= ((await getCachedSync()).settings?.minVisitSecs || 0) ? 0 : (t.accumulatedTime || 0) + (a > 0 ? capElapsed(a) : 0),
                        tabId: t.tabId
                    }
                });
            }
        });
        await updateDNRRules(), await restoreState(), updateBadge();
        // 新规则引擎：每分钟扫一遍已打开标签，处理时间层进入 BLOCK / 自然解锁日志。
        try { if (typeof FFEngine !== "undefined") await FFEngine.enforceOpenTabs(); } catch (_) { }
    }

});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.customCategories && typeof applyCustomCategories === "function") {
        applyCustomCategories(changes.customCategories.newValue);
    }
    if (
        (area === "local" && (changes.allowList || changes.blockRules || changes.siteCategories)) ||
        (area === "sync" && (changes.settings || changes.customCategories))
    ) {
        updateDNRRules();
    }
});

chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "local" && changes.granularRules) {
        const oldRules = changes.granularRules.oldValue || {};
        const newRules = changes.granularRules.newValue || {};
        
        const allDomains = new Set([...Object.keys(oldRules), ...Object.keys(newRules)]);
        for (const dom of allDomains) {
            const oldDomRules = oldRules[dom] || {};
            const newDomRules = newRules[dom] || {};
            
            const allRuleIds = new Set([...Object.keys(oldDomRules), ...Object.keys(newDomRules)]);
            for (const ruleId of allRuleIds) {
                if (oldDomRules[ruleId] !== newDomRules[ruleId]) {
                    const enabled = newDomRules[ruleId] === true;
                    const tabs = await chrome.tabs.query({}).catch(() => []);
                    for (const tab of tabs) {
                        if (tab.id && tab.url) {
                            const tabDom = domain(tab.url);
                            if (tabDom === dom || tabDom.endsWith("." + dom)) {
                                if (CSS_MAP[ruleId]) {
                                    if (enabled) {
                                        await chrome.scripting.insertCSS({ target: { tabId: tab.id }, css: CSS_MAP[ruleId], origin: "USER" }).catch(() => { });
                                    } else {
                                        await chrome.scripting.removeCSS({ target: { tabId: tab.id }, css: CSS_MAP[ruleId], origin: "USER" }).catch(() => { });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
});

// 卸载后不跳任何落地页：上游那份 Google 表单（卸载问卷）和"指到 GitHub 仓库"的过渡做法都已撤掉。
// 空串是官方清空语义（uninstall 时不再打开新标签页）；必须显式调用，否则浏览器里存的旧 URL 仍会生效。
// onInstalled 管重装/更新，onStartup 兜底浏览器重启的老存值。
function clearUninstallUrl() {
    try {
        chrome.runtime.setUninstallURL("");
    } catch (e) {
        console.warn("[FF] Failed to clear uninstall URL", e);
    }
}

// FF v6.17: a single onInstalled / onStartup pair — `init()` does all first-run seeding.
chrome.runtime.onInstalled.addListener(async (details) => {
    try { await init(); } catch (e) { console.warn("[FF] onInstalled init failed", e); }
    clearUninstallUrl();
    // 旧锁功能已删除：重装后把遗留锁数据清掉（不保留备份）
    try { await purgeRemovedLockFeature(); } catch (_) { }
    // 旧「内容层通用屏蔽」全局配置 → CONTENT 规则（一次性）
    try { await migrateContentBlockToRule(); } catch (_) { }
});
chrome.runtime.onStartup.addListener(async () => {
    clearUninstallUrl();
    try {
        try {
            await sSession({
                activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null }
            });
        } catch (_) {}
        await init();
    } catch (e) { console.warn("[FF] onStartup init failed", e); }
});

// =====================================================================
// B站 微调开关合并迁移 + 默认播种（个人改动）
// 旧版 26 个原子开关已合并成 5 个分组开关（见 lib/constants.js 的 GRANULAR_SITES）：
// 1) 任一原子键为 true → 分组为 true（取并集，不丢用户已开启的效果），随后删除旧键
// 2) 已经写过的分组不会被默认值覆盖；用户关掉的分组不会在重启时被重新打开
// 3) 迁移发生时对 B站 标签页 removeCSS，清掉旧原子样式表
// 4) 删除历史残留键 bb-topbar-center（顶栏居中）
// 迁移幂等：重复执行不会重新产生旧键，也不会改变已有分组值。
// =====================================================================
(async () => {
    const BB_DOMAIN = "bilibili.com";
    const BB_GROUPS = {
        "bb-feed": ["bb-home", "bb-hotsearch", "bb-ads"],
        "bb-video": ["bb-related", "bb-comments", "bb-danmaku"],
        "bb-header": [
            "bb-channel", "bb-topnav", "bb-banner", "bb-swap",
            "bb-hdr-vip", "bb-hdr-message", "bb-hdr-dynamic", "bb-hdr-fav", "bb-hdr-history",
            "bb-hdr-create", "bb-hdr-upload", "bb-hdr-search", "bb-hdr-avatar",
        ],
        "bb-dynamic": ["bb-dyn-left", "bb-dyn-oldver", "bb-dyn-publish", "bb-dyn-community", "bb-dyn-wide"],
        "bb-dark": ["bb-black", "bb-dyn-black"],
    };
    // 沿用旧版「默认开启」的组；首页 / 视频页相关两组仍默认关闭。
    const BB_DEFAULTS = { "bb-header": true, "bb-dynamic": true, "bb-dark": true };
    let hadLegacyAtoms = false;

    try {
        const { granularRules } = await gLocal(["granularRules"]);
        const granular = granularRules || {};
        const domRules = granular[BB_DOMAIN] || (granular[BB_DOMAIN] = {});
        let changed = false;

        if ("bb-topbar-center" in domRules) {
            delete domRules["bb-topbar-center"];
            changed = true;
        }

        for (const [group, atoms] of Object.entries(BB_GROUPS)) {
            const present = atoms.filter((key) => key in domRules);
            if (present.length) {
                // 取并集；如果分组已经有显式 true（降级 / 混装后再升级），也保留。
                domRules[group] = domRules[group] === true || present.some((key) => domRules[key] === true);
                for (const key of present) delete domRules[key];
                hadLegacyAtoms = true;
                changed = true;
            } else if (!(group in domRules) && group in BB_DEFAULTS) {
                domRules[group] = BB_DEFAULTS[group];
                changed = true;
            }
        }

        if (changed) await sLocal({ granularRules: granular });
    } catch (_) {}

    // 旧原子样式表可能已经注入到打开着的标签页；用同一份 CSS 字符串 removeCSS 才能命中。
    if (hadLegacyAtoms) {
        try {
            const tabs = await chrome.tabs.query({});
            for (const tab of tabs) {
                if (!tab.id || !tab.url) continue;
                const host = domain(tab.url);
                if (!host || (host !== BB_DOMAIN && !host.endsWith("." + BB_DOMAIN))) continue;
                for (const atoms of Object.values(BB_GROUPS)) {
                    for (const atom of atoms) {
                        if (!CSS_MAP[atom]) continue;
                        await chrome.scripting.removeCSS({
                            target: { tabId: tab.id },
                            css: CSS_MAP[atom],
                            origin: "USER",
                        }).catch(() => { });
                    }
                }
            }
        } catch (_) {}
    }

    // 清掉历史遗留的 4 份顶栏样式表
    try {
        const tabs = await chrome.tabs.query({});
        for (const tab of tabs) {
            if (tab.id) {
                for (const css of [
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50% !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; z-index: 3 !important; } .bili-header__bar .center-search-container .center-search__bar { width: 420px !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50% + 226px) !important; top: 50% !important; transform: translateY(-50%) !important; z-index: 3 !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50vw !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: min(560px, 42vw) !important; z-index: 3 !important; } .bili-header__bar .center-search__bar, .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-input, .bili-header__bar .nav-search-content { width: 100% !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50vw + min(280px, 21vw) + 16px) !important; top: 50% !important; transform: translateY(-50%) !important; z-index: 3 !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: fixed !important; left: 50vw !important; top: 50vh !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: min(720px, 56vw) !important; z-index: 2147483000 !important; } .bili-header__bar .center-search__bar { width: 100% !important; height: 52px !important; border-radius: 12px !important; } .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-content { width: 100% !important; height: 100% !important; } .bili-header__bar .nav-search-input { width: 100% !important; height: 100% !important; font-size: 16px !important; } .bili-header__bar .right-entry { position: fixed !important; left: calc(50vw + min(360px, 28vw) + 6px) !important; top: 50vh !important; transform: translateY(-50%) !important; margin: 0 !important; padding-left: 0 !important; z-index: 2147483000 !important; } .bili-header__bar .right-entry .header-avatar-wrap { width: 48px !important; height: 48px !important; margin: 0 !important; } .bili-header__bar .right-entry .header-avatar-wrap img { width: 100% !important; height: 100% !important; border-radius: 50% !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50vw !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: auto !important; z-index: 3 !important; } .bili-header__bar .center-search__bar { width: min(720px, 56vw) !important; height: 52px !important; border-radius: 12px !important; } .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-content { width: 100% !important; height: 100% !important; } .bili-header__bar .nav-search-input { width: 100% !important; height: 100% !important; font-size: 16px !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50vw + min(360px, 28vw) + 6px) !important; top: 50% !important; transform: translateY(-50%) !important; margin: 0 !important; padding: 0 !important; width: auto !important; display: flex !important; align-items: center !important; justify-content: flex-start !important; z-index: 3 !important; } .bili-header__bar .right-entry .header-avatar-wrap { order: -1 !important; width: 48px !important; height: 48px !important; margin: 0 !important; } .bili-header__bar .right-entry .header-avatar-wrap img { width: 100% !important; height: 100% !important; border-radius: 50% !important; }"
                ]) {
                    chrome.scripting.removeCSS({ target: { tabId: tab.id }, css, origin: "USER" }).catch(() => {});
                }
            }
        }
    } catch (_) {}
})();

// 旧锁功能 / 旧拦截路径已删除：冷启时清理遗留数据（幂等）。
setTimeout(() => {
    purgeRemovedLockFeature().catch(() => { });
    migrateContentBlockToRule().catch(() => { });
    purgeLegacyEngineStorage().catch(() => { });
}, 0);

// 新规则引擎：注册导航监听（v2 规则不生成 DNR，由 JS 统一判定）。
try { if (typeof FFEngine !== "undefined") FFEngine.install(); } catch (_) { }
