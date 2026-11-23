// FF v6.16: msg() now lives in utils.js (shared with dashboard). Removed the
// duplicate that used to live here and silently shadow it.
var currentView = "today",
    siteCats = {},
    AUTO_CATEGORIES = {};
var hiddenDefaultSites = [];

// 弹窗里的小图标统一走 icons.js；拿不到时返回空串（绝不退化成 emoji）。
function popupIcon(name, size) {
    try {
        return (window.FlowIcons && window.FlowIcons.get(name, { size: size || 14 })) || "";
    } catch (_) {
        return "";
    }
}

var pcRes = null,
    pcBuf = "";

function toast(e, t) {
    const TOAST_DURATION = { ok: 3500, er: 5000, err: 5000 };
    var a = $("toast");
    if (!a) {
        a = document.createElement("div");
        a.id = "toast";
        document.body.appendChild(a);
    }
    const isError = t === "er" || t === "err";
    const prefix = isError ? "✗ " : ("ok" === t ? "✓ " : "");
    a.textContent = prefix + (e || t_("settingsSaved"));
    a.style.position = "fixed";
    a.style.bottom = "20px";
    a.style.left = "50%";
    a.style.transform = "translateX(-50%) translateY(0)";
    a.style.background = isError ? "#ef4444" : "#3B9BFF";
    a.style.color = "#000000";
    a.style.padding = "10px 18px";
    a.style.borderRadius = "10px";
    a.style.boxShadow = "0 8px 20px -4px rgba(0, 0, 0, 0.4)";
    a.style.zIndex = "2147483647";
    a.style.fontWeight = "800";
    a.style.fontSize = "13px";
    a.style.display = "flex";
    a.style.alignItems = "center";
    a.style.gap = "6px";
    a.style.opacity = "1";
    a.style.visibility = "visible";
    a.style.pointerEvents = "auto";
    a.style.transition = "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)";
    a.className = "toast " + (isError ? "er" : (t || ""));
    void a.offsetHeight;
    clearTimeout(a._tid);
    a._tid = setTimeout(() => {
        a.className = "toast hide";
        a.style.opacity = "0";
        a.style.visibility = "hidden";
        a.style.transform = "translateX(-50%) translateY(15px)";
        a.style.pointerEvents = "none";
    }, TOAST_DURATION[t] ?? 3500);
}

function showPass() {
    if (pcRes) { pcRes(false); pcRes = null; } // Bug#5 fix: resolve dangling promise
    return new Promise(e => {
        pcRes = e, pcBuf = "", updDots(), $("pcerr") && $("pcerr").classList.add("hide"), $("pccancel") && $("pccancel").classList.remove("hide"), $("pcOverlay") && $("pcOverlay").classList.remove("hide")
    })
}

function updDots() {
    $("pdots").querySelectorAll("span").forEach((e, t) => e.classList.toggle("on", t < pcBuf.length))
}
async function promptPinIfEnabled(e) {
    var t = await gSync(["settings"]);
    return !t.settings?.passcodeHash || !1 === t.settings[e] || await showPass()
}

document.addEventListener("keydown", e => {
    const t = $("pcOverlay");
    t && !t.classList.contains("hide") && (e.key >= "0" && e.key <= "9" ? (e.preventDefault(), e.stopPropagation(), pcBuf.length < 6 && (pcBuf += e.key, updDots())) : "Backspace" === e.key ? (e.preventDefault(), e.stopPropagation(), pcBuf = pcBuf.slice(0, -1), updDots()) : "Enter" === e.key ? (e.preventDefault(), e.stopPropagation(), pcBuf.length >= 4 && $("pcok").click()) : "Escape" === e.key && $("pccancel") && !$("pccancel").classList.contains("hide") && (e.preventDefault(), e.stopPropagation(), $("pccancel").click()))
}, !0);
$("pccancel") && $("pccancel").addEventListener("click", () => {
    $("pcOverlay").classList.add("hide"), pcRes && pcRes(!1)
});
document.querySelectorAll(".pk[data-n]").forEach(e => e.addEventListener("click", () => {
    pcBuf.length >= 6 || (pcBuf += e.getAttribute("data-n"), updDots())
}));
$("pclr") && $("pclr").addEventListener("click", () => {
    pcBuf = pcBuf.slice(0, -1), updDots()
});
$("pcok") && $("pcok").addEventListener("click", async () => {
    if (pcBuf.length >= 4) {
        var e = await gSync(["settings"]);
        const settings = e.settings || {};
        const res = await verifyAndMigratePin(pcBuf, settings.passcodeHash);
        if (res.success) {
            if (res.migratedHash) {
                settings.passcodeHash = res.migratedHash;
                await sSync({ settings });
            }
            $("pcOverlay").classList.add("hide");
            pcRes && pcRes(!0);
        } else {
            $("pcerr") && $("pcerr").classList.remove("hide");
            pcBuf = "";
            updDots();
        }
    }
});
$("btn-analytics") && $("btn-analytics").addEventListener("click", () => chrome.tabs.create({
    url: chrome.runtime.getURL("dashboard/index.html#analytics")
}));
$("btn-lock") && $("btn-lock").addEventListener("click", () => chrome.tabs.create({
    url: chrome.runtime.getURL("dashboard/index.html#sitemanager")
}));
$("btn-settings") && $("btn-settings").addEventListener("click", () => chrome.tabs.create({
    url: chrome.runtime.getURL("dashboard/index.html#settings")
}));
// 深浅色切换按钮已从弹窗移除，主题仍跟着 storage 里的 theme 走（切换在设置页）。
applyTheme();
document.querySelectorAll(".ttab").forEach(function (e) {
    e.addEventListener("click", function () {
        document.querySelectorAll(".ttab").forEach(e => e.classList.remove("act")), e.classList.add("act"), currentView = e.getAttribute("data-view");
        var t = $("dynamic-list"),
            s = $("today-widgets");
        t && t.classList.remove("ff-tab-anim"), s && s.classList.remove("ff-tab-anim");
        const totWid = $("total-widgets");
        totWid && totWid.classList.remove("ff-tab-anim");
        t && t.offsetWidth;
        loadViewData().then(() => {
            t && t.classList.add("ff-tab-anim");
            s && "today" === currentView && s.classList.add("ff-tab-anim");
            totWid && "total" === currentView && totWid.classList.add("ff-tab-anim");
        });
    })
});
// FF v6.16: GRANULAR_SITES (incl. B&W universal append) now lives in
// src/lib/constants.js and is shared with dashboard.js. Local alias for brevity.
const GRANULAR_SITES = self.GRANULAR_SITES || {};
// ── v2 规则（锁定页引擎）识别：弹窗不能再把 v2 规则当旧 DNR 规则处理 ──
// 旧逻辑只认 r.domain，导致新规则覆盖当前站点时弹窗仍显示「阻止此网站」；
// 更糟的是旧的「解除阻止」会直接删掉迁移过来的 ENFORCED 规则，绕过密码保护。
function isEngineRule(r) {
    if (!r || typeof r !== "object") return false;
    return ["timeModel", "segments", "enforcement", "unlockConfig", "actionConfig",
        "protectionConfig", "logConfig", "exceptions", "targets"].some(k =>
        Object.prototype.hasOwnProperty.call(r, k));
}
function targetAppliesToHost(target, host) {
    var t = target;
    if (typeof t === "string") t = { kind: "domain", value: t };
    if (!t || !t.value) return false;
    var kind = String(t.kind || "domain").toLowerCase();
    if (kind !== "domain") return false;
    var p = String(t.value).toLowerCase().trim().replace(/^www\./, "");
    var h = String(host).toLowerCase().trim().replace(/^www\./, "");
    if (!p || !h) return false;
    if (p.indexOf("*") === -1) return h === p || h.endsWith("." + p);
    var re = new RegExp("^" + p.split("*").map(x => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");
    return re.test(h);
}
function engineRuleAppliesToHost(r, host) {
    if (!isEngineRule(r) || r.enabled === false || r.paused) return false;
    if (r.expiresAt && Number(r.expiresAt) <= Date.now()) return false;
    var targets = Array.isArray(r.targets) ? r.targets : (r.domain ? [{ kind: "domain", value: r.domain }] : []);
    if (!targets.some(t => targetAppliesToHost(t, host))) return false;
    var ex = Array.isArray(r.exceptions) ? r.exceptions : [];
    return !ex.some(t => targetAppliesToHost(t, host));
}

async function checkCurrentTabForGranularRules() {
    try {
        const e = await chrome.tabs.query({
            active: !0,
            currentWindow: !0
        });
        if (!e || !e.length || !e[0].url) return;
        let t = e[0].url;
        if (!["http:", "https:"].includes(new URL(t).protocol)) return;
        let s = new URL(t).hostname.replace(/^www\./, ""),
            a = Object.keys(GRANULAR_SITES).find(e => s === e || s.endsWith("." + e));

        let displayName = a || s;
        let cleanDom = displayName.trim().toLowerCase().replace(/^www\./, "");
        let iconUrl = FALLBACK_ICON;

        if (shouldFetchFavicon(cleanDom)) {
            const apex = getApexDomain(cleanDom);
            let cachedUrl = window.savedFavicons ? (window.savedFavicons[cleanDom] || window.savedFavicons[apex]) : null;
            if (cachedUrl) {
                iconUrl = cachedUrl;
            } else {
                const isFirefox = chrome.runtime.getURL("").startsWith("moz-extension://");
                iconUrl = isFirefox 
                    ? FALLBACK_ICON 
                    : chrome.runtime.getURL(`_favicon/?pageUrl=http://${apex}&size=32`);
            }
        }
        $("current-site-card") && ($("current-site-card").style.display = "block"), $("current-site-name") && ($("current-site-name").textContent = displayName), $("current-site-icon") && ($("current-site-icon").src = iconUrl);

        let { blockRules = [] } = await gLocal(["blockRules"]);
        // 新引擎规则单独处理：只认旧格式规则用于「解除阻止」。
        const engineMatched = blockRules.filter(r => engineRuleAppliesToHost(r, s));
        let existingRule = blockRules.find(r => !isEngineRule(r) && r.domain && (s === r.domain || s.endsWith("." + r.domain)));
        let isBlocked = !!existingRule || engineMatched.length > 0;

        const siteHeader = $("current-site-header");
        if (siteHeader) {
            if (a) {
                siteHeader.style.borderBottom = "1px solid var(--bd)";
                siteHeader.style.paddingBottom = "12px";
                siteHeader.style.marginBottom = "12px";
            } else {
                siteHeader.style.borderBottom = "none";
                siteHeader.style.paddingBottom = "0";
                siteHeader.style.marginBottom = "0";
            }
        }

        let sHTML = "";

        if (a) {
            let t = ((await gLocal(["granularRules"])).granularRules || {})[a] || {};
            GRANULAR_SITES[a].forEach(e => {
                let n = !0 === t[e.id] ? "checked" : "";
                let tweakLbl = t_(`tweak_${e.id.replace(/-/g, '_')}`);
                if (tweakLbl === `tweak_${e.id.replace(/-/g, '_')}`) tweakLbl = e.label;
                sHTML += `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 0;">
              <span style="font-size:13px;font-weight:600;color:var(--tx2);flex:1;">${escHTML(tweakLbl)}</span>
              <label class="tog"><input type="checkbox" class="g-cb" data-d="${escHTML(a)}" data-r="${escHTML(e.id)}" ${n}><span class="ttrack"></span></label>
            </div>
          `;
            });
        }

        $("current-site-toggles") && setSafeHTML($("current-site-toggles"), sHTML);

        const actionContainer = $("current-site-action");
        const dropdownMenu = $("popup-preset-dropdown");

        if (engineMatched.length) {
            // v2 规则（尤其是 ENFORCED）必须回锁定页处理：弹窗没有规则密码 / 时间层信息，
            // 直接删规则会绕过保护，再建一条又会重复。
            if (dropdownMenu) {
                dropdownMenu.style.display = "none";
                dropdownMenu.textContent = "";
            }
            if (actionContainer) {
                setSafeHTML(actionContainer, `
                    <div style="font-size:12px;font-weight:700;color:var(--tx2);">已由锁定规则管理</div>
                    <button id="btn-popup-engine" class="bs-sm">${popupIcon('shield', 13)}打开锁定页</button>
                `);
                const engineBtn = $("btn-popup-engine");
                if (engineBtn) engineBtn.addEventListener("click", () => {
                    chrome.tabs.create({ url: chrome.runtime.getURL("dashboard/index.html#sitemanager") });
                    window.close();
                });
            }
        } else if (isBlocked) {
            if (dropdownMenu) {
                dropdownMenu.style.display = "none";
                dropdownMenu.textContent = "";
            }
            if (actionContainer) {
                setSafeHTML(actionContainer, `
                    <button id="btn-popup-block" class="bs-danger-sm">
                      ${popupIcon('lock-sm', 13)}${t_('unblock')}
                    </button>
                `);
            }
            const blockBtn = $("btn-popup-block");
            if (blockBtn) {
                blockBtn.addEventListener("click", async () => {
                    if (await promptPinIfEnabled("lockRules")) {
                        let { blockRules = [] } = await gLocal(["blockRules"]);
                        blockRules = blockRules.filter(r => r.id !== existingRule.id);
                        await sLocal({ blockRules });
                        await msg("TRIGGER_DNR_UPDATE");
                        chrome.tabs.reload(e[0].id);
                        window.close();
                    }
                });
            }
        } else {
            // ── v10.2 一键三连：主按钮 = 永久拦，右边四个小 chip 分别给
            //    限时 / 时段 / 冷却 / 临时，最后一个 ⋯ 展开你自己存的预设。
            //    每个 chip 只点两下（选一项 → 确认），不再要求先开大弹窗填 6 个字段。
            if (dropdownMenu) {
                dropdownMenu.style.display = "none";
                dropdownMenu.textContent = "";
            }
            if (actionContainer) {
                setSafeHTML(actionContainer, `
                    <div class="qb-bar">
                      <button id="btn-popup-block" class="bp-sm">${popupIcon('shield', 13)}${t_('blockSite')}</button>
                      <button class="qb-chip" data-quick="limit" aria-expanded="false" title="${escHTML(t_('quickLimit') || 'Daily limit')}" aria-label="${escHTML(t_('quickLimit') || 'Daily limit')}">${popupIcon('clock', 15)}</button>
                      <button class="qb-chip" data-quick="schedule" aria-expanded="false" title="${escHTML(t_('quickSchedule') || 'Schedule')}" aria-label="${escHTML(t_('quickSchedule') || 'Schedule')}">${popupIcon('calendar', 15)}</button>
                      <button class="qb-chip" data-quick="cooldown" aria-expanded="false" title="${escHTML(t_('quickCooldown') || 'Cool-down')}" aria-label="${escHTML(t_('quickCooldown') || 'Cool-down')}">${popupIcon('timer', 15)}</button>
                      <button class="qb-chip" data-quick="temp" aria-expanded="false" title="${escHTML(t_('quickTemp') || 'Temporary')}" aria-label="${escHTML(t_('quickTemp') || 'Temporary')}">${popupIcon('hourglass', 15)}</button>
                      <button class="qb-chip" data-quick="more" aria-expanded="false" title="${escHTML(t_('blockPresets') || 'Presets')}" aria-label="${escHTML(t_('blockPresets') || 'Presets')}">${popupIcon('more', 15)}</button>
                    </div>
                `);
            }

            // Build preset options
            const resPresets = await gLocal(["blockPresets"]);
            const blockPresets = (resPresets.blockPresets || []).filter(p => p && p.id && p.name);

            const buildRule = (cfg) => {
                const c = cfg || {};
                return {
                    id: Math.random().toString(36).substring(2, 9),
                    domain: s,
                    category: getEffectiveCat(s).cat || "distraction",
                    redirectUrl: c.redirectUrl || null,
                    instantBlock: !!c.instantBlock,
                    timeLimitEnabled: !!c.timeLimitEnabled,
                    dailyLimitSecs: Number(c.dailyLimitSecs) || 0,
                    scheduleEnabled: !!c.scheduleEnabled,
                    schedules: c.schedules || [],
                    scheduleJitterMins: Number(c.scheduleJitterMins) || 0,
                    sessionLimitEnabled: !!c.sessionLimitEnabled,
                    sessionLimitSecs: Number(c.sessionLimitSecs) || 300,
                    sessionCooldownSecs: Number(c.sessionCooldownSecs) || 600,
                    cooldownEnabled: !!c.cooldownEnabled,
                    cooldownTimer: Number(c.cooldownTimer) || 10,
                    cooldownFrequency: c.cooldownFrequency || "everyVisit",
                    cooldownEscalate: !!c.cooldownEscalate,
                    hopGuardEnabled: !!c.hopGuardEnabled,
                    hopGuardVisits: Number(c.hopGuardVisits) || 5,
                    hopGuardWindowMins: Number(c.hopGuardWindowMins) || 10,
                    hopGuardBlockMins: Number(c.hopGuardBlockMins) || 10,
                    urlPaths: c.urlPaths || [],
                    expiresAt: Number(c.expiresAt) || 0,
                    activeDays: c.activeDays !== undefined ? c.activeDays : null
                };
            };

            const writeRule = async (cfg) => {
                if (!(await showCustomConfirm(t_('confirmBlock').replace('$domain$', s)))) return;
                const resAllow = await gLocal(["allowList"]);
                let allowList = resAllow.allowList || [];
                if (allowList.includes(s)) {
                    allowList = allowList.filter(item => item !== s);
                    await sLocal({ allowList });
                }
                let { blockRules = [] } = await gLocal(["blockRules"]);
                blockRules = blockRules.filter(r => r && String(r.domain || "").toLowerCase() !== s);
                blockRules.push(buildRule(cfg));
                await sLocal({ blockRules });
                await msg("TRIGGER_DNR_UPDATE");
                chrome.tabs.reload(e[0].id);
                window.close();
            };

            // 「只到今晚 23:00」「明天早上 8:00」这类临时屏蔽
            const atClock = (h, dayOffset) => {
                const d = new Date();
                d.setDate(d.getDate() + (dayOffset || 0));
                d.setHours(h, 0, 0, 0);
                return d.getTime();
            };
            const tonight23 = () => (Date.now() < atClock(23) ? atClock(23) : atClock(23, 1));

            const MENUS = {
                limit: [
                    { label: t_('quickLimit15') || '15 min/day', cfg: { timeLimitEnabled: true, dailyLimitSecs: 900 } },
                    { label: t_('quickLimit30') || '30 min/day', cfg: { timeLimitEnabled: true, dailyLimitSecs: 1800 } },
                    { label: t_('quickLimit60') || '60 min/day', cfg: { timeLimitEnabled: true, dailyLimitSecs: 3600 } },
                    { label: t_('quickSession') || '5 min then 10 min break', cfg: { sessionLimitEnabled: true, sessionLimitSecs: 300, sessionCooldownSecs: 600 } }
                ],
                schedule: [
                    { label: t_('quickScheduleNight') || 'Daily 22:00–23:59', cfg: { scheduleEnabled: true, schedules: [{ start: '22:00', end: '23:59' }], scheduleJitterMins: 10 } },
                    { label: t_('quickScheduleWork') || 'Weekdays 09:00–18:00', cfg: { scheduleEnabled: true, schedules: [{ start: '09:00', end: '18:00' }], activeDays: [1, 2, 3, 4, 5] } },
                    { label: t_('quickScheduleMorning') || 'Every morning 06:00–09:00', cfg: { scheduleEnabled: true, schedules: [{ start: '06:00', end: '09:00' }], scheduleJitterMins: 15 } }
                ],
                cooldown: [
                    { label: t_('quickCooldownVisit') || '10s wait · every visit (doubling)', cfg: { cooldownEnabled: true, cooldownTimer: 10, cooldownFrequency: 'everyVisit', cooldownEscalate: true } },
                    { label: t_('quickCooldown10min') || '15s wait · every 10 min', cfg: { cooldownEnabled: true, cooldownTimer: 15, cooldownFrequency: 'every10min' } },
                    { label: t_('quickCooldownDaily') || '20s wait · once a day', cfg: { cooldownEnabled: true, cooldownTimer: 20, cooldownFrequency: 'oncePerDay' } },
                    { label: t_('quickHopGuard') || 'Block after 5 visits in 10 min', cfg: { hopGuardEnabled: true, hopGuardVisits: 5, hopGuardWindowMins: 10, hopGuardBlockMins: 10 } }
                ],
                temp: [
                    { label: t_('quickTemp1h') || 'Block for 1 hour', cfg: { instantBlock: true, expiresAt: Date.now() + 3600000 } },
                    { label: t_('quickTempTonight') || 'Block until 23:00 tonight', cfg: { instantBlock: true, expiresAt: tonight23() } },
                    { label: t_('quickTempTomorrow') || 'Block until 08:00 tomorrow', cfg: { instantBlock: true, expiresAt: atClock(8, 1) } }
                ],
                more: [
                    { label: t_('defaultInstant') || 'Block always', cfg: { instantBlock: true } },
                    { label: t_('quickHomepage') || 'Blackhole the homepage feed', cfg: { instantBlock: true, urlPaths: ['/'] } }
                ].concat(blockPresets.map(p => ({ label: p.name, cfg: p.config || {} })))
            };

            const openMenu = (items) => {
                if (!dropdownMenu) return;
                if (!items) {
                    dropdownMenu.style.display = "none";
                    dropdownMenu.textContent = "";
                    document.querySelectorAll('.qb-chip[aria-expanded="true"]').forEach(c => c.setAttribute("aria-expanded", "false"));
                    return;
                }
                setSafeHTML(dropdownMenu, items.map((item, idx) => `
                    <button class="preset-dropdown-item" data-i="${idx}" style="width:100%; text-align:left; background:none; border:none; color:var(--tx); padding:8px 12px; font-size:13px; font-weight:600; cursor:pointer; display:block; transition: all 0.2s; border-radius:8px;">
                      ${escHTML(item.label)}
                    </button>
                `).join(""));
                dropdownMenu.style.display = "flex";
                dropdownMenu.querySelectorAll(".preset-dropdown-item").forEach(btn => {
                    btn.addEventListener("mouseenter", () => btn.style.background = "var(--bg3)");
                    btn.addEventListener("mouseleave", () => btn.style.background = "none");
                    btn.addEventListener("click", async (evt) => {
                        evt.stopPropagation();
                        const item = items[parseInt(btn.getAttribute("data-i"), 10)];
                        openMenu(null);
                        if (item) await writeRule(item.cfg);
                    });
                });
            };

            if (dropdownMenu) {
                dropdownMenu.addEventListener("click", (evt) => evt.stopPropagation());
            }

            const blockBtn = $("btn-popup-block");
            if (blockBtn) {
                // 主按钮 = 一键永久拦（仍留一次确认，避免手滑）
                blockBtn.addEventListener("click", (evt) => {
                    evt.stopPropagation();
                    writeRule({ instantBlock: true });
                });
            }

            document.querySelectorAll(".qb-chip").forEach(chip => {
                chip.addEventListener("click", (evt) => {
                    evt.stopPropagation();
                    const key = chip.getAttribute("data-quick");
                    const list = MENUS[key];
                    if (!list) return;
                    const isOpen = dropdownMenu && dropdownMenu.style.display === "flex" && dropdownMenu.getAttribute("data-quick") === key;
                    if (isOpen) { openMenu(null); return; }
                    if (dropdownMenu) {
                        dropdownMenu.setAttribute("data-quick", key);
                        // 菜单贴着被点的 chip 展开，而不是死钉在卡片 48px 处
                        const card = $("current-site-card");
                        if (card) {
                            const cr = card.getBoundingClientRect();
                            const br = chip.getBoundingClientRect();
                            dropdownMenu.style.top = Math.round(br.bottom - cr.top + 6) + "px";
                            dropdownMenu.style.right = Math.round(Math.max(12, cr.right - br.right)) + "px";
                        }
                        document.querySelectorAll('.qb-chip[aria-expanded="true"]').forEach(c => c.setAttribute("aria-expanded", "false"));
                        chip.setAttribute("aria-expanded", "true");
                    }
                    openMenu(list);
                });
            });

            document.addEventListener("click", () => {
                openMenu(null);
            });
        }

        document.querySelectorAll(".g-cb").forEach(t => {
            t.addEventListener("change", async t => {
                const turningOff = !t.target.checked;
                if (turningOff && !(await promptPinIfEnabled("lockTweaks"))) {
                    t.target.checked = true;
                    return;
                }
                let s = t.target.getAttribute("data-d"),
                    a = t.target.getAttribute("data-r"),
                    n = t.target.checked,
                    o = (await gLocal(["granularRules"])).granularRules || {};
                o[s] || (o[s] = {}), o[s][a] = n, await sLocal({
                    granularRules: o
                }), await msg("INJECT_GRANULAR_CSS", {
                    tabId: e[0].id,
                    ruleId: a,
                    enabled: n
                })
            })
        });
    } catch (e) {
        console.error("[FF checkCurrentTabForGranularRules]", e);
    }
}
function recalculateDayStats(entry) {
    if (entry && entry.sites) {
        Object.keys(entry).forEach(k => {
            if (k !== "sites" && k !== "timeline" && typeof entry[k] === "number") delete entry[k];
        });
        const cats = popupCats();
        cats.forEach(c => { entry[c] = 0; });
        Object.entries(entry.sites).forEach(([dom, secs]) => {
            const cat = getEffectiveCat(dom).cat;
            const key = cats.includes(cat) ? cat : "uncategorized";
            entry[key] = (entry[key] || 0) + secs;
        });
    }
}
async function loadViewData() {
    $("donut-sublbl") && ($("donut-sublbl").textContent = "total" === currentView ? t_("sublblAllTime") : t_("sublblToday"));
    
    // Load hiddenDefaultSites and siteCategories directly from storage
    const storageData = await gLocal(["siteCategories", "hiddenDefaultSites"]);
    siteCats = storageData.siteCategories || {};
    window.siteCats = siteCats;
    window.siteCategories = siteCats;
    hiddenDefaultSites = storageData.hiddenDefaultSites || [];
    window.hiddenDefaultSites = hiddenDefaultSites;
    var t = await msg("GET_AUTO_CATEGORIES");
    AUTO_CATEGORIES = t && t.autoCategories || {};
    var s = {},
        a = {};
    if ("today" === currentView) {
        $("today-widgets") && ($("today-widgets").style.display = "block");
        $("total-widgets") && ($("total-widgets").style.display = "none");
        var n = await msg("STATS_GET_DAY", {
            day: todayKey()
        });
        let rawData = n && n.data || {};
        recalculateDayStats(rawData);
        s = rawData, a = rawData.sites || {}
    } else {
        $("today-widgets") && ($("today-widgets").style.display = "none");
        $("total-widgets") && ($("total-widgets").style.display = "block");
        // FF v6.17: O(1) read of running totals instead of scanning every IDB day.
        var o = await msg("STATS_GET_ALLTIME_TOTALS");
        a = (o && o.allTimeTotals) || {};
        // Synthesize a category breakdown for the donut from the per-site totals.
        s = {};
        Object.entries(a).forEach(([dom, secs]) => {
            var c = getEffectiveCat(dom).cat;
            s[c] = (s[c] || 0) + secs;
        });
    }
    var i = computeTotals(s);
    renderDonut(s, i), renderDynamicList(a, i);
}



function popupCats() {
    if (typeof CAT_ORDER !== "undefined" && Array.isArray(CAT_ORDER)) return CAT_ORDER.slice();
    return ["productivity", "learning", "communication", "distraction"];
}

function computeTotals(e) {
    let total = 0;
    Object.keys(e || {}).forEach(k => {
        if (k === "sites") return;
        if (typeof e[k] === "number" && isFinite(e[k])) total += e[k];
    });
    return { total };
}

function renderDonut(e, t) {
    var s = $("donut-svg");
    if (s) {
        for (; s.children.length > 1;) s.removeChild(s.lastChild);
        var arc = 2 * Math.PI * 50,
            cats = popupCats(),
            totals = {};
        cats.forEach(c => { totals[c] = e[c] || 0; });
        // 历史里已删除的分类 / 没归类的时长合并成灰色「其他」，环图总时长不丢。
        var otherSecs = 0;
        Object.keys(e || {}).forEach(k => {
            if (k === "sites" || cats.includes(k)) return;
            if (typeof e[k] !== "number") return;
            otherSecs += e[k];
        });
        if (otherSecs > 0) totals.uncategorized = otherSecs;
        var visible = cats.filter(c => (totals[c] || 0) > 0);
        if ((totals.uncategorized || 0) > 0) visible.push("uncategorized");
        var offset = 0;
        visible.forEach(cat => {
            var ratio = (totals[cat] || 0) / (t.total || 1),
                len = t.total ? Math.max(ratio * arc, 3) : 0,
                circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            circle.setAttribute("cx", 65);
            circle.setAttribute("cy", 65);
            circle.setAttribute("r", 50);
            circle.setAttribute("fill", "none");
            circle.setAttribute("stroke", getCatColor(cat));
            circle.setAttribute("stroke-width", 16);
            circle.setAttribute("stroke-dasharray", len.toFixed(2) + " " + (arc - len + .5).toFixed(2));
            circle.setAttribute("stroke-dashoffset", (-offset).toFixed(2));
            s.appendChild(circle);
            offset += len;
        });
        $("donut-total") && ($("donut-total").textContent = fmt(t.total));
        var legend = $("donut-legend");
        if (legend) {
            legend.textContent = "";
            if (t.total) {
                visible.forEach(cat => {
                    var row = document.createElement("div");
                    row.className = "legend-row";

                    var dot = document.createElement("div");
                    dot.className = "leg-dot";
                    dot.style.background = getCatColor(cat);
                    dot.style.boxShadow = "none";

                    var info = document.createElement("div");
                    info.className = "leg-info";

                    var nameSpan = document.createElement("span");
                    nameSpan.className = "leg-name";
                    nameSpan.textContent = getCatLabel(cat);

                    var timeSpan = document.createElement("span");
                    timeSpan.className = "leg-time num";
                    timeSpan.textContent = fmt(totals[cat] || 0);

                    info.appendChild(nameSpan);
                    info.appendChild(timeSpan);
                    row.appendChild(dot);
                    row.appendChild(info);

                    row.addEventListener("mouseenter", function() {
                        var totalEl = $("donut-total");
                        var sublblEl = $("donut-sublbl");
                        if (totalEl) {
                            totalEl.textContent = fmt(totals[cat] || 0);
                            totalEl.style.color = getCatColor(cat);
                        }
                        if (sublblEl) {
                            sublblEl.textContent = getCatLabel(cat).toLowerCase();
                            sublblEl.style.color = getCatColor(cat);
                        }
                    });

                    row.addEventListener("mouseleave", function() {
                        var totalEl = $("donut-total");
                        var sublblEl = $("donut-sublbl");
                        if (totalEl) {
                            totalEl.textContent = fmt(t.total);
                            totalEl.style.color = "";
                        }
                        if (sublblEl) {
                            sublblEl.textContent = "total" === currentView ? t_("sublblAllTime") : t_("sublblToday");
                            sublblEl.style.color = "";
                        }
                    });

                    legend.appendChild(row);
                });
            } else {
                setSafeHTML(legend, '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:var(--tx3);gap:8px;"><span style="font-size:13px;font-weight:600">' + t_('noDataYet') + '</span></div>');
            }
        }
    }
}

function buildCatSelector(e, t, s) {
    const currentLbl = (typeof getCatLabel === "function" ? getCatLabel(t) : (CAT_LABELS?.[t] || t));
    let menuItems = "";
    popupCats().forEach(catKey => {
        const lbl = (typeof getCatLabel === "function" ? getCatLabel(catKey) : (CAT_LABELS?.[catKey] || catKey));
        const isSelected = catKey === t;
        const color = CAT_COLORS[catKey] || "#94A3B8";
        menuItems += `
          <button type="button" class="ff-dropdown-item${isSelected ? ' selected' : ''}" data-cat="${catKey}">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:8px; height:8px; border-radius:50%; background:${color}; flex-shrink:0;"></span>
            <span>${escHTML(lbl)}</span>
            ${isSelected ? FlowIcons.get("check", { size: 14, class: "ff-check-icon" }) : ''}
          </button>
        `;
    });

    return `
    <div class="ff-dropdown" data-domain="${escHTML(e)}">
      <button type="button" class="ff-dropdown-btn" style="background:transparent; color:${s}; border:1.5px solid ${s};">
        <span>${escHTML(currentLbl)}</span>
        ${FlowIcons.get("chevron-down", { size: 14, class: "ff-dropdown-arrow" })}
      </button>
      <div class="ff-dropdown-menu">
        ${menuItems}
      </div>
    </div>
    `;
}

function renderDynamicList(e, t) {
    var s = $("dynamic-list");
    if (s && (s.textContent = "", t.total)) {
        var a = Object.entries(e).sort((e, t) => t[1] - e[1]);
        var n = s._showAll || !1;
        var isToday = "today" === currentView;
        
        let htmlParts = [];
        htmlParts.push('<div class="list-hdr">' + (isToday ? t_("allSitesToday") : t_("allTimeSiteUsage")) + ' ' + t_('clickTagToEdit') + '</div>');
        
        (n ? a : a.slice(0, 10)).forEach(([e, t]) => {
            var a = getEffectiveCat(e).cat,
                n = CAT_COLORS[a] || "#94A3B8";
            htmlParts.push(`<div class="siterow"><span class="sitedom">${getFav(e)}${escHTML(e)}</span>${buildCatSelector(e, a, n)}<span class="sitetm num">${fmt(t)}</span></div>`);
        });
        
        if (a.length > 10 && !n) {
            // 超过 10 条只留「显示所有站点」，不再挂 GitHub 等外部入口。
            const showAllLbl = t_('showAllSites', [String(a.length)]);
            htmlParts.push(`
            <div id="show-all-wrap" style="display:flex;justify-content:center;padding:12px;">
              <button id="show-all-btn" class="bs bs-sm">${escHTML(showAllLbl)}</button>
            </div>
            `);

            setSafeHTML(s, htmlParts.join(""));

            setTimeout(() => {
                var btn = document.getElementById("show-all-btn");
                if (btn) btn.addEventListener("click", () => {
                    s._showAll = !0, loadViewData()
                });
            }, 0);
        } else {
            setSafeHTML(s, htmlParts.join(""));
        }
        
        // Attach click and toggle handlers to custom animated dropdowns
        s.querySelectorAll(".ff-dropdown").forEach(dropdownEl => {
            const btn = dropdownEl.querySelector(".ff-dropdown-btn");
            const domain = dropdownEl.getAttribute("data-domain");

            if (btn) {
                btn.addEventListener("click", (evt) => {
                    evt.stopPropagation();
                    const isOpen = dropdownEl.classList.contains("open");
                    document.querySelectorAll(".ff-dropdown.open").forEach(other => {
                        if (other !== dropdownEl) other.classList.remove("open");
                    });
                    dropdownEl.classList.toggle("open", !isOpen);
                });
            }

            dropdownEl.querySelectorAll(".ff-dropdown-item").forEach(itemBtn => {
                itemBtn.addEventListener("click", async (evt) => {
                    evt.stopPropagation();
                    const catVal = itemBtn.getAttribute("data-cat");
                    dropdownEl.classList.remove("open");
                    const cleanDom = sanitizeDomain(domain);
                    siteCats[domain] = catVal;
                    siteCats[cleanDom] = catVal;
                    if (cleanDom.startsWith("www.")) siteCats[cleanDom.replace(/^www\./, "")] = catVal;
                    else siteCats["www." + cleanDom] = catVal;
                    window.siteCats = siteCats;
                    window.siteCategories = siteCats;
                    
                    await sLocal({ siteCategories: siteCats });
                    await msg("CATEGORIZE_SITE", {
                        domain: cleanDom,
                        category: catVal
                    });
                    await loadViewData();
                });
            });
        });

        window._ffDropdownClickOutsideAdded = true;
    }
}

// Global capture phase click-outside listener
if (!window._ffGlobalDropdownClickOutsideAdded) {
    window.addEventListener("click", (evt) => {
        if (!evt.target.closest(".ff-dropdown")) {
            document.querySelectorAll(".ff-dropdown.open").forEach(d => d.classList.remove("open"));
        }
    }, true);
    window._ffGlobalDropdownClickOutsideAdded = true;
}
async function initPopup() {
    try {
        var syncCustom = await gSync(["customCategories"]);
        if (syncCustom && syncCustom.customCategories && typeof applyCustomCategories === "function") {
            applyCustomCategories(syncCustom.customCategories);
        }
    } catch (_) {}

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === "local" && changes.theme) {
            applyTheme();
        }
        if (areaName === "sync" && changes.customCategories) {
            if (typeof applyCustomCategories === "function") {
                applyCustomCategories(changes.customCategories.newValue);
            }
            if (typeof renderAll === "function") {
                renderAll();
            }
        }
    });

    if (typeof initI18n === "function") {
        await initI18n();
    }
    if (typeof translatePage === "function") {
        translatePage();
    }
    // CSP-compliant global fallback for broken favicon images
    document.addEventListener("error", function (e) {
        if (e.target && e.target.tagName === "IMG") {
            if (e.target.dataset.domain || e.target.id === "current-site-icon" || e.target.src.includes("icons.duckduckgo.com") || e.target.src.includes("google.com/s2/favicons")) {
                if (e.target.src !== window.FALLBACK_ICON) {
                    e.target.src = window.FALLBACK_ICON;
                }
            }
        }
    }, true);

    await Promise.all([loadViewData(), checkCurrentTabForGranularRules()]);

    // 点 logo 跳官网先关掉：上游官网是别人的，等自己的站点建好再接回来。

    // The Streak Badge Fix
    try {
        var t = await msg("STATS_GET_STREAK"),
            s = t && t.streak,
            a = $("streak-badge");
        if (a && s) {
            a.style.display = "inline-flex";
            if (s.currentStreak > 0) {
                a.textContent = "🔥 " + s.currentStreak + "d";
                a.style.background = "var(--amber-bg)";
                a.style.color = "var(--amber)";
                a.style.borderColor = "rgba(246,184,70,.3)";
            } else {
                a.textContent = "🧊 " + s.currentStreak + "d";
                a.style.background = "var(--bg4)";
                a.style.color = "var(--tx3)";
                a.style.borderColor = "var(--bd2)";
            }
        }
    } catch (e) { }

}

initPopup();
// FF v6.16: track interval so we can clear it when the popup closes — otherwise
// it fires one extra time after unload and triggers a dead message send.
const _popupRefreshInterval = setInterval(loadViewData, 6e4);
window.addEventListener("unload", () => {
    clearInterval(_popupRefreshInterval);
});

function showCustomConfirm(msgText, titleText = null) {
    return new Promise((resolve) => {
        const modal = $("block-confirm-modal");
        const desc = $("block-confirm-desc");
        const btnOk = $("block-confirm-ok");
        const btnCancel = $("block-confirm-cancel");
        if (!modal || !desc || !btnOk || !btnCancel) {
            resolve(confirm(msgText));
            return;
        }
        const titleEl = modal.querySelector("h3");
        if (titleEl) {
            titleEl.textContent = titleText || t_("confirmBlockTitle") || "Block website?";
        }
        desc.textContent = msgText;
        modal.style.display = "flex";
        
        const onOk = () => {
            cleanup();
            resolve(true);
        };
        const onCancel = () => {
            cleanup();
            resolve(false);
        };
        const cleanup = () => {
            modal.style.display = "none";
            btnOk.removeEventListener("click", onOk);
            btnCancel.removeEventListener("click", onCancel);
        };
        
        btnOk.addEventListener("click", onOk);
        btnCancel.addEventListener("click", onCancel);
    });
}


