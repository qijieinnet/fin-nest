import assert from "node:assert/strict";
import { test } from "node:test";
import { ReminderSchedulerService } from "../dist/notifications/reminder-scheduler.service.js";

const input = { agentTokenId: "agent", ledgerId: "book", since: new Date("2026-01-01") };
const draft = {
  id: "draft",
  sourceLabel: "助手",
  scheduledFor: input.since,
  type: "expense",
  amountMicros: 1500000n,
  note: "午餐",
};
const request = {
  id: "change",
  sourceLabel: "助手",
  kind: "account.adjust",
  summary: { target: { account: "投资" }, rows: [{ field: "balance", after: "5000000" }] },
};

async function notify(drafts, requests, member = true) {
  const sent = [];
  const find =
    (rows, source) =>
    async ({ where }) => {
      assert.deepEqual(where, {
        ledgerId: "book",
        agentTokenId: "agent",
        status: "pending",
        createdAt: { gte: input.since },
        ...(source ? { source } : {}),
      });
      return rows;
    };
  const client = {
    autoPendingTransaction: { findMany: find(drafts, "agent") },
    agentChangeRequest: { findMany: find(requests) },
    agentToken: { findUnique: async () => ({ userId: "owner" }) },
    ledger: { findUnique: async () => ({ name: "账本", currency: "CNY", amountDecimalPlaces: 2 }) },
  };
  const recipient = {
    ledgerIds: new Set(member ? ["book"] : []),
    targets: [
      { channel: "feishu", targetRef: "open-id" },
      { channel: "webpush", targetRef: "owner" },
    ],
  };
  const service = new ReminderSchedulerService(
    { client },
    {
      enqueue: async (message) => {
        sent.push(message);
        return true;
      },
    },
    {
      resolve: async (ids) => {
        assert.deepEqual(ids, ["owner"]);
        return new Map([["owner", recipient]]);
      },
    },
  );
  const result = await service.enqueueForAgentDrafts(input);
  assert.equal(result.enqueued, sent.length);
  return sent;
}

test("同一批草稿和变更每个渠道只发一份，进入统一列表处理", async () => {
  const sent = await notify([draft], [request]);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].occurrenceKey, sent[1].occurrenceKey);
  assert.notEqual(sent[0].dedupeKey, sent[1].dedupeKey);
  for (const { payload, sourceType } of sent) {
    assert.equal(sourceType, "agent_request");
    assert.equal(payload.title, "智能体待确认 · 2 条");
    assert.equal(payload.actions, undefined);
    assert.match(JSON.stringify(payload.fields), /午餐/);
    assert.match(JSON.stringify(payload.fields), /投资/);
  }
});

test("单笔草稿与单笔申请走相同入口，处理完或已退出账本不推送", async () => {
  for (const sent of [await notify([draft], []), await notify([], [request])]) {
    assert.equal(sent[0].sourceType, "agent_request");
    assert.equal(sent[0].payload.kind, "agent_pending");
    assert.equal(sent[0].payload.actions, undefined);
  }
  assert.deepEqual(await notify([], []), []);
  assert.deepEqual(await notify([draft], [request], false), []);
});

test("业务申请在同一条通知中显示操作和对象，不泄露工具名", async () => {
  const [message] = await notify(
    [draft],
    [
      request,
      {
        ...request,
        id: "rename",
        kind: "update_account",
        summary: { target: { name: "理财账户" } },
      },
    ],
  );
  assert.equal(message.payload.title, "智能体待确认 · 3 条");
  const body = JSON.stringify(message.payload.fields);
  assert.match(body, /修改账户/);
  assert.match(body, /理财账户/);
  assert.doesNotMatch(body, /update_account/);
});
