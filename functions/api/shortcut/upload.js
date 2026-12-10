import {
  STATE_KV_KEY,
  bytesToBase64,
  callLlmParse,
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
    let imageDataUrl = "";
    if (ctype.includes("application/json")) {
      const body = await request.json();
      text = String(body.text || "").trim();
      const imgB64 = String(body.imageBase64 || "").trim();
      if (imgB64) {
        imageDataUrl = imgB64.startsWith("data:") ? imgB64 : `data:image/jpeg;base64,${imgB64}`;
      }
      if (body.mode) mode = String(body.mode).trim();
    } else {
      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.length === 0) {
        return jsonResponse({ ok: false, error: "未收到图片内容" }, 400);
      }
      const mime = detectImageMime(buf);
      imageDataUrl = `data:${mime};base64,${bytesToBase64(buf)}`;
    }

    const cfg = getApiConfig(env, {
      baseUrl: request.headers.get("X-Base-URL") || "",
      model: request.headers.get("X-Model") || "",
      apiKey: request.headers.get("X-API-Key") || url.searchParams.get("key") || "",
    });
    const tasks = await callLlmParse({ text, imageDataUrl, ...cfg });
    if (tasks.length === 0) {
      return jsonResponse({ ok: false, error: "未能从图片中识别出作业条目，请换一张清晰图片重试" }, 400);
    }

    const today = getTodayKeyBeijing();
    const nowMs = Date.now();
    const state = (await env.HOMEWORK_KV.get(STATE_KV_KEY, { type: "json" })) || {
      updatedAt: 0,
      einkMode: false,
      stars: 0,
      rewardLogs: [],
      days: {},
    };
    state.days = state.days || {};

    const savedItems = tasks.map((t, idx) => ({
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

    state.days[today] = mode === "replace" ? savedItems : [...(state.days[today] || []), ...savedItems];
    state.updatedAt = nowMs;
    await env.HOMEWORK_KV.put(STATE_KV_KEY, JSON.stringify(state));

    const lines = [`已同步 ${savedItems.length} 项到 iPad（${today}）：`];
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
