/**
 * sqlite-snapshot.mjs —— 给运行中的 SQLite 做一致性快照
 *
 * 为什么需要它：服务运行时会独占数据库文件，直接复制/压缩可能失败或得到
 * 撕裂的副本。`VACUUM INTO` 由 SQLite 自身保证一致性，且不需要停服务。
 *
 * 用法：node sqlite-snapshot.mjs <源数据库> <目标文件>
 */
import { DatabaseSync } from 'node:sqlite';

const [, , src, dest] = process.argv;
if (!src || !dest) {
  console.error('用法: node sqlite-snapshot.mjs <源数据库> <目标文件>');
  process.exit(1);
}

// SQLite 的 SQL 字符串里用正斜杠，避免 Windows 反斜杠转义问题
const target = dest.replace(/\\/g, '/').replace(/'/g, "''");

const db = new DatabaseSync(src, { readOnly: false });
try {
  db.exec(`VACUUM INTO '${target}'`);
  console.log(`snapshot ok: ${src} -> ${dest}`);
} finally {
  db.close();
}
