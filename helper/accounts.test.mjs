// 租借帳號名冊自動讀取（accounts.mjs）的測試：node --test accounts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { parseAccountXml, parseMemberSince, needsRefresh, refreshAccount } from "./accounts.mjs";

const PUBLIC_XML = `<?xml version="1.0"?><profile><steamID64>76561198000000000</steamID64><steamID><![CDATA[Rent Guy]]></steamID>
<privacyState>public</privacyState><visibilityState>3</visibilityState><avatarFull><![CDATA[https://avatars.example/a_full.jpg]]></avatarFull>
<vacBanned>0</vacBanned><memberSince>December 11, 2017</memberSince></profile>`;
const PRIVATE_XML = `<profile><steamID><![CDATA[Hidden]]></steamID><privacyState>private</privacyState><vacBanned>1</vacBanned>
<avatarFull><![CDATA[https://avatars.example/b.jpg]]></avatarFull></profile>`;

test("公開帳號讀得到名稱、頭像、VAC、建立時間", () => {
  const info = parseAccountXml(PUBLIC_XML);
  assert.equal(info.steamName, "Rent Guy");
  assert.equal(info.avatar, "https://avatars.example/a_full.jpg");
  assert.equal(info.privacy, "public");
  assert.equal(info.vacBanned, false);
  assert.equal(info.memberSince, "December 11, 2017");
  assert.equal(new Date(info.memberSinceMs).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" }), "2017/12/11");
});

test("沒公開的帳號：照樣有名稱，VAC 有紀錄，沒有建立時間", () => {
  const info = parseAccountXml(PRIVATE_XML);
  assert.equal(info.privacy, "private");
  assert.equal(info.vacBanned, true);
  assert.equal(info.memberSinceMs, 0);
});

test("找不到帳號、看不懂的資料", () => {
  assert.equal(parseAccountXml("<response><error><![CDATA[The specified profile could not be found.]]></error></response>").notFound, true);
  assert.equal(parseAccountXml("<html>nope</html>"), null);
  assert.equal(parseMemberSince("11 Dec 2017"), 0);
});

test("要不要重讀：只看這次要求處理過沒有", () => {
  assert.equal(needsRefresh({ refreshRequestedAt: 5 }), true);
  assert.equal(needsRefresh({ refreshRequestedAt: 5, checkedRequest: 5 }), false);
  assert.equal(needsRefresh({ refreshRequestedAt: 9, checkedRequest: 5 }), true);
  assert.equal(needsRefresh({}), true);
  assert.equal(needsRefresh({ profileCheckedAt: 1 }), false);
});

function fakeRef() {
  const writes = [];
  return { writes, update: async (data) => { writes.push(data); } };
}

test("讀成功就寫回資料，記下處理的是哪次要求", async () => {
  const ref = fakeRef();
  const fetchImpl = async (url) => {
    assert.match(url, /profiles\/76561198000000000\/\?xml=1$/);
    return { ok: true, status: 200, text: async () => PUBLIC_XML };
  };
  await refreshAccount(ref, { steamId: "76561198000000000", refreshRequestedAt: 123 }, { fetchImpl, now: () => 999 });
  assert.equal(ref.writes.length, 1);
  assert.equal(ref.writes[0].steamName, "Rent Guy");
  assert.equal(ref.writes[0].checkedRequest, 123);
  assert.equal(ref.writes[0].profileError, "");
  assert.equal(ref.writes[0].profileCheckedAt, 999);
});

test("讀失敗也記下處理過，不會一直重讀", async () => {
  const ref = fakeRef();
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => "<response><error>not found</error></response>" });
  await refreshAccount(ref, { steamId: "76561198000000001", refreshRequestedAt: 7 }, { fetchImpl, now: () => 1 });
  assert.equal(ref.writes[0].checkedRequest, 7);
  assert.match(ref.writes[0].profileError, /找不到/);
  assert.equal(needsRefresh({ refreshRequestedAt: 7, ...ref.writes[0] }), false);
});

test("Steam 限流算失敗、下次要求再讀", async () => {
  const ref = fakeRef();
  await refreshAccount(ref, { steamId: "76561198000000002", refreshRequestedAt: 3 }, { fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.match(ref.writes[0].profileError, /限流/);
});
