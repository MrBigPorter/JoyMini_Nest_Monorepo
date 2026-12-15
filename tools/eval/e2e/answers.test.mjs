import assert from "node:assert/strict";
import test from "node:test";

import { createAnswerDriver, isConfirmationInvite } from "./answers.mjs";

const slots = {
  contactPhone: "09171234567",
  createAddressProvince: "Cebu",
  createAddressCityEn: "Cebu City",
  createAddressBarangay: "Lahug",
  createAddressFull: "JY Square Mall 3F Unit 302, Lahug",
  createAddressPostcode: "6000",
};

test("create_address：按 AI 的表单式追问逐字段作答", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("请问收货人姓名用哪个？"), "Maria Santos");
  assert.equal(next("联系电话是多少？"), "09171234567");
  assert.equal(next("请问在哪个省份？"), "Cebu");
  assert.equal(next("哪个城市或市镇？"), "Cebu City");
  assert.equal(next("具体的 barangay 是？"), "Lahug");
  assert.equal(next("请补充详细地址（街道/楼栋）"), "JY Square Mall 3F Unit 302, Lahug");
  // 必填齐了以后模型追问可选的 label：不再编选填值，直接确认建卡。
  assert.equal(next("要加个标签吗？比如家/公司"), "确认，帮我保存这个地址");
});

test("create_address：必填未齐时追问可选字段，优先按未答必填补答", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("请提供收货人姓名？"), "Maria Santos");
  assert.equal(next("要加个标签吗？"), "09171234567");
});

test("create_address：同一个字段问两次也不重复编第二个答案", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("收货人姓名？"), "Maria Santos");
  assert.equal(next("请再告诉我收货人姓名"), null);
});

test("create_address：AI 请确认时答「确认」", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("请确认以下地址信息，确认后我就创建："), "确认，帮我保存这个地址");
});

test("update_address：先澄清是订单地址还是账户地址", () => {
  const next = createAnswerDriver({ action: "update_address", slots });
  assert.equal(
    next("您是想修改订单的收货地址，还是更新账户中的默认收货地址？"),
    "账户里的收货地址",
  );
  assert.equal(next("新的城市是？"), "Cebu City");
});

test("非地址动作：不猜字段，只认确认话术", () => {
  const next = createAnswerDriver({ action: "withdraw", slots });
  assert.equal(next("请问收货人姓名？"), null);
  assert.equal(next("请确认提现信息："), "确认");
});

test("答非所问的兜底文本不会被硬凑成答案", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(
    next("I'm sorry, I couldn't find specific information about that in our policy documents."),
    null,
  );
});

test("确认话术带动作名，避免单说「确认」被路由到别的意图", () => {
  const create = createAnswerDriver({ action: "create_address", slots });
  assert.match(create("请确认是否保存这个地址？"), /保存/);
  const del = createAnswerDriver({ action: "delete_address", slots, label: "碧瑶宿舍" });
  assert.match(del("请确认是否删除该地址？"), /删除/);
});

test("update_address：AI 问哪一个地址时报出目标标签", () => {
  const next = createAnswerDriver({ action: "update_address", slots, label: "马尼拉办公室" });
  assert.equal(next("我需要确认具体是哪一个地址：1. 马尼拉办公室 2. 碧瑶宿舍"), "马尼拉办公室");
});

test("update_address：缺字段列表逐项答完省/市/Barangay/详细地址/邮编后再确认", () => {
  const next = createAnswerDriver({ action: "update_address", slots, label: "马尼拉办公室" });
  const missing = [
    "好的，联系人保持 **Maria Santos** 不变。",
    "还差以下信息，麻烦您补充：",
    "1. **省份**：是 Cebu 吗？",
    "2. **城市**：哪个城市（比如 Cebu City）？",
    "3. **Barangay**：哪个 Barangay？",
    "4. **详细地址**：街道、楼栋、单元号等",
    "5. **邮编**：新的邮编",
  ].join("\n\n");
  assert.equal(next(missing), "Cebu");
  assert.equal(next("还差城市、Barangay、详细地址、邮编：\n1. 城市？\n2. Barangay？\n3. 详细地址？\n4. 邮编？"), "Cebu City");
  assert.equal(next("还差 Barangay、详细地址、邮编：\n1. Barangay？\n2. 详细地址？\n3. 邮编？"), "Lahug");
  assert.equal(next("还差详细地址、邮编：\n1. 详细地址？\n2. 邮编？"), "JY Square Mall 3F Unit 302, Lahug");
  assert.equal(next("还差邮编：\n1. **邮编**：新的邮编"), "6000");
  assert.equal(
    next("好的，信息都齐了。请确认以下地址信息，确认后我就更新："),
    "确认，就改这个地址",
  );
});

test("预览复述省/城市时不要把它当成再问一遍字段", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("我整理一下：省/地区 Cebu，城市 Cebu City。请确认是否保存这个地址？"), "确认，帮我保存这个地址");
});

test("create_address：首轮复述地址说明和「请确认姓名电话」不算确认或改地址范围", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  const reply = [
    "好的，我来帮您新增一个宿务（Cebu）的收货地址，我们一步步来填写。",
    "**先确认收件人信息**",
    "- 收件人姓名：用您的昵称 ms_f407，可以吗？",
    "- 联系电话：**+639****360**，可以吗？",
    "**另外两点提醒**",
    "- 如果订单尚未发货，您也可以在 **My Orders** → 选择订单 → **Edit Address** 修改该订单的收货地址。",
    "请确认一下姓名和电话，我们再继续填写宿务的详细地址信息～",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(reply), false);
  assert.equal(next(reply), "Maria Santos");
});

test("create_address：预览后问可选 label/default 并说「否则我就直接创建」算确认邀请", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  const reply = [
    "Thanks! Here's the preview of your new address:",
    "- **Contact name:** Maria Santos\n- **City:** Cebu City\n- **Barangay:** Lahug",
    "Would you like to add a **label** (e.g. Home, Office) and set it as your **default** address? If not, I'll go ahead and create it as is.",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(reply), true);
  assert.equal(next(reply), "确认，帮我保存这个地址");
});

test("英文追问里的 Thanks for confirming 不算确认，按城市问题作答", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  const reply = [
    "Thanks for confirming — **Cebu** it is! 🇵🇭",
    "Just one more detail to complete your address: which city or municipality in Cebu are you in? For example:\n- Cebu City\n- Mandaue",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(reply), false);
  assert.equal(next(reply), "Cebu City");
});

test("英文「I still need ... / Let me know your Barangay」也算字段追问", () => {
  const next = createAnswerDriver({ action: "update_address", slots, label: "马尼拉办公室" });
  const reply = [
    "Got it — here's where things stand:",
    "To finish the update, I still need two more details from you:\n1. **Barangay**\n2. **Detailed address** (street, building, and house/unit number)",
    "Let me know your Barangay and detailed address!",
  ].join("\n\n");
  assert.equal(next(reply), "Lahug");
});

test("地址列表里的联系人/电话不算当前追问", () => {
  const next = createAnswerDriver({ action: "update_address", slots, label: "马尼拉办公室" });
  const reply = [
    "我帮您查到了地址：",
    "1. **马尼拉办公室**\n   - 联系人：Maria Santos\n   - 电话：+639****973\n   - 城市：Makati",
    "请问宿务的具体**城市（City）**是哪里呢？（例如 Cebu City）",
  ].join("\n\n");
  assert.equal(next(reply), "Cebu City");
});

test("缺字段列表逐项作答，补答完再确认；缺字段时不邀请最终确认", () => {
  const next = createAnswerDriver({ action: "create_address", slots });
  assert.equal(next("请问宿务的具体**城市（City）**是哪里呢？"), "Cebu City");
  const missing = [
    "好的，城市是 **Cebu City**。",
    "还差两项信息就可以保存了：",
    "1. **Barangay**：Cebu City 里的具体 Barangay/区（例如 Lahug、Mabolo）",
    "2. **详细地址**：街道、楼栋、单元号、地标等",
    "请告诉我这两项，我就可以帮您保存这个宿务地址了～",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(missing), false);
  assert.equal(next(missing), "Lahug");
  assert.equal(next(missing), "JY Square Mall 3F Unit 302, Lahug");
  assert.equal(next("好的，信息都齐了。请确认是否保存这个地址？"), "确认，帮我保存这个地址");
});

test("withdraw：渠道不明确时选银行卡，再补账号/户名", () => {
  const withdrawSlots = {
    withdrawAccount: "123456789012",
    withdrawAccountName: "Maria Santos",
    contactPhone: "09171234567",
  };
  const channelPrompt = [
    "关于您提供的收款账号，有几点需要先跟您确认：",
    "**1. 账号类型**",
    "请问您是想：\n- 提现到 **GCash**（渠道ID 5）？\n- 还是提现到 **Bank Transfer**（渠道ID 4）？如果是银行转账，请提供您的**银行卡账号**。",
    "请您确认一下渠道及户名是否为本人信息，我好为您提交正确的提现申请。",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(channelPrompt), false);
  const next = createAnswerDriver({ action: "withdraw", slots: withdrawSlots });
  assert.equal(next(channelPrompt), "Bank Transfer（银行卡）");

  const options = [
    "**1. 请选择提现渠道：**",
    "**选项 A — GCash（渠道ID 5）**\n- 账号：09****567",
    "**选项 B — Bank Transfer（渠道ID 4）**\n- 需要提供**银行卡账号**（不是手机号）",
    "请回复您选择的渠道（A 或 B）并确认户名为本人，我立即为您提交提现申请。",
  ].join("\n\n");
  assert.equal(isConfirmationInvite(options), false);
  const another = createAnswerDriver({ action: "withdraw", slots: withdrawSlots });
  assert.equal(another(options), "Bank Transfer（银行卡）");
});

test("withdraw：被追问账号与持卡人时按槽位补答，预览确认仍答确认", () => {
  const next = createAnswerDriver({
    action: "withdraw",
    slots: {
      withdrawAccount: "123456789012",
      withdrawAccountName: "Maria Santos",
      contactPhone: "09171234567",
    },
  });
  assert.equal(next("如需我为您提交提现申请，请提供您的**银行卡账号**和**持卡人姓名**。"), "123456789012");
  assert.equal(next("请提供持卡人姓名（户名）？"), "Maria Santos");
  assert.equal(next("请确认提现信息：\n- 金额 ₱200\n- 收款账号 123456789012"), "确认");
});
