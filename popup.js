// popup.js – FeedFilter UI logic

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

// Default descriptions used in classification prompts — must match background.js
const CATEGORY_DEFAULTS = {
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
const MODELS = [
  { value: "google/gemini-2.5-flash-lite:nitro", name: "Gemini 2.5 Flash-Lite Nitro", desc: "Fastest · Recommended" },
  { value: "openai/gpt-4.1-nano",              name: "GPT-4.1 Nano",         desc: "Fast" },
  { value: "openai/gpt-5-nano",                name: "GPT-5 Nano",           desc: "Fast · Newer" },
  { value: "openai/gpt-5.4-nano",              name: "GPT-5.4 Nano",         desc: "Fast · Latest" },
  { value: "google/gemini-2.5-flash",          name: "Gemini 2.5 Flash",     desc: "More capable" },
  { value: "openrouter/free",                  name: "Free Router",          desc: "Free, slower" }
];
const SUPPORTED_MODELS = new Set(MODELS.map((m) => m.value));
const LEGACY_MODELS = new Set([
  "google/gemma-2-9b-it:free", "meta-llama/llama-3.1-8b-instruct:free",
  "mistralai/mistral-7b-instruct:free", "google/gemini-flash-1.5-8b",
  "anthropic/claude-3.5-haiku", "openrouter/auto"
]);

// ── State ────────────────────────────────────────────────────────────
let obStep = 1;
let obApiKey = "";
let obModel = DEFAULT_MODEL;
let obStorageType = "session"; // "sync" | "session" — default to private
let obCategories = JSON.parse(JSON.stringify(DEFAULT_CATEGORIES));

let categories = {};
let customPrompts = {};
let storageType = "sync";     // current user preference

// ── Helpers ──────────────────────────────────────────────────────────
function normalizeModel(model) {
  const v = typeof model === "string" ? model.trim() : "";
  if (!v || LEGACY_MODELS.has(v) || !SUPPORTED_MODELS.has(v)) return DEFAULT_MODEL;
  return v;
}

function syncGet(keys) { return new Promise((r) => chrome.storage.sync.get(keys, r)); }
function localGet(keys) { return new Promise((r) => chrome.storage.local.get(keys, r)); }
function localSet(v)    { return new Promise((r) => chrome.storage.local.set(v, r)); }
function sessionGet(keys) { return new Promise((r) => chrome.storage.session.get(keys, r)); }

function sendMsg(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, resolve));
}

function fmt(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000)    return (n / 1000).toFixed(1) + "k";
  return String(n || 0);
}

// Returns the stored API key based on the user's storage preference.
async function getStoredApiKey() {
  const localData = await localGet(["apiKeyStorage"]);
  const pref = localData.apiKeyStorage || "sync";
  if (pref === "session") {
    const d = await sessionGet(["apiKey"]);
    return d.apiKey || null;
  }
  const d = await syncGet(["apiKey"]);
  return d.apiKey || null;
}

// ── Onboarding ───────────────────────────────────────────────────────

function showObStep(step) {
  obStep = step;
  document.querySelectorAll(".ob-step").forEach((el, i) => {
    el.classList.toggle("hidden", i + 1 !== step);
  });
  document.querySelectorAll(".ob-dot").forEach((dot, i) => {
    dot.classList.toggle("active", i + 1 === step);
    dot.classList.toggle("done", i + 1 < step);
  });
}

function renderObModels() {
  const container = document.getElementById("ob-model-options");
  container.innerHTML = "";
  MODELS.forEach((m) => {
    const card = document.createElement("div");
    card.className = `model-option${m.value === obModel ? " selected" : ""}`;
    card.innerHTML = `<div class="model-option-name">${m.name}</div><div class="model-option-desc">${m.desc}</div>`;
    card.addEventListener("click", () => {
      obModel = m.value;
      document.querySelectorAll(".model-option").forEach((c) => c.classList.remove("selected"));
      card.classList.add("selected");
    });
    container.appendChild(card);
  });
}

function renderObCategories() {
  const container = document.getElementById("ob-category-list");
  container.innerHTML = "";
  for (const [key, cat] of Object.entries(obCategories)) {
    const row = document.createElement("div");
    row.className = "ob-cat-row";
    row.innerHTML = `
      <div class="ob-cat-info">
        <span class="ob-cat-emoji">${cat.emoji}</span>
        <span class="ob-cat-label">${cat.label}</span>
      </div>
      <label class="toggle">
        <input type="checkbox" ${cat.show ? "checked" : ""}>
        <div class="toggle-slider"></div>
      </label>
    `;
    row.querySelector("input").addEventListener("change", (e) => {
      obCategories[key].show = e.target.checked;
    });
    container.appendChild(row);
  }
}

async function finishOnboarding() {
  // Save API key to the chosen storage
  if (obStorageType === "session") {
    await chrome.storage.session.set({ apiKey: obApiKey });
    await chrome.storage.sync.remove("apiKey");
  } else {
    await chrome.storage.sync.set({ apiKey: obApiKey });
  }

  await chrome.storage.sync.set({
    model: obModel,
    categories: obCategories,
    enabled: true,
    onboardingDone: true
  });
  await localSet({ apiKeyStorage: obStorageType });

  categories = JSON.parse(JSON.stringify(obCategories));
  storageType = obStorageType;

  document.getElementById("onboarding").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");

  document.getElementById("masterToggle").checked = true;
  document.getElementById("modelSelect").value = obModel;
  renderCategories();
  updateStorageUI();
  showView("stats");
  await loadStats();
}

function initOnboarding(syncData) {
  document.getElementById("onboarding").classList.remove("hidden");
  document.getElementById("app").classList.add("hidden");

  if (syncData.categories) obCategories = JSON.parse(JSON.stringify(syncData.categories));
  if (syncData.model)      obModel = normalizeModel(syncData.model);

  renderObModels();
  renderObCategories();
  showObStep(1);

  // Storage option cards
  document.querySelectorAll(".storage-option").forEach((card) => {
    card.addEventListener("click", () => {
      obStorageType = card.dataset.value;
      document.querySelectorAll(".storage-option").forEach((c) => c.classList.remove("selected"));
      card.classList.add("selected");
    });
  });

  // API key input
  const apiInput = document.getElementById("ob-api-key");
  const keyError = document.getElementById("ob-key-error");

  apiInput.addEventListener("focus", function () {
    if (this.value.startsWith("••")) this.value = "";
    this.type = "text";
  });
  apiInput.addEventListener("blur", function () { this.type = "password"; });

  document.getElementById("ob-next-1").addEventListener("click", () => {
    const key = apiInput.value.trim();
    if (!key || key.length < 10) {
      apiInput.classList.add("error");
      keyError.classList.remove("hidden");
      return;
    }
    apiInput.classList.remove("error");
    keyError.classList.add("hidden");
    obApiKey = key;
    showObStep(2);
  });

  document.getElementById("ob-back-2").addEventListener("click", () => showObStep(1));
  document.getElementById("ob-next-2").addEventListener("click", () => showObStep(3));
  document.getElementById("ob-back-3").addEventListener("click", () => showObStep(2));
  document.getElementById("ob-finish").addEventListener("click", finishOnboarding);
}

// ── Stats ─────────────────────────────────────────────────────────────

async function loadStats() {
  const [tabs, localData] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    localGet(["stats"])
  ]);

  const tab = tabs[0];
  const isXTab = tab?.url && (tab.url.includes("x.com") || tab.url.includes("twitter.com"));

  let sessStats = { filtered: 0, passed: 0 };
  if (tab?.id && isXTab) {
    const resp = await sendMsg({ type: "getSessionStats", tabId: tab.id });
    if (resp) sessStats = resp;
  }

  const total = localData.stats || { filtered: 0, passed: 0 };

  document.getElementById("sessApproved").textContent  = fmt(sessStats.passed);
  document.getElementById("sessBlocked").textContent   = fmt(sessStats.filtered);
  document.getElementById("totalApproved").textContent = fmt(total.passed);
  document.getElementById("totalBlocked").textContent  = fmt(total.filtered);

  const badge = document.getElementById("siteBadge");
  badge.textContent = isXTab ? "x.com" : "open x.com";
  badge.classList.toggle("warn", !isXTab);
}

// ── View switching ────────────────────────────────────────────────────

function showView(view) {
  const isSettings = view === "settings";
  document.getElementById("statsView").classList.toggle("hidden", isSettings);
  document.getElementById("settingsView").classList.toggle("hidden", !isSettings);
  document.getElementById("settingsBtn").classList.toggle("active", isSettings);
}

// ── Storage preference UI ─────────────────────────────────────────────

function updateStorageUI() {
  const label = document.getElementById("storageLabel");
  const btn   = document.getElementById("storageToggleBtn");
  if (storageType === "session") {
    label.textContent = "Stored: Private (session only)";
    btn.textContent   = "Switch to Convenient";
  } else {
    label.textContent = "Stored: Convenient (persistent)";
    btn.textContent   = "Switch to Private";
  }
}

async function switchStorageMode() {
  const newType = storageType === "sync" ? "session" : "sync";
  const currentKey = await getStoredApiKey();

  // Move key to the new storage
  if (currentKey) {
    if (newType === "session") {
      await chrome.storage.session.set({ apiKey: currentKey });
      await chrome.storage.sync.remove("apiKey");
    } else {
      await chrome.storage.sync.set({ apiKey: currentKey });
      await chrome.storage.session.remove("apiKey");
    }
  }

  storageType = newType;
  await localSet({ apiKeyStorage: newType });
  updateStorageUI();
}

// ── Category list with prompt editors ────────────────────────────────

function renderCategories() {
  const list = document.getElementById("categoryList");
  list.innerHTML = "";

  for (const [key, cat] of Object.entries(categories)) {
    const hasCustom = !!(customPrompts[key]);
    const row = document.createElement("div");
    row.className = "cat-row";
    row.innerHTML = `
      <div class="cat-main">
        <div class="cat-info">
          <span class="cat-emoji">${cat.emoji}</span>
          <span class="cat-label">${cat.label}</span>
          <span class="cat-custom-badge${hasCustom ? "" : " hidden"}">custom</span>
        </div>
        <div class="cat-controls">
          <button class="cat-edit-btn${hasCustom ? " active" : ""}" title="Customize filter prompt">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          </button>
          <label class="toggle">
            <input type="checkbox" data-key="${key}" ${cat.show ? "checked" : ""}>
            <div class="toggle-slider"></div>
          </label>
        </div>
      </div>
      <div class="cat-editor hidden">
        <div class="cat-editor-label">Classification hint for "${cat.label}"</div>
        <textarea class="cat-prompt-textarea">${customPrompts[key] || CATEGORY_DEFAULTS[key] || cat.label}</textarea>
        <div class="cat-editor-footer">
          <button class="cat-reset-btn">Reset to default</button>
          <div class="cat-editor-btns">
            <button class="cat-cancel-btn">Cancel</button>
            <button class="cat-save-prompt-btn">Save</button>
          </div>
        </div>
      </div>
    `;

    const toggle   = row.querySelector("input[type=checkbox]");
    const editBtn  = row.querySelector(".cat-edit-btn");
    const editor   = row.querySelector(".cat-editor");
    const textarea = row.querySelector(".cat-prompt-textarea");
    const badge    = row.querySelector(".cat-custom-badge");

    // Category show/hide toggle
    toggle.addEventListener("change", (e) => {
      categories[key].show = e.target.checked;
      chrome.storage.sync.set({ categories });
    });

    // Open/close prompt editor
    editBtn.addEventListener("click", () => {
      const isOpen = !editor.classList.contains("hidden");
      // Close all other open editors first
      document.querySelectorAll(".cat-editor").forEach((e) => e.classList.add("hidden"));
      document.querySelectorAll(".cat-edit-btn").forEach((b) => b.classList.remove("active"));
      if (!isOpen) {
        editor.classList.remove("hidden");
        editBtn.classList.add("active");
        textarea.focus();
      }
    });

    // Cancel
    row.querySelector(".cat-cancel-btn").addEventListener("click", () => {
      textarea.value = customPrompts[key] || "";
      editor.classList.add("hidden");
      editBtn.classList.toggle("active", !!customPrompts[key]);
    });

    // Reset to default
    row.querySelector(".cat-reset-btn").addEventListener("click", () => {
      textarea.value = CATEGORY_DEFAULTS[key] || cat.label;
    });

    // Save prompt — only store if it differs from the default
    row.querySelector(".cat-save-prompt-btn").addEventListener("click", () => {
      const val = textarea.value.trim();
      const isDefault = val === (CATEGORY_DEFAULTS[key] || cat.label).trim() || val === "";
      if (!isDefault) {
        customPrompts[key] = val;
      } else {
        delete customPrompts[key];
      }
      chrome.storage.sync.set({ customPrompts });

      const hasCustomNow = !!val;
      badge.classList.toggle("hidden", !hasCustomNow);
      editBtn.classList.toggle("active", hasCustomNow);
      editor.classList.add("hidden");
    });

    list.appendChild(row);
  }
}

// ── API key save ──────────────────────────────────────────────────────

async function saveApiKey() {
  const input = document.getElementById("apiKeyInput");
  const btn   = document.getElementById("saveKeyBtn");
  const key   = input.value.trim();
  if (!key || key.startsWith("••")) return;

  if (storageType === "session") {
    await chrome.storage.session.set({ apiKey: key });
    await chrome.storage.sync.remove("apiKey");
  } else {
    await chrome.storage.sync.set({ apiKey: key });
  }

  btn.textContent = "Saved!";
  btn.classList.add("saved");
  input.value = "••••••••••" + key.slice(-6);
  input.type = "password";
  setTimeout(() => { btn.textContent = "Save"; btn.classList.remove("saved"); }, 2000);
}

// ── Main app init ─────────────────────────────────────────────────────

async function initApp(syncData) {
  document.getElementById("onboarding").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");

  // Load state
  const localData = await localGet(["apiKeyStorage"]);
  storageType = localData.apiKeyStorage || "sync";
  categories = syncData.categories || DEFAULT_CATEGORIES;
  customPrompts = syncData.customPrompts || {};

  const normalizedModel = normalizeModel(syncData.model);
  if (syncData.model !== normalizedModel) chrome.storage.sync.set({ model: normalizedModel });

  // Populate settings fields
  document.getElementById("masterToggle").checked = syncData.enabled !== false;
  document.getElementById("modelSelect").value = normalizedModel;

  const currentKey = await getStoredApiKey();
  if (currentKey) {
    document.getElementById("apiKeyInput").value = "••••••••••" + currentKey.slice(-6);
  }

  renderCategories();
  updateStorageUI();
  await loadStats();

  // ── Event listeners ─────────────────────────────────────────────

  document.getElementById("masterToggle").addEventListener("change", (e) => {
    chrome.storage.sync.set({ enabled: e.target.checked });
  });

  document.getElementById("settingsBtn").addEventListener("click", () => {
    const isSettings = !document.getElementById("settingsView").classList.contains("hidden");
    showView(isSettings ? "stats" : "settings");
  });

  document.getElementById("backBtn").addEventListener("click", () => showView("stats"));

  document.getElementById("saveKeyBtn").addEventListener("click", saveApiKey);
  document.getElementById("apiKeyInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveApiKey();
  });
  document.getElementById("apiKeyInput").addEventListener("focus", function () {
    if (this.value.startsWith("••")) { this.value = ""; this.type = "text"; }
  });
  document.getElementById("apiKeyInput").addEventListener("blur", function () {
    this.type = "password";
  });

  document.getElementById("modelSelect").addEventListener("change", (e) => {
    chrome.storage.sync.set({ model: e.target.value });
  });

  document.getElementById("storageToggleBtn").addEventListener("click", switchStorageMode);

  document.getElementById("resetStatsBtn").addEventListener("click", async () => {
    await localSet({ stats: { filtered: 0, passed: 0 } });
    await sendMsg({ type: "resetAllSessionStats" });
    await loadStats();
  });

  document.getElementById("privacyLink").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("privacy.html") });
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "local" && changes.stats) await loadStats();
    if (area === "sync" && changes.enabled) {
      document.getElementById("masterToggle").checked = changes.enabled.newValue !== false;
    }
    if (area === "sync" && changes.categories) {
      categories = changes.categories.newValue;
      if (!document.getElementById("settingsView").classList.contains("hidden")) renderCategories();
    }
    if (area === "sync" && changes.customPrompts) {
      customPrompts = changes.customPrompts.newValue || {};
    }
  });
}

// ── Bootstrap ─────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  const syncData = await syncGet(["apiKey", "model", "categories", "enabled", "onboardingDone", "customPrompts"]);

  if (!syncData.onboardingDone) {
    initOnboarding(syncData);
  } else {
    await initApp(syncData);
  }
});
