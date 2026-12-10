import { onRequestGet as healthGet } from "./functions/api/health.js";
import { onRequestPost as parsePost } from "./functions/api/parse.js";
import { onRequestPost as shortcutPost } from "./functions/api/shortcut/upload.js";
import { onRequestGet as stateGet, onRequestPost as statePost } from "./functions/api/state.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();
    const context = { request, env, ctx };

    if (pathname === "/api/health" && method === "GET") return healthGet(context);
    if (pathname === "/api/state" && method === "GET") return stateGet(context);
    if (pathname === "/api/state" && method === "POST") return statePost(context);
    if (pathname === "/api/parse" && method === "POST") return parsePost(context);
    if (pathname === "/api/shortcut/upload" && method === "POST") return shortcutPost(context);

    return env.ASSETS.fetch(request);
  },
};
