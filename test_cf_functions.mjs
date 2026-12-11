import assert from "node:assert/strict";
import { onRequestGet as healthGet } from "./functions/api/health.js";
import { onRequestPost as parsePost } from "./functions/api/parse.js";
import { onRequestPost as shortcutUpload } from "./functions/api/shortcut/upload.js";
import { onRequestGet as stateGet, onRequestPost as statePost } from "./functions/api/state.js";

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

const origFetch = globalThis.fetch;
try {
  // 3. shortcut upload (原始 PNG 二进制 + 同科多作业拆分)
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
                tasks: [{ subject: "数学", title: "1.卷子剩下部分；2.预习P47", estimatedMinutes: 40 }],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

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

  // 4. shortcut upload 纯文本 + 智能去重（重复的数学不该重复添加，只加语文）
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(body.messages[1].content.includes("今日已有作业"));
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                tasks: [
                  { subject: "数学", title: "卷子剩下部分", estimatedMinutes: 20 },
                  { subject: "语文", title: "抄作文全本", estimatedMinutes: 25 },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const textRes = await (
    await shortcutUpload({
      env,
      request: new Request("https://example.com/api/shortcut/upload", {
        method: "POST",
        headers: { "Content-Type": "text/plain; charset=utf-8" },
        body: "语文：抄作文全本。数学：卷子剩下部分。",
      }),
    })
  ).json();

  assert.equal(textRes.ok, true);
  assert.equal(textRes.count, 1);
  assert.equal(textRes.tasks[0].subject, "语文");

  // 5. /api/parse 多图 + 文字混合传参
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.messages[1].content.length, 3); // 1 text + 2 images
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                tasks: [
                  { subject: "数学", title: "预习P47", estimatedMinutes: 15 },
                  { subject: "英语", title: "背诵Unit4", estimatedMinutes: 20 },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const parseRes = await (
    await parsePost({
      env,
      request: new Request("https://example.com/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "英语补充",
          imageDataUrls: ["data:image/jpeg;base64,AAA", "data:image/jpeg;base64,BBB"],
          existingTasks: [{ subject: "数学", title: "预习P47" }],
        }),
      }),
    })
  ).json();

  assert.equal(parseRes.ok, true);
  assert.equal(parseRes.tasks.length, 1);
  assert.equal(parseRes.tasks[0].subject, "英语");

  const after = await (await stateGet({ env })).json();
  const savedDay = Object.values(after.state.days)[0];
  assert.equal(savedDay.length, 3);
} finally {
  globalThis.fetch = origFetch;
}

console.log("Cloudflare Functions 全部自测通过！");
