// content.js – Observes X/Twitter feed, classifies posts, blurs unwanted ones

(function () {
  "use strict";

  const SITE_CONFIG = {
    name: "X",
    querySelector: 'article[data-testid="tweet"]',
    matches(hostname) {
      return hostname === "x.com" || hostname === "twitter.com";
    },
    resolveTarget(node) {
      if (!node?.closest) return null;
      return node.closest('article[data-testid="tweet"]');
    },
    extractText(item) {
      const tweetText = item.querySelector('[data-testid="tweetText"]');
      if (tweetText) {
        return normalizeText(tweetText.innerText).slice(0, 500);
      }

      return genericFallbackText(item, [
        "time",
        '[role="group"]',
        '[data-testid="reply"]',
        '[data-testid="retweet"]',
        '[data-testid="like"]',
        'a[href*="/status/"]'
      ], 500);
    }
  };

  const hostname = window.location.hostname.replace(/^www\./, "");
  if (!SITE_CONFIG.matches(hostname)) {
    console.warn("[FeedFilter] Unsupported site:", hostname);
    return;
  }

  let CONFIG = { categories: {}, enabled: true, hasApiKey: false };
  const ARTICLE_STATE = new WeakMap();

  // Revealed tweet IDs – keyed by stable tweet ID, not DOM element.
  // This survives X's feed virtualization which replaces article elements.
  const revealedIds = new Set();

  const QUEUE = [];
  let isProcessing = false;
  let observer = null;
  let debounceTimer = null;
  let scanTimer = null;
  let retryTimer = null;
  let lastDetectedItemCount = null;

  console.log("[FeedFilter] Content script loaded on", window.location.href);

  // ── Tweet ID extraction ───────────────────────────────────────────
  // The timestamp <a> element always links to the tweet's own status URL.
  function getTweetId(article) {
    const timeLink = article.querySelector("a[href*='/status/'] time");
    if (timeLink) {
      const href = timeLink.closest("a").getAttribute("href");
      const m = href && href.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    // Fallback: any status link
    const link = article.querySelector("a[href*='/status/']");
    if (!link) return null;
    const m = link.getAttribute("href").match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }

  // ── Messaging ─────────────────────────────────────────────────────
  function sendMessage(message, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        reject(new Error(`Timed out waiting for "${message.type}" response`));
      }, timeoutMs);

      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  // ── Text helpers ──────────────────────────────────────────────────
  function normalizeText(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function genericFallbackText(root, removeSelectors, maxLength) {
    const clone = root.cloneNode(true);
    removeSelectors.forEach((sel) => clone.querySelectorAll(sel).forEach((el) => el.remove()));
    return normalizeText(clone.innerText).slice(0, maxLength);
  }

  function getFingerprint(text) {
    return normalizeText(text).toLowerCase().slice(0, 400);
  }

  // ── Feed item discovery ───────────────────────────────────────────
  function getFeedItems() {
    const seen = new Set();
    const items = [];
    document.querySelectorAll(SITE_CONFIG.querySelector).forEach((candidate) => {
      const item = SITE_CONFIG.resolveTarget(candidate);
      if (!item || seen.has(item) || !document.body.contains(item)) return;
      seen.add(item);
      items.push(item);
    });
    return items;
  }

  function extractText(item) {
    return SITE_CONFIG.extractText(item);
  }

  // ── Article state helpers ─────────────────────────────────────────
  function resetArticle(article) {
    article.classList.add("ff-feed-item");
    article.classList.remove("ff-processing", "ff-blurred", "ff-revealed");
    article.querySelector(".ff-overlay")?.remove();
  }

  function clearPendingWork() {
    QUEUE.length = 0;
    isProcessing = false;
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }

  function clearVisibleArticles() {
    getFeedItems().forEach((article) => {
      resetArticle(article);
      ARTICLE_STATE.delete(article);
    });
  }

  // ── Observer / scan scheduling ────────────────────────────────────
  function ensureObserver() {
    if (observer || !document.body) return;
    console.log("[FeedFilter] Starting feed observer");
    observer = new MutationObserver(() => {
      if (!CONFIG.enabled || !CONFIG.hasApiKey) return;
      scheduleScan();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function scheduleScan(delay = 100) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanVisibleArticles();
    }, delay);
  }

  function scanVisibleArticles() {
    if (!CONFIG.enabled || !CONFIG.hasApiKey) return;

    const articles = getFeedItems();
    if (articles.length !== lastDetectedItemCount) {
      lastDetectedItemCount = articles.length;
      console.log("[FeedFilter] Found", articles.length, "feed items");
    }

    articles.forEach((article) => {
      // ── Revealed check (by stable tweet ID) ──────────────────────
      // X replaces article DOM nodes on interaction/virtualization, so the
      // WeakMap entry disappears. We track revealed state by tweet ID instead.
      const tweetId = getTweetId(article);
      if (tweetId && revealedIds.has(tweetId)) {
        if (!article.classList.contains("ff-revealed")) {
          // Element was recycled – restore the revealed state without DOM thrash
          article.classList.add("ff-feed-item", "ff-revealed");
          article.classList.remove("ff-blurred", "ff-processing");
          article.querySelector(".ff-overlay")?.remove();
        }
        return;
      }

      const state = ARTICLE_STATE.get(article);
      const text = extractText(article);
      const fingerprint = getFingerprint(text);

      if (state?.status === "done" && state.category && state.fingerprint === fingerprint) {
        const shouldBlur = !(CONFIG.categories[state.category]?.show ?? true);

        // Skip DOM mutation entirely if classes are already correct.
        // This prevents the observer loop that causes hover flickering.
        const alreadyBlurred  = article.classList.contains("ff-blurred");
        const alreadyRevealed = article.classList.contains("ff-revealed");

        if (!shouldBlur && !alreadyBlurred && !alreadyRevealed) return; // visible, no change
        if (shouldBlur  && alreadyBlurred)                        return; // blurred, no change

        applyCategoryDecision(article, state.category);
        return;
      }

      handleArticle(article);
    });
  }

  // ── Classification decision ───────────────────────────────────────
  function applyCategoryDecision(article, category) {
    const catConfig = CONFIG.categories[category];
    const shouldShow = catConfig ? catConfig.show : true;

    resetArticle(article);
    if (!shouldShow) {
      applyBlurOverlay(article, category);
    }

    return shouldShow;
  }

  // ── Init ──────────────────────────────────────────────────────────
  async function init() {
    try {
      const resp = await sendMessage({ type: "getConfig" }, 5000);
      if (!resp) throw new Error("getConfig returned null");

      CONFIG = resp;
      console.log("[FeedFilter] Config loaded | enabled:", CONFIG.enabled, "| hasApiKey:", CONFIG.hasApiKey);

      if (!CONFIG.enabled) { console.log("[FeedFilter] Disabled."); return; }
      if (!CONFIG.hasApiKey) { console.warn("[FeedFilter] No API key."); return; }

      ensureObserver();
      scheduleScan(0);
    } catch (error) {
      console.error("[FeedFilter] init error:", error.message);
      setTimeout(init, 1000);
    }
  }

  // ── Article handling & queue ──────────────────────────────────────
  function handleArticle(article) {
    if (!CONFIG.enabled || !CONFIG.hasApiKey) return;

    article.classList.add("ff-feed-item");

    // Revealed by ID – element was recycled but we already know the user wants to see it
    const tweetId = getTweetId(article);
    if (tweetId && revealedIds.has(tweetId)) {
      article.classList.add("ff-revealed");
      article.classList.remove("ff-blurred", "ff-processing");
      article.querySelector(".ff-overlay")?.remove();
      return;
    }

    const text = extractText(article);
    const fingerprint = getFingerprint(text);

    if (!fingerprint || fingerprint.length < 10) {
      resetArticle(article);
      ARTICLE_STATE.delete(article);
      return;
    }

    const state = ARTICLE_STATE.get(article);
    if (state?.fingerprint === fingerprint) {
      if (["queued", "processing", "done"].includes(state.status)) return;
      if (state.status === "error" && state.retryAfter && Date.now() < state.retryAfter) return;
    }

    resetArticle(article);
    ARTICLE_STATE.set(article, { fingerprint, status: "queued" });
    article.classList.add("ff-processing");

    QUEUE.push({ article, text, fingerprint });
    scheduleProcessing();
  }

  function scheduleProcessing() {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      processQueue();
    }, 80);
  }

  async function processQueue() {
    if (isProcessing || QUEUE.length === 0) return;
    isProcessing = true;

    const batch = [];
    while (QUEUE.length > 0 && batch.length < 4) {
      const item = QUEUE.shift();
      const state = ARTICLE_STATE.get(item.article);
      if (!state || state.fingerprint !== item.fingerprint || state.status !== "queued") continue;
      ARTICLE_STATE.set(item.article, { ...state, status: "processing" });
      batch.push(item);
    }

    if (batch.length === 0) {
      isProcessing = false;
      if (QUEUE.length > 0) processQueue();
      return;
    }

    const texts = batch.map((item) => item.text);
    console.log("[FeedFilter] Sending batch of", texts.length, "for classification...");

    try {
      const resp = await sendMessage({ type: "classify", texts }, 120000);
      const results = batch.map((_, i) => {
        const cat = Array.isArray(resp?.results) ? resp.results[i] : null;
        return typeof cat === "string" && cat ? cat : "other";
      });

      if (resp?.error) console.error("[FeedFilter] Background error:", resp.error);

      let filtered = 0;
      let passed = 0;

      results.forEach((category, index) => {
        const item = batch[index];
        const state = ARTICLE_STATE.get(item.article);
        if (!state || state.fingerprint !== item.fingerprint) return;

        if (!CONFIG.enabled || !CONFIG.hasApiKey) {
          resetArticle(item.article);
          ARTICLE_STATE.delete(item.article);
          return;
        }

        const currentFingerprint = getFingerprint(extractText(item.article));
        if (currentFingerprint !== item.fingerprint) {
          resetArticle(item.article);
          ARTICLE_STATE.delete(item.article);
          handleArticle(item.article);
          return;
        }

        // Check if the tweet was revealed while we were waiting for the API
        const tweetId = getTweetId(item.article);
        if (tweetId && revealedIds.has(tweetId)) {
          item.article.classList.remove("ff-processing");
          item.article.classList.add("ff-revealed");
          ARTICLE_STATE.set(item.article, { fingerprint: item.fingerprint, status: "done", category });
          passed++;
          return;
        }

        item.article.classList.remove("ff-processing");
        const shouldShow = applyCategoryDecision(item.article, category);
        if (shouldShow) passed++; else filtered++;

        ARTICLE_STATE.set(item.article, { fingerprint: item.fingerprint, status: "done", category });
        console.log("[FeedFilter]", shouldShow ? "✓ SHOW" : "✗ BLUR", `[${category}]`, item.text.slice(0, 50));
      });

      if (filtered || passed) {
        sendMessage({ type: "updateStats", filtered, passed }, 5000).catch((err) => {
          console.warn("[FeedFilter] updateStats failed:", err.message);
        });
      }
    } catch (err) {
      console.error("[FeedFilter] processQueue error:", err);

      const retryAfter = Date.now() + 2000;
      batch.forEach((item) => {
        const state = ARTICLE_STATE.get(item.article);
        if (!state || state.fingerprint !== item.fingerprint) return;
        item.article.classList.remove("ff-processing");
        ARTICLE_STATE.set(item.article, { fingerprint: item.fingerprint, status: "error", retryAfter });
      });

      if (!retryTimer) {
        retryTimer = setTimeout(() => { retryTimer = null; scheduleScan(0); }, 2100);
      }
    }

    isProcessing = false;
    if (QUEUE.length > 0) processQueue();
  }

  // ── Blur overlay ──────────────────────────────────────────────────
  function applyBlurOverlay(article, category) {
    article.classList.add("ff-blurred");
    if (article.querySelector(".ff-overlay")) return;

    const catConfig = CONFIG.categories[category] || { label: category, emoji: "📎" };

    const overlay = document.createElement("div");
    overlay.className = "ff-overlay";
    overlay.innerHTML = `
      <div class="ff-overlay-pill">
        <span class="ff-overlay-icon">${catConfig.emoji}</span>
        <span class="ff-overlay-label">${catConfig.label}</span>
        <button class="ff-show-btn">Show post</button>
      </div>
    `;

    overlay.querySelector(".ff-show-btn").addEventListener("click", (event) => {
      event.stopPropagation();
      event.preventDefault();

      // Register the tweet ID so revealed state survives DOM recycling
      const tweetId = getTweetId(article);
      if (tweetId) revealedIds.add(tweetId);

      // Update WeakMap state too (for the current element lifetime)
      const state = ARTICLE_STATE.get(article);
      if (state) ARTICLE_STATE.set(article, { ...state, revealed: true });

      // Apply immediately – no scan needed
      article.classList.remove("ff-blurred", "ff-processing");
      article.querySelector(".ff-overlay")?.remove();
      article.classList.add("ff-revealed");
    });

    article.appendChild(overlay);
  }

  // ── Storage change listener ───────────────────────────────────────
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.categories) {
      CONFIG.categories = changes.categories.newValue;
      console.log("[FeedFilter] Categories updated");
      scheduleScan(0);
    }
    if (changes.enabled) {
      CONFIG.enabled = changes.enabled.newValue;
      if (!CONFIG.enabled) {
        clearPendingWork();
        clearVisibleArticles();
      } else if (CONFIG.hasApiKey) {
        ensureObserver();
        scheduleScan(0);
      }
    }
    if (changes.apiKey) {
      CONFIG.hasApiKey = !!changes.apiKey.newValue;
      if (!CONFIG.hasApiKey) {
        clearPendingWork();
        clearVisibleArticles();
      } else if (CONFIG.enabled) {
        ensureObserver();
        scheduleScan(0);
      }
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
