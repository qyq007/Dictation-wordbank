#!/usr/bin/env node
/**
 * 词库索引生成器 / 校验器
 * ---------------------------------------------------------------
 * 扫描仓库里的 wordbanks/ 目录，读出每个词库的元数据，合并成 index.json。
 *
 *   node tools/build-wordbank-index.mjs                # 生成 index.json（镜像用，相对地址）
 *   node tools/build-wordbank-index.mjs --mirror dist/mirror
 *                                                      # 顺便整理出一份「可以直接上传」的目录
 *   node tools/build-wordbank-index.mjs --base https://raw.githubusercontent.com/o/r/<sha>/
 *                                                      # 生成 Release 版（带 base，绝对定位）
 *   node tools/build-wordbank-index.mjs --check        # 只校验，CI 用；有错退出码 1
 *
 * 设计约定：
 *   · 词库文件放 wordbanks/ 下，可以随便分目录（例如 wordbanks/english/人教版/八年级/unit1.json），
 *     目录层级会原样写进索引的 group 字段，插件面板按它显示成文件树；
 *   · 文件名（不含扩展名）是词库的短 Id，全仓库不能重名；索引里的 id 是「目录/文件名」，
 *     例如 人教版/八年级/unit1，保证不同版本下的 unit1 不会撞车；
 *   · 想用中文目录名但不想让它显示成目录名？在词库 json 里写 "group": "人教版 / 八年级" 覆盖显示层级；
 *   · index.json 由本脚本生成，不要手改——PR 里只提交 wordbanks/ 下的文件；
 *   · 索引里的 url 是相对路径（如 wordbanks/english/unit1.json），
 *     镜像站直接按目录取；Release 版额外写 base，插件按 base 解析成 raw 地址。
 *
 * 只依赖 Node 内置模块，GitHub Actions 里无需 npm install。
 */

import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findProfanity } from './profanity.mjs';

const SCHEMA_SOURCE = 'iccce-dictation-source/1';
const BOOKS_DIR = 'wordbanks';
const PAGE_FILE = 'index.html';

const PROMPT_MODES = ['text', 'translation', 'both', 'spell'];
const DISPLAY_MODES = ['text', 'text-translation', 'translation', 'hidden'];

const SUBJECT_ALIASES = {
  english: 'english', en: 'english', 英语: 'english',
  chinese: 'chinese', zh: 'chinese', cn: 'chinese', 语文: 'chinese', 中文: 'chinese'
};

const DEFAULT_LANGUAGE = { english: 'en-US', chinese: 'zh-CN' };

// ── 参数 ────────────────────────────────────────────────────

function parseArgs(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const options = {
    root: resolve(here, '..'),
    out: null,
    base: '',
    check: false,
    files: null,
    mirror: null,
    name: 'ICC-CE 官方词库',
    description: '语文 / 英语听写词库，按教材单元整理；由 wordbanks/ 目录自动生成，请勿手改。',
    quiet: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value == null) fail('参数 ' + arg + ' 缺少取值');
      return value;
    };

    switch (arg) {
      case '--root': options.root = resolve(next()); break;
      case '--out': options.out = resolve(next()); break;
      case '--base': options.base = next(); break;
      case '--mirror': options.mirror = resolve(next()); break;
      case '--name': options.name = next(); break;
      case '--description': options.description = next(); break;
      case '--files': options.files = next().split(/[,\s]+/).filter(Boolean); break;
      case '--check': options.check = true; break;
      case '--quiet': options.quiet = true; break;
      case '-h':
      case '--help':
        printHelp();
        process.exit(0);
      default:
        fail('不认识的参数：' + arg);
    }
  }

  if (!options.out) options.out = join(options.root, 'index.json');
  return options;
}

function printHelp() {
  console.log(`用法：node tools/build-wordbank-index.mjs [选项]

  --root <目录>      仓库根目录，默认脚本上一级
  --out <文件>       索引输出路径，默认 <root>/index.json
  --base <地址>      写进索引的 base（Release 版用，让插件去 raw 取词库）
  --mirror <目录>    额外整理出一份可上传目录（index.html + index.json + wordbanks/）
  --check            只校验不写文件，有错误时退出码 1
  --files a.json,b   只处理这些文件（相对仓库根），默认扫描整个 ${BOOKS_DIR}/
  --name <文字>      索引名称
  --description <文字> 索引说明
  --quiet            少打印点
  -h, --help         显示本帮助`);
}

function fail(message) {
  console.error('错误：' + message);
  process.exit(2);
}

// ── 校验 ────────────────────────────────────────────────────

function normalizeSubject(value) {
  if (typeof value !== 'string') return '';
  return SUBJECT_ALIASES[value.trim().toLowerCase()] || '';
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** 把 group 收敛成 "a/b/c"：去首尾斜杠、去空白、拒绝 . 和 .. */
function normalizeGroup(value) {
  const raw = String(value == null ? '' : value).replace(/\\/g, '/').trim();
  if (!raw) return { group: '', error: '' };

  const parts = raw.split('/').map((part) => part.trim()).filter(Boolean);
  for (const part of parts) {
    if (part === '.' || part === '..') return { group: '', error: 'group 里不能有 . 或 ..' };
  }
  if (parts.join('/').length > 120) return { group: '', error: 'group 太长（超过 120 个字符）' };

  return { group: parts.join('/'), error: '' };
}

// ── 名字校验（宽松版）────────────────────────────────────────
// 中文、日文、空格、括号都可以；只挡三类真心用不了的东西：
//   1. 在网址 / Windows 文件名里会出错的符号；
//   2. 首尾的空格和点（Windows 会把它们悄悄吃掉）；
//   3. 明显的不雅词。
const BAD_NAME_CHARS = /[\\/:*?"<>|#%\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);
const MAX_STEM_LENGTH = 80;

/** 校验文件名（不含 .json），返回错误说明或空串 */
function stemIssue(stem) {
  const name = String(stem == null ? '' : stem);

  if (!name.trim()) return '文件名是空的，写个名字，例如 八年级上 Unit 1';
  if (name.length > MAX_STEM_LENGTH) return '文件名太长（超过 ' + MAX_STEM_LENGTH + ' 个字符），短一点更好找';
  if (name !== name.trim()) return '文件名首尾不要留空格';
  if (/^\.|\.$/.test(name)) return '文件名不要以点开头或结尾';

  if (BAD_NAME_CHARS.test(name)) {
    const bad = name.match(BAD_NAME_CHARS)[0];
    return '文件名里的「' + bad + '」在网址里用不了，换成别的字符（空格、中文、括号、短横线都可以）';
  }
  if (WINDOWS_RESERVED.has(name.toUpperCase())) {
    return '文件名「' + name + '」是 Windows 的保留名，换一个';
  }

  const rude = findProfanity(name);
  if (rude) return '文件名里有不合适的词（' + rude + '），换一个';

  return '';
}

/** 目录名同样宽松，只挡网址非法符号和不雅词 */
function folderIssue(part) {
  const name = String(part == null ? '' : part);

  if (!name.trim()) return '目录名不能为空';
  if (name.length > MAX_STEM_LENGTH) return '目录名「' + name + '」太长，短一点更好找';
  if (/^\.|\.$/.test(name)) return '目录名「' + name + '」不要以点开头或结尾';
  if (BAD_NAME_CHARS.test(name)) {
    const bad = name.match(BAD_NAME_CHARS)[0];
    return '目录名「' + name + '」里的「' + bad + '」在网址里用不了，换成别的字符';
  }

  const rude = findProfanity(name);
  if (rude) return '目录名「' + name + '」里有不合适的词（' + rude + '），换一个';

  return '';
}

/**
 * 词库在 wordbanks/ 下的目录层级，例如 wordbanks/english/人教版/八年级/unit1.json → 人教版/八年级。
 * 第一层如果就是学科（english / chinese / 英语 / 语文），只是仓库里用来分类的，不算进显示层级。
 */
function folderGroup(rel, subject) {
  const parts = rel.split('/').slice(1, -1);
  if (parts.length > 0 && subject && normalizeSubject(parts[0]) === subject) parts.shift();
  return parts.join('/');
}

/** 校验单个词库文件，返回 { book, errors, warnings } */
function validateBook(filePath, root, text) {
  const errors = [];
  const warnings = [];
  const rel = toPosix(relative(root, filePath));
  const stem = rel.split('/').pop().replace(/\.json$/i, '');

  const push = (list, message) => list.push(rel + '：' + message);

  const nameProblem = stemIssue(stem);
  if (nameProblem) push(errors, nameProblem);

  for (const part of rel.split('/').slice(1, -1)) {
    const problem = folderIssue(part);
    if (problem) push(errors, problem);
  }

  if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
    push(errors, '文件超过 512 KB，请拆成多个词库');
  }

  let data;
  try {
    data = JSON.parse(stripBom(text));
  } catch (error) {
    push(errors, 'JSON 解析失败：' + error.message);
    return { book: null, errors, warnings };
  }

  if (!isPlainObject(data)) {
    push(errors, '根节点必须是对象（不是数组）');
    return { book: null, errors, warnings };
  }

  if (!data.schema) warnings.push(rel + '：建议写 "schema": "iccce-dictation-book/1"');

  // 目录层级（第一层是学科的话不算，那只是仓库里用来分类的）
  const folder = folderGroup(rel, normalizeSubject(data.subject));

  // Id 必须与文件名一致（或写全路径 id），否则缓存与下拉框会对不上
  const id = typeof data.id === 'string' ? data.id.trim() : '';
  const expectedId = folder ? folder + '/' + stem : stem;
  if (id && id !== stem && id !== expectedId) {
    push(errors, 'id（' + id + '）必须和文件名（' + stem + '）或完整路径（' + expectedId + '）一致，或直接删掉 id 字段');
  }

  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name) push(errors, '缺少 name（词库名称）');
  else if (name.length > 60) push(errors, 'name 超过 60 个字');
  else {
    const rude = findProfanity(name);
    if (rude) push(errors, 'name 里有不合适的词（' + rude + '），换一个');
  }

  const subject = normalizeSubject(data.subject);
  if (!data.subject) push(errors, '缺少 subject，请写 english 或 chinese');
  else if (!subject) push(errors, 'subject「' + data.subject + '」不认识，只能是 english 或 chinese');

  let language = typeof data.language === 'string' ? data.language.trim() : '';
  if (language && !/^[a-z]{2}(-[A-Z]{2})?$/.test(language)) {
    push(warnings, 'language「' + language + '」看起来不像 en-US / zh-CN 这种写法');
  }
  if (!language) language = DEFAULT_LANGUAGE[subject] || '';

  const version = typeof data.version === 'string' ? data.version.trim() : '';
  if (version && !/^\d+(\.\d+){0,3}$/.test(version)) {
    push(warnings, 'version「' + version + '」建议用 1.0.0 这样的数字版本号');
  }

  const description = typeof data.description === 'string' ? data.description.trim() : '';
  if (description.length > 120) push(warnings, 'description 超过 120 个字，面板里会显示不下');
  else {
    const rude = findProfanity(description);
    if (rude) push(errors, 'description 里有不合适的词（' + rude + '），换一个');
  }

  // 目录层级就是索引里的 group；词库 json 里写 group / folder 可以覆盖显示层级
  let group = folder;
  const declaredGroup = typeof data.group === 'string' ? data.group
    : typeof data.folder === 'string' ? data.folder : '';
  if (declaredGroup.trim()) {
    const normalized = normalizeGroup(declaredGroup);
    if (normalized.error) push(errors, normalized.error);
    else {
      group = normalized.group;
      for (const part of group.split('/')) {
        const rude = findProfanity(part);
        if (rude) { push(errors, 'group 里有不合适的词（' + rude + '），换一个'); break; }
      }
    }
  }

  // 词条
  const items = data.items;
  if (!Array.isArray(items) || items.length === 0) {
    push(errors, 'items 必须是非空数组');
  } else {
    if (items.length > 1000) push(errors, 'items 超过 1000 条，请拆成多个词库');

    const seen = new Map();
    let bad = 0;

    items.forEach((item, index) => {
      const where = '第 ' + (index + 1) + ' 条';
      if (!isPlainObject(item)) { bad++; push(errors, where + '不是对象'); return; }

      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (!text) { bad++; push(errors, where + '缺少 text'); return; }

      for (const key of Object.keys(item)) {
        if (!['text', 'translation', 'hint', 'prompt', 'note', '备注'].includes(key)) {
          push(warnings, where + '有多余字段「' + key + '」，插件会忽略');
        }
      }
      if (item.translation != null && typeof item.translation !== 'string') {
        push(errors, where + '的 translation 必须是字符串');
      }

      const key = text.toLowerCase();
      if (seen.has(key)) push(warnings, where + '「' + text + '」与第 ' + seen.get(key) + ' 条重复');
      else seen.set(key, index + 1);
    });

    if (bad > 0) push(errors, '共有 ' + bad + ' 条词条不合格');
  }

  // 内嵌设置
  const settings = data.settings;
  if (settings != null) {
    if (!isPlainObject(settings)) {
      push(errors, 'settings 必须是对象');
    } else {
      const promptMode = settings.promptMode;
      if (promptMode != null && !PROMPT_MODES.includes(String(promptMode).trim())) {
        push(errors, 'settings.promptMode 只能是 ' + PROMPT_MODES.join(' / '));
      }
      const displayMode = settings.displayMode;
      if (displayMode != null && !DISPLAY_MODES.includes(String(displayMode).trim())) {
        push(errors, 'settings.displayMode 只能是 ' + DISPLAY_MODES.join(' / '));
      }
      checkRange(push, errors, settings.repeatCount, 'settings.repeatCount', 1, 3);
      checkRange(push, errors, settings.intervalSeconds, 'settings.intervalSeconds', 1, 60);
      checkRange(push, errors, settings.rate, 'settings.rate', -10, 10);
      for (const key of ['randomOrder', 'autoAdvance']) {
        if (settings[key] != null && typeof settings[key] !== 'boolean') {
          push(errors, 'settings.' + key + ' 必须是 true / false');
        }
      }
    }
  }

  if (errors.length > 0) return { book: null, errors, warnings };

  // 空字段不写进索引，读起来干净些
  // id 带上目录：不同版本/年级下都叫 unit1.json 也不会撞车
  const book = { id: group ? group + '/' + stem : stem, name, subject, language };
  if (group) book.group = group;
  if (version) book.version = version;
  if (description) book.description = description;
  book.count = items.length;
  book.url = rel;

  return { book, errors, warnings };
}

/** 按 学科 → 目录层级 打印一棵树，方便一眼看出仓库结构 */
function printTree(books) {
  const subjects = [
    ['english', '英语'],
    ['chinese', '语文']
  ];

  for (const [key, label] of subjects) {
    const group = books.filter((book) => book.subject === key);
    if (group.length === 0) continue;

    console.log('  ' + label + '（' + group.length + '）');

    const folders = new Map();
    for (const book of group) {
      const path = book.group || '';
      if (!folders.has(path)) folders.set(path, []);
      folders.get(path).push(book);
    }

    const paths = [...folders.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    for (const path of paths) {
      if (path) console.log('    ├─ ' + path + '/');
      for (const book of folders.get(path)) {
        console.log('    ' + (path ? '│  ' : '├─') + ' ' + book.name + ' · ' + book.count + ' 条');
      }
    }
  }
}

function checkRange(push, errors, value, label, min, max) {
  if (value == null) return;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    push(errors, label + ' 必须是 ' + min + '~' + max + ' 的整数');
  }
}

// ── 文件扫描 ────────────────────────────────────────────────

function listBooks(root, only) {
  const base = join(root, BOOKS_DIR);

  if (only && only.length > 0) {
    return only
      .map((file) => resolve(root, file))
      .filter((file) => file.startsWith(base) && file.toLowerCase().endsWith('.json'));
  }

  const result = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (entry.toLowerCase().endsWith('.json')) result.push(full);
    }
  };

  walk(base);
  return result.sort();
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function toPosix(path) {
  return path.split(sep).join('/');
}

// ── 镜像包 ──────────────────────────────────────────────────

/**
 * 整理出一份「可以直接传到虚拟主机」的目录：
 *   index.html   ← 老师用的生成器页面（有就带上）
 *   index.json   ← 刚生成的索引，相对地址
 *   wordbanks/   ← 词库文件，保留子目录结构
 *
 * 虚拟主机只能手动上传，所以这里刻意做成「整目录拖上去就行」的样子。
 */
function writeMirror(options, files) {
  const target = options.mirror;

  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  copyFileSync(options.out, join(target, 'index.json'));

  const page = join(options.root, PAGE_FILE);
  const hasPage = existsSync(page);
  if (hasPage) copyFileSync(page, join(target, PAGE_FILE));

  let bytes = 0;
  for (const file of files) {
    const rel = toPosix(relative(options.root, file));
    const dest = join(target, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(file, dest);
    bytes += statSync(file).size;
  }

  const kb = (bytes / 1024).toFixed(1);
  console.log(
    '镜像包：' + target + '\n' +
    '  ├─ ' + (hasPage ? PAGE_FILE + '（生成器页面）' : '（没有 index.html，跳过）') + '\n' +
    '  ├─ index.json\n' +
    '  └─ ' + BOOKS_DIR + '/（' + files.length + ' 个词库，' + kb + ' KB）'
  );
  console.log('把 ' + target + ' 整个文件夹拖到虚拟主机的站点根目录（htdocs）下，');
  console.log('插件读 <站点>/' + basename(target) + '/index.json 就是快速源；别传到根目录本身，会盖掉首页。');
}

// ── 主流程 ──────────────────────────────────────────────────

function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = options.root;

  const files = listBooks(root, options.files);
  if (files.length === 0) {
    fail('在 ' + join(root, BOOKS_DIR) + ' 下没找到任何词库 json');
  }

  const books = [];
  const errors = [];
  const warnings = [];

  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      errors.push(toPosix(relative(root, file)) + '：读取失败 ' + error.message);
      continue;
    }

    const result = validateBook(file, root, text);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    if (result.book) books.push(result.book);
  }

  // 同 Id 冲突（不同目录下同名文件）
  const byId = new Map();
  for (const book of books) {
    if (byId.has(book.id)) {
      errors.push(book.url + '：Id「' + book.id + '」与 ' + byId.get(book.id) + ' 重复');
    } else {
      byId.set(book.id, book.url);
    }
  }

  const subjectRank = { english: 0, chinese: 1 };
  books.sort((a, b) => {
    const rank = (subjectRank[a.subject] ?? 9) - (subjectRank[b.subject] ?? 9);
    if (rank !== 0) return rank;
    const byGroup = String(a.group || '').localeCompare(String(b.group || ''), 'zh-CN', { numeric: true });
    if (byGroup !== 0) return byGroup;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  // 输出报告
  if (!options.quiet) {
    const english = books.filter((book) => book.subject === 'english').length;
    const chinese = books.filter((book) => book.subject === 'chinese').length;
    console.log('扫描 ' + files.length + ' 个文件，通过 ' + books.length + ' 个（英语 ' + english + ' / 语文 ' + chinese + '）');
    printTree(books);
    for (const warning of warnings) console.log('  ⚠ ' + warning);
    for (const error of errors) console.log('  ✗ ' + error);
  }

  writeStepSummary(options, books, errors, warnings);

  if (errors.length > 0) {
    console.error('\n校验失败：' + errors.length + ' 个错误。修好后再提交。');
    process.exit(1);
  }

  if (options.check) {
    console.log('\n校验通过' + (warnings.length ? '（有 ' + warnings.length + ' 条提醒）' : '') + '。');
    return;
  }

  const index = {
    schema: SCHEMA_SOURCE,
    name: options.name,
    description: options.description,
    updated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  if (options.base) index.base = options.base.endsWith('/') ? options.base : options.base + '/';
  index.books = books;

  // 词库没变就沿用旧的 updated，避免每次构建都产生一个无意义的提交
  const previous = readPrevious(options.out);
  if (previous && previous.base === index.base && sameBooks(previous.books, books)) {
    index.updated = previous.updated;
  }

  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, JSON.stringify(index, null, 2) + '\n', 'utf8');

  if (!options.quiet) {
    console.log('\n已生成 ' + options.out + '（' + books.length + ' 个词库' + (options.base ? '，base=' + index.base : '') + '）');
  }

  if (options.mirror) writeMirror(options, files);
}

/** 读上一次生成的索引，用来判断词库有没有变。读不到就当没有。 */
function readPrevious(file) {
  try {
    return JSON.parse(stripBom(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

function sameBooks(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function writeStepSummary(options, books, errors, warnings) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (!target) return;

  const lines = [];
  lines.push('### 词库检查：' + (errors.length ? '未通过' : '通过'));
  lines.push('');
  lines.push('通过 **' + books.length + '** 个词库，错误 **' + errors.length + '** 个，提醒 **' + warnings.length + '** 个。');
  lines.push('');

  if (books.length > 0) {
    lines.push('| 词库 | 学科 | 条数 | 文件 |');
    lines.push('| --- | --- | --- | --- |');
    for (const book of books) {
      lines.push('| ' + book.name + ' | ' + (book.subject === 'english' ? '英语' : '语文') + ' | ' + book.count + ' | `' + book.url + '` |');
    }
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push('<details><summary>提醒（' + warnings.length + '）</summary>');
    lines.push('');
    for (const warning of warnings) lines.push('- ' + warning);
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (errors.length > 0) {
    lines.push('**错误：**');
    lines.push('');
    for (const error of errors) lines.push('- ' + error);
    lines.push('');
  }

  try {
    writeFileSync(target, lines.join('\n'), { flag: 'a' });
  } catch {
    // 本地跑没有这个文件，忽略
  }
}

main();
