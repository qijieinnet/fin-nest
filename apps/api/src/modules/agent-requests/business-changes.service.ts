import { Injectable } from "@nestjs/common";
import { isDeepStrictEqual } from "node:util";
import {
  AppError,
  DatabaseTransactionService,
  dateKey,
  type PrismaTransactionClient as Tx,
} from "@fin-nest/backend";
import type { AgentOperation } from "@fin-nest/shared";
import { AccountsService } from "../accounts/accounts.service";
import { AssetsService } from "../assets/assets.service";
import { PlansService } from "../plans/plans.service";
import { LedgersService } from "../ledgers/ledgers.service";
import type { ChangeSummary } from "./agent-requests.service";

export type BusinessInput = {
  kind: AgentOperation;
  targetId: string;
  dto: object;
  accountId?: string;
};

type Snapshot = { targetVersion: string; summary: ChangeSummary };
type Row = Record<string, unknown>;
class PreviewComplete extends Error {
  constructor(readonly snapshot: Snapshot) {
    super();
  }
}

export function stale() {
  return new AppError(
    "AGENT_REQUEST_STALE",
    "申请提交后目标已被修改或删除，为避免按过期的对比执行，请让智能体重新提交",
    409,
  );
}

/** 预览和批准走同一条写入路径。预览必须抛出哨兵异常回滚，包括关系表、提醒和审计。 */
@Injectable()
export class BusinessChangesService {
  constructor(
    private readonly ledgers: LedgersService,
    private readonly txs: DatabaseTransactionService,
    private readonly accounts: AccountsService,
    private readonly assets: AssetsService,
    private readonly plans: PlansService,
  ) {}

  async preview(ledgerId: string, userId: string, input: BusinessInput): Promise<Snapshot> {
    await this.ledgers.assertMember(ledgerId, userId);
    try {
      return await this.txs.run(
        async (tx) => {
          const { summary, targetVersion } = await this.apply(tx, ledgerId, userId, input);
          throw new PreviewComplete({ summary, targetVersion });
        },
        { timeout: 20000, isolationLevel: "RepeatableRead" },
      );
    } catch (error) {
      if (error instanceof PreviewComplete) return error.snapshot;
      throw error;
    }
  }

  async apply(tx: Tx, ledgerId: string, userId: string, input: BusinessInput, expected?: Snapshot) {
    await this.ledgers.assertMember(ledgerId, userId);
    const { kind, targetId } = input;
    const ledger = await tx.ledger.findUniqueOrThrow({
      where: { id: ledgerId },
      select: { currency: true },
    });
    const original = await this.current(tx, ledgerId, kind, targetId);
    if (!original && !kind.startsWith("create_") && !kind.startsWith("set_")) throw stale();
    const parent = kind.endsWith("sub_account")
      ? await tx.account.findFirst({
          where: { ledgerId, id: input.accountId, archivedAt: null },
          select: { id: true, name: true, currency: true },
        })
      : null;
    if (kind.endsWith("sub_account") && (!parent || !input.accountId)) throw stale();
    const periods =
      kind === "update_plan"
        ? await tx.planPeriod.aggregate({
            where: { ledgerId, planId: targetId },
            _count: true,
            _max: { updatedAt: true },
          })
        : null;
    const targetVersion = JSON.stringify([
      original?.id,
      original?.updatedAt,
      ledger.currency,
      parent,
      periods,
    ]);
    if (expected && expected.targetVersion !== targetVersion) throw stale();

    const before = await this.values(tx, ledgerId, kind, original);
    const result = await this.write(tx, ledgerId, userId, input);
    const after = await this.values(tx, ledgerId, kind, result || null);
    const target = {
      name: before.name ?? after.name ?? before.categoryId ?? after.categoryId ?? null,
      account: parent?.name ?? null,
    };
    const rows: ChangeSummary["rows"] = [];
    const beforeCurrency = before.currency ?? parent?.currency ?? ledger.currency;
    const currency = after.currency ?? parent?.currency ?? ledger.currency;
    for (const field of fields) {
      const a = before[field] ?? null;
      const b = after[field] ?? null;
      const money = field.endsWith("Micros");
      if (a === b && !(money && a !== null && currency !== beforeCurrency)) continue;
      rows.push({ field, before: a, after: b, ...(money ? { currency, beforeCurrency } : {}) });
    }
    const summary = { target, rows };
    if (expected && !isDeepStrictEqual(expected.summary, summary)) throw stale();
    if (!rows.length) throw new AppError("AGENT_REQUEST_NO_CHANGE", "没有要修改的内容", 400);
    return { targetVersion, summary, resultId: result && "id" in result ? result.id : targetId };
  }

  private current(tx: Tx, ledgerId: string, kind: AgentOperation, id: string): Promise<Row | null> {
    const where = { ledgerId, id };
    switch (kind) {
      case "update_account":
        return tx.account.findFirst({ where: { ...where, archivedAt: null } });
      case "update_sub_account":
        return tx.subAccount.findFirst({ where: { ...where, archivedAt: null } });
      case "update_item":
      case "scrap_item":
      case "restore_item":
        return tx.item.findFirst({ where: { ...where, deletedAt: null } });
      case "update_subscription":
      case "terminate_subscription":
      case "resume_subscription":
        return tx.subscription.findFirst({ where: { ...where, deletedAt: null } });
      case "update_insurance":
      case "terminate_insurance":
      case "resume_insurance":
        return tx.insurance.findFirst({ where: { ...where, deletedAt: null } });
      case "update_plan":
      case "stop_plan":
      case "restore_plan":
        return tx.plan.findFirst({ where: { ...where, archivedAt: null } });
      case "set_monthly_budget":
        return tx.budgetSetting.findUnique({ where: { ledgerId } });
      case "set_category_budget":
        return tx.categoryBudget.findFirst({ where: { ledgerId, categoryId: id } });
      case "delete_category_budget":
        return tx.categoryBudget.findFirst({ where });
      default:
        return Promise.resolve(null);
    }
  }

  private async values(tx: Tx, ledgerId: string, kind: AgentOperation, row: Row | null) {
    const values: Record<string, string | null> = {};
    if (!row) return values;
    const id = String(row.id);
    for (const field of fields) {
      const value = row[field];
      if (field.endsWith("At")) {
        if (field in row) values[field] = String(Boolean(value));
      } else if (value != null && field !== "reminders") {
        values[field] = value instanceof Date ? dateKey(value) : String(value);
      }
    }
    if (values.typeId)
      values.typeId =
        (await tx.itemType.findFirst({ where: { ledgerId, id: values.typeId } }))?.name ??
        values.typeId;
    if (values.personId)
      values.personId =
        (await tx.person.findFirst({ where: { ledgerId, id: values.personId } }))?.name ??
        values.personId;
    if (values.categoryId) {
      const where = { ledgerId, id: values.categoryId };
      const category = kind.endsWith("subscription")
        ? await tx.subscriptionCategory.findFirst({ where })
        : await tx.category.findFirst({ where });
      values.categoryId = category?.name ?? values.categoryId;
    }
    const people = async (ids: string[]) =>
      (await tx.person.findMany({ where: { ledgerId, id: { in: ids } }, orderBy: { id: "asc" } }))
        .map((p) => p.name)
        .join("、");
    const users = async (ids: string[]) => {
      const members = await tx.ledgerMember.findMany({
        where: { ledgerId, userId: { in: ids }, removedAt: null },
      });
      return (
        await tx.user.findMany({
          where: { id: { in: members.map((m) => m.userId) } },
          select: { alias: true },
          orderBy: { id: "asc" },
        })
      )
        .map((u) => u.alias)
        .join("、");
    };
    if (kind.endsWith("insurance")) {
      const insured = await tx.insuranceInsuredPerson.findMany({ where: { insuranceId: id } });
      values.insuredPersonIds = (await people(insured.map((p) => p.personId))) || null;
    }
    if (kind.endsWith("insurance") || kind.endsWith("subscription")) {
      const schedules = await tx.reminderSchedule.findMany({
        where: {
          ledgerId,
          sourceId: id,
          sourceType: kind.endsWith("insurance") ? "insurance" : "subscription",
        },
        orderBy: [{ leadUnit: "asc" }, { leadValue: "asc" }],
      });
      const lines = [];
      for (const schedule of schedules) {
        const recipients = await tx.reminderTarget.findMany({
          where: { ledgerId, sourceType: "reminder_schedule", sourceId: schedule.id },
        });
        lines.push([
          schedule.leadValue,
          schedule.leadUnit,
          schedule.remindTime,
          await users(recipients.map((r) => r.userId)),
        ]);
      }
      values.reminders = lines.length ? JSON.stringify(lines) : null;
    }
    if (row.matchRule) {
      const rule = row.matchRule as Record<string, string[]>;
      for (const key of [
        "categoryIds",
        "subcategoryIds",
        "personIds",
        "accountIds",
        "createdByIds",
      ]) {
        const ids = rule[key];
        if (!ids?.length) continue;
        const query = {
          where: { ledgerId, id: { in: ids } },
          orderBy: { id: "asc" as const },
          select: { name: true },
        };
        if (key === "personIds") values[key] = await people(ids);
        else if (key === "createdByIds") values[key] = await users(ids);
        else {
          const matches =
            key === "categoryIds"
              ? await tx.category.findMany(query)
              : key === "subcategoryIds"
                ? await tx.subcategory.findMany(query)
                : await tx.account.findMany(query);
          values[key] = matches.map((m) => m.name).join("、");
        }
        if (!values[key]) values[key] = ids.join("、");
      }
      values.noteContains = (row.matchRule as { noteContains?: string }).noteContains ?? null;
    }
    return values;
  }

  private async write(
    tx: Tx,
    ledgerId: string,
    userId: string,
    { kind, targetId, dto, accountId }: BusinessInput,
  ) {
    switch (kind) {
      case "create_account":
        return this.accounts.create(
          ledgerId,
          userId,
          dto as Parameters<AccountsService["create"]>[2],
          undefined,
          tx,
        );
      case "update_account":
        return this.accounts.update(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AccountsService["update"]>[3],
          tx,
        );
      case "create_sub_account":
        return this.accounts.createSubAccount(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AccountsService["createSubAccount"]>[3],
          undefined,
          tx,
        );
      case "update_sub_account":
        return this.accounts.updateSubAccount(
          ledgerId,
          accountId!,
          targetId,
          userId,
          dto as Parameters<AccountsService["updateSubAccount"]>[4],
          tx,
        );
      case "create_item":
        return this.assets.createItem(
          ledgerId,
          userId,
          dto as Parameters<AssetsService["createItem"]>[2],
          tx,
        );
      case "update_item":
        return this.assets.updateItem(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AssetsService["updateItem"]>[3],
          tx,
        );
      case "scrap_item":
        return this.assets.scrapItem(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AssetsService["scrapItem"]>[3],
          tx,
        );
      case "restore_item":
        return this.assets.restoreItem(ledgerId, targetId, userId, tx);
      case "create_item_type":
        return this.assets.createItemType(
          ledgerId,
          userId,
          dto as Parameters<AssetsService["createItemType"]>[2],
          tx,
        );
      case "create_subscription":
        return this.assets.createSubscription(
          ledgerId,
          userId,
          dto as Parameters<AssetsService["createSubscription"]>[2],
          tx,
        );
      case "update_subscription":
        return this.assets.updateSubscription(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AssetsService["updateSubscription"]>[3],
          tx,
        );
      case "terminate_subscription":
        return this.assets.terminateSubscription(ledgerId, targetId, userId, tx);
      case "resume_subscription":
        return this.assets.resumeSubscription(ledgerId, targetId, userId, tx);
      case "create_subscription_category":
        return this.assets.createSubscriptionCategory(
          ledgerId,
          userId,
          dto as Parameters<AssetsService["createSubscriptionCategory"]>[2],
          tx,
        );
      case "create_insurance":
        return this.assets.createInsurance(
          ledgerId,
          userId,
          dto as Parameters<AssetsService["createInsurance"]>[2],
          tx,
        );
      case "update_insurance":
        return this.assets.updateInsurance(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<AssetsService["updateInsurance"]>[3],
          tx,
        );
      case "terminate_insurance":
        return this.assets.terminateInsurance(ledgerId, targetId, userId, tx);
      case "resume_insurance":
        return this.assets.resumeInsurance(ledgerId, targetId, userId, tx);
      case "create_plan":
        return this.plans.createPlan(
          ledgerId,
          userId,
          dto as Parameters<PlansService["createPlan"]>[2],
          tx,
        );
      case "update_plan":
        return this.plans.updatePlan(
          ledgerId,
          targetId,
          userId,
          dto as Parameters<PlansService["updatePlan"]>[3],
          tx,
        );
      case "stop_plan":
        return this.plans.stopPlan(ledgerId, targetId, userId, tx);
      case "restore_plan":
        return this.plans.restorePlan(ledgerId, targetId, userId, tx);
      case "set_monthly_budget":
        return this.plans.updateBudgetSetting(
          ledgerId,
          userId,
          dto as Parameters<PlansService["updateBudgetSetting"]>[2],
          tx,
        );
      case "set_category_budget":
        return this.plans.upsertCategoryBudget(
          ledgerId,
          userId,
          dto as Parameters<PlansService["upsertCategoryBudget"]>[2],
          tx,
        );
      case "delete_category_budget":
        return this.plans.deleteCategoryBudget(ledgerId, targetId, userId, tx);
    }
  }
}

const fields = [
  "name",
  "icon",
  "type",
  "personId",
  "includeInNetWorth",
  "creditLimitMicros",
  "counterparty",
  "dueDate",
  "billDay",
  "repayDay",
  "currency",
  "balanceMicros",
  "typeId",
  "purchasePriceMicros",
  "purchaseDate",
  "expectedYears",
  "note",
  "scrappedAt",
  "scrapDate",
  "sellPriceMicros",
  "categoryId",
  "provider",
  "planName",
  "priceMicros",
  "billingCycle",
  "paymentMethod",
  "autoRenew",
  "startDate",
  "nextRenewalDate",
  "terminatedAt",
  "insuredPersonIds",
  "insurer",
  "method",
  "policyNo",
  "coverageMicros",
  "premiumMicros",
  "premiumFreq",
  "periods",
  "renewal",
  "coverageDesc",
  "endDate",
  "reminders",
  "kind",
  "metric",
  "limitAmountMicros",
  "limitCount",
  "repeatRule",
  "foresightEnabled",
  "periodConfirmEnabled",
  "stoppedAt",
  "enabled",
  "totalAmountMicros",
  "amountMicros",
  "categoryIds",
  "subcategoryIds",
  "personIds",
  "accountIds",
  "createdByIds",
  "noteContains",
] as const;
