// ShareACC 網站小助理：同名商品疊加（v2.8.44）
// 管理員第二次上架「名稱一樣」的 Steam 物品（不管磨損等級），會疊加到原本那筆商品：
//   steam.assetIds 加上新的、stock +1，每件的資料記在 steam.copies[assetId] = { m: 市場名稱, d: 細節（磨損值等）, i: 圖片 }
//   商店只顯示一筆，用「磨損值最低」那件的名稱、磨損、圖片（steam.shown 記是哪一件）；有人買就先送那件。
// 名稱一樣 = 市場名稱去掉最後的磨損等級括號；StatTrak™、紀念品是名稱的一部分，所以不會跟一般版疊在一起。

const WEAR = /\s*\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)\s*$/;

export function baseName(marketHashName) {
  return String(marketHashName || "").replace(WEAR, "").trim();
}

// 這個商品每一件的資料；v2.8.44 以前上架的沒有 copies，就用商品本身的資料
export function copyOf(listing, assetId) {
  const copy = listing?.steam?.copies?.[String(assetId)];
  if (copy && typeof copy === "object") return { m: String(copy.m || ""), d: copy.d || {}, i: String(copy.i || "") };
  return { m: String(listing?.steam?.marketHashName || ""), d: listing?.steam?.details || {}, i: String(listing?.imageUrl || "") };
}

function floatOf(listing, assetId) {
  const value = Number(copyOf(listing, assetId).d?.f);
  return Number.isFinite(value) ? value : Infinity;
}

// 商品的物品依「磨損值最低優先」排好（不知道磨損值的排後面，同樣的照原本順序）
export function bestFirst(listing, assetIds = listing?.steam?.assetIds || []) {
  return assetIds.map(String)
    .map((id, index) => ({ id, index, f: floatOf(listing, id) }))
    .sort((a, b) => (a.f - b.f) || (a.index - b.index))
    .map((entry) => entry.id);
}

// 剩下 remaining 這些物品時，商店要顯示哪一件；跟現在顯示的不一樣才回傳要改的欄位（Firestore 欄位路徑）
export function displayUpdate(listing, remaining) {
  const best = bestFirst(listing, remaining)[0];
  if (!best) return {};
  const copy = copyOf(listing, best);
  const shown = String(listing?.steam?.shown || "");
  if (shown === best || (!shown && copy.m === String(listing?.steam?.marketHashName || "") && !listing?.steam?.copies)) return {};
  const update = { "steam.shown": best };
  if (copy.m) update["steam.marketHashName"] = copy.m;
  update["steam.details"] = copy.d || {};
  if (/^https:\/\//.test(copy.i)) update.imageUrl = copy.i;
  return update;
}
