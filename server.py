#!/usr/bin/env python3
"""极简本地服务：静态托管 + 局域网 JSON 状态同步 + 大模型 API 代理（免 CORS）。"""

import base64
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parent
DATA_FILE = ROOT_DIR / "data.json"
LOCAL_CONFIG_FILE = ROOT_DIR / "local_config.json"
DEFAULT_PORT = int(os.environ.get("PORT", "8765"))
DEFAULT_BASE_URL = "https://llm-cr2rjyo76amzss7b.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
DEFAULT_MODEL = "deepseek-v4.1-flash-1017"

SYSTEM_PROMPT = """你是一个帮助家长整理孩子作业的助手。
你会收到微信群里老师发的作业文字，或者教室黑板/作业纸的照片（可能是手写粉笔字、左右多栏排版，或带有“语/数/英作”等简称）。
请准确识别并拆分成清晰、可逐项勾选的作业清单。
规则：
1. 如果是图片，注意识别多栏布局与手写连笔，把同一条作业的换行内容合并完整（例如“背诵Unit4 所有单词下节课听写”是一条英语作业）。
2. 【极其重要】同一学科下只要有多个不同任务（例如标了 1. 2. 3. 或用分号隔开的两件事），必须拆成多条独立的 JSON 对象！绝对禁止把“1.卷子剩下部分；2.预习P47”合并在同一条 title 里；并且去掉 title 开头多余的“1.”“2、”序号。
3. 过滤掉问候语、无关通知、纯签字提醒（但如“预习P47（带圆规、直尺）”这种附带学具提示的作业要完整保留）。
4. 每条作业归类到学科：语文、数学、英语、科学、其他（“语”归语文，“数”归数学，“英/英作”归英语）。
5. 为每项作业给出合理的预计完成时间（estimatedMinutes，整数，通常 5~45 分钟）。
6. 严格只返回 JSON 对象，不要包含 Markdown 代码块或任何多余解释，格式如下：
{"tasks":[{"subject":"数学","title":"卷子剩下部分","estimatedMinutes":25},{"subject":"数学","title":"预习P47（带圆规、直尺）","estimatedMinutes":15}]}"""


def read_state():
    if not DATA_FILE.exists():
        return None
    try:
        return json.loads(DATA_FILE.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


def write_state(payload: dict):
    tmp = DATA_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(DATA_FILE)


def read_local_config():
    cfg = {
        "baseUrl": os.environ.get("HW_BASE_URL", DEFAULT_BASE_URL),
        "model": os.environ.get("HW_MODEL", DEFAULT_MODEL),
        "apiKey": os.environ.get("HW_API_KEY", ""),
    }
    if LOCAL_CONFIG_FILE.exists():
        try:
            saved = json.loads(LOCAL_CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                for k in ("baseUrl", "model", "apiKey"):
                    if saved.get(k):
                        cfg[k] = str(saved[k]).strip()
        except (json.JSONDecodeError, OSError):
            pass
    return cfg


def write_local_config(payload: dict):
    cfg = read_local_config()
    for k in ("baseUrl", "model", "apiKey"):
        if k in payload and payload[k] is not None:
            cfg[k] = str(payload[k]).strip()
    tmp = LOCAL_CONFIG_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(LOCAL_CONFIG_FILE)


def detect_image_mime(raw: bytes):
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def append_tasks_to_today(tasks: list, mode: str = "append"):
    today = datetime.now().strftime("%Y-%m-%d")
    now_ms = int(time.time() * 1000)
    state = read_state() or {
        "updatedAt": 0,
        "einkMode": False,
        "stars": 0,
        "rewardLogs": [],
        "days": {},
    }
    state.setdefault("days", {})
    new_items = []
    for idx, t in enumerate(tasks):
        new_items.append(
            {
                "id": f"t_{now_ms}_{idx}",
                "subject": t.get("subject", "其他"),
                "title": t.get("title", ""),
                "estimatedMinutes": int(t.get("estimatedMinutes", 20)),
                "status": "todo",
                "elapsedSeconds": 0,
                "runningStartedAt": None,
                "completedAt": None,
                "earnedStars": 0,
            }
        )
    if mode == "replace":
        state["days"][today] = new_items
    else:
        state["days"][today] = state["days"].get(today, []) + new_items
    state["updatedAt"] = now_ms
    write_state(state)
    return today, new_items


def split_combined_title(title: str):
    """兜底拆分被模型合并在同一条里的编号子任务（如 '1.xxx；2.yyy'）。"""
    parts = re.split(r"(?:[;；\n]+\s*|\s+)(?=[1-9][.、)）])", title.strip())
    cleaned = []
    for p in parts:
        item = re.sub(r"^[0-9]+[.、)）\s]+", "", p.strip()).strip(" ;；")
        if item:
            cleaned.append(item)
    return cleaned or [title.strip()]


def extract_json_tasks(raw_text: str):
    """容错提取模型返回的 JSON 中的 tasks 数组。"""
    text = raw_text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 2:
            text = "\n".join(lines[1:-1] if lines[-1].strip().startswith("```") else lines[1:]).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        text = text[start : end + 1]
    data = json.loads(text)
    tasks = data.get("tasks", [])
    cleaned = []
    for item in tasks:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title", "")).strip()
        if not title:
            continue
        subject = str(item.get("subject", "其他")).strip() or "其他"
        try:
            est = int(item.get("estimatedMinutes", 20))
        except (TypeError, ValueError):
            est = 20
        est = max(1, min(180, est))
        sub_titles = split_combined_title(title)
        per_est = max(5, round(est / len(sub_titles)))
        for sub_title in sub_titles:
            cleaned.append({"subject": subject, "title": sub_title, "estimatedMinutes": per_est})
    return cleaned


def build_user_content(text: str, image_data_url: str = "", image_data_urls=None, existing_tasks=None):
    images = [u for u in (image_data_urls or []) if u]
    if image_data_url and image_data_url not in images:
        images.insert(0, image_data_url)

    prompt_text = (text or "").strip()
    if existing_tasks:
        existing_lines = "\n".join(f"- {t.get('subject', '其他')}：{t.get('title', '')}" for t in existing_tasks)
        prompt_text = f"{prompt_text}\n\n【今日已有作业（请勿重复返回）】\n{existing_lines}".strip()

    if not images:
        return prompt_text
    parts = [
        {
            "type": "text",
            "text": prompt_text or "请识别这些作业图片中的全部作业内容，并按学科逐条拆分成清单。",
        }
    ]
    for img_url in images:
        parts.append({"type": "image_url", "image_url": {"url": img_url}})
    return parts


def normalize_title_key(subject: str, title: str):
    norm_sub = str(subject or "其他").strip()
    norm_title = re.sub(r"[\s，。、；：！？,.!?;:()（）《》\"'`·\-]+", "", str(title or "").lower())
    return f"{norm_sub}::{norm_title}"


def deduplicate_tasks(new_tasks, existing_tasks=None):
    seen = {normalize_title_key(t.get("subject"), t.get("title")) for t in (existing_tasks or []) if t.get("title")}
    out = []
    for t in new_tasks or []:
        key = normalize_title_key(t.get("subject"), t.get("title"))
        if not t.get("title") or key in seen:
            continue
        seen.add(key)
        out.append(t)
    return out


def call_llm_parse(text: str, base_url: str, api_key: str, model: str, image_data_url: str = "", image_data_urls=None, existing_tasks=None):
    if not base_url or not api_key or not model:
        raise ValueError("缺少 API 配置（Base URL / API Key / Model）")
    url = base_url.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = f"{url}/chat/completions"

    body = {
        "model": model,
        "temperature": 0.1,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_content(text, image_data_url, image_data_urls, existing_tasks)},
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        resp_data = json.loads(resp.read().decode("utf-8"))

    content = resp_data["choices"][0]["message"]["content"]
    return deduplicate_tasks(extract_json_tasks(content), existing_tasks)


class HomeworkHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def log_message(self, format, *args):
        # 保持控制台清爽，仅打印 API 异常或显式日志
        pass

    def _send_json(self, status: int, payload: dict):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_raw_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 15 * 1024 * 1024:
            raise ValueError("请求体为空或过大（上限 15MB）")
        return self.rfile.read(length)

    def _read_json_body(self):
        return json.loads(self._read_raw_body().decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            state = read_state()
            self._send_json(200, {"ok": True, "state": state})
            return
        if parsed.path == "/api/health":
            cfg = read_local_config()
            self._send_json(200, {"ok": True, "hasServerApiKey": bool(cfg.get("apiKey"))})
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            try:
                body = self._read_json_body()
                if not isinstance(body, dict) or "state" not in body:
                    raise ValueError("缺少 state 字段")
                write_state(body["state"])
                self._send_json(200, {"ok": True})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/api/config":
            try:
                body = self._read_json_body()
                write_local_config(body)
                self._send_json(200, {"ok": True})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/api/parse":
            try:
                body = self._read_json_body()
                text = str(body.get("text", "")).strip()
                image_data_url = str(body.get("imageDataUrl", "")).strip()
                image_data_urls = [str(u).strip() for u in (body.get("imageDataUrls") or []) if str(u).strip()]
                existing_tasks = body.get("existingTasks") or []
                if not text and not image_data_url and not image_data_urls:
                    raise ValueError("请提供作业文字或上传作业图片")
                cfg = read_local_config()
                tasks = call_llm_parse(
                    text=text,
                    base_url=str(body.get("baseUrl") or cfg["baseUrl"]).strip(),
                    api_key=str(body.get("apiKey") or cfg["apiKey"]).strip(),
                    model=str(body.get("model") or cfg["model"]).strip(),
                    image_data_url=image_data_url,
                    image_data_urls=image_data_urls,
                    existing_tasks=existing_tasks,
                )
                self._send_json(200, {"ok": True, "tasks": tasks})
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="ignore")[:300]
                self._send_json(502, {"ok": False, "error": f"大模型接口返回 {exc.code}: {detail}"})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/api/shortcut/upload":
            try:
                qs = parse_qs(parsed.query)
                mode = (qs.get("mode", ["append"])[0] or "append").strip()
                raw = self._read_raw_body()
                ctype = (self.headers.get("Content-Type") or "").lower()
                text = ""
                image_data_url = ""
                if "application/json" in ctype:
                    body = json.loads(raw.decode("utf-8"))
                    text = str(body.get("text", "")).strip()
                    img_b64 = str(body.get("imageBase64", "")).strip()
                    if img_b64:
                        image_data_url = img_b64 if img_b64.startswith("data:") else f"data:image/jpeg;base64,{img_b64}"
                    mode = str(body.get("mode", mode)).strip()
                else:
                    # 兼容 iPhone 快捷指令「请求体 = 文件」直接传原始图片二进制
                    mime = detect_image_mime(raw)
                    b64 = base64.b64encode(raw).decode("ascii")
                    image_data_url = f"data:{mime};base64,{b64}"

                cfg = read_local_config()
                api_key = (self.headers.get("X-API-Key") or qs.get("key", [""])[0] or cfg["apiKey"]).strip()
                base_url = (self.headers.get("X-Base-URL") or cfg["baseUrl"]).strip()
                model = (self.headers.get("X-Model") or cfg["model"]).strip()
                if not api_key:
                    raise ValueError("本机尚未保存 API Key：请先在网页「设置」点一次保存配置")

                tasks = call_llm_parse(
                    text=text,
                    base_url=base_url,
                    api_key=api_key,
                    model=model,
                    image_data_url=image_data_url,
                )
                if not tasks:
                    raise ValueError("未能从图片中识别出作业条目，请换一张清晰图片重试")

                today, saved_items = append_tasks_to_today(tasks, mode=mode)
                lines = [f"已同步 {len(saved_items)} 项到 iPad（{today}）："]
                for item in saved_items:
                    lines.append(f"• {item['subject']}：{item['title']}")
                self._send_json(200, {"ok": True, "count": len(saved_items), "tasks": saved_items, "summary": "\n".join(lines)})
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="ignore")[:300]
                self._send_json(502, {"ok": False, "error": f"大模型接口返回 {exc.code}: {detail}"})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})


def get_lan_ip():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    server = ThreadingHTTPServer(("0.0.0.0", port), HomeworkHandler)
    lan_ip = get_lan_ip()
    print(f"作业看板服务已启动：")
    print(f"  本机访问：http://127.0.0.1:{port}")
    print(f"  iPad/手机同一 Wi-Fi 访问：http://{lan_ip}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止")
        server.server_close()


if __name__ == "__main__":
    main()
