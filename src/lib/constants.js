// FocusFlow shared constants — single source of truth for SW + dashboard + popup + blocked.
// Loaded via importScripts() in service worker and <script src> in pages, so everything
// is exposed on globalThis (which works in both contexts).

(function (root) {
  root.FF_CONSTANTS_VERSION = "6.4";

  root.sanitizeDomain = function (d) {
    if (!d) return "";
    return String(d).toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  };

  root.DEFAULT_CATS = ["productivity", "learning", "communication", "distraction", "uncategorized"];

  // 分类靠颜色区分：一组色相拉开、深浅主题都能读的柔和亮色。
  // 改动这里会同步到「网站分类」色块、选择器圆点、统计构成条与弹窗色板。
  root.DEFAULT_CAT_COLORS = {
    productivity: "#4C8DFF",
    learning: "#A78BFA",
    communication: "#2DD4BF",
    distraction: "#FB7185",
    uncategorized: "#94A3B8",
  };

  // 分类编辑弹窗里的预设色板（12 色，避免只有几个默认分类时颜色撞车）。
  root.CAT_COLOR_PRESETS = [
    "#4C8DFF", "#6366F1", "#A78BFA", "#D946EF",
    "#FB7185", "#F97316", "#F59E0B", "#34D399",
    "#2DD4BF", "#22D3EE", "#94A3B8", "#F43F5E",
  ];

  // 「未分类」不再是用户分类，只是内部兜底桶：没归类 / 已删除分类的时长都算
  // 到它，统计里统一显示成灰色「其他」。它不在 CAT_ORDER 里，也没有编辑入口。
  root.UNCATEGORIZED_CAT = "uncategorized";

  root.DEFAULT_CAT_LABELS = {
    productivity: "Productivity",
    learning: "Learning",
    distraction: "Distraction",
    communication: "Communication",
    uncategorized: "Other",
  };

  // 旧版用 emoji 区分分类；2026-10 起 UI 改成颜色标识，这组 emoji 只为兼容
  // 历史 customCategories 数据保留，界面不再显示。
  root.DEFAULT_CAT_EMOJI = {
    productivity: "💻",
    learning: "📚",
    distraction: "⚡",
    communication: "💬",
    uncategorized: "❓",
  };

  root.DEFAULT_CAT_ORDER = root.DEFAULT_CATS.filter((k) => k !== "uncategorized");
  root.CAT_COLORS = { ...root.DEFAULT_CAT_COLORS };
  root.CAT_LABELS = { ...root.DEFAULT_CAT_LABELS };
  root.CAT_EMOJI = { ...root.DEFAULT_CAT_EMOJI };
  root.CAT_ORDER = [...root.DEFAULT_CAT_ORDER];
  root.CAT_LABEL_OVERRIDES = {};

  root.rebuildCatMeta = function () {
    root.CAT_META = {};
    root.CAT_ORDER.forEach((k) => {
      root.CAT_META[k] = {
        label: root.CAT_LABELS[k] || k,
        color: root.CAT_COLORS[k] || "#94A3B8",
        emoji: root.CAT_EMOJI[k],
      };
    });
  };

  root.allCats = function () {
    return root.CAT_ORDER.slice();
  };

  root.applyCustomCategories = function (customMap) {
    // Reset to defaults first, then apply overrides + user-created categories.
    root.CAT_COLORS = { ...root.DEFAULT_CAT_COLORS };
    root.CAT_LABELS = { ...root.DEFAULT_CAT_LABELS };
    root.CAT_EMOJI = { ...root.DEFAULT_CAT_EMOJI };
    root.CAT_LABEL_OVERRIDES = {};
    const customKeys = [];
    const hiddenDefaults = new Set();

    if (customMap && typeof customMap === "object") {
      for (const [key, meta] of Object.entries(customMap)) {
        if (!key || key === "uncategorized" || key === "all" || key === "sites" || key === "timeline") continue;
        const metaObj = (meta && typeof meta === "object") ? meta : null;
        const isCustom = !root.DEFAULT_CATS.includes(key);
        if (isCustom) {
          if (!metaObj) continue;
          if (!customKeys.includes(key)) customKeys.push(key);
          if (!root.CAT_LABELS[key]) root.CAT_LABELS[key] = key;
          if (!root.CAT_COLORS[key]) root.CAT_COLORS[key] = "#94A3B8";
        } else if (metaObj && metaObj.hidden === true) {
          // 默认分类被删除：只记 hidden，名字 / 颜色下次恢复时回到默认。
          hiddenDefaults.add(key);
          continue;
        }
        if (metaObj) {
          if (metaObj.label && typeof metaObj.label === "string") {
            root.CAT_LABELS[key] = metaObj.label.trim() || key;
            root.CAT_LABEL_OVERRIDES[key] = true;
          }
          if (metaObj.emoji && typeof metaObj.emoji === "string") root.CAT_EMOJI[key] = metaObj.emoji.trim();
          if (metaObj.color && typeof metaObj.color === "string") root.CAT_COLORS[key] = metaObj.color.trim();
        }
      }
    }

    // 默认分类顺序不动，自定义分类排在默认分类后面；未分类只是内部兜底桶，不进列表。
    root.CAT_ORDER = root.DEFAULT_CATS
      .filter((k) => k !== "uncategorized" && !hiddenDefaults.has(k))
      .concat(customKeys);
    root.rebuildCatMeta();
  };

  root.getCatLabel = function (key) {
    // 用户显式改过分类名：优先用自定义名称，再走语言包。
    if (root.CAT_LABEL_OVERRIDES && root.CAT_LABEL_OVERRIDES[key] && root.CAT_LABELS && root.CAT_LABELS[key]) {
      return root.CAT_LABELS[key];
    }
    if (typeof t_ === "function") {
      var k = "cat" + key.charAt(0).toUpperCase() + key.slice(1);
      var tr = t_(k);
      if (tr && tr !== k) return tr;
    }
    if (root.CAT_LABELS && root.CAT_LABELS[key]) return root.CAT_LABELS[key];
    return key;
  };

  root.getCatEmoji = function (key) {
    if (root.CAT_EMOJI && root.CAT_EMOJI[key]) return root.CAT_EMOJI[key];
    return "🏷️";
  };

  root.getCatColor = function (key) {
    if (root.CAT_COLORS && root.CAT_COLORS[key]) return root.CAT_COLORS[key];
    return "#94A3B8";
  };

  root.hexToRgba = function (hex, alpha) {
    if (alpha === undefined) alpha = 1;
    if (!hex || typeof hex !== "string") return "rgba(85, 85, 85, " + alpha + ")";
    var c = hex.trim().replace("#", "");
    if (c.length === 3) c = c.split("").map(function(x) { return x + x; }).join("");
    if (c.length !== 6) return "rgba(85, 85, 85, " + alpha + ")";
    var num = parseInt(c, 16);
    return "rgba(" + ((num >> 16) & 255) + ", " + ((num >> 8) & 255) + ", " + (num & 255) + ", " + alpha + ")";
  };

  root.rebuildCatMeta();

  // Per-site "advanced tweak" definitions. Used by both the popup (current-site
  // toggles) and the dashboard (Advanced Site Tweaks panel).
  root.GRANULAR_SITES = {
    "youtube.com": [
      { id: "yt-shorts", label: "Hide Shorts" },
      { id: "yt-recom", label: "Hide Home Page Feed" },
      { id: "yt-related", label: "Hide Related Videos" },
      { id: "yt-comments", label: "Hide Comments" },
    ],
    "reddit.com": [
      { id: "rd-feed", label: "Hide Home Feed" },
      { id: "rd-comments", label: "Hide Comments" },
      { id: "rd-popular", label: "Hide Popular, News, Explore" },
      { id: "rd-recent-communities", label: "Hide Recent and Communities" },
    ],
    "instagram.com": [
      { id: "ig-reels", label: "Hide Reels link" },
      { id: "ig-home", label: "Hide Home Feed" },
      { id: "ig-explore", label: "Hide Explore link" },
      { id: "ig-suggested", label: "Hide Suggested for You" },
    ],
    "x.com": [
      { id: "x-timeline", label: "Hide For You / Following Timeline" },
      { id: "tw-trends", label: "Hide Trending" },
      { id: "x-whotofollow", label: "Hide Who to Follow" },
      { id: "x-promoted", label: "Hide Promoted Posts" },
    ],
    "linkedin.com": [
      { id: "li-feed", label: "Hide Home Feed" },
      { id: "li-news", label: "Hide LinkedIn News" },
      { id: "li-promoted", label: "Hide Promoted Posts" },
    ],
    "netflix.com": [
      { id: "nf-autoplay", label: "Disable Autoplay Previews" },
      { id: "nf-recom", label: "Hide Recommendations" },
      { id: "nf-billboard", label: "Hide Featured Billboard" },
    ],
    "bilibili.com": [
      { id: "bb-home", label: 'Hide Home Feed' },
      { id: "bb-related", label: 'Hide Related Videos' },
      { id: "bb-comments", label: 'Hide Comments' },
      { id: "bb-danmaku", label: 'Hide Danmaku & Input Bar' },
      { id: "bb-hotsearch", label: 'Hide Trending & Hot Searches' },
      { id: "bb-ads", label: 'Hide Ads & Promotions' },
      { id: "bb-channel", label: 'Hide Channel Bar' },
      { id: "bb-topnav", label: 'Hide Top Navigation' },
      { id: "bb-banner", label: 'Hide Header Banner' },
      { id: "bb-swap", label: 'Hide "Shuffle" Button' },
      { id: "bb-hdr-vip", label: 'Hide VIP Icon' },
      { id: "bb-hdr-message", label: 'Hide Message Icon' },
      { id: "bb-hdr-dynamic", label: 'Hide Dynamics Icon' },
      { id: "bb-hdr-fav", label: 'Hide Favourites Icon' },
      { id: "bb-hdr-history", label: 'Hide History / Watch Later' },
      { id: "bb-hdr-create", label: 'Hide Creator Center Icon' },
      { id: "bb-hdr-upload", label: 'Hide Upload Icon' },
      { id: "bb-hdr-search", label: 'Hide Search Bar' },
      { id: "bb-hdr-avatar", label: 'Hide Avatar' },
      { id: "bb-black", label: 'Pure Black Background' },
      { id: "bb-dyn-black", label: 'Dynamic Page: Pure Black Background' },
      { id: "bb-dyn-left", label: 'Dynamic Page: Hide Left Column & Community Center' },
      { id: "bb-dyn-oldver", label: 'Dynamic Page: Hide “Back to Old Version” Button' },
      { id: "bb-dyn-publish", label: 'Dynamic Page: Hide Publish Box' },
      { id: "bb-dyn-community", label: 'Dynamic Page: Hide Community Center Banner' },
      { id: "bb-dyn-wide", label: 'Dynamic Page: Center & Enlarge Feed' },
    ],
  };
  // Append "B&W mode" universally (was duplicated in popup.js + dashboard.js).
  Object.keys(root.GRANULAR_SITES).forEach((d) => {
    root.GRANULAR_SITES[d].push({ id: "bw-mode", label: "Black & White Mode" });
  });


  root.AUTO_CATEGORIES = {
    // Communication
    "zoom.us": "communication",
    "us06web.zoom.us": "communication",
    "threads.net": "communication",
    "messenger.com": "communication",
    "chat.google.com": "communication",
    "teams.microsoft.com": "communication",
    "linkedin.com": "communication",
    "in.linkedin.com": "communication",
    "slack.com": "communication",
    "discord.com": "communication",
    "t.me": "communication",
    "web.telegram.org": "communication",
    "whatsapp.com": "communication",
    "web.whatsapp.com": "communication",
    "mail.google.com": "communication",
    "talk.brave.com": "communication",
    "jmail.world": "communication",
    "outlook.com": "communication",

    // Distraction & Entertainment & Shopping
    "tiktok.com": "distraction",
    "pinterest.com": "distraction",
    "twitch.tv": "distraction",
    "kick.com": "distraction",
    "theuselessweb.com": "distraction",
    "netflix.com": "distraction",
    "reddit.com": "distraction",
    "instagram.com": "distraction",
    "wwwkk.instagram.com": "distraction",
    "facebook.com": "distraction",
    "youtube.com": "distraction",
    "open.spotify.com": "distraction",
    "spotify.com": "distraction",
    "soundcloud.com": "distraction",
    "moviesmod.at": "distraction",
    "moviesmod.blue": "distraction",
    "moviesmod.farm": "distraction",
    "moviesmod.pink": "distraction",
    "uhdmovies.ink": "distraction",
    "streamex.net": "distraction",
    "cardekho.com": "distraction",
    "carwale.com": "distraction",
    "bmw.in": "distraction",
    "configure.bmw.in": "distraction",
    "bmw-m.com": "distraction",
    "flipkart.com": "distraction",
    "meesho.com": "distraction",
    "uniqlo.com": "distraction",
    "thesouledstore.com": "distraction",
    "store.epicgames.com": "distraction",

    // Productivity & AI Tools
    "chatgpt.com": "productivity",
    "gemini.google.com": "productivity",
    "claude.ai": "productivity",
    "platform.claude.com": "productivity",
    "perplexity.ai": "productivity",
    "kimi.com": "productivity",
    "notion.so": "productivity",
    "notion.com": "productivity",
    "github.com": "productivity",
    "canva.com": "productivity",
    "mcp.canva.com": "productivity",
    "todoist.com": "productivity",
    "app.todoist.com": "productivity",
    "trello.com": "productivity",
    "linear.app": "productivity",
    "forestapp.cc": "productivity",
    "drive.google.com": "productivity",
    "docs.google.com": "productivity",
    "sheets.google.com": "productivity",
    "tasks.google.com": "productivity",
    "search.google.com": "productivity",
    "v0.app": "productivity",
    "lovable.dev": "productivity",
    "replit.com": "productivity",
    "stackblitz.com": "productivity",
    "vercel.com": "productivity",
    "figma.com": "productivity",
    "spline.design": "productivity",
    "wordcounter.net": "productivity",
    "markdownlivepreview.com": "productivity",
    "printfriendly.com": "productivity",
    "joplinapp.org": "productivity",

    // Learning & Education & Coding Docs
    "pw.live": "learning",
    "store.pw.live": "learning",
    "jeeplanner.in": "learning",
    "competishun.in": "learning",
    "khanacademy.org": "learning",
    "unacademy.com": "learning",
    "byjus.com": "learning",
    "wolframalpha.com": "learning",
    "quizlet.com": "learning",
    "vedantu.com": "learning",
    "coursera.org": "learning",
    "testbook.com": "learning",
    "studypool.com": "learning",
    "notebooklm.google": "learning",
    "notebooklm.google.com": "learning",
    "obsidian.md": "learning",
    "wikipedia.org": "learning",
    "en.wikipedia.org": "learning",
    "react.dev": "learning",
    "vite.dev": "learning",
    "wxt.dev": "learning",
    "tailwindcss.com": "learning",
    "nuxt.com": "learning",
    "ui.shadcn.com": "learning",
    "motion.dev": "learning",
    "udemy.com": "learning",
    "edx.org": "learning",
    "duolingo.com": "learning",
    "leetcode.com": "learning",
    "geeksforgeeks.org": "learning",
    "stackoverflow.com": "learning"
  };

  root.CSS_MAP = {
    "bw-mode": 'html { filter: grayscale(1) !important; }',
    "yt-shorts": 'ytd-reel-shelf-renderer, ytd-rich-section-renderer:has(a[href*="/shorts" i]), ytd-rich-item-renderer:has(a[href*="/shorts" i]), ytd-video-renderer:has(a[href*="/shorts" i]), ytd-grid-video-renderer:has(a[href*="/shorts" i]), ytd-reel-item-renderer, ytd-shorts, ytd-reel-video-renderer, yt-tab-shape[tab-title="Shorts" i], yt-tab-group-shape a[href*="/shorts" i], yt-navigation-item-view-model:has(a[href*="/shorts" i]), a[title="Shorts" i], a[title^="Shorts" i], grid-shelf-view-model, ytd-rich-shelf-renderer[is-shorts], #shorts-container, ytd-shelf-renderer:has(a[href*="/shorts" i]) { display: none !important; }',
    "yt-recom": 'ytd-browse[page-subtype="home"] { display: none !important; }',
    "yt-related": 'ytd-watch-next-secondary-results-renderer { display: none !important; }',
    "yt-comments": "#comments { display: none !important; }",
    "rd-feed": "shreddit-feed { display: none !important; }",
    "rd-comments": 'shreddit-comment-tree, [id^="comment-tree"], faceplate-batch shreddit-comment, .commentarea { display: none !important; }',
    "rd-popular": '#popular-posts, #explore-communities, #news-posts, #news-communities, left-nav-top-section > *:nth-child(2), left-nav-top-section > *:nth-child(3), left-nav-top-section > *:nth-child(4), [noun="popular"], [noun="news"], [noun="explore"], a[href*="/r/popular"], a[href*="/r/news"], a[href*="/explore"] { display: none !important; }',
    "rd-recent-communities": 'reddit-recent-pages, #communities_section { display: none !important; }',
    "ig-reels": 'a[href="/reels/"], a[href^="/reels"] { display: none !important; }',
    "ig-home": 'a[href="/"][role="link"] { display: none !important; }',
    "ig-explore": 'a[href="/explore/"], a[href^="/explore"] { display: none !important; }',
    "ig-suggested": 'aside section:has(h4), aside h4, [aria-label="Suggestions for you" i], div:has(> h4):has(a[role="link"][href^="/"]) { display: none !important; }',
    "tw-trends": '[aria-label="Timeline: Trending now"], [data-testid="trend"] { display: none !important; }',
    "x-timeline": '[aria-label^="Timeline: Your Home Timeline" i], [aria-label^="Timeline: For you" i], [aria-label^="Timeline: Following" i], [data-testid="primaryColumn"] section[aria-labelledby] { display: none !important; }',
    "x-whotofollow": '[aria-label="Who to follow"], aside [aria-label*="Who to follow" i], aside [data-testid="UserCell"] { display: none !important; }',
    "x-promoted": 'article:has([data-testid="promotedIndicator"]), [data-testid="placementTracking"] { display: none !important; }',
    "li-feed": 'main[aria-label*="Main Feed" i], .scaffold-finite-scroll, .feed-shared-update-v2, div[data-finite-scroll-hotkey-context="FEED"] { display: none !important; }',
    "li-news": 'aside.news-module, .news-module, section:has(> h2[id*="news" i]), aside [aria-label*="LinkedIn News" i] { display: none !important; }',
    "li-promoted": '.update-components-promo, div:has(> .update-components-promo), .feed-shared-update-v2:has([aria-label*="Promoted" i]) { display: none !important; }',
    "nf-autoplay": 'video[autoplay], .billboard-row video, .previewModal--container video { display: none !important; } .billboard-row .nfp, .previewModal--container { pointer-events: none !important; }',
    "nf-recom": '.lolomoRow, .rowContainer, [data-list-context="similars"], [data-list-context="moreLikeThis"] { display: none !important; }',
    "nf-billboard": '.billboard-row, .volatile-billboard-animations-container { display: none !important; }',
    "bb-home": '.recommended-container_floor-aside .container, .recommended-swipe, .bili-feed4 .feed-card, .bili-feed4 .bili-feed-card, .bili-feed4 .bili-video-card, .bili-feed4 .floor-single-card, #i_cecream > main.bili-layout > section.bili-grid { display: none !important; }',
    "bb-related": '.recommend-list-v1, .recommend-list-v1 .rec-list, .recommend-list-v1 .rec-footer, #reco_list, .rec-list, .rec-footer, .next-play, .video-page-special-card-small, .video-page-game-card-small, .video-page-card-small { display: none !important; }',
    "bb-comments": 'bili-comments, #comment, .comment-m, .bb-comment, .forw-area, .comment-bilibili-fold, #app .bili-comments-header-renderer.reply-notice { display: none !important; }',
    "bb-danmaku": '.bpx-player-dm-wrap, .bpx-player-dm-container, .bpx-player-row-dm-wrap, .bpx-player-cmd-dm-wrap, .bpx-player-sending-area, .bpx-player-sending-bar, .bpx-player-video-inputbar, .bpx-player-dm-input, .bpx-player-dm-hint, .bpx-player-dm-btn-send, .bilibili-player-video-danmaku, .bilibili-player-video-danmaku-root { display: none !important; } #danmukuBox { visibility: hidden !important; height: 0 !important; margin-bottom: 0 !important; }',
    "bb-hotsearch": '.bili-dyn-topic-box, .topic-panel, .trending, .search-suggestions, .suggest-wrap, .trending-item, .trendings-col, .trendings-rank, .hot-search-bar, .search-trend-bar, .trendings-bar, .hot-searches, [data-module="hotSearchBar"], .bili-dyn-search-trendings, .search-sticky-header, .activity-game-list { display: none !important; }',
    "bb-ads": ':is(.feed-card, .bili-video-card, .bili-feed-card):has(.bili-video-card__info--ad, [href*="cm.bilibili.com"], .bili-video-card__info--creative-ad, .bili-video-card__info--ad-creative), [data-loc-id], .ad-report, #slide_ad, #banner_ad, .video-card-ad-small, .video-card-ad-small-inner, .slide-ad-exp, .strip-ad, .strip-ad-inner, .pop-live-small-mode, #right-bottom-banner, .right-bottom-banner, .bili-cmtime.bili-show, .bili-video-card__info--ad, .bili-video-card__info--creative-ad, .bili-video-card__info--ad-creative, .palette-button-wrap .adcard-content, .adcard, .bili-live-card, .extension-tips, .adblock-tips, .desktop-download-tip, #b_app_link, #fixed_app_download { display: none !important; }',
    "bb-channel": '.bili-header__channel, #i_cecream .header-channel, #app .header-channel, .bili-header__channel [href^="/c/"], .bili-header__channel [href*="bilibili.com/c/"] { display: none !important; }',
    "bb-topnav": '.bili-header .left-entry, .bili-header__bar .left-entry, .bili-header .left-entry-main .left-entry__item, .bili-header .left-entry-main .left-entry__item-trigger, .download-entry, .download-client-trigger, .left-entry a[href*="bilibili.com/anime"], .left-entry a[href*="live.bilibili.com"], .left-entry a[href*="game.bilibili.com"], .left-entry a[href*="show.bilibili.com"], .left-entry a[href*="manga.bilibili.com"], .left-entry a[href*="bilibili.com/match/home"], .left-entry a[href*="app.bilibili.com"] { visibility: hidden !important; }',
    "bb-banner": '.bili-header__banner { display: none !important; } body:has(.bili-header__banner) .bili-header { min-height: 0 !important; } body:has(.bili-header__banner) #biliMainHeader { min-height: unset !important; }',
    "bb-swap": '.roll-btn, .flexible-roll-btn, .feed-roll-btn, .palette-button-wrap .flexible-roll-btn, .roll-btn .btn-text { display: none !important; }',
    "bb-hdr-vip": '.vip-wrap, .vip-entry, .right-entry a[href*="account.bilibili.com/big"], .right-entry [title*="大会员"], .right-entry [aria-label*="大会员"] { visibility: hidden !important; }',
    "bb-hdr-message": '.right-entry .message-entry, .right-entry--message, .right-entry a[href*="message.bilibili.com"], .right-entry [title*="消息"] { visibility: hidden !important; }',
    "bb-hdr-dynamic": '.right-entry .dynamic-entry, .right-entry-item--dynamic, .right-entry a[href*="t.bilibili.com"], .right-entry [title="动态"] { visibility: hidden !important; }',
    "bb-hdr-fav": '.right-entry .favorite-entry, .right-entry-item--fav, .right-entry a[href$="/favlist"], .right-entry [title="收藏"] { visibility: hidden !important; }',
    "bb-hdr-history": '.right-entry .history-entry, .right-entry-item--history, .right-entry a[href*="/history"], .right-entry [title*="历史"] { visibility: hidden !important; } .watchlater-pip-button, .palette-button-wrap .watchlater-pip-button, .favorite-panel-popover .tab-item:nth-child(2), .vp-container .tabs-panel .tab-item:nth-child(2) { display: none !important; }',
    "bb-hdr-create": '.right-entry a[href*="member.bilibili.com/platform/home"], .right-entry [title*="创作中心"], .right-entry-item--create, .right-entry .create-entry { visibility: hidden !important; }',
    "bb-hdr-upload": '.header-upload-entry, .right-entry-item--upload, .upload-entry, .right-entry a[href*="member.bilibili.com/platform/upload"], .right-entry [title*="投稿"] { visibility: hidden !important; }',
    "bb-hdr-search": '.center-search-container, .center-search__bar, #nav-searchform, #internationalHeader #nav_searchform, #internationalHeader .nav-search-box { visibility: hidden !important; }',
    "bb-hdr-avatar": '.header-avatar-wrap, #right-part .user-panel { visibility: hidden !important; }',
    "bb-dyn-publish": '.bili-dyn-publishing { display: none !important; } .bili-dyn-home--member main section:nth-child(1) { margin-bottom: 0 !important; }',
    "bb-dyn-community": '.bili-dyn-banner { display: none !important; }',
    "bb-dyn-wide": '.bili-dyn-home--member { justify-content: center !important; } .bili-dyn-home--member > main { width: max(720px, 56vw) !important; max-width: 1040px !important; } #app:has(.bili-dyn-home--member) { min-width: fit-content !important; } .bili-dyn-home--member > aside.left, .bili-dyn-home--member > aside.right { flex: 0 0 0 !important; width: 0 !important; min-width: 0 !important; padding: 0 !important; margin: 0 !important; overflow: hidden !important; }',
    "bb-dyn-black": 'html.bili_dark, html.dark, html.bili_dark body, html.dark body { background-color: #000 !important; } html.bili_dark :is(#app:has(.bili-dyn-home--member), #app:has(.bili-dyn-home--member) > div, .bili-dyn-home--member, .bili-dyn-home--member > aside.left, .bili-dyn-home--member > main, .bili-dyn-home--member > aside.right, .bili-dyn-home--member section, .bili-dyn-home--member article, .bili-dyn-home--member [class*="dyn-"], .bili-dyn-sidebar, .bili-dyn-item, .bili-dyn-list, .bili-dyn-list__item), html.dark :is(#app:has(.bili-dyn-home--member), #app:has(.bili-dyn-home--member) > div, .bili-dyn-home--member, .bili-dyn-home--member > aside.left, .bili-dyn-home--member > main, .bili-dyn-home--member > aside.right, .bili-dyn-home--member section, .bili-dyn-home--member article, .bili-dyn-home--member [class*="dyn-"], .bili-dyn-sidebar, .bili-dyn-item, .bili-dyn-list, .bili-dyn-list__item) { background-color: #000 !important; } html.bili_dark :is(#app:has(.bili-dyn-home--member), #app:has(.bili-dyn-home--member) > div, .bili-dyn-home--member, .bili-dyn-home--member > aside.left, .bili-dyn-home--member > main, .bili-dyn-home--member > aside.right, .bili-dyn-sidebar), html.dark :is(#app:has(.bili-dyn-home--member), #app:has(.bili-dyn-home--member) > div, .bili-dyn-home--member, .bili-dyn-home--member > aside.left, .bili-dyn-home--member > main, .bili-dyn-home--member > aside.right, .bili-dyn-sidebar) { background-image: none !important; }',
    "bb-dyn-left": '.bili-dyn-home--member aside.left { display: none !important; } .bili-dyn-home--member:has(aside.left) { justify-content: center !important; } #app:has(.bili-dyn-home--member) { min-width: fit-content !important; }',
    "bb-dyn-oldver": '.bili-dyn-sidebar .bili-dyn-sidebar__btn:first-child { visibility: hidden !important; }',
    "bb-black": 'html.bili_dark, html.bili_dark body, html.bili_dark #app, html.bili_dark #i_cecream, html.bili_dark .bili-header, html.bili_dark .bili-header__bar, html.bili_dark .bili-header__channel, html.bili_dark .bili-feed4, html.bili_dark main, html.bili_dark .bili-layout, html.bili_dark .recommended-container_floor-aside, html.bili_dark .video-container-v1, html.bili_dark .right-container, html.bili_dark .bili-video-card, html.bili_dark .bili-feed-card, html.bili_dark .feed-card, html.bili_dark .bili-dyn-list, html.bili_dark .bili-header__banner, html.dark, html.dark body, html.dark #app, html.dark #i_cecream, html.dark .bili-header, html.dark .bili-header__bar, html.dark .bili-header__channel, html.dark .bili-feed4, html.dark main, html.dark .bili-layout, html.dark .recommended-container_floor-aside, html.dark .video-container-v1, html.dark .right-container, html.dark .bili-video-card, html.dark .bili-feed-card, html.dark .feed-card, html.dark .bili-dyn-list, html.dark .bili-header__banner { background-color: #000 !important; }',
  };

  root.FALLBACK_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'%3E%3C/circle%3E%3Cline x1='2' y1='12' x2='22' y2='12'%3E%3C/line%3E%3Cpath d='M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1 4-10z'%3E%3C/path%3E%3C/svg%3E";

  root.COOLDOWN_FREQS = ["everyVisit", "every10min", "oncePerDay"];

  root.QUOTES = [
    '"Future you is watching. Make them proud."',
    '"Discipline is choosing between what you want now and what you want most."',
    '"Deep work beats busy work."',
    '"Small steps every day build big results."',
    '"You don\'t need more time. You need more focus."',
    '"What you do today matters more than you think."',
    '"The obstacle is the way."',
    '"Suffer the pain of discipline or suffer the pain of regret."',
    '"Your focus determines your reality."',
    '"Be so good they cannot ignore you."',
    '"Discipline equals freedom."'
  ];
  root.getEffectiveCat = function (domainStr, customCats, hiddenSites) {
    const cats = customCats || root.siteCategories || root.siteCats || (typeof siteCategories !== "undefined" ? siteCategories : (typeof siteCats !== "undefined" ? siteCats : {}));
    const hidden = hiddenSites || root.hiddenDefaultSites || (typeof hiddenDefaultSites !== "undefined" ? hiddenDefaultSites : []);
    const auto = root.AUTO_CATEGORIES || {};
    // 已删除 / 未注册的分类统一落到内部兜底桶，UI 上显示成「其他」。
    const finish = (cat, isAuto) => {
      const key = (typeof cat === "string" && cat) ? cat : "uncategorized";
      if (key !== "uncategorized" && root.CAT_ORDER.indexOf(key) < 0) {
        return { cat: "uncategorized", auto: false };
      }
      return { cat: key, auto: !!isAuto };
    };

    if (!domainStr) return { cat: "uncategorized", auto: false };
    const cleanDom = domainStr.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];

    // 1. Prioritize clean/apex domain custom category overrides
    if (cats[cleanDom]) return finish(cats[cleanDom], false);
    if (cats[domainStr]) return finish(cats[domainStr], false);

    const parts = cleanDom.split(".");
    for (let i = 1; i < parts.length - 1; i++) {
        const sub = parts.slice(i).join(".");
        if (cats[sub]) return finish(cats[sub], false);
    }

    if (hidden.includes(cleanDom) || hidden.includes(domainStr)) return { cat: "uncategorized", auto: false };
    for (let i = 1; i < parts.length - 1; i++) {
        const sub = parts.slice(i).join(".");
        if (hidden.includes(sub)) return { cat: "uncategorized", auto: false };
    }

    // 2. Built-in dictionary fallbacks
    if (auto[cleanDom]) return finish(auto[cleanDom], true);
    if (auto[domainStr]) return finish(auto[domainStr], true);
    const subAuto = parts.length > 2 ? parts.slice(1).join(".") : cleanDom;
    if (auto[subAuto]) return finish(auto[subAuto], true);

    return { cat: "uncategorized", auto: false };
  };

  // ── 域名匹配（规则引擎共用） ──────────────────────────────────────
  // 不含 * 的模式按「该域名及其所有子域」匹配：baidu.com 命中 baike.baidu.com。
  // 含 * 的模式按通配匹配整个主机名，* 匹配任意字符（含点，不跨斜杠）：
  //   *.*        → 任何带点的域名（localhost 不中，127.0.0.1 中）
  //   *porn*     → 主机名里含 porn
  //   *.baidu.com → a.b.baidu.com 中，baidu.com 不中（* 需要吃掉点前面的部分）
  root.domainMatches = function (pattern, host) {
    if (!pattern || !host) return false;
    const p = String(pattern).toLowerCase().trim();
    const h = String(host).toLowerCase().trim();
    if (!p || !h) return false;
    if (p.indexOf("*") === -1) return h === p || h.endsWith("." + p);
    return root.domainGlobToRegExp(p).test(h);
  };

  root.domainGlobToRegExp = function (pattern) {
    const body = String(pattern).toLowerCase().trim()
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, "[^/?#]*");
    return new RegExp("^" + body + "$");
  };

  // 从候选模式里挑最具体的一个：精确 > 最长后缀 > 最长通配
  root.findMatchingPattern = function (host, patterns) {
    if (!host || !patterns) return null;
    const h = String(host).toLowerCase().trim();
    let exact = null, suffix = null, glob = null;
    for (const raw of patterns) {
      if (!raw) continue;
      const p = String(raw).toLowerCase().trim();
      if (!p) continue;
      if (p === h) { exact = p; continue; }
      if (p.indexOf("*") === -1) {
        if (h.endsWith("." + p) && (!suffix || p.length > suffix.length)) suffix = p;
        continue;
      }
      if (root.domainMatches(p, h) && (!glob || p.length > glob.length)) glob = p;
    }
    return exact || suffix || glob;
  };

  // DNR 条件：普通域名用 urlFilter（||domain 覆盖子域），含通配的模式用 regexFilter
  // —— Chrome 的 urlFilter 对 `*.*` 这类模式的语义不可靠，regexFilter 才可控。
  root.domainToDnrCondition = function (pattern, extra) {
    const p = String(pattern || "").toLowerCase().trim();
    if (!p) return null; // 空模式会生成非法的 urlFilter，直接丢弃
    const cond = Object.assign({ resourceTypes: ["main_frame"] }, extra || {});
    if (p.indexOf("*") === -1) {
      cond.urlFilter = "||" + p;
      return cond;
    }
    cond.regexFilter = root.domainGlobToDnrRegex(p);
    cond.isUrlFilterCaseSensitive = false;
    return cond;
  };

  // 只匹配 http(s) URL 的 host 部分（DNR regexFilter 用 RE2 语法）
  root.domainGlobToDnrRegex = function (pattern) {
    const body = String(pattern).toLowerCase().trim()
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, "[^/?#]*");
    return "^https?://" + body + "(?::[0-9]+)?(?:[/?#]|$)";
  };

  // ── 规则增强（路径 / 时段抖动 / 类别展开） ──────────────────────────────
  // SW、内容脚本、仪表盘预览共用这一套，别在别处再写一遍。

  // urlPaths：纯字面量子串（刻意不支持正则，正则写坏会连累整批 DNR 规则），
  // 小写后比对整条 URL。空数组 = 不限路径。
  root.normalizeUrlPaths = function (input) {
    const out = [];
    const push = (v) => {
      let s = String(v == null ? "" : v).trim().toLowerCase();
      if (!s) return;
      if (s.startsWith("http")) return;              // 整条 URL 不该塞进这里
      if (!s.startsWith("/")) s = "/" + s;
      if (!out.includes(s)) out.push(s);
    };
    if (Array.isArray(input)) input.forEach(push);
    else if (typeof input === "string") input.split(/[\s,;]+/).forEach(push);
    return out;
  };

  // 无路径限制时一律返回 true（调用方只关心「这条规则现在算不算数」）。
  root.urlPathMatches = function (paths, url) {
    const list = root.normalizeUrlPaths(paths);
    if (!list.length) return true;
    const u = String(url || "").toLowerCase();
    if (!u) return true;
    return list.some((p) => {
      // "/" 单独判：子串匹配下任何 http URL 都含 "/"，写 "/" 会退化成整站拦截，
      // 而写 "/" 的人要的是「只拦首页 / 推荐流」。这里只看 pathname 是不是根路径。
      if (p === "/") {
        const rest = u.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/, "");
        return rest === "" || rest === "/" || rest.startsWith("/?") || rest.startsWith("/#");
      }
      return u.indexOf(p) !== -1;
    });
  };

  // 时段抖动：同一天、同一规则得到同一个偏移（分钟，落在 [-j, +j]），
  // 所以 DNR 静态规则与 JS 判定在同一天里完全一致；跨天自动换一个漂移值。
  // 目的：让人没法卡着 22:30 这个整点蹲守。
  root.dayJitterOffset = function (seed, jitterMins, now) {
    const j = Math.max(0, Math.min(120, Number(jitterMins) || 0));
    if (!j) return 0;
    const d = now instanceof Date ? now : new Date();
    const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    const s = String(seed || "") + "|" + dayKey;
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % (j * 2 + 1)) - j;
  };

  // 与 SW 里的 inSchedule 同一语义（r <= u 判断，跨零点走或），只是先把两个
  // 边界一起平移 jitter 分钟。jitterMins 为 0 时结果与 inSchedule 完全一致。
  root.inScheduleJittered = function (startStr, endStr, jitterMins, seed, now) {
    if (!startStr || !endStr) return false;
    const d = now instanceof Date ? now : new Date();
    const s = d.getHours() * 60 + d.getMinutes();
    const [o, i] = String(startStr).split(":").map(Number);
    const [n, c] = String(endStr).split(":").map(Number);
    const off = root.dayJitterOffset(seed, jitterMins, d);
    const norm = (x) => ((x % 1440) + 1440) % 1440;
    const r = norm(o * 60 + i + off);
    const u = norm(n * 60 + c + off);
    return r <= u ? s >= r && s < u : s >= r || s < u;
  };

  // 类别级规则：把「某分类下的全部域名」展开出来（内置词典 + 用户分类，去掉被
  // hiddenDefaultSites 藏起来的条目）。返回去重后的域名数组。
  root.domainsForCategory = function (cat, siteCategories, hiddenDefaultSites) {
    if (!cat) return [];
    const out = new Set();
    const auto = root.AUTO_CATEGORIES || {};
    const want = String(cat).toLowerCase();
    Object.keys(auto).forEach((d) => {
      if (root.getEffectiveCat(d, siteCategories, hiddenDefaultSites).cat === want) out.add(d);
    });
    Object.keys(siteCategories || {}).forEach((d) => {
      if (String(siteCategories[d]).toLowerCase() === want) out.add(root.sanitizeDomain(d));
    });
    out.delete("");
    return Array.from(out);
  };

  // 无痕追踪模式：只有 settings.trackIncognito === true 才把无痕窗口的用时并入统计。
  // 普通窗口不受影响；无痕窗口只在用户到 chrome://extensions 打开「允许在无痕模式运行」
  // 之后才会注入内容脚本。内容脚本里有一份等价的 `_sync.trackIncognito !== true` 判断
  // （content script 不能 importScripts），改语义时两处一起改。
  root.isIncognitoTrackingEnabled = function (settings) {
    return !!(settings && settings.trackIncognito === true);
  };

  // DNR 条件：在 domainToDnrCondition 之上支持单条路径（SW 对每条路径生成一条规则）。
  // 普通域名走 urlFilter（||domain*<path>*），通配域名走 regexFilter。
  root.ruleToDnrCondition = function (domainPattern, urlPath, extra) {
    const p = String(domainPattern || "").toLowerCase().trim();
    if (!p) return null;
    const path = String(urlPath || "").toLowerCase().trim();
    if (!path) return root.domainToDnrCondition(p, extra);
    const base = Object.assign({ resourceTypes: ["main_frame"] }, extra || {});
    // "/" = 只拦根路径。子串式 urlFilter 表达不出来（||dom*/* 会整站命中），
    // 换成锚定 pathname 的 regexFilter，语义跟 urlPathMatches 的 "/" 分支对齐。
    if (path === "/") {
      const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      const host = p.indexOf("*") === -1
        ? "(?:[^/?#]*\\.)?" + esc(p)
        : esc(p).replace(/\*/g, "[^/?#]*");
      base.regexFilter = "^https?://" + host + "(?::[0-9]+)?(?:/(?:[?#]|$)|$)";
      base.isUrlFilterCaseSensitive = false;
      return base;
    }
    if (p.indexOf("*") === -1) {
      base.urlFilter = "||" + p + "*" + path + "*";
      return base;
    }
    const glob = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/?#]*");
    const esc = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    base.regexFilter = "^https?://" + glob + "(?::[0-9]+)?.*" + esc;
    base.isUrlFilterCaseSensitive = false;
    return base;
  };
})(typeof self !== "undefined" ? self : this);
