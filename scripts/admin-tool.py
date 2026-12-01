#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
admin-tool.py —— Open WebUI 管理员日常操作（命令行）

必须用 open-webui 自带的 Python 运行（它装了 bcrypt）：
  C:\\Users\\ASUS\\AppData\\Roaming\\uv\\tools\\open-webui\\Scripts\\python.exe D:\\lab-ai\\scripts\\admin-tool.py <命令>

命令：
  stats                          查看所有账号：聊天数、消息数、最后活跃、是否启用
  reset-password <账号> [密码]    重置密码（不给密码则重置为 Lab@2026）
  disable <账号>                  停用账号（保留数据，禁止登录）
  enable <账号>                   恢复账号
  delete <账号> --yes             彻底删除账号及其聊天记录

账号写法：lab07 或 lab07@lab 或完整邮箱都行。
"""
import json
import sqlite3
import sys
import uuid
from datetime import datetime, timezone

import bcrypt

DB = r"D:\lab-ai\open-webui\data\webui.db"
DEFAULT_PASSWORD = "Lab@2026"


def open_db():
    return sqlite3.connect(DB)


def resolve(cur, who):
    """把 lab07 / lab07@lab / 完整邮箱 解析成用户行"""
    candidates = [who, who + "@lab"]
    for email in candidates:
        cur.execute("SELECT id, email, name, role FROM user WHERE email = ?", (email,))
        row = cur.fetchone()
        if row:
            return row
    # 再按前缀模糊匹配一次
    cur.execute("SELECT id, email, name, role FROM user WHERE email LIKE ?", (who + "%",))
    rows = cur.fetchall()
    if len(rows) == 1:
        return rows[0]
    return None


def fmt_time(ts):
    if not ts:
        return "从未"
    return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")


def cmd_stats(cur):
    cur.execute("""
        SELECT u.email, u.name, u.role, u.last_active_at,
               (SELECT active FROM auth a WHERE a.id = u.id) AS active,
               (SELECT COUNT(*) FROM chat c WHERE c.user_id = u.id) AS chats,
               (SELECT COUNT(*) FROM chat_message m WHERE m.user_id = u.id AND m.role = 'user') AS msgs
        FROM user u
        ORDER BY u.role DESC, u.email
    """)
    rows = cur.fetchall()
    print(f"{'账号':<18}{'显示名':<10}{'角色':<7}{'状态':<6}{'对话':>5}{'提问':>5}  最后活跃")
    print("-" * 78)
    for email, name, role, last, active, chats, msgs in rows:
        state = "启用" if active else "停用"
        print(f"{email:<18}{name or '':<10}{role:<7}{state:<6}{chats:>5}{msgs:>5}  {fmt_time(last)}")

    never = [r[0] for r in rows if not r[3]]
    print()
    print(f"共 {len(rows)} 个账号；从未登录 {len(never)} 个" + (("：" + "、".join(never)) if never else ""))


def cmd_reset(cur, conn, who, new_password):
    row = resolve(cur, who)
    if not row:
        print(f"[ERROR] 找不到账号：{who}")
        return 1
    uid, email, name, role = row
    pwd = new_password or DEFAULT_PASSWORD
    hashed = bcrypt.hashpw(pwd.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")
    cur.execute("UPDATE auth SET password = ? WHERE id = ?", (hashed, uid))
    cur.execute("DELETE FROM auth_session WHERE user_id = ?", (uid,))
    conn.commit()
    print(f"已重置 {email}（{name}）的密码为：{pwd}")
    print("该账号已有的登录会话已全部失效。")
    return 0


def set_active(cur, conn, who, active):
    row = resolve(cur, who)
    if not row:
        print(f"[ERROR] 找不到账号：{who}")
        return 1
    uid, email, name, role = row
    if role == "admin" and not active:
        print("[ERROR] 拒绝停用管理员账号，避免把自己锁在外面")
        return 1
    cur.execute("UPDATE auth SET active = ? WHERE id = ?", (1 if active else 0, uid))
    if not active:
        cur.execute("DELETE FROM auth_session WHERE user_id = ?", (uid,))
    conn.commit()
    print(f"{'已启用' if active else '已停用'} {email}（{name}）")
    return 0


def cmd_delete(cur, conn, who, confirmed):
    row = resolve(cur, who)
    if not row:
        print(f"[ERROR] 找不到账号：{who}")
        return 1
    uid, email, name, role = row
    if role == "admin":
        print("[ERROR] 拒绝删除管理员账号")
        return 1
    if not confirmed:
        print(f"将删除 {email} 及其全部聊天记录，确认请加 --yes")
        return 1
    cur.execute("DELETE FROM chat_message WHERE user_id = ?", (uid,))
    cur.execute("DELETE FROM chat WHERE user_id = ?", (uid,))
    cur.execute("DELETE FROM auth_session WHERE user_id = ?", (uid,))
    cur.execute("DELETE FROM auth WHERE id = ?", (uid,))
    cur.execute("DELETE FROM user WHERE id = ?", (uid,))
    conn.commit()
    print(f"已删除 {email}")
    return 0


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 1

    cmd = argv[1]
    args = [a for a in argv[2:] if not a.startswith("--")]
    flags = [a for a in argv[2:] if a.startswith("--")]

    conn = open_db()
    cur = conn.cursor()
    try:
        if cmd == "stats":
            cmd_stats(cur)
            return 0
        if cmd in ("reset-password", "disable", "enable", "delete"):
            if not args:
                print(f"[ERROR] 用法：{cmd} <账号>")
                return 1
            if cmd == "reset-password":
                return cmd_reset(cur, conn, args[0], args[1] if len(args) > 1 else None)
            if cmd == "disable":
                return set_active(cur, conn, args[0], False)
            if cmd == "enable":
                return set_active(cur, conn, args[0], True)
            if cmd == "delete":
                return cmd_delete(cur, conn, args[0], "--yes" in flags)
        print(f"[ERROR] 未知命令：{cmd}")
        print(__doc__)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
