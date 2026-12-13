// ShareACC v2.8.25 上方 logo 動畫：文字大寫字母跟 S 上下置中；量一下 logo 右邊到第一個按鈕之間的空位，
// 「hareACC」放得下就照原大小，放不下就縮小（最小 0.7 倍），還是放不下就只轉 S。
(() => {
  const brand = document.querySelector(".site-header .header-brand");
  if (!brand) return;
  const slide = brand.querySelector(".brand-slide");
  const text = brand.querySelector(".brand-slide-text");
  const coin = brand.querySelector(".brand-coin");
  const logo = coin?.querySelector("img");
  const baseline = brand.querySelector(".brand-baseline");
  const MIN_SCALE = 0.7;
  const GAP = 10;
  let frame = 0;

  function firstRightItemLeft() {
    const header = brand.closest(".site-header");
    const brandRight = brand.getBoundingClientRect().right;
    let left = header.getBoundingClientRect().right;
    header.querySelectorAll(".header-actions > *, .main-nav, .main-nav > *").forEach((element) => {
      if (element.hidden || !element.offsetParent) return;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      // 只看跟 logo 同一排、在 logo 右邊的東西（手機版下方分頁列不算）
      const brandRect = brand.getBoundingClientRect();
      if (rect.bottom < brandRect.top || rect.top > brandRect.bottom) return;
      if (rect.left >= brandRight - 1) left = Math.min(left, rect.left);
    });
    return left;
  }

  // 用 offsetTop（不受轉動影響）算出 S 底部，讓文字基線剛好在那裡
  // 大寫字母高度（用手機實際字型量，不同手機字型不一樣）
  function capHeight() {
    const style = getComputedStyle(text);
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return parseFloat(style.fontSize) * 0.72;
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const m = ctx.measureText("H");
    return m.actualBoundingBoxAscent || parseFloat(style.fontSize) * 0.72;
  }

  // v2.8.25：文字的大寫字母跟 S 上下置中（S 比大寫字母高一點，底部對齊會看起來字往下掉）
  function alignBaseline() {
    if (!coin || !logo || !baseline) return;
    const sTop = coin.offsetTop + logo.offsetTop;
    const sHeight = logo.offsetHeight;
    const lift = Math.max(0, (sHeight - capHeight()) / 2);
    slide.style.top = `${(sTop + sHeight - lift - baseline.offsetTop).toFixed(1)}px`;
  }

  function fit() {
    frame = 0;
    brand.style.setProperty("--brand-slide-scale", "1");
    brand.classList.remove("is-brand-tight");
    const available = firstRightItemLeft() - brand.getBoundingClientRect().right - GAP;
    const needed = text.scrollWidth + (parseFloat(getComputedStyle(slide).paddingLeft) || 0);
    if (needed <= available) { alignBaseline(); return; }
    const scale = Math.max(0, (available - 8) / Math.max(1, needed - 8));
    if (scale >= MIN_SCALE) brand.style.setProperty("--brand-slide-scale", scale.toFixed(3));
    else brand.classList.add("is-brand-tight");
    alignBaseline();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(fit);
  }

  window.addEventListener("resize", schedule);
  ["eloauthchange", "elowalletchange", "elopagechange"].forEach((name) => window.addEventListener(name, schedule));
  // 點數、通知、頭像出現或改變寬度時重新量
  const actions = document.querySelector(".site-header .header-actions");
  if (actions && "ResizeObserver" in window) new ResizeObserver(schedule).observe(actions);
  if (document.fonts?.ready) document.fonts.ready.then(schedule);
  if (logo && !logo.complete) logo.addEventListener("load", schedule, { once: true });
  schedule();
})();
