#!/usr/bin/env python3
"""把镜像目录打成 zip。

文件名按 UTF-8 写入并设置 UTF-8 标志位（zip 的第 11 位），
这样 Windows 自带解压、7-Zip、Mac 都能正确显示中文文件名。
Info-ZIP 的 `zip -r` 不设这个标志，中文名在 Windows 上会变成乱码。

用法：
    python3 tools/pack-mirror.py dist/wordbank dist/dictation-wordbank-mirror.zip
"""

import os
import sys
import zipfile

root = sys.argv[1] if len(sys.argv) > 1 else "dist/wordbank"
out = sys.argv[2] if len(sys.argv) > 2 else "dist/dictation-wordbank-mirror.zip"

if not os.path.isdir(root):
    sys.exit("找不到目录：" + root)

os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)

count = 0
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
    for base, dirs, files in os.walk(root):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(base, name)
            # 保留 dist/wordbank/xxx 这一层，解压后正好是一个 wordbank 文件夹
            arcname = os.path.relpath(full, os.path.dirname(os.path.abspath(root)) or ".")
            archive.write(full, arcname)
            count += 1

print("已打包 %d 个文件 → %s（%.1f KB）" % (count, out, os.path.getsize(out) / 1024.0))
with zipfile.ZipFile(out) as archive:
    for name in archive.namelist()[:12]:
        print("  " + name)
    if len(archive.namelist()) > 12:
        print("  …… 共 %d 个条目" % len(archive.namelist()))
