#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
export_captions.py —— 把图片描述导出成 markdown，供知识库检索

配合 caption-images.mjs 使用：后者用视觉模型给照片写描述并存入
cotton.db 的 image_captions 表；本脚本把描述转成知识库能吃的文本。

产出：D:\\lab-ai\\knowledge\\_generated\\图片描述_<部位>_<批次>.md
这些文件会被 sync-knowledge.mjs 自动同步进知识库。

用法：python export_captions.py [--per-file 200]
"""
import os
import sqlite3
import sys

DB = r"D:\lab-ai\apps\cotton-data\data\cotton.db"
OUT_DIR = r"D:\lab-ai\knowledge\_generated"

PART_CN = {"plant": "植株", "flower": "花", "boll": "铃"}


def main():
    per_file = 200
    if "--per-file" in sys.argv:
        i = sys.argv.index("--per-file")
        per_file = int(sys.argv[i + 1])

    os.makedirs(OUT_DIR, exist_ok=True)
    # 清掉旧的图片描述文件（题名以「图片描述_」开头）
    for f in os.listdir(OUT_DIR):
        if f.startswith("图片描述_") and f.endswith(".md"):
            os.remove(os.path.join(OUT_DIR, f))

    conn = sqlite3.connect(DB)
    cur = conn.cursor()

    total = 0
    files = 0
    for part, part_cn in PART_CN.items():
        cur.execute(
            "SELECT seq, caption FROM image_captions WHERE part = ? ORDER BY seq", (part,)
        )
        rows = cur.fetchall()
        if not rows:
            continue

        batch_no = 1
        for start in range(0, len(rows), per_file):
            chunk = rows[start : start + per_file]
            path = os.path.join(OUT_DIR, f"图片描述_{part_cn}_{batch_no:02d}.md")
            lines = [
                f"# 棉花{part_cn}照片描述（第 {batch_no} 批）",
                "",
                f"以下是对 1000 份资源材料重复鉴定中「{part_cn}」照片的观察记录，"
                f"每行对应一张照片，序号与性状表中的「序号」一致。",
                f"照片地址：/photos/{part}/<序号>",
                "",
            ]
            for seq, caption in chunk:
                flat = " ".join(caption.split())
                lines.append(f"- **{part_cn} 序号 {seq}**（照片 /photos/{part}/{seq}）：{flat}")
            with open(path, "w", encoding="utf-8") as fp:
                fp.write("\n".join(lines) + "\n")
            files += 1
            total += len(chunk)
            batch_no += 1

    conn.close()
    print(f"导出完成：{files} 个文件，{total} 条图片描述")
    print(f"目录：{OUT_DIR}")


if __name__ == "__main__":
    main()
