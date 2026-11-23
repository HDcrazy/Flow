// 分类注册表纯函数测试：动态分类 / 颜色 / 删除默认分类 / 兜底桶。
// 跑法：node tools/test-categories.js
global.self = globalThis;
require("../src/lib/constants.js");

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  ✅ " + name + (extra !== undefined ? "  → " + JSON.stringify(extra) : ""));
  } else {
    fail++;
    console.log("  ❌ " + name + (extra !== undefined ? "  → " + JSON.stringify(extra) : ""));
  }
}

console.log("── 默认分类 ──");
check("默认分类 4 个（未分类不算分类）", CAT_ORDER.length === 4, CAT_ORDER);
check("未分类不在 CAT_ORDER 里", !CAT_ORDER.includes("uncategorized"), CAT_ORDER);
check("默认顺序", CAT_ORDER.join(",") === "productivity,learning,communication,distraction", CAT_ORDER);
check("DEFAULT_CATS 仍保留内部兜底桶", DEFAULT_CATS.includes("uncategorized"), DEFAULT_CATS);
check("bucket API 已删除", typeof getCatBucket === "undefined" && typeof CAT_BUCKETS === "undefined");

console.log("── 自定义分类 ──");
applyCustomCategories({
  work: { label: "Work", color: "#123456" },
  doom: { label: "Doomscrolling", color: "#654321" },
});
check("自定义分类进入 CAT_ORDER", CAT_ORDER.includes("work") && CAT_ORDER.includes("doom"), CAT_ORDER);
check("自定义分类排在默认分类之后", CAT_ORDER.slice(-2).join(",") === "work,doom", CAT_ORDER);
check("自定义分类标签", getCatLabel("work") === "Work");
check("自定义分类颜色", getCatColor("work") === "#123456");
check("自定义分类不写 bucket 也不影响注册", CAT_ORDER.length === 6, CAT_ORDER.length);

console.log("── 默认分类可删除 / 可恢复 ──");
applyCustomCategories({ learning: { hidden: true } });
check("hidden 默认分类从列表移除", !CAT_ORDER.includes("learning"), CAT_ORDER);
check("其它默认分类保留", CAT_ORDER.includes("productivity") && CAT_ORDER.includes("distraction"));
check("恢复默认分类后回来", (applyCustomCategories({}), CAT_ORDER.includes("learning")));
applyCustomCategories({ productivity: { label: "Deep Work", color: "#ABCDEF" } });
check("默认分类可改名", getCatLabel("productivity") === "Deep Work");
check("默认分类可改色", getCatColor("productivity") === "#ABCDEF");
check("改名不改顺序", CAT_ORDER[0] === "productivity", CAT_ORDER);
check("重置后默认标签恢复", (applyCustomCategories({}), getCatLabel("productivity")) === "Productivity");

console.log("── 未注册分类 → 内部兜底桶 ──");
check("没归类返回 uncategorized", getEffectiveCat("example.com").cat === "uncategorized");
check("已删除分类的站点返回 uncategorized", (applyCustomCategories({ cat_old: { label: "Old" } }),
  applyCustomCategories({}), getEffectiveCat("example.com", { "example.com": "cat_old" }).cat) === "uncategorized");
check("显式 uncategorized 仍是兜底桶", getEffectiveCat("example.com", { "example.com": "uncategorized" }).cat === "uncategorized");
check("字典命中已删除默认分类 → 兜底", (applyCustomCategories({ learning: { hidden: true } }),
  getEffectiveCat("coursera.org").cat) === "uncategorized");
check("字典命中存在的默认分类 → 正常", (applyCustomCategories({}),
  getEffectiveCat("coursera.org").cat) === "learning");
check("显式分类优先于字典", getEffectiveCat("coursera.org", { "coursera.org": "distraction" }).cat === "distraction");
check("未分类不会注册成分类", (applyCustomCategories({ uncategorized: { label: "X" } }), !CAT_ORDER.includes("uncategorized")), CAT_ORDER);

console.log("── 兼容性 ──");
applyCustomCategories({ "cat_old": { label: "Old", color: "#111111" } });
check("无 label 的自定义分类回退 key", getCatLabel("cat_old") === "Old");
applyCustomCategories({
  all: { label: "All" },
  sites: { label: "Sites" },
  timeline: { label: "Timeline" },
});
check("all / sites / timeline 不会被注册为分类", !CAT_ORDER.includes("all") && !CAT_ORDER.includes("sites") && !CAT_ORDER.includes("timeline"), CAT_ORDER);

console.log("");
if (fail) {
  console.log(`❌ ${fail} 项失败，${pass} 项通过`);
  process.exit(1);
}
console.log(`✅ ${pass} 项通过`);
