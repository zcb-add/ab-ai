#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
create-users.py —— 批量创建 Open WebUI 账号

用法（必须用 open-webui 自带的 Python，它装了 bcrypt）：
  C:\\Users\\ASUS\\AppData\\Roaming\\uv\\tools\\open-webui\\Scripts\\python.exe ^
      D:\\lab-ai\\scripts\\create-users.py            # 正式执行
  ... create-users.py --dry-run                      # 只预览，不写库

输入：D:\\lab-ai\\accounts.csv（UTF-8，逗号分隔，每行一个人）
  name,email,password
  张三,20230101@lab,
  李四,20230102@lab,

  - name      显示名，可空（默认取邮箱前缀）
  - email     登录用，必须唯一
  - password  留空则用下面的 DEFAULT_PASSWORD

已存在的邮箱会自动跳过，可反复运行。
"""
import csv
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timezone

import bcrypt

DB = r"D:\lab-ai\open-webui\data\webui.db"
CSV = r"D:\lab-ai\accounts.csv"
DEFAULT_PASSWORD = "Lab@2026"
ROLE = "user"


def now_ts():
    return int(datetime.now(timezone.utc).timestamp())


def main():
    dry = "--dry-run" in sys.argv

    if not os.path.exists(CSV):
        print(f"[ERROR] 找不到 {CSV}")
        print("        先按 name,email,password 三列建好这个文件")
        return 1

    rows = []
    with open(CSV, "r", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            email = (row.get("email") or "").strip()
            if not email:
                continue
            name = (row.get("name") or "").strip() or email.split("@")[0]
            pwd = (row.get("password") or "").strip() or DEFAULT_PASSWORD
            rows.append((name, email, pwd))

    if not rows:
        print("[ERROR] CSV 里没有有效数据")
        return 1

    conn = sqlite3.connect(DB)
    cur = conn.cursor()

    created = skipped = 0
    for name, email, pwd in rows:
        cur.execute("SELECT 1 FROM user WHERE email = ?", (email,))
        if cur.fetchone():
            print(f"  跳过 {email}（已存在）")
            skipped += 1
            continue

        uid = str(uuid.uuid4())
        ts = now_ts()
        pwd_hash = bcrypt.hashpw(pwd.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")

        if dry:
            print(f"  [预览] {name} <{email}> 密码={pwd}")
            created += 1
            continue

        cur.execute(
            "INSERT INTO user (id, name, email, role, created_at, updated_at, last_active_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (uid, name, email, ROLE, ts, ts, ts),
        )
        cur.execute(
            "INSERT INTO auth (id, email, password, active) VALUES (?, ?, ?, ?)",
            (uid, email, pwd_hash, 1),
        )
        print(f"  创建 {name} <{email}>")
        created += 1

    if not dry:
        conn.commit()
    conn.close()

    print(f"\n完成：创建 {created}，跳过 {skipped}，共 {len(rows)} 条")
    if dry:
        print("（这是预览模式，没有写数据库）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
