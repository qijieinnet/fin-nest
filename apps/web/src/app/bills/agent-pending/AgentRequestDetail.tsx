"use client";

import { Check, ChevronLeft, X } from "lucide-react";
import { LoadingState } from "@/components/business";
import { Button, IconButton, MobileAppShell, MobilePage } from "@/components/ui";
import { getApiErrorMessage } from "@/lib/api";
import { usePendingAgentChangeRequests } from "@/lib/data/agent-tokens";
import { currentIntlLocale, t } from "@/lib/i18n";
import { routes } from "@/lib/route/routes";
import { useAppRouter } from "@/lib/route/useAppRouter";
import { useLedger } from "@/providers";
import { ReadonlyCard, ReadonlyRow } from "../_components/ReadonlyCard";
import {
  fieldLabels,
  operationLabel,
  rowValue,
  targetLine,
  useRequestDecision,
  warning,
} from "./requests";

export function AgentRequestDetail({ requestId }: { requestId: string }) {
  const { ledgerId } = useLedger();
  const router = useAppRouter();
  const close = () =>
    window.history.length > 1 ? router.back() : router.replace(routes.agentPending);
  const { busy, act } = useRequestDecision(close);
  const query = usePendingAgentChangeRequests(ledgerId);
  const request = query.data?.find((row) => row.id === requestId);
  return (
    <MobileAppShell>
      <MobilePage
        title={t("待确认详情")}
        leading={
          <IconButton
            label={t("返回")}
            icon={<ChevronLeft size={24} strokeWidth={2.3} />}
            onClick={close}
          />
        }
      >
        {query.isPending ? (
          <LoadingState rows={5} title={t("加载待确认记录")} />
        ) : query.error ? (
          <div className="py-10 text-center">
            <p>{getApiErrorMessage(query.error)}</p>
            <Button onClick={() => void query.refetch()}>{t("重试")}</Button>
          </div>
        ) : !request ? (
          <p className="py-10 text-center text-sm text-[var(--color-text-muted)]">
            {t("待确认记录不存在或已处理。")}
          </p>
        ) : (
          <div className="bill-detail">
            <div className="bill-detail__cards">
              <ReadonlyCard>
                <ReadonlyRow label={t("申请内容")} value={operationLabel(request)} />
                <ReadonlyRow label={t("申请对象")} value={targetLine(request)} />
              </ReadonlyCard>
              {request.summary.rows.length > 0 && (
                <ReadonlyCard>
                  {request.summary.rows.map((row) => (
                    <ReadonlyRow
                      key={row.field}
                      className="bill-detail__readonly-row--multiline"
                      label={fieldLabels[row.field] ?? row.field}
                      value={
                        <>
                          {row.before != null && (
                            <>
                              <span className="text-[var(--color-text-muted)] line-through">
                                {rowValue(row, "before")}
                              </span>
                              {" → "}
                            </>
                          )}
                          <span>{rowValue(row, "after")}</span>
                        </>
                      }
                    />
                  ))}
                </ReadonlyCard>
              )}
              <ReadonlyCard>
                <ReadonlyRow label={t("智能体")} value={request.sourceLabel || t("智能体")} />
                <ReadonlyRow
                  label={t("提交时间")}
                  value={new Date(request.createdAt).toLocaleString(currentIntlLocale(), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                />
                {request.reason && (
                  <ReadonlyRow
                    className="bill-detail__readonly-row--multiline"
                    label={t("申请理由")}
                    value={request.reason}
                  />
                )}
              </ReadonlyCard>
            </div>
            <section className="bill-detail__delete">
              {warning(request) && <p>{warning(request)}</p>}
              <Button
                disabled={busy}
                icon={<Check size={18} />}
                onClick={() => void act(request, "approve")}
                variant="primary"
              >
                {t("确认")}
              </Button>
              <Button
                className="bill-detail__delete-button"
                disabled={busy}
                icon={<X size={18} />}
                onClick={() => void act(request, "reject")}
                variant="danger"
              >
                {t("驳回")}
              </Button>
            </section>
          </div>
        )}
      </MobilePage>
    </MobileAppShell>
  );
}
