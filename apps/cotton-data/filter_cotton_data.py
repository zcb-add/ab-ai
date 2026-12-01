"""
title: 棉花数据引用
author: lab-ai
version: 1.0.0
required_open_webui_version: 0.6.0
description: 提问时自动查询实验室棉花性状数据库，把查询结果作为上下文交给模型
"""

import json

import aiohttp
from pydantic import BaseModel, Field


class Filter:
    class Valves(BaseModel):
        api_url: str = Field(
            default="http://127.0.0.1:18083/api/lookup",
            description="棉花问数服务的 /api/lookup 地址",
        )
        enable: bool = Field(default=True, description="总开关")
        min_question_len: int = Field(default=6, description="问题短于这个长度就不查库")
        max_rows: int = Field(default=20, description="注入的最大行数")

    def __init__(self):
        self.valves = self.Valves()
        self.toggle = False

    async def inlet(self, body: dict, __request__=None, __user__=None, **kwargs) -> dict:
        """
        为什么要在服务端做：浏览器发来的请求里 messages 是空的（只带 chat_id 和
        user_message），Open WebUI 会从数据库重建消息列表。网关层改写请求体拿不到
        真实对话，只有 Filter 能在消息组装完成后注入。
        """
        if not self.valves.enable:
            return body

        # 网关会带 x-lab-data 头：0 表示用户关掉了「数据查询」胶囊
        if __request__ is not None:
            try:
                if __request__.headers.get("x-lab-data") == "0":
                    return body
            except Exception:
                pass

        messages = body.get("messages") or []
        question = ""
        for msg in reversed(messages):
            if msg.get("role") != "user":
                continue
            content = msg.get("content")
            if isinstance(content, str):
                question = content
            elif isinstance(content, list):
                question = " ".join(
                    part.get("text", "") for part in content if isinstance(part, dict)
                )
            break

        question = (question or "").strip()
        if len(question) < self.valves.min_question_len:
            return body

        try:
            timeout = aiohttp.ClientTimeout(total=60)
            async with aiohttp.ClientSession(timeout=timeout) as session:
                async with session.post(self.valves.api_url, json={"question": question}) as resp:
                    if resp.status != 200:
                        return body
                    data = await resp.json()
        except Exception:
            return body

        rows = (data.get("rows") or [])[: self.valves.max_rows]
        if not rows:
            print(f"[cotton-filter] no rows for q={question[:40]!r}")
            return body

        print(f"[cotton-filter] inject rows={len(rows)} q={question[:40]!r}")

        context = (
            "【实验室棉花性状数据查询结果】\n"
            f"查询口径：{data.get('note') or '按问题自动筛选'}\n"
            f"实际执行的 SQL：{data.get('sql')}\n"
            f"结果（{len(rows)} 行）：\n{json.dumps(rows, ensure_ascii=False)}\n\n"
            "请优先依据上面的数据回答，必要时用表格呈现，并说明数据来自哪一年、口径是什么。"
            "如果数据不足以回答，就直接说明，不要编造。"
        )

        messages = list(messages)
        messages.insert(0, {"role": "system", "content": context})
        body["messages"] = messages
        return body
