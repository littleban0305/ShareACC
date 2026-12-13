// ShareACC v2.8.12 自動算價：Steam 市價（NT）× 1.5，四捨五入到 5 的倍數（剛好一半往上），最低 5 點。
// 管理頁「上架商品」、商品列表的價格欄、「登記放入的物品」都用這個。算出來之後點數欄還是可以自己改。
(() => {
  const MARKUP = 1.5;
  const STEP = 5;
  const MIN_POINTS = 5;
  const MAX_MARKET = 6000000;

  // 回傳點數；空白回傳 ""；格式不對回傳 null
  function fromMarket(value) {
    const trimmed = String(value ?? "").trim();
    if (trimmed === "") return "";
    const market = Number(trimmed);
    if (!Number.isFinite(market) || market < 0 || market > MAX_MARKET) return null;
    const points = Math.floor((market * MARKUP) / STEP + 0.5 + 1e-9) * STEP;
    return Math.max(MIN_POINTS, points);
  }

  window.eloPricing = { fromMarket, MARKUP, STEP, MIN_POINTS };
})();
