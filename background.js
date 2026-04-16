// background.js – handles OpenRouter API calls + session stats tracking

const DEFAULT_CATEGORIES = {
  tech: { label: "Tech & Engineering", emoji: "💻", show: true },
  business: { label: "Business & Startups", emoji: "📊", show: true },
  ai: { label: "AI & Machine Learning", emoji: "🤖", show: true },
  science: { label: "Science & Research", emoji: "🔬", show: true },
  politics: { label: "Politics & Government", emoji: "🏛️", show: false },
  personal: { label: "Personal & Lifestyle", emoji: "🧑", show: false },
  erotic: { label: "Sexual & NSFW", emoji: "🔞", show: false },
  outrage: { label: "Outrage & Rage Bait", emoji: "😡", show: false },
  promo: { label: "Self-Promo & Ads", emoji: "📢", show: false },
  entertainment: { label: "Entertainment & Memes", emoji: "🎬", show: false },
  sports: { label: "Sports", emoji: "⚽", show: false },
  other: { label: "Other / Uncategorized", emoji: "📎", show: true }
};

// Default descriptions used in the classification prompt.
// Users can override these per-category via customPrompts in storage.
const CATEGORY_DESCRIPTIONS = {
  tech: "Technology, engineering, hardware, software, programming",
  business: "Business, startups, entrepreneurship, finance",
  ai: "Artificial intelligence, machine learning, LLMs, data science",
  science: "Science, research, discoveries, academia",
  politics: "Politics, government, elections, policy, geopolitics",
  personal: "Personal life, lifestyle, relationships, self-improvement",
  erotic: "Sexual content, NSFW, adult content",
  outrage: "Rage bait, outrage, controversial hot takes, negativity",
  promo: "Self-promotion, advertisements, sponsored content, marketing",
  entertainment: "Entertainment, memes, humor, pop culture, movies, music",
  sports: "Sports, athletics, games, competitions",
  other: "Uncategorized or miscellaneous content"
};

const DEFAULT_MODEL = "google/gemini-2.5-flash-lite:nitro";
const FALLBACK_MODEL = "openrouter/free";
const REQUEST_TIMEOUT_MS = 20000;
const RETRY_TIMEOUT_MS = 25000;
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const SUPPORTED_MODELS = new Set([
  "openai/gpt-4.1-nano",
  "openai/gpt-5-nano",
  "openai/gpt-5.4-nano",
  "google/gemini-2.5-flash-lite:nitro",
  "google/gemini-2.5-flash",
  "openrouter/free"
]);
const LEGACY_MODELS = new Set([
  "google/gemma-2-9b-it:free",
  "meta-llama/llama-3.1-8b-instruct:free",
  "mistralai/mistral-7b-instruct:free",
  "google/gemini-flash-1.5-8b",
  "anthropic/claude-3.5-haiku",
  "openrouter/auto"
]);

// In-memory session stats per tab (reset on tab close/navigation)
const sessionStats = new Map();

chrome.tabs.onRemoved.addListener((tabId) => sessionStats.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) sessionStats.delete(tabId);
});

const classificationCache = new Map();
const CACHE_MAX = 500;

function cacheSet(key, value) {
  if (classificationCache.size >= CACHE_MAX) {
    classificationCache.delete(classificationCache.keys().next().value);
  }
  classificationCache.set(key, value);
}

function hashText(text) {
  return text.trim().toLowerCase().slice(0, 200);
}

function normalizeModel(model) {
  const v = typeof model === "string" ? model.trim() : "";
  if (!v || LEGACY_MODELS.has(v) || !SUPPORTED_MODELS.has(v)) return DEFAULT_MODEL;
  return v;
}

function shouldRetryWithFallback(status, bodyText, model) {
  if (normalizeModel(model) === FALLBACK_MODEL) return false;
  const msg = (bodyText || "").toLowerCase();
  return status === 404 || msg.includes("no endpoints found") || msg.includes("model not found");
}

function isRetryableFailure(result) {
  if (!result || result.ok) return false;
  if (result.error) {
    return result.error.name === "AbortError" || result.error.name === "TypeError";
  }
  return RETRYABLE_STATUS_CODES.has(result.status);
}

// ── Storage helpers ──────────────────────────────────────────────────

function storageSyncGet(keys) {
  return new Promise((resolve) => chrome.storage.sync.get(keys, resolve));
}
function storageLocalGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}
function storageLocalSet(value) {
  return new Promise((resolve) => chrome.storage.local.set(value, resolve));
}
function storageSyncSet(value) {
  return new Promise((resolve) => chrome.storage.sync.set(value, resolve));
}
function storageSessionGet(keys) {
  return new Promise((resolve) => chrome.storage.session.get(keys, resolve));
}

// Returns the API key from the correct storage based on user's preference.
// "session" → chrome.storage.session (in-memory, cleared on browser close)
// "sync"    → chrome.storage.sync (persistent, not encrypted by Chrome)
async function getApiKey() {
  const localData = await storageLocalGet(["apiKeyStorage"]);
  const storageType = localData.apiKeyStorage || "sync";

  if (storageType === "session") {
    const data = await storageSessionGet(["apiKey"]);
    return data.apiKey || null;
  } else {
    const data = await storageSyncGet(["apiKey"]);
    return data.apiKey || null;
  }
}

// ── Classification ───────────────────────────────────────────────────

async function requestClassification(prompt, apiKey, model, options = {}) {
  const { maxTokens = 8, timeoutMs = REQUEST_TIMEOUT_MS } = options;

  return fetchWithTimeout("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey.trim()}`,
      "HTTP-Referer": "chrome-extension://feedfilter",
      "X-Title": "FeedFilter"
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      max_completion_tokens: maxTokens,
      temperature: 0
    })
  }, timeoutMs);
}

async function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getCategoryKeys() {
  return Object.keys(DEFAULT_CATEGORIES);
}

function getCategoryLines(customPrompts) {
  return getCategoryKeys().map((key) => {
    const desc = (customPrompts && customPrompts[key]) ? customPrompts[key] : CATEGORY_DESCRIPTIONS[key];
    return `  ${key}: ${desc}`;
  }).join("\n");
}

function getCustomPromptsFingerprint(customPrompts) {
  if (!customPrompts || Object.keys(customPrompts).length === 0) {
    return "";
  }

  return "|" + JSON.stringify(
    Object.keys(customPrompts)
      .sort()
      .map((key) => [key, customPrompts[key]])
  );
}

function getCacheKey(text, customPrompts) {
  return hashText(text) + getCustomPromptsFingerprint(customPrompts);
}

function extractCategory(raw) {
  const category = String(raw || "").trim().toLowerCase().replace(/[^a-z]/g, "");
  return getCategoryKeys().includes(category) ? category : null;
}

function normalizeCategory(raw) {
  return extractCategory(raw) || "other";
}

function buildPrompt(text, customPrompts) {
  const truncated = text.slice(0, 400);
  const lines = getCategoryLines(customPrompts);

  return `Classify this social media post into exactly ONE category. Reply with ONLY the category key word, nothing else.

Categories:
${lines}

Post: """${truncated}"""

Category:`;
}

function buildBatchPrompt(texts, customPrompts) {
  const lines = getCategoryLines(customPrompts);
  const posts = texts.map((text, index) => {
    return `Post ${index + 1}:\n"""${text.slice(0, 400)}"""`;
  }).join("\n\n");

  return `Classify each social media post into exactly ONE category key.
Reply with EXACTLY ${texts.length} lines, one per post, in the format "1: key".
Use only the category keys listed below. Do not add explanations.

Categories:
${lines}

Posts:
${posts}

Output:
1:`;
}

function parseBatchResponse(raw, expectedCount) {
  const text = String(raw || "").trim();
  if (!text) return null;

  const numbered = Array(expectedCount).fill(null);
  const numberedMatches = text.matchAll(/(?:^|\n)\s*(\d+)\s*[:.)-]\s*([a-z][a-z\s-]*)/gi);

  for (const match of numberedMatches) {
    const index = Number(match[1]) - 1;
    if (index < 0 || index >= expectedCount || numbered[index]) continue;
    const category = extractCategory(match[2]);
    if (category) {
      numbered[index] = category;
    }
  }

  if (numbered.every(Boolean)) {
    return numbered;
  }

  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== expectedCount) {
    return null;
  }

  const simple = lines.map((line) => extractCategory(line.replace(/^\d+\s*[:.)-]\s*/, "")));
  return simple.every(Boolean) ? simple : null;
}

async function executeClassificationPrompt(prompt, apiKey, model, options = {}) {
  try {
    const response = await requestClassification(prompt, apiKey, model, options);
    if (!response.ok) {
      const errorText = await response.text();
      return {
        ok: false,
        status: response.status,
        errorText,
        model
      };
    }

    const data = await response.json();
    return {
      ok: true,
      content: data.choices?.[0]?.message?.content || "",
      model
    };
  } catch (error) {
    return {
      ok: false,
      error,
      model
    };
  }
}

async function executeClassificationWithRecovery(prompt, apiKey, model, options = {}) {
  const selectedModel = normalizeModel(model);
  let result = await executeClassificationPrompt(prompt, apiKey, selectedModel, {
    maxTokens: options.maxTokens,
    timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS
  });

  if (result.ok) {
    return result;
  }

  if (isRetryableFailure(result)) {
    console.warn("[FeedFilter] Retrying classification after a slow or temporary failure.");
    result = await executeClassificationPrompt(prompt, apiKey, selectedModel, {
      maxTokens: options.maxTokens,
      timeoutMs: options.retryTimeoutMs || RETRY_TIMEOUT_MS
    });

    if (result.ok) {
      return result;
    }
  }

  const shouldFallback = shouldRetryWithFallback(result.status, result.errorText, selectedModel);
  if ((shouldFallback || isRetryableFailure(result)) && selectedModel !== FALLBACK_MODEL) {
    console.warn("[FeedFilter] Retrying classification with fallback model.");
    const fallbackResult = await executeClassificationPrompt(prompt, apiKey, FALLBACK_MODEL, {
      maxTokens: options.maxTokens,
      timeoutMs: options.retryTimeoutMs || RETRY_TIMEOUT_MS
    });

    if (fallbackResult.ok && shouldFallback) {
      chrome.storage.sync.set({ model: FALLBACK_MODEL });
    }

    return fallbackResult;
  }

  return result;
}

async function classifySingle(text, apiKey, model, customPrompts) {
  const cacheKey = getCacheKey(text, customPrompts);

  if (classificationCache.has(cacheKey)) {
    return classificationCache.get(cacheKey);
  }

  const prompt = buildPrompt(text, customPrompts);
  const result = await executeClassificationWithRecovery(prompt, apiKey, model, {
    maxTokens: 8,
    timeoutMs: REQUEST_TIMEOUT_MS,
    retryTimeoutMs: RETRY_TIMEOUT_MS
  });

  if (!result.ok) {
    const reason = result.error?.name === "AbortError"
      ? "request timed out"
      : result.errorText || result.error?.message || "unknown error";
    console.error("[FeedFilter] Fetch failed:", reason);
    return "other";
  }

  const category = normalizeCategory(result.content);
  cacheSet(cacheKey, category);
  return category;
}

async function classifyIndividually(items, apiKey, model, customPrompts) {
  return Promise.all(items.map((item) => classifySingle(item.text, apiKey, model, customPrompts)));
}

async function classifyBatch(texts, apiKey, model, customPrompts) {
  const results = Array(texts.length).fill("other");
  const uncached = [];

  texts.forEach((text, index) => {
    const cacheKey = getCacheKey(text, customPrompts);
    if (classificationCache.has(cacheKey)) {
      results[index] = classificationCache.get(cacheKey);
      return;
    }

    uncached.push({ index, text, cacheKey });
  });

  if (uncached.length === 0) {
    return results;
  }

  const prompt = buildBatchPrompt(uncached.map((item) => item.text), customPrompts);
  const batchResult = await executeClassificationWithRecovery(prompt, apiKey, model, {
    maxTokens: Math.max(24, uncached.length * 10),
    timeoutMs: REQUEST_TIMEOUT_MS,
    retryTimeoutMs: RETRY_TIMEOUT_MS
  });

  if (batchResult.ok) {
    const parsed = parseBatchResponse(batchResult.content, uncached.length);
    if (parsed) {
      parsed.forEach((category, index) => {
        const item = uncached[index];
        results[item.index] = category;
        cacheSet(item.cacheKey, category);
      });
      return results;
    }

    console.warn("[FeedFilter] Batch response parse failed; falling back to single-item classification.");
  } else {
    const reason = batchResult.error?.name === "AbortError"
      ? "request timed out"
      : batchResult.errorText || batchResult.error?.message || "unknown error";
    console.error("[FeedFilter] Batch classification failed:", reason);
    return results;
  }

  const fallbackResults = await classifyIndividually(uncached, apiKey, model, customPrompts);
  fallbackResults.forEach((category, index) => {
    const item = uncached[index];
    results[item.index] = category;
  });

  return results;
}

// ── Message handler ──────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.type === "classify") {
    (async () => {
      try {
        const [apiKey, syncData] = await Promise.all([
          getApiKey(),
          storageSyncGet(["model", "customPrompts"])
        ]);
        if (!apiKey) {
          sendResponse({ error: "no_api_key", results: message.texts.map(() => "other") });
          return;
        }
        const results = await classifyBatch(message.texts, apiKey, syncData.model, syncData.customPrompts);
        sendResponse({ results });
      } catch (err) {
        console.error("[FeedFilter] classify handler error:", err);
        sendResponse({ results: message.texts.map(() => "other") });
      }
    })();
    return true;
  }

  if (message.type === "getConfig") {
    (async () => {
      const [apiKey, syncData, localData] = await Promise.all([
        getApiKey(),
        storageSyncGet(["categories", "enabled"]),
        storageLocalGet(["stats"])
      ]);
      sendResponse({
        hasApiKey: !!apiKey,
        categories: syncData.categories || DEFAULT_CATEGORIES,
        enabled: syncData.enabled !== false,
        stats: localData.stats || { filtered: 0, passed: 0 }
      });
    })();
    return true;
  }

  if (message.type === "updateStats") {
    const tabId = sender.tab?.id;
    (async () => {
      const data = await storageLocalGet(["stats"]);
      const stats = data.stats || { filtered: 0, passed: 0 };
      stats.filtered += message.filtered || 0;
      stats.passed += message.passed || 0;
      await storageLocalSet({ stats });

      if (tabId) {
        const sess = sessionStats.get(tabId) || { filtered: 0, passed: 0 };
        sess.filtered += message.filtered || 0;
        sess.passed += message.passed || 0;
        sessionStats.set(tabId, sess);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === "getSessionStats") {
    const sess = sessionStats.get(message.tabId) || { filtered: 0, passed: 0 };
    sendResponse(sess);
    return false;
  }

  if (message.type === "resetAllSessionStats") {
    sessionStats.clear();
    sendResponse({ ok: true });
    return false;
  }
});

chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    const [syncData, localData] = await Promise.all([
      storageSyncGet(["categories", "model", "stats"]),
      storageLocalGet(["stats"])
    ]);

    const syncUpdate = {};
    if (!syncData.categories) {
      syncUpdate.categories = DEFAULT_CATEGORIES;
      syncUpdate.enabled = true;
    }
    if (normalizeModel(syncData.model) !== syncData.model) {
      syncUpdate.model = DEFAULT_MODEL;
    }
    if (Object.keys(syncUpdate).length > 0) await storageSyncSet(syncUpdate);
    if (!localData.stats) await storageLocalSet({ stats: syncData.stats || { filtered: 0, passed: 0 } });
  })();
  console.log("[FeedFilter] Installed / updated ✓");
});
