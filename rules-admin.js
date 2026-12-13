// ShareACC v2.1 管理頁「規則」分頁：編輯合約條文
//   siteSettings/rules = { articles: [{ title, items: [..] } 或 { title, text }], updatedAt }
//   規則頁（rules.js）讀這份；還沒存過就用 content.js 的 rules.articles，這裡可以一鍵匯入
// 每條可改標題和內容（逐點：一行一點；一段：整段文字），可新增、刪除、上下移動，按「儲存」才會寫進去。只有管理員能改。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const list = $("#rules-admin-list");
  if (!list) return;
  const defaults = window.ELOSKIN2_TEXT?.rules?.articles || [];
  const MAX_ARTICLES = 50;
  const MAX_TITLE = 80;
  const MAX_LINE = 500;
  const MAX_TEXT = 3000;
  // v2.4：已經存過條文的話，可以一鍵把 VIP 條文加到第一、三、五條（從預設條文拿同一句）
  const VIP_LINES = [["第一條", "VIP 方案，月租"], ["第三條", "VIP 方案每月"], ["第五條", "VIP 方案的乙方"]]
    .map(([prefix, marker]) => {
      const line = (defaults.find((article) => String(article.title || "").startsWith(prefix))?.items || []).find((item) => item.includes(marker)) || "";
      return { prefix, line };
    })
    .filter((entry) => entry.line);
  // v2.8.5：鎖定條文。第三條加一點、第四條第五點改字＋加四點（從預設條文拿同一句）
  const OLD_ITEM_4_5 = "乙方若想提出帳號內造型，或保留庫存造型不被出售，須支付相對費用（依造型市價計算）。";
  const LOCK_LINES = [["第三條", "只有租約有效的乙方"], ["第四條", "乙方若想提出帳號內造型，須支付"], ["第四條", "鎖定：已鎖定的造型"], ["第四條", "用點數買的造型，自動算已鎖定"], ["第四條", "未鎖定的造型，乙方可在網站申請鎖定"], ["第四條", "用申請鎖定取得的造型不能賣回"]]
    .map(([prefix, marker]) => {
      const line = (defaults.find((article) => String(article.title || "").startsWith(prefix))?.items || []).find((item) => item.includes(marker)) || "";
      return { prefix, line };
    })
    .filter((entry) => entry.line);

  let isAdmin = false;
  let adminVerified = false;
  let stop = null;
  let saved = null; // Firestore 裡的資料，null = 還沒存過
  let loaded = false;
  let dirty = false;
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());
  const toast = (message) => window.eloApp?.showToast(message);

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function button(label, action, className = "admin-ghost-button") {
    const node = element("button", className, label);
    node.type = "button";
    node.dataset.rulesAction = action;
    return node;
  }

  function formatTime(ms) {
    return new Date(Number(ms) || 0).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function armConfirm(node) {
    if (node.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(node));
      node.classList.remove("is-confirming");
      node.textContent = node.dataset.label;
      return true;
    }
    node.dataset.label = node.textContent;
    node.classList.add("is-confirming");
    node.textContent = text("rulesAdmin.confirm");
    confirmTimers.set(node, window.setTimeout(() => {
      node.classList.remove("is-confirming");
      node.textContent = node.dataset.label;
    }, 3000));
    return false;
  }

  function articleCard(article) {
    const card = element("article", "rules-admin-card");
    const head = element("div", "rules-admin-head");
    const number = element("span", "rules-admin-number");
    const title = element("input", "rules-admin-title");
    Object.assign(title, { type: "text", maxLength: MAX_TITLE, value: article.title || "" });
    title.setAttribute("aria-label", text("rulesAdmin.titleLabel"));
    title.placeholder = text("rulesAdmin.titlePlaceholder");
    head.append(number, title);

    const mode = element("select", "admin-select rules-admin-mode");
    mode.setAttribute("aria-label", text("rulesAdmin.modeLabel"));
    [["items", "rulesAdmin.modeItems"], ["text", "rulesAdmin.modeText"]].forEach(([value, key]) => {
      mode.append(Object.assign(element("option", "", text(key)), { value }));
    });
    const isItems = Array.isArray(article.items) || article.text === undefined;
    mode.value = isItems ? "items" : "text";

    const body = element("textarea", "rules-admin-body");
    body.rows = 5;
    body.value = isItems ? (article.items || []).join("\n") : article.text || "";
    body.setAttribute("aria-label", text("rulesAdmin.bodyLabel"));
    body.placeholder = text(isItems ? "rulesAdmin.itemsPlaceholder" : "rulesAdmin.textPlaceholder");

    const actions = element("div", "rules-admin-actions");
    actions.append(mode, button(text("rulesAdmin.up"), "up"), button(text("rulesAdmin.down"), "down"), button(text("rulesAdmin.remove"), "remove", "admin-faq-delete"));
    card.append(head, body, actions);
    return card;
  }

  function renumber() {
    const cards = [...list.children];
    cards.forEach((card, index) => {
      card.querySelector(".rules-admin-number").textContent = String(index + 1);
      card.querySelector('[data-rules-action="up"]').disabled = index === 0;
      card.querySelector('[data-rules-action="down"]').disabled = index === cards.length - 1;
    });
    $("#rules-admin-add").disabled = cards.length >= MAX_ARTICLES;
  }

  function renderStatus() {
    const status = $("#rules-admin-status");
    let key = "rulesAdmin.statusDefault";
    if (dirty) key = "rulesAdmin.statusDirty";
    else if (saved) key = "rulesAdmin.statusSaved";
    status.textContent = text(key, { time: formatTime(saved?.updatedAt) });
    status.dataset.kind = dirty ? "error" : "";
    $("#rules-admin-import").hidden = Boolean(saved) || !loaded;
    $("#rules-admin-vip").hidden = !saved || !loaded || !missingVip(saved.articles);
    $("#rules-admin-lock").hidden = !saved || !loaded || !missingLines(saved.articles, LOCK_LINES);
    $("#rules-admin-save").disabled = !canAdmin();
  }

  function load(articles) {
    list.replaceChildren(...articles.map(articleCard));
    renumber();
  }

  function markDirty() {
    dirty = true;
    renderStatus();
  }

  // 從畫面讀回條文，有錯就丟出錯誤訊息
  function collect() {
    const cards = [...list.children];
    if (!cards.length) throw new Error(text("rulesAdmin.errorEmpty"));
    if (cards.length > MAX_ARTICLES) throw new Error(text("rulesAdmin.errorTooMany", { max: MAX_ARTICLES }));
    return cards.map((card, index) => {
      const title = card.querySelector(".rules-admin-title").value.trim().slice(0, MAX_TITLE);
      if (!title) throw new Error(text("rulesAdmin.errorTitle", { number: index + 1 }));
      const body = card.querySelector(".rules-admin-body").value;
      if (card.querySelector(".rules-admin-mode").value === "text") {
        return { title, text: body.trim().slice(0, MAX_TEXT) };
      }
      const items = body.split("\n").map((line) => line.trim().slice(0, MAX_LINE)).filter(Boolean).slice(0, 50);
      if (!items.length) throw new Error(text("rulesAdmin.errorBody", { number: index + 1 }));
      return { title, items };
    });
  }

  async function save(articles) {
    if (!canAdmin()) return;
    const saveButton = $("#rules-admin-save");
    saveButton.disabled = true;
    try {
      await db().collection("siteSettings").doc("rules").set({ articles, updatedAt: Date.now() });
      dirty = false;
      toast(text("rulesAdmin.saved"));
    } catch (error) {
      toast(text("rulesAdmin.saveError", { message: error.message }));
    } finally {
      saveButton.disabled = false;
      renderStatus();
    }
  }

  list.addEventListener("input", markDirty);
  list.addEventListener("change", (event) => {
    const mode = event.target.closest(".rules-admin-mode");
    if (mode) {
      // 切換逐點／一段：一段的換行就當成一點一點
      const body = mode.closest(".rules-admin-card").querySelector(".rules-admin-body");
      body.placeholder = text(mode.value === "items" ? "rulesAdmin.itemsPlaceholder" : "rulesAdmin.textPlaceholder");
    }
    markDirty();
  });

  list.addEventListener("click", (event) => {
    const action = event.target.closest("[data-rules-action]");
    if (!action) return;
    const card = action.closest(".rules-admin-card");
    const kind = action.dataset.rulesAction;
    if (kind === "up" && card.previousElementSibling) card.previousElementSibling.before(card);
    else if (kind === "down" && card.nextElementSibling) card.nextElementSibling.after(card);
    else if (kind === "remove") {
      if (!armConfirm(action)) return;
      card.remove();
    } else return;
    renumber();
    markDirty();
  });

  $("#rules-admin-add").addEventListener("click", () => {
    if (list.childElementCount >= MAX_ARTICLES) return;
    const card = articleCard({ title: "", items: [] });
    list.append(card);
    renumber();
    markDirty();
    card.querySelector(".rules-admin-title").focus();
  });

  $("#rules-admin-save").addEventListener("click", () => {
    try {
      save(collect());
    } catch (error) {
      toast(error.message);
    }
  });

  function missingLines(articles, lines) {
    return lines.some(({ prefix, line }) => {
      const article = (articles || []).find((entry) => String(entry.title || "").startsWith(prefix));
      return article && Array.isArray(article.items) && !article.items.includes(line);
    });
  }

  $("#rules-admin-lock").addEventListener("click", () => {
    let articles;
    try {
      articles = collect();
    } catch (error) {
      toast(error.message);
      return;
    }
    let added = 0;
    LOCK_LINES.forEach(({ prefix, line }) => {
      const article = articles.find((entry) => entry.title.startsWith(prefix));
      if (!article || !Array.isArray(article.items) || article.items.includes(line)) return;
      // 第四條第五點：舊句子還在就原地換掉，不然加在最後
      const old = line.startsWith("乙方若想提出帳號內造型") ? article.items.indexOf(OLD_ITEM_4_5) : -1;
      if (old >= 0) article.items[old] = line;
      else article.items.push(line);
      added += 1;
    });
    if (!added) {
      toast(text("rulesAdmin.lockMissing"));
      return;
    }
    load(articles);
    markDirty();
    toast(text("rulesAdmin.lockAdded"));
  });

  function missingVip(articles) {
    return VIP_LINES.some(({ prefix, line }) => {
      const article = (articles || []).find((entry) => String(entry.title || "").startsWith(prefix));
      return article && Array.isArray(article.items) && !article.items.includes(line);
    });
  }

  $("#rules-admin-vip").addEventListener("click", () => {
    let articles;
    try {
      articles = collect();
    } catch (error) {
      toast(error.message);
      return;
    }
    let added = 0;
    VIP_LINES.forEach(({ prefix, line }) => {
      const article = articles.find((entry) => entry.title.startsWith(prefix));
      if (article && Array.isArray(article.items) && !article.items.includes(line)) {
        article.items.push(line);
        added += 1;
      }
    });
    if (!added) {
      toast(text("rulesAdmin.vipMissing"));
      return;
    }
    load(articles);
    markDirty();
    toast(text("rulesAdmin.vipAdded"));
  });

  $("#rules-admin-import").addEventListener("click", (event) => {
    if (!armConfirm(event.currentTarget)) return;
    load(defaults);
    save(defaults);
  });

  function startListener() {
    if (stop) stop();
    stop = null;
    loaded = false;
    if (!canAdmin()) return;
    stop = db().collection("siteSettings").doc("rules").onSnapshot((snapshot) => {
      const data = snapshot.exists ? snapshot.data() : null;
      saved = window.eloRules?.validArticles(data?.articles) ? data : null;
      loaded = true;
      if (!dirty) load(saved ? saved.articles : defaults);
      renderStatus();
    }, (error) => console.warn("Rules editor unavailable:", error));
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const changed = Boolean(detail.isAdmin) !== isAdmin || Boolean(detail.emailVerified) !== adminVerified;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (changed) startListener();
  });
  window.addEventListener("elofirebaseready", () => { if (isAdmin) startListener(); });
  window.addEventListener("beforeunload", (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  load(defaults);
  renderStatus();
})();
