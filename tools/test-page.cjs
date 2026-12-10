// index.html 自测：把页面里的校验逻辑拿出来跑一遍，和 tools/build-wordbank-index.mjs 生成的 index.json 对照
//
//   node tools/test-page.cjs
//
// 改了 index.html 的校验规则或脚本的规则后跑一下，两边必须一致。
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const match = html.match(/<script>([\s\S]*?)<\/script>/);
if (!match) throw new Error("没找到 <script>");
const code = match[1];

class El {
  constructor(id) {
    this.id = id;
    this.value = "";
    this._html = "";
    this.textContent = "";
    this.hidden = false;
    this.className = "";
    this.title = "";
    this.colSpan = 1;
    this.dataset = {};
    this.style = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
    this.children = [];
  }
  // 和真实 DOM 一样：innerHTML = "" 会清空子节点
  set innerHTML(value) {
    this._html = value;
    if (value === "") this.children = [];
  }
  get innerHTML() { return this._html; }
  addEventListener() {}
  appendChild(child) { this.children.push(child); return child; }
  click() {}
  select() {}
  removeChild() {}
}

const store = Object.create(null);
global.document = {
  getElementById(id) { return store[id] || (store[id] = new El(id)); },
  createElement(tag) { return new El(tag); },
  querySelectorAll() { return []; },
  body: { appendChild() {}, removeChild() {} }
};
global.window = { isSecureContext: false, history: { replaceState() {} } };
global.location = { hash: "" };
global.navigator = {};
global.FileReader = function () {
  this.readAsText = function (file) {
    this.result = file.__text;
    if (this.onload) this.onload();
  };
};
global.Blob = function () {};
global.URL = { createObjectURL() { return ""; }, revokeObjectURL() {} };
global.setTimeout = setTimeout;
global.clearTimeout = clearTimeout;

// 运行页面脚本
const vm = require("vm");
vm.runInThisContext(code, { filename: "index.html#script" });

const gen = global.window.DictationGenerator;
if (!gen) throw new Error("没有导出 DictationGenerator");

let failed = 0;
function check(label, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual);
  if (!ok) {
    failed++;
    console.log("✗ " + label + "\n    期望 " + JSON.stringify(expected) + "\n    实际 " + JSON.stringify(actual));
  } else {
    console.log("✓ " + label);
  }
}

// ── 1. 与 index.json 对照 ────────────────────────────────
let index = { books: [] };
try {
  index = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8"));
} catch {
  console.log("（没有 index.json，跳过与脚本结果的对照）");
}
const booksDir = path.join(root, "wordbanks");

/** 递归列出 wordbanks/ 下的 json，返回相对仓库根的 posix 路径 */
function walkBooks(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walkBooks(full));
    else if (name.toLowerCase().endsWith(".json")) out.push(path.relative(root, full).split(path.sep).join("/"));
  }
  return out;
}

const names = walkBooks(booksDir).sort();

const produced = [];
for (const rel of names) {
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  const result = gen.validateBook(rel, text, Buffer.byteLength(text, "utf8"));
  if (!result.book) {
    failed++;
    console.log("✗ " + rel + " 没通过：" + result.errors.join("；"));
    continue;
  }
  produced.push(result.book);
  console.log("✓ " + rel + " → " + result.book.id + "（" + result.book.count + " 条，提醒 " + result.warnings.length + " 条）");
}

check("词库条目与 index.json 一致（按 id 排序后）",
  index.books.slice().sort((a, b) => a.id.localeCompare(b.id)),
  produced.slice().sort((a, b) => a.id.localeCompare(b.id)));

// ── 2. 错误规则 ──────────────────────────────────────────
function errs(pathName, payload) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return gen.validateBook("wordbanks/" + pathName, text, Buffer.byteLength(text, "utf8"));
}
const good = { name: "测试", subject: "english", items: [{ text: "apple" }] };

check("中文文件名可用", true, !!errs("人教版/八年级/第八单元 听写（上册）.json", good).book);
check("名字带 # 报错", true, errs("bad#name.json", good).errors.some((e) => e.includes("网址里用不了")));
check("名字带脏话报错", true, errs("傻逼合集.json", good).errors.some((e) => e.includes("不合适的词")));
check("目录名带脏话报错", true,
  errs("english/傻逼/unit1.json", good).errors.some((e) => e.includes("目录名")));
check("文件名以点开头报错", true, errs(".hidden.json", good).errors.some((e) => e.includes("不要以点开头")));
check("Windows 保留名报错", true, errs("CON.json", good).errors.some((e) => e.includes("保留名")));
check("缺 subject 报错", true, errs("a.json", { name: "x", items: [{ text: "a" }] }).errors.some((e) => e.includes("缺少 subject")));
check("subject 别名归一到 english", "english", errs("a.json", { name: "x", subject: "英语", items: [{ text: "a" }] }).book.subject);
check("缺 name 报错", true, errs("a.json", { subject: "english", items: [{ text: "a" }] }).errors.some((e) => e.includes("缺少 name")));
check("items 为空报错", true, errs("a.json", { name: "x", subject: "english", items: [] }).errors.some((e) => e.includes("非空数组")));
check("id 与文件名不符报错", true, errs("a.json", { id: "b", name: "x", subject: "english", items: [{ text: "a" }] }).errors.some((e) => e.includes("必须和文件名")));
check("settings 取值非法报错", true, errs("a.json", { name: "x", subject: "english", items: [{ text: "a" }], settings: { displayMode: "show" } }).errors.some((e) => e.includes("displayMode")));
check("repeatCount 越界报错", true, errs("a.json", { name: "x", subject: "english", items: [{ text: "a" }], settings: { repeatCount: 9 } }).errors.some((e) => e.includes("repeatCount")));
check("JSON 坏掉报错", true, errs("a.json", "{oops").errors.some((e) => e.includes("JSON 解析失败")));
check("根节点是数组报错", true, errs("a.json", "[1,2]").errors.some((e) => e.includes("根节点")));
check("缺 schema 只提醒", true, errs("a.json", good).warnings.some((w) => w.includes("schema")));
check("重复词条只提醒", true, errs("a.json", { name: "x", subject: "english", items: [{ text: "a" }, { text: "A" }] }).warnings.some((w) => w.includes("重复")));
check("未知字段只提醒", true, errs("a.json", { name: "x", subject: "english", items: [{ text: "a", extra: 1 }] }).warnings.some((w) => w.includes("多余字段")));
check("路径自动收敛到 wordbanks/", "wordbanks/chinese/x.json",
  errs("chinese/x.json", { name: "x", subject: "chinese", items: [{ text: "静" }] }).book.url);
check("目录层级进 group", "人教版/八年级",
  errs("english/人教版/八年级/unit1.json", { name: "x", subject: "english", items: [{ text: "a" }] }).book.group);
check("id 带目录", "人教版/八年级/unit1",
  errs("english/人教版/八年级/unit1.json", { name: "x", subject: "english", items: [{ text: "a" }] }).book.id);
check("学科那一层不算目录", undefined,
  errs("english/unit1.json", { name: "x", subject: "english", items: [{ text: "a" }] }).book.group);
check("json 里的 group 覆盖目录", "自定义/层级",
  errs("english/x/y/unit1.json", { name: "x", subject: "english", group: "自定义 / 层级", items: [{ text: "a" }] }).book.group);
check("group 里有 .. 报错", true,
  errs("a.json", { name: "x", subject: "english", group: "../逃出去", items: [{ text: "a" }] }).errors.some((e) => e.includes("..")));
check("空 version/description 不写进索引", false,
  Object.prototype.hasOwnProperty.call(errs("a.json", good).book, "version"));
check("中文 subject 归一", "chinese",
  errs("a.json", { name: "x", subject: "语文", items: [{ text: "静" }] }).book.subject);

// ── 3. 文本解析（和插件一致） ────────────────────────────
const parsed = gen.parseText("单词 释义\n1. anyone 任何人\nfew\t不多\nmost — 大多数\nnothing：没有什么\nanyone 重复");
check("解析条数", 4, parsed.items.length);
check("解析去重", 1, parsed.duplicate);
check("解析制表符", { text: "few", translation: "不多", hint: "" }, parsed.items[1]);
check("解析破折号", { text: "most", translation: "大多数", hint: "" }, parsed.items[2]);
check("解析冒号", { text: "nothing", translation: "没有什么", hint: "" }, parsed.items[3]);

// ── 4. 端到端：拖入文件 → 渲染 index.json ────────────────
store["indexName"].value = "ICC-CE 官方词库";
store["indexDesc"].value = index.description;

const fakeFiles = names.map((rel) => {
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  return {
    // 故意带上仓库目录名，验证 normalizePath 能收敛到 wordbanks/ 且保留子目录
    path: "Dictation-wordbank/" + rel,
    file: { name: path.basename(rel), size: Buffer.byteLength(text, "utf8"), __text: text }
  };
});
gen.addFiles(fakeFiles);

const rendered = JSON.parse(store["indexJson"].textContent);
check("渲染出 " + produced.length + " 个词库", produced.length, rendered.books.length);
check("渲染顺序：英语在前、目录内按名字", ["人教版/八年级/unit1", "人教版/八年级/unit2", "人教版/九年级/九年级上册 Unit 7", "外研版/八年级/unit1", "人教版/七年级/unit1"],
  rendered.books.map((b) => b.id));
check("文件表 " + names.length + " 行", names.length, store["fileRows"].children.length);
check("清单 " + names.length + " 行", names.length, store["bookRows"].children.length);
check("统计里有总数", true, store["indexStat"].innerHTML.indexOf("<b>" + names.length + "</b>") >= 0);
check("渲染结果和脚本一致", index.books, rendered.books);

gen.addFiles([{
  path: "wordbanks/bad#.json",
  file: {
    name: "Bad.json",
    size: 40,
    __text: '{"name":"x","subject":"english","items":[{"text":"a"}]}'
  }
}]);
check("坏文件不进索引", names.length, JSON.parse(store["indexJson"].textContent).books.length);
check("坏文件在列表里标红", names.length + 1, store["fileRows"].children.length);
check("错误列表可见", false, store["issues"].hidden);

console.log(failed ? "\n" + failed + " 项未通过" : "\n全部通过");
process.exit(failed ? 1 : 0);
