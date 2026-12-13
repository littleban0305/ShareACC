const copy = window.ELOSKIN2_TEXT;
const t = window.eloText;
const products = [];
const demoProducts = [
  { id: "demo-ak47-rust", name: "AK-47 | 赤砂", game: "CS2", category: copy.categories.rifle, kind: copy.categories.weapon, description: "", price: 4260, stock: 3, art: "rifle", accent: "#c77955", wearCondition: "field-tested", rarityColor: "restricted", stattrak: false, hasStickers: true, hasCharm: false },
  { id: "demo-awp-frost", name: "AWP | 冬痕", game: "CS2", category: copy.categories.sniper, kind: copy.categories.weapon, description: "", price: 12800, stock: 1, art: "sniper", accent: "#86b9aa", wearCondition: "minimal-wear", rarityColor: "classified", stattrak: true, hasStickers: true, hasCharm: false },
  { id: "demo-knife-ember", name: "折刃刀 | 餘燼", game: "CS2", category: copy.categories.knife, kind: copy.categories.weapon, description: "", price: 9360, stock: 2, art: "knife", accent: "#d58b58", wearCondition: "factory-new", rarityColor: "covert", stattrak: false, hasStickers: false, hasCharm: true },
  { id: "demo-gloves-moss", name: "手套 | 苔色", game: "CS2", category: copy.categories.gloves, kind: copy.categories.item, description: "", price: 6450, stock: 2, art: "gloves", accent: "#88a968", wearCondition: "well-worn", rarityColor: "extraordinary", stattrak: false, hasStickers: false, hasCharm: false },
  { id: "demo-case-night", name: "夜行武器箱", game: "CS2", category: copy.categories.case, kind: copy.categories.case, description: "", price: 520, stock: 8, art: "case", accent: "#6b86a3", wearCondition: "not-applicable", rarityColor: "base-grade", stattrak: false, hasStickers: false, hasCharm: false }
].map((product) => ({
  ...product,
  tags: [],
  source: "demo",
  wear: copy.product.notApplicable,
  label: product.category.toUpperCase()
}));
let catalogLoaded = false;
window.eloProductCatalog = products;
window.eloProductVisibilityId = (product) => product.id;
function isProductPublished(product) {
  return product.listed !== false;
}
const LISTING_CATEGORY_ART = { rifle: "rifle", sniper: "sniper", pistol: "pistol", knife: "knife", gloves: "gloves", case: "case" };
const WEAPON_CATEGORY_KEYS = ["weapon", "rifle", "sniper", "pistol", "knife"];

const WEAR_BY_SUFFIX = {
  "factory new": "factory-new",
  "minimal wear": "minimal-wear",
  "field-tested": "field-tested",
  "well-worn": "well-worn",
  "battle-scarred": "battle-scarred"
};

function detectWear(marketHashName) {
  const match = /\(([^()]+)\)\s*$/.exec(marketHashName || "");
  return match ? WEAR_BY_SUFFIX[match[1].toLowerCase()] || "unknown" : "unknown";
}

function detectRarity(type) {
  const value = String(type || "");
  if (/消費|Consumer/i.test(value)) return "consumer";
  if (/工業|Industrial/i.test(value)) return "industrial";
  if (/軍規|Mil-Spec/i.test(value)) return "mil-spec";
  if (/受限|Restricted/i.test(value)) return "restricted";
  if (/機密|保密|Classified/i.test(value)) return "classified";
  if (/隱密|隱秘|Covert/i.test(value)) return "covert";
  if (/非凡|Extraordinary/i.test(value)) return "extraordinary";
  return "unknown";
}

function listingProduct(listing) {
  const key = categoryKeys.includes(listing.category) ? listing.category : "item";
  const category = copy.categories[key];
  const kind = key === "case" ? category
    : WEAPON_CATEGORY_KEYS.includes(key) ? copy.categories.weapon : copy.categories.item;
  const name = String(listing.name || "");
  return {
    id: `listing-${listing.id}`,
    listingId: listing.id,
    source: "listing",
    listingSource: listing.source,
    listed: listing.listed !== false,
    name,
    game: "CS2",
    category,
    categoryKey: key,
    kind,
    description: String(listing.description || ""),
    price: Number.isInteger(listing.price) && listing.price >= 0 ? listing.price : null,
    stock: Number.isInteger(listing.stock) && listing.stock >= 0 ? listing.stock : 0,
    tags: Array.isArray(listing.tags) ? listing.tags.filter((tag) => typeof tag === "string") : [],
    wear: copy.product.notApplicable,
    wearCondition: detectWear(listing.steam?.marketHashName),
    rarityColor: detectRarity(listing.steam?.type || listing.description),
    stattrak: listing.steam?.details?.q === "st" || /stattrak/i.test(`${name} ${listing.steam?.marketHashName || ""}`),
    hasStickers: Boolean(listing.steam?.details?.s?.length),
    hasCharm: Boolean(listing.steam?.details?.k?.length),
    details: listing.steam?.details || null,
    label: category.toUpperCase(),
    art: LISTING_CATEGORY_ART[key] || "",
    accent: "#74c9c0",
    iconUrl: /^https:\/\//.test(listing.imageUrl || "") ? listing.imageUrl : "",
    marketHashName: listing.steam?.marketHashName || "",
    steamType: listing.steam?.type || "",
    createdAt: Number(listing.createdAt) || 0
  };
}
const categoryKeys = ["item", "case", "weapon", "rifle", "sniper", "pistol", "knife", "gloves"];
const categories = [copy.categories.allItems, ...categoryKeys.map((key) => copy.categories[key])];
const SHOP_GAME_FILTERS = { categories: [], wear: [], rarity: [], stattrak: [], stickers: [], charms: [] };
const SHOP_FILTER_KEYS = {
  "shop-type-filter": "categories",
  "shop-tag-filter": "tags",
  "shop-wear-filter": "wear",
  "shop-rarity-filter": "rarity",
  "shop-stattrak-filter": "stattrak",
  "shop-stickers-filter": "stickers",
  "shop-charms-filter": "charms"
};
const state = { ...structuredClone(SHOP_GAME_FILTERS), tags: [], search: "", sort: "featured", cart: new Map(), favorites: new Set() };
const favoriteCounts = new Map();
const favoriteStatusChecks = new Set();
let homeMarketMode = "popular";
const steamConfig = window.ELOSKIN2_STEAM_CONFIG || {};
const $ = (selector) => document.querySelector(selector);
const productGrid = $("#product-grid");
const shopFilters = $("#filter-modal-body");
const filterModal = $("#filter-modal");
let filterDraft = null;
const cartModal = $("#cart-modal");
let toastTimer;

// 商店篩選視窗：每一組選項都直接攤開，改的是草稿，按「確定」才套用
function filterGroupMarkup({ id, label, selected, options, multiple = true, note = "" }) {
  const optionsMarkup = options.map(({ value, label: optionLabel }) => `
    <label class="filter-chip">
      <input type="${multiple ? "checkbox" : "radio"}" name="${id}" value="${escapeHtml(value)}" data-filter-value="${escapeHtml(value)}"${selected.includes(value) ? " checked" : ""}>
      <span>${escapeHtml(optionLabel)}</span>
    </label>`).join("");
  return `
    <fieldset class="filter-group" data-shop-filter="${id}">
      <legend>${escapeHtml(label)}</legend>
      <div class="filter-chips">${optionsMarkup || `<p class="filter-note">${escapeHtml(note)}</p>`}</div>
    </fieldset>`;
}

function availableTags() {
  return [...new Set(products.flatMap((product) => product.tags || []))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
}

function emptyFilters() {
  return { ...structuredClone(SHOP_GAME_FILTERS), tags: [], sort: "featured" };
}

function pickFilters(source) {
  return { ...structuredClone(Object.fromEntries(Object.keys(SHOP_GAME_FILTERS).map((key) => [key, source[key]]))), tags: [...source.tags], sort: source.sort };
}

function activeFilterCount(source) {
  return Object.keys(SHOP_GAME_FILTERS).reduce((sum, key) => sum + source[key].length, 0) + source.tags.length + (source.sort !== "featured" ? 1 : 0);
}

function renderFilterModal() {
  if (!filterDraft) return;
  const draft = filterDraft;
  const sortOptions = [
    { value: "featured", label: copy.shop.sortRecommended },
    { value: "price-ascending", label: copy.shop.sortPriceLow },
    { value: "price-descending", label: copy.shop.sortPriceHigh },
    { value: "stock-descending", label: copy.shop.sortStock },
    { value: "name-ascending", label: copy.shop.sortName }
  ];
  const yesNo = [{ value: "yes", label: copy.trade.has }, { value: "no", label: copy.trade.hasNot }];
  const group = (id, label, key, options, extra = {}) => filterGroupMarkup({ id, label, selected: draft[key], options, ...extra });
  const typeKeys = ["weapon", "rifle", "sniper", "pistol", "knife", "gloves", "case", "item"];
  shopFilters.innerHTML = [
    filterGroupMarkup({ id: "shop-sort-filter", label: copy.shop.sortLabel, selected: [draft.sort], multiple: false, options: sortOptions }),
    group("shop-type-filter", copy.shop.filterType, "categories",
      typeKeys.map((key) => ({ value: copy.categories[key], label: copy.categories[key] }))),
    group("shop-wear-filter", copy.trade.wear, "wear", [
      { value: "factory-new", label: copy.trade.wearFactoryNew },
      { value: "minimal-wear", label: copy.trade.wearMinimal },
      { value: "field-tested", label: copy.trade.wearFieldTested },
      { value: "well-worn", label: copy.trade.wearWellWorn },
      { value: "battle-scarred", label: copy.trade.wearBattleScarred }
    ]),
    group("shop-rarity-filter", copy.trade.rarity, "rarity", [
      { value: "consumer", label: copy.trade.rarityConsumer },
      { value: "industrial", label: copy.trade.rarityIndustrial },
      { value: "mil-spec", label: copy.trade.rarityMilSpec },
      { value: "restricted", label: copy.trade.rarityRestricted },
      { value: "classified", label: copy.trade.rarityClassified },
      { value: "covert", label: copy.trade.rarityCovert },
      { value: "extraordinary", label: copy.trade.rarityExtraordinary }
    ]),
    group("shop-stattrak-filter", copy.trade.stattrak, "stattrak", yesNo),
    group("shop-stickers-filter", copy.trade.stickers, "stickers", yesNo),
    group("shop-charms-filter", copy.trade.charms, "charms", yesNo),
    group("shop-tag-filter", copy.shop.filterTags, "tags", availableTags().map((tag) => ({ value: tag, label: tag })), { note: copy.shop.noTags })
  ].join("");
}

// 篩選按鈕上的數字＝目前套用了幾個條件
function renderFilters() {
  state.tags = state.tags.filter((tag) => availableTags().includes(tag));
  const count = activeFilterCount(state);
  const badge = $("#shop-filter-count");
  badge.textContent = String(count);
  badge.hidden = count === 0;
  $("#shop-filter-open").classList.toggle("has-filters", count > 0);
  renderFilterModal();
}

function openFilterModal() {
  filterDraft = pickFilters(state);
  renderFilterModal();
  filterModal.hidden = false;
  document.body.classList.add("filter-modal-open");
  window.setTimeout(() => $("#filter-modal-apply").focus({ preventScroll: true }), 50);
}

function closeFilterModal() {
  if (filterModal.hidden) return;
  filterModal.hidden = true;
  filterDraft = null;
  document.body.classList.remove("filter-modal-open");
  $("#shop-filter-open").focus({ preventScroll: true });
}

function matchesGameFilters(filterState, product) {
  if (filterState.wear.length && !filterState.wear.includes(product.wearCondition)) return false;
  if (filterState.rarity.length && !filterState.rarity.includes(product.rarityColor)) return false;
  if (filterState.stattrak.length && !filterState.stattrak.includes(product.stattrak ? "yes" : "no")) return false;
  if (filterState.stickers.length && !filterState.stickers.includes(product.hasStickers ? "yes" : "no")) return false;
  if (filterState.charms.length && !filterState.charms.includes(product.hasCharm ? "yes" : "no")) return false;
  return true;
}

function visibleProducts(filterState = state) {
  const term = filterState.search.trim().toLocaleLowerCase("zh-Hant");
  const visible = products.filter((product) => {
    if (!isProductPublished(product)) return false;
    const matchesCategory = !filterState.categories.length || filterState.categories.some((category) => product.category === category || product.kind === category);
    const matchesSearch = !term || [product.name, product.game, product.category, product.description, product.wear, ...(product.tags || [])].some((value) => value.toLocaleLowerCase("zh-Hant").includes(term));
    if (!matchesCategory || !matchesSearch) return false;
    if (filterState.tags.length && !filterState.tags.some((tag) => (product.tags || []).includes(tag))) return false;
    return matchesGameFilters(filterState, product);
  });
  const sorters = {
    featured: (a, b) => products.indexOf(a) - products.indexOf(b),
    "price-ascending": (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity),
    "price-descending": (a, b) => (b.price ?? -Infinity) - (a.price ?? -Infinity),
    "stock-descending": (a, b) => b.stock - a.stock,
    "name-ascending": (a, b) => a.name.localeCompare(b.name, "zh-Hant")
  };
  const sorter = sorters[filterState.sort] || sorters.featured;
  return visible.sort(sorter);
}

function renderProducts() {
  const visible = visibleProducts();
  visible.forEach(checkFavoriteStatus);
  productGrid.innerHTML = visible.map((product) => productCardMarkup(product)).join("");
  $("#product-total").textContent = visible.length;
  $("#empty-state").hidden = visible.length > 0 || !catalogLoaded;
  productGrid.hidden = visible.length === 0;
}

function renderHomeCategories() {
  const categoryArt = copy.categories.art;
  $("#home-categories").innerHTML = categories.slice(1).map((category, index) => {
    const categoryKey = categoryKeys[index];
    const gameLabel = categoryKey === "item" ? copy.games.cs2 : copy.games.collection;
    return `
      <button class="category-tile" type="button" data-home-category="${escapeHtml(category)}">
        <span class="category-symbol">${escapeHtml(categoryArt[categoryKey] || "")}</span>
        <span><strong>${escapeHtml(category)}</strong><small>${escapeHtml(gameLabel)}</small></span>
        <span class="category-arrow" aria-hidden="true"><img src="assets/icon_new/arrow_forward_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png" alt=""></span>
      </button>`;
  }).join("");
}

function productArtwork(product) {
  const silhouette = {
    rifle: `
      <path d="M44 81h54l22-12h123l27 8h102v11H274l-18 10h-77l-16 27h-22l8-29h-30l-21-8H44z" fill="#56636d"/>
      <path d="M53 80h39v18H53l-13-8z" fill="#313c45"/>
      <path d="M120 73h116v18H120z" fill="${product.accent}"/>
      <path d="M237 76h137v9H237z" fill="#8e9ba2"/>
      <path d="M184 97h31l-7 40h-17z" fill="#39454d"/>
      <path d="M155 66h47V58h10v8h25v5h-82z" fill="#7e8a91"/>
      <path d="M131 76h87M246 80h99M79 87h17M190 105v25" fill="none" stroke="#c0c8cc" stroke-opacity=".55" stroke-width="2"/>
      <path d="M130 77h63" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2"/>`,
    sniper: `
      <path d="M26 82h75l15-11h143l18 8h112v10H270l-15 11h-64l-15 25h-19l7-28h-35l-20-8H26z" fill="#65747d"/>
      <path d="M117 74h135v17H117z" fill="${product.accent}"/>
      <path d="M256 78h132v7H256z" fill="#aeb9bf"/>
      <path d="M173 62h71v8h-71zM190 53h36v9h-36z" fill="#77858d"/>
      <path d="M198 98h31l-7 39h-17zM65 81h32v15H65z" fill="#39464f"/>
      <path d="M131 78h82M274 81h88M194 58h27" fill="none" stroke="#eff5f7" stroke-opacity=".6" stroke-width="2"/>`,
    pistol: `
      <path d="M92 68h181l18 10h34v10h-61l-8 14h-40l-7 31h-22l4-34h-39l-18-15H92z" fill="#66747d"/>
      <path d="M105 70h134v12H105z" fill="${product.accent}"/>
      <path d="M272 77h55v8h-55zM181 101h36l-7 27h-18z" fill="#39464f"/>
      <path d="M122 73h85M250 80h54M193 106v15" fill="none" stroke="#f1f5f6" stroke-opacity=".55" stroke-width="2"/>
      <circle cx="253" cy="75" r="3" fill="#c5d0d4"/>`,
    knife: `
      <path d="M56 115 249 50q47-17 91-3-34 15-71 38L116 143z" fill="${product.accent}"/>
      <path d="m56 115 60 28 28-22-43-19z" fill="#53616b"/>
      <path d="m144 116 17 8 12-7-18-12zM178 102l18 8 11-7-18-12z" fill="#aab4ba" fill-opacity=".8"/>
      <path d="m74 113 40 18M253 53q36-13 70-8" fill="none" stroke="#eef4f6" stroke-opacity=".7" stroke-width="3"/>
      <circle cx="128" cy="126" r="4" fill="#1b242b"/>`,
    gloves: `
      <path d="M113 132q-17-8-20-28l-9-37q-2-11 7-13 8-1 11 10l8 20-7-40q-1-11 8-12 9 0 11 11l7 39-1-49q0-11 9-11t10 12l2 49 4-39q1-10 10-9 9 1 8 12l-5 47q-2 26-20 39z" fill="#43555e"/>
      <path d="M277 132q-17-8-20-28l-9-37q-2-11 7-13 8-1 11 10l8 20-7-40q-1-11 8-12 9 0 11 11l7 39-1-49q0-11 9-11t10 12l2 49 4-39q1-10 10-9 9 1 8 12l-5 47q-2 26-20 39z" fill="${product.accent}"/>
      <path d="m107 83 54-7m-48 19 51-8m111-4 53-7m-48 19 51-8" fill="none" stroke="#d3dcdf" stroke-opacity=".7" stroke-width="4"/>
      <path d="M119 121q17 12 36 2m124-2q17 12 36 2" fill="none" stroke="#10171b" stroke-opacity=".8" stroke-width="4"/>`,
    case: `
      <path d="m112 51 99-24 99 24-99 27z" fill="${product.accent}"/>
      <path d="m112 51v82l99 30V78z" fill="#52616d"/>
      <path d="m211 78 99-27v82l-99 30z" fill="#34434e"/>
      <path d="m146 61 65-16 65 16-65 18z" fill="#1d2a32" fill-opacity=".8"/>
      <path d="M197 69h28v30h-28zM188 107h46v8h-46z" fill="#d4e1e5"/>
      <path d="m127 60 72 22v62m98-78-75 23v62" fill="none" stroke="#d2dfe4" stroke-opacity=".5" stroke-width="3"/>`
  }[product.art];
  if (!silhouette) return `<span class="product-art-placeholder" aria-hidden="true">${escapeHtml(copy.games.cs2)}</span>`;
  return `<svg class="product-art" viewBox="0 0 420 180" role="img" aria-label="${escapeHtml(t("product.artAlt", { name: product.name }))}" focusable="false">${silhouette}</svg>`;
}

function productCardMarkup(product) {
  const favoriteKey = productFavoriteKey(product);
  const favorite = state.favorites.has(favoriteKey);
  const favoriteCount = favoriteCounts.get(favoriteDocumentId(product)) || 0;
  const safeName = escapeHtml(product.name);
  const favoriteIcon = favorite
    ? "heart_minus_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png"
    : "heart_plus_256dp_E3E3E3_FILL0_wght400_GRAD0_opsz48.png";
  const priced = Number.isFinite(product.price) && product.price > 0;
  const isDemo = product.source === "demo";
  const artwork = product.iconUrl
    ? `<img class="product-art steam-product-art" src="${escapeHtml(product.iconUrl)}" alt="${safeName}" loading="lazy">`
    : productArtwork(product);
  const stockLabel = product.source === "steam" || product.wear === copy.product.notApplicable
    ? escapeHtml(t("product.stock", { amount: product.stock }))
    : escapeHtml(t("product.float", { wear: product.wear }));
  const favoriteLabel = favorite ? t("product.favoriteRemove") : t("product.favoriteAdd");
  const addLabel = isDemo
    ? t("product.demoUnavailable")
    : priced && product.stock > 0
    ? t("product.addToCart", { name: product.name })
    : !priced ? t("product.unpriced", { name: product.name }) : t("product.outOfStock", { name: product.name });
  const canAct = !isDemo && priced && product.stock > 0;
  const primaryLabel = isDemo ? t("product.demoUnavailable")
    : !priced ? t("cardActions.noPrice")
    : product.stock === 0 ? t("cardActions.soldOut")
    : t("cardActions.addCart");
  const primaryData = `data-add="${escapeHtml(product.id)}" aria-label="${escapeHtml(addLabel)}"`;
  return `
    <article class="product-card has-card-actions" data-card>
      <div class="product-visual art-${product.art}">
        <button class="favorite-button${favorite ? " is-favorite" : ""}" type="button" data-favorite="${escapeHtml(product.id)}" aria-label="${escapeHtml(favoriteLabel)}：${safeName}" aria-pressed="${favorite}">
          <img src="assets/icon_new/${favoriteIcon}" alt="" aria-hidden="true">
        </button>
        ${artwork}
      </div>
      <div class="product-info">
        <h3 title="${safeName}">${safeName}</h3>
        <div class="product-bottom">
          <div class="product-price">${priced ? `<span class="currency-symbol">${escapeHtml(t("product.currency"))}</span>${product.price.toLocaleString()}` : `<span class="unpriced-label">${escapeHtml(t("product.noPrice"))}</span>`}</div>
        </div>
      </div>
      <div class="card-actions">
        <button class="card-action is-primary" type="button" ${primaryData}${canAct ? "" : " disabled"}>${escapeHtml(primaryLabel)}</button>
        <button class="card-action" type="button" data-product-detail="${escapeHtml(product.id)}" aria-label="${escapeHtml(t("itemModal.openAria", { name: product.name }))}">${escapeHtml(t("cardActions.details"))}</button>
      </div>
    </article>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function productFavoriteKey(product) {
  return product.id;
}

function favoriteDocumentId(product) {
  return encodeURIComponent(productFavoriteKey(product));
}

function renderHomeProducts() {
  const uniqueProducts = [...new Map(products
    .filter(isProductPublished)
    .map((product) => [productFavoriteKey(product), product])).values()];
  const comparePrice = (a, b, direction) => {
    const aPriced = Number.isFinite(a.price);
    const bPriced = Number.isFinite(b.price);
    if (aPriced !== bPriced) return aPriced ? -1 : 1;
    return aPriced ? direction * (a.price - b.price) : 0;
  };
  const sorters = {
    popular: (a, b) => (favoriteCounts.get(favoriteDocumentId(b)) || 0) - (favoriteCounts.get(favoriteDocumentId(a)) || 0),
    expensive: (a, b) => comparePrice(a, b, -1),
    cheap: (a, b) => comparePrice(a, b, 1)
  };
  const sorter = sorters[homeMarketMode] || sorters.popular;
  const featured = uniqueProducts.sort((a, b) => sorter(a, b) || a.name.localeCompare(b.name, "zh-Hant")).slice(0, 5);
  $("#featured-grid").innerHTML = featured.map((product) => productCardMarkup(product)).join("");
  $("#featured-grid").hidden = featured.length === 0;
  featured.forEach(checkFavoriteStatus);
}

function checkFavoriteStatus(product) {
  if (typeof window.eloGetProductFavorite !== "function") return;
  const uid = window.eloAuthUser?.uid;
  if (!uid) return;
  const key = productFavoriteKey(product);
  if (favoriteStatusChecks.has(key)) return;
  favoriteStatusChecks.add(key);
  window.eloGetProductFavorite(product).then((isFavorite) => {
    // 查詢途中換了帳號就不算數
    if (window.eloAuthUser?.uid !== uid) return;
    const changed = isFavorite !== state.favorites.has(key);
    if (isFavorite) state.favorites.add(key);
    else state.favorites.delete(key);
    if (!changed) return;
    renderProducts();
    renderHomeProducts();
    renderProfileFavorites();
  }).catch(() => favoriteStatusChecks.delete(key));
}

// 登入、登出或換帳號時，收藏狀態重新從這個帳號讀
let favoriteOwner = null;
function resetFavoritesForUser() {
  const uid = window.eloAuthUser?.uid || null;
  if (uid === favoriteOwner) return;
  favoriteOwner = uid;
  state.favorites.clear();
  favoriteStatusChecks.clear();
  if (uid) products.forEach(checkFavoriteStatus);
}

const PREVIEW_COUNT = 5;

function renderProfileFavorites() {
  if (!window.eloAuthUser || ($("#page-profile").hidden && $("#page-favorites").hidden)) return;
  products.forEach(checkFavoriteStatus);
  const favorites = products.filter((product) => state.favorites.has(productFavoriteKey(product)));
  $("#profile-favorites-grid").innerHTML = favorites.map((product) => productCardMarkup(product)).join("");
  $("#profile-favorites-grid").hidden = favorites.length === 0;
  $("#profile-favorites-count").textContent = favorites.length;
  $("#profile-favorites-empty").hidden = favorites.length > 0;
  // 個人頁只放前 5 個
  $("#preview-favorites-grid").innerHTML = favorites.slice(0, PREVIEW_COUNT).map((product) => productCardMarkup(product)).join("");
  $("#preview-favorites-grid").hidden = favorites.length === 0;
  $("#preview-favorites-count").textContent = favorites.length;
  $("#preview-favorites-empty").hidden = favorites.length > 0;
}

function renderCart() {
  const entries = [...state.cart.entries()];
  const count = entries.reduce((sum, [, quantity]) => sum + quantity, 0);
  const total = entries.reduce((sum, [id, quantity]) => {
    const product = products.find((item) => item.id === id);
    return sum + (product ? product.price * quantity : 0);
  }, 0);
  $("#cart-count").textContent = count;
  $("#cart-count").hidden = count === 0;
  $("#cart-total").textContent = total.toLocaleString();
  $("#cart-items").innerHTML = entries.map(([id, quantity]) => {
    const product = products.find((item) => item.id === id);
    return `<div class="cart-row">
      <div class="cart-row-visual has-thumb">${product.iconUrl ? `<img src="${escapeHtml(product.iconUrl)}" alt="" loading="lazy">` : productArtwork(product)}</div>
      <div class="cart-row-info"><strong>${escapeHtml(product.name)}</strong><span>${escapeHtml(copy.games.cs2)}${product.wear === copy.product.notApplicable ? "" : ` · ${escapeHtml(product.wear)}`}</span></div>
      <strong class="cart-row-price">${product.price.toLocaleString()} ${escapeHtml(t("product.currency"))}</strong>
      <div class="quantity-control">
        <button type="button" data-quantity="${id}" data-change="-1" aria-label="${escapeHtml(t("cart.remove", { name: product.name }))}">-</button>
        <span>${quantity}</span>
        <button type="button" data-quantity="${id}" data-change="1" aria-label="${escapeHtml(t("cart.increase", { name: product.name }))}" ${quantity >= product.stock ? "disabled" : ""}>+</button>
      </div>
    </div>`;
  }).join("");
  $("#cart-empty").hidden = count > 0;
  $("#cart-items").hidden = count === 0;
  $("#checkout").disabled = count === 0;
}

function setCatalog(nextProducts) {
  products.splice(0, products.length, ...nextProducts);
  catalogLoaded = true;
  renderFilters();
  renderAllProductViews();
  window.dispatchEvent(new Event("catalogproductschange"));
}

window.addEventListener("listingschange", (event) => {
  const { listings, error } = event.detail || {};
  if (error) {
    console.warn("Listings unavailable, showing demo products:", error);
    setCatalog(demoProducts);
    return;
  }
  setCatalog((listings || [])
    .filter((listing) => !listing.game || listing.game === "CS2")
    .map(listingProduct)
    .filter((product) => product.name)
    .sort((a, b) => b.createdAt - a.createdAt));
});

function renderAllProductViews() {
  for (const [id, quantity] of state.cart) {
    const product = products.find((item) => item.id === id);
    if (!product || !Number.isFinite(product.price) || product.stock < quantity) state.cart.delete(id);
  }
  renderProducts();
  renderHomeProducts();
  renderCart();
  renderProfileFavorites();
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 2400);
}

function updateNavIndicator() {
  const nav = document.querySelector(".main-nav");
  const activeLink = nav?.querySelector(".nav-link.active");
  const indicator = nav?.querySelector(".nav-active-indicator");
  if (!activeLink || !indicator) return;
  indicator.style.width = `${activeLink.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeLink.offsetLeft}px)`;
}

function updateMarketIndicator() {
  const tabs = document.querySelector(".market-tabs");
  const activeTab = tabs?.querySelector(".market-tab.active");
  if (!tabs || !activeTab) return;
  tabs.style.setProperty("--active-tab-left", `${activeTab.offsetLeft}px`);
  tabs.style.setProperty("--active-tab-width", `${activeTab.offsetWidth}px`);
}

function navigateTo(page, shouldScroll = true) {
  const validPages = ["home", "shop", "rules", "plan", "apply", "profile", "settings", "library", "orders", "favorites", "wallet", "bills", ...(window.eloIsAdmin ? ["admin"] : [])];
  // 帶參數的網址（例如 #page?x=1）只看問號前面
  const name = String(page || "").split("?")[0];
  // v2.7：通知改成彈出視窗。舊的 #notifications 網址會留在原本那頁，直接打開通知視窗
  if (name === "notifications") {
    const current = document.querySelector("[data-page-view]:not([hidden])")?.dataset.pageView || "home";
    history.replaceState(null, "", `#${current}`);
    navigateTo(current, false);
    window.eloPendingNotifications = true;
    window.dispatchEvent(new CustomEvent("eloopennotifications"));
    return;
  }
  let destination = validPages.includes(name) ? name : "home";
  // v2.6：不是租戶（或還沒登入、還在讀）打開租借的三頁，一律改看「申請租借」頁；是租戶就不用看申請頁
  const rentalPages = ["rules", "bills", "plan"];
  const tenant = window.eloBills?.isTenant?.();
  if (rentalPages.includes(destination) && tenant !== true) destination = "apply";
  else if (destination === "apply" && tenant === true) destination = "rules";
  document.querySelectorAll("[data-page-view]").forEach((view) => {
    const active = view.dataset.pageView === destination;
    view.hidden = !active;
    view.classList.toggle("active", active);
  });
  // 導覽列的「租借」包含規則、帳單、方案三頁（data-page-group），上面的分頁列只在這三頁出現
  $("#rental-tabs").hidden = !rentalPages.includes(destination);
  document.querySelectorAll("[data-page-link]").forEach((link) => {
    const group = (link.dataset.pageGroup || link.dataset.pageLink).split(" ");
    const active = group.includes(destination);
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  updateNavIndicator();
  if (destination === "profile" || destination === "favorites") renderProfileFavorites();
  if (destination === "profile" || destination === "library") renderLibrary();
  window.dispatchEvent(new CustomEvent("elopagechange", { detail: { page: destination } }));
  if (shouldScroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

function navigateHomeAnchor(anchor) {
  if (!document.getElementById(anchor)) return;
  history.pushState(null, "", `#${anchor}`);
  navigateTo("home", false);
  document.getElementById(anchor).scrollIntoView({ behavior: "instant", block: "start" });
}

function showHomeAnchor(anchor) {
  if (!document.getElementById(anchor)) return;
  navigateTo("home", false);
  document.getElementById(anchor).scrollIntoView({ behavior: "instant", block: "start" });
}

document.querySelectorAll("[data-page-link]").forEach((link) => {
  link.addEventListener("click", () => navigateTo(link.dataset.pageLink));
});
document.querySelectorAll("[data-home-anchor]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    navigateHomeAnchor(link.dataset.homeAnchor || link.getAttribute("href").slice(1));
  });
});
document.querySelectorAll("[data-page]").forEach((button) => {
  button.addEventListener("click", () => {
    history.pushState(null, "", "#profile");
    navigateTo(button.dataset.page);
  });
});
// v2.6：登入、登出、變成租戶時，正在看租借頁或申請頁的話重新決定要顯示哪一頁
window.addEventListener("elorentalstatus", () => {
  const active = document.querySelector("[data-page-view]:not([hidden])")?.dataset.pageView || "";
  if (!["rules", "bills", "plan", "apply"].includes(active)) return;
  const wanted = location.hash.slice(1).split("?")[0];
  navigateTo(["rules", "bills", "plan", "apply"].includes(wanted) ? wanted : active, false);
});
window.addEventListener("hashchange", () => {
  const destination = location.hash.slice(1);
  if (["guide", "safety", "marketplace"].includes(destination)) showHomeAnchor(destination);
  else navigateTo(destination);
});
window.addEventListener("eloauthchange", (event) => {
  resetFavoritesForUser();
  renderProfileFavorites();
  document.body.classList.toggle("is-signed-in", Boolean(event.detail?.user));
  const isAdmin = Boolean(event.detail?.isAdmin);
  $("#admin-nav-link").hidden = !isAdmin;
  const onAdminPage = !$("#page-admin").hidden;
  if (location.hash === "#admin" && isAdmin && !onAdminPage) navigateTo("admin", false);
  else if (onAdminPage && !isAdmin) navigateTo("home", false);
  else updateNavIndicator();
});
window.addEventListener("resize", () => {
  updateNavIndicator();
  updateMarketIndicator();
});

$("#shop-filter-open").addEventListener("click", openFilterModal);
$("#filter-modal-close").addEventListener("click", closeFilterModal);
filterModal.addEventListener("click", (event) => {
  if (event.target === filterModal) closeFilterModal();
});
$("#filter-modal-reset").addEventListener("click", () => {
  filterDraft = emptyFilters();
  renderFilterModal();
});
$("#filter-modal-apply").addEventListener("click", () => {
  Object.assign(state, pickFilters(filterDraft));
  closeFilterModal();
  renderFilters();
  renderProducts();
  productGrid.classList.remove("is-entering");
  void productGrid.offsetWidth;
  productGrid.classList.add("is-entering");
  window.setTimeout(() => productGrid.classList.remove("is-entering"), 700);
});

shopFilters.addEventListener("change", (event) => {
  const input = event.target.closest("[data-filter-value]");
  if (!input || !filterDraft) return;
  const filterId = input.closest("[data-shop-filter]").dataset.shopFilter;
  const value = input.value;
  if (filterId === "shop-sort-filter") {
    filterDraft.sort = value;
    return;
  }
  const key = SHOP_FILTER_KEYS[filterId];
  if (!key) return;
  filterDraft[key] = input.checked ? [...new Set([...filterDraft[key], value])] : filterDraft[key].filter((item) => item !== value);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !filterModal.hidden) closeFilterModal();
});

$("#search").addEventListener("input", (event) => {
  state.search = event.target.value;
  renderProducts();
});

$("#home-search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  state.search = $("#home-search").value;
  $("#search").value = state.search;
  history.pushState(null, "", "#shop");
  navigateTo("shop");
  renderProducts();
});

$("#home-categories").addEventListener("click", (event) => {
  const button = event.target.closest("[data-home-category]");
  if (!button) return;
  const category = button.dataset.homeCategory;
  state.categories = [category];
  renderFilters();
  history.pushState(null, "", "#shop");
  navigateTo("shop");
  renderProducts();
});


document.querySelectorAll("[data-market-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    homeMarketMode = button.dataset.marketMode;
    document.querySelectorAll("[data-market-mode]").forEach((tab) => {
      const active = tab === button;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-pressed", String(active));
    });
    updateMarketIndicator();
    renderHomeProducts();
  });
});

// ---------- Steam 庫存（只由網站小助理讀取，結果存在雲端 userInventories） ----------

const STEAM_ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";
const ownInventory = { steamId: "", items: [], savedAt: 0 };
const INVENTORY_STALE_MS = 24 * 60 * 60 * 1000;
let inventoryNotice = null;
let inventoryLoadedFor = "";
let inventoryReadyFor = ""; // 雲端讀過之後才知道是不是真的沒有庫存
let stopOwnInventory = null;

function tradeUrlSteamId() {
  try {
    const partner = new URL(window.eloUserProfile?.tradeUrl || "").searchParams.get("partner") || "";
    return /^\d{1,10}$/.test(partner) ? (76561197960265728n + BigInt(partner)).toString() : "";
  } catch {
    return "";
  }
}

// v2.8.1：租戶只讀管理員指派的租借帳號（還在讀租借資料就先不讀）；不是租戶才用自己的交易連結
// v2.5：沒填交易連結時，用登入或綁定的 Steam 帳號讀庫存
function inventorySteamId() {
  const uid = window.eloAuthUser?.uid || "";
  const rental = window.eloBills?.rentalAccount ? window.eloBills.rentalAccount() : { tenant: false };
  if (!rental) return "";
  if (rental.tenant) return rental.steamId;
  if (tradeUrlSteamId()) return tradeUrlSteamId();
  if (uid.startsWith("steam:")) return uid.slice("steam:".length);
  return /^\d{17}$/.test(window.eloLinkedSteamId || "") ? window.eloLinkedSteamId : "";
}

function setInventoryStatus(message, kind = "") {
  $("#inventory-status").textContent = message;
  $("#inventory-status").dataset.kind = kind;
}

function inventoryTime(time) {
  return new Date(time).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function expandInventory(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    assetId: String(row.a || ""),
    amount: 1,
    name: String(row.n || ""),
    marketHashName: String(row.m || ""),
    type: String(row.y || ""),
    iconUrl: row.i ? STEAM_ICON_BASE + row.i : "",
    details: window.eloItemDetails.pick(row),
    cooldownUntil: Number.isFinite(Number(row.c)) ? Number(row.c) : 0
  })).filter((item) => item.assetId && item.marketHashName);
}

// v2.8.2：交易冷卻中（剛交易過來，Steam 7 天內不能再交易）。cooldownUntil = 1 是只知道在冷卻中、不知道到什麼時候
function inCooldown(item) {
  return item.cooldownUntil === 1 || item.cooldownUntil > Date.now();
}

function cooldownLeft(item) {
  if (item.cooldownUntil <= 1) return "";
  const days = Math.ceil((item.cooldownUntil - Date.now()) / 86400000);
  return days <= 1 ? t("inventory.cooldownUnderDay") : t("inventory.cooldownDays", { days });
}

function cooldownBadge(item) {
  if (!inCooldown(item)) return "";
  const left = cooldownLeft(item);
  return `<span class="cooldown-badge">${escapeHtml(left ? t("inventory.cooldownBadgeLeft", { left }) : t("inventory.cooldownBadge"))}</span>`;
}

function cooldownSpec(item) {
  if (!inCooldown(item)) return "";
  if (item.cooldownUntil === 1) return t("inventory.cooldownUnknown");
  const time = new Date(item.cooldownUntil).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  return t("inventory.cooldownUntil", { time, left: cooldownLeft(item) });
}

// 「在遊戲中檢視」：steam:// 連結會打開 CS2 檢視這件物品（要有裝 Steam）
function inspectLinkMarkup(details, name = "", short = false) {
  const link = window.eloItemDetails?.safeInspect(details);
  if (!link) return "";
  return `<a class="inspect-link" href="${escapeHtml(link)}" aria-label="${escapeHtml(t("inspect.aria", { name }))}">${escapeHtml(t(short ? "inspect.short" : "inspect.label"))}</a>`;
}

function itemDetailMarkup(details) {
  const summary = window.eloItemDetails.summary(details);
  const extras = window.eloItemDetails.extras(details);
  if (!summary && !extras.length) return "";
  return `<span class="item-detail${details?.q === "st" ? " is-stattrak" : ""}${details?.q === "sv" ? " is-souvenir" : ""}">${summary ? `<span>${escapeHtml(summary)}</span>` : ""}${extras.map((line) => `<span class="item-detail-extra" title="${escapeHtml(line)}">${escapeHtml(line)}</span>`).join("")}</span>`;
}

// 監聽網站小助理寫回來的庫存；只存在雲端，所以換裝置看到的都一樣
function restoreOwnInventory() {
  const steamId = inventorySteamId();
  const uid = window.eloAuthUser?.uid || "";
  const db = window.eloFirebaseDb;
  const loadKey = `${uid}:${steamId}`;
  if (loadKey === inventoryLoadedFor && (stopOwnInventory || !db)) return;
  stopOwnInventory?.();
  stopOwnInventory = null;
  inventoryLoadedFor = loadKey;
  inventoryNotice = null;
  inventoryReadyFor = "";
  ownInventory.steamId = steamId;
  ownInventory.items = [];
  ownInventory.savedAt = 0;
  try {
    // 舊版存在這台裝置的庫存，用不到了
    if (uid) localStorage.removeItem(`eloskin2.inventory.${uid}`);
  } catch {
    // 清不掉也沒關係
  }
  renderOwnInventory();
  if (!uid || !steamId || !db) return;
  stopOwnInventory = db.collection("userInventories").doc(uid).onSnapshot((snapshot) => {
    const data = snapshot.exists ? snapshot.data() : null;
    const mine = data?.steamId === steamId;
    ownInventory.items = mine ? expandInventory(data.items) : [];
    ownInventory.savedAt = mine ? Number(data.savedAt) || 0 : 0;
    inventoryReadyFor = loadKey;
    renderOwnInventory();
    maybeAutoRequest();
  }, (error) => {
    console.warn("Inventory cloud read failed:", error);
    inventoryReadyFor = loadKey;
    renderOwnInventory();
  });
}

// ---------- 讀取：交給舊手機上的網站小助理（helper/helper.mjs） ----------
// 小助理 offline 時也可以送出請求，請求會排隊，小助理醒來（重開、看門狗叫醒、開機自動啟動）就會先處理

const RELAY_ONLINE_MS = 3 * 60 * 1000;
const AUTO_REFRESH_MS = 6 * 60 * 60 * 1000;
const relayState = { lastSeen: 0, request: null, watchingUid: "", stopRequest: null, stopRelay: null, autoAskedFor: "" };

function relayOnline() {
  return Date.now() - relayState.lastSeen < RELAY_ONLINE_MS;
}

// 頁尾的網站小助理在線狀態：綠點 online、紅點 offline（收到第一次狀態後才顯示）
function renderHelperStatus() {
  const badge = $("#helper-status");
  if (!badge) return;
  const online = relayOnline();
  badge.hidden = false;
  badge.dataset.online = String(online);
  badge.textContent = t(online ? "inventory.relayOnline" : "inventory.relayOffline");
}

function watchRelay() {
  const db = window.eloFirebaseDb;
  if (!db) return;
  if (!relayState.stopRelay) {
    relayState.stopRelay = db.collection("helperStatus").doc("main").onSnapshot((snapshot) => {
      relayState.lastSeen = Number(snapshot.data()?.lastSeen) || 0;
      renderHelperStatus();
      renderInventoryCard();
      maybeAutoRequest();
    }, () => {});
  }
  const uid = window.eloAuthUser?.uid || "";
  if (uid === relayState.watchingUid) return;
  relayState.stopRequest?.();
  relayState.stopRequest = null;
  relayState.watchingUid = uid;
  relayState.request = null;
  if (!uid) return;
  let previousStatus = "";
  relayState.stopRequest = db.collection("inventoryRequests").doc(uid).onSnapshot((snapshot) => {
    relayState.request = snapshot.exists ? snapshot.data() : null;
    const status = relayState.request?.status || "";
    if (status === "done" && previousStatus && previousStatus !== "done") {
      inventoryNotice = { message: t("inventory.autoDone", { count: Number(relayState.request.count) || 0 }), kind: "success" };
    } else if (status === "error" && previousStatus && previousStatus !== "error") {
      inventoryNotice = { message: t("inventory.autoError", { message: relayState.request.message || "" }), kind: "error" };
    }
    previousStatus = status || "none";
    renderInventoryCard();
  }, () => {});
}

async function requestAutoInventory() {
  const db = window.eloFirebaseDb;
  const uid = window.eloAuthUser?.uid;
  if (!db || !uid || !ownInventory.steamId) return;
  try {
    await db.collection("inventoryRequests").doc(uid).set({
      steamId: ownInventory.steamId,
      status: "pending",
      message: "",
      requestedAt: Date.now()
    }, { merge: true });
    inventoryNotice = null;
  } catch (error) {
    inventoryNotice = { message: t("inventory.autoFailed", { message: error.message }), kind: "error" };
  }
  renderInventoryCard();
}

// 庫存超過 6 小時沒更新，就自動請小助理重讀（每次打開網站最多一次；小助理 offline 就先排隊）
function maybeAutoRequest() {
  const uid = window.eloAuthUser?.uid || "";
  const key = `${uid}:${ownInventory.steamId}`;
  if (!uid || !ownInventory.steamId || ownInventory.steamId !== inventorySteamId() || inventoryReadyFor !== key || relayState.autoAskedFor === key) return;
  // v2.5：從來沒讀過（第一次註冊）就直接排隊讀取，不用問、也不用等小助理 online
  if (!relayState.lastSeen && ownInventory.savedAt) return; // 還沒收到小助理狀態
  const busy = ["pending", "working"].includes(relayState.request?.status);
  if (busy || Date.now() - ownInventory.savedAt < AUTO_REFRESH_MS) return;
  relayState.autoAskedFor = key;
  requestAutoInventory();
}

$("#inventory-auto-run").addEventListener("click", requestAutoInventory);

function renderInventoryCard() {
  const signedIn = Boolean(window.eloAuthUser);
  const card = $("#inventory-card");
  card.hidden = !signedIn;
  if (!signedIn) return;
  const steamId = ownInventory.steamId;
  const hasItems = ownInventory.items.length > 0;
  const online = relayOnline();
  const requestStatus = relayState.request?.status || "";
  const busy = requestStatus === "pending" || requestStatus === "working";
  $("#inventory-auto").hidden = !steamId;
  const badge = $("#relay-badge");
  badge.textContent = t(online ? "inventory.relayOnline" : "inventory.relayOffline");
  badge.dataset.online = String(online);
  $("#inventory-auto-text").textContent = requestStatus === "working" ? t("inventory.autoWorking")
    : requestStatus === "pending" ? t(online ? "inventory.autoPending" : "inventory.autoQueued")
    : t(online ? "inventory.autoReady" : "inventory.autoOffline");
  const runButton = $("#inventory-auto-run");
  runButton.disabled = busy;
  runButton.textContent = t(!busy ? "inventory.autoRun" : requestStatus === "pending" && !online ? "inventory.autoWaiting" : "inventory.autoRunning");
  $("#inventory-count").textContent = hasItems ? t("inventory.countLabel", { count: ownInventory.items.length }) : "";
  if (inventoryNotice) setInventoryStatus(inventoryNotice.message, inventoryNotice.kind);
  else if (!steamId) setInventoryStatus(t(window.eloBills?.rentalAccount?.() === null ? "inventory.rentalLoading" : "inventory.needTradeUrl"));
  else if (!hasItems) setInventoryStatus(t("inventory.none"));
  else {
    const old = Date.now() - ownInventory.savedAt > INVENTORY_STALE_MS;
    setInventoryStatus(old ? t("inventory.stale", { time: inventoryTime(ownInventory.savedAt) }) : t("inventory.loaded", { count: ownInventory.items.length, time: inventoryTime(ownInventory.savedAt) }), old ? "" : "success");
  }
}

function renderOwnInventory() {
  renderInventoryCard();
  renderLibrary();
  // v2.8 鎖定物品（locks.js）要知道物品欄換了
  window.dispatchEvent(new Event("eloinventorychange"));
}
window.eloOwnInventory = () => ownInventory;
window.addEventListener("elolockschange", () => {
  if (window.eloAuthUser) renderLibrary();
});

// ---------- 個人頁：我的物品庫 ----------

function renderLibrary() {
  if (!window.eloAuthUser) return;
  const items = ownInventory.items;
  $("#library-count").textContent = String(items.length);
  $("#library-total").textContent = items.length ? t("library.total", { count: items.length }) : "";
  const term = $("#library-search").value.trim().toLocaleLowerCase("zh-Hant");
  const searchText = (item) => [item.name, item.type, item.marketHashName, window.eloItemDetails.summary(item.details), ...window.eloItemDetails.extras(item.details)].join(" ").toLocaleLowerCase("zh-Hant");
  const visible = items.filter((item) => !term || searchText(item).includes(term));
  const sort = $("#library-sort").value;
  const floatOf = (item) => (Number.isFinite(item.details?.f) ? item.details.f : 2);
  visible.sort((a, b) => {
    if (sort === "float-asc") return floatOf(a) - floatOf(b);
    return a.name.localeCompare(b.name, "zh-Hant");
  });
  const empty = $("#library-empty");
  empty.hidden = visible.length > 0;
  empty.textContent = items.length ? t("library.noMatch") : t("library.empty");
  $("#library-grid").innerHTML = visible.map(libraryCardMarkup).join("");

  // 個人頁的預覽：依名稱排的前 5 件
  const top = [...items].sort((a, b) => a.name.localeCompare(b.name, "zh-Hant")).slice(0, PREVIEW_COUNT);
  $("#preview-library-count").textContent = String(items.length);
  $("#preview-library-total").textContent = $("#library-total").textContent;
  $("#preview-library-grid").innerHTML = top.map(libraryCardMarkup).join("");
  $("#preview-library-empty").hidden = items.length > 0;
  $("#preview-library-empty").textContent = t("library.empty");
  renderProfileStatus();
}

function libraryCardMarkup(item) {
  const color = /^[0-9a-f]{6}$/.test(item.details?.rc || "") ? item.details.rc : "";
  return `<button class="library-item" type="button" data-library-open="${escapeHtml(item.assetId)}" aria-label="${escapeHtml(t("itemModal.openAria", { name: item.name }))}"${color ? ` style="--rarity:#${color}"` : ""}>
      <span class="library-art">${item.iconUrl ? `<img src="${escapeHtml(item.iconUrl)}" alt="" loading="lazy">` : ""}</span>
      <strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
      ${cooldownBadge(item)}
      ${window.eloLocks?.badgeMarkup(item.assetId) || ""}
    </button>`;
}

// 個人頁的「帳號設定」摘要
function renderProfileStatus() {
  if (!window.eloAuthUser) return;
  const setStatus = (id, done, label) => {
    const element = $(id);
    element.textContent = label;
    element.dataset.done = String(done);
  };
  // v2.8.1：租戶用管理員設定的租借帳號交易連結，設定頁就不顯示自己的交易連結欄位
  const rental = window.eloBills?.rentalAccount?.();
  $("#profile-edit-trade-url").closest("label").hidden = Boolean(rental?.tenant);
  if (rental?.tenant) setStatus("#status-trade-url", Boolean(rental.tradeUrl), t(rental.tradeUrl ? "profile.statusRentalTradeUrl" : "profile.statusRentalTradeUrlMissing"));
  else setStatus("#status-trade-url", Boolean(window.eloUserProfile?.tradeUrl), t(window.eloUserProfile?.tradeUrl ? "profile.statusDone" : "profile.statusMissing"));
  const count = ownInventory.items.length;
  setStatus("#status-inventory", count > 0, count
    ? t("profile.statusInventoryLoaded", { count, time: inventoryTime(ownInventory.savedAt) })
    : t("profile.statusInventoryNone"));
}

// 子頁面（設定、物品庫、訂單、收藏）：沒登入時顯示登入提示
function updateSubpageAuth() {
  const signedIn = Boolean(window.eloAuthUser);
  document.querySelectorAll("[data-auth-guest]").forEach((element) => { element.hidden = signedIn; });
  document.querySelectorAll("[data-auth-member]").forEach((element) => { element.hidden = !signedIn; });
}

document.querySelectorAll("[data-open-login]").forEach((button) => {
  button.addEventListener("click", () => $("#profile-login").click());
});
window.addEventListener("eloauthchange", updateSubpageAuth);
window.addEventListener("eloprofilechange", renderProfileStatus);
updateSubpageAuth();

$("#library-search").addEventListener("input", renderLibrary);
$("#library-sort").addEventListener("change", renderLibrary);

window.addEventListener("eloauthchange", restoreOwnInventory);
window.addEventListener("elofirebaseready", restoreOwnInventory);
window.addEventListener("eloauthchange", watchRelay);
window.addEventListener("elofirebaseready", watchRelay);
window.addEventListener("eloprofilechange", restoreOwnInventory);
window.addEventListener("elomyrentalchange", () => {
  restoreOwnInventory();
  renderProfileStatus();
});
// 小助理超過 3 分鐘沒回報就算離線，定時重畫在線狀態
window.setInterval(() => {
  renderInventoryCard();
  if (!$("#helper-status").hidden) renderHelperStatus();
}, 30 * 1000);

$("#home-more-products").addEventListener("click", () => {
  $("#search").value = "";
  state.search = "";
  history.pushState(null, "", "#shop");
  navigateTo("shop");
  renderProducts();
});

document.addEventListener("click", (event) => {
  const favorite = event.target.closest("[data-favorite]");
  if (favorite) {
    const product = products.find((item) => item.id === favorite.dataset.favorite);
    if (!product) return;
    if (!window.eloAuthUser) {
      showToast(t("messages.favoriteLogin"));
      $("#profile-login").click();
      return;
    }
    const key = productFavoriteKey(product);
    const shouldFavorite = !state.favorites.has(key);
    if (shouldFavorite) state.favorites.add(key);
    else state.favorites.delete(key);
    renderProducts();
    renderHomeProducts();
    renderProfileFavorites();
    showToast(shouldFavorite ? t("messages.favoriteAdded") : t("messages.favoriteRemoved"));
    const toggleFavorite = window.eloToggleProductFavorite;
    if (typeof toggleFavorite === "function") {
      toggleFavorite(product, shouldFavorite).then((result) => {
        if (result) {
          if (result.isFavorite) state.favorites.add(key);
          else state.favorites.delete(key);
          favoriteCounts.set(favoriteDocumentId(product), result.count);
          renderProducts();
          renderHomeProducts();
          renderProfileFavorites();
        }
      }).catch(() => {
        if (shouldFavorite) state.favorites.delete(key);
        else state.favorites.add(key);
        renderProducts();
        renderHomeProducts();
        renderProfileFavorites();
        showToast(t("messages.favoriteError"));
      });
    }
    return;
  }

  const button = event.target.closest("[data-add]");
  if (!button) return;
  const id = button.dataset.add;
  const product = products.find((item) => item.id === id);
  if (!product || !isProductPublished(product) || product.stock === 0) {
    showToast(t("product.unavailable"));
    return;
  }
  if (!Number.isFinite(product.price)) {
    showToast(t("shop.missingPrice"));
    return;
  }
  if ((state.cart.get(id) || 0) >= product.stock) {
    showToast(t("shop.maxCartStock"));
    return;
  }
  state.cart.set(id, (state.cart.get(id) || 0) + 1);
  renderCart();
  showToast(t("messages.cartAdded"));
});

window.addEventListener("favoritecountschanged", (event) => {
  favoriteCounts.clear();
  for (const [id, count] of Object.entries(event.detail || {})) favoriteCounts.set(id, count);
  renderProducts();
  renderHomeProducts();
  renderProfileFavorites();
});

document.querySelectorAll("[data-requires-auth]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!window.eloAuthUser) {
      history.pushState(null, "", "#profile");
      navigateTo("profile");
      window.showAuthMessage?.(t("trade.listingRequiresLogin"), "info");
      return;
    }
    showToast(t("trade.listingNotConnected"));
  });
});

$("#open-cart").addEventListener("click", () => {
  cartModal.hidden = false;
  $("#close-cart").focus();
});

function closeCart() {
  cartModal.hidden = true;
  $("#open-cart").focus();
}

$("#close-cart").addEventListener("click", closeCart);
cartModal.addEventListener("click", (event) => {
  if (event.target === cartModal) closeCart();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !cartModal.hidden) closeCart();
});

$("#cart-items").addEventListener("click", (event) => {
  const button = event.target.closest("[data-quantity]");
  if (!button) return;
  const id = button.dataset.quantity;
  const product = products.find((item) => item.id === id);
  if (!product) return;
  const next = Math.min(product.stock, (state.cart.get(id) || 0) + Number(button.dataset.change));
  if (next <= 0) state.cart.delete(id);
  else state.cart.set(id, next);
  renderCart();
});

$("#checkout").addEventListener("click", () => {
  if (state.cart.size === 0) return;
  window.eloOrders?.submitPurchase();
});

window.eloApp = {
  products,
  showToast,
  escapeHtml,
  navigateTo,
  closeCart,
  cartEntries: () => [...state.cart.entries()].map(([id, quantity]) => ({ product: products.find((item) => item.id === id), quantity }))
    .filter((entry) => entry.product),
  clearCart: () => {
    state.cart.clear();
    renderCart();
  },
  openItemModal: openGenericItemModal
};

renderFilters();
renderHomeCategories();
// ---------- 物品詳細資料視窗（全站共用） ----------

const WEAR_RANGES = [
  { max: 0.07, label: "全新出廠" },
  { max: 0.15, label: "輕微磨損" },
  { max: 0.38, label: "戰場實測" },
  { max: 0.45, label: "重度磨損" },
  { max: 1, label: "戰痕累累" }
];

function specRow(label, value) {
  return value ? `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>` : "";
}

function detailSpecRows(details, marketHashName) {
  const d = details || {};
  return [
    specRow(t("itemModal.quality"), d.q === "st" ? t("itemModal.stattrak") : d.q === "sv" ? t("itemModal.souvenir") : ""),
    specRow(t("itemModal.wear"), d.w || ""),
    specRow(t("itemModal.float"), Number.isFinite(d.f) ? d.f.toFixed(10).replace(/0+$/, "").replace(/\.$/, "") : ""),
    specRow(t("itemModal.pattern"), Number.isFinite(d.p) ? String(d.p) : ""),
    specRow(t("itemModal.stickers"), d.s?.length ? d.s.join("、") : ""),
    specRow(t("itemModal.charms"), d.k?.length ? d.k.join("、") : ""),
    specRow(t("itemModal.nameTag"), d.t || ""),
    specRow(t("itemModal.marketName"), marketHashName || "")
  ].join("");
}

// 磨損值條：五段磨損區間，標出這件物品的位置
function wearBarMarkup(value) {
  if (!Number.isFinite(value)) return "";
  let start = 0;
  const segments = WEAR_RANGES.map((range) => {
    const width = (range.max - start) * 100;
    const active = value >= start && (value < range.max || range.max === 1);
    start = range.max;
    return `<span class="wear-segment${active ? " is-active" : ""}" style="width:${width}%" title="${escapeHtml(range.label)}"></span>`;
  }).join("");
  return `<div class="wear-bar">${segments}<span class="wear-marker" style="left:${Math.min(100, Math.max(0, value * 100))}%"></span></div>`;
}

let itemModalReturnFocus = null;

function showItemModal({ name, type, iconUrl, artHtml, price, wear, specs, actions, rarity }) {
  $("#item-modal-name").textContent = name;
  $("#item-modal-type").textContent = type || "";
  $("#item-modal-type").hidden = !type;
  $("#item-modal-price").innerHTML = price || "";
  $("#item-modal-price").hidden = !price;
  $("#item-modal-art").innerHTML = iconUrl ? `<img src="${escapeHtml(iconUrl)}" alt="">` : (artHtml || "");
  $("#item-modal-art").style.setProperty("--rarity", rarity ? `#${rarity}` : "#3a4a52");
  $("#item-modal-wear").innerHTML = wear || "";
  $("#item-modal-wear").hidden = !wear;
  $("#item-modal-specs").innerHTML = specs;
  $("#item-modal-specs").hidden = !specs;
  $("#item-modal-actions").innerHTML = actions;
  itemModalReturnFocus = document.activeElement;
  $("#item-modal").hidden = false;
  document.body.classList.add("item-modal-open");
  $("#item-modal-close").focus();
}

function closeItemModal() {
  if ($("#item-modal").hidden) return;
  $("#item-modal").hidden = true;
  document.body.classList.remove("item-modal-open");
  itemModalReturnFocus?.focus?.();
}

// 自己庫存裡的物品（物品庫）
function openInventoryItemModal(assetId) {
  const item = ownInventory.items.find((entry) => entry.assetId === assetId);
  if (!item) return;
  // v2.8：租戶自己租的帳號裡的物品，下面有「申請鎖定」（locks.js）
  const actionButtons = [window.eloLocks?.actionMarkup(item) || "", inspectLinkMarkup(item.details, item.name)];
  showItemModal({
    name: item.name,
    type: item.type,
    iconUrl: item.iconUrl,
    rarity: item.details?.rc,
    price: "",
    wear: wearBarMarkup(item.details?.f),
    specs: specRow(t("inventory.cooldownLabel"), cooldownSpec(item)) + detailSpecRows(item.details, item.marketHashName),
    actions: actionButtons.filter(Boolean).join("")
  });
}

// 其他地方（例如管理頁的 Steam 匯入）用：給名稱、圖、細節就能開
function openGenericItemModal({ name, type, iconUrl, details, marketHashName, priceText }) {
  showItemModal({
    name,
    type,
    iconUrl,
    rarity: details?.rc,
    price: priceText ? escapeHtml(priceText) : "",
    wear: wearBarMarkup(details?.f),
    specs: detailSpecRows(details, marketHashName),
    actions: inspectLinkMarkup(details, name)
  });
}

// 商店、首頁上架的商品
function openProductModal(productId) {
  const product = products.find((item) => item.id === productId);
  if (!product) return;
  const priced = Number.isFinite(product.price) && product.price > 0;
  const details = product.details || {};
  const favoriteCount = favoriteCounts.get(favoriteDocumentId(product)) || 0;
  const specs = [
    specRow(t("itemModal.game"), copy.games.cs2),
    detailSpecRows(details, product.marketHashName),
    product.source === "demo" ? "" : specRow(t("itemModal.stock"), t("itemModal.stockValue", { amount: product.stock })),
    specRow(t("itemModal.favorites"), String(favoriteCount)),
    product.tags?.length ? specRow(t("itemModal.tags"), product.tags.join("、")) : "",
    specRow(t("itemModal.description"), product.description || "")
  ].join("");
  const available = priced && product.stock > 0 && product.source !== "demo";
  const action = `<button class="admin-primary-button" type="button" data-add="${escapeHtml(product.id)}"${available ? "" : " disabled"}>${escapeHtml(t(available ? "itemModal.addToCart" : priced ? "itemModal.unavailable" : "itemModal.noPrice"))}</button>`;
  showItemModal({
    name: product.name,
    type: product.steamType || product.category,
    iconUrl: product.iconUrl,
    artHtml: product.iconUrl ? "" : productArtwork(product),
    rarity: details.rc,
    price: priced ? `${escapeHtml(product.price.toLocaleString())} 點` : `<span class="is-muted">${escapeHtml(t("product.noPrice"))}</span>`,
    wear: wearBarMarkup(details.f),
    specs,
    actions: [action, inspectLinkMarkup(details, product.name)].filter(Boolean).join("")
  });
}

document.addEventListener("click", (event) => {
  if (event.target.closest("a, input, select, textarea")) return;
  const library = event.target.closest("[data-library-open]");
  if (library) {
    openInventoryItemModal(library.dataset.libraryOpen);
    return;
  }
  const detail = event.target.closest("[data-product-detail]");
  if (detail) {
    closeCardActions();
    openProductModal(detail.dataset.productDetail);
    return;
  }
  // 點卡片本身：打開／收起下面的兩個按鈕（手機用；電腦滑鼠移上去就會出現）
  if (event.target.closest(".card-actions")) {
    window.setTimeout(closeCardActions, 0);
    return;
  }
  const card = event.target.closest("[data-card]");
  if (card && !event.target.closest("button, a")) {
    const open = !card.classList.contains("is-actions-open");
    closeCardActions();
    card.classList.toggle("is-actions-open", open);
    return;
  }
  if (!event.target.closest("#item-modal")) closeCardActions();
});

function closeCardActions() {
  document.querySelectorAll("[data-card].is-actions-open").forEach((card) => card.classList.remove("is-actions-open"));
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeItemModal();
  if (event.key === "Escape") closeCardActions();
});

$("#item-modal-close").addEventListener("click", closeItemModal);
$("#item-modal").addEventListener("click", (event) => {
  if (event.target === $("#item-modal")) {
    closeItemModal();
    return;
  }
  if (event.target.closest("[data-add]")) window.setTimeout(closeItemModal, 0);
});

renderProducts();
renderHomeProducts();
renderCart();
updateMarketIndicator();
const initialDestination = location.hash.slice(1) || "home";
if (["guide", "safety", "marketplace"].includes(initialDestination)) showHomeAnchor(initialDestination);
else {
  navigateTo(initialDestination);
}
if (Array.isArray(window.eloListings)) {
  window.dispatchEvent(new CustomEvent("listingschange", { detail: { listings: window.eloListings } }));
}
