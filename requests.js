// ShareACC v1.0 — 申請：指定造型、入帳造型、改名、課金、代打練等、退租
(() => {
  const S = window.SACC;
  const { h, t, B } = S;
  const rules = S.config.rules;

  let mine = [];
  let current = null;

  window.addEventListener("sacc:user", () => {
    S.requestUnsub?.();
    mine = [];
    if (!S.user) return;
    S.requestUnsub = S.db.collection("requests").where("uid", "==", S.user.uid).onSnapshot((snap) => {
      mine = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).sort((a, b) => b.createdAt - a.createdAt);
      S.myRequests = mine;
      S.refresh();
    }, (error) => console.warn(error));
  });

  // 所有申請都從這裡送出（商店的兌換、保留也是）
  S.submitRequest = async (fields) => {
    const request = {
      uid: S.user.uid,
      userName: S.tenant?.realName || S.userName(),
      type: fields.type,
      status: "pending",
      itemId: fields.itemId || "",
      itemName: fields.itemName || "",
      price: Math.round(Number(fields.price) || 0),
      payMethod: fields.payMethod || "none",
      input: fields.input || "",
      note: fields.note || "",
      adminNote: "",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    const ref = await S.db.collection("requests").add(request);
    S.notify("admin", t("requests.notifyAdmin", { type: t(`requests.type.${request.type}`) }),
      `${request.userName}：${request.itemName || request.input || request.note}`.slice(0, 120), "#admin/requests");
    return ref;
  };

  const exitFee = () => {
    const paid = B.paidMonths(S.myBills || []);
    return paid >= rules.minPaidMonths || B.isTrial(S.tenant) ? 0 : rules.earlyExitFee;
  };

  const renameReadyAt = () => (S.tenant?.lastRenameAt || 0) + rules.renameCooldownDays * B.DAY;

  // 每種申請的表單內容
  const FORMS = {
    pick: () => [
      h("p", { class: "muted small" }, t("requests.pickHint", { max: rules.pickMaxPrice })),
      h("label", { class: "field" }, h("span", {}, t("requests.pickName")), h("input", { name: "input", maxlength: 200, required: true, placeholder: t("requests.pickPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("requests.note")), h("input", { name: "note", maxlength: 200 }))
    ],
    deposit: () => [
      h("p", { class: "muted small" }, t("requests.depositHint")),
      h("label", { class: "field" }, h("span", {}, t("requests.depositName")), h("textarea", { name: "input", maxlength: 200, rows: 3, required: true })),
      h("label", { class: "field" }, h("span", {}, t("requests.note")), h("input", { name: "note", maxlength: 200 }))
    ],
    rename: () => {
      const ready = renameReadyAt() <= Date.now();
      return [
        h("p", { class: "muted small" }, t("requests.renameHint", { days: rules.renameCooldownDays })),
        ready
          ? h("p", { class: "note note-ok" }, t("requests.renameReady"))
          : h("p", { class: "note note-warn" }, t("requests.renameWait", { time: S.formatTime(renameReadyAt()) })),
        h("label", { class: "field" }, h("span", {}, t("requests.renameName")), h("input", { name: "input", maxlength: 32, required: true, value: S.tenant?.steamName || "" })),
        h("label", { class: "field" }, h("span", {}, t("requests.renameAvatar")), h("input", { name: "note", maxlength: 200, placeholder: t("requests.renameAvatarPlaceholder") })),
        h("a", { class: "link-button", href: "#shop" }, t("requests.renameToShop"))
      ];
    },
    topup: () => [
      h("p", { class: "muted small" }, t("requests.topupHint")),
      h("label", { class: "field" }, h("span", {}, t("requests.topupWhat")), h("input", { name: "input", maxlength: 200, required: true, placeholder: t("requests.topupPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("requests.topupAmount")), h("input", { name: "price", type: "number", min: 1, max: 100000, step: 1, required: true })),
      h("label", { class: "field" }, h("span", {}, t("requests.note")), h("input", { name: "note", maxlength: 200 }))
    ],
    boost: () => [
      h("p", { class: "muted small" }, t("requests.boostHint", { fee: rules.boostFeePerWin })),
      h("label", { class: "field" }, h("span", {}, t("requests.boostGoal")), h("input", { name: "input", maxlength: 200, required: true, placeholder: t("requests.boostPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("requests.note")), h("input", { name: "note", maxlength: 200 }))
    ],
    leave: () => {
      const fee = exitFee();
      return [
        h("p", { class: "muted small" }, t("requests.leaveHint")),
        h("p", { class: `note ${fee ? "note-warn" : "note-ok"}` }, fee ? t("requests.leaveFee", { fee: S.nt(fee), months: rules.minPaidMonths }) : t("requests.leaveFree")),
        h("label", { class: "check" }, h("input", { type: "checkbox", name: "ruleChange" }), h("span", {}, t("requests.leaveRuleChange"))),
        h("label", { class: "field" }, h("span", {}, t("requests.leaveReason")), h("input", { name: "note", maxlength: 200 }))
      ];
    }
  };
  const TYPES = Object.keys(FORMS);

  let renderedType = null;

  function renderForm() {
    const form = document.querySelector("#request-form");
    // 使用者正在填表時，資料更新不要把表單洗掉
    if (current === renderedType && document.activeElement?.closest("#request-form")) return;
    renderedType = current;
    if (!current) {
      form.hidden = true;
      return;
    }
    form.hidden = false;
    form.replaceChildren(
      h("h2", {}, t(`requests.type.${current}`)),
      ...FORMS[current](),
      h("p", { class: "status", id: "request-status" }),
      h("div", { class: "form-actions" },
        h("button", { class: "primary-button", type: "submit" }, t("requests.submit")),
        h("button", { class: "ghost-button", type: "button", onclick: () => { current = null; S.refresh(); } }, t("common.cancel"))
      )
    );
  }

  document.querySelector("#request-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = form.querySelector("#request-status");
    if (!S.canUseService() && !(current === "leave" && S.tenant?.status === "suspended")) {
      status.textContent = t("shop.needTenant");
      return;
    }
    const data = new FormData(form);
    const fields = { type: current, input: String(data.get("input") || "").trim(), note: String(data.get("note") || "").trim() };
    if (current === "topup") {
      fields.price = Number(data.get("price"));
      fields.payMethod = "cash";
    }
    if (current === "boost") fields.payMethod = "cash";
    if (current === "leave") {
      const ruleChange = data.get("ruleChange") === "on";
      fields.price = ruleChange ? 0 : exitFee();
      fields.payMethod = fields.price ? "cash" : "none";
      if (ruleChange) fields.input = t("requests.leaveRuleChangeTag");
      const ok = await S.confirm(t("requests.leaveConfirmTitle"), fields.price ? t("requests.leaveConfirmFee", { fee: S.nt(fields.price) }) : t("requests.leaveConfirm"));
      if (!ok) return;
    }
    if (current === "rename" && renameReadyAt() > Date.now()) {
      status.textContent = t("requests.renameWait", { time: S.formatTime(renameReadyAt()) });
      return;
    }
    if (mine.some((item) => item.type === current && item.status === "pending" && ["rename", "leave"].includes(current))) {
      status.textContent = t("requests.alreadyPending");
      return;
    }
    status.textContent = t("common.saving");
    try {
      await S.submitRequest(fields);
      current = null;
      S.toast(t("requests.sent"), "success");
      S.refresh();
    } catch (error) {
      status.textContent = S.errorText(error);
    }
  });

  const STATUS_CLASS = { pending: "tag-warn", done: "tag-ok", rejected: "tag-bad", cancelled: "" };

  S.requestSummary = (item) => {
    const parts = [];
    if (item.itemName) parts.push(item.itemName);
    if (item.input) parts.push(item.input);
    if (item.price) parts.push(item.payMethod === "points" ? `${item.price} ${t("common.points")}` : S.nt(item.price));
    if (item.payMethod === "cash") parts.push(t("requests.cashToBill"));
    return parts.join(" · ");
  };

  function requestCard(item) {
    return h("article", { class: "card" },
      h("div", { class: "card-head" },
        h("strong", {}, t(`requests.type.${item.type}`)),
        h("span", { class: `tag ${STATUS_CLASS[item.status] || ""}` }, t(`requests.status.${item.status}`))
      ),
      h("p", {}, S.requestSummary(item)),
      item.note ? h("p", { class: "muted small" }, item.note) : null,
      item.adminNote ? h("p", { class: "note" }, t("requests.adminReply", { note: item.adminNote })) : null,
      h("div", { class: "card-foot" },
        h("span", { class: "muted small" }, `#${S.shortId(item.id)} · ${S.formatTime(item.createdAt)}`),
        item.status === "pending" ? h("button", { class: "ghost-button small", type: "button", onclick: () => cancel(item) }, t("requests.cancel")) : null
      )
    );
  }

  async function cancel(item) {
    if (!await S.confirm(t("requests.cancelTitle"), t("requests.cancelText"))) return;
    try {
      await S.db.collection("requests").doc(item.id).update({ status: "cancelled", updatedAt: Date.now() });
    } catch (error) {
      S.toast(S.errorText(error), "error");
    }
  }

  S.pages.requests = {
    render() {
      if (!S.user) return;
      const canUse = S.canUseService();
      document.querySelector("#request-types").replaceChildren(
        !canUse ? h("p", { class: "note note-warn" }, S.tenant?.status === "suspended" ? t("requests.suspended") : t("shop.needTenant")) : null,
        ...TYPES.map((type) => h("button", {
          class: `type-card${current === type ? " active" : ""}`, type: "button",
          disabled: !canUse && !(type === "leave" && S.tenant?.status === "suspended"),
          onclick: () => { current = type; S.refresh(); document.querySelector("#request-form").scrollIntoView({ behavior: "smooth" }); }
        }, h("strong", {}, t(`requests.type.${type}`)), h("span", {}, t(`requests.desc.${type}`, { fee: rules.boostFeePerWin, max: rules.pickMaxPrice, days: rules.renameCooldownDays }))))
      );
      renderForm();
      document.querySelector("#request-mine").replaceChildren(...(mine.length ? mine.map(requestCard) : [h("p", { class: "empty" }, t("requests.empty"))]));
    }
  };
})();
