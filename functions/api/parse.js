import { callLlmParse, getApiConfig, jsonResponse } from "../_shared.js";

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const text = String(body.text || "").trim();
    const imageDataUrl = String(body.imageDataUrl || "").trim();
    const imageDataUrls = Array.isArray(body.imageDataUrls)
      ? body.imageDataUrls.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    const existingTasks = Array.isArray(body.existingTasks) ? body.existingTasks : [];

    if (!text && !imageDataUrl && imageDataUrls.length === 0) {
      return jsonResponse({ ok: false, error: "请提供作业文字或上传作业图片" }, 400);
    }
    const cfg = getApiConfig(env, {
      baseUrl: body.baseUrl,
      model: body.model,
      apiKey: body.apiKey,
    });
    const tasks = await callLlmParse({
      text,
      imageDataUrl,
      imageDataUrls,
      existingTasks,
      ...cfg,
    });
    return jsonResponse({ ok: true, tasks });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 400);
  }
}
