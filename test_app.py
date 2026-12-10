#!/usr/bin/env python3
"""冒烟与核心逻辑自测。"""

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import server


def test_extract_json_tasks():
    raw = """```json
    {"tasks": [
      {"subject": "数学", "title": "1.卷子剩下部分；2.预习P41（带圆规、直尺）", "estimatedMinutes": 40},
      {"subject": "", "title": "背诵课文", "estimatedMinutes": 999},
      {"subject": "语文", "title": "   ", "estimatedMinutes": 10}
    ]}
    ```"""
    tasks = server.extract_json_tasks(raw)
    assert len(tasks) == 3, tasks
    assert tasks[0] == {"subject": "数学", "title": "卷子剩下部分", "estimatedMinutes": 20}
    assert tasks[1] == {"subject": "数学", "title": "预习P41（带圆规、直尺）", "estimatedMinutes": 20}
    assert tasks[2] == {"subject": "其他", "title": "背诵课文", "estimatedMinutes": 180}


def test_http_endpoints():
    orig_data_file = server.DATA_FILE
    tmp_file = Path(__file__).resolve().parent / ".test_data.json"
    if tmp_file.exists():
        tmp_file.unlink()
    server.DATA_FILE = tmp_file

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.HomeworkHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        base = f"http://127.0.0.1:{port}"
        with urllib.request.urlopen(f"{base}/api/health") as r:
            assert json.loads(r.read())["ok"] is True

        sample_state = {"updatedAt": 123456, "stars": 3, "days": {"2026-12-10": []}}
        req = urllib.request.Request(
            f"{base}/api/state",
            data=json.dumps({"state": sample_state}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as r:
            assert json.loads(r.read())["ok"] is True

        with urllib.request.urlopen(f"{base}/api/state") as r:
            loaded = json.loads(r.read())["state"]
            assert loaded == sample_state

        # 缺少 API Key 应返回 400
        bad_req = urllib.request.Request(
            f"{base}/api/parse",
            data=json.dumps({"text": "数学：口算1页"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            urllib.request.urlopen(bad_req)
            raise AssertionError("预期应抛出 400")
        except urllib.error.HTTPError as e:
            assert e.code == 400
    finally:
        httpd.shutdown()
        httpd.server_close()
        server.DATA_FILE = orig_data_file
        if tmp_file.exists():
            tmp_file.unlink()


def test_build_user_content():
    assert server.build_user_content("数学：口算") == "数学：口算"
    parts = server.build_user_content("", "data:image/jpeg;base64,abc")
    assert isinstance(parts, list) and len(parts) == 2
    assert parts[1]["type"] == "image_url"
    assert parts[1]["image_url"]["url"] == "data:image/jpeg;base64,abc"


def test_shortcut_upload():
    orig_data = server.DATA_FILE
    orig_cfg = server.LOCAL_CONFIG_FILE
    orig_call = server.call_llm_parse
    tmp_data = Path(__file__).resolve().parent / ".test_shortcut_data.json"
    tmp_cfg = Path(__file__).resolve().parent / ".test_shortcut_cfg.json"
    for p in (tmp_data, tmp_cfg):
        if p.exists():
            p.unlink()
    server.DATA_FILE = tmp_data
    server.LOCAL_CONFIG_FILE = tmp_cfg

    def fake_parse(text, base_url, api_key, model, image_data_url=""):
        assert api_key == "test-key"
        assert image_data_url.startswith("data:image/png;base64,")
        return [
            {"subject": "语文", "title": "抄作文至⑤本", "estimatedMinutes": 20},
            {"subject": "数学", "title": "卷子剩下部分", "estimatedMinutes": 25},
        ]

    server.call_llm_parse = fake_parse
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.HomeworkHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        base = f"http://127.0.0.1:{port}"
        cfg_req = urllib.request.Request(
            f"{base}/api/config",
            data=json.dumps({"apiKey": "test-key"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(cfg_req) as r:
            assert json.loads(r.read())["ok"] is True

        # 模拟 iPhone 快捷指令以原始 PNG 二进制流提交
        fake_png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
        up_req = urllib.request.Request(
            f"{base}/api/shortcut/upload",
            data=fake_png,
            headers={"Content-Type": "image/png"},
            method="POST",
        )
        with urllib.request.urlopen(up_req) as r:
            res = json.loads(r.read())
            assert res["ok"] is True
            assert res["count"] == 2
            assert "抄作文至⑤本" in res["summary"]

        with urllib.request.urlopen(f"{base}/api/state") as r:
            st = json.loads(r.read())["state"]
            day_tasks = next(iter(st["days"].values()))
            assert len(day_tasks) == 2
    finally:
        httpd.shutdown()
        httpd.server_close()
        server.DATA_FILE = orig_data
        server.LOCAL_CONFIG_FILE = orig_cfg
        server.call_llm_parse = orig_call
        for p in (tmp_data, tmp_cfg):
            if p.exists():
                p.unlink()


if __name__ == "__main__":
    test_extract_json_tasks()
    test_build_user_content()
    test_http_endpoints()
    test_shortcut_upload()
    print("所有自测通过！")
