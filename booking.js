// ShareACC v1.0 — 預約使用時段（一格 1 小時，同一格只能一個人）
// 文件 id 用「日期-小時」（例如 20261211-20），同一格已經有人時 Firestore 會拒絕建立，所以不會重複預約
(() => {
  const S = window.SACC;
  const { h, t, B } = S;
  const rules = S.config.rules;

  let slots = {};          // id → { uid, name, start }
  let dayIndex = 0;
  let selected = new Set();
  let windowStart = "";

  const pad = (n) => String(n).padStart(2, "0");

  function days() {
    const today = B.parts();
    const base = B.taipeiMidnight(today.y, today.m, today.d);
    return Array.from({ length: rules.bookingDaysAhead }, (_, index) => base + index * B.DAY);
  }

  const slotId = (dayStart, hour) => `${B.dayKey(dayStart)}-${pad(hour)}`;

  function subscribe() {
    S.bookingUnsub?.();
    slots = {};
    if (!S.user) return;
    const list = days();
    windowStart = B.dayKey(list[0]);
    const end = B.dayKey(list[list.length - 1]);
    const FieldPath = window.firebase.firestore.FieldPath;
    S.bookingUnsub = S.db.collection("bookings")
      .orderBy(FieldPath.documentId())
      .startAt(windowStart)
      .endAt(`${end}`)
      .onSnapshot((snap) => {
        slots = Object.fromEntries(snap.docs.map((doc) => [doc.id, doc.data()]));
        S.refresh();
      }, (error) => console.warn("預約讀取失敗：", error));
  }
  window.addEventListener("sacc:user", subscribe);

  function mySlotsOn(dayStart) {
    const key = B.dayKey(dayStart);
    return Object.entries(slots).filter(([id, slot]) => id.startsWith(key) && slot.uid === S.user?.uid).length;
  }

  function toggle(id) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    S.refresh();
  }

  async function submit() {
    if (!S.canUseService()) {
      S.toast(t("shop.needTenant"), "error");
      return;
    }
    const day = days()[dayIndex];
    if (mySlotsOn(day) + selected.size > rules.maxSlotsPerDay) {
      S.toast(t("booking.tooMany", { max: rules.maxSlotsPerDay }), "error");
      return;
    }
    const batch = S.db.batch();
    const name = S.tenant?.steamName || S.userName();
    for (const id of selected) {
      const [dateKey, hour] = id.split("-");
      const y = Number(dateKey.slice(0, 4));
      const m = Number(dateKey.slice(4, 6));
      const d = Number(dateKey.slice(6, 8));
      const start = B.taipeiMidnight(y, m, d) + Number(hour) * 3600000;
      batch.set(S.db.collection("bookings").doc(id), { uid: S.user.uid, name, start, createdAt: Date.now() });
    }
    const button = document.querySelector("#booking-submit");
    button.disabled = true;
    try {
      await batch.commit();
      S.toast(t("booking.done", { count: selected.size }), "success");
      selected = new Set();
    } catch (error) {
      S.toast(error?.code === "permission-denied" ? t("booking.taken") : S.errorText(error), "error");
    }
    S.refresh();
  }
  document.querySelector("#booking-submit").addEventListener("click", submit);

  async function cancel(id) {
    if (!await S.confirm(t("booking.cancelTitle"), t("booking.cancelText", { time: S.formatTime(slots[id].start) }))) return;
    try {
      await S.db.collection("bookings").doc(id).delete();
    } catch (error) {
      S.toast(S.errorText(error), "error");
    }
  }

  function currentUser() {
    const now = Date.now();
    const p = B.parts(now);
    const id = `${B.dayKey(now)}-${pad(p.h)}`;
    return slots[id];
  }

  S.pages.booking = {
    render() {
      document.querySelector("#booking-subtitle").textContent = t("booking.subtitle", { days: rules.bookingDaysAhead, max: rules.maxSlotsPerDay });
      if (!S.user) return;
      // 跨日後重新訂閱新的 7 天
      if (windowStart && windowStart !== B.dayKey()) subscribe();
      const list = days();
      document.querySelector("#booking-days").replaceChildren(...list.map((day, index) => {
        const p = B.parts(day);
        return h("button", {
          class: `chip${index === dayIndex ? " active" : ""}`, type: "button",
          onclick: () => { dayIndex = index; selected = new Set(); S.refresh(); }
        }, index === 0 ? t("booking.today") : t(`booking.weekday.${p.wd}`), h("small", {}, `${p.m}/${p.d}`));
      }));

      const day = list[dayIndex];
      const now = Date.now();
      const grid = [];
      for (let hour = 0; hour < 24; hour += 1) {
        const id = slotId(day, hour);
        const start = day + hour * 3600000;
        const slot = slots[id];
        const past = start + 3600000 <= now;
        const mine = slot?.uid === S.user.uid;
        let cls = "slot";
        let label = t("booking.free");
        if (slot) {
          cls += mine ? " mine" : " taken";
          label = mine ? t("booking.yours") : slot.name;
        } else if (selected.has(id)) {
          cls += " selected";
          label = t("booking.selected");
        }
        if (past) cls += " past";
        grid.push(h("button", {
          class: cls, type: "button",
          disabled: past || (slot && !mine) || !S.canUseService(),
          onclick: () => (mine ? cancel(id) : toggle(id))
        }, h("strong", {}, `${pad(hour)}:00`), h("span", {}, label)));
      }
      document.querySelector("#booking-slots").replaceChildren(...grid);

      const using = currentUser();
      document.querySelector("#booking-selected").textContent = selected.size
        ? t("booking.selectedCount", { count: selected.size })
        : using ? t("booking.nowUsing", { name: using.name }) : t("booking.nowFree");
      document.querySelector("#booking-submit").disabled = selected.size === 0;

      const mineList = Object.entries(slots)
        .filter(([, slot]) => slot.uid === S.user.uid && slot.start + 3600000 > now)
        .sort((a, b) => a[1].start - b[1].start);
      document.querySelector("#booking-mine").replaceChildren(...(mineList.length
        ? mineList.map(([id, slot]) => h("article", { class: "card card-row" },
          h("span", {}, `${S.formatTime(slot.start)} – ${pad(B.parts(slot.start + 3600000).h)}:00`),
          h("button", { class: "ghost-button small", type: "button", onclick: () => cancel(id) }, t("booking.cancel"))))
        : [h("p", { class: "empty" }, t("booking.noneMine"))]));
    }
  };
})();
