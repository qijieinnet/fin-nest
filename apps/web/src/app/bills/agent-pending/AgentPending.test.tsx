import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "@/lib/api";
import { usePendingCounts } from "@/lib/data/agent-tokens";
import { AgentRequestDetail } from "./AgentRequestDetail";
import { routes } from "@/lib/route/routes";
import { pendingMenuItems } from "../_components/pendingMenuItems";
import { PendingBillsScreen } from "../pending/PendingBillsScreen";

vi.mock("@/providers", () => ({
  useLedger: () => ({ ledgerId: "book", currentLedger: { id: "book" } }),
  useToast: () => ({ showToast: vi.fn() }),
  useConfirm: () => async () => true,
  useDecimalPlaces: () => 2,
}));
vi.mock("@/lib/route/useAppRouter", () => ({
  useAppRouter: () => ({ push: navigate, replace: navigate, back: navigate }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiRequest: vi.fn(),
}));

const navigate = vi.fn();

function Menu() {
  const items = pendingMenuItems(usePendingCounts("book"), navigate);
  return items.map((item) => (
    <button key={item.label} onClick={item.onSelect}>
      {item.label} {item.description}
    </button>
  ));
}

function setup(agent: boolean) {
  const draft = {
    type: "expense",
    createdAt: "2026-01-04T12:00:00Z",
    scheduledFor: "2026-01-01",
    amountMicros: "1000000",
    status: "pending",
  };
  let rows = [
    { ...draft, source: "auto_rule", id: "rule", note: "定时支出" },
    { ...draft, source: "agent", id: "draft", note: "午餐", sourceLabel: "助手" },
  ];
  let requests = [
    {
      id: "change",
      createdAt: "2026-01-04T10:00:00Z",
      kind: "account.adjust",
      sourceLabel: "助手",
      summary: {
        target: { account: "理财" },
        rows: [{ field: "balance", before: "1000000", after: "2000000", currency: "CNY" }],
      },
    },
  ];
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.endsWith("/auto-pending-transactions")) return rows;
    if (path.endsWith("/agent-change-requests")) return requests;
    if (path.endsWith("/confirm-batch")) {
      const { pendingIds } = options?.body as { pendingIds: string[] };
      rows = rows.filter((row) => !pendingIds.includes(row.id));
    }
    if (path.endsWith("/change/approve")) requests = [];
    return [];
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Menu />
      <PendingBillsScreen agent={agent} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("合并草稿与余额调整，批量只确认草稿，逐条批准后清空红点并保留入口", async () => {
  setup(true);
  fireEvent.click(await screen.findByText("智能体待确认 2 条待确认"));
  expect(navigate).toHaveBeenCalledWith(routes.agentPending);
  expect(await screen.findByText("理财")).toBeVisible();
  expect(screen.getByText("午餐")).toBeVisible();
  expect(document.querySelectorAll(".biz-transaction-group")).toHaveLength(1);
  expect(document.querySelector(".biz-transaction-row")).toHaveTextContent("午餐");
  fireEvent.click(screen.getByText("理财"));
  expect(navigate).toHaveBeenCalledWith(routes.agentRequest("change"));
  expect(screen.queryByText("定时支出")).toBeNull();
  fireEvent.click(screen.getByText("确认全部草稿"));
  await screen.findByText("智能体待确认 1 条待确认");
  expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining("/confirm-batch"), {
    method: "POST",
    body: { pendingIds: ["draft"] },
  });
  expect(screen.queryByText("午餐")).toBeNull();
  fireEvent.click(screen.getByText("确认"));
  await screen.findByText("暂无待确认");
  expect(screen.getByRole("button", { name: "智能体待确认" })).toBeVisible();
  expect(screen.getByText("待确认 1 条待入账")).toBeVisible();
});

it("定时记账列表和全部确认都排除智能体", async () => {
  setup(false);
  await screen.findByText("定时支出");
  expect(screen.queryByText("午餐")).toBeNull();
  expect(screen.queryByText("调整余额")).toBeNull();
  fireEvent.click(screen.getByText("全部确认"));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining("/confirm-batch"), {
      method: "POST",
      body: { pendingIds: ["rule"] },
    }),
  );
  await screen.findByText("暂无待确认");
  expect(screen.getByText("智能体待确认 2 条待确认")).toBeVisible();
});

it("账户申请详情显示前后值、理由，驳回只调用该申请的接口", async () => {
  const client = new QueryClient();
  const request = {
    id: "edit",
    kind: "update_account",
    sourceLabel: "助手",
    createdAt: "2026-01-04T10:00:00Z",
    reason: "区分产品",
    summary: {
      target: { name: "投资" },
      rows: [{ field: "name", before: "投资", after: "稳健理财" }],
    },
  };
  vi.mocked(apiRequest).mockImplementation(async (path) =>
    path.endsWith("/agent-change-requests") ? [request] : [],
  );
  render(
    <QueryClientProvider client={client}>
      <AgentRequestDetail requestId="edit" />
    </QueryClientProvider>,
  );
  await screen.findByText("修改账户");
  expect(screen.getByText("稳健理财")).toBeVisible();
  expect(screen.getByText("区分产品")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "驳回" }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      expect.stringContaining("/agent-change-requests/edit/reject"),
      { method: "POST" },
    ),
  );
  expect(apiRequest).not.toHaveBeenCalledWith(
    expect.stringContaining("/approve"),
    expect.anything(),
  );
});
