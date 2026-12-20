import { Injectable } from "@nestjs/common";
import { Prisma } from "@fin-nest/db";
import { PrismaService } from "../prisma/prisma.service";

export type PrismaTransactionClient = Prisma.TransactionClient;

@Injectable()
export class DatabaseTransactionService {
  constructor(private readonly prisma: PrismaService) {}

  /** 由调用方提供事务时，领域写入与审批共用同一次提交或回滚。 */
  join<T>(
    tx: PrismaTransactionClient | undefined,
    fn: (tx: PrismaTransactionClient) => Promise<T>,
  ): Promise<T> {
    return tx ? fn(tx) : this.run(fn);
  }

  run<T>(
    fn: (tx: PrismaTransactionClient) => Promise<T>,
    options?: {
      maxWait?: number;
      timeout?: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<T> {
    return this.prisma.client.$transaction(fn, options);
  }
}
