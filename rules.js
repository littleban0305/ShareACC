// ShareACC v1.2 線上規則頁：把 content.js 的 rules.articles 畫成可收合的條文，樣式沿用首頁 Q&A
(() => {
  const list = document.getElementById("rules-list");
  const articles = window.ELOSKIN2_TEXT?.rules?.articles;
  if (!list || !Array.isArray(articles)) return;

  const ADD_ICON = "assets/icon_new/add_circle_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png";
  const MINUS_ICON = "assets/icon_new/minus_circle_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png";

  function icon(className, src) {
    const img = document.createElement("img");
    img.className = className;
    img.src = src;
    img.alt = "";
    return img;
  }

  articles.forEach((article, index) => {
    const open = index === 0; // 只展開第一條
    const answerId = `rules-answer-${index}`;

    const item = document.createElement("div");
    item.className = `home-faq-item rules-item${open ? " is-open" : ""}`;

    const trigger = document.createElement("button");
    trigger.className = "home-faq-trigger";
    trigger.type = "button";
    trigger.setAttribute("aria-expanded", String(open));
    trigger.setAttribute("aria-controls", answerId);
    const title = document.createElement("span");
    title.textContent = article.title;
    const icons = document.createElement("span");
    icons.className = "home-faq-icons";
    icons.setAttribute("aria-hidden", "true");
    icons.append(icon("home-faq-icon-add", ADD_ICON), icon("home-faq-icon-minus", MINUS_ICON));
    trigger.append(title, icons);

    const answer = document.createElement("div");
    answer.className = "home-faq-answer";
    answer.id = answerId;
    answer.setAttribute("aria-hidden", String(!open));
    answer.inert = !open;
    const inner = document.createElement("div");
    inner.className = "home-faq-answer-inner";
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

  list.addEventListener("click", (event) => {
    const button = event.target.closest(".home-faq-trigger");
    if (!button) return;
    const expanded = button.getAttribute("aria-expanded") !== "true";
    const item = button.closest(".home-faq-item");
    const answer = document.getElementById(button.getAttribute("aria-controls"));
    button.setAttribute("aria-expanded", String(expanded));
    item.classList.toggle("is-open", expanded);
    answer.setAttribute("aria-hidden", String(!expanded));
    answer.inert = !expanded;
  });
})();
