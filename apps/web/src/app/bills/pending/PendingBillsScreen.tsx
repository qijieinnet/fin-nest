"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { EmptyState, LoadingState } from "@/components/business";
import { Button, IconButton, MobileAppShell, MobilePage } from "@/components/ui";
import {
  apiRequest,
  getApiErrorMessage,
  ledgerApiPath,
  type AutoPendingTransaction,
} from "@/lib/api";
import { usePendingAgentChangeRequests } from "@/lib/data/agent-tokens";
import { useAccounts, useAutoPending, useCategories } from "@/lib/data/records";
import { queryKeys } from "@/lib/query/query-keys";
import { routes } from "@/lib/route/routes";
import { useAppRouter } from "@/lib/route/useAppRouter";
import { useConfirm, useLedger, useToast } from "@/providers";
import { AgentPendingList } from "../agent-pending/AgentPendingList";
import { DeletePendingConfirmDialog } from "./DeletePendingConfirmDialog";
import { PendingTransactionList } from "./PendingTransactionList";
import { t } from "@/lib/i18n";

export function PendingBillsScreen({ agent = false }: { agent?: boolean }) {
  const router = useAppRouter();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { ledgerId } = useLedger();
  const { showToast } = useToast();

  const [pendingDelete, setPendingDelete] = useState<AutoPendingTransaction | null>(null);

  const pendingQuery = useAutoPending(ledgerId, agent ? "agent" : "auto_rule");
  const requestsQuery = usePendingAgentChangeRequests(agent ? ledgerId : null);
  const accountsQuery = useAccounts(ledgerId);
  const categoriesQuery = useCategories(ledgerId);

  const pending = pendingQuery.data ?? [];
  const requests = agent ? (requestsQuery.data ?? []) : [];
  const total = pending.length + requests.length;
  const error =
    pendingQuery.error ?? requestsQuery.error ?? accountsQuery.error ?? categoriesQuery.error;
  const accounts = accountsQuery.data ?? [];
  const categories = categoriesQuery.data ?? [];
  const loading =
    pendingQuery.isPending ||
    (agent && requestsQuery.isPending) ||
    accountsQuery.isPending ||
    categoriesQuery.isPending;

  const invalidatePending = async () => {
    if (!ledgerId) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.autoPending(ledgerId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reminderSummary(ledgerId) }),
    ]);
  };

  const invalidateAfterConfirm = async () => {
    if (!ledgerId) return;
    await Promise.all([
      invalidatePending(),
      queryClient.invalidateQueries({ queryKey: ["ledger", ledgerId, "transactions"] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts(ledgerId) }),
      queryClient.invalidateQueries({ queryKey: ["ledger", ledgerId, "budget-progress"] }),
      queryClient.invalidateQueries({ queryKey: ["ledger", ledgerId, "stats"] }),
    ]);
  };

  const confirmPending = useMutation({
    mutationFn: (pendingId: string) =>
      apiRequest(ledgerApiPath(ledgerId!, `/auto-pending-transactions/${pendingId}/confirm`), {
        method: "POST",
      }),
    onSuccess: async () => {
      await invalidateAfterConfirm();
      showToast({ tone: "success", message: t("已确认入账") });
    },
  });

  const confirmBatch = useMutation({
    mutationFn: (pendingIds: string[]) =>
      apiRequest(ledgerApiPath(ledgerId!, "/auto-pending-transactions/confirm-batch"), {
        method: "POST",
        body: { pendingIds },
      }),
    onSuccess: async () => {
      await invalidateAfterConfirm();
      showToast({
        tone: "success",
        message: agent ? t("草稿已确认入账") : t("待确认记录已全部入账"),
      });
    },
  });

  const deletePending = useMutation({
    mutationFn: (pendingId: string) =>
      apiRequest<void>(ledgerApiPath(ledgerId!, `/auto-pending-transactions/${pendingId}`), {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await invalidatePending();
      showToast({ tone: "success", message: agent ? t("已驳回") : t("已删除这条待确认") });
      setPendingDelete(null);
    },
  });

  const busy = confirmPending.isPending || confirmBatch.isPending || deletePending.isPending;

  const goBack = () => {
    if (window.history.length > 1) {
      router.back();
    } else {
      router.push(routes.bills);
    }
  };

  const openPendingEditor = (item: AutoPendingTransaction) => {
    router.push(routes.billPendingEdit(item.id));
  };

  // 批量接口一次最多 100 笔，变更申请只能逐条核对并批准。
  const batchButton =
    pending.length > 0 && pending.length <= 100 && !error ? (
      <Button
        className="!h-9 !px-3 !text-sm"
        disabled={busy}
        onClick={async () => {
          if (
            agent &&
            !(await confirm({
              title: t("确认全部{count}笔草稿？", { count: pending.length }),
              message: t("只会将记账草稿入账，其他申请仍需逐条确认。"),
              confirmText: t("确认"),
            }))
          )
            return;
          confirmBatch.mutate(pending.map((item) => item.id));
        }}
        variant="primary"
      >
        {agent ? t("确认全部草稿") : t("全部确认")}
      </Button>
    ) : null;

  const listProps = {
    accounts,
    busy,
    categories,
    items: pending,
    onConfirm: (item: AutoPendingTransaction) => confirmPending.mutate(item.id),
    onDelete: setPendingDelete,
    onEdit: openPendingEditor,
    onOpen: (item: AutoPendingTransaction) => router.push(routes.billPending(item.id)),
  };

  return (
    <MobileAppShell>
      <MobilePage
        action={batchButton}
        description={agent ? undefined : t("定时记账生成的记录，确认后才会正式入账")}
        leading={
          <IconButton
            icon={<ChevronLeft size={24} strokeWidth={2.3} />}
            label={t("返回")}
            onClick={goBack}
          />
        }
        title={agent ? t("智能体待确认") : t("待确认")}
      >
        {error ? (
          <div className="flex flex-col items-center gap-3 py-10">
            <p className="text-sm text-[var(--color-text-muted)]">{getApiErrorMessage(error)}</p>
            <Button
              variant="secondary"
              onClick={() => {
                void pendingQuery.refetch();
                if (agent) void requestsQuery.refetch();
                void accountsQuery.refetch();
                void categoriesQuery.refetch();
              }}
            >
              {t("重试")}
            </Button>
          </div>
        ) : loading ? (
          <LoadingState rows={4} title={t("加载待确认记录")} />
        ) : total === 0 ? (
          <div className="mt-10">
            <EmptyState
              message={
                agent
                  ? t("智能体提交的记账草稿和变更申请会显示在这里。")
                  : t("定时记账到期后会在这里生成待确认记录。")
              }
              title={t("暂无待确认")}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-3 pb-6">
            {agent ? (
              <AgentPendingList {...listProps} requests={requests} />
            ) : (
              <PendingTransactionList {...listProps} />
            )}
          </div>
        )}
      </MobilePage>

      <DeletePendingConfirmDialog
        agent={agent}
        deleting={deletePending.isPending}
        onCancel={() => {
          if (!deletePending.isPending) setPendingDelete(null);
        }}
        onConfirm={() => {
          if (pendingDelete && !deletePending.isPending) deletePending.mutate(pendingDelete.id);
        }}
        open={Boolean(pendingDelete)}
      />
    </MobileAppShell>
  );
}
