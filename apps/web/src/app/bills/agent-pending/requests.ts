import { AGENT_OPERATION_LABELS, isAgentOperation } from "@fin-nest/shared";
import { getApiErrorMessage, type AgentChangeRequest, type AgentChangeSummaryRow } from "@/lib/api";
import { useDecideAgentChangeRequest } from "@/lib/data/agent-tokens";
import { localized, msg, t } from "@/lib/i18n";
import { formatDetailMoney } from "@/lib/money";
import { useConfirm, useLedger, useToast } from "@/providers";

const originalLabels = localized({
  "transaction.update": msg("修改交易"),
  "transaction.delete": msg("删除交易"),
  "account.adjust": msg("调整余额"),
});

export function operationLabel({ kind }: AgentChangeRequest) {
  return isAgentOperation(kind) ? t(AGENT_OPERATION_LABELS[kind]) : originalLabels[kind];
}

export const fieldLabels: Record<string, string> = localized({
  amount: msg("金额"),
  occurredOn: msg("日期"),
  category: msg("分类"),
  account: msg("账户"),
  fromAccount: msg("转出账户"),
  toAccount: msg("转入账户"),
  person: msg("人员"),
  balance: msg("余额"),
  adjustKind: msg("调整类型"),
  name: msg("名称"),
  icon: msg("图标"),
  type: msg("类型"),
  personId: msg("归属人员"),
  includeInNetWorth: msg("计入净资产"),
  creditLimitMicros: msg("信用额度"),
  counterparty: msg("往来对象"),
  dueDate: msg("约定归还日"),
  billDay: msg("账单日"),
  repayDay: msg("还款日"),
  currency: msg("币种"),
  balanceMicros: msg("初始余额"),
  typeId: msg("物品类型"),
  purchasePriceMicros: msg("购买价"),
  purchaseDate: msg("购买日期"),
  expectedYears: msg("预计使用年限"),
  note: msg("备注"),
  scrappedAt: msg("已报废或转卖"),
  scrapDate: msg("报废日期"),
  sellPriceMicros: msg("转卖价"),
  categoryId: msg("分类"),
  provider: msg("服务商"),
  planName: msg("套餐名称"),
  priceMicros: msg("费用"),
  billingCycle: msg("计费周期"),
  paymentMethod: msg("支付方式"),
  autoRenew: msg("自动续费"),
  startDate: msg("开始日期"),
  nextRenewalDate: msg("下次续费日"),
  terminatedAt: msg("已终止"),
  insuredPersonIds: msg("被保人"),
  insurer: msg("保险公司"),
  method: msg("投保方式"),
  policyNo: msg("保单号"),
  coverageMicros: msg("保额"),
  premiumMicros: msg("保费"),
  premiumFreq: msg("缴费频率"),
  periods: msg("缴费期数"),
  renewal: msg("续保方式"),
  coverageDesc: msg("保障内容"),
  endDate: msg("结束日期"),
  reminders: msg("提醒设置"),
  kind: msg("收支类型"),
  metric: msg("目标类型"),
  limitAmountMicros: msg("目标金额"),
  limitCount: msg("目标次数"),
  repeatRule: msg("重复周期"),
  foresightEnabled: msg("预知"),
  periodConfirmEnabled: msg("周期确认"),
  stoppedAt: msg("已停止"),
  enabled: msg("启用预算"),
  totalAmountMicros: msg("月度总预算"),
  amountMicros: msg("分类预算"),
  categoryIds: msg("一级分类"),
  subcategoryIds: msg("二级分类"),
  personIds: msg("人员"),
  accountIds: msg("账户"),
  createdByIds: msg("记账人"),
  noteContains: msg("备注包含"),
});
const choices: Record<string, string> = localized({
  savings: msg("储蓄"),
  credit: msg("信用"),
  invest: msg("投资"),
  receivable: msg("可收回"),
  payable: msg("需归还"),
  medical: msg("医疗险"),
  critical: msg("重疾险"),
  life: msg("寿险"),
  accident: msg("意外险"),
  car: msg("车险"),
  property: msg("财产险"),
  other: msg("其他"),
  monthly: msg("每月"),
  yearly: msg("每年"),
  quarterly: msg("每季度"),
  weekly: msg("每周"),
  custom: msg("自定义"),
  once: msg("单次"),
  auto: msg("自动"),
  manual: msg("手动"),
  year: msg("年缴"),
  month: msg("月缴"),
  single: msg("趸缴"),
  amount: msg("金额"),
  count: msg("次数"),
  expense: msg("支出"),
  income: msg("收入"),
  transfer: msg("转账"),
  principal: msg("本金存取"),
  revaluation: msg("市值涨跌"),
});
const units: Record<string, string> = localized({
  day: msg("天"),
  week: msg("周"),
  month: msg("月"),
  year: msg("年"),
});
const money = (field: string) =>
  field === "amount" || field === "balance" || field.endsWith("Micros");

export function rowValue(row: AgentChangeSummaryRow, side: "before" | "after") {
  const value = row[side];
  if (!value) return t("空");
  if (money(row.field))
    return formatDetailMoney(
      value,
      side === "before" ? (row.beforeCurrency ?? row.currency) : row.currency,
    );
  if (
    [
      "adjustKind",
      "type",
      "metric",
      "kind",
      "repeatRule",
      "billingCycle",
      "premiumFreq",
      "renewal",
    ].includes(row.field)
  )
    return choices[value] ?? value;
  if (
    [
      "includeInNetWorth",
      "autoRenew",
      "foresightEnabled",
      "periodConfirmEnabled",
      "enabled",
      "scrappedAt",
      "terminatedAt",
      "stoppedAt",
    ].includes(row.field)
  )
    return value === "true" ? t("是") : t("否");
  if (row.field === "reminders") {
    const schedules = JSON.parse(value) as [number, string, string, string][];
    return schedules
      .map(([count, unit, time, users]) =>
        [t("提前{count}{unit}", { count, unit: units[unit] }), time, users]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n");
  }
  return value;
}

export function targetLine(request: AgentChangeRequest) {
  const target = request.summary.target;
  if (request.kind === "set_monthly_budget") return t("月度总预算");
  if (isAgentOperation(request.kind))
    return [target.account, target.name].filter(Boolean).join(" / ") || operationLabel(request);
  if (request.kind === "account.adjust")
    return [target.account, target.subAccount].filter(Boolean).join(" / ");
  return [
    target.occurredOn,
    target.type && choices[target.type],
    target.amountMicros && formatDetailMoney(target.amountMicros, target.currency),
    target.category,
    target.note,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function sideLabel(request: AgentChangeRequest) {
  const { rows, target } = request.summary;
  const amount = rows.find((row) => money(row.field) && row.field !== "balanceMicros");
  if (amount) return rowValue(amount, amount.after === null ? "before" : "after");
  if (target.amountMicros) return formatDetailMoney(target.amountMicros, target.currency);
  const first = rows[0];
  if (!first) return "";
  if (request.kind.startsWith("create_")) {
    const type = rows.find((row) => row.field === "type" || row.field === "typeId");
    return type ? rowValue(type, "after") : t("新建");
  }
  return rows.length === 1 ? rowValue(first, "after") : t("{count}项变更", { count: rows.length });
}

export function warning(request: AgentChangeRequest) {
  switch (request.kind) {
    case "transaction.delete":
      return t("批准后这笔交易会被删除，账户流水随之冲正。");
    case "transaction.update":
      return t("批准后这笔交易会按对比中的内容修改，账户流水随之重算。");
    case "account.adjust":
      return t("批准后账户余额会改为申请中的金额，并生成一条余额调整记录。");
    case "update_plan":
      if (request.summary.rows.some((row) => ["startDate", "repeatRule"].includes(row.field)))
        return t("修改计划周期或开始日期会清除原有周期的确认记录和逐期额度。");
      if (request.summary.rows.some((row) => row.field === "metric"))
        return t("修改目标类型会清除原类型的逐期额度。");
  }
}

export function useRequestDecision(onDone?: () => void) {
  const { ledgerId } = useLedger();
  const decide = useDecideAgentChangeRequest(ledgerId);
  const confirm = useConfirm();
  const { showToast } = useToast();
  const act = async (request: AgentChangeRequest, action: "approve" | "reject") => {
    if (decide.isPending) return;
    const risk = warning(request);
    const destructive = [
      "transaction.delete",
      "delete_category_budget",
      "terminate_insurance",
      "terminate_subscription",
      "stop_plan",
      "scrap_item",
    ].includes(request.kind);
    if (action === "approve" && (risk || destructive)) {
      const ok = await confirm({
        title: t("确认{kind}", { kind: operationLabel(request) }),
        message: [
          targetLine(request),
          ...request.summary.rows.map((row) =>
            [
              fieldLabels[row.field],
              ...(row.before === null ? [] : [rowValue(row, "before"), "→"]),
              rowValue(row, "after"),
            ].join(" "),
          ),
          risk,
        ]
          .filter(Boolean)
          .join("\n"),
        confirmText: t("确认"),
        tone: destructive ? "danger" : undefined,
      });
      if (!ok) return;
    }
    try {
      await decide.mutateAsync({ requestId: request.id, action });
      showToast({
        tone: "success",
        message: action === "approve" ? t("已批准并执行") : t("已驳回"),
      });
      onDone?.();
    } catch (error) {
      showToast({ tone: "error", message: getApiErrorMessage(error) });
    }
  };
  return { act, busy: decide.isPending };
}
