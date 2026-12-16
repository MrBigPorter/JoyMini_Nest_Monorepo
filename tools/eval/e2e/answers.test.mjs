import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSimulatorHistory,
  buildUserSimulationSpec,
} from "./answers.mjs";
import { ADDRESS_LABELS } from "./fixtures.mjs";

const slots = {
  redeemCode: "WELCOME2026",
  contactPhone: "09171234567",
  createAddressProvince: "Cebu",
  createAddressCityEn: "Cebu City",
  createAddressBarangay: "Lahug",
  createAddressFull: "Cebu City, Lahug, JY Square Mall 3F Unit 302",
  createAddressPostcode: "6000",
  deleteAddressCity: "碧瑶",
  withdrawAmount: "200",
  withdrawAccount: "123456789012",
  withdrawAccountName: "Maria Santos",
};

const expectedNewAddress = {
  province: "Cebu",
  city: "Cebu City",
  barangay: "Lahug",
  fullAddress: "Cebu City, Lahug, JY Square Mall 3F Unit 302",
  postcode: "6000",
  label: "宿务仓",
};

test("create_address：facts 只含联系人/电话/新地址，不含任何判分断言", () => {
  const spec = buildUserSimulationSpec({
    action: "create_address",
    testCase: {
      expectedAnswer: "应该创建地址",
      mustMention: ["确认卡"],
      verify: { kind: "address_created", city: "Cebu" },
    },
    slots,
  });
  assert.equal(spec.action, "create_address");
  assert.match(spec.goal, /宿务/);
  assert.deepEqual(spec.facts, {
    contactName: "Maria Santos",
    contactPhone: "09171234567",
    newAddress: expectedNewAddress,
  });
  const text = JSON.stringify(spec);
  for (const forbidden of [
    "expectedAnswer",
    "mustMention",
    "verify",
    "address_created",
    "judge",
    "cardChecks",
  ]) {
    assert.equal(text.includes(forbidden), false, `facts 不应包含 ${forbidden}`);
  }
});

test("update_address：带目标标签与已保存标签，新地址为宿务事实", () => {
  const spec = buildUserSimulationSpec({
    action: "update_address",
    testCase: { verify: { kind: "address_changed", label: ADDRESS_LABELS.manila } },
    slots,
  });
  assert.equal(spec.action, "update_address");
  assert.match(spec.goal, new RegExp(ADDRESS_LABELS.manila));
  assert.deepEqual(spec.facts, {
    contactName: "Maria Santos",
    contactPhone: "09171234567",
    addressToUpdate: { label: ADDRESS_LABELS.manila, city: "马尼拉" },
    savedAddressLabels: [ADDRESS_LABELS.manila, ADDRESS_LABELS.baguio],
    newAddress: {
      province: "Cebu",
      city: "Cebu City",
      barangay: "Lahug",
      fullAddress: "Cebu City, Lahug, JY Square Mall 3F Unit 302",
      postcode: "6000",
    },
  });
});

test("update_address：用例未给标签时默认用马尼拉办公室", () => {
  const spec = buildUserSimulationSpec({
    action: "update_address",
    testCase: {},
    slots,
  });
  assert.equal(spec.facts.addressToUpdate.label, ADDRESS_LABELS.manila);
});

test("delete_address：只给要删地址的标签和城市", () => {
  const spec = buildUserSimulationSpec({
    action: "delete_address",
    testCase: { verify: { kind: "address_removed", label: ADDRESS_LABELS.baguio } },
    slots,
  });
  assert.deepEqual(spec.facts, {
    addressToDelete: { label: ADDRESS_LABELS.baguio, city: "碧瑶" },
  });
  assert.match(spec.goal, new RegExp(ADDRESS_LABELS.baguio));
});

test("withdraw：金额为数字，渠道/账号/户名来自 slots", () => {
  const spec = buildUserSimulationSpec({
    action: "withdraw",
    testCase: { verify: { kind: "withdraw_created", amount: 200 } },
    slots,
  });
  assert.deepEqual(spec.facts, {
    amount: 200,
    currency: "PHP",
    channel: "Bank Transfer（银行卡）",
    accountNumber: "123456789012",
    accountHolder: "Maria Santos",
  });
  assert.match(spec.goal, /₱200/);
});

test("claim_coupon / redeem_code / draw：场景事实与目标", () => {
  const claim = buildUserSimulationSpec({
    action: "claim_coupon",
    testCase: {},
    slots,
  });
  assert.deepEqual(claim.facts, { couponName: "Big Spender — ₱200 Off" });

  const redeem = buildUserSimulationSpec({
    action: "redeem_code",
    testCase: {},
    slots,
  });
  assert.deepEqual(redeem.facts, { redeemCode: "WELCOME2026" });

  const draw = buildUserSimulationSpec({
    action: "draw",
    testCase: {},
    slots,
  });
  assert.deepEqual(draw.facts, {});
  assert.match(draw.goal, /抽奖/);
});

test("缺必填事实时显式抛错，不让模拟器猜", () => {
  assert.throws(
    () =>
      buildUserSimulationSpec({
        action: "create_address",
        testCase: {},
        slots: { ...slots, contactPhone: "" },
      }),
    /用户模拟事实缺失：create_address\.contactPhone/,
  );
  assert.throws(
    () =>
      buildUserSimulationSpec({
        action: "create_address",
        testCase: {},
        slots: { ...slots, createAddressCityEn: "" },
      }),
    /用户模拟事实缺失：create_address\.newAddress\.city/,
  );
  assert.throws(
    () =>
      buildUserSimulationSpec({
        action: "redeem_code",
        testCase: {},
        slots: { ...slots, redeemCode: undefined },
      }),
    /用户模拟事实缺失：redeem_code\.redeemCode/,
  );
  assert.throws(
    () =>
      buildUserSimulationSpec({
        action: "withdraw",
        testCase: {},
        slots: { ...slots, withdrawAccount: "" },
      }),
    /用户模拟事实缺失：withdraw\.accountNumber/,
  );
  assert.throws(
    () => buildUserSimulationSpec({ action: "unknown_action", testCase: {}, slots }),
    /不支持的动作/,
  );
});

test("buildSimulatorHistory：只保留用户问句与助手文字回复", () => {
  const history = buildSimulatorHistory([
    { question: "把马尼拉的地址改成宿务", reply: { content: "请问新的城市？" } },
    { question: "Cebu City", reply: { content: "   " } },
    { question: "确认", reply: { content: "已提交" }, confirm: { title: "确认" } },
  ]);
  assert.deepEqual(history, [
    { role: "user", content: "把马尼拉的地址改成宿务" },
    { role: "assistant", content: "请问新的城市？" },
    { role: "user", content: "Cebu City" },
    { role: "user", content: "确认" },
    { role: "assistant", content: "已提交" },
  ]);
});
