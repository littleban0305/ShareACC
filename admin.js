(() => {
  const text = window.eloText;
  const copy = window.ELOSKIN2_TEXT;
  const $ = (selector) => document.querySelector(selector);
  const SAVE_DELAY_MS = 700;
  const MAX_ROWS = 100;
  const TAG_LIMIT = 10;
  const TAG_MAX_LENGTH = 20;
  const DEFAULT_TAGS = ["熱門", "新品", "特價", "稀有", "限量"];
  const CATEGORY_KEYS = window.eloCategories.KEYS; // v2.8.17：15 個 CS2 類別（categories.js）

  const productList = $("#admin-product-list");
  const productSearch = $("#admin-product-search");
  const productFilter = $("#admin-product-filter");
  const productCount = $("#admin-product-count");
  const productEmpty = $("#admin-product-empty");
  const saveIndicator = $("#admin-save-indicator");
  const notice = $("#admin-notice");
  const noticeText = $("#admin-notice-text");
  const verifyButton = $("#admin-verify-email");
  const verifyCheckButton = $("#admin-verify-check");
  const tagSuggestions = $("#admin-tag-suggestions");

  const createForm = $("#admin-create-form");
  const createStatus = $("#admin-create-status");
  const createSubmit = $("#admin-create-submit");
  const stackNote = $("#admin-stack-note");
  const createArt = $("#admin-create-art");
  const createSourceLabel = $("#admin-create-source");
  const steamPicker = $("#admin-steam-picker");
  const steamGrid = $("#admin-steam-grid");
  const steamSearch = $("#admin-steam-search");
  const steamStatus = $("#admin-steam-status");
  const imageField = $("#admin-create-image-field");

  let currentUser = null;
  let isAdmin = false;
  let emailVerified = false;
  let activeSaves = 0;
  let failedSaves = 0;
  let productRenderQueued = false;
  let listings = [];
  let listingsLoaded = false;
  let listingsError = "";
  let stopListings = null;
  let createMode = "custom";
  let steamItems = [];
  let steamLoadState = "idle";
  let selectedSteamItem = null;
  let createTags = null;
  const productTimers = new Map();
  const confirmTimers = new WeakMap();

  function db() {
    return window.eloFirebaseDb || null;
  }

  function canEdit() {
    return isAdmin && emailVerified && Boolean(db());
  }

  // ---------- Shared helpers ----------

  // 網站只賣 CS2；舊的非 CS2 商品會照原本的名字顯示，方便管理員找出來刪掉
  function categoryLabel(key) {
    if (CATEGORY_KEYS.includes(key)) return copy.categories[key];
    return copy.categories.uncategorized;
  }

  function gameLabel(game) {
    return !game || game === "CS2" ? copy.games.cs2 : String(game);
  }

  function detectCategoryKey(name, type, marketHashName) {
    return window.eloCategories.detect(name, type, marketHashName);
  }

  function createField(labelKey, input, extraClass = "", hintKey = "") {
    const label = document.createElement("label");
    label.className = `admin-field ${extraClass}`.trim();
    const caption = document.createElement("span");
    caption.className = "admin-field-label";
    caption.textContent = text(labelKey);
    label.append(caption, input);
    if (hintKey) {
      const hint = document.createElement("small");
      hint.className = "admin-field-hint";
      hint.textContent = text(hintKey);
      label.append(hint);
    }
    return label;
  }

  function artElement(imageUrl, fallback) {
    const wrap = document.createElement("div");
    wrap.className = "admin-product-art";
    setArt(wrap, imageUrl, fallback);
    return wrap;
  }

  function setArt(wrap, imageUrl, fallback) {
    wrap.replaceChildren();
    if (/^https:\/\//.test(imageUrl || "")) {
      const image = document.createElement("img");
      image.src = imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => { wrap.textContent = fallback; });
      wrap.append(image);
    } else {
      wrap.textContent = fallback;
    }
  }

  function armConfirm(button, confirmKey, resetKey) {
    if (button.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(button));
      return true;
    }
    button.classList.add("is-confirming");
    button.textContent = text(confirmKey);
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = text(resetKey);
    }, 3000));
    return false;
  }

  function editingInside(container) {
    const active = document.activeElement;
    return Boolean(active) && container.contains(active) && active.matches("input, textarea, select");
  }

  function parsePrice(value) {
    const trimmed = String(value).trim();
    if (trimmed === "") return { value: null };
    const number = Number(trimmed);
    if (!Number.isInteger(number) || number < 0 || number > 10000000) return { error: "admin.priceInvalid" };
    return { value: number };
  }

  function createTwdInput() {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "any";
    input.inputMode = "decimal";
    input.placeholder = text("admin.twdPlaceholder");
    input.dataset.field = "twd";
    return input;
  }

  // v2.8.12：填 Steam 市價就自動算點數（×1.5，取 5 的倍數，最低 5 點，pricing.js）。
  // 只有改市價時才會蓋掉點數；自己改點數不會動到市價，也不會被蓋掉。市價空白時點數不動。
  // 回傳 false 代表市價格式錯誤
  function syncPriceFields(source, twdInput, priceInput) {
    if (source !== twdInput) return true;
    const points = window.eloPricing?.fromMarket(twdInput.value);
    if (points === null || points === undefined) return false;
    if (points !== "") priceInput.value = String(points);
    return true;
  }

  function parseStock(value) {
    const number = Number(String(value).trim() || "0");
    if (!Number.isInteger(number) || number < 0 || number > 100000) return { error: "admin.stockInvalid" };
    return { value: number };
  }

  // ---------- Tag editor ----------

  function refreshTagSuggestions() {
    const tags = new Set(DEFAULT_TAGS);
    listings.forEach((listing) => (listing.tags || []).forEach((tag) => tags.add(tag)));
    tagSuggestions.replaceChildren(...[...tags].map((tag) => {
      const option = document.createElement("option");
      option.value = tag;
      return option;
    }));
  }

  function createTagEditor(initialTags, onChange) {
    let tags = [...initialTags];
    const editor = document.createElement("div");
    editor.className = "admin-tag-editor";
    const chips = document.createElement("div");
    chips.className = "admin-tag-chips";
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = TAG_MAX_LENGTH;
    input.placeholder = text("admin.tagsPlaceholder");
    input.setAttribute("list", "admin-tag-suggestions");
    input.dataset.tagInput = "";
    editor.append(chips, input);

    function render() {
      chips.replaceChildren(...tags.map((tag) => {
        const chip = document.createElement("span");
        chip.className = "admin-tag-chip";
        const label = document.createElement("span");
        label.textContent = tag;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", text("admin.tagRemove", { tag }));
        remove.addEventListener("click", () => {
          tags = tags.filter((value) => value !== tag);
          render();
          onChange(tags);
          input.focus();
        });
        chip.append(label, remove);
        return chip;
      }));
      input.disabled = editor.classList.contains("is-disabled");
      input.placeholder = tags.length >= TAG_LIMIT ? text("admin.tagLimit") : text("admin.tagsPlaceholder");
    }

    function commit() {
      const values = input.value.split(/[,，]/).map((value) => value.trim().slice(0, TAG_MAX_LENGTH)).filter(Boolean);
      input.value = "";
      let changed = false;
      for (const value of values) {
        if (tags.length >= TAG_LIMIT || tags.includes(value)) continue;
        tags.push(value);
        changed = true;
      }
      if (changed) {
        render();
        onChange(tags);
      }
    }

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === ",") {
        event.preventDefault();
        commit();
      } else if (event.key === "Backspace" && !input.value && tags.length) {
        tags.pop();
        render();
        onChange(tags);
      }
    });
    input.addEventListener("change", commit);
    input.addEventListener("blur", commit);
    render();

    return {
      element: editor,
      getTags: () => [...tags],
      setTags: (next) => { tags = [...next]; render(); },
      setDisabled: (disabled) => {
        editor.classList.toggle("is-disabled", disabled);
        editor.querySelectorAll("input, button").forEach((element) => { element.disabled = disabled; });
      }
    };
  }

  // ---------- Save indicator ----------

  function pendingCount() {
    return productTimers.size + activeSaves;
  }

  function updateSaveIndicator() {
    if (pendingCount() > 0) {
      saveIndicator.textContent = text("admin.saving");
      saveIndicator.dataset.kind = "info";
    } else if (failedSaves > 0) {
      saveIndicator.textContent = text("admin.saveFailed");
      saveIndicator.dataset.kind = "error";
    } else {
      saveIndicator.textContent = text("admin.allSaved");
      saveIndicator.dataset.kind = "success";
    }
  }

  async function trackSave(task) {
    activeSaves += 1;
    updateSaveIndicator();
    try {
      await task();
      return true;
    } catch (error) {
      console.warn("Admin save failed:", error);
      return error;
    } finally {
      activeSaves -= 1;
      updateSaveIndicator();
    }
  }

  // ---------- Notice ----------

  function updateNotice() {
    let message = "";
    if (!db()) message = text("admin.firestoreUnavailable");
    else if (!emailVerified) message = text("admin.emailUnverified", { email: window.eloFirebaseAuth?.currentUser?.email || "" });
    else if (listingsError) message = text("admin.listingsError", { message: listingsError });
    notice.hidden = !message;
    noticeText.textContent = message;
    verifyButton.hidden = !isAdmin || emailVerified || !db();
    verifyCheckButton.hidden = verifyButton.hidden;
  }

  verifyButton.addEventListener("click", async () => {
    const user = window.eloFirebaseAuth.currentUser;
    try {
      // 點完信裡的連結會回到網站
      await user.sendEmailVerification({ url: `${location.origin}${location.pathname}#admin` });
      noticeText.textContent = text("admin.verificationSent", { email: user.email || "" });
    } catch (error) {
      noticeText.textContent = error.code === "auth/too-many-requests"
        ? text("admin.verificationTooMany")
        : text("admin.verificationError", { message: error.message });
    }
  });

  // 驗證完不用登出：重新讀一次帳號狀態、換新的登入憑證，Firestore 規則就會認得
  async function refreshVerification(showResult) {
    const auth = window.eloFirebaseAuth;
    const user = auth?.currentUser;
    if (!user || emailVerified) return;
    if (showResult) noticeText.textContent = text("admin.verifyChecking");
    try {
      await user.reload();
      const fresh = auth.currentUser;
      if (fresh?.emailVerified) {
        await fresh.getIdToken(true);
        window.eloRefreshAccount?.(fresh);
        noticeText.textContent = text("admin.verifyDone");
      } else if (showResult) {
        noticeText.textContent = text("admin.verifyStillPending");
      }
    } catch (error) {
      if (showResult) noticeText.textContent = text("admin.verificationError", { message: error.message });
    }
  }

  verifyCheckButton.addEventListener("click", () => refreshVerification(true));
  // 從信箱切回來時自動檢查一次
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && isAdmin && !emailVerified) refreshVerification(false);
  });

  // ---------- Tabs ----------

  function showTab(name) {
    document.querySelectorAll("[data-admin-tab]").forEach((tab) => {
      const active = tab.dataset.adminTab === name;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
    });
  }

  document.querySelectorAll("[data-admin-tab]").forEach((tab) => {
    tab.addEventListener("click", () => showTab(tab.dataset.adminTab));
  });

  // ---------- Create listing modal ----------

  const createModal = $("#admin-create-modal");
  // 放到 body 底下，避免被頁面的層級蓋住（手機頂欄會壓在視窗上）
  document.body.append(createModal);

  function openCreate() {
    showTab("products");
    createModal.hidden = false;
    document.body.classList.add("admin-modal-open");
    if (createMode === "steam" && steamLoadState === "idle") loadSteamInventory();
  }

  function closeCreate() {
    createModal.hidden = true;
    document.body.classList.remove("admin-modal-open");
  }

  $("#admin-create-open").addEventListener("click", openCreate);
  $("#admin-create-close").addEventListener("click", closeCreate);
  createModal.addEventListener("click", (event) => {
    if (event.target === createModal) closeCreate();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !createModal.hidden) closeCreate();
  });

  // ---------- Listings data ----------

  // v2.8.17：舊商品的類別是「武器」(weapon)／「商品」(item) 或其他舊值時，照名稱和 Steam 類型自動換成新類別。
  // 判斷不出來的留著，商品列表顯示「未分類」，管理員自己選。每個商品這次開網頁只試一次（規則還沒發布會失敗，下次開再試）。
  const migratedCategoryIds = new Set();
  function migrateCategories() {
    if (!canEdit()) return;
    listings.forEach((listing) => {
      if (CATEGORY_KEYS.includes(listing.category) || migratedCategoryIds.has(listing.id)) return;
      migratedCategoryIds.add(listing.id);
      const key = detectCategoryKey(listing.name, listing.steam?.type, listing.steam?.marketHashName);
      if (!key) return;
      db().collection("listings").doc(listing.id).update({ category: key, updatedAt: Date.now() })
        .catch((error) => console.warn("Category migration failed:", listing.id, error.code || error.message));
    });
  }

  function startListingsListener() {
    if (stopListings || !canEdit()) return;
    stopListings = db().collection("listings").onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
      listings = next.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      listingsLoaded = true;
      listingsError = "";
      migrateCategories();
      refreshTagSuggestions();
      updateNotice();
      queueProductRender(true);
      renderSteamGrid();
    }, (error) => {
      listingsLoaded = true;
      listingsError = error.code || error.message;
      updateNotice();
      queueProductRender();
    });
  }

  function stopListingsListener() {
    if (typeof stopListings === "function") stopListings();
    stopListings = null;
    listings = [];
    listingsLoaded = false;
  }

  function listingById(id) {
    return listings.find((listing) => listing.id === id);
  }

  // ---------- Listings manager ----------

  function matchesFilter(listing) {
    const term = productSearch.value.trim().toLocaleLowerCase("zh-Hant");
    const haystack = [listing.name, categoryLabel(listing.category), gameLabel(listing.game), ...(listing.tags || [])]
      .join(" ").toLocaleLowerCase("zh-Hant");
    if (term && !haystack.includes(term)) return false;
    switch (productFilter.value) {
      case "listed": return listing.listed === true;
      case "unlisted": return listing.listed !== true;
      case "unpriced": return !Number.isInteger(listing.price);
      case "missing": return Boolean(listing.missing);
      default: return true;
    }
  }

  function productListBusy() {
    return editingInside(productList) || productTimers.size > 0;
  }

  function queueProductRender(syncFirst = false) {
    if (productListBusy()) {
      productRenderQueued = true;
      if (syncFirst) syncProductRows();
      return;
    }
    productRenderQueued = false;
    renderProducts();
  }

  function fillRowValues(row, listing) {
    row.querySelector("[data-field='name']").value = listing.name || "";
    row.querySelector("[data-field='category']").value = CATEGORY_KEYS.includes(listing.category) ? listing.category : "";
    row.querySelector("[data-field='price']").value = Number.isInteger(listing.price) ? listing.price : "";
    row.querySelector("[data-field='stock']").value = Number.isInteger(listing.stock) ? listing.stock : 0;
    row.querySelector("[data-field='description']").value = listing.description || "";
    row.tagEditor?.setTags(listing.tags || []);
    const listed = listing.listed === true;
    const toggle = row.querySelector("[data-visibility-toggle]");
    toggle.textContent = listed ? text("admin.takeDown") : text("admin.publish");
    toggle.classList.toggle("is-hidden", !listed);
    toggle.setAttribute("aria-pressed", String(listed));
    row.classList.toggle("is-unlisted", !listed);
    const state = row.querySelector(".admin-row-state");
    const missing = !listed && listing.missing ? listing.missing : null;
    state.textContent = missing ? text("admin.missingState") : listed ? text("admin.listed") : text("admin.unlisted");
    state.dataset.kind = listed ? "on" : "off";
    // v2.8.43：小助理發現物品不在主帳號物品欄 → 暫時下架，讓管理員選保留或刪除
    const box = row.querySelector(".admin-missing");
    box.hidden = !missing;
    if (missing) {
      const note = document.createElement("span");
      note.className = "admin-missing-note";
      note.textContent = text(missing.kept ? "admin.missingKept" : "admin.missingNote");
      const actions = [];
      if (!missing.kept) {
        const keep = document.createElement("button");
        keep.type = "button";
        keep.className = "admin-ghost-button";
        keep.dataset.missingKeep = "";
        keep.textContent = text("admin.missingKeep");
        actions.push(keep);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "admin-faq-delete";
      remove.dataset.listingDelete = "";
      remove.textContent = text("admin.deleteListing");
      actions.push(remove);
      box.replaceChildren(note, ...actions);
      box.querySelectorAll("button").forEach((button) => { button.disabled = !canEdit(); });
    } else {
      box.replaceChildren();
    }
  }

  function buildProductRow(listing) {
    const row = document.createElement("article");
    row.className = "admin-product-row admin-listing-row";
    row.dataset.listingId = listing.id;

    const summary = document.createElement("div");
    summary.className = "admin-product-summary";
    const meta = document.createElement("div");
    meta.className = "admin-product-meta";
    const title = document.createElement("strong");
    title.textContent = listing.name;
    title.title = listing.name;
    const details = document.createElement("span");
    details.textContent = [
      gameLabel(listing.game),
      categoryLabel(listing.category),
      listing.source === "steam" ? text("admin.sourceSteam") : text("admin.sourceCustom")
    ].filter(Boolean).join(" · ");
    const state = document.createElement("span");
    state.className = "admin-row-state";
    meta.append(title, details, state);
    summary.append(artElement(listing.imageUrl, categoryLabel(listing.category)), meta);

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 100;
    nameInput.dataset.field = "name";
    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.min = "0";
    priceInput.max = "10000000";
    priceInput.step = "1";
    priceInput.inputMode = "numeric";
    priceInput.placeholder = text("admin.pricePlaceholder");
    priceInput.dataset.field = "price";
    const stockInput = document.createElement("input");
    stockInput.type = "number";
    stockInput.min = "0";
    stockInput.max = "100000";
    stockInput.step = "1";
    stockInput.inputMode = "numeric";
    stockInput.dataset.field = "stock";
    const descriptionInput = document.createElement("input");
    descriptionInput.type = "text";
    descriptionInput.maxLength = 500;
    descriptionInput.placeholder = text("admin.descriptionPlaceholder");
    descriptionInput.dataset.field = "description";

    const tagEditor = createTagEditor(listing.tags || [], () => scheduleProductSave(listing.id));
    row.tagEditor = tagEditor;

    const twdInput = createTwdInput();

    // v2.8.17：每個商品都可以改類別（舊的「武器」「商品」判斷不出來時顯示「未分類」，選一個就會存）
    const categorySelect = document.createElement("select");
    categorySelect.className = "admin-select";
    categorySelect.dataset.field = "category";
    categorySelect.replaceChildren(...categoryOptions());

    const fields = document.createElement("div");
    fields.className = "admin-product-fields admin-listing-fields";
    fields.append(
      createField("admin.fieldName", nameInput, "admin-field-name"),
      createField("admin.fieldCategory", categorySelect),
      createField("admin.fieldTwd", twdInput),
      createField("admin.fieldPrice", priceInput),
      createField("admin.fieldStock", stockInput),
      createField("admin.fieldDescription", descriptionInput, "admin-field-wide"),
      createField("admin.fieldTags", tagEditor.element, "admin-field-wide")
    );

    const actions = document.createElement("div");
    actions.className = "admin-product-actions";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "admin-visibility-toggle";
    toggle.dataset.visibilityToggle = "";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "admin-faq-delete";
    remove.dataset.listingDelete = "";
    remove.textContent = text("admin.deleteListing");
    const status = document.createElement("span");
    status.className = "admin-row-status";
    status.setAttribute("role", "status");
    actions.append(toggle, remove, status);

    const missingBox = document.createElement("div");
    missingBox.className = "admin-missing";
    missingBox.setAttribute("role", "status");

    row.append(summary, fields, actions, missingBox);
    fillRowValues(row, listing);
    const editable = canEdit();
    row.querySelectorAll("input, button, select").forEach((element) => { element.disabled = !editable; });
    tagEditor.setDisabled(!editable);
    return row;
  }

  function renderProducts() {
    if (!listingsLoaded) {
      productList.replaceChildren();
      productEmpty.hidden = false;
      productEmpty.textContent = canEdit() ? text("admin.listingsLoading") : "";
      productCount.textContent = "";
      return;
    }
    const matching = listings.filter(matchesFilter);
    const shown = matching.slice(0, MAX_ROWS);
    const fragment = document.createDocumentFragment();
    shown.forEach((listing) => fragment.append(buildProductRow(listing)));
    productList.replaceChildren(fragment);
    productEmpty.hidden = shown.length > 0;
    productEmpty.textContent = listings.length ? text("admin.noProducts") : text("admin.listingsEmpty");
    productCount.textContent = matching.length > MAX_ROWS
      ? text("admin.countLimited", { shown: MAX_ROWS, total: matching.length })
      : text("admin.count", { total: matching.length });
  }

  function syncProductRows() {
    productList.querySelectorAll(".admin-listing-row").forEach((row) => {
      const listing = listingById(row.dataset.listingId);
      if (!listing || editingInside(row) || productTimers.has(row.dataset.listingId)) return;
      fillRowValues(row, listing);
    });
  }

  function rowFor(id) {
    return [...productList.querySelectorAll(".admin-listing-row")].find((row) => row.dataset.listingId === id);
  }

  function setRowStatus(row, key, kind) {
    const status = row?.querySelector(".admin-row-status");
    if (!status) return;
    status.textContent = key ? text(key) : "";
    status.dataset.kind = kind || "";
  }

  function readRow(row) {
    const name = row.querySelector("[data-field='name']").value.trim();
    if (!name) return { error: "admin.nameRequired" };
    const price = parsePrice(row.querySelector("[data-field='price']").value);
    if (price.error) return price;
    const stock = parseStock(row.querySelector("[data-field='stock']").value);
    if (stock.error) return stock;
    const category = row.querySelector("[data-field='category']").value;
    return {
      data: {
        name,
        ...(CATEGORY_KEYS.includes(category) ? { category } : {}),
        price: price.value,
        stock: stock.value,
        description: row.querySelector("[data-field='description']").value.trim(),
        tags: row.tagEditor.getTags(),
        updatedAt: Date.now()
      }
    };
  }

  async function saveListing(id) {
    productTimers.delete(id);
    const row = rowFor(id);
    if (!row || !listingById(id) || !canEdit()) {
      updateSaveIndicator();
      return;
    }
    const result = readRow(row);
    if (result.error) {
      setRowStatus(row, result.error, "error");
      updateSaveIndicator();
      return;
    }
    // v2.8.44：管理員自己改了庫存，就清掉小助理自動調整的記號（以後不會再調回原本的數量）
    if (Number(listingById(id).stock) !== result.data.stock && listingById(id).stockAdjust) result.data.stockAdjust = null;
    setRowStatus(row, "admin.rowSaving", "info");
    const outcome = await trackSave(() => db().collection("listings").doc(id).update(result.data));
    const latestRow = rowFor(id);
    if (outcome === true) {
      failedSaves = 0;
      if (!productTimers.has(id)) setRowStatus(latestRow, "admin.rowSaved", "success");
    } else {
      failedSaves += 1;
      setRowStatus(latestRow, "admin.rowSaveFailed", "error");
    }
    updateSaveIndicator();
    if (productRenderQueued) queueProductRender();
  }

  function scheduleProductSave(id) {
    window.clearTimeout(productTimers.get(id));
    productTimers.set(id, window.setTimeout(() => saveListing(id), SAVE_DELAY_MS));
    setRowStatus(rowFor(id), "admin.rowEditing", "info");
    updateSaveIndicator();
  }

  function flushProductSave(id) {
    if (!productTimers.has(id)) return;
    window.clearTimeout(productTimers.get(id));
    saveListing(id);
  }

  productList.addEventListener("input", (event) => {
    const row = event.target.closest(".admin-listing-row");
    const field = event.target.dataset.field;
    if (!row || !field) return;
    if (field === "twd" || field === "price") {
      const ok = syncPriceFields(event.target, row.querySelector("[data-field='twd']"), row.querySelector("[data-field='price']"));
      if (!ok) {
        setRowStatus(row, "admin.twdInvalid", "error");
        return;
      }
    }
    scheduleProductSave(row.dataset.listingId);
  });

  productList.addEventListener("focusout", (event) => {
    const row = event.target.closest(".admin-listing-row");
    if (!row) return;
    window.setTimeout(() => {
      if (editingInside(row)) return;
      flushProductSave(row.dataset.listingId);
      if (productRenderQueued) queueProductRender();
    }, 0);
  });

  productList.addEventListener("click", async (event) => {
    if (!canEdit()) return;
    const row = event.target.closest(".admin-listing-row");
    if (!row) return;
    const id = row.dataset.listingId;
    const listing = listingById(id);
    if (!listing) return;

    const toggle = event.target.closest("[data-visibility-toggle]");
    if (toggle) {
      toggle.disabled = true;
      setRowStatus(row, "admin.rowSaving", "info");
      // 手動上架就清掉「不在物品欄」標記（物品還是不在的話，小助理下次檢查會再下架）
      const publish = listing.listed !== true;
      const outcome = await trackSave(() => db().collection("listings").doc(id)
        .update({ listed: publish, ...(publish && listing.missing ? { missing: null } : {}), updatedAt: Date.now() }));
      toggle.disabled = false;
      if (outcome === true) {
        failedSaves = 0;
        setRowStatus(rowFor(id), "admin.rowSaved", "success");
      } else {
        failedSaves += 1;
        setRowStatus(rowFor(id), "admin.rowSaveFailed", "error");
      }
      updateSaveIndicator();
      return;
    }

    const keep = event.target.closest("[data-missing-keep]");
    if (keep) {
      keep.disabled = true;
      setRowStatus(row, "admin.rowSaving", "info");
      const outcome = await trackSave(() => db().collection("listings").doc(id).update({ "missing.kept": true, updatedAt: Date.now() }));
      if (outcome === true) {
        failedSaves = 0;
        setRowStatus(rowFor(id), "admin.rowSaved", "success");
      } else {
        failedSaves += 1;
        keep.disabled = false;
        setRowStatus(rowFor(id), "admin.rowSaveFailed", "error");
      }
      updateSaveIndicator();
      return;
    }

    const remove = event.target.closest("[data-listing-delete]");
    if (remove) {
      if (!armConfirm(remove, "admin.deleteConfirm", "admin.deleteListing")) return;
      window.clearTimeout(productTimers.get(id));
      productTimers.delete(id);
      remove.disabled = true;
      const outcome = await trackSave(() => db().collection("listings").doc(id).delete());
      if (outcome === true) failedSaves = 0;
      else {
        failedSaves += 1;
        remove.disabled = false;
        setRowStatus(rowFor(id), "admin.rowSaveFailed", "error");
      }
      updateSaveIndicator();
    }
  });

  productSearch.addEventListener("input", renderProducts);
  productFilter.addEventListener("change", renderProducts);

  // ---------- Create listing ----------

  const createFields = {
    name: $("#admin-create-name"),
    category: $("#admin-create-category"),
    price: $("#admin-create-price"),
    twd: $("#admin-create-twd"),
    stock: $("#admin-create-stock"),
    imageUrl: $("#admin-create-image"),
    description: $("#admin-create-description"),
    listed: $("#admin-create-listed")
  };

  // v2.8.17：第一個選項是「未分類」，判斷不出來時要自己選
  function categoryOptions() {
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = copy.categories.uncategorized;
    return [blank, ...CATEGORY_KEYS.map((key) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = categoryLabel(key);
      return option;
    })];
  }

  createFields.category.replaceChildren(...categoryOptions());

  createTags = createTagEditor([], () => {});
  $("#admin-create-tags").replaceWith(createTags.element);
  createTags.element.id = "admin-create-tags";

  function setCreateStatus(key, kind, values) {
    createStatus.textContent = key ? text(key, values) : "";
    createStatus.dataset.kind = kind || "";
  }

  function updateCreatePreview() {
    const imageUrl = createMode === "steam" ? selectedSteamItem?.iconUrl : createFields.imageUrl.value.trim();
    setArt(createArt, imageUrl, categoryLabel(createFields.category.value));
    createSourceLabel.textContent = createMode === "steam"
      ? selectedSteamItem ? text("admin.createSourceSteam", { name: selectedSteamItem.name }) : text("admin.steamSelectFirst")
      : text("admin.createSourceCustom");
  }

  function resetCreateForm() {
    createForm.reset();
    createFields.stock.value = "1";
    createFields.listed.checked = true;
    createFields.category.value = "";
    createTags.setTags([]);
    selectedSteamItem = null;
    steamGrid.querySelectorAll(".is-selected").forEach((element) => element.classList.remove("is-selected"));
    showStackNote();
    updateCreatePreview();
  }

  // ---------- v2.8.44：同名物品疊加到原本那筆 ----------
  // 名稱一樣 = 市場名稱去掉最後的磨損等級括號（不同磨損也疊在一起）；StatTrak™、紀念品是名稱的一部分，不會跟一般版疊
  const WEAR_SUFFIX = /\s*\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)\s*$/;
  function baseName(marketHashName) {
    return String(marketHashName || "").replace(WEAR_SUFFIX, "").trim();
  }

  // 要疊加到哪一筆：從 Steam 上架、名稱一樣的商品（有好幾筆就用最早上架的）
  function stackTarget(item) {
    const name = baseName(item?.marketHashName);
    if (!name) return null;
    return listings.filter((listing) => listing.source === "steam" && baseName(listing.steam?.marketHashName) === name)
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))[0] || null;
  }

  function newStackIds(item, target) {
    const have = new Set((target?.steam?.assetIds || []).map(String));
    return item.assetIds.map(String).filter((id) => !have.has(id));
  }

  function showStackNote() {
    const target = createMode === "steam" && selectedSteamItem ? stackTarget(selectedSteamItem) : null;
    stackNote.hidden = !target;
    if (!target) return;
    const count = Math.min(newStackIds(selectedSteamItem, target).length, parseStock(createFields.stock.value).value || 0);
    stackNote.textContent = newStackIds(selectedSteamItem, target).length
      ? text("admin.stackNote", { name: target.name, count })
      : text("admin.stackAlready", { name: target.name });
  }

  // 每一件的資料：v2.8.44 以前上架的沒有 copies，就用商品本身的資料
  function copyOf(listing, id) {
    const copy = listing.steam?.copies?.[id];
    if (copy && typeof copy === "object") return { m: String(copy.m || ""), d: copy.d || {}, i: String(copy.i || "") };
    return { m: String(listing.steam?.marketHashName || ""), d: listing.steam?.details || {}, i: String(listing.imageUrl || "") };
  }

  async function stackOnto(targetId, item, wanted) {
    const reference = db().collection("listings").doc(targetId);
    return db().runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) throw new Error(text("admin.stackGone"));
      const listing = snapshot.data();
      const oldIds = (listing.steam?.assetIds || []).map(String);
      const add = newStackIds(item, listing).slice(0, Math.max(0, Math.min(wanted, 100 - oldIds.length)));
      if (!add.length) throw new Error(text("admin.stackAlready", { name: listing.name }));
      const copies = {};
      oldIds.forEach((id) => { copies[id] = copyOf(listing, id); });
      const details = window.eloItemDetails.pick(item.details);
      const icon = /^https:\/\//.test(item.iconUrl || "") ? item.iconUrl : "";
      add.forEach((id) => { copies[id] = { m: item.marketHashName, d: details, i: icon }; });
      const assetIds = [...oldIds, ...add];
      // 商店顯示磨損值最低的那件（不知道磨損值的排後面）
      const floatOf = (id) => (Number.isFinite(Number(copies[id].d?.f)) ? Number(copies[id].d.f) : Infinity);
      const shown = assetIds.map((id, index) => ({ id, index, f: floatOf(id) })).sort((a, b) => (a.f - b.f) || (a.index - b.index))[0].id;
      const best = copies[shown];
      const update = {
        stock: (Number(listing.stock) || 0) + add.length,
        steam: { ...listing.steam, marketHashName: best.m || listing.steam?.marketHashName || "", details: best.d || {}, assetIds, copies, shown },
        missing: null,
        updatedAt: Date.now()
      };
      if (/^https:\/\//.test(best.i)) update.imageUrl = best.i;
      if (listing.stockAdjust) update.stockAdjust = { from: (Number(listing.stockAdjust.from) || 0) + add.length };
      if (createFields.listed.checked) update.listed = true;
      tx.update(reference, update);
      return { name: listing.name, count: add.length };
    });
  }

  function setCreateMode(mode) {
    createMode = mode;
    document.querySelectorAll("[data-create-mode]").forEach((button) => {
      const active = button.dataset.createMode === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    steamPicker.hidden = mode !== "steam";
    imageField.hidden = mode === "steam";
    setCreateStatus("");
    resetCreateForm();
    if (mode === "steam" && steamLoadState === "idle") loadSteamInventory();
  }

  document.querySelectorAll("[data-create-mode]").forEach((button) => {
    button.addEventListener("click", () => setCreateMode(button.dataset.createMode));
  });

  createFields.imageUrl.addEventListener("input", updateCreatePreview);
  for (const input of [createFields.twd, createFields.price]) {
    input.addEventListener("input", () => {
      const ok = syncPriceFields(input, createFields.twd, createFields.price);
      setCreateStatus(ok ? "" : "admin.twdInvalid", ok ? "" : "error");
    });
  }
  createFields.category.addEventListener("change", updateCreatePreview);
  createFields.stock.addEventListener("input", showStackNote);

  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!canEdit()) {
      setCreateStatus("admin.firestoreUnavailable", "error");
      return;
    }
    if (createMode === "steam" && !selectedSteamItem) {
      setCreateStatus("admin.steamSelectFirst", "error");
      return;
    }
    const target = createMode === "steam" ? stackTarget(selectedSteamItem) : null;
    if (target) {
      const wanted = parseStock(createFields.stock.value);
      if (wanted.error || wanted.value < 1) {
        setCreateStatus(wanted.error || "admin.stockInvalid", "error");
        createFields.stock.focus();
        return;
      }
      createSubmit.disabled = true;
      setCreateStatus("admin.createSaving", "info");
      let stacked = null;
      const outcome = await trackSave(async () => { stacked = await stackOnto(target.id, selectedSteamItem, wanted.value); });
      createSubmit.disabled = false;
      if (outcome === true && stacked) {
        failedSaves = 0;
        setCreateStatus("admin.stackSuccess", "success", stacked);
        resetCreateForm();
      } else {
        failedSaves += 1;
        setCreateStatus("admin.createError", "error", { message: outcome?.message || "unknown" });
      }
      updateSaveIndicator();
      return;
    }
    const name = createFields.name.value.trim();
    if (!name) {
      setCreateStatus("admin.nameRequired", "error");
      createFields.name.focus();
      return;
    }
    if (!CATEGORY_KEYS.includes(createFields.category.value)) {
      setCreateStatus("admin.categoryRequired", "error");
      createFields.category.focus();
      return;
    }
    const price = parsePrice(createFields.price.value);
    if (price.error) {
      setCreateStatus(price.error, "error");
      createFields.price.focus();
      return;
    }
    const stock = parseStock(createFields.stock.value);
    if (stock.error) {
      setCreateStatus(stock.error, "error");
      createFields.stock.focus();
      return;
    }
    const imageUrl = createMode === "steam" ? selectedSteamItem.iconUrl || "" : createFields.imageUrl.value.trim();
    if (imageUrl && !/^https:\/\/.+/.test(imageUrl)) {
      setCreateStatus("admin.imageInvalid", "error");
      createFields.imageUrl.focus();
      return;
    }
    const now = Date.now();
    const data = {
      name,
      game: "CS2",
      category: createFields.category.value,
      description: createFields.description.value.trim(),
      price: price.value,
      stock: stock.value,
      tags: createTags.getTags(),
      imageUrl,
      source: createMode === "steam" ? "steam" : "custom",
      steam: createMode === "steam" ? {
        marketHashName: selectedSteamItem.marketHashName,
        assetIds: selectedSteamItem.assetIds.slice(0, 50),
        type: selectedSteamItem.type,
        details: window.eloItemDetails.pick(selectedSteamItem.details)
      } : null,
      listed: createFields.listed.checked,
      createdAt: now,
      updatedAt: now
    };
    createSubmit.disabled = true;
    setCreateStatus("admin.createSaving", "info");
    const outcome = await trackSave(() => db().collection("listings").add(data));
    createSubmit.disabled = false;
    if (outcome === true) {
      failedSaves = 0;
      setCreateStatus("admin.createSuccess", "success", { name });
      resetCreateForm();
    } else {
      failedSaves += 1;
      setCreateStatus("admin.createError", "error", { message: outcome?.message || "unknown" });
    }
    updateSaveIndicator();
  });

  // ---------- Steam import ----------


  const STEAM_ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";

  function applySteamItems(items) {
    const grouped = new Map();
    for (const item of items) {
      // 有磨損值、貼紙、吊飾或命名牌的是獨一無二的物品，一件一張卡；武器箱這類一樣的才合併
      const details = window.eloItemDetails.pick(item.details);
      const unique = Number.isFinite(details.f) || details.s || details.k || details.t;
      const key = unique ? `asset:${item.assetId}` : (item.marketHashName || item.name);
      const entry = grouped.get(key);
      if (entry) {
        entry.count += Number(item.amount) || 1;
        entry.assetIds.push(String(item.assetId));
      } else {
        grouped.set(key, {
          key,
          name: String(item.name || key),
          marketHashName: String(item.marketHashName || ""),
          type: String(item.type || ""),
          iconUrl: /^https:\/\//.test(item.iconUrl || "") ? item.iconUrl : "",
          count: Number(item.amount) || 1,
          assetIds: [String(item.assetId)],
          details
        });
      }
    }
    steamItems = [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"));
    steamLoadState = "loaded";
    renderSteamGrid();
  }

  // ---------- 用舊手機上的網站小助理讀 Steam 庫存（helper/helper.mjs） ----------

  const RELAY_ONLINE_MS = 3 * 60 * 1000;
  const adminRelay = { lastSeen: 0, status: "", stopStatus: null, stopRequest: null, savedAt: 0 };

  function relayOnline() {
    return Date.now() - adminRelay.lastSeen < RELAY_ONLINE_MS;
  }

  function expandRelayItems(rows) {
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      assetId: String(row.a || ""),
      amount: 1,
      name: String(row.n || ""),
      marketHashName: String(row.m || ""),
      type: String(row.y || ""),
      iconUrl: row.i ? STEAM_ICON_BASE + row.i : "",
      details: window.eloItemDetails.pick(row)
    })).filter((item) => item.assetId && item.marketHashName);
  }

  async function applyRelayInventory() {
    const snapshot = await db().collection("adminInventory").doc("main").get();
    const data = snapshot.exists ? snapshot.data() : null;
    if (!data || !Array.isArray(data.items)) return false;
    adminRelay.savedAt = Number(data.savedAt) || 0;
    applySteamItems(expandRelayItems(data.items));
    return true;
  }

  function relayStatusText() {
    if (adminRelay.status === "pending") return text(relayOnline() ? "inventory.autoPending" : "inventory.autoQueued");
    if (adminRelay.status === "working") return text("inventory.autoWorking");
    return relayOnline() ? text("inventory.relayOnline") : text("inventory.relayOffline");
  }

  function showRelayStatus() {
    $("#admin-relay-status").textContent = relayStatusText();
    $("#admin-relay-status").dataset.online = String(relayOnline());
  }

  function watchAdminRelay() {
    if (!db() || !canEdit()) return;
    if (!adminRelay.stopStatus) {
      adminRelay.stopStatus = db().collection("helperStatus").doc("main").onSnapshot((snapshot) => {
        adminRelay.lastSeen = Number(snapshot.data()?.lastSeen) || 0;
        showRelayStatus();
      }, () => {});
    }
    if (!adminRelay.stopRequest) {
      let previous = "";
      adminRelay.stopRequest = db().collection("inventoryRequests").doc("admin").onSnapshot(async (snapshot) => {
        const request = snapshot.exists ? snapshot.data() : null;
        adminRelay.status = request?.status || "";
        showRelayStatus();
        if (adminRelay.status === "done" && previous && previous !== "done") {
          try {
            await applyRelayInventory();
          } catch (error) {
            steamStatus.textContent = error.message;
          }
        } else if (adminRelay.status === "error" && previous && previous !== "error") {
          steamLoadState = steamItems.length ? "loaded" : "error";
          steamStatus.textContent = text("inventory.autoError", { message: request.message || "" });
        }
        previous = adminRelay.status || "none";
      }, () => {});
    }
  }

  function stopAdminRelay() {
    adminRelay.stopStatus?.();
    adminRelay.stopRequest?.();
    adminRelay.stopStatus = null;
    adminRelay.stopRequest = null;
  }

  async function requestRelayInventory() {
    await db().collection("inventoryRequests").doc("admin").set({
      steamId: inventorySteamId,
      status: "pending",
      message: "",
      requestedAt: Date.now()
    }, { merge: true });
  }

  // 先顯示小助理上次讀到的庫存，再請小助理重讀；小助理 offline 也先排隊，醒來就會讀
  async function loadSteamInventory({ force = false } = {}) {
    if (!inventorySteamId) {
      steamLoadState = "error";
      steamStatus.textContent = text("admin.steamNotConfigured");
      return;
    }
    if (!db()) return;
    watchAdminRelay();
    steamLoadState = "loading";
    steamStatus.textContent = text("admin.steamLoading");
    let hasCache = false;
    try {
      hasCache = await applyRelayInventory();
    } catch (error) {
      console.warn("Admin inventory cache unavailable:", error);
    }
    // 在線狀態的監聽可能還沒回來，先讀一次再判斷在不在線
    if (!adminRelay.lastSeen) {
      try {
        const snapshot = await db().collection("helperStatus").doc("main").get();
        adminRelay.lastSeen = Number(snapshot.data()?.lastSeen) || 0;
      } catch {
        adminRelay.lastSeen = 0;
      }
    }
    showRelayStatus();
    const stale = Date.now() - adminRelay.savedAt > 10 * 60 * 1000;
    if (force || !hasCache || stale) {
      try {
        await requestRelayInventory();
        if (!hasCache) {
          steamLoadState = "loading";
          steamStatus.textContent = text(relayOnline() ? "inventory.autoPending" : "inventory.autoQueued");
        }
      } catch (error) {
        steamLoadState = steamItems.length ? "loaded" : "error";
        steamStatus.textContent = text("inventory.autoFailed", { message: error.message });
      }
    }
  }

  const inventorySteamId = window.ELOSKIN2_STEAM_CONFIG?.inventorySteamId || "";

  function listedMarketNames() {
    return new Set(listings.filter((listing) => listing.source === "steam" && listing.steam?.marketHashName)
      .map((listing) => baseName(listing.steam.marketHashName)));
  }

  function renderSteamGrid() {
    if (steamLoadState !== "loaded") return;
    const term = steamSearch.value.trim().toLocaleLowerCase("zh-Hant");
    const listed = listedMarketNames();
    const matching = steamItems.filter((item) => !term
      || `${item.name} ${item.marketHashName} ${item.type}`.toLocaleLowerCase("zh-Hant").includes(term));
    const visible = matching;
    steamStatus.textContent = text("admin.steamLoaded", { count: visible.length });
    const fragment = document.createDocumentFragment();
    for (const item of visible) {
      // 卡片外面只放縮圖、名稱、數量；滑鼠移上去（手機點一下）出現「選擇上架」和「查看詳細資訊」
      const card = document.createElement("div");
      card.className = "admin-steam-item has-card-actions";
      card.dataset.card = "";
      card.dataset.steamCard = item.key;
      card.classList.toggle("is-selected", selectedSteamItem?.key === item.key);
      const art = artElement(item.iconUrl, "CS2");
      const name = document.createElement("strong");
      name.textContent = item.name;
      name.title = item.name;
      card.append(art, name);
      if (item.count > 1) {
        const count = document.createElement("span");
        count.textContent = text("admin.steamCount", { count: item.count });
        card.append(count);
      }
      if (listed.has(baseName(item.marketHashName))) {
        const badge = document.createElement("span");
        badge.className = "admin-steam-badge";
        badge.textContent = text("admin.steamAlreadyListed");
        card.append(badge);
      }
      const actions = document.createElement("div");
      actions.className = "card-actions";
      const select = document.createElement("button");
      select.type = "button";
      select.className = "card-action is-primary";
      select.dataset.steamKey = item.key;
      select.textContent = text("cardActions.selectListing");
      const detail = document.createElement("button");
      detail.type = "button";
      detail.className = "card-action";
      detail.dataset.steamDetail = item.key;
      detail.textContent = text("cardActions.details");
      actions.append(select, detail);
      card.append(actions);
      fragment.append(card);
    }
    steamGrid.replaceChildren(fragment);
    if (!visible.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = text("admin.steamEmpty");
      steamGrid.append(empty);
    }
  }

  steamGrid.addEventListener("click", (event) => {
    const detailButton = event.target.closest("[data-steam-detail]");
    if (detailButton) {
      const entry = steamItems.find((candidate) => candidate.key === detailButton.dataset.steamDetail);
      if (entry) window.eloApp?.openItemModal({
        name: entry.name,
        type: [entry.type, entry.count > 1 ? text("admin.steamCount", { count: entry.count }) : ""].filter(Boolean).join(" · "),
        iconUrl: entry.iconUrl,
        details: entry.details,
        marketHashName: entry.marketHashName
      });
      return;
    }
    const button = event.target.closest("[data-steam-key]");
    if (!button) return;
    const item = steamItems.find((entry) => entry.key === button.dataset.steamKey);
    if (!item) return;
    selectedSteamItem = item;
    steamGrid.querySelectorAll(".admin-steam-item").forEach((element) => {
      element.classList.toggle("is-selected", element.dataset.steamCard === item.key);
    });
    createFields.name.value = item.name;
    createFields.category.value = detectCategoryKey(item.name, item.type, item.marketHashName);
    createFields.description.value = item.type;
    createFields.stock.value = String(item.count);
    createFields.twd.value = "";
    createFields.price.value = "";
    createFields.twd.dispatchEvent(new Event("input", { bubbles: true }));
    // v2.8.44：已經有同名商品就疊加上去，表單顯示原本那筆的名稱和價格，庫存欄是這次要加幾件
    const target = stackTarget(item);
    if (target) {
      createFields.name.value = target.name || item.name;
      if (CATEGORY_KEYS.includes(target.category)) createFields.category.value = target.category;
      createFields.price.value = target.price == null ? "" : String(target.price);
      createFields.stock.value = String(newStackIds(item, target).length);
    }
    setCreateStatus("");
    showStackNote();
    updateCreatePreview();
    createFields.twd.focus();
  });

  steamSearch.addEventListener("input", renderSteamGrid);
  $("#admin-steam-reload").addEventListener("click", () => loadSteamInventory({ force: true }));

  // ---------- Wiring ----------

  function refreshAll() {
    updateNotice();
    if (canEdit()) startListingsListener();
    else stopListingsListener();
    queueProductRender();
    createSubmit.disabled = !canEdit();
    updateCreatePreview();
    updateSaveIndicator();
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const changedUser = detail.user?.uid !== currentUser?.uid;
    currentUser = detail.user || null;
    isAdmin = Boolean(detail.isAdmin);
    emailVerified = Boolean(detail.emailVerified);
    if (changedUser) {
      failedSaves = 0;
      stopListingsListener();
      stopAdminRelay();
    }
    if (!isAdmin) return;
    refreshAll();
  });

  window.addEventListener("elofirebaseready", () => { if (isAdmin) refreshAll(); });

  window.addEventListener("beforeunload", (event) => {
    if (!isAdmin || pendingCount() === 0) return;
    event.preventDefault();
    event.returnValue = "";
  });

  resetCreateForm();
})();
