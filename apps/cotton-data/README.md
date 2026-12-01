# cotton-data · 棉花性状问数

把 `F:\知识库` 里 4 年的 Excel 性状表导入 SQLite，用自然语言查数。

- **端口**：18083
- **技术栈**：Python 导入（openpyxl）+ Node 服务（内置 `node:sqlite`），服务侧零第三方依赖
- **依赖**：本机 Ollama（`qwen3:14b`）用于生成 SQL 和总结

## 数据流

```
F:\知识库\*年棉花材料关键性状汇总表.xlsx
        │  import.py（openpyxl）
        ▼
data/cotton.db
   traits        原始宽表（11310 行，4 年）
   traits_clean  清洗视图（超范围数值置 NULL，不删行）
   field_dict    各年「字段说明」表
        │  server.mjs
        ▼
问题 → 模型生成 SQL → 安全校验 → 执行 → 结果交模型总结 → 答案 + SQL
```

## 使用

```bash
# 重新导入（会重建 data/cotton.db，需先停服务）
python import.py

# 启动服务
node server.mjs 18083
```

浏览器打开 `http://<IP>:18083/` 就有个简易输入框。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/schema` | 表结构、字段说明、各年行数 |
| POST | `/api/sql` | `{sql}` 直接执行（只读校验，便于核对） |
| POST | `/api/ask` | `{question}` 自然语言问数，返回 `answer` + `sql` + `rows` |

## 安全设计

- 只允许 `SELECT` / `WITH` 单条语句，显式拒绝写操作
- 强制 `LIMIT`（默认 200 行）
- **返回生成的 SQL**，答案可追溯，不搞黑箱

## 数据质量

导入时会做范围检查，超出物理解释范围的值在 `traits_clean` 里置空（不删行）：

| 字段 | 合理范围 |
|---|---|
| 衣分 | 25–55 % |
| 生育期 | 80–200 天 |
| 株高 | 20–150 cm |
| 单铃重 | 2–10 g |
| 断裂比强度 | 15–50 cN/tex |
| 马克隆值 | 2–7 |

异常明细导出到 `data/outliers.csv`（utf-8-sig，Excel 可直接打开），供人工核对原始表格。

## 已知限制

- 各年采集字段不同（2022 有物候期、2023 有纤维品质、2025 有籽指），跨年比较时很多列是 NULL
- 模型偶尔写错列名，接口会把 SQL 报错原样返回
- 图片数据（`F:\知识库` 下 3000 张 JPG）**不进本服务**，是纯图像，需要视觉模型另行处理
