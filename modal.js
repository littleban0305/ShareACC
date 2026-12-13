// v2.8.4 共用彈出視窗：所有 .ui-modal-backdrop 都用同一套行為
// - 按 Esc 或點視窗外面：只關最上面那一個（按它的 X）
// - 關閉時播一個淡出動畫（系統設定減少動態效果時不播）
// - 有視窗開著時，後面的頁面不能捲
// - window.eloModal.confirm(訊息) 取代瀏覽器內建的確認框
(() => {
  const SELECTOR = ".ui-modal-backdrop";
  const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const scrollMemory = new WeakMap();
  const openedOrder = new WeakMap();
  let openCounter = 0;

  const openModals = () => [...document.querySelectorAll(`${SELECTOR}:not([hidden]):not(.ui-modal-ghost)`)];

  function topModal() {
    const list = openModals();
    let top = null;
    let topZ = -Infinity;
    list.forEach((element) => {
      // z-index 比較高的在上面；一樣高時，比較晚打開的在上面
      const z = (Number.parseInt(getComputedStyle(element).zIndex, 10) || 0) * 1e6 + (openedOrder.get(element) || 0);
      if (z >= topZ) { top = element; topZ = z; }
    });
    return top;
  }

  function closeButtonOf(backdrop) {
    return backdrop.querySelector(".ui-modal-close");
  }

  function syncBodyLock() {
    document.body.classList.toggle("ui-modal-open", openModals().length > 0);
  }

  // 關閉動畫：原本的視窗已經被關掉，放一個複製品在原地淡出
  function playCloseAnimation(backdrop) {
    if (reducedMotion.matches || !backdrop.isConnected) return;
    const ghost = backdrop.cloneNode(true);
    ghost.removeAttribute("id");
    ghost.removeAttribute("hidden");
    ghost.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));
    ghost.querySelectorAll("[name]").forEach((element) => element.removeAttribute("name"));
    ghost.querySelectorAll("[role=dialog], [role=alertdialog]").forEach((element) => element.removeAttribute("role"));
    ghost.classList.add("ui-modal-ghost");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    backdrop.after(ghost);
    const bodies = ghost.querySelectorAll(".ui-modal-body");
    backdrop.querySelectorAll(".ui-modal-body").forEach((body, index) => {
      if (bodies[index]) bodies[index].scrollTop = scrollMemory.get(body) || 0;
    });
    const remove = () => ghost.remove();
    ghost.addEventListener("animationend", (event) => { if (event.target === ghost) remove(); });
    window.setTimeout(remove, 260);
  }

  // 記住捲到哪裡（視窗關掉後就讀不到了）
  document.addEventListener("scroll", (event) => {
    const target = event.target;
    if (target instanceof Element && target.classList.contains("ui-modal-body")) scrollMemory.set(target, target.scrollTop);
  }, true);

  const observer = new MutationObserver((records) => {
    let changed = false;
    records.forEach((record) => {
      const element = record.target;
      if (!(element instanceof Element) || !element.matches(SELECTOR) || element.classList.contains("ui-modal-ghost")) return;
      changed = true;
      const nowHidden = element.hidden;
      const wasHidden = record.oldValue !== null;
      if (nowHidden && !wasHidden) playCloseAnimation(element);
      if (!nowHidden && wasHidden) openedOrder.set(element, ++openCounter);
      if (!nowHidden && wasHidden) element.querySelectorAll(".ui-modal-body").forEach((body) => { body.scrollTop = 0; });
    });
    if (changed) syncBodyLock();
  });
  observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });

  // Esc：只關最上面的視窗
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const top = topModal();
    const close = top && closeButtonOf(top);
    if (!close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close.click();
  }, true);

  // 點視窗外面（暗色背景）：關掉那個視窗；從視窗裡面拖到外面放開不算
  let pressedOn = null;
  window.addEventListener("pointerdown", (event) => { pressedOn = event.target; }, true);
  window.addEventListener("click", (event) => {
    const target = event.target;
    const pressed = pressedOn;
    pressedOn = null;
    if (!(target instanceof Element) || !target.matches(`${SELECTOR}:not([hidden])`)) return;
    if (pressed && pressed !== target) return;
    const close = closeButtonOf(target);
    if (!close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close.click();
  }, true);

  // 確認框（取代瀏覽器內建的 confirm）
  let pendingResolve = null;
  function finishConfirm(result) {
    const modal = document.getElementById("confirm-modal");
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve?.(result);
  }

  function confirmDialog(message, options = {}) {
    const modal = document.getElementById("confirm-modal");
    if (!modal) return Promise.resolve(window.confirm(message));
    if (pendingResolve) finishConfirm(false);
    const texts = window.ELOSKIN2_TEXT?.modal || {};
    document.getElementById("confirm-modal-title").textContent = options.title || texts.confirmTitle || "";
    document.getElementById("confirm-modal-text").textContent = message;
    document.getElementById("confirm-modal-ok").textContent = options.okText || texts.ok || "";
    const returnFocus = document.activeElement;
    modal.hidden = false;
    window.setTimeout(() => document.getElementById("confirm-modal-ok").focus({ preventScroll: true }), 30);
    return new Promise((resolve) => {
      pendingResolve = (result) => {
        if (returnFocus instanceof HTMLElement) returnFocus.focus({ preventScroll: true });
        resolve(result);
      };
    });
  }

  document.getElementById("confirm-modal-ok")?.addEventListener("click", () => finishConfirm(true));
  document.getElementById("confirm-modal-cancel")?.addEventListener("click", () => finishConfirm(false));
  document.getElementById("confirm-modal-close")?.addEventListener("click", () => finishConfirm(false));

  // v2.8.45 申請前的規則視窗：列出目前的規則，最下面「不同意／同意」，預設不同意、「繼續」是灰的
  // 選「同意」才能按繼續；回傳同意的時間（毫秒），關掉或沒同意就回傳 null
  let rulesResolve = null;
  function finishRules(result) {
    const modal = document.getElementById("rules-agree-modal");
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    const resolve = rulesResolve;
    rulesResolve = null;
    resolve?.(result);
  }

  function fillRules() {
    const box = document.getElementById("rules-agree-list");
    const articles = window.eloRules?.current?.() || window.ELOSKIN2_TEXT?.rules?.articles || [];
    box.replaceChildren();
    articles.forEach((article) => {
      const section = document.createElement("section");
      section.className = "rules-agree-article";
      const title = document.createElement("h3");
      title.textContent = article.title;
      section.append(title);
      if (Array.isArray(article.items)) {
        const ol = document.createElement("ol");
        article.items.forEach((line) => {
          const li = document.createElement("li");
          li.textContent = line;
          ol.append(li);
        });
        section.append(ol);
      } else if (article.text) {
        const p = document.createElement("p");
        p.textContent = article.text;
        section.append(p);
      }
      box.append(section);
    });
  }

  function syncRulesButton() {
    const yes = document.getElementById("rules-agree-yes");
    const button = document.getElementById("rules-agree-continue");
    if (button) button.disabled = !yes?.checked;
  }

  function rulesAgree() {
    const modal = document.getElementById("rules-agree-modal");
    if (!modal) return Promise.resolve(null);
    if (rulesResolve) finishRules(null);
    fillRules();
    document.getElementById("rules-agree-no").checked = true;
    document.getElementById("rules-agree-yes").checked = false;
    syncRulesButton();
    const returnFocus = document.activeElement;
    modal.hidden = false;
    window.setTimeout(() => document.getElementById("rules-agree-close")?.focus({ preventScroll: true }), 30);
    return new Promise((resolve) => {
      rulesResolve = (result) => {
        if (returnFocus instanceof HTMLElement) returnFocus.focus({ preventScroll: true });
        resolve(result);
      };
    });
  }

  document.getElementById("rules-agree-modal")?.addEventListener("change", syncRulesButton);
  document.getElementById("rules-agree-continue")?.addEventListener("click", () => {
    if (!document.getElementById("rules-agree-yes")?.checked) return;
    finishRules(Date.now());
  });
  document.getElementById("rules-agree-close")?.addEventListener("click", () => finishRules(null));

  // v2.8.51 共用：一行裡有好幾段資訊時，用間距分開（不用「·」）
  // fill(el, parts) 把 el 變成 .meta-line，每段一個 .meta-part；stack: true 就每段一行
  function fillMeta(el, parts, options = {}) {
    const list = (parts || []).filter((part) => part !== null && part !== undefined && String(part).trim() !== "");
    el.classList.add("meta-line");
    el.classList.toggle("meta-stack", Boolean(options.stack));
    el.replaceChildren(...list.map((part) => {
      const span = document.createElement("span");
      span.className = "meta-part";
      if (String(part).length > 18) span.classList.add("is-long");
      span.textContent = String(part);
      return span;
    }));
    return el;
  }
  function makeMeta(tag, className, parts, options) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    return fillMeta(el, parts, options);
  }
  window.eloMeta = { fill: fillMeta, make: makeMeta };

  window.eloModal = { confirm: confirmDialog, rulesAgree };
  syncBodyLock();
})();
