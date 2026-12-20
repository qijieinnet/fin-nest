"use client";

import {
  Check,
  Pencil,
  X,
  Wallet,
  CalendarDays,
  Package,
  ShieldCheck,
  Receipt,
  ChartPie,
  Repeat,
} from "lucide-react";
import {
  originalAmountProps,
  SwipeActionRow,
  TransactionGroup,
  TransactionRow,
} from "@/components/business";
import type { AgentChangeRequest, AutoPendingTransaction } from "@/lib/api";
import { t } from "@/lib/i18n";
import { routes } from "@/lib/route/routes";
import { useAppRouter } from "@/lib/route/useAppRouter";
import { dayLabel } from "../_components/bill-utils";
import {
  pendingRowProps,
  type PendingTransactionListProps,
} from "../pending/PendingTransactionList";
import { operationLabel, sideLabel, targetLine, useRequestDecision } from "./requests";

type Entry = AgentChangeRequest | AutoPendingTransaction;

function groupBySubmission(entries: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const date = new Date(entry.createdAt);
    const key = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((n) => String(n).padStart(2, "0"))
      .join("-");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  return Array.from(groups);
}

function requestIcon(kind: string) {
  if (kind.includes("account")) return Wallet;
  if (kind.includes("insurance")) return ShieldCheck;
  if (kind.includes("subscription")) return Repeat;
  if (kind.includes("item")) return Package;
  if (kind.includes("budget")) return ChartPie;
  if (kind.includes("plan")) return CalendarDays;
  return Receipt;
}

export function AgentPendingList({
  requests,
  items,
  accounts,
  categories,
  busy,
  onConfirm,
  onDelete,
  onEdit,
  onOpen,
}: PendingTransactionListProps & { requests: AgentChangeRequest[] }) {
  const router = useAppRouter();
  const decision = useRequestDecision();
  const groups = groupBySubmission([...requests, ...items]);
  return (
    <div className="bill-list-shell agent-pending-list flex flex-col gap-5">
      {groups.map(([date, rows]) => (
        <TransactionGroup dateLabel={dayLabel(date)} key={date}>
          {rows.map((item) => {
            const request = "kind" in item;
            const agent = item.sourceLabel
              ? t("智能体「{name}」", { name: item.sourceLabel })
              : t("智能体");
            const draft = request ? null : pendingRowProps(item, accounts, categories);
            const Icon = request ? requestIcon(item.kind) : Receipt;
            const disabled = busy || decision.busy;
            return (
              <SwipeActionRow
                key={item.id}
                leadingActions={[
                  {
                    icon: <Check size={20} />,
                    label: t("确认"),
                    tone: "primary",
                    onClick: () => {
                      if (disabled) return;
                      if (request) void decision.act(item, "approve");
                      else onConfirm(item);
                    },
                  },
                ]}
                actions={[
                  ...(!request
                    ? [
                        {
                          icon: <Pencil size={20} />,
                          label: t("编辑"),
                          onClick: () => onEdit(item),
                        },
                      ]
                    : []),
                  {
                    icon: <X size={20} />,
                    label: t("驳回"),
                    tone: "danger",
                    onClick: () => {
                      if (disabled) return;
                      if (request) void decision.act(item, "reject");
                      else onDelete(item);
                    },
                  },
                ]}
              >
                {request ? (
                  <TransactionRow
                    icon={<Icon size={18} className="text-[var(--color-tint)]" />}
                    title={operationLabel(item)}
                    personName={targetLine(item)}
                    description={agent}
                    amountMicros={null}
                    side={
                      <strong className="max-w-full min-w-0 truncate text-base font-bold tabular-nums">
                        {sideLabel(item)}
                      </strong>
                    }
                    onClick={() => router.push(routes.agentRequest(item.id))}
                  />
                ) : (
                  <TransactionRow
                    {...draft!}
                    {...originalAmountProps(item)}
                    personName={draft?.description}
                    description={agent}
                    onClick={() => onOpen(item)}
                  />
                )}
              </SwipeActionRow>
            );
          })}
        </TransactionGroup>
      ))}
    </div>
  );
}
