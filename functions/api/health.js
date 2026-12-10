import { jsonResponse } from "../_shared.js";

export async function onRequestGet({ env }) {
  return jsonResponse({
    ok: true,
    cloud: true,
    hasKv: Boolean(env.HOMEWORK_KV),
    hasServerApiKey: Boolean(env.HW_API_KEY),
  });
}
