import { STATE_KV_KEY, jsonResponse } from "../_shared.js";

export async function onRequestGet({ env }) {
  if (!env.HOMEWORK_KV) {
    return jsonResponse({ ok: false, error: "尚未在 Cloudflare Pages 绑定 HOMEWORK_KV 命名空间" }, 500);
  }
  const state = await env.HOMEWORK_KV.get(STATE_KV_KEY, { type: "json" });
  return jsonResponse({ ok: true, state: state || null });
}

export async function onRequestPost({ request, env }) {
  if (!env.HOMEWORK_KV) {
    return jsonResponse({ ok: false, error: "尚未在 Cloudflare Pages 绑定 HOMEWORK_KV 命名空间" }, 500);
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || !("state" in body)) {
      return jsonResponse({ ok: false, error: "缺少 state 字段" }, 400);
    }
    await env.HOMEWORK_KV.put(STATE_KV_KEY, JSON.stringify(body.state));
    return jsonResponse({ ok: true });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 400);
  }
}
