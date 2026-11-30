import { Module } from '@nestjs/common';
import { HistoryModule } from '../history/history.module.js';
import { NotificationHandler } from './notification.handler.js';

/** Worker side of audit emails (P6-05). */
@Module({
  imports: [HistoryModule],
  providers: [NotificationHandler],
  exports: [NotificationHandler],
})
export class NotificationsWorkerModule {}
