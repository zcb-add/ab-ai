#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
export_text.py —— 把 cotton.db 里的性状数据转成 markdown，供知识库检索

为什么需要它：Open WebUI 的知识库只认文字。Excel 表格直接喂进去会被切碎，
所以这里把每一行数据写成一句自然语言，按年份分组成 markdown 文件。

产出：D:\\lab-ai\\knowledge\\_generated\\性状_<年份>_<批次>.md
      这些文件会被 sync-knowledge.mjs 自动同步进知识库。

用法：python export_text.py [--per-file 300]
"""
import os
import sqlite3
import sys

DB = r"D:\lab-ai\apps\cotton-data\data\cotton.db"
OUT_DIR = r"D:\lab-ai\knowledge\_generated"

# 英文字段 -> 中文标签（只导出有意义的）
LABELS = [
    ("growth_days", "生育期", "天"),
    ("plant_height_cm", "株高", "cm"),
    ("plant_type", "株型", ""),
    ("boll_weight_g", "铃重", "g"),
    ("lint_percent", "衣分", "%"),
    ("total_bolls", "总铃数", "个"),
    ("yield_kg_plot", "产量", "kg/区"),
    ("fiber_upper_half_mm", "纤维长度", "mm"),
    ("fiber_uniformity", "整齐度", "%"),
    ("fiber_strength", "断裂比强度", "cN/tex"),
    ("micronaire", "马克隆值", ""),
    ("fiber_elongation", "伸长率", "%"),
    ("first_fruit_branch_node", "第一果枝节位", "节"),
    ("fruit_branches_per_plant", "果枝数", "台/株"),
    ("bolls_per_plant", "单株铃数", "个/株"),
    ("boll_weight_single_g", "单铃重", "g"),
    ("plot_yield_kg", "小区产量", "kg"),
    ("yield_per_mu_kg", "亩产", "kg/亩"),
    ("seed_index_g", "籽指", "g"),
    ("pre_frost_percent", "霜前花率", "%"),
    ("deformed_boll_percent", "僵瓣率", "%"),
]

DATES = [
    ("emergence_date", "出苗期"),
    ("squaring_date", "现蕾期"),
    ("flowering_date", "开花期"),
    ("boll_opening_date", "吐絮期"),
]


def fmt_num(v):
    if v is None:
        return None
    if isinstance(v, float):
        if v == int(v):
            return str(int(v))
        return f"{v:g}"
    return str(v)


def row_to_sentence(year, r):
    parts = []
    for key, label, unit in LABELS:
        val = r.get(key)
        if val is None:
            continue
        s = fmt_num(val)
        parts.append(f"{label}{s}{unit}")
    for key, label in DATES:
        val = r.get(key)
        if val:
            parts.append(f"{label}{val}")
    if not parts:
        return None
    name = r.get("variety") or f"序号{r.get('seq')}"
    return f"- **{name}**（{year} 年，序号 {r.get('seq')}）：" + "，".join(parts) + "。"


def main():
    per_file = 300
    if "--per-file" in sys.argv:
        i = sys.argv.index("--per-file")
        per_file = int(sys.argv[i + 1])

    os.makedirs(OUT_DIR, exist_ok=True)
    for old in os.listdir(OUT_DIR):
        if old.endswith(".md"):
            os.remove(os.path.join(OUT_DIR, old))

    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute("SELECT year, COUNT(*) n FROM traits GROUP BY year ORDER BY year")
    years = cur.fetchall()

    total_lines = 0
    total_files = 0
    for y in years:
        year = y["year"]
        cur.execute("SELECT * FROM traits WHERE year = ? ORDER BY seq", (year,))
        rows = cur.fetchall()

        batch = []
        batch_no = 1
        for r in rows:
            line = row_to_sentence(year, dict(r))
            if line:
                batch.append(line)
            if len(batch) >= per_file:
                write_file(year, batch_no, batch)
                total_files += 1
                total_lines += len(batch)
                batch = []
                batch_no += 1
        if batch:
            write_file(year, batch_no, batch)
            total_files += 1
            total_lines += len(batch)

    conn.close()
    print(f"导出完成：{total_files} 个文件，{total_lines} 条记录")
    print(f"目录：{OUT_DIR}")


def write_file(year, batch_no, lines):
    path = os.path.join(OUT_DIR, f"性状_{year}_{batch_no:02d}.md")
    header = (
        f"# 棉花材料关键性状汇总（{year} 年 第 {batch_no} 批）\n\n"
        f"以下是 {year} 年试验中记录的棉花品种性状，每行一个品种。\n"
        f"数据来源：{year}年棉花材料关键性状汇总表.xlsx\n\n"
    )
    with open(path, "w", encoding="utf-8") as f:
        f.write(header)
        f.write("\n".join(lines))
        f.write("\n")


if __name__ == "__main__":
    main()
