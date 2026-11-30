import { Injectable } from '@nestjs/common';
import type { OutboxEventType } from '@qa/core';
import { toJsonObject } from '../../common/prisma/json.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Writes outbox rows inside the caller's transaction (see OutboxDispatcher for delivery). */
@Injectable()
export class OutboxService {
  async enqueue(
    tx: Prisma.TransactionClient,
    type: OutboxEventType,
    payload: object,
  ): Promise<void> {
    await tx.outboxEvent.create({ data: { type, payload: toJsonObject(payload) } });
  }
}
