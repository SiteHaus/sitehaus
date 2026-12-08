import { Logger, type OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { AuthCodeService } from './auth-code.service';

export const AUTH_CODE_CLEANUP_QUEUE = 'auth-code-cleanup';
const CLEANUP_EVERY_MS = 60 * 60 * 1000; // hourly

/**
 * Deletes expired authorization codes on a BullMQ repeatable schedule.
 * upsertJobScheduler is idempotent, so every replica can register it on
 * boot and there is still only one schedule.
 */
@Processor(AUTH_CODE_CLEANUP_QUEUE)
export class AuthCodeCleanupProcessor
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(AuthCodeCleanupProcessor.name);

  constructor(
    private readonly authCodes: AuthCodeService,
    @InjectQueue(AUTH_CODE_CLEANUP_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  onModuleInit(): void {
    // Don't block boot on Redis; log if the schedule can't be registered.
    this.queue
      .upsertJobScheduler(
        'expire-auth-codes',
        { every: CLEANUP_EVERY_MS },
        {
          name: 'expire-auth-codes',
          opts: { removeOnComplete: 10, removeOnFail: 50 },
        },
      )
      .catch((err: unknown) =>
        this.logger.warn(
          `Could not schedule auth-code cleanup: ${String(err)}`,
        ),
      );
  }

  async process(): Promise<void> {
    const removed = await this.authCodes.expireOld();
    if (removed) this.logger.log(`Deleted ${removed} expired auth codes`);
  }
}
