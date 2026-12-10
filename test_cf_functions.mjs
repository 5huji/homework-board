import assert from "node:assert/strict";
import { onRequestGet as healthGet } from "./functions/api/health.js";
import { onRequestGet as stateGet, onRequestPost as statePost } from "./functions/api/state.js";
import { onRequestPost as shortcutUpload } from "./functions/api/shortcut/upload.js";

function createMemoryKV() {
  const store = new Map();
  return {
    async get(key, opts) {
      const v = store.get(key);
      if (v === undefined) return null;
      return opts?.type === "json" ? JSON.parse(v) : v;
    },
    async put(key, val) {
      store.set(key, String(val));
    },
  };
}

const kv = createMemoryKV();
const env = { HOMEWORK_KV: kv, HW_API_KEY: "test-cf-key" };

// 1. health
const hRes = await (await healthGet({ env })).json();
assert.equal(hRes.ok, true);
assert.equal(hRes.cloud, true);
assert.equal(hRes.hasServerApiKey, true);

// 2. state POST & GET
const sample = { updatedAt: 100, stars: 5, days: {} };
const pRes = await (
  await statePost({
    env,
    request: new Request("https://example.com/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: sample }),
    }),
  })
).json();
assert.equal(pRes.ok, true);

const gRes = await (await stateGet({ env })).json();
assert.deepEqual(gRes.state, sample);

// 3. shortcut upload (原始 PNG 二进制 + 同科多作业拆分)
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  assert.equal(init.headers.Authorization, "Bearer test-cf-key");
  assert.ok(body.messages[1].content[1].image_url.url.startsWith("data:image/png;base64,"));
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              tasks: [
                { subject: "数学", title: "1.卷子剩下部分；2.预习P47", estimatedMinutes: 40 },
              ],
            }),
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
};

try {
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const upRes = await (
    await shortcutUpload({
      env,
      request: new Request("https://example.com/api/shortcut/upload", {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: fakePng,
      }),
    })
  ).json();

  assert.equal(upRes.ok, true);
  assert.equal(upRes.count, 2);
  assert.equal(upRes.tasks[0].title, "卷子剩下部分");
  assert.equal(upRes.tasks[1].title, "预习P47");
  assert.ok(upRes.summary.includes("预习P47"));

  const after = await (await stateGet({ env })).json();
  const savedDay = Object.values(after.state.days)[0];
  assert.equal(savedDay.length, 2);
} finally {
  globalThis.fetch = origFetch;
}

console.log("Cloudflare Functions 全部自测通过！");
