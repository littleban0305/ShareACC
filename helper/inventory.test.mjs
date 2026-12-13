// v2.8.2 交易冷卻中的物品：用自己組的 Steam 資料測（沒有真的跟 Steam 要）
import test from "node:test";
import assert from "node:assert/strict";
import { cooldownUntil, toItems } from "./inventory.mjs";

const base = (o = {}) => ({ classid: "1", instanceid: "0", name: "AK-47 | 紅線", market_hash_name: "AK-47 | Redline (Field-Tested)", type: "步槍", icon_url: "x", tradable: 1, ...o });

test("能交易的物品不算冷卻中", () => {
  assert.equal(cooldownUntil(base()), 0);
});

test("英文日期讀得出冷卻到什麼時候", () => {
  const time = cooldownUntil(base({ tradable: 0, owner_descriptions: [{ value: "Tradable/Marketable After Dec 20, 2026 (7:00:00) GMT" }] }));
  assert.equal(time, Date.UTC(2026, 11, 20, 7, 0, 0));
});

test("交易保護的英文說明也讀得出來", () => {
  const time = cooldownUntil(base({ tradable: 0, owner_descriptions: [{ value: "" }, { value: "This item is trade-protected and cannot be consumed, modified, or transferred until Jan 3, 2027 (8:30:00) GMT" }] }));
  assert.equal(time, Date.UTC(2027, 0, 3, 8, 30, 0));
});

test("中文日期讀得出冷卻到什麼時候", () => {
  const time = cooldownUntil(base({ tradable: 0, owner_descriptions: [{ value: "此物品於 2026 年 12 月 20 日 (7:00:00) GMT 之前無法交易" }] }));
  assert.equal(time, Date.UTC(2026, 11, 20, 7, 0, 0));
});

test("有說明但讀不出日期：只知道在冷卻中", () => {
  assert.equal(cooldownUntil(base({ tradable: 0, owner_descriptions: [{ value: "暫時無法交易" }] })), 1);
});

test("永久不能交易的物品（沒有說明）不算冷卻中", () => {
  assert.equal(cooldownUntil(base({ tradable: 0 })), 0);
});

test("使用者物品欄包含冷卻中的物品，上架用的不包含", () => {
  const assets = [{ assetid: "10", classid: "1", instanceid: "0" }, { assetid: "11", classid: "2", instanceid: "0" }, { assetid: "12", classid: "3", instanceid: "0" }];
  const descriptions = [
    base(),
    base({ classid: "2", tradable: 0, owner_descriptions: [{ value: "Tradable After Dec 20, 2026 (7:00:00) GMT" }] }),
    base({ classid: "3", name: "勳章", market_hash_name: "Medal", tradable: 0 })
  ];
  const user = toItems(assets, descriptions, [], "76561198591653291", { includeCooldown: true });
  assert.deepEqual(user.map((item) => item.a), ["10", "11"]);
  assert.equal(user[1].c, Date.UTC(2026, 11, 20, 7, 0, 0));
  assert.equal(user[0].c, undefined);
  const admin = toItems(assets, descriptions, [], "76561199883868233");
  assert.deepEqual(admin.map((item) => item.a), ["10"]);
});
