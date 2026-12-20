import { Injectable } from "@nestjs/common";
import {
  currentMonthKey,
  monthRange,
  parseDateOnly,
  insuranceReminderDate,
  PrismaService,
  subscriptionReminderDate,
  todayKey,
} from "@fin-nest/backend";
import { Prisma } from "@fin-nest/db";
import { LedgersService } from "../ledgers/ledgers.service";
import {
  dateKey,
  indexPlanPeriods,
  lastConfirmedPeriodStart,
  matchesPending,
  matchesPlan,
  PendingRow,
  periodLimits,
  PlanPeriodRow,
  PlanRow,
  resolveDisplayPeriod,
  sumPendingAmount,
  sumTransactionAmount,
  TransactionRow,
} from "../plans/plan-matching";

export type ReminderSummary = {
  total: number;
  items: Record<string, number>;
};

@Injectable()
export class RemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgers: LedgersService,
  ) {}

  async summary(ledgerId: string, userId: string): Promise<ReminderSummary> {
    const role = await this.ledgers.assertMember(ledgerId, userId);
    const today = parseDateOnly(todayKey());
    const month = currentMonthKey();
    const { start: monthStart, end: monthEnd } = monthRange(month);

    const [
      pendingBySource,
      joinRequests,
      insuranceDue,
      subscriptionDue,
      plans,
      planPeriods,
      budgetSetting,
      categoryBudgets,
      monthExpenses,
      agentRequests,
    ] = await Promise.all([
      this.prisma.client.autoPendingTransaction.groupBy({
        by: ["source"],
        where: { ledgerId, status: "pending" },
        _count: true,
      }),
      role === "owner"
        ? this.prisma.client.ledgerJoinRequest.count({ where: { ledgerId, status: "pending" } })
        : 0,
      this.countInsurancesDue(ledgerId, today),
      this.countSubscriptionsDue(ledgerId, today),
      this.prisma.client.plan.findMany({ where: { ledgerId, archivedAt: null } }),
      this.prisma.client.planPeriod.findMany({ where: { ledgerId } }),
      this.prisma.client.budgetSetting.findUnique({ where: { ledgerId } }),
      this.prisma.client.categoryBudget.findMany({ where: { ledgerId } }),
      this.prisma.client.transaction.findMany({
        where: {
          ledgerId,
          deletedAt: null,
          type: "expense",
          occurredOn: { gte: monthStart, lt: monthEnd },
        },
      }),
      // 智能体提交、等待批准的变更申请（改/删已入账交易、调整余额）。
      this.prisma.client.agentChangeRequest.count({ where: { ledgerId, status: "pending" } }),
    ]);

    const periodsByPlan = groupPlanPeriods(planPeriods);
    const [planOverLimit, budgetOverLimit] = await Promise.all([
      this.countPlansOverLimit(ledgerId, plans, periodsByPlan, today),
      Promise.resolve(countBudgetsOverLimit(budgetSetting, categoryBudgets, monthExpenses)),
    ]);
    const planPendingConfirm = countPlansPendingConfirm(plans, periodsByPlan, today);

    const pendingCount = (source: string) =>
      pendingBySource.find((row) => row.source === source)?._count ?? 0;
    const items = omitZero({
      autoPending: pendingCount("auto_rule"),
      joinRequests,
      insuranceDue,
      subscriptionDue,
      planOverLimit,
      planPendingConfirm,
      budgetOverLimit,
      agentRequests: agentRequests + pendingCount("agent"),
    });
    return { total: Object.values(items).reduce((sum, count) => sum + count, 0), items };
  }

  /**
   * 保单只按用户配置的提醒计红点（镜像列 = 最早那一档）：已到提醒日、尚未过到期日。
   * 没配提醒的保单不计——不存在默认提醒。
   */
  private async countInsurancesDue(ledgerId: string, today: Date): Promise<number> {
    const rows = await this.prisma.client.insurance.findMany({
      where: {
        ledgerId,
        deletedAt: null,
        terminatedAt: null,
        remindLeadValue: { not: null },
        endDate: { gte: today },
      },
      select: { endDate: true, remindLeadValue: true, remindLeadUnit: true },
    });
    return rows.filter((row) => {
      const remindOn = insuranceReminderDate(row);
      return remindOn !== null && remindOn.getTime() <= today.getTime();
    }).length;
  }

  /**
   * 订阅只按用户配置的提醒计红点（镜像列 = 最早那一档）：已到提醒日、尚未过续费日。
   * 没配提醒的订阅不计——不存在默认提醒。
   */
  private async countSubscriptionsDue(ledgerId: string, today: Date): Promise<number> {
    const rows = await this.prisma.client.subscription.findMany({
      where: {
        ledgerId,
        deletedAt: null,
        terminatedAt: null,
        remindLeadValue: { not: null },
        nextRenewalDate: { gte: today },
      },
      select: {
        nextRenewalDate: true,
        billingCycle: true,
        remindLeadValue: true,
        remindLeadUnit: true,
      },
    });
    return rows.filter((row) => {
      const remindOn = subscriptionReminderDate(row);
      return remindOn !== null && remindOn.getTime() <= today.getTime();
    }).length;
  }

  private async countPlansOverLimit(
    ledgerId: string,
    plans: PlanRow[],
    periodsByPlan: Map<string, PlanPeriodRow[]>,
    today: Date,
  ): Promise<number> {
    let count = 0;
    for (const plan of plans) {
      const rows = periodsByPlan.get(plan.id) ?? [];
      // 超限看的是卡片正在显示的那一期：停在上一期时，红点也该跟着停在上一期的结果上。
      const { period } = resolveDisplayPeriod(plan, today, lastConfirmedPeriodStart(rows));
      if (plan.repeatRule === "once" && (today < period.start || today >= period.end)) continue;
      const limits = periodLimits(plan, indexPlanPeriods(rows).get(dateKey(period.start)));
      const [transactions, pending] = await Promise.all([
        this.prisma.client.transaction.findMany({
          where: {
            ledgerId,
            deletedAt: null,
            type: plan.kind,
            occurredOn: { gte: period.start, lt: period.end },
          },
        }),
        plan.foresightEnabled
          ? this.prisma.client.autoPendingTransaction.findMany({
              where: {
                ledgerId,
                status: "pending",
                type: plan.kind,
                scheduledFor: { gte: period.start, lt: period.end },
              },
            })
          : Promise.resolve([]),
      ]);
      if (isPlanOverLimit(plan, limits, transactions, pending, today)) count += 1;
    }
    return count;
  }
}

function groupPlanPeriods(rows: PlanPeriodRow[]): Map<string, PlanPeriodRow[]> {
  const grouped = new Map<string, PlanPeriodRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.planId);
    if (list) list.push(row);
    else grouped.set(row.planId, [row]);
  }
  return grouped;
}

/** 有几个计划停在「已结束但没确认」的周期上。已停止的计划由 resolveDisplayPeriod 统一排除。 */
function countPlansPendingConfirm(
  plans: PlanRow[],
  periodsByPlan: Map<string, PlanPeriodRow[]>,
  today: Date,
): number {
  return plans.filter((plan) => {
    const rows = periodsByPlan.get(plan.id) ?? [];
    return resolveDisplayPeriod(plan, today, lastConfirmedPeriodStart(rows)).awaitingConfirm;
  }).length;
}

function omitZero(values: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(values).filter(([, count]) => count > 0));
}

function countBudgetsOverLimit(
  setting: Prisma.BudgetSettingGetPayload<Record<string, never>> | null,
  categoryBudgets: Prisma.CategoryBudgetGetPayload<Record<string, never>>[],
  expenses: TransactionRow[],
): number {
  if (!setting?.enabled) return 0;
  const totalUsed = sumTransactionAmount(expenses);
  const categoryUsed = new Map<string, bigint>();
  for (const expense of expenses) {
    if (!expense.categoryId) continue;
    categoryUsed.set(
      expense.categoryId,
      (categoryUsed.get(expense.categoryId) ?? 0n) + expense.effectiveAmountMicros,
    );
  }
  let count = setting.totalAmountMicros && totalUsed > setting.totalAmountMicros ? 1 : 0;
  for (const budget of categoryBudgets) {
    if ((categoryUsed.get(budget.categoryId) ?? 0n) > budget.amountMicros) count += 1;
  }
  return count;
}

function isPlanOverLimit(
  plan: PlanRow,
  limits: { limitAmountMicros: bigint | null; limitCount: number | null },
  transactions: TransactionRow[],
  pending: PendingRow[],
  today: Date,
): boolean {
  const matched = transactions.filter((transaction) => matchesPlan(plan, transaction));
  const actual = matched.filter((transaction) => new Date(transaction.occurredOn) <= today);
  const futureConfirmed = plan.foresightEnabled
    ? matched.filter((transaction) => new Date(transaction.occurredOn) > today)
    : [];
  const pendingMatched = plan.foresightEnabled
    ? pending.filter((item) => matchesPending(plan, item))
    : [];
  if (plan.metric === "amount" && limits.limitAmountMicros) {
    return (
      sumTransactionAmount(actual) +
        sumTransactionAmount(futureConfirmed) +
        sumPendingAmount(pendingMatched) >
      limits.limitAmountMicros
    );
  }
  if (plan.metric === "count" && limits.limitCount) {
    return actual.length + futureConfirmed.length + pendingMatched.length > limits.limitCount;
  }
  return false;
}
