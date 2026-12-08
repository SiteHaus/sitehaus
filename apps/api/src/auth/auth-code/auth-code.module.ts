import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CryptoModule } from 'src/crypto/crypto.module';
import { DbModule } from 'src/db/db.module';
import { SessionModule } from 'src/session/session.module';
import {
  AUTH_CODE_CLEANUP_QUEUE,
  AuthCodeCleanupProcessor,
} from './auth-code-cleanup.processor';
import { AuthCodeService } from './auth-code.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: AUTH_CODE_CLEANUP_QUEUE }),
    DbModule,
    CryptoModule,
    SessionModule,
  ],
  providers: [AuthCodeService, AuthCodeCleanupProcessor],
  exports: [AuthCodeService],
})
export class AuthCodeModule {}
