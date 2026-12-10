# 听写词库（Dictation Wordbanks）

ICC-CE「语文 / 英语听写」插件的官方词库仓库。插件的两个内置官方源都读这里：

| 官方源 | 地址 | 谁维护 |
| --- | --- | --- |
| 快速访问 | `https://qiyiqi.gt.tc/projects/Dictation-wordbank/wordbank/index.json` | 维护者手动上传镜像包 |
| 慢速访问 | `https://github.com/qyq007/Dictation-wordbank/releases/download/wordbanks/index.json` | GitHub Actions 自动发布 |

两个源**内容完全一样**，区别只是取数据的路径：镜像站国内直连快，Release 不需要额外托管但走 GitHub。

- 词库文件放 `wordbanks/` 下，一个文件就是一个词库；
- 目录随便分（`wordbanks/english/人教版/八年级/unit1.json`），插件按目录显示成文件树；
- 根目录 `index.json` 由脚本扫描生成，**不要手改**；
- 根目录 `index.html` 是给老师用的生成器页面（粘词表 → 出 json），也部署在镜像站上；
- 格式说明见 [词库格式.md](词库格式.md)，仓库与工作流细节见 [词库仓库.md](词库仓库.md)。

## 提一个新词库

1. 在 `wordbanks/` 下新建 `<id>.json`（**文件名就是词库 Id**，中文、空格、括号都能用，
   只有网址里用不了的符号和不雅词会被挡）。
   目录想怎么分就怎么分，插件会按层级显示：

```
wordbanks/
├─ english/人教版/八年级/unit1.json   → 人教版 / 八年级 / Unit 1
├─ english/人教版/八年级/unit2.json
├─ english/外研版/八年级/unit1.json
└─ chinese/人教版/七年级/unit1.json
```

   第一层 `english` / `chinese` 只是仓库分类，不算显示层级；想换显示名就在 json 里写
   `"group": "人教版/八年级"`。
2. 按 [词库格式.md](词库格式.md) 写内容，最小可用：

```json
{
  "schema": "iccce-dictation-book/1",
  "name": "八年级上册 Unit 3",
  "subject": "english",
  "language": "en-US",
  "settings": { "displayMode": "text-translation", "intervalSeconds": 5 },
  "items": [
    { "text": "outgoing", "translation": "外向的", "hint": "adj." },
    { "text": "both", "translation": "两个都；二者都" }
  ]
}
```

3. 本地自查（需要 Node 18+，不装任何依赖）：

```bash
node tools/build-wordbank-index.mjs --check
```

4. 提 PR。检查结果会以评论贴出来，通过的话机器人直接批准并合并，然后自动重建索引。

不想碰 Git 的话，也可以用根目录的 `index.html`：粘贴词表 → 下载 json → 把文件发给维护者。

## 维护者：改完词库怎么上线

```bash
# 1. 校验 + 生成 index.json + 整理出可直接上传的目录
node tools/build-wordbank-index.mjs --mirror dist/wordbank

# 2. 传到虚拟主机（只能手动上传，所以脚本把要传的东西都挑好了）
#    dist/wordbank/index.html
#    dist/wordbank/index.json
#    dist/wordbank/wordbanks/**
#    —— 把整个 wordbank 文件夹拖到站点根目录（htdocs）下，
#       插件读 <站点>/wordbank/index.json
#    别传到根目录本身：根目录的 index.html 是博客首页
```

不想跑 Node 也可以：去 Release `wordbanks` 下载 `dictation-wordbank-mirror.zip`
（每次 push 自动打好，里面就是一个 `wordbank/` 文件夹），解压后整个拖上去，内容完全一样。

推送 `wordbanks/` 到 main 后，Actions 会自动做三件事：

1. 重建根目录 `index.json` 并提交（内容没变就不会产生空提交）；
2. 生成带 `base` 的版本，传到滚动 Release `wordbanks`（慢速源用它）；
3. 打一个 `dictation-wordbank-mirror.zip` 一并传上去（手动上传镜像用）。

## 本地预览

```bash
node tools/build-wordbank-index.mjs --check     # 只校验
node tools/build-wordbank-index.mjs             # 生成 index.json
node tools/test-page.cjs                        # 页面里的校验逻辑和脚本是否一致
python -m http.server 8080                      # 浏览器打开 http://127.0.0.1:8080
```

插件里选「添加源」填 `http://127.0.0.1:8080/index.json` 就能验证整条链路。
