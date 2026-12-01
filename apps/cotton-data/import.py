#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
import.py —— 把 F:\\知识库 下 4 年的棉花性状 Excel 导入 SQLite

产出：
  data/cotton.db
    traits      所有年份合并的宽表（year + seq + variety + 各性状列）
    field_dict  字段说明（来自每个 Excel 的「字段说明」工作表）

用法：
  python import.py
"""
import os
import sqlite3
import sys
from datetime import datetime

import openpyxl

SRC_CANDIDATES = [r"D:\lab-ai\knowledge", r"F:\知识库"]
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
DB_PATH = os.path.join(OUT_DIR, "cotton.db")


def pick_src_dir():
    """优先用项目内的副本，找不到再回退到 F 盘原始目录"""
    for path in SRC_CANDIDATES:
        if not os.path.isdir(path):
            continue
        if any(f.endswith(".xlsx") for f in os.listdir(path)):
            return path
    return SRC_CANDIDATES[-1]


SRC_DIR = pick_src_dir()

# 中文列名 -> 英文字段名（生成 SQL 时更好用）
FIELD_MAP = {
    "序号": ("seq", "INTEGER"),
    "品种名称": ("variety", "TEXT"),
    "出苗期": ("emergence_date", "TEXT"),
    "现蕾期": ("squaring_date", "TEXT"),
    "开花期": ("flowering_date", "TEXT"),
    "吐絮期": ("boll_opening_date", "TEXT"),
    "生育期(天)": ("growth_days", "REAL"),
    "株型": ("plant_type", "REAL"),
    "株高(cm)": ("plant_height_cm", "REAL"),
    "植株色素腺体": ("pigment_gland", "REAL"),
    "茎色": ("stem_color", "REAL"),
    "主茎硬度": ("stem_hardness", "REAL"),
    "茎毛多少": ("stem_hair", "REAL"),
    "叶片形状": ("leaf_shape", "REAL"),
    "叶片颜色": ("leaf_color", "REAL"),
    "铃重(g)": ("boll_weight_g", "REAL"),
    "衣分(%)": ("lint_percent", "REAL"),
    "总铃数(个)": ("total_bolls", "REAL"),
    "吐絮铃数(个)": ("opened_bolls", "REAL"),
    "僵铃数(个)": ("deformed_bolls", "REAL"),
    "产量(kg/区)": ("yield_kg_plot", "REAL"),
    "上半部平均长度(mm)": ("fiber_upper_half_mm", "REAL"),
    "整齐度指数(%)": ("fiber_uniformity", "REAL"),
    "断裂比强度(cN/tex)": ("fiber_strength", "REAL"),
    "马克隆值": ("micronaire", "REAL"),
    "伸长率(%)": ("fiber_elongation", "REAL"),
    "第一果枝节位(节)": ("first_fruit_branch_node", "REAL"),
    "果枝数(台/株)": ("fruit_branches_per_plant", "REAL"),
    "单株铃数(个/株)": ("bolls_per_plant", "REAL"),
    "单铃重(g)": ("boll_weight_single_g", "REAL"),
    "小区产量(kg)": ("plot_yield_kg", "REAL"),
    "折合亩产(kg/亩)": ("yield_per_mu_kg", "REAL"),
    "籽指(g)": ("seed_index_g", "REAL"),
    "霜前花率(%)": ("pre_frost_percent", "REAL"),
    "僵瓣率(%)": ("deformed_boll_percent", "REAL"),
}


def norm(value, sqltype):
    """把单元格值转成能入库的类型"""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if sqltype == "REAL":
        if isinstance(value, (int, float)):
            return float(value)
        text = str(value).strip()
        if not text:
            return None
        try:
            return float(text)
        except ValueError:
            return None
    text = str(value).strip()
    return text or None


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(DB_PATH):
        os.remove(DB_PATH)

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 宽表：列 = 年份 + 全部字段的并集
    columns = ["year INTEGER NOT NULL", "source_file TEXT"]
    seen = set()
    for zh, (en, t) in FIELD_MAP.items():
        if en in seen:
            continue
        seen.add(en)
        columns.append(f'"{en}" {t}')
    cur.execute(f'CREATE TABLE traits ({", ".join(columns)})')
    cur.execute("CREATE TABLE field_dict (year TEXT, field TEXT, unit TEXT, source TEXT)")

    total = 0
    for year in ["2022", "2023", "2024", "2025"]:
        name = f"{year}年棉花材料关键性状汇总表.xlsx"
        path = os.path.join(SRC_DIR, name)
        if not os.path.exists(path):
            print(f"  跳过（不存在）: {name}")
            continue

        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)

        # 主表
        ws = wb.worksheets[0]
        rows = ws.iter_rows(values_only=True)
        header = [str(c).strip() if c is not None else "" for c in next(rows)]

        # 表头中文 -> 英文字段
        col_keys = []
        for h in header:
            entry = FIELD_MAP.get(h)
            col_keys.append(entry[0] if entry else None)

        inserted = 0
        for row in rows:
            if row is None:
                continue
            values = {}
            for idx, cell in enumerate(row):
                if idx >= len(col_keys) or not col_keys[idx]:
                    continue
                key = col_keys[idx]
                sqltype = FIELD_MAP[[zh for zh, (en, _t) in FIELD_MAP.items() if en == key][0]][1]
                values[key] = norm(cell, sqltype)

            if not values.get("variety") and values.get("seq") is None:
                continue  # 空行或备注行

            values["year"] = int(year)
            values["source_file"] = name

            cols = list(values.keys())
            placeholders = ",".join("?" for _ in cols)
            cur.execute(
                f'INSERT INTO traits ({",".join(chr(34) + c + chr(34) for c in cols)}) VALUES ({placeholders})',
                [values[c] for c in cols],
            )
            inserted += 1

        # 字段说明
        if len(wb.worksheets) > 1:
            ws2 = wb.worksheets[1]
            rows2 = ws2.iter_rows(values_only=True)
            try:
                next(rows2)  # 跳过表头
            except StopIteration:
                pass
            for r in rows2:
                if not r or not r[0]:
                    continue
                cur.execute(
                    "INSERT INTO field_dict (year, field, unit, source) VALUES (?,?,?,?)",
                    (year, str(r[0]).strip(),
                     str(r[1]).strip() if len(r) > 1 and r[1] else "",
                     str(r[2]).strip() if len(r) > 2 and r[2] else ""),
                )

        wb.close()
        print(f"  {year}: 导入 {inserted} 行")
        total += inserted

    cur.execute("CREATE INDEX idx_traits_variety ON traits(variety)")
    cur.execute("CREATE INDEX idx_traits_year ON traits(year)")

    # 清洗视图：把明显不可能的值置空，但不删行，避免丢失同一行的其他字段
    cur.execute("""
        CREATE VIEW traits_clean AS
        SELECT
          year, seq, variety,
          CASE WHEN lint_percent      BETWEEN 25 AND 55  THEN lint_percent      END AS lint_percent,
          CASE WHEN growth_days       BETWEEN 80 AND 200 THEN growth_days       END AS growth_days,
          CASE WHEN plant_height_cm   BETWEEN 20 AND 150 THEN plant_height_cm   END AS plant_height_cm,
          CASE WHEN boll_weight_single_g BETWEEN 2 AND 10 THEN boll_weight_single_g END AS boll_weight_single_g,
          CASE WHEN boll_weight_g     BETWEEN 2 AND 10   THEN boll_weight_g     END AS boll_weight_g,
          CASE WHEN fiber_strength    BETWEEN 15 AND 50  THEN fiber_strength    END AS fiber_strength,
          CASE WHEN fiber_upper_half_mm BETWEEN 20 AND 40 THEN fiber_upper_half_mm END AS fiber_upper_half_mm,
          CASE WHEN micronaire        BETWEEN 2 AND 7    THEN micronaire        END AS micronaire,
          emergence_date, squaring_date, flowering_date, boll_opening_date,
          plant_type, pigment_gland, stem_color, stem_hardness, stem_hair,
          leaf_shape, leaf_color, total_bolls, opened_bolls, deformed_bolls,
          yield_kg_plot, fiber_uniformity, fiber_elongation,
          first_fruit_branch_node, fruit_branches_per_plant, bolls_per_plant,
          plot_yield_kg, yield_per_mu_kg, seed_index_g,
          pre_frost_percent, deformed_boll_percent, source_file
        FROM traits
    """)

    # 导出异常值清单，方便人工核对原始表格
    outlier_csv = os.path.join(OUT_DIR, "outliers.csv")
    with open(outlier_csv, "w", encoding="utf-8-sig", newline="") as fp:
        import csv as _csv
        w = _csv.writer(fp)
        w.writerow(["year", "seq", "variety", "field", "value", "normal_range"])
        checks = [
            ("lint_percent", 25, 55, "25-55%"),
            ("growth_days", 80, 200, "80-200天"),
            ("plant_height_cm", 20, 150, "20-150cm"),
            ("boll_weight_single_g", 2, 10, "2-10g"),
            ("fiber_strength", 15, 50, "15-50cN/tex"),
            ("micronaire", 2, 7, "2-7"),
        ]
        for field, lo, hi, label in checks:
            cur.execute(
                f"SELECT year, seq, variety, {field} FROM traits "
                f"WHERE {field} IS NOT NULL AND ({field} < ? OR {field} > ?)",
                (lo, hi),
            )
            for y, s, v, val in cur.fetchall():
                w.writerow([y, s, v, field, val, label])

    conn.commit()

    cur.execute("SELECT year, COUNT(*) FROM traits GROUP BY year ORDER BY year")
    print("\n各年份行数：")
    for y, n in cur.fetchall():
        print(f"  {y}: {n}")

    cur.execute("SELECT COUNT(DISTINCT variety) FROM traits")
    print(f"品种数（去重）: {cur.fetchone()[0]}")
    cur.execute("SELECT COUNT(*) FROM field_dict")
    print(f"字段说明条数: {cur.fetchone()[0]}")
    print(f"\n数据库: {DB_PATH}")
    conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
