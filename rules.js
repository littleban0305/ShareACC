// ShareACC v1.2 線上規則頁：把合約條文畫成可收合的條文，樣式在 rules.css
// v2.1：條文改從 Firestore siteSettings/rules 讀（管理頁「規則」分頁編輯）；還沒存過就用 content.js 的 rules.articles
(() => {
  const list = document.getElementById("rules-list");
  const defaults = window.ELOSKIN2_TEXT?.rules?.articles;
  if (!list) return;

  const ADD_ICON = "assets/icon_new/add_circle_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png";
  const MINUS_ICON = "assets/icon_new/minus_circle_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png";
  let listening = false;
  let currentArticles = Array.isArray(defaults) ? defaults : [];

  function icon(className, src) {
    const img = document.createElement("img");
    img.className = className;
    img.src = src;
    img.alt = "";
    return img;
  }

  // 每條要有標題，內容是 items（逐點）或 text（一段）
  function validArticles(articles) {
    return Array.isArray(articles) && articles.length > 0 && articles.every((article) => article
      && typeof article.title === "string" && article.title.trim()
      && (Array.isArray(article.items) ? article.items.every((line) => typeof line === "string") : typeof (article.text ?? "") === "string"));
  }

  function render(articles) {
    currentArticles = articles;
    // 重畫時保留使用者展開的條文
    const opened = new Set([...list.querySelectorAll(".rules-item.is-open .rules-trigger span:first-child")].map((node) => node.textContent));
    const firstRender = list.childElementCount === 0;
    list.replaceChildren();
    articles.forEach((article, index) => {
      const open = firstRender ? index === 0 : opened.has(article.title);
      const answerId = `rules-answer-${index}`;

      const item = document.createElement("div");
      item.className = `rules-item${open ? " is-open" : ""}`;

      const trigger = document.createElement("button");
      trigger.className = "rules-trigger";
      trigger.type = "button";
      trigger.setAttribute("aria-expanded", String(open));
      trigger.setAttribute("aria-controls", answerId);
      const title = document.createElement("span");
      title.textContent = article.title;
      const icons = document.createElement("span");
      icons.className = "rules-icons";
      icons.setAttribute("aria-hidden", "true");
      icons.append(icon("rules-icon-add", ADD_ICON), icon("rules-icon-minus", MINUS_ICON));
      trigger.append(title, icons);

      const answer = document.createElement("div");
      answer.className = "rules-answer";
      answer.id = answerId;
      answer.setAttribute("aria-hidden", String(!open));
      answer.inert = !open;
      const inner = document.createElement("div");
      inner.className = "rules-answer-inner";
      if (Array.isArray(article.items)) {
        const ol = document.createElement("ol");
        ol.className = "rules-clauses";
        article.items.forEach((text) => {
          const li = document.createElement("li");
          li.textContent = text;
          ol.append(li);
        });
        inner.append(ol);
      } else {
        const p = document.createElement("p");
        p.textContent = article.text || "";
        inner.append(p);
      }
      answer.append(inner);

      item.append(trigger, answer);
      list.append(item);
    });
  }

  function listen() {
    const db = window.eloFirebaseDb;
    if (listening || !db) return;
    listening = true;
    db.collection("siteSettings").doc("rules").onSnapshot((snapshot) => {
      const saved = snapshot.exists ? snapshot.data()?.articles : null;
      render(validArticles(saved) ? saved : defaults || []);
    }, (error) => console.warn("Rules unavailable:", error));
  }

  if (Array.isArray(defaults)) render(defaults);
  listen();
  window.addEventListener("elofirebaseready", listen);

  list.addEventListener("click", (event) => {
    const button = event.target.closest(".rules-trigger");
    if (!button) return;
    const expanded = button.getAttribute("aria-expanded") !== "true";
    const item = button.closest(".rules-item");
    const answer = document.getElementById(button.getAttribute("aria-controls"));
    button.setAttribute("aria-expanded", String(expanded));
    item.classList.toggle("is-open", expanded);
    answer.setAttribute("aria-hidden", String(!expanded));
    answer.inert = !expanded;
  });

  // v2.8.45：申請前的規則視窗用目前這份條文（跟規則頁一樣）
  window.eloRules = { validArticles, current: () => currentArticles };
})();
