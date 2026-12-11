// ShareACC v1.0 — 點數商店（價格由管理員上架時設定，不自動查價）
(() => {
  const S = window.SACC;
  const { h, t } = S;

  let items = [];
  let filter = "all";
  const CATEGORIES = ["all", "skin", "profile", "service", "other"];

  window.addEventListener("sacc:user", () => {
    S.shopUnsub?.();
    if (!S.db) return;
    // 管理員看得到全部（包含下架的），一般人只讀上架中的
    const query = S.isAdmin ? S.db.collection("shopItems") : S.db.collection("shopItems").where("active", "==", true);
    S.shopUnsub = query.onSnapshot((snap) => {
      items = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
        .sort((a, b) => (a.sort || 0) - (b.sort || 0) || b.createdAt - a.createdAt);
      S.shopItems = items;
      S.refresh();
    }, (error) => console.warn("商店讀取失敗：", error));
  });

  S.canUseService = () => S.tenant?.status === "active";

  function requireTenant() {
    if (!S.user) {
      S.openLogin();
      return false;
    }
    if (!S.canUseService()) {
      S.toast(t("shop.needTenant"), "error");
      return false;
    }
    return true;
  }

  S.itemArt = (item) => item.image
    ? h("img", { src: item.image, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })
    : h("span", { class: "art-placeholder" }, t(`shop.category.${item.category || "other"}`));

  function itemCard(item) {
    const soldOut = typeof item.stock === "number" && item.stock <= 0;
    const kept = Boolean(item.keptBy);
    const keptByMe = item.keptBy && item.keptBy === S.user?.uid;
    return h("article", { class: "item-card" },
      h("div", { class: "item-art" }, S.itemArt(item)),
      h("div", { class: "item-body" },
        h("span", { class: "muted small" }, t(`shop.category.${item.category || "other"}`), item.wear ? ` · ${item.wear}` : ""),
        h("strong", { class: "item-name" }, item.name),
        item.description ? h("p", { class: "muted small pre" }, item.description) : null,
        h("p", { class: "item-price" },
          h("strong", {}, item.price.toLocaleString()), h("small", {}, ` ${t("common.points")}`),
          item.allowCash ? h("small", { class: "muted" }, ` ${t("shop.orCash", { price: S.nt(item.price) })}`) : null
        ),
        typeof item.stock === "number" ? h("span", { class: "muted small" }, t("shop.stock", { count: item.stock })) : null,
        kept ? h("span", { class: "tag tag-warn" }, keptByMe ? t("shop.keptByMe") : t("shop.kept")) : null
      ),
      h("div", { class: "item-actions" },
        h("button", { class: "primary-button small", type: "button", disabled: soldOut || (kept && !keptByMe), onclick: () => openBuy(item) },
          soldOut ? t("shop.soldOut") : item.category === "skin" ? t("shop.withdraw") : t("shop.buy")),
        item.category === "skin" && item.keepPrice && !kept
          ? h("button", { class: "ghost-button small", type: "button", onclick: () => openKeep(item) }, t("shop.keep", { price: item.keepPrice }))
          : null
      )
    );
  }

  function payChoice(item, price) {
    const options = [h("label", { class: "radio" },
      h("input", { type: "radio", name: "payMethod", value: "points", checked: true }),
      h("span", {}, t("shop.payPoints", { price, balance: S.points.toLocaleString() })))];
    if (item.allowCash) options.push(h("label", { class: "radio" },
      h("input", { type: "radio", name: "payMethod", value: "cash" }),
      h("span", {}, t("shop.payCash", { price: S.nt(price) }))));
    return h("fieldset", { class: "field" }, h("legend", {}, t("shop.payMethod")), ...options);
  }

  // type：purchase（兌換、提出造型）或 keep（保留造型）
  function openOrder(item, type) {
    if (!requireTenant()) return;
    const price = type === "keep" ? item.keepPrice : item.price;
    const status = h("p", { class: "status" });
    const form = h("form", { class: "form" },
      h("div", { class: "dialog-item" }, h("div", { class: "item-art small" }, S.itemArt(item)), h("div", {}, h("strong", {}, item.name), h("p", { class: "muted small" }, type === "keep" ? t("shop.keepHint") : item.category === "skin" ? t("shop.withdrawHint") : t("shop.buyHint")))),
      payChoice(item, price),
      item.inputLabel && type === "purchase"
        ? h("label", { class: "field" }, h("span", {}, item.inputLabel), h("input", { name: "input", maxlength: 200, required: true }))
        : null,
      h("label", { class: "field" }, h("span", {}, t("shop.note")), h("input", { name: "note", maxlength: 200 })),
      status,
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, t("shop.submit")))
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const payMethod = data.get("payMethod");
      if (payMethod === "points" && S.points < price) {
        status.textContent = t("shop.notEnough", { need: price - S.points });
        return;
      }
      status.textContent = t("common.saving");
      try {
        await S.submitRequest({
          type,
          itemId: item.id,
          itemName: item.name,
          price,
          payMethod,
          input: String(data.get("input") || "").trim(),
          note: String(data.get("note") || "").trim()
        });
        S.closeDialog();
        S.toast(t("shop.sent"), "success");
      } catch (error) {
        status.textContent = S.errorText(error);
      }
    });
    S.openDialog(type === "keep" ? t("shop.keepTitle") : item.category === "skin" ? t("shop.withdrawTitle") : t("shop.buyTitle"), form);
  }
  const openBuy = (item) => openOrder(item, "purchase");
  const openKeep = (item) => openOrder(item, "keep");

  S.pages.shop = {
    render() {
      document.querySelector("#shop-filters").replaceChildren(...CATEGORIES.map((key) => h("button", {
        class: `chip${filter === key ? " active" : ""}`, type: "button",
        onclick: () => { filter = key; S.refresh(); }
      }, key === "all" ? t("shop.all") : t(`shop.category.${key}`))));
      const visible = items.filter((item) => item.active && (filter === "all" || item.category === filter));
      document.querySelector("#shop-grid").replaceChildren(...visible.map(itemCard));
      document.querySelector("#shop-empty").hidden = visible.length > 0;
    }
  };
})();
