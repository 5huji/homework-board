export const DEFAULT_BASE_URL =
  "https://llm-cr2rjyo76amzss7b.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
export const DEFAULT_MODEL = "deepseek-v4.1-flash-1017";
export const STATE_KV_KEY = "board_state_v1";

const SYSTEM_PROMPT = `你是一个帮助家长整理孩子作业的助手。
你会收到微信群里老师发的作业文字，或者教室黑板/作业纸的照片（可能是手写粉笔字、左右多栏排版，或带有“语/数/英作”等简称）。
请准确识别并拆分成清晰、可逐项勾选的作业清单。
规则：
1. 如果是图片，注意识别多栏布局与手写连笔，把同一条作业的换行内容合并完整（例如“背诵Unit4 所有单词下节课听写”是一条英语作业）。
2. 【极其重要】同一学科下只要有多个不同任务（例如标了 1. 2. 3. 或用分号隔开的两件事），必须拆成多条独立的 JSON 对象！绝对禁止把“1.卷子剩下部分；2.预习P47”合并在同一条 title 里；并且去掉 title 开头多余的“1.”“2、”序号。
3. 过滤掉问候语、无关通知、纯签字提醒（但如“预习P47（带圆规、直尺）”这种附带学具提示的作业要完整保留）。
4. 每条作业归类到学科：语文、数学、英语、科学、其他（“语”归语文，“数”归数学，“英/英作”归英语）。
5. 为每项作业给出合理的预计完成时间（estimatedMinutes，整数，通常 5~45 分钟）。
6. 严格只返回 JSON 对象，不要包含 Markdown 代码块或任何多余解释，格式如下：
{"tasks":[{"subject":"数学","title":"卷子剩下部分","estimatedMinutes":25},{"subject":"数学","title":"预习P47（带圆规、直尺）","estimatedMinutes":15}]}`;

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function getApiConfig(env, overrides = {}) {
  return {
    baseUrl: (overrides.baseUrl || env.HW_BASE_URL || DEFAULT_BASE_URL).trim(),
    model: (overrides.model || env.HW_MODEL || DEFAULT_MODEL).trim(),
    apiKey: (overrides.apiKey || env.HW_API_KEY || "").trim(),
  };
}

export function splitCombinedTitle(title) {
  const raw = String(title || "").trim();
  if (!raw) return [];
  const parts = raw
    .split(/(?:[;；\n]+\s*|\s+)(?=[1-9][.、)）])/)
    .map((s) => s.replace(/^[0-9]+[.、)）\s]+/, "").replace(/[;；\s]+$/, "").trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [raw];
}

export function extractJsonTasks(rawText) {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    const lines = text.split(/\r?\n/);
    if (lines.length >= 2) {
      const endIdx = lines[lines.length - 1].trim().startsWith("```") ? -1 : lines.length;
      text = lines.slice(1, endIdx).join("\n").trim();
    }
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    text = text.slice(start, end + 1);
  }
  const data = JSON.parse(text);
  const cleaned = [];
  for (const item of data.tasks || []) {
    if (!item || typeof item !== "object") continue;
    const title = String(item.title || "").trim();
    if (!title) continue;
    const subject = String(item.subject || "其他").trim() || "其他";
    let est = parseInt(item.estimatedMinutes, 10);
    if (!Number.isFinite(est)) est = 20;
    est = Math.max(1, Math.min(180, est));
    const subTitles = splitCombinedTitle(title);
    const perEst = Math.max(5, Math.round(est / subTitles.length));
    for (const subTitle of subTitles) {
      cleaned.push({ subject, title: subTitle, estimatedMinutes: perEst });
    }
  }
  return cleaned;
}

export async function callLlmParse({ text = "", imageDataUrl = "", baseUrl, apiKey, model }) {
  if (!baseUrl || !apiKey || !model) {
    throw new Error("缺少 API 配置：请在 Cloudflare 环境变量中设置 HW_API_KEY，或在网页设置中填入");
  }
  const url = baseUrl.replace(/\/$/, "").endsWith("/chat/completions")
    ? baseUrl.replace(/\/$/, "")
    : `${baseUrl.replace(/\/$/, "")}/chat/completions`;

  const userContent = imageDataUrl
    ? [
        { type: "text", text: text || "请识别这张作业图片中的全部作业内容，并按学科逐条拆分成清单。" },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ]
    : text;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`大模型接口返回 ${res.status}: ${detail}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || "";
  return extractJsonTasks(content);
}

export function detectImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) {
    return "image/webp";
  }
  return "image/jpeg";
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function getTodayKeyBeijing() {
  // 固定使用北京时间（UTC+8），避免 Cloudflare 边缘节点 UTC 时区跨日偏差
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
