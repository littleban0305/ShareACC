// ShareACC v1.0 — 我的：租約、新租戶表單、點數、帳單、個人資料、通知
(() => {
  const S = window.SACC;
  const { h, t, B } = S;
  const rules = S.config.rules;

  let bills = [];
  let ledger = [];
  let unsubs = [];

  window.addEventListener("sacc:user", () => {
    unsubs.forEach((stop) => stop());
    unsubs = [];
    bills = [];
    ledger = [];
    if (!S.user) return;
    const uid = S.user.uid;
    unsubs.push(S.db.collection("bills").where("uid", "==", uid).onSnapshot((snap) => {
      bills = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).sort((a, b) => b.createdAt - a.createdAt);
      S.myBills = bills;
      S.refresh();
    }, (error) => console.warn(error)));
    unsubs.push(S.db.collection("pointLedger").where("uid", "==", uid).onSnapshot((snap) => {
      ledger = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).sort((a, b) => b.createdAt - a.createdAt);
      S.refresh();
    }, (error) => console.warn(error)));
  });

  // ---------- 租約狀態 ----------

  const STATUS_TAG = { pending: "tag-warn", active: "tag-ok", suspended: "tag-bad", ended: "", rejected: "tag-bad" };

  S.tenantStatusLabel = (tenant) => {
    if (!tenant) return t("lease.none");
    if (B.isTrial(tenant)) return t("lease.status.trial");
    return t(`lease.status.${tenant.status}`);
  };

  function renderLease() {
    const panel = document.querySelector("#lease-panel");
    const tenant = S.tenant;
    if (!tenant || tenant.status === "ended") {
      panel.replaceChildren(
        h("h2", {}, t("lease.title")),
        tenant?.status === "ended" ? h("p", { class: "muted" }, t("lease.endedText")) : null,
        h("p", {}, t("lease.noneText")),
        h("button", { class: "primary-button", type: "button", onclick: openApplyForm }, t("lease.apply"))
      );
      return;
    }
    if (tenant.status === "pending" || tenant.status === "rejected") {
      panel.replaceChildren(
        h("h2", {}, t("lease.title"), " ", h("span", { class: `tag ${STATUS_TAG[tenant.status]}` }, S.tenantStatusLabel(tenant))),
        h("p", {}, t(tenant.status === "pending" ? "lease.pendingText" : "lease.rejectedText")),
        tenant.adminNote ? h("p", { class: "note" }, t("lease.adminNote", { note: tenant.adminNote })) : null,
        h("button", { class: "ghost-button", type: "button", onclick: openApplyForm }, t("lease.editApply"))
      );
      return;
    }

    const paid = B.paidMonths(bills);
    const remain = Math.max(0, rules.minPaidMonths - paid);
    const nextRename = (tenant.lastRenameAt || 0) + rules.renameCooldownDays * B.DAY;
    const lockedSkin = tenant.preload?.[tenant.lockIndex]?.name;
    panel.replaceChildren(
      h("h2", {}, t("lease.title"), " ", h("span", { class: `tag ${B.isTrial(tenant) ? "tag-ok" : STATUS_TAG[tenant.status]}` }, S.tenantStatusLabel(tenant))),
      h("dl", { class: "info-list" },
        h("dt", {}, t("lease.startMonth")), h("dd", {}, tenant.startMonth ? S.formatMonth(tenant.startMonth) : "—"),
        h("dt", {}, t("lease.paidMonths")), h("dd", {}, remain > 0 ? t("lease.paidMonthsRemain", { paid, remain }) : t("lease.paidMonthsDone", { paid })),
        h("dt", {}, t("lease.steamName")), h("dd", {}, tenant.steamName || "—"),
        h("dt", {}, t("lease.lockedSkin")), h("dd", {}, lockedSkin || t("lease.noLocked")),
        h("dt", {}, t("lease.boost")), h("dd", {}, tenant.wantsBoost ? t("common.yes") : t("common.no")),
        h("dt", {}, t("lease.nextRename")), h("dd", {}, nextRename <= Date.now() ? t("lease.renameReady") : S.formatTime(nextRename))
      ),
      tenant.status === "suspended" ? h("p", { class: "note note-bad" }, t("lease.suspendedText")) : null,
      h("div", { class: "form-actions" },
        h("a", { class: "ghost-button", href: "#booking" }, t("nav.booking")),
        h("a", { class: "ghost-button", href: "#requests" }, t("nav.requests"))
      )
    );
  }

  // ---------- 新租戶表單 ----------

  function openApplyForm() {
    const old = S.tenant && ["pending", "rejected"].includes(S.tenant.status) ? S.tenant : {};
    const preload = old.preload || [];
    const status = h("p", { class: "status" });
    const skinRows = Array.from({ length: rules.preloadSkins }, (_, index) => h("div", { class: "skin-row" },
      h("input", { class: "preload-name", maxlength: 80, placeholder: t("apply.skinPlaceholder", { n: index + 1 }), value: preload[index]?.name || "" }),
      h("label", { class: "radio" },
        h("input", { type: "radio", name: "lock", value: index, checked: old.lockIndex === index }),
        h("span", {}, t("apply.lock"))
      )
    ));
    const form = h("form", { class: "form" },
      h("p", { class: "muted small" }, t("apply.intro")),
      h("label", { class: "field" }, h("span", {}, t("apply.realName")), h("input", { name: "realName", maxlength: 30, required: true, placeholder: t("apply.realNamePlaceholder"), value: old.realName || "" })),
      h("label", { class: "field" }, h("span", {}, t("apply.steamName")), h("input", { name: "steamName", maxlength: 32, required: true, placeholder: t("apply.steamNamePlaceholder"), value: old.steamName || "" })),
      h("fieldset", { class: "field" },
        h("legend", {}, t("apply.preloadTitle", { count: rules.preloadSkins })),
        h("p", { class: "muted small" }, t("apply.preloadHint")),
        ...skinRows
      ),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "wantsBoost", checked: Boolean(old.wantsBoost) }), h("span", {}, t("apply.boost", { fee: rules.boostFeePerWin }))),
      h("label", { class: "field" }, h("span", {}, t("apply.note")), h("textarea", { name: "note", maxlength: 300, rows: 2 }, old.note || "")),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "agree", required: true }), h("span", {}, t("apply.agree"), " ", h("a", { href: "#rules", onclick: S.closeDialog }, t("apply.readRules")))),
      status,
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, t("apply.submit")))
    );

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const names = [...form.querySelectorAll(".preload-name")].map((input) => input.value.trim());
      const list = names.filter(Boolean).map((name) => ({ name }));
      const checked = form.querySelector("input[name=lock]:checked");
      let lockIndex = -1;
      if (checked) {
        const name = names[Number(checked.value)];
        lockIndex = name ? list.findIndex((item) => item.name === name) : -1;
      }
      const tenant = {
        status: "pending",
        realName: String(data.get("realName")).trim(),
        steamName: String(data.get("steamName")).trim(),
        preload: list,
        lockIndex,
        wantsBoost: data.get("wantsBoost") === "on",
        note: String(data.get("note") || "").trim(),
        agreedAt: Date.now(),
        createdAt: old.createdAt || Date.now(),
        updatedAt: Date.now()
      };
      status.textContent = t("common.saving");
      try {
        // merge：重新申請時保留舊資料（例如已經送過首租點數的紀錄）
        await S.db.collection("tenants").doc(S.user.uid).set(tenant, { merge: true });
        S.notify("admin", t("apply.notifyTitle"), t("apply.notifyBody", { name: tenant.realName, steam: tenant.steamName }), "#admin/tenants");
        S.closeDialog();
        S.toast(t("apply.sent"), "success");
      } catch (error) {
        status.textContent = S.errorText(error);
      }
    });
    S.openDialog(t("apply.title"), form);
  }

  // ---------- 點數 ----------

  const LEDGER_TYPE = (type) => t(`points.type.${type}`) || type;

  function renderPoints() {
    document.querySelector("#points-panel").replaceChildren(
      h("h2", {}, t("points.title")),
      h("p", { class: "big-number" }, S.points.toLocaleString(), h("small", {}, t("common.points"))),
      h("p", { class: "muted small" }, t("points.hint")),
      h("a", { class: "ghost-button small", href: "#shop" }, t("points.toShop")),
      ledger.length
        ? h("ul", { class: "ledger" }, ...ledger.slice(0, 20).map((entry) => h("li", {},
          h("span", {}, LEDGER_TYPE(entry.type), entry.note ? h("small", {}, entry.note) : null),
          h("strong", { class: entry.amount >= 0 ? "plus" : "minus" }, `${entry.amount >= 0 ? "+" : ""}${entry.amount}`)
        )))
        : h("p", { class: "empty" }, t("points.empty"))
    );
  }

  // ---------- 帳單 ----------

  S.billCard = (bill, extra) => {
    const late = B.lateDays(bill);
    const fee = B.lateFee(bill);
    const title = bill.kind === "monthly" ? t("bills.monthly", { month: S.formatMonth(bill.month) }) : bill.title || t("bills.other");
    let state;
    if (bill.status === "paid") state = h("span", { class: "tag tag-ok" }, t("bills.paidOn", { date: S.formatDate(bill.paidAt) }));
    else if (bill.status === "waived") state = h("span", { class: "tag" }, t("bills.waived"));
    else if (late > 0) state = h("span", { class: "tag tag-bad" }, t("bills.late", { days: late }));
    else state = h("span", { class: "tag tag-warn" }, t("bills.unpaid"));

    const lines = [];
    if (bill.base) lines.push([t("bills.base"), bill.base]);
    for (const item of bill.extras || []) lines.push([item.label, item.amount]);
    if (fee) lines.push([t("bills.lateFee", { days: late, per: rules.lateFeePerDay }), fee]);

    return h("article", { class: "card bill" },
      h("div", { class: "card-head" }, h("strong", {}, title), state),
      h("ul", { class: "bill-lines" }, ...lines.map(([label, amount]) => h("li", {}, h("span", {}, label), h("span", {}, S.nt(amount))))),
      h("div", { class: "bill-total" },
        h("span", {}, bill.status === "unpaid" && bill.kind === "monthly" && late === 0
          ? t("bills.graceUntil", { date: S.formatDate(B.lateStart(bill.month) - 1) })
          : bill.pointsAwarded ? t("bills.pointsAwarded", { points: bill.pointsAwarded }) : ""),
        h("strong", {}, S.nt(B.total(bill)))
      ),
      extra || null
    );
  };

  function renderBills() {
    const panel = document.querySelector("#bills-panel");
    const unpaid = bills.filter((bill) => bill.status === "unpaid");
    const owed = unpaid.reduce((sum, bill) => sum + B.total(bill), 0);
    panel.replaceChildren(
      h("h2", {}, t("bills.title")),
      h("p", { class: "muted small" }, t("bills.hint")),
      unpaid.length ? h("p", { class: "note note-warn" }, t("bills.owed", { amount: S.nt(owed) })) : null,
      bills.length ? h("div", { class: "card-list" }, ...bills.map((bill) => S.billCard(bill))) : h("p", { class: "empty" }, t("bills.empty"))
    );
  }

  // ---------- 個人資料 ----------

  document.querySelector("#profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = document.querySelector("#profile-name").value.trim();
    if (!name) return;
    try {
      await S.db.collection("users").doc(S.user.uid).update({ displayName: name.slice(0, 30), updatedAt: Date.now() });
      S.toast(t("common.saved"), "success");
    } catch (error) {
      S.toast(S.errorText(error), "error");
    }
  });
  document.querySelector("#logout-button").addEventListener("click", async () => {
    await S.auth.signOut();
    location.hash = "#home";
  });

  S.pages.account = {
    render() {
      if (!S.user) return;
      renderLease();
      renderPoints();
      renderBills();
      const nameInput = document.querySelector("#profile-name");
      if (document.activeElement !== nameInput) nameInput.value = S.profile?.displayName || "";
      document.querySelector("#profile-email").textContent = t("account.loginAs", { email: S.user.email || "" });
    }
  };

  // ---------- 通知 ----------

  async function markRead(item) {
    if (item.read) return;
    try {
      await S.db.collection("notifications").doc(item.id).update({ read: true });
    } catch (error) {
      console.warn(error);
    }
  }

  document.querySelector("#notify-read-all").addEventListener("click", () => {
    S.notifications.filter((item) => !item.read).forEach(markRead);
  });

  S.pages.notifications = {
    render() {
      if (!S.user) return;
      const list = document.querySelector("#notify-list");
      if (!S.notifications.length) {
        list.replaceChildren(h("p", { class: "empty" }, t("notifications.empty")));
        return;
      }
      list.replaceChildren(...S.notifications.slice(0, 60).map((item) => h("a", {
        class: `card notification${item.read ? "" : " unread"}`,
        href: item.link || "#notifications",
        onclick: () => markRead(item)
      },
        h("div", { class: "card-head" },
          h("strong", {}, item.title),
          h("span", { class: "muted small" }, item.to === "admin" ? `${t("notifications.toAdmin")} · ${S.formatTime(item.createdAt)}` : S.formatTime(item.createdAt))
        ),
        item.body ? h("p", {}, item.body) : null
      )));
    }
  };
})();
