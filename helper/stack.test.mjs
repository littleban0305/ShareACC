// 同名疊加的測試：node --test stack.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { baseName, bestFirst, displayUpdate } from "./stack.mjs";

test("名稱一樣 = 去掉磨損等級；StatTrak 和紀念品分開", () => {
  assert.equal(baseName("AK-47 | Redline (Field-Tested)"), "AK-47 | Redline");
  assert.equal(baseName("AK-47 | Redline (Minimal Wear)"), "AK-47 | Redline");
  assert.equal(baseName("StatTrak™ AK-47 | Redline (Field-Tested)"), "StatTrak™ AK-47 | Redline");
  assert.equal(baseName("Souvenir AWP | Safari Mesh (Battle-Scarred)"), "Souvenir AWP | Safari Mesh");
  assert.equal(baseName("Kilowatt Case"), "Kilowatt Case");
  assert.equal(baseName("Sticker | Team (Holo)"), "Sticker | Team (Holo)");
});

test("磨損值最低的排前面，不知道的排後面；舊商品沒有 copies 不會改顯示", () => {
  const listing = { steam: { assetIds: ["1", "2", "3", "4"], copies: { 1: { m: "A (Field-Tested)", d: { f: 0.3 } }, 2: { m: "A", d: {} }, 3: { m: "A (Factory New)", d: { f: 0.01 } }, 4: { m: "A (Field-Tested)", d: { f: 0.2 } } } } };
  assert.deepEqual(bestFirst(listing), ["3", "4", "1", "2"]);
  assert.deepEqual(displayUpdate(listing, ["1", "4"])["steam.shown"], "4");
  assert.deepEqual(displayUpdate({ ...listing, steam: { ...listing.steam, shown: "4" } }, ["1", "4"]), {});
  const old = { imageUrl: "https://x", steam: { marketHashName: "Kilowatt Case", assetIds: ["5", "6"], details: {} } };
  assert.deepEqual(bestFirst(old), ["5", "6"]);
  assert.deepEqual(displayUpdate(old, ["6"]), {});
});
