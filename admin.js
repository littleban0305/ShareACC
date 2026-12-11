// ShareACC v1.0 — 管理頁：租戶、帳單、申請、商店上架、點數、公告
(() => {
  const S = window.SACC;
  const { h, t, B } = S;
  const rules = S.config.rules;

  const data = { tenants: [], users: {}, bills: [], requests: [], points: {} };
  const loaded = new Set();
  let unsubs = [];
  let billsChecked = false;
  let billFilter = "unpaid";
  let requestFilter = "pending";

  const TABS = ["overview", "tenants", "bills", "requests", "shop", "points", "announcements"];
  const currentTab = () => {
    const tab = location.hash.split("/")[1];
    return TABS.includes(tab) ? tab : "overview";
  };

  // ---------- 讀資料 ----------

  window.addEventListener("sacc:user", () => {
    unsubs.forEach((stop) => stop());
    unsubs = [];
    loaded.clear();
    billsChecked = false;
    if (!S.isAdmin) return;
    const db = S.db;
    const watch = (name, query, handle) => unsubs.push(query.onSnapshot((snap) => {
      handle(snap);
      loaded.add(name);
      if (!billsChecked && loaded.has("tenants") && loaded.has("bills")) {
        billsChecked = true;
        ensureMonthlyBills();
      }
      S.refresh();
    }, (error) => console.warn(`${name} 讀取失敗：`, error)));
    watch("tenants", db.collection("tenants"), (snap) => { data.tenants = snap.docs.map((doc) => ({ uid: doc.id, ...doc.data() })); });
    watch("users", db.collection("users"), (snap) => { data.users = Object.fromEntries(snap.docs.map((doc) => [doc.id, doc.data()])); });
    watch("bills", db.collection("bills"), (snap) => { data.bills = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })); });
    watch("requests", db.collection("requests").orderBy("createdAt", "desc").limit(300), (snap) => { data.requests = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })); });
    watch("points", db.collection("points"), (snap) => { data.points = Object.fromEntries(snap.docs.map((doc) => [doc.id, doc.data().balance || 0])); });
  });

  const tenantOf = (uid) => data.tenants.find((tenant) => tenant.uid === uid);
  const nameOf = (uid) => tenantOf(uid)?.realName || data.users[uid]?.displayName || uid.slice(0, 6);
  const billsOf = (uid) => data.bills.filter((bill) => bill.uid === uid);

  // ---------- 共用動作 ----------

  // 加減點數：同時改餘額、寫一筆紀錄（不夠扣會失敗）
  async function adjustPoints(uid, amount, type, note, refId = "") {
    const db = S.db;
    const pointsRef = db.collection("points").doc(uid);
    const ledgerRef = db.collection("pointLedger").doc();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(pointsRef);
      const balance = (snap.data()?.balance || 0) + amount;
      if (balance < 0) throw new Error(t("admin.notEnoughPoints", { name: nameOf(uid) }));
      tx.set(pointsRef, { balance, updatedAt: Date.now() });
      tx.set(ledgerRef, { uid, amount, balanceAfter: balance, type, note: note.slice(0, 200), refId, createdAt: Date.now() });
    });
  }

  // 現金費用：加到這個人最新一張未繳月租帳單，沒有的話開一張「其他費用」帳單
  async function addCharge(uid, label, amount) {
    const unpaid = billsOf(uid).filter((bill) => bill.status === "unpaid" && bill.kind === "monthly")
      .sort((a, b) => b.month.localeCompare(a.month))[0];
    const item = { label: label.slice(0, 60), amount: Math.round(amount), addedAt: Date.now() };
    if (unpaid) {
      await S.db.collection("bills").doc(unpaid.id).update({
        extras: window.firebase.firestore.FieldValue.arrayUnion(item),
        updatedAt: Date.now()
      });
    } else {
      await S.db.collection("bills").doc(`${uid}_x${Date.now()}`).set({
        uid, userName: nameOf(uid), kind: "extra", month: B.monthKey(), title: label.slice(0, 60),
        base: 0, extras: [item], status: "unpaid", createdAt: Date.now(), updatedAt: Date.now()
      });
    }
  }

  // 自動補開帳單：試用月的下個月起，每個月一張
  async function ensureMonthlyBills() {
    const existing = new Set(data.bills.map((bill) => bill.id));
    let created = 0;
    for (const tenant of data.tenants) {
      if (!["active", "suspended", "ended"].includes(tenant.status) || !tenant.startMonth) continue;
      for (const month of B.dueMonths(tenant)) {
        const id = `${tenant.uid}_${month}`;
        if (existing.has(id)) continue;
        try {
          await S.db.collection("bills").doc(id).set({
            uid: tenant.uid, userName: tenant.realName || "", kind: "monthly", month,
            base: rules.monthlyFee, extras: [], status: "unpaid", createdAt: Date.now(), updatedAt: Date.now()
          });
          S.notify(tenant.uid, t("admin.billNotifyTitle", { month: S.formatMonth(month) }),
            t("admin.billNotifyBody", { fee: S.nt(rules.monthlyFee), grace: rules.graceDays }), "#account");
          created += 1;
        } catch (error) {
          console.warn("開帳單失敗：", error);
        }
      }
    }
    if (created) S.toast(t("admin.billsCreated", { count: created }), "success");
  }

  // 有輸入框的確認視窗，回傳輸入內容（按取消回傳 null）
  function ask(title, message, { placeholder = "", required = false, value = "" } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const input = h("textarea", { rows: 2, maxlength: 300, placeholder }, value);
      const finish = (result) => {
        if (done) return;
        done = true;
        S.closeDialog();
        resolve(result);
      };
      const form = h("form", { class: "form" },
        message ? h("p", { class: "dialog-text" }, message) : null,
        h("label", { class: "field" }, h("span", {}, required ? t("admin.reasonRequired") : t("admin.noteOptional")), input),
        h("div", { class: "form-actions" },
          h("button", { class: "primary-button", type: "submit" }, t("common.confirm")),
          h("button", { class: "ghost-button", type: "button", onclick: () => finish(null) }, t("common.cancel")))
      );
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (required && !input.value.trim()) return;
        finish(input.value.trim());
      });
      S.confirm.cancel = () => finish(null);
      S.openDialog(title, form);
    });
  }

  async function run(action, successKey) {
    try {
      await action();
      if (successKey) S.toast(t(successKey), "success");
    } catch (error) {
      console.error(error);
      S.toast(error.code ? S.errorText(error) : error.message, "error");
    } finally {
      // 讓表單失去焦點，畫面才會更新成最新資料
      document.activeElement?.blur?.();
      S.refresh();
    }
  }

  // ---------- 租戶 ----------

  async function approve(tenant) {
    // 第一次租才有免費試用月；回鍋的人把起始月設成上個月，這個月就會開帳單
    const startMonth = tenant.welcomeGiven ? B.addMonths(B.monthKey(), -1) : B.monthKey();
    await run(async () => {
      await S.db.collection("tenants").doc(tenant.uid).update({
        status: "active", startMonth, endMonth: null, approvedAt: Date.now(), adminNote: "", lastRenameAt: 0, updatedAt: Date.now()
      });
      if (!tenant.welcomeGiven) {
        await adjustPoints(tenant.uid, rules.welcomePoints, "welcome", t("points.type.welcome"));
        await S.db.collection("tenants").doc(tenant.uid).update({ welcomeGiven: true });
      }
      S.notify(tenant.uid, t("admin.approvedTitle"), t(tenant.welcomeGiven ? "admin.approvedBodyReturn" : "admin.approvedBody", { points: rules.welcomePoints }), "#account");
    }, "admin.done");
  }

  async function setTenantStatus(tenant, status, extra = {}) {
    const note = await ask(t(`admin.tenantAction.${status}`), t("admin.tenantActionText", { name: nameOf(tenant.uid) }), { required: status === "rejected" });
    if (note === null) return;
    await run(async () => {
      await S.db.collection("tenants").doc(tenant.uid).update({ status, adminNote: note, updatedAt: Date.now(), ...extra });
      S.notify(tenant.uid, t(`admin.tenantNotify.${status}`), note, "#account");
    }, "admin.done");
  }

  async function addBoostWins(tenant) {
    const raw = await ask(t("admin.boostTitle"), t("admin.boostText", { fee: rules.boostFeePerWin }), { placeholder: "3", required: true });
    const wins = Math.round(Number(raw));
    if (!raw || !Number.isFinite(wins) || wins <= 0) return;
    await run(async () => {
      await addCharge(tenant.uid, t("admin.boostLabel", { wins }), wins * rules.boostFeePerWin);
      S.notify(tenant.uid, t("admin.boostNotify"), t("admin.boostLabel", { wins }) + ` ${S.nt(wins * rules.boostFeePerWin)}`, "#account");
    }, "admin.done");
  }

  function editTenant(tenant) {
    const preload = tenant.preload || [];
    const rows = Array.from({ length: Math.max(rules.preloadSkins, preload.length) }, (_, index) => h("div", { class: "skin-row" },
      h("input", { class: "preload-name", maxlength: 80, value: preload[index]?.name || "" }),
      h("label", { class: "radio" }, h("input", { type: "radio", name: "lock", value: index, checked: tenant.lockIndex === index }), h("span", {}, t("apply.lock")))
    ));
    const form = h("form", { class: "form" },
      h("label", { class: "field" }, h("span", {}, t("apply.realName")), h("input", { name: "realName", maxlength: 30, value: tenant.realName || "" })),
      h("label", { class: "field" }, h("span", {}, t("apply.steamName")), h("input", { name: "steamName", maxlength: 32, value: tenant.steamName || "" })),
      h("label", { class: "field" }, h("span", {}, t("admin.startMonth")), h("input", { name: "startMonth", type: "month", value: tenant.startMonth || "" })),
      h("fieldset", { class: "field" }, h("legend", {}, t("apply.preloadTitle", { count: rules.preloadSkins })), ...rows),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "wantsBoost", checked: Boolean(tenant.wantsBoost) }), h("span", {}, t("apply.boost", { fee: rules.boostFeePerWin }))),
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, t("common.save")))
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fd = new FormData(form);
      const names = [...form.querySelectorAll(".preload-name")].map((input) => input.value.trim());
      const list = names.filter(Boolean).map((name) => ({ name }));
      const checked = form.querySelector("input[name=lock]:checked");
      const lockIndex = checked && names[Number(checked.value)] ? list.findIndex((item) => item.name === names[Number(checked.value)]) : -1;
      const update = {
        realName: String(fd.get("realName")).trim(), steamName: String(fd.get("steamName")).trim(),
        preload: list, lockIndex, wantsBoost: fd.get("wantsBoost") === "on", updatedAt: Date.now()
      };
      if (fd.get("startMonth")) update.startMonth = String(fd.get("startMonth"));
      await run(() => S.db.collection("tenants").doc(tenant.uid).update(update), "common.saved");
      S.closeDialog();
    });
    S.openDialog(t("admin.editTenant"), form);
  }

  function tenantCard(tenant) {
    const user = data.users[tenant.uid] || {};
    const bills = billsOf(tenant.uid);
    const unpaid = bills.filter((bill) => bill.status === "unpaid");
    const suspendable = unpaid.some((bill) => B.canSuspend(bill));
    const locked = tenant.preload?.[tenant.lockIndex]?.name;
    const btn = (label, onclick, cls = "ghost-button small") => h("button", { class: cls, type: "button", onclick }, label);
    const actions = [];
    if (tenant.status === "pending") {
      actions.push(btn(t("admin.approve"), () => approve(tenant), "primary-button small"));
      actions.push(btn(t("admin.reject"), () => setTenantStatus(tenant, "rejected")));
    }
    if (tenant.status === "active") {
      actions.push(btn(t("admin.addBoost"), () => addBoostWins(tenant)));
      actions.push(btn(t("admin.suspend"), () => setTenantStatus(tenant, "suspended"), `ghost-button small${suspendable ? " danger" : ""}`));
      actions.push(btn(t("admin.end"), () => setTenantStatus(tenant, "ended", { endMonth: B.monthKey(), endedAt: Date.now() })));
    }
    if (tenant.status === "suspended") {
      actions.push(btn(t("admin.resume"), () => setTenantStatus(tenant, "active"), "primary-button small"));
      actions.push(btn(t("admin.end"), () => setTenantStatus(tenant, "ended", { endMonth: B.monthKey(), endedAt: Date.now() })));
    }
    if (tenant.status === "ended") actions.push(btn(t("admin.resume"), () => setTenantStatus(tenant, "active", { endMonth: null })));
    actions.push(btn(t("admin.edit"), () => editTenant(tenant)));

    return h("article", { class: "card" },
      h("div", { class: "card-head" },
        h("strong", {}, tenant.realName || "—", h("small", { class: "muted" }, ` ${user.email || ""}`)),
        h("span", { class: "tag" }, S.tenantStatusLabel(tenant))
      ),
      h("dl", { class: "info-list compact" },
        h("dt", {}, t("lease.steamName")), h("dd", {}, tenant.steamName || "—"),
        h("dt", {}, t("lease.startMonth")), h("dd", {}, tenant.startMonth ? S.formatMonth(tenant.startMonth) : "—"),
        h("dt", {}, t("lease.paidMonths")), h("dd", {}, `${B.paidMonths(bills)} / ${rules.minPaidMonths}`),
        h("dt", {}, t("admin.preload")), h("dd", {}, (tenant.preload || []).map((item) => item.name).join("、") || "—"),
        h("dt", {}, t("lease.lockedSkin")), h("dd", {}, locked || t("lease.noLocked")),
        h("dt", {}, t("lease.boost")), h("dd", {}, tenant.wantsBoost ? t("common.yes") : t("common.no")),
        h("dt", {}, t("common.points")), h("dd", {}, (data.points[tenant.uid] || 0).toLocaleString()),
        h("dt", {}, t("admin.owed")), h("dd", { class: unpaid.length ? "text-bad" : "" }, S.nt(unpaid.reduce((sum, bill) => sum + B.total(bill), 0)))
      ),
      tenant.note ? h("p", { class: "muted small" }, t("admin.tenantNote", { note: tenant.note })) : null,
      suspendable ? h("p", { class: "note note-bad" }, t("admin.canSuspend", { days: rules.suspendAfterLateDays })) : null,
      h("div", { class: "card-actions" }, ...actions)
    );
  }

  // ---------- 帳單 ----------

  async function markPaid(bill) {
    const late = B.lateDays(bill);
    const fee = B.lateFee(bill);
    const award = bill.kind === "monthly" && late === 0 ? rules.onTimePoints : 0;
    const totalNow = B.total(bill);
    const ok = await S.confirm(t("admin.paidTitle"), t("admin.paidText", { name: nameOf(bill.uid), total: S.nt(totalNow), points: award }));
    if (!ok) return;
    await run(async () => {
      await S.db.collection("bills").doc(bill.id).update({
        status: "paid", paidAt: Date.now(), lateFee: fee, total: totalNow, pointsAwarded: award, updatedAt: Date.now()
      });
      if (award) await adjustPoints(bill.uid, award, "onTime", t("admin.onTimeNote", { month: S.formatMonth(bill.month) }), bill.id);
      S.notify(bill.uid, t("admin.paidNotify"), t("admin.paidNotifyBody", { total: S.nt(totalNow), points: award }), "#account");
      // 停權中、而且這是最後一張未繳的帳單 → 提醒可以恢復
      const tenant = tenantOf(bill.uid);
      const others = billsOf(bill.uid).filter((item) => item.status === "unpaid" && item.id !== bill.id);
      if (tenant?.status === "suspended" && !others.length) S.toast(t("admin.canResume", { name: nameOf(bill.uid) }), "info");
    }, "admin.done");
  }

  async function waive(bill) {
    const note = await ask(t("admin.waiveTitle"), t("admin.waiveText", { name: nameOf(bill.uid) }));
    if (note === null) return;
    await run(() => S.db.collection("bills").doc(bill.id).update({ status: "waived", waiveNote: note, paidAt: Date.now(), updatedAt: Date.now() }), "admin.done");
  }

  async function addExtra(bill) {
    const label = await ask(t("admin.extraTitle"), t("admin.extraLabel"), { required: true });
    if (!label) return;
    const raw = await ask(t("admin.extraTitle"), t("admin.extraAmount"), { required: true });
    const amount = Math.round(Number(raw));
    if (!Number.isFinite(amount) || amount === 0) return;
    await run(() => S.db.collection("bills").doc(bill.id).update({
      extras: window.firebase.firestore.FieldValue.arrayUnion({ label: label.slice(0, 60), amount, addedAt: Date.now() }),
      updatedAt: Date.now()
    }), "admin.done");
  }

  function billCard(bill) {
    const actions = bill.status === "unpaid" ? h("div", { class: "card-actions" },
      h("button", { class: "primary-button small", type: "button", onclick: () => markPaid(bill) }, t("admin.markPaid")),
      h("button", { class: "ghost-button small", type: "button", onclick: () => addExtra(bill) }, t("admin.addExtra")),
      h("button", { class: "ghost-button small", type: "button", onclick: () => waive(bill) }, t("admin.waive"))
    ) : null;
    const card = S.billCard(bill, actions);
    card.querySelector(".card-head strong").prepend(`${nameOf(bill.uid)}｜`);
    return card;
  }

  // ---------- 申請 ----------

  async function completeRequest(request) {
    const note = await ask(t("admin.completeTitle"), `${nameOf(request.uid)}：${t(`requests.type.${request.type}`)}\n${S.requestSummary(request)}`);
    if (note === null) return;
    await run(async () => {
      const db = S.db;
      const item = request.itemId ? (S.shopItems || []).find((entry) => entry.id === request.itemId) : null;
      if (["purchase", "keep"].includes(request.type)) {
        if (request.payMethod === "points") await adjustPoints(request.uid, -request.price, request.type === "keep" ? "keep" : "purchase", request.itemName, request.id);
        else await addCharge(request.uid, `${t(`requests.type.${request.type}`)}：${request.itemName}`, request.price);
        if (item) {
          const update = { updatedAt: Date.now() };
          if (request.type === "keep") update.keptBy = request.uid;
          else {
            if (typeof item.stock === "number") update.stock = Math.max(0, item.stock - 1);
            if (item.category === "skin") { update.active = false; update.keptBy = null; }
          }
          await db.collection("shopItems").doc(item.id).update(update);
        }
      }
      if (request.type === "rename") await db.collection("tenants").doc(request.uid).update({ lastRenameAt: Date.now() });
      if (request.type === "topup") await addCharge(request.uid, `${t("requests.type.topup")}：${request.input}`, request.price);
      if (request.type === "leave") {
        if (request.price > 0) await addCharge(request.uid, t("admin.exitFeeLabel"), request.price);
        await db.collection("tenants").doc(request.uid).update({ status: "ended", endMonth: B.monthKey(), endedAt: Date.now(), updatedAt: Date.now() });
      }
      await db.collection("requests").doc(request.id).update({ status: "done", adminNote: note, updatedAt: Date.now() });
      S.notify(request.uid, t("admin.requestDone", { type: t(`requests.type.${request.type}`) }), note || S.requestSummary(request), "#requests");
    }, "admin.done");
  }

  async function rejectRequest(request) {
    const note = await ask(t("admin.rejectTitle"), `${nameOf(request.uid)}：${S.requestSummary(request)}`, { required: true });
    if (!note) return;
    await run(async () => {
      await S.db.collection("requests").doc(request.id).update({ status: "rejected", adminNote: note, updatedAt: Date.now() });
      S.notify(request.uid, t("admin.requestRejected", { type: t(`requests.type.${request.type}`) }), note, "#requests");
    }, "admin.done");
  }

  function requestCard(request) {
    const points = data.points[request.uid] || 0;
    const short = request.payMethod === "points" && request.status === "pending" && points < request.price;
    return h("article", { class: "card" },
      h("div", { class: "card-head" },
        h("strong", {}, `${nameOf(request.uid)}｜${t(`requests.type.${request.type}`)}`),
        h("span", { class: "tag" }, t(`requests.status.${request.status}`))
      ),
      h("p", {}, S.requestSummary(request)),
      request.note ? h("p", { class: "muted small" }, request.note) : null,
      short ? h("p", { class: "note note-bad" }, t("admin.notEnoughPoints", { name: nameOf(request.uid) })) : null,
      request.adminNote ? h("p", { class: "note" }, t("requests.adminReply", { note: request.adminNote })) : null,
      h("div", { class: "card-foot" },
        h("span", { class: "muted small" }, `#${S.shortId(request.id)} · ${S.formatTime(request.createdAt)}`),
        request.status === "pending" ? h("div", { class: "card-actions" },
          h("button", { class: "primary-button small", type: "button", disabled: short, onclick: () => completeRequest(request) }, t("admin.complete")),
          h("button", { class: "ghost-button small", type: "button", onclick: () => rejectRequest(request) }, t("admin.reject"))
        ) : null
      )
    );
  }

  // ---------- 商店上架 ----------

  function itemForm(item = {}) {
    const isNew = !item.id;
    const form = h("form", { class: "form" },
      h("label", { class: "field" }, h("span", {}, t("admin.item.name")), h("input", { name: "name", maxlength: 80, required: true, value: item.name || "" })),
      h("label", { class: "field" }, h("span", {}, t("admin.item.category")),
        h("select", { name: "category" }, ...["skin", "profile", "service", "other"].map((key) => h("option", { value: key, selected: (item.category || "skin") === key }, t(`shop.category.${key}`))))),
      h("div", { class: "field-row" },
        h("label", { class: "field" }, h("span", {}, t("admin.item.price")), h("input", { name: "price", type: "number", min: 0, max: 100000, step: 1, required: true, value: item.price ?? "" })),
        h("label", { class: "field" }, h("span", {}, t("admin.item.stock")), h("input", { name: "stock", type: "number", min: 0, step: 1, value: item.stock ?? "", placeholder: t("admin.item.stockPlaceholder") }))
      ),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "allowCash", checked: Boolean(item.allowCash) }), h("span", {}, t("admin.item.allowCash"))),
      h("label", { class: "field" }, h("span", {}, t("admin.item.keepPrice")), h("input", { name: "keepPrice", type: "number", min: 0, step: 1, value: item.keepPrice || "", placeholder: t("admin.item.keepPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("admin.item.wear")), h("input", { name: "wear", maxlength: 40, value: item.wear || "", placeholder: t("admin.item.wearPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("admin.item.image")), h("input", { name: "image", type: "url", maxlength: 500, value: item.image || "", placeholder: "https://" })),
      h("label", { class: "field" }, h("span", {}, t("admin.item.description")), h("textarea", { name: "description", maxlength: 300, rows: 2 }, item.description || "")),
      h("label", { class: "field" }, h("span", {}, t("admin.item.inputLabel")), h("input", { name: "inputLabel", maxlength: 40, value: item.inputLabel || "", placeholder: t("admin.item.inputPlaceholder") })),
      h("label", { class: "field" }, h("span", {}, t("admin.item.sort")), h("input", { name: "sort", type: "number", step: 1, value: item.sort ?? 0 })),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "active", checked: isNew || Boolean(item.active) }), h("span", {}, t("admin.item.active"))),
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, isNew ? t("admin.item.create") : t("common.save")))
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fd = new FormData(form);
      const image = String(fd.get("image") || "").trim();
      if (image && !image.startsWith("https://")) {
        S.toast(t("admin.item.imageHttps"), "error");
        return;
      }
      const stockRaw = String(fd.get("stock") || "").trim();
      const doc = {
        name: String(fd.get("name")).trim(),
        category: String(fd.get("category")),
        price: Math.max(0, Math.round(Number(fd.get("price")) || 0)),
        stock: stockRaw === "" ? null : Math.max(0, Math.round(Number(stockRaw))),
        allowCash: fd.get("allowCash") === "on",
        keepPrice: Math.max(0, Math.round(Number(fd.get("keepPrice")) || 0)),
        wear: String(fd.get("wear") || "").trim(),
        image,
        description: String(fd.get("description") || "").trim(),
        inputLabel: String(fd.get("inputLabel") || "").trim(),
        sort: Math.round(Number(fd.get("sort")) || 0),
        active: fd.get("active") === "on",
        updatedAt: Date.now()
      };
      await run(async () => {
        if (isNew) await S.db.collection("shopItems").add({ ...doc, keptBy: null, createdAt: Date.now() });
        else await S.db.collection("shopItems").doc(item.id).update(doc);
      }, "common.saved");
      S.closeDialog();
    });
    S.openDialog(isNew ? t("admin.item.newTitle") : t("admin.item.editTitle"), form);
  }

  function shopRow(item) {
    return h("article", { class: "card card-row item-row" },
      h("div", { class: "item-art small" }, S.itemArt(item)),
      h("div", { class: "grow" },
        h("strong", {}, item.name),
        h("p", { class: "muted small" },
          `${t(`shop.category.${item.category}`)} · ${item.price} ${t("common.points")}`,
          item.allowCash ? ` · ${t("admin.item.cashOk")}` : "",
          typeof item.stock === "number" ? ` · ${t("shop.stock", { count: item.stock })}` : "",
          item.keptBy ? ` · ${t("admin.item.keptBy", { name: nameOf(item.keptBy) })}` : ""
        )
      ),
      h("span", { class: `tag ${item.active ? "tag-ok" : ""}` }, item.active ? t("admin.item.on") : t("admin.item.off")),
      h("div", { class: "card-actions" },
        h("button", { class: "ghost-button small", type: "button", onclick: () => run(() => S.db.collection("shopItems").doc(item.id).update({ active: !item.active, updatedAt: Date.now() })) }, item.active ? t("admin.item.unlist") : t("admin.item.list")),
        h("button", { class: "ghost-button small", type: "button", onclick: () => itemForm(item) }, t("admin.edit")),
        item.keptBy ? h("button", { class: "ghost-button small", type: "button", onclick: () => run(() => S.db.collection("shopItems").doc(item.id).update({ keptBy: null })) }, t("admin.item.clearKeep")) : null,
        h("button", { class: "ghost-button small danger", type: "button", onclick: async () => {
          if (await S.confirm(t("admin.item.deleteTitle"), t("admin.item.deleteText", { name: item.name }))) run(() => S.db.collection("shopItems").doc(item.id).delete(), "admin.done");
        } }, t("admin.delete"))
      )
    );
  }

  // ---------- 點數 ----------

  function pointsForm() {
    const people = data.tenants.filter((tenant) => tenant.status !== "pending");
    const form = h("form", { class: "panel form" },
      h("h2", {}, t("admin.pointsAdjust")),
      h("label", { class: "field" }, h("span", {}, t("admin.who")),
        h("select", { name: "uid", required: true }, ...people.map((tenant) => h("option", { value: tenant.uid }, `${nameOf(tenant.uid)}（${(data.points[tenant.uid] || 0)} ${t("common.points")}）`)))),
      h("label", { class: "field" }, h("span", {}, t("admin.pointsAmount")), h("input", { name: "amount", type: "number", step: 1, required: true, placeholder: "+50 / -20" })),
      h("label", { class: "field" }, h("span", {}, t("admin.pointsReason")), h("input", { name: "note", maxlength: 100, required: true })),
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, t("common.confirm")))
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fd = new FormData(form);
      const amount = Math.round(Number(fd.get("amount")));
      if (!amount) return;
      const uid = String(fd.get("uid"));
      await run(async () => {
        await adjustPoints(uid, amount, "adjust", String(fd.get("note")));
        S.notify(uid, t("admin.pointsNotify", { amount: `${amount > 0 ? "+" : ""}${amount}` }), String(fd.get("note")), "#account");
      }, "admin.done");
      form.reset();
    });
    return form;
  }

  // ---------- 公告 ----------

  function announcementForm() {
    const form = h("form", { class: "panel form" },
      h("h2", {}, t("admin.announceNew")),
      h("label", { class: "field" }, h("span", {}, t("admin.announceTitle")), h("input", { name: "title", maxlength: 60, required: true })),
      h("label", { class: "field" }, h("span", {}, t("admin.announceBody")), h("textarea", { name: "body", maxlength: 2000, rows: 4, required: true })),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "ruleChange" }), h("span", {}, t("admin.announceRuleChange"))),
      h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "submit" }, t("admin.announceSubmit")))
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fd = new FormData(form);
      const ruleChange = fd.get("ruleChange") === "on";
      const today = B.parts();
      const effectiveAt = ruleChange ? B.taipeiMidnight(today.y, today.m, today.d) + 8 * B.DAY : 0;
      const announcement = { title: String(fd.get("title")).trim(), body: String(fd.get("body")).trim(), effectiveAt, createdAt: Date.now() };
      await run(async () => {
        await S.db.collection("announcements").add(announcement);
        // 規則修改要通知每位租戶
        if (ruleChange) {
          for (const tenant of data.tenants.filter((item) => ["active", "suspended"].includes(item.status))) {
            S.notify(tenant.uid, t("admin.ruleNotify"), t("admin.ruleNotifyBody", { title: announcement.title, date: S.formatDate(effectiveAt) }), "#rules");
          }
        }
      }, "admin.done");
      form.reset();
    });
    return form;
  }

  // ---------- 畫面 ----------

  function filterChips(options, value, onPick) {
    return h("div", { class: "filter-row" }, ...options.map(([key, label]) => h("button", {
      class: `chip${value === key ? " active" : ""}`, type: "button", onclick: () => { onPick(key); S.refresh(); }
    }, label)));
  }

  const VIEWS = {
    overview() {
      const pendingTenants = data.tenants.filter((tenant) => tenant.status === "pending").length;
      const pendingRequests = data.requests.filter((request) => request.status === "pending").length;
      const unpaid = data.bills.filter((bill) => bill.status === "unpaid");
      const owed = unpaid.reduce((sum, bill) => sum + B.total(bill), 0);
      const suspendable = new Set(unpaid.filter((bill) => B.canSuspend(bill)).map((bill) => bill.uid));
      const active = data.tenants.filter((tenant) => tenant.status === "active").length;
      const stat = (label, value, href, warn) => h("a", { class: `stat${warn ? " warn" : ""}`, href }, h("strong", {}, value), h("span", {}, label));
      return [
        h("div", { class: "stats" },
          stat(t("admin.stat.active"), active, "#admin/tenants"),
          stat(t("admin.stat.pendingTenants"), pendingTenants, "#admin/tenants", pendingTenants > 0),
          stat(t("admin.stat.pendingRequests"), pendingRequests, "#admin/requests", pendingRequests > 0),
          stat(t("admin.stat.owed"), S.nt(owed), "#admin/bills", owed > 0),
          stat(t("admin.stat.suspendable"), suspendable.size, "#admin/tenants", suspendable.size > 0)
        ),
        h("div", { class: "panel" },
          h("h2", {}, t("admin.billingTitle")),
          h("p", { class: "muted small" }, t("admin.billingHint")),
          h("button", { class: "ghost-button", type: "button", onclick: () => run(ensureMonthlyBills, "admin.billsChecked") }, t("admin.checkBills"))
        )
      ];
    },
    tenants() {
      const order = ["pending", "active", "suspended", "rejected", "ended"];
      const list = [...data.tenants].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || (b.updatedAt || 0) - (a.updatedAt || 0));
      return list.length ? [h("div", { class: "card-list" }, ...list.map(tenantCard))] : [h("p", { class: "empty" }, t("admin.noTenants"))];
    },
    bills() {
      const list = data.bills
        .filter((bill) => billFilter === "all" || bill.status === billFilter)
        .sort((a, b) => (a.status === "unpaid" ? -1 : 0) - (b.status === "unpaid" ? -1 : 0) || (b.month || "").localeCompare(a.month || "") || b.createdAt - a.createdAt);
      return [
        filterChips([["unpaid", t("bills.unpaid")], ["paid", t("admin.paid")], ["all", t("shop.all")]], billFilter, (key) => { billFilter = key; }),
        list.length ? h("div", { class: "card-list" }, ...list.slice(0, 100).map(billCard)) : h("p", { class: "empty" }, t("bills.empty"))
      ];
    },
    requests() {
      const list = data.requests.filter((request) => requestFilter === "all" || request.status === requestFilter);
      return [
        filterChips([["pending", t("requests.status.pending")], ["done", t("requests.status.done")], ["all", t("shop.all")]], requestFilter, (key) => { requestFilter = key; }),
        list.length ? h("div", { class: "card-list" }, ...list.map(requestCard)) : h("p", { class: "empty" }, t("requests.empty"))
      ];
    },
    shop() {
      const items = S.shopItems || [];
      return [
        h("div", { class: "form-actions" }, h("button", { class: "primary-button", type: "button", onclick: () => itemForm() }, t("admin.item.add"))),
        h("p", { class: "muted small" }, t("admin.item.hint")),
        items.length ? h("div", { class: "card-list" }, ...items.map(shopRow)) : h("p", { class: "empty" }, t("shop.empty"))
      ];
    },
    points() {
      return [pointsForm()];
    },
    announcements() {
      return [
        announcementForm(),
        h("div", { class: "card-list" }, ...S.announcements.map((item) => h("article", { class: "card" },
          h("div", { class: "card-head" }, h("strong", {}, item.title),
            h("button", { class: "ghost-button small danger", type: "button", onclick: async () => {
              if (await S.confirm(t("admin.announceDelete"), item.title)) run(() => S.db.collection("announcements").doc(item.id).delete(), "admin.done");
            } }, t("admin.delete"))),
          h("p", { class: "pre muted" }, item.body),
          item.effectiveAt ? h("span", { class: "tag tag-warn" }, t("home.effectiveOn", { date: S.formatDate(item.effectiveAt) })) : null
        )))
      ];
    }
  };

  S.pages.admin = {
    render() {
      if (!S.isAdmin) return;
      // 有人正在填管理頁的表單時先不要重畫
      if (document.activeElement?.closest("#admin-body form")) return;
      const tab = currentTab();
      const pending = data.requests.filter((request) => request.status === "pending").length;
      const pendingTenants = data.tenants.filter((tenant) => tenant.status === "pending").length;
      document.querySelector("#admin-summary").textContent = t("admin.summary", { tenants: data.tenants.filter((x) => x.status === "active").length, requests: pending });
      document.querySelector("#admin-tabs").replaceChildren(...TABS.map((key) => {
        const count = key === "requests" ? pending : key === "tenants" ? pendingTenants : 0;
        return h("a", { class: `chip${tab === key ? " active" : ""}`, href: `#admin/${key}` }, t(`admin.tab.${key}`), count ? h("span", { class: "badge inline" }, count) : null);
      }));
      document.querySelector("#admin-body").replaceChildren(...VIEWS[tab]());
    }
  };
})();
