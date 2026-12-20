import { Injectable } from "@nestjs/common";
import {
  AppError,
  DatabaseTransactionService,
  earliestSchedule,
  parseDateOnly,
  PrismaService,
  ReminderTargetsService,
  ReminderTargetSummary,
  renewalMatchWindowDays,
  shiftDateByUnit,
  sortSchedules,
  subscriptionReminderDate,
  todayKey,
} from "@fin-nest/backend";
import { Prisma } from "@fin-nest/db";
import { FilesService } from "../files/files.service";
import { LedgersService } from "../ledgers/ledgers.service";
import { CreateInsuranceDto, UpdateInsuranceDto } from "./dto/insurance.dto";
import { ReminderScheduleDto } from "./dto/reminder-schedule.dto";
import {
  CreateItemDto,
  CreateItemTypeDto,
  ScrapItemDto,
  UpdateItemDto,
  UpdateItemTypeDto,
} from "./dto/item.dto";
import {
  CreateSubscriptionCategoryDto,
  CreateSubscriptionDto,
  UpdateSubscriptionCategoryDto,
  UpdateSubscriptionDto,
} from "./dto/subscription.dto";

/** 业务行上的提醒镜像列。事实来源是 reminder_schedules，这三列只是「最早那一档」的派生缓存。 */
type ReminderMirror = {
  remindLeadValue: number | null;
  remindLeadUnit: string | null;
  remindTime: string | null;
};

/**
 * 由档位列表算出镜像列：取提前量最大的那一档（最早触发）。
 *
 * 前端的「即将到期」标签、红点汇总、自动确认续费的匹配窗口都读这三列，取最早那一档
 * 才与「用户第一次被提醒」的时刻对齐；取晚了会漏判自动续费。空数组 = 关闭提醒。
 */
function reminderMirror(reminders: ReminderScheduleDto[] | undefined): ReminderMirror {
  const earliest = earliestSchedule(reminders ?? []);
  if (!earliest) return { remindLeadValue: null, remindLeadUnit: null, remindTime: null };
  return {
    remindLeadValue: earliest.leadValue,
    remindLeadUnit: earliest.leadUnit,
    remindTime: earliest.remindTime,
  };
}

/** 响应体里的一档提醒。 */
type ReminderScheduleView = {
  id: string;
  leadValue: number;
  leadUnit: string;
  remindTime: string;
  notifyTargets: ReminderTargetSummary[];
};

/**
 * 按计费周期把续费日往后推一个周期（UTC-midnight 存储）。
 * 自定义/未知周期返回 null，交由调用方决定如何处理。
 */
function advanceRenewalDate(date: Date, billingCycle: string | null): Date | null {
  const next = new Date(date);
  switch (billingCycle) {
    case "weekly":
      next.setUTCDate(next.getUTCDate() + 7);
      return next;
    case "monthly":
      next.setUTCMonth(next.getUTCMonth() + 1);
      return next;
    case "quarterly":
      next.setUTCMonth(next.getUTCMonth() + 3);
      return next;
    case "yearly":
      next.setUTCFullYear(next.getUTCFullYear() + 1);
      return next;
    default:
      return null;
  }
}

/**
 * 自动确认续费：订阅已到匹配窗口起点、计费周期可推算、且当前续费周期内存在「有效金额 ≥ 单期费用」
 * 的关联支出时，返回顺延一个周期后的续费日；否则 null。
 * 关联支出限定在单周期窗口 [窗口起点, 下次续费日+一个周期)，保证同一笔支出只推进一次、不越期累推。
 * 窗口起点取提醒日（最早那一档）；未配置提醒时按计费周期回退——这只是匹配口径，不会因此产生提醒。
 */
function autoConfirmedRenewalDate(
  subscription: {
    terminatedAt: Date | null;
    nextRenewalDate: Date | null;
    billingCycle: string | null;
    priceMicros: bigint | null;
    currency: string | null;
    remindLeadValue: number | null;
    remindLeadUnit: string | null;
  },
  linkedTransactions: Array<{
    type: string;
    grossAmountMicros: bigint;
    effectiveAmountMicros: bigint;
    occurredOn: Date;
    currency: string;
    originalCurrency: string | null;
    originalAmountMicros: bigint | null;
  }>,
  today: Date,
): Date | null {
  if (subscription.terminatedAt) return null;
  if (!subscription.nextRenewalDate) return null;
  if (!subscription.priceMicros || subscription.priceMicros <= 0n) return null;
  const next = advanceRenewalDate(subscription.nextRenewalDate, subscription.billingCycle);
  if (!next) return null; // 自定义/未知周期无法自动推算
  const windowFrom =
    subscriptionReminderDate(subscription) ??
    shiftDateByUnit(
      subscription.nextRenewalDate,
      -renewalMatchWindowDays(subscription.billingCycle),
      "day",
    );
  if (today.getTime() < windowFrom.getTime()) return null; // 尚未到匹配窗口
  const windowStart = windowFrom.getTime();
  const windowEnd = next.getTime();
  const price = subscription.priceMicros;
  // 外币订阅（$20/月）按交易的原币金额比；交易没有同币种的原币时（直接记的本币）不算付过——
  // 拿本币金额去比外币价格没有意义。订阅币种为空 = 本币，按有效金额比，与之前一致。
  const paidIn = (tx: (typeof linkedTransactions)[number]): bigint | null => {
    if (!subscription.currency || subscription.currency === tx.currency) {
      return tx.effectiveAmountMicros;
    }
    if (tx.originalCurrency !== subscription.currency || tx.originalAmountMicros === null) {
      return null;
    }
    // 与本币分支同口径看「有效」部分：关联（可收回等）把这笔冲掉了多少，原币就按同比例扣掉。
    const gross = tx.grossAmountMicros;
    if (gross <= 0n) return null;
    return (tx.originalAmountMicros * tx.effectiveAmountMicros) / gross;
  };
  const paid = linkedTransactions.some(
    (tx) =>
      tx.type === "expense" &&
      (paidIn(tx) ?? -1n) >= price &&
      tx.occurredOn.getTime() >= windowStart &&
      tx.occurredOn.getTime() < windowEnd,
  );
  return paid ? next : null;
}

@Injectable()
export class AssetsService {
  constructor(
    private readonly txs: DatabaseTransactionService,
    private readonly prisma: PrismaService,
    private readonly ledgers: LedgersService,
    private readonly files: FilesService,
    private readonly reminderTargets: ReminderTargetsService,
  ) {}

  async listInsurances(ledgerId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const insurances = await this.prisma.client.insurance.findMany({
      where: { ledgerId, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    if (!insurances.length) return insurances;
    const types = Array.from(new Set(insurances.map((insurance) => insurance.type)));
    const [insuredPeople, typeOrders] = await Promise.all([
      this.prisma.client.insuranceInsuredPerson.findMany({
        where: { insuranceId: { in: insurances.map((insurance) => insurance.id) } },
      }),
      this.prisma.client.insuranceTypeOrder.findMany({
        where: { ledgerId, type: { in: types } },
      }),
    ]);
    const typeOrderByType = new Map(typeOrders.map((entry) => [entry.type, entry.sortOrder]));
    const peopleByInsuranceId = new Map<string, typeof insuredPeople>();
    for (const entry of insuredPeople) {
      const entries = peopleByInsuranceId.get(entry.insuranceId) ?? [];
      entries.push(entry);
      peopleByInsuranceId.set(entry.insuranceId, entries);
    }
    const reminders = await this.loadReminderSchedules(
      "insurance",
      insurances.map((insurance) => insurance.id),
    );
    return insurances.map((insurance) => ({
      ...insurance,
      insuredPeople: peopleByInsuranceId.get(insurance.id) ?? [],
      typeSortOrder: typeOrderByType.get(insurance.type) ?? 0,
      reminders: reminders.get(insurance.id) ?? [],
    }));
  }

  async getInsurance(ledgerId: string, insuranceId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const insurance = await this.assertInsurance(ledgerId, insuranceId);
    const [insuredPeople, links, reminders] = await Promise.all([
      this.prisma.client.insuranceInsuredPerson.findMany({ where: { insuranceId } }),
      this.linkedTransactions(ledgerId, "insurance", insuranceId),
      this.reminderSchedulesField("insurance", insuranceId),
    ]);
    return { ...insurance, insuredPeople, ...links, ...reminders };
  }

  async createInsurance(ledgerId: string, userId: string, input: CreateInsuranceDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    const insurance = await this.txs.join(outer, async (tx) => {
      await this.ensureInsuranceTypeOrder(tx, ledgerId, input.type);
      const sortOrder = await tx.insurance.count({
        where: { ledgerId, deletedAt: null, type: input.type },
      });
      const created = await tx.insurance.create({
        data: this.insuranceData(ledgerId, userId, input, sortOrder),
      });
      await this.replaceInsuredPeople(tx, ledgerId, created.id, input.insuredPersonIds ?? []);
      await this.replaceReminderSchedules(tx, ledgerId, "insurance", created.id, input.reminders ?? []);
      return created;
    });
    return { ...insurance, ...(await this.reminderSchedulesField("insurance", insurance.id)) };
  }

  async updateInsurance(
    ledgerId: string,
    insuranceId: string,
    userId: string,
    input: UpdateInsuranceDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    const existing = await this.assertInsurance(ledgerId, insuranceId);
    const insurance = await this.txs.join(outer, async (tx) => {
      const changingType = Boolean(input.type && input.type !== existing.type);
      if (changingType) await this.ensureInsuranceTypeOrder(tx, ledgerId, input.type!);
      const updateData = this.insuranceUpdateData(userId, input);
      if (changingType) {
        updateData.sortOrder = await tx.insurance.count({
          where: { ledgerId, deletedAt: null, type: input.type! },
        });
      }
      const updated = await tx.insurance.update({
        where: { id: insuranceId, ledgerId },
        data: updateData,
      });
      if (input.insuredPersonIds)
        await this.replaceInsuredPeople(tx, ledgerId, insuranceId, input.insuredPersonIds);
      // 只在本次请求带了 reminders 时才重写档位：改个保额不该把提醒配置清掉。
      if (input.reminders !== undefined) {
        await this.replaceReminderSchedules(tx, ledgerId, "insurance", insuranceId, input.reminders);
      }
      return updated;
    });
    return { ...insurance, ...(await this.reminderSchedulesField("insurance", insuranceId)) };
  }

  async terminateInsurance(ledgerId: string, insuranceId: string, userId: string, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertInsurance(ledgerId, insuranceId);
    return (outer ?? this.prisma.client).insurance.update({
      where: { id: insuranceId, ledgerId },
      data: { terminatedAt: new Date(), updatedBy: userId },
    });
  }

  async resumeInsurance(ledgerId: string, insuranceId: string, userId: string, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertInsurance(ledgerId, insuranceId);
    return (outer ?? this.prisma.client).insurance.update({
      where: { id: insuranceId, ledgerId },
      data: { terminatedAt: null, updatedBy: userId },
    });
  }

  async reorderInsurances(ledgerId: string, userId: string, ids: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const insurances = await this.prisma.client.insurance.findMany({
      where: { ledgerId, id: { in: ids }, deletedAt: null, terminatedAt: null },
      select: { id: true, type: true },
    });
    const existingIds = new Set(insurances.map((insurance) => insurance.id));
    if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
      throw new AppError("INSURANCE_ORDER_MISMATCH", "保单顺序与当前保单不一致", 400);
    }
    const [first] = insurances;
    const type = first?.type;
    if (insurances.some((insurance) => insurance.type !== type)) {
      throw new AppError("INSURANCE_ORDER_CROSS_TYPE", "只能在同一保险类型内排序", 400);
    }
    const groupInsurances = await this.prisma.client.insurance.findMany({
      where: { ledgerId, deletedAt: null, terminatedAt: null, type },
      select: { id: true },
    });
    const groupIds = new Set(groupInsurances.map((insurance) => insurance.id));
    if (ids.length !== groupIds.size || ids.some((id) => !groupIds.has(id))) {
      throw new AppError("INSURANCE_ORDER_MISMATCH", "保单顺序与当前保单不一致", 400);
    }
    await this.prisma.client.$transaction(
      ids.map((id, index) =>
        this.prisma.client.insurance.update({
          where: { id },
          data: { sortOrder: index, updatedBy: userId },
        }),
      ),
    );
  }

  async reorderInsuranceTypes(ledgerId: string, userId: string, types: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const activeInsurances = await this.prisma.client.insurance.findMany({
      where: { ledgerId, deletedAt: null, terminatedAt: null },
      distinct: ["type"],
      select: { type: true },
    });
    const activeTypes = new Set(activeInsurances.map((insurance) => insurance.type));
    if (
      types.length !== activeTypes.size ||
      new Set(types).size !== types.length ||
      types.some((type) => !activeTypes.has(type))
    ) {
      throw new AppError("INSURANCE_TYPE_ORDER_MISMATCH", "保险分类顺序与当前分类不一致", 400);
    }

    await this.prisma.client.$transaction(async (tx) => {
      for (const type of types) await this.ensureInsuranceTypeOrder(tx, ledgerId, type);
      const existingOrders = await tx.insuranceTypeOrder.findMany({
        where: { ledgerId },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      });
      const inactiveTypes = existingOrders
        .map((entry) => entry.type)
        .filter((type) => !activeTypes.has(type));
      const orderedTypes = [...types, ...inactiveTypes];
      await Promise.all(
        orderedTypes.map((type, index) =>
          tx.insuranceTypeOrder.update({
            where: { ledgerId_type: { ledgerId, type } },
            data: { sortOrder: index },
          }),
        ),
      );
    });
  }

  async deleteInsurance(ledgerId: string, insuranceId: string, userId: string): Promise<void> {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertInsurance(ledgerId, insuranceId);
    await this.prisma.client.$transaction(async (tx) => {
      await tx.insurance.update({
        where: { id: insuranceId },
        data: { deletedAt: new Date(), updatedBy: userId },
      });
      // 同订阅：软删的保单不再参与推送，档位与接收人一并清掉。
      await this.replaceReminderSchedules(tx, ledgerId, "insurance", insuranceId, []);
    });
    await this.files.deleteAttachmentsForOwner(ledgerId, "insurance", insuranceId);
  }

  async listItemTypes(ledgerId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    return this.prisma.client.itemType.findMany({
      where: { ledgerId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
  }

  async createItemType(ledgerId: string, userId: string, input: CreateItemTypeDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    const count = await (outer ?? this.prisma.client).itemType.count({
      where: { ledgerId, archivedAt: null },
    });
    return (outer ?? this.prisma.client).itemType.create({
      data: {
        ledgerId,
        name: input.name,
        icon: input.icon ?? null,
        sortOrder: input.sortOrder ?? count,
      },
    });
  }

  async updateItemType(ledgerId: string, typeId: string, userId: string, input: UpdateItemTypeDto) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItemType(ledgerId, typeId);
    return this.prisma.client.itemType.update({
      where: { id: typeId },
      data: {
        name: input.name,
        icon: input.icon,
        sortOrder: input.sortOrder,
      },
    });
  }

  // 归档而非删除：已记录的物品仍通过 typeId 显示类型名，仅从选择/管理列表隐藏。
  async archiveItemType(ledgerId: string, typeId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItemType(ledgerId, typeId);
    await this.prisma.client.itemType.update({
      where: { id: typeId },
      data: { archivedAt: new Date() },
    });
  }

  async reorderItemTypes(ledgerId: string, userId: string, ids: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const existing = await this.prisma.client.itemType.findMany({
      where: { ledgerId, archivedAt: null },
      select: { id: true },
    });
    const existingIds = new Set(existing.map((type) => type.id));
    if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
      throw new AppError("ITEM_TYPE_ORDER_MISMATCH", "物品类型顺序与当前类型不一致", 400);
    }
    await this.prisma.client.$transaction(
      ids.map((id, index) =>
        this.prisma.client.itemType.update({ where: { id }, data: { sortOrder: index } }),
      ),
    );
  }

  async listItems(ledgerId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const items = await this.prisma.client.item.findMany({
      where: { ledgerId, deletedAt: null },
      orderBy: [{ typeId: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    });
    if (!items.length) return items;
    const links = await this.prisma.client.transactionLink.findMany({
      where: { ledgerId, linkedType: "item", linkKind: "consumable" },
    });
    const transactions = links.length
      ? await this.prisma.client.transaction.findMany({
          where: { id: { in: links.map((link) => link.transactionId) }, deletedAt: null },
        })
      : [];
    const transactionById = new Map(transactions.map((tx) => [tx.id, tx]));
    // 耗材合计：关联支出累加、关联收入（如转卖回款）抵减。
    const consumablesByItem = new Map<string, bigint>();
    for (const link of links) {
      const tx = transactionById.get(link.transactionId);
      if (!tx) continue;
      const delta =
        tx.type === "expense"
          ? tx.effectiveAmountMicros
          : tx.type === "income"
            ? -tx.effectiveAmountMicros
            : 0n;
      consumablesByItem.set(link.linkedId, (consumablesByItem.get(link.linkedId) ?? 0n) + delta);
    }
    return items.map((item) => ({
      ...item,
      consumablesMicros: (consumablesByItem.get(item.id) ?? 0n).toString(),
    }));
  }

  async getItem(ledgerId: string, itemId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const item = await this.assertItem(ledgerId, itemId);
    const links = await this.linkedTransactions(ledgerId, "item", itemId);
    const age = this.itemUsage(item);
    return { ...item, ...links, ...age };
  }

  async createItem(ledgerId: string, userId: string, input: CreateItemDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    if (input.typeId) await this.assertItemType(ledgerId, input.typeId);
    const sortOrder = await (outer ?? this.prisma.client).item.count({
      where: { ledgerId, deletedAt: null, typeId: input.typeId ?? null },
    });
    return (outer ?? this.prisma.client).item.create({
      data: this.itemData(ledgerId, userId, input, sortOrder),
    });
  }

  async updateItem(ledgerId: string, itemId: string, userId: string, input: UpdateItemDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItem(ledgerId, itemId);
    if (input.typeId) await this.assertItemType(ledgerId, input.typeId);
    return (outer ?? this.prisma.client).item.update({
      where: { id: itemId, ledgerId },
      data: this.itemUpdateData(userId, input),
    });
  }

  async reorderItems(ledgerId: string, userId: string, ids: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const items = await this.prisma.client.item.findMany({
      where: { ledgerId, id: { in: ids }, deletedAt: null, scrappedAt: null },
      select: { id: true, typeId: true },
    });
    const existingIds = new Set(items.map((item) => item.id));
    if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
      throw new AppError("ITEM_ORDER_MISMATCH", "物品顺序与当前物品不一致", 400);
    }
    const [first] = items;
    const typeId = first?.typeId ?? null;
    if (items.some((item) => item.typeId !== typeId)) {
      throw new AppError("ITEM_ORDER_CROSS_TYPE", "只能在同一物品类型内排序", 400);
    }
    const groupItems = await this.prisma.client.item.findMany({
      where: { ledgerId, deletedAt: null, scrappedAt: null, typeId },
      select: { id: true },
    });
    const groupIds = new Set(groupItems.map((item) => item.id));
    if (ids.length !== groupIds.size || ids.some((id) => !groupIds.has(id))) {
      throw new AppError("ITEM_ORDER_MISMATCH", "物品顺序与当前物品不一致", 400);
    }
    await this.prisma.client.$transaction(
      ids.map((id, index) =>
        this.prisma.client.item.update({
          where: { id },
          data: { sortOrder: index, updatedBy: userId },
        }),
      ),
    );
  }

  async scrapItem(ledgerId: string, itemId: string, userId: string, input: ScrapItemDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItem(ledgerId, itemId);
    return (outer ?? this.prisma.client).item.update({
      where: { id: itemId, ledgerId },
      data: {
        scrappedAt: new Date(),
        scrapDate: input.scrapDate ? parseDateOnly(input.scrapDate) : new Date(),
        sellPriceMicros: input.sellPriceMicros ? BigInt(input.sellPriceMicros) : null,
        updatedBy: userId,
      },
    });
  }

  async restoreItem(ledgerId: string, itemId: string, userId: string, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItem(ledgerId, itemId);
    return (outer ?? this.prisma.client).item.update({
      where: { id: itemId, ledgerId },
      data: { scrappedAt: null, scrapDate: null, sellPriceMicros: null, updatedBy: userId },
    });
  }

  async deleteItem(ledgerId: string, itemId: string, userId: string): Promise<void> {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertItem(ledgerId, itemId);
    await this.prisma.client.item.update({
      where: { id: itemId },
      data: { deletedAt: new Date(), updatedBy: userId },
    });
    await this.files.deleteAttachmentsForOwner(ledgerId, "item", itemId);
  }

  async listSubscriptionCategories(ledgerId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    return this.prisma.client.subscriptionCategory.findMany({
      where: { ledgerId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
  }

  async createSubscriptionCategory(
    ledgerId: string,
    userId: string,
    input: CreateSubscriptionCategoryDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    const count = await (outer ?? this.prisma.client).subscriptionCategory.count({
      where: { ledgerId, archivedAt: null },
    });
    return (outer ?? this.prisma.client).subscriptionCategory.create({
      data: {
        ledgerId,
        name: input.name,
        icon: input.icon ?? null,
        sortOrder: input.sortOrder ?? count,
      },
    });
  }

  async updateSubscriptionCategory(
    ledgerId: string,
    categoryId: string,
    userId: string,
    input: UpdateSubscriptionCategoryDto,
  ) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertSubscriptionCategory(ledgerId, categoryId);
    return this.prisma.client.subscriptionCategory.update({
      where: { id: categoryId },
      data: { name: input.name, icon: input.icon, sortOrder: input.sortOrder },
    });
  }

  // 归档而非删除：已记录的订阅仍通过 categoryId 显示分类名，仅从选择/管理列表隐藏。
  async archiveSubscriptionCategory(ledgerId: string, categoryId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertSubscriptionCategory(ledgerId, categoryId);
    await this.prisma.client.subscriptionCategory.update({
      where: { id: categoryId },
      data: { archivedAt: new Date() },
    });
  }

  async reorderSubscriptionCategories(ledgerId: string, userId: string, ids: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const existing = await this.prisma.client.subscriptionCategory.findMany({
      where: { ledgerId, archivedAt: null },
      select: { id: true },
    });
    const existingIds = new Set(existing.map((category) => category.id));
    if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
      throw new AppError("SUBSCRIPTION_CATEGORY_ORDER_MISMATCH", "订阅分类顺序与当前分类不一致", 400);
    }
    await this.prisma.client.$transaction(
      ids.map((id, index) =>
        this.prisma.client.subscriptionCategory.update({
          where: { id },
          data: { sortOrder: index },
        }),
      ),
    );
  }

  async listSubscriptions(ledgerId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const subscriptions = await this.prisma.client.subscription.findMany({
      where: { ledgerId, deletedAt: null },
      orderBy: [{ categoryId: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    });
    if (!subscriptions.length) return subscriptions;
    const links = await this.prisma.client.transactionLink.findMany({
      where: { ledgerId, linkedType: "subscription" },
    });
    const transactions = links.length
      ? await this.prisma.client.transaction.findMany({
          where: { id: { in: links.map((link) => link.transactionId) }, deletedAt: null },
        })
      : [];
    const transactionById = new Map(transactions.map((tx) => [tx.id, tx]));
    // 花费合计：关联支出累加、关联收入（如退款）抵减；同时按订阅归集关联交易用于自动续费判定。
    const spendBySubscription = new Map<string, bigint>();
    const txsBySubscription = new Map<string, typeof transactions>();
    for (const link of links) {
      const tx = transactionById.get(link.transactionId);
      if (!tx) continue;
      const delta =
        tx.type === "expense"
          ? tx.effectiveAmountMicros
          : tx.type === "income"
            ? -tx.effectiveAmountMicros
            : 0n;
      spendBySubscription.set(
        link.linkedId,
        (spendBySubscription.get(link.linkedId) ?? 0n) + delta,
      );
      const bucket = txsBySubscription.get(link.linkedId);
      if (bucket) bucket.push(tx);
      else txsBySubscription.set(link.linkedId, [tx]);
    }
    // 自动确认续费：命中的订阅顺延续费日并持久化，返回值同步反映最新续费日。
    const today = parseDateOnly(todayKey());
    const advanced = new Map<string, Date>();
    for (const subscription of subscriptions) {
      const target = autoConfirmedRenewalDate(
        subscription,
        txsBySubscription.get(subscription.id) ?? [],
        today,
      );
      if (target) advanced.set(subscription.id, target);
    }
    if (advanced.size) {
      await Promise.all(
        Array.from(advanced.entries()).map(([id, nextRenewalDate]) =>
          this.prisma.client.subscription.update({
            where: { id },
            data: { nextRenewalDate, updatedBy: userId },
          }),
        ),
      );
    }
    const reminders = await this.loadReminderSchedules(
      "subscription",
      subscriptions.map((s) => s.id),
    );
    return subscriptions.map((subscription) => ({
      ...subscription,
      nextRenewalDate: advanced.get(subscription.id) ?? subscription.nextRenewalDate,
      totalSpendMicros: (spendBySubscription.get(subscription.id) ?? 0n).toString(),
      reminders: reminders.get(subscription.id) ?? [],
    }));
  }

  async getSubscription(ledgerId: string, subscriptionId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const subscription = await this.assertSubscription(ledgerId, subscriptionId);
    const links = await this.linkedTransactions(ledgerId, "subscription", subscriptionId);
    // 与列表口径一致：满足条件时自动确认续费并持久化。
    const target = autoConfirmedRenewalDate(
      subscription,
      links.linkedTransactions,
      parseDateOnly(todayKey()),
    );
    if (target) {
      await this.prisma.client.subscription.update({
        where: { id: subscriptionId },
        data: { nextRenewalDate: target, updatedBy: userId },
      });
      subscription.nextRenewalDate = target;
    }
    return {
      ...subscription,
      ...links,
      ...(await this.reminderSchedulesField("subscription", subscriptionId)),
    };
  }

  async createSubscription(ledgerId: string, userId: string, input: CreateSubscriptionDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    if (input.categoryId) await this.assertSubscriptionCategory(ledgerId, input.categoryId);
    const subscription = await this.txs.join(outer, async (tx) => {
      const sortOrder = await tx.subscription.count({
        where: { ledgerId, deletedAt: null, categoryId: input.categoryId ?? null },
      });
      const created = await tx.subscription.create({
        data: this.subscriptionData(ledgerId, userId, input, sortOrder),
      });
      await this.replaceReminderSchedules(
        tx,
        ledgerId,
        "subscription",
        created.id,
        input.reminders ?? [],
      );
      return created;
    });
    return {
      ...subscription,
      ...(await this.reminderSchedulesField("subscription", subscription.id)),
    };
  }

  async updateSubscription(
    ledgerId: string,
    subscriptionId: string,
    userId: string,
    input: UpdateSubscriptionDto, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    const existing = await this.assertSubscription(ledgerId, subscriptionId);
    if (input.categoryId) await this.assertSubscriptionCategory(ledgerId, input.categoryId);
    const subscription = await this.txs.join(outer, async (tx) => {
      const changingCategory =
        input.categoryId !== undefined && input.categoryId !== existing.categoryId;
      const updateData = this.subscriptionUpdateData(userId, input);
      if (changingCategory) {
        updateData.sortOrder = await tx.subscription.count({
          where: { ledgerId, deletedAt: null, categoryId: input.categoryId ?? null },
        });
      }
      const updated = await tx.subscription.update({ where: { id: subscriptionId, ledgerId }, data: updateData });
      // 只在本次请求带了 reminders 时才重写档位：改个名字不该把提醒配置清掉。
      if (input.reminders !== undefined) {
        await this.replaceReminderSchedules(
          tx,
          ledgerId,
          "subscription",
          subscriptionId,
          input.reminders,
        );
      }
      return updated;
    });
    return {
      ...subscription,
      ...(await this.reminderSchedulesField("subscription", subscriptionId)),
    };
  }

  async terminateSubscription(ledgerId: string, subscriptionId: string, userId: string, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertSubscription(ledgerId, subscriptionId);
    return (outer ?? this.prisma.client).subscription.update({
      where: { id: subscriptionId, ledgerId },
      data: { terminatedAt: new Date(), updatedBy: userId },
    });
  }

  async resumeSubscription(ledgerId: string, subscriptionId: string, userId: string, outer?: Prisma.TransactionClient) {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertSubscription(ledgerId, subscriptionId);
    return (outer ?? this.prisma.client).subscription.update({
      where: { id: subscriptionId, ledgerId },
      data: { terminatedAt: null, updatedBy: userId },
    });
  }

  /** 确认续费：把下次续费日按计费周期往后推一个周期。自定义/未知周期无法推算。 */
  async confirmSubscriptionRenewal(ledgerId: string, subscriptionId: string, userId: string) {
    await this.ledgers.assertMember(ledgerId, userId);
    const subscription = await this.assertSubscription(ledgerId, subscriptionId);
    if (!subscription.nextRenewalDate) {
      throw new AppError("SUBSCRIPTION_NO_RENEWAL_DATE", "该订阅未设置下次续费日", 400);
    }
    const next = advanceRenewalDate(subscription.nextRenewalDate, subscription.billingCycle);
    if (!next) {
      throw new AppError(
        "SUBSCRIPTION_CYCLE_UNSUPPORTED",
        "自定义或未知计费周期无法自动推算，请手动修改续费日",
        400,
      );
    }
    return this.prisma.client.subscription.update({
      where: { id: subscriptionId },
      data: { nextRenewalDate: next, updatedBy: userId },
    });
  }

  async reorderSubscriptions(ledgerId: string, userId: string, ids: string[]) {
    await this.ledgers.assertMember(ledgerId, userId);
    const subscriptions = await this.prisma.client.subscription.findMany({
      where: { ledgerId, id: { in: ids }, deletedAt: null, terminatedAt: null },
      select: { id: true, categoryId: true },
    });
    const existingIds = new Set(subscriptions.map((subscription) => subscription.id));
    if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
      throw new AppError("SUBSCRIPTION_ORDER_MISMATCH", "订阅顺序与当前订阅不一致", 400);
    }
    const [first] = subscriptions;
    const categoryId = first?.categoryId ?? null;
    if (subscriptions.some((subscription) => subscription.categoryId !== categoryId)) {
      throw new AppError("SUBSCRIPTION_ORDER_CROSS_CATEGORY", "只能在同一订阅分类内排序", 400);
    }
    const groupSubscriptions = await this.prisma.client.subscription.findMany({
      where: { ledgerId, deletedAt: null, terminatedAt: null, categoryId },
      select: { id: true },
    });
    const groupIds = new Set(groupSubscriptions.map((subscription) => subscription.id));
    if (ids.length !== groupIds.size || ids.some((id) => !groupIds.has(id))) {
      throw new AppError("SUBSCRIPTION_ORDER_MISMATCH", "订阅顺序与当前订阅不一致", 400);
    }
    await this.prisma.client.$transaction(
      ids.map((id, index) =>
        this.prisma.client.subscription.update({
          where: { id },
          data: { sortOrder: index, updatedBy: userId },
        }),
      ),
    );
  }

  async deleteSubscription(ledgerId: string, subscriptionId: string, userId: string): Promise<void> {
    await this.ledgers.assertMember(ledgerId, userId);
    await this.assertSubscription(ledgerId, subscriptionId);
    await this.prisma.client.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: subscriptionId },
        data: { deletedAt: new Date(), updatedBy: userId },
      });
      // 订阅是软删，但提醒档位与接收人直接删干净：留着只会让调度器多查一轮，且恢复订阅不是现有能力。
      await this.replaceReminderSchedules(tx, ledgerId, "subscription", subscriptionId, []);
    });
    await this.files.deleteAttachmentsForOwner(ledgerId, "subscription", subscriptionId);
  }

  async linkTransaction(
    ledgerId: string,
    linkedType: "insurance" | "item" | "subscription",
    linkedId: string,
    transactionId: string,
    userId: string,
    linkKind?: string,
  ) {
    await this.ledgers.assertMember(ledgerId, userId);
    if (linkedType === "insurance") await this.assertInsurance(ledgerId, linkedId);
    if (linkedType === "item") await this.assertItem(ledgerId, linkedId);
    if (linkedType === "subscription") await this.assertSubscription(ledgerId, linkedId);
    const transaction = await this.prisma.client.transaction.findFirst({
      where: { id: transactionId, ledgerId, deletedAt: null },
    });
    if (!transaction) throw new AppError("TRANSACTION_NOT_FOUND", "交易不存在", 404);
    const normalizedKind = linkedType === "item" ? (linkKind ?? "consumable") : "related";
    return this.prisma.client.transactionLink.upsert({
      where: { transactionId_linkedType_linkedId: { transactionId, linkedType, linkedId } },
      create: { ledgerId, transactionId, linkedType, linkedId, linkKind: normalizedKind },
      update: { linkKind: normalizedKind },
    });
  }

  private insuranceData(
    ledgerId: string,
    userId: string,
    input: CreateInsuranceDto,
    sortOrder: number,
  ): Prisma.InsuranceUncheckedCreateInput {
    return {
      ledgerId,
      type: input.type,
      name: input.name,
      insurer: input.insurer,
      method: input.method,
      paymentMethod: input.paymentMethod,
      policyNo: input.policyNo,
      coverageMicros: input.coverageMicros ? BigInt(input.coverageMicros) : null,
      premiumMicros: input.premiumMicros ? BigInt(input.premiumMicros) : null,
      premiumFreq: input.premiumFreq,
      periods: input.periods,
      renewal: input.renewal,
      coverageDesc: input.coverageDesc,
      startDate: input.startDate ? parseDateOnly(input.startDate) : null,
      endDate: input.endDate ? parseDateOnly(input.endDate) : null,
      ...reminderMirror(input.reminders),
      note: input.note,
      sortOrder,
      createdBy: userId,
      updatedBy: userId,
    };
  }

  private insuranceUpdateData(
    userId: string,
    input: UpdateInsuranceDto,
  ): Prisma.InsuranceUncheckedUpdateInput {
    return {
      type: input.type,
      name: input.name,
      insurer: input.insurer,
      method: input.method,
      paymentMethod: input.paymentMethod,
      policyNo: input.policyNo,
      coverageMicros: input.coverageMicros === undefined ? undefined : BigInt(input.coverageMicros),
      premiumMicros: input.premiumMicros === undefined ? undefined : BigInt(input.premiumMicros),
      premiumFreq: input.premiumFreq,
      periods: input.periods,
      renewal: input.renewal,
      coverageDesc: input.coverageDesc,
      startDate: input.startDate === undefined ? undefined : parseDateOnly(input.startDate),
      endDate: input.endDate === undefined ? undefined : parseDateOnly(input.endDate),
      // 档位没提到就不动镜像列（PATCH 语义），提到了就整体重算。
      ...(input.reminders === undefined ? {} : reminderMirror(input.reminders)),
      note: input.note,
      updatedBy: userId,
    };
  }

  private async ensureInsuranceTypeOrder(
    tx: Prisma.TransactionClient,
    ledgerId: string,
    type: string,
  ) {
    const existing = await tx.insuranceTypeOrder.findUnique({
      where: { ledgerId_type: { ledgerId, type } },
    });
    if (existing) return existing;
    const sortOrder = await tx.insuranceTypeOrder.count({ where: { ledgerId } });
    return tx.insuranceTypeOrder.upsert({
      where: { ledgerId_type: { ledgerId, type } },
      create: { ledgerId, type, sortOrder },
      update: {},
    });
  }

  private itemData(
    ledgerId: string,
    userId: string,
    input: CreateItemDto,
    sortOrder: number,
  ): Prisma.ItemUncheckedCreateInput {
    return {
      ledgerId,
      name: input.name,
      typeId: input.typeId ?? null,
      purchasePriceMicros: input.purchasePriceMicros ? BigInt(input.purchasePriceMicros) : null,
      purchaseDate: input.purchaseDate ? parseDateOnly(input.purchaseDate) : null,
      expectedYears: input.expectedYears ? new Prisma.Decimal(input.expectedYears) : null,
      note: input.note,
      sortOrder,
      createdBy: userId,
      updatedBy: userId,
    };
  }

  private itemUpdateData(userId: string, input: UpdateItemDto): Prisma.ItemUncheckedUpdateInput {
    return {
      name: input.name,
      typeId: input.typeId,
      purchasePriceMicros:
        input.purchasePriceMicros === undefined ? undefined : BigInt(input.purchasePriceMicros),
      purchaseDate:
        input.purchaseDate === undefined ? undefined : parseDateOnly(input.purchaseDate),
      expectedYears:
        input.expectedYears === undefined ? undefined : new Prisma.Decimal(input.expectedYears),
      note: input.note,
      updatedBy: userId,
    };
  }

  private async linkedTransactions(ledgerId: string, linkedType: string, linkedId: string) {
    const links = await this.prisma.client.transactionLink.findMany({
      where: { ledgerId, linkedType, linkedId },
    });
    const consumableTransactionIds =
      linkedType === "item"
        ? new Set(
            links
              .filter((link) => link.linkKind === "consumable")
              .map((link) => link.transactionId),
          )
        : null;
    const transactions = links.length
      ? await this.prisma.client.transaction.findMany({
          where: { id: { in: links.map((link) => link.transactionId) }, deletedAt: null },
          orderBy: { occurredOn: "desc" },
        })
      : [];
    const totalExpenseMicros = transactions.reduce((sum, tx) => {
      if (consumableTransactionIds && !consumableTransactionIds.has(tx.id)) return sum;
      return sum + (tx.type === "expense" ? tx.effectiveAmountMicros : 0n);
    }, 0n);
    return {
      transactionLinks: links,
      linkedTransactions: transactions,
      totalExpenseMicros: totalExpenseMicros.toString(),
    };
  }

  private itemUsage(item: Prisma.ItemGetPayload<Record<string, never>>) {
    if (!item.purchaseDate || !item.expectedYears) return { usagePercent: null };
    const totalMs = Number(item.expectedYears) * 365 * 24 * 60 * 60 * 1000;
    const usedMs = Date.now() - item.purchaseDate.getTime();
    return {
      usagePercent: Math.max(0, Math.min(100, Math.round((usedMs / totalMs) * 10000) / 100)),
    };
  }

  /**
   * 覆盖式重写某个对象的提醒档位与逐档接收人。
   *
   * 全删重建而不是 diff：档位没有稳定的业务主键（改了提前量就是另一档），diff 反而要处理
   * 「id 相同但语义变了」的情况；数量上限 5，重建的代价可以忽略。
   * 接收人挂在档位 id 上，因此**必须先删旧档位的目标行**，否则删掉档位后目标行成为孤儿。
   */
  private async replaceReminderSchedules(
    tx: Prisma.TransactionClient,
    ledgerId: string,
    sourceType: "subscription" | "insurance",
    sourceId: string,
    reminders: ReminderScheduleDto[],
  ): Promise<void> {
    const seen = new Set<string>();
    for (const reminder of reminders) {
      const key = `${reminder.leadValue}${reminder.leadUnit}`;
      // 同提前量的两档会算出同一个推送 dedupeKey，后一档会被静默吞掉，因此这里直接拒绝。
      if (seen.has(key)) {
        throw new AppError("REMINDER_SCHEDULE_DUPLICATE", "同一个提前量只能设置一档提醒", 400);
      }
      seen.add(key);
    }

    const existing = await tx.reminderSchedule.findMany({
      where: { ledgerId, sourceType, sourceId },
      select: { id: true },
    });
    if (existing.length) {
      await tx.reminderTarget.deleteMany({
        where: {
          ledgerId, sourceType: "reminder_schedule",
          sourceId: { in: existing.map((row) => row.id) },
        },
      });
      await tx.reminderSchedule.deleteMany({ where: { ledgerId, sourceType, sourceId } });
    }

    for (const reminder of reminders) {
      const schedule = await tx.reminderSchedule.create({
        data: {
          ledgerId,
          sourceType,
          sourceId,
          leadValue: reminder.leadValue,
          leadUnit: reminder.leadUnit,
          remindTime: reminder.remindTime,
        },
      });
      await this.reminderTargets.replace(
        tx,
        ledgerId,
        "reminder_schedule",
        schedule.id,
        reminder.notifyUserIds ?? [],
      );
    }
  }

  /** 批量取提醒档位（含各档接收人），按提前量从大到小——列表与详情共用。 */
  private async loadReminderSchedules(
    sourceType: "subscription" | "insurance",
    sourceIds: string[],
  ): Promise<Map<string, ReminderScheduleView[]>> {
    const result = new Map<string, ReminderScheduleView[]>();
    if (!sourceIds.length) return result;

    const schedules = await this.prisma.client.reminderSchedule.findMany({
      where: { sourceType, sourceId: { in: sourceIds } },
    });
    if (!schedules.length) return result;

    const targets = await this.reminderTargets.load(
      "reminder_schedule",
      schedules.map((schedule) => schedule.id),
    );
    for (const schedule of sortSchedules(schedules)) {
      const bucket = result.get(schedule.sourceId) ?? [];
      bucket.push({
        id: schedule.id,
        leadValue: schedule.leadValue,
        leadUnit: schedule.leadUnit,
        remindTime: schedule.remindTime,
        notifyTargets: targets.get(schedule.id) ?? [],
      });
      result.set(schedule.sourceId, bucket);
    }
    return result;
  }

  /** 单个对象的提醒档位字段，展开进响应体。 */
  private async reminderSchedulesField(
    sourceType: "subscription" | "insurance",
    sourceId: string,
  ): Promise<{ reminders: ReminderScheduleView[] }> {
    const map = await this.loadReminderSchedules(sourceType, [sourceId]);
    return { reminders: map.get(sourceId) ?? [] };
  }

  private async replaceInsuredPeople(
    tx: Prisma.TransactionClient,
    ledgerId: string,
    insuranceId: string,
    personIds: string[],
  ) {
    if (personIds.length) {
      const count = await tx.person.count({
        where: { ledgerId, id: { in: personIds }, archivedAt: null },
      });
      if (count !== personIds.length) throw new AppError("PERSON_NOT_FOUND", "人员不存在", 404);
    }
    await tx.insuranceInsuredPerson.deleteMany({ where: { insuranceId } });
    await tx.insuranceInsuredPerson.createMany({
      data: personIds.map((personId) => ({ insuranceId, personId })),
    });
  }

  private async assertInsurance(ledgerId: string, insuranceId: string) {
    const insurance = await this.prisma.client.insurance.findFirst({
      where: { id: insuranceId, ledgerId, deletedAt: null },
    });
    if (!insurance) throw new AppError("INSURANCE_NOT_FOUND", "保险不存在", 404);
    return insurance;
  }

  private async assertItem(ledgerId: string, itemId: string) {
    const item = await this.prisma.client.item.findFirst({
      where: { id: itemId, ledgerId, deletedAt: null },
    });
    if (!item) throw new AppError("ITEM_NOT_FOUND", "物品不存在", 404);
    return item;
  }

  private async assertItemType(ledgerId: string, typeId: string) {
    const type = await this.prisma.client.itemType.findFirst({ where: { id: typeId, ledgerId } });
    if (!type) throw new AppError("ITEM_TYPE_NOT_FOUND", "物品类型不存在", 404);
  }

  private subscriptionData(
    ledgerId: string,
    userId: string,
    input: CreateSubscriptionDto,
    sortOrder: number,
  ): Prisma.SubscriptionUncheckedCreateInput {
    return {
      ledgerId,
      categoryId: input.categoryId ?? null,
      name: input.name,
      provider: input.provider,
      planName: input.planName,
      priceMicros: input.priceMicros ? BigInt(input.priceMicros) : null,
      currency: input.currency ?? null,
      billingCycle: input.billingCycle,
      paymentMethod: input.paymentMethod,
      autoRenew: input.autoRenew ?? false,
      startDate: input.startDate ? parseDateOnly(input.startDate) : null,
      nextRenewalDate: input.nextRenewalDate ? parseDateOnly(input.nextRenewalDate) : null,
      ...reminderMirror(input.reminders),
      note: input.note,
      sortOrder,
      createdBy: userId,
      updatedBy: userId,
    };
  }

  private subscriptionUpdateData(
    userId: string,
    input: UpdateSubscriptionDto,
  ): Prisma.SubscriptionUncheckedUpdateInput {
    return {
      categoryId: input.categoryId,
      name: input.name,
      provider: input.provider,
      planName: input.planName,
      priceMicros: input.priceMicros === undefined ? undefined : BigInt(input.priceMicros),
      currency: input.currency === undefined ? undefined : (input.currency ?? null),
      billingCycle: input.billingCycle,
      paymentMethod: input.paymentMethod,
      autoRenew: input.autoRenew,
      startDate: input.startDate === undefined ? undefined : parseDateOnly(input.startDate),
      nextRenewalDate:
        input.nextRenewalDate === undefined ? undefined : parseDateOnly(input.nextRenewalDate),
      // 档位没提到就不动镜像列（PATCH 语义），提到了就整体重算。
      ...(input.reminders === undefined ? {} : reminderMirror(input.reminders)),
      note: input.note,
      updatedBy: userId,
    };
  }

  private async assertSubscription(ledgerId: string, subscriptionId: string) {
    const subscription = await this.prisma.client.subscription.findFirst({
      where: { id: subscriptionId, ledgerId, deletedAt: null },
    });
    if (!subscription) throw new AppError("SUBSCRIPTION_NOT_FOUND", "订阅不存在", 404);
    return subscription;
  }

  private async assertSubscriptionCategory(ledgerId: string, categoryId: string) {
    const category = await this.prisma.client.subscriptionCategory.findFirst({
      where: { id: categoryId, ledgerId },
    });
    if (!category) throw new AppError("SUBSCRIPTION_CATEGORY_NOT_FOUND", "订阅分类不存在", 404);
  }
}
