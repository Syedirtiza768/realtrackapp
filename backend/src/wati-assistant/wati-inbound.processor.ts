import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { WatiConversationService } from './wati-conversation.service.js';
import { WATI_INBOUND_QUEUE, type WatiInboundJob } from './wati.constants.js';

/**
 * Answers WATI chats. One job per inbound message (debounced); a per-chat
 * Redis lock in the service makes concurrent jobs for the same chat retry,
 * and the first job to run answers every message waiting in that chat.
 */
@Processor(WATI_INBOUND_QUEUE, {
  concurrency: Number(process.env.WATI_CONCURRENCY ?? 4),
})
export class WatiInboundProcessor extends WorkerHost {
  constructor(private readonly conversations: WatiConversationService) {
    super();
  }

  async process(job: Job<WatiInboundJob>) {
    await this.conversations.process(job.data.conversationId);
  }
}
