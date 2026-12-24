import test from "node:test";
import assert from "node:assert/strict";
import { cardLines, shareText } from "../public/assets/card.js";

const member = { no: 1, name: "ファン", x: "secret_id", vip: 2, front: 1, general: 0, total: 3, joined: "2026.12.24" };

test("card omits ticket type and X ID", () => {
  assert.deepEqual(cardLines(member), { no: "0001", name: "ファン", total: "3枚", joined: "2026.12.24", leader: "藤咲かれん" });
  for (const text of [JSON.stringify(cardLines(member)), shareText(member)]) {
    for (const hidden of ["secret_id", "VIP", "前方", "一般"]) assert.ok(!text.includes(hidden), hidden);
  }
});

test("admins are shown as STAFF", () => {
  assert.equal(cardLines({ ...member, no: null }).no, "STAFF");
  assert.ok(!shareText({ ...member, no: null }).includes("null"));
});

test("share text mentions the diary account and hashtag", () => {
  assert.match(shareText(member), /No\.0001/);
  assert.match(shareText(member), /@karen_sub310/);
  assert.match(shareText(member), /#藤咲軍団/);
});
