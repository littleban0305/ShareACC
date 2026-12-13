// trade-bot.mjs 裡不用連 Steam 的小工具：node --test trade-bot.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { tradeErrorText, partnerError } from "./trade-bot.mjs";
import { isRateLimit } from "./steam-gate.mjs";
import { isTemporary } from "./bot-core.mjs";

test("讀出 Steam 錯誤頁那句話；對方不能交易不算限流、不重試", () => {
  const page = '<div class="error_ctn"><div id="error_msg">\n\t\tDon&#39;t attack me is not available to trade. More information will be shown to Don&#39;t attack me if they invite you to trade.\t</div></div>';
  const text = tradeErrorText(page);
  assert.equal(text, "Don't attack me is not available to trade. More information will be shown to Don't attack me if they invite you to trade.");
  assert.equal(tradeErrorText("<html>ok</html>"), "");
  const error = partnerError(text);
  assert.equal(error.partnerRestricted, true);
  assert.equal(isRateLimit(error), false);
  assert.equal(isTemporary(error), false);
  assert.match(error.message, /不能交易/);
  assert.match(error.message, /15 天/);
});
