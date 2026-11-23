#!/usr/bin/env node
/**
 * tools/check-contract.js — 把 CLAUDE.md 的硬约束变成可执行检查。
 *
 * 用法：node tools/check-contract.js
 * 退出码：0 全部通过；1 有违约。
 *
 * 这里只放「能静态判定」的规则；需要跑浏览器 / 真实交互的留给 UI 冒烟。
 * 新增契约时优先在这里加一条检查，而不是只在文档里写一句。
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const LOCALES = ["en", "zh_CN", "zh_HK", "zh_TW", "de", "es", "fr", "ja", "ko", "pt_BR", "ru"];
const IGNORED_DIRS = new Set(["node_modules", "dist", "release", "generated", "backup", ".git"]);

let failures = 0;
let passes = 0;
const details = [];

function ok(name, extra) {
  passes++;
  details.push("  \u2705 " + name + (extra ? "  " + extra : ""));
}
function fail(name, extra) {
  failures++;
  details.push("  \u274c " + name + (extra ? "  " + extra : ""));
}
function check(name, fn) {
  try {
    const msg = fn();
    if (msg === false) fail(name);
    else ok(name, typeof msg === "string" ? msg : "");
  } catch (err) {
    fail(name, String(err && err.message ? err.message : err));
  }
}
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}
function lines(rel) {
  return read(rel).split(/\r?\n/).length;
}
function walk(dir, out) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (/\.(js|json|html|css|md)$/.test(entry.name)) out.push(rel);
  }
  return out;
}
function sourceFiles() {
  const files = [];
  walk("src", files);
  walk("tools", files);
  walk("docs", files);
  return files;
}
function json(rel) {
  return JSON.parse(read(rel));
}
function etKeys() {
  const keys = new Set();
  const files = [];
  walk("src/dashboard", files);
  walk("src/blocked", files);
  walk("src/popup", files);
  for (const file of files) {
    if (!/\.(js|mjs|html)$/.test(file)) continue;
    const text = read(file);
    const re = /\b(?:[Ee][Tt]|E)\(\s*["']([A-Za-z0-9_]+)["']/g;
    let m;
    while ((m = re.exec(text))) keys.add(m[1]);
    // 错误码映射表：{ code: ["engineXxx", "中文兜底"] }
    const errMap = /\[\s*["']((?:engine)[A-Za-z0-9_]+)["']\s*,/g;
    while ((m = errMap.exec(text))) keys.add(m[1]);
  }
  return [...keys].sort();
}

function main() {
  const allFiles = sourceFiles();
  const textOf = {};
  for (const f of allFiles) textOf[f] = read(f);

  console.log("\nFlow 契约检查\n==============");

  check("关键文件存在", () => {
    const required = [
      "docs/rule-engine-contract.md",
      "docs/rule-engine-host-protocol.md",
      "src/lib/rule-model.js",
      "src/lib/rule-time.js",
      "src/lib/engine-runtime.js",
      "src/lib/quick-rule.js",
      "src/dashboard/modules/engine-rules-ui.js",
    ];
    const missing = required.filter((f) => !exists(f));
    if (missing.length) throw new Error("缺少 " + missing.join(", "));
    return required.length + " 个";
  });

  check("dashboard.js 不再是大杂烩（≤4500 行）", () => {
    const n = lines("src/dashboard/dashboard.js");
    if (n > 4500) throw new Error("实际 " + n + " 行");
    return n + " 行";
  });

  check("主规则 UI 静态声明、无运行时注入", () => {
    if (!read("src/dashboard/index.html").includes('id="engine-rules-card"')) {
      throw new Error("index.html 缺少 #engine-rules-card");
    }
    if (read("src/dashboard/dashboard.js").includes("createEngineRulesMount")) {
      throw new Error("dashboard.js 仍有 createEngineRulesMount");
    }
    const html = read("src/dashboard/index.html");
    const dash = read("src/dashboard/dashboard.js");
    if (!html.includes("modules/engine-rules-ui.js") && !/from\s+["'][^"']*engine-rules-ui\.js["']/.test(dash)) {
      throw new Error("engine-rules-ui.js 未被加载");
    }
    return "ok";
  });

  check("不存在 DNR 拦截 / 第二套引擎", () => {
    const hits = [];
    for (const f of allFiles) {
      if (!f.startsWith("src" + path.sep) && !f.startsWith("src/")) continue;
      if (/declarativeNetRequest/.test(textOf[f])) hits.push(f);
    }
    if (hits.length) throw new Error("仍引用 declarativeNetRequest: " + hits.join(", "));
    for (const f of allFiles) {
      if (f === path.join("tools", "check-contract.js")) continue;
      if (/updateDNRRulesInternal|expandCategoryRules/.test(textOf[f])) {
        throw new Error("仍有旧 DNR 函数: " + f);
      }
    }
    return "0 引用";
  });

  check("没有旧规则字段写入", () => {
    const bad = ["timeLimitEnabled", "dailyLimitSecs", "sessionLimitEnabled", "cooldownEnabled", "hopGuardEnabled"];
    const hits = [];
    for (const f of allFiles) {
      if (!/^src\/(popup|dashboard|lib\/quick-rule\.js)/.test(f.replace(/\\/g, "/"))) continue;
      for (const key of bad) {
        if (new RegExp("\\b" + key + "\\s*[:=]").test(textOf[f])) hits.push(f + ":" + key);
      }
    }
    if (hits.length) throw new Error(hits.join(", "));
    return "0 处";
  });

  check("LOCK_TYPE 只有一份枚举", () => {
    const hits = [];
    for (const f of allFiles) {
      if (f.endsWith("rule-model.js")) continue;
      if (!f.startsWith("src")) continue;
      if (/\[\s*["']POMODORO["']\s*,/.test(textOf[f])) hits.push(f);
      if (/LOCK_TYPES\s*=\s*\[/.test(textOf[f])) hits.push(f + " (LOCK_TYPES)");
    }
    if (hits.length) throw new Error(hits.join(", "));
    const model = read("src/lib/rule-model.js");
    if (!/CONTENT:\s*["']CONTENT["']/.test(model)) throw new Error("LOCK_TYPE 缺 CONTENT");
    return "1 份";
  });

  check("失效设置已删除", () => {
    const bad = ["timeWarningSecs", "timeWarningEnabled", "unlockReasonChars", "unlockReasonMins", "funnyBlocked"];
    const hits = [];
    for (const f of allFiles) {
      if (!f.startsWith("src")) continue;
      if (/^src[\\/]_locales[\\/]/.test(f)) continue;
      for (const key of bad) if (new RegExp("\\b" + key + "\\b").test(textOf[f])) hits.push(f + ":" + key);
    }
    if (hits.length) throw new Error(hits.join(", "));
    return "0 处";
  });

  check("engine i18n 键 11 语言齐全", () => {
    const keys = etKeys();
    if (!keys.length) throw new Error("没有解析到 ET() 键");
    const missing = [];
    for (const lang of LOCALES) {
      const file = "src/_locales/" + lang + "/messages.json";
      if (!exists(file)) { missing.push(lang + " (文件缺失)"); continue; }
      const data = json(file);
      for (const key of keys) {
        if (!data[key] || !data[key].message) missing.push(lang + "/" + key);
      }
    }
    if (missing.length) throw new Error("缺失 " + missing.slice(0, 8).join(", ") + (missing.length > 8 ? " …共 " + missing.length : ""));
    return keys.length + " 键 × " + LOCALES.length + " 语言";
  });

  check("ruleSummary i18n 键 11 语言齐全", () => {
    // rule-summary 的默认模板不在 dashboard 的 ET()/E() 调用里，单独校验。
    globalThis.self = globalThis;
    require(path.join(ROOT, "src", "lib", "rule-model.js"));
    require(path.join(ROOT, "src", "lib", "rule-summary.js"));
    const keys = Object.keys(globalThis.RULE_SUMMARY_DEFAULT_TEXT || {});
    if (!keys.length) throw new Error("没有解析到 rule-summary 模板键");
    const missing = [];
    for (const lang of LOCALES) {
      const file = "src/_locales/" + lang + "/messages.json";
      if (!exists(file)) { missing.push(lang + " (文件缺失)"); continue; }
      const data = json(file);
      for (const key of keys) {
        if (!data[key] || !data[key].message) missing.push(lang + "/" + key);
      }
    }
    if (missing.length) throw new Error("缺失 " + missing.slice(0, 8).join(", ") + (missing.length > 8 ? " …共 " + missing.length : ""));
    return keys.length + " 键 × " + LOCALES.length + " 语言";
  });

  check("英文引擎 UI / 摘要文案不含中文", () => {
    const en = json("src/_locales/en/messages.json");
    const bad = Object.keys(en).filter((k) =>
      /^(engine|ruleSummary|ruleTimeline)/.test(k) && /[\u4e00-\u9fff]/.test(en[k].message || "")
    );
    if (bad.length) throw new Error(bad.slice(0, 8).join(", "));
    return "0 处";
  });

  check("语言包占位符是命名式", () => {
    const bad = [];
    for (const lang of LOCALES) {
      const file = "src/_locales/" + lang + "/messages.json";
      if (!exists(file)) continue;
      const data = json(file);
      for (const [key, value] of Object.entries(data)) {
        const msg = value && value.message;
        if (typeof msg === "string" && /\$[0-9]+\$/.test(msg)) bad.push(lang + "/" + key);
      }
    }
    if (bad.length) throw new Error(bad.slice(0, 8).join(", "));
    return "ok";
  });

  check("测试 / 文档没有硬编码个人路径", () => {
    const hits = [];
    for (const f of allFiles) {
      if (/C:[\\/]Users[\\/]|Constructing[\\/]Flow/.test(textOf[f])) hits.push(f);
    }
    if (hits.length) throw new Error(hits.join(", "));
    return "0 处";
  });

  check("docs 已纳入版本库", () => {
    const gi = read(".gitignore");
    if (/^\s*docs\s*\/?\s*$/m.test(gi)) throw new Error(".gitignore 仍忽略 docs/");
    return "ok";
  });

  check("仓库根没有临时 / 审查回复文件", () => {
    const bad = fs.readdirSync(ROOT).filter((name) =>
      /^(tmp-|ui[-_]review|.*-(review|reply))\.(md|txt|mjs|js|json)$/i.test(name) ||
      /^(UI|功能)\.(md|txt|docx)$/i.test(name)
    );
    if (bad.length) throw new Error(bad.join(", "));
    return "0 个";
  });

  check("构建失败必须硬失败（不允许静默 fallback）", () => {
    const build = read("tools/build.js");
    if (/minifyJsFallback/.test(build)) throw new Error("仍保留 minifyJsFallback 路径");
    if (!/throw new Error\(["']esbuild/.test(build)) throw new Error("minify 失败没有抛出明确错误");
    return "ok";
  });

  check("契约文档已同步 6 类锁定", () => {
    const doc = read("docs/rule-engine-contract.md");
    if (!/6 类锁定/.test(doc)) throw new Error("文档没有「6 类锁定」");
    if (/5 类锁定/.test(doc)) throw new Error("文档仍写 5 类锁定");
    if (!/CONTENT/.test(doc)) throw new Error("文档没有 CONTENT");
    return "ok";
  });

  check("无过期配置管线残留", () => {
    if (exists("flow.config.json")) throw new Error("flow.config.json 仍存在");
    if (exists("tools/build-flow-config.js")) throw new Error("tools/build-flow-config.js 仍存在");
    return "ok";
  });

  console.log(details.join("\n"));
  console.log("\n结果：" + passes + " 项通过，" + failures + " 项失败\n");
  process.exit(failures ? 1 : 0);
}

main();
