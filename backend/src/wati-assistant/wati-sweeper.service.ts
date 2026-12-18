import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { WatiConversationService } from './wati-conversation.service.js';

/** Every minute: hand any chat with an unanswered message to a person. */
@Injectable()
export class WatiSweeperService {
  private readonly logger = new Logger(WatiSweeperService.name);

  constructor(
    private readonly leader: SchedulerLeaderService,
    private readonly conversations: WatiConversationService,
  ) {}

  @Cron('*/1 * * * *', { name: 'wati-unanswered-sweep' })
  async sweep(): Promise<void> {
    await this.leader.runIfLeader('wati-unanswered-sweep', 55, async () => {
      const handed = await this.conversations.sweepUnanswered();
      if (handed) this.logger.warn(`Handed ${handed} unanswered WATI chat(s) to a person`);
    });
  }
}
