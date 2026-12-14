import { afterAll, describe, expect, it } from '@jest/globals';
import { createTestDb, FakeQueue, FakeStorage } from '@site-haus/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { AssetsService } from './assets/assets.service';
import { CommentsService } from './comments/comments.service';
import { InvitesService } from './invites/invites.service';
import { MilestonesService } from './milestones/milestones.service';
import { NOTIFICATIONS_QUEUE } from './notifications/notifications.service';
import { StorageService } from './storage/storage.service';
import { TicketAttachmentsService } from './tickets/ticket-attachments.service';
import { createTenantModule } from '../test/int-module';

const { db, close } = createTestDb();
afterAll(() => close());

describe('createTenantModule', () => {
  it('resolves the tenant services with storage and the notifications queue faked', async () => {
    const mod = await createTenantModule(db);
    expect(mod.get(MilestonesService)).toBeInstanceOf(MilestonesService);
    expect(mod.get(CommentsService)).toBeInstanceOf(CommentsService);
    expect(mod.get(InvitesService)).toBeInstanceOf(InvitesService);
    expect(mod.get(AssetsService)).toBeInstanceOf(AssetsService);
    expect(mod.get(TicketAttachmentsService)).toBeInstanceOf(
      TicketAttachmentsService,
    );
    expect(mod.get(StorageService)).toBeInstanceOf(FakeStorage);
    expect(mod.get(getQueueToken(NOTIFICATIONS_QUEUE))).toBeInstanceOf(
      FakeQueue,
    );
    await mod.close();
  });
});
