// ShareACC v2.8.17 CS2 物品類別（v2.8.42 加「電擊槍」zeus）（商店篩選、首頁類別、管理頁上架都用這份）
// 拿掉以前的大分類「武器」(weapon) 和「商品」(item)，改成 15 個 CS2 類別。
// detect(name, type, marketHashName)：從 Steam 的類型（例如「隱密級 衝鋒槍」、"Mil-Spec Grade SMG"）
// 和名稱判斷類別，判斷不出來回傳 ""。
(() => {
  const KEYS = ["rifle", "sniper", "pistol", "smg", "shotgun", "machinegun", "zeus", "knife", "gloves", "agent", "case", "sticker", "graffiti", "patch", "charm", "musickit"];
  const WEAPON_KEYS = ["rifle", "sniper", "pistol", "smg", "shotgun", "machinegun", "zeus", "knife"];

  // 先看類型：順序有差（狙擊步槍要在步槍前面、膠囊／箱子要在貼紙前面）
  const TYPE_RULES = [
    ["gloves", /glove|手套/i],
    ["zeus", /zeus|宙斯|電擊槍|equipment|裝備/i], // v2.8.42：CS2 裡只有電擊槍 Zeus x27 的類型是「裝備」
    ["musickit", /music ?kit|音樂盒/i],
    ["graffiti", /graffiti|塗鴉/i],
    ["case", /container|case|capsule|package|容器|膠囊|武器箱|箱|包裝/i],
    ["patch", /patch|布章/i],
    ["charm", /charm|吊飾|掛飾/i],
    ["sticker", /sticker|貼紙/i],
    ["agent", /agent|探員/i],
    ["sniper", /sniper|狙擊/i],
    ["machinegun", /machine ?gun|機槍/i],
    ["shotgun", /shotgun|霰彈/i],
    ["smg", /\bsmg\b|submachine|衝鋒槍/i],
    ["rifle", /rifle|步槍/i],
    ["pistol", /pistol|手槍/i],
    ["knife", /knife|刀/i]
  ];

  // 類型看不出來時，用武器名稱判斷（中英文名稱都收）
  const WEAPON_NAMES = [
    ["sniper", ["AWP", "SSG 08", "SCAR-20", "G3SG1"]],
    ["rifle", ["AK-47", "M4A4", "M4A1-S", "FAMAS", "Galil AR", "加利爾", "AUG", "SG 553"]],
    ["pistol", ["Glock-18", "USP-S", "P2000", "P250", "Five-SeveN", "Tec-9", "CZ75", "Desert Eagle", "沙漠之鷹", "Dual Berettas", "雙持貝瑞塔", "R8"]],
    ["smg", ["MAC-10", "MP9", "MP7", "MP5-SD", "UMP-45", "P90", "PP-Bizon", "PP-野牛"]],
    ["shotgun", ["Nova", "新星", "XM1014", "MAG-7", "Sawed-Off", "短管霰彈槍"]],
    ["machinegun", ["M249", "Negev", "內蓋夫"]],
    ["zeus", ["Zeus x27", "宙斯 x27", "Zeus", "宙斯", "電擊槍"]]
  ];

  function fromType(type) {
    const value = String(type || "");
    if (!value) return "";
    const hit = TYPE_RULES.find(([, pattern]) => pattern.test(value));
    return hit ? hit[0] : "";
  }

  function fromName(name) {
    const value = String(name || "");
    if (!value) return "";
    if (/^★/.test(value)) return /glove|手套|wraps|裹手/i.test(value) ? "gloves" : "knife";
    const head = value.split("|")[0];
    for (const [key, names] of WEAPON_NAMES) {
      if (names.some((weapon) => head.toLowerCase().includes(weapon.toLowerCase()))) return key;
    }
    if (/^(sealed graffiti|graffiti|密封的塗鴉|塗鴉)\b/i.test(value) || /^(密封的塗鴉|塗鴉)/.test(value)) return "graffiti";
    if (/^(sticker|貼紙)\s*\|/i.test(value)) return "sticker";
    if (/^(patch|布章)\s*\|/i.test(value)) return "patch";
    if (/^(charm|吊飾|掛飾)\s*\|/i.test(value)) return "charm";
    if (/^(music kit|音樂盒)\s*\|/i.test(value)) return "musickit";
    return fromType(value);
  }

  function detect(name, type, marketHashName) {
    return fromType(type) || fromName(marketHashName) || fromName(name) || "";
  }

  window.eloCategories = { KEYS, WEAPON_KEYS, detect };
})();
