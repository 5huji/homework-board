import {
  STATE_KV_KEY,
  bytesToBase64,
  callLlmParse,
  deduplicateTasks,
  detectImageMime,
  getApiConfig,
  getTodayKeyBeijing,
  jsonResponse,
} from "../../_shared.js";

export async function onRequestPost({ request, env }) {
  if (!env.HOMEWORK_KV) {
    return jsonResponse({ ok: false, error: "尚未在 Cloudflare Pages 绑定 HOMEWORK_KV 命名空间" }, 500);
  }
  try {
    const url = new URL(request.url);
    let mode = (url.searchParams.get("mode") || "append").trim();
    const ctype = (request.headers.get("Content-Type") || "").toLowerCase();

    let text = "";
    const imageDataUrls = [];

    if (ctype.includes("application/json")) {
      const body = await request.json();
      text = String(body.text || "").trim();
      const imgB64 = String(body.imageBase64 || "").trim();
      if (imgB64) {
        imageDataUrls.push(imgB64.startsWith("data:") ? imgB64 : `data:image/jpeg;base64,${imgB64}`);
      }
      if (Array.isArray(body.imageDataUrls)) {
        for (const item of body.imageDataUrls) {
          const s = String(item || "").trim();
          if (s) imageDataUrls.push(s.startsWith("data:") ? s : `data:image/jpeg;base64,${s}`);
        }
      }
      if (body.mode) mode = String(body.mode).trim();
    } else if (ctype.includes("multipart/form-data")) {
      const form = await request.formData();
      for (const [, val] of form.entries()) {
        if (typeof val === "string") {
          const s = val.trim();
          if (s) text = text ? `${text}\n${s}` : s;
        } else if (val && typeof val.arrayBuffer === "function") {
          const buf = new Uint8Array(await val.arrayBuffer());
          if (buf.length > 0) {
            const mime = val.type && val.type.startsWith("image/") ? val.type : detectImageMime(buf);
            imageDataUrls.push(`data:${mime};base64,${bytesToBase64(buf)}`);
          }
        }
      }
    } else if (ctype.startsWith("text/")) {
      text = (await request.text()).trim();
    } else {
      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.length === 0) {
        return jsonResponse({ ok: false, error: "未收到图片或文字内容" }, 400);
      }
      const mime = detectImageMime(buf);
      imageDataUrls.push(`data:${mime};base64,${bytesToBase64(buf)}`);
    }

    if (!text && imageDataUrls.length === 0) {
      return jsonResponse({ ok: false, error: "未收到有效的图片或作业文字" }, 400);
    }

    const today = getTodayKeyBeijing();
    const state = (await env.HOMEWORK_KV.get(STATE_KV_KEY, { type: "json" })) || {
      updatedAt: 0,
      einkMode: false,
      stars: 0,
      rewardLogs: [],
      days: {},
    };
    state.days = state.days || {};
    const existingTasks = mode === "replace" ? [] : state.days[today] || [];

    const cfg = getApiConfig(env, {
      baseUrl: request.headers.get("X-Base-URL") || "",
      model: request.headers.get("X-Model") || "",
      apiKey: request.headers.get("X-API-Key") || url.searchParams.get("key") || "",
    });

    const parsed = await callLlmParse({ text, imageDataUrls, existingTasks, ...cfg });
    const uniqueNew = deduplicateTasks(parsed, existingTasks);

    if (uniqueNew.length === 0) {
      return jsonResponse({
        ok: true,
        count: 0,
        tasks: [],
        summary: existingTasks.length > 0 ? "今日清单已包含这些作业，未重复添加。" : "未识别出新的作业条目。",
      });
    }

    const nowMs = Date.now();
    const savedItems = uniqueNew.map((t, idx) => ({
      id: `t_${nowMs}_${idx}`,
      subject: t.subject || "其他",
      title: t.title || "",
      estimatedMinutes: parseInt(t.estimatedMinutes, 10) || 20,
      status: "todo",
      elapsedSeconds: 0,
      runningStartedAt: null,
      completedAt: null,
      earnedStars: 0,
    }));

    state.days[today] = mode === "replace" ? savedItems : [...existingTasks, ...savedItems];
    state.updatedAt = nowMs;
    await env.HOMEWORK_KV.put(STATE_KV_KEY, JSON.stringify(state));

    const lines = [`已新增同步 ${savedItems.length} 项到 iPad（${today}）：`];
    for (const item of savedItems) {
      lines.push(`• ${item.subject}：${item.title}`);
    }
    return jsonResponse({
      ok: true,
      count: savedItems.length,
      tasks: savedItems,
      summary: lines.join("\n"),
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 400);
  }
}
