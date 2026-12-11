const SHARE_DB_NAME = "homework_share_db";
const SHARE_STORE_NAME = "pending_share";

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSharedPayload(payload) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, "readwrite");
    tx.objectStore(SHARE_STORE_NAME).put(payload, "latest");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.pathname.endsWith("/share-receive")) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const title = String(formData.get("title") || "").trim();
          const text = String(formData.get("text") || "").trim();
          const sharedUrl = String(formData.get("url") || "").trim();
          const combinedText = [title, text, sharedUrl].filter(Boolean).join("\n");

          const files = formData
            .getAll("images")
            .filter((item) => item && typeof item.arrayBuffer === "function" && item.size > 0);

          await saveSharedPayload({ text: combinedText, files, createdAt: Date.now() });
        } catch (_) {
          // 即使解析异常也跳回首页，避免停在白屏
        }
        return Response.redirect("./?shared=1", 303);
      })()
    );
  }
});
