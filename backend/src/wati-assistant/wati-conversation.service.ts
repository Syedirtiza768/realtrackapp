import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { IsNull, Repository } from 'typeorm';
import { AnthropicBillingError } from '../common/anthropic/anthropic.service.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { answersFor, WatiAccount } from './entities/wati-account.entity.js';
import { WatiConversation, type WatiLeadStage } from './entities/wati-conversation.entity.js';
import { WatiMessage } from './entities/wati-message.entity.js';
import type { HandoffReason } from './wati-assistant.prompt.js';
import { type ChatTurn, type PriceRef, WatiAssistantService, withPriceReference } from './wati-assistant.service.js';
import { WatiAccountsService } from './wati-accounts.service.js';
import { WatiClient } from './wati.client.js';
import {
  FALLBACK_REPLY,
  PRICE_HANDOFF_REPLY,
  WATI_DEBOUNCE_MS,
  WATI_INBOUND_QUEUE,
  asksForPrice,
  type WatiInboundJob,
} from './wati.constants.js';

/** The fields of WATI's "Message Received" webhook the assistant reads. */
export interface WatiWebhookPayload {
  id?: string;
  whatsappMessageId?: string;
  eventType?: string;
  type?: string;
  text?: string | null;
  data?: unknown;
  owner?: boolean;
  waId?: string;
  senderName?: string | null;
  operatorEmail?: string | null;
  operatorName?: string | null;
  listReply?: { title?: string; description?: string } | null;
  buttonReply?: { text?: string; payload?: string } | null;
  interactiveButtonReply?: { title?: string; id?: string } | null;
  timestamp?: string;
  /** Session Message Sent (v2): the id we passed when sending through the API. */
  localMessageId?: string | null;
  /** Session Message Sent: set when a WATI chatbot/automation sent it. */
  chatbotTriggeredEventId?: string | null;
}

/** WATI sends these for messages the business sent (Team Inbox, API, chatbot). */
const SENT_EVENTS = new Set(['sessionMessageSent', 'sessionMessageSent_v2']);
/** Redis key marking a message the assistant is sending, so its own echo is not mistaken for an agent. */
const SENT_KEY = (localId: string) => `wati:sent:${localId}`;

const STAGE_ORDER: WatiLeadStage[] = ['new', 'browsing', 'interested', 'ready_to_buy'];

/**
 * Orchestrates WATI conversations: records inbound messages, runs the
 * assistant once per burst of messages, replies, hands near-close buyers to a
 * human, and makes sure no inbound message is left without an answer.
 */
@Injectable()
export class WatiConversationService {
  private readonly logger = new Logger(WatiConversationService.name);

  constructor(
    @InjectRepository(WatiConversation) private readonly conversations: Repository<WatiConversation>,
    @InjectRepository(WatiMessage) private readonly messages: Repository<WatiMessage>,
    @InjectQueue(WATI_INBOUND_QUEUE) private readonly queue: Queue<WatiInboundJob>,
    @Inject(APP_REDIS) private readonly redis: Redis,
    private readonly assistant: WatiAssistantService,
    private readonly wati: WatiClient,
    private readonly accounts: WatiAccountsService,
  ) {}

  /** Webhook entry: store the message and schedule a (debounced) reply. */
  async ingest(
    account: WatiAccount,
    payload: WatiWebhookPayload,
  ): Promise<{ accepted: boolean; reason?: string }> {
    await this.accounts.touchWebhook(account.id);
    if (!payload || typeof payload !== 'object') return { accepted: false, reason: 'no payload' };
    if (payload.eventType && SENT_EVENTS.has(payload.eventType)) return this.businessMessageSent(account, payload);
    if (payload.owner === true) return { accepted: false, reason: 'outbound echo' };
    if (payload.eventType && payload.eventType !== 'message') return { accepted: false, reason: `event ${payload.eventType}` };
    const waId = String(payload.waId ?? '').replace(/[^0-9]/g, '');
    if (!waId) return { accepted: false, reason: 'no waId' };

    const watiMessageId = String(payload.whatsappMessageId ?? payload.id ?? '').slice(0, 200) || null;
    const now = new Date();
    // How long WATI took to call us after the customer's message (WATI's timestamp is unix seconds).
    const sentAtMs = Number(payload.timestamp) * 1000;
    const webhookDelayMs = Number.isFinite(sentAtMs) && sentAtMs > 0 ? now.getTime() - sentAtMs : null;

    await this.conversations
      .createQueryBuilder()
      .insert()
      .into(WatiConversation)
      .values({ accountId: account.id, waId, senderName: payload.senderName?.slice(0, 200) ?? null })
      .orIgnore()
      .execute();
    const conversation = await this.conversations.findOneByOrFail({ accountId: account.id, waId });

    const inserted = await this.messages
      .createQueryBuilder()
      .insert()
      .into(WatiMessage)
      .values({
        conversationId: conversation.id,
        direction: 'in',
        watiMessageId,
        kind: String(payload.type ?? 'text').slice(0, 20),
        text: describeInbound(payload),
        meta: {
          ...(payload.operatorEmail ? { operatorEmail: payload.operatorEmail } : {}),
          ...(webhookDelayMs !== null ? { webhookDelayMs } : {}),
        },
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    if (!inserted.raw?.length) return { accepted: false, reason: 'duplicate' };

    const patch: Partial<WatiConversation> = { lastInboundAt: now };
    if (payload.senderName) patch.senderName = payload.senderName.slice(0, 200);

    // Who owns the chat in WATI right now. A human operator other than the
    // bot means staff are on it: stay silent. With answerAssignedChats the
    // assignment alone does not count (WATI auto-assigns new chats); the
    // assistant stops when an agent actually replies (businessMessageSent).
    const operator = (payload.operatorEmail ?? '').trim().toLowerCase();
    const assignedToHuman = Boolean(operator) && operator !== (account.botOperatorEmail ?? '');
    const humanOwns = assignedToHuman && !account.answerAssignedChats;
    if (account.answerAssignedChats && conversation.status === 'human' && conversation.handoffReason === 'staff_assigned') {
      // Marked human only because of an auto-assignment before the option was on.
      patch.status = 'bot';
      patch.handoffReason = null;
      patch.handoffAssignee = null;
    } else if (conversation.status === 'bot' && humanOwns) {
      patch.status = 'human';
      patch.handoffReason = 'staff_assigned';
      patch.handedOffAt = now;
      patch.handoffAssignee = operator;
    } else if (conversation.status === 'human' && !humanOwns && this.holdExpired(account, conversation)) {
      // The chat is back with nobody (or the bot) and the hold is over.
      patch.status = 'bot';
    }
    await this.conversations.update(conversation.id, patch);

    await this.queue.add(
      'reply',
      { conversationId: conversation.id },
      {
        jobId: `wati-${conversation.id}-${inserted.raw[0].id}`,
        delay: WATI_DEBOUNCE_MS,
        attempts: 4,
        backoff: { type: 'fixed', delay: 5000 },
      },
    );
    return { accepted: true };
  }

  /**
   * WATI "Session Message Sent": the business sent a message in a chat. If a
   * human agent sent it (not this assistant, not a WATI chatbot/automation),
   * the agent has taken over: the assistant goes silent in that chat.
   */
  private async businessMessageSent(
    account: WatiAccount,
    payload: WatiWebhookPayload,
  ): Promise<{ accepted: boolean; reason?: string }> {
    const waId = String(payload.waId ?? '').replace(/[^0-9]/g, '');
    if (!waId) return { accepted: false, reason: 'no waId' };
    const localId = String(payload.localMessageId ?? '').trim();
    // Long replies go out in parts tagged <id>-1, <id>-2: check the base id too.
    const baseId = localId.replace(/-\d{1,2}$/, '');
    if (localId && ((await this.redis.exists(SENT_KEY(localId))) || (await this.redis.exists(SENT_KEY(baseId)))))
      return { accepted: false, reason: 'own message' };
    if (payload.chatbotTriggeredEventId) return { accepted: false, reason: 'chatbot message' };
    const operator = (payload.operatorEmail ?? '').trim().toLowerCase();
    if (!operator || operator === (account.botOperatorEmail ?? '')) return { accepted: false, reason: 'not an agent' };
    const conversation = await this.conversations.findOneBy({ accountId: account.id, waId });
    if (!conversation) return { accepted: false, reason: 'unknown chat' };
    // Our own send echoed without a localMessageId: match the WATI message id.
    const id = String(payload.id ?? '').slice(0, 200);
    if (id && (await this.messages.exist({ where: { conversationId: conversation.id, direction: 'out', watiMessageId: id } })))
      return { accepted: false, reason: 'own message' };
    if (conversation.status === 'human') return { accepted: true, reason: 'already with a person' };
    await this.conversations.update(conversation.id, {
      status: 'human',
      handoffReason: 'staff_replied',
      handedOffAt: new Date(),
      handoffAssignee: operator,
    });
    await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        direction: 'note',
        kind: 'agent',
        text: `Agent ${operator} replied in WATI; the assistant stops in this chat.`,
        meta: { watiMessageId: id || null },
        repliedAt: new Date(),
      }),
    );
    return { accepted: true, reason: 'agent took over' };
  }

  private holdExpired(account: WatiAccount, conversation: WatiConversation): boolean {
    if (!conversation.handedOffAt) return true;
    return Date.now() - conversation.handedOffAt.getTime() > account.humanHoldHours * 3600_000;
  }

  /** Queue worker: answer every unanswered inbound message of one chat. */
  async process(conversationId: string): Promise<void> {
    const lockKey = `wati:lock:${conversationId}`;
    const token = `${process.pid}-${Date.now()}`;
    const locked = await this.redis.set(lockKey, token, 'EX', 180, 'NX');
    if (!locked) throw new Error('conversation busy; retrying');
    try {
      await this.processLocked(conversationId);
    } finally {
      const current = await this.redis.get(lockKey);
      if (current === token) await this.redis.del(lockKey);
    }
  }

  private async processLocked(conversationId: string): Promise<void> {
    const conversation = await this.conversations.findOneBy({ id: conversationId });
    if (!conversation) return;
    const account = await this.accounts.get(conversation.accountId);
    const waId = conversation.waId;
    const pending = await this.messages.find({
      where: { conversationId: conversation.id, direction: 'in', repliedAt: IsNull() },
      order: { createdAt: 'ASC' },
    });
    if (!pending.length) return;

    // A person owns the chat, or this contact is not answered in the current
    // mode (off / test with another number): record only, staff answer as before.
    if (conversation.status !== 'bot' || !answersFor(account, waId)) {
      await this.markReplied(pending);
      return;
    }

    if (await this.overTurnLimit(account, conversation)) {
      await this.handoff(account, conversation, pending, FALLBACK_REPLY, {
        reason: 'turn_limit',
        summary: `The assistant answered ${account.maxAiTurnsPerDay} times today without a handoff; please take over.`,
      });
      return;
    }

    const rows = await this.recentRows(conversation.id);
    // Agents quote prices: once the customer asked, the assistant may send at
    // most two more replies (to pin down the part) before an agent takes over.
    const priceAsked = priceAskState(rows);
    if (priceAsked && priceAsked.repliesSince >= 2) {
      const last = pending[pending.length - 1]?.text ?? '';
      await this.handoff(account, conversation, pending, PRICE_HANDOFF_REPLY(last), {
        reason: 'price_or_discount',
        summary: `The customer asked for a price${priceAsked.question ? ` ("${priceAsked.question.slice(0, 160)}")` : ''}. Known so far: ${describeDetails(conversation.customerDetails)}.`,
      });
      return;
    }

    let run;
    try {
      if (!this.assistant.configured) throw new Error('ANTHROPIC_API_KEY is not set');
      run = await this.assistant.run({
        businessName: account.businessName,
        partLinkTemplate: account.partLinkTemplate,
        history: rows.filter((r) => r.direction !== 'note').map(toTurn),
        priceAsked: priceAsked ? { repliesSince: priceAsked.repliesSince } : null,
        customerName: conversation.senderName,
        customerDetails: conversation.customerDetails ?? {},
        leadStage: conversation.leadStage,
      });
    } catch (error) {
      const message = (error as Error).message;
      this.logger.error(`Assistant failed for a WATI chat: ${message}`);
      // Never leave the customer without an answer: hand the chat to a person.
      await this.accounts.recordError(account.id, `Assistant: ${message}`);
      await this.handoff(account, conversation, pending, FALLBACK_REPLY, {
        reason: 'ai_error',
        summary: `The assistant could not answer (${error instanceof AnthropicBillingError ? 'Anthropic credit/billing' : message.slice(0, 200)}). Please read the chat and reply.`,
      });
      return;
    }

    const details = { ...(conversation.customerDetails ?? {}), ...run.details };
    const leadStage = higherStage(conversation.leadStage, run.leadStage);
    await this.conversations.update(conversation.id, {
      customerDetails: details,
      leadStage,
      aiTurns: conversation.aiTurns + 1,
    });
    conversation.customerDetails = details;
    conversation.leadStage = leadStage;
    if (Object.keys(run.details).length)
      await this.wati.updateContactAttributes(await this.accounts.connection(account.id), waId, prefixed(run.details, leadStage));

    const meta = {
      toolCalls: run.toolCalls,
      usage: run.usage,
      timings: run.timings,
      seenParts: run.seenParts,
      ...(run.blockedReply ? { blockedReply: run.blockedReply } : {}),
      // From the first unanswered message reaching us to the reply being ready.
      sinceInboundMs: pending[0].createdAt ? Date.now() - new Date(pending[0].createdAt).getTime() : null,
    };
    if (run.handoff) {
      const fallback = run.handoff.reason === 'price_or_discount' ? PRICE_HANDOFF_REPLY(pending[pending.length - 1]?.text ?? '') : FALLBACK_REPLY;
      await this.handoff(account, conversation, pending, run.reply || fallback, run.handoff, meta);
      return;
    }
    if (!run.reply) {
      await this.handoff(account, conversation, pending, FALLBACK_REPLY, {
        reason: 'cannot_help',
        summary: 'The assistant produced no reply; please read the chat.',
      }, meta);
      return;
    }
    await this.send(account, conversation, run.reply, meta);
    await this.markReplied(pending);
  }

  private async overTurnLimit(account: WatiAccount, conversation: WatiConversation): Promise<boolean> {
    const since = new Date(Date.now() - 24 * 3600_000);
    const count = await this.messages
      .createQueryBuilder('m')
      .where('m.conversation_id = :id', { id: conversation.id })
      .andWhere(`m.direction = 'out'`)
      .andWhere('m.created_at > :since', { since })
      .getCount();
    return count >= account.maxAiTurnsPerDay;
  }

  /** The last 40 messages and notes of a chat, oldest first. */
  private async recentRows(conversationId: string): Promise<WatiMessage[]> {
    const rows = await this.messages.find({
      where: { conversationId },
      order: { createdAt: 'DESC' },
      take: 40,
    });
    return rows.reverse();
  }

  private async send(
    account: WatiAccount,
    conversation: WatiConversation,
    text: string,
    meta: Record<string, unknown> = {},
  ): Promise<boolean> {
    let ids: string[] = [];
    let error: string | null = null;
    const localMessageId = randomUUID();
    // Marked before sending: WATI's "message sent" webhook can arrive before sendText returns.
    await this.redis.set(SENT_KEY(localMessageId), '1', 'EX', 3600);
    const sendStarted = Date.now();
    try {
      ids = await this.wati.sendText(await this.accounts.connection(account.id), conversation.waId, text, localMessageId);
    } catch (err) {
      error = (err as Error).message;
      this.logger.error(`WATI send failed (${account.name}): ${error}`);
      await this.accounts.recordError(account.id, `Send: ${error}`);
    }
    // An undelivered reply is kept as a note: it is not part of the chat the
    // customer saw, so a retry must not replay it to Claude as said.
    await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        direction: error ? 'note' : 'out',
        watiMessageId: ids[0] ?? null,
        kind: 'text',
        text,
        meta: { ...meta, localMessageId, sendMs: Date.now() - sendStarted, ...(error ? { sendError: error } : {}) },
      }),
    );
    if (!error) await this.conversations.update(conversation.id, { lastReplyAt: new Date() });
    if (error) throw new Error(`WATI send failed: ${error}`);
    return true;
  }

  private async markReplied(rows: WatiMessage[]): Promise<void> {
    if (!rows.length) return;
    await this.messages
      .createQueryBuilder()
      .update(WatiMessage)
      .set({ repliedAt: () => 'now()' })
      .whereInIds(rows.map((row) => row.id))
      .execute();
  }

  /**
   * Hand the chat to a person: tell the customer, assign it in WATI, record
   * why. The bot stays silent until staff hand it back (or the hold expires).
   */
  async handoff(
    account: WatiAccount,
    conversation: WatiConversation,
    pending: WatiMessage[],
    customerText: string,
    handoff: { reason: HandoffReason | string; summary: string },
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    // The agent gets the listed Parts Search prices of every part shown in
    // this chat; the customer never sees them.
    const parts = await this.partsShown(conversation.id, (meta.seenParts as PriceRef[] | undefined) ?? []);
    handoff = { ...handoff, summary: withPriceReference(handoff.summary, parts, conversation.customerDetails?.wanted_part ?? '') };
    let sendFailed = false;
    try {
      await this.send(account, conversation, customerText, { ...meta, handoff: handoff.reason });
    } catch {
      sendFailed = true; // the assignment below still puts it in front of a person
    }
    await this.markReplied(pending);

    const emails = account.handoffEmails ?? [];
    let assignee: string | null = null;
    let assignError: string | null = null;
    if (emails.length) {
      // The customer's own agent first (same agent every time), then the
      // others, so one wrong or removed agent email never leaves a buyer unassigned.
      const start = hash(conversation.waId) % emails.length;
      const order = emails.map((_, i) => emails[(start + i) % emails.length]);
      const failures: string[] = [];
      for (const email of order) {
        try {
          await this.wati.assignOperator(await this.accounts.connection(account.id), conversation.waId, email);
          assignee = email;
          break;
        } catch (error) {
          failures.push(`${email}: ${(error as Error).message.slice(0, 300)}`);
          this.logger.error(`WATI handoff assignment to an agent failed: ${(error as Error).message.slice(0, 300)}`);
        }
      }
      // Keep the failures visible even when another agent took the chat, so a wrong email gets fixed.
      if (failures.length) assignError = (assignee ? `Assigned to ${assignee} after: ` : '') + failures.join(' | ').slice(0, 1000);
    } else {
      assignError = 'No handoff agent email is set for this WATI account; the chat is waiting unassigned in the WATI inbox.';
    }
    if (sendFailed) assignError = [assignError, 'The holding reply could not be sent.'].filter(Boolean).join(' ');

    await this.conversations.update(conversation.id, {
      status: 'human',
      handoffReason: String(handoff.reason).slice(0, 40),
      handoffSummary: handoff.summary,
      handedOffAt: new Date(),
      handoffAssignee: assignee,
      handoffError: assignError,
      ...(handoff.reason === 'ready_to_buy' ? { leadStage: 'ready_to_buy' as const } : {}),
    });
    await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        direction: 'note',
        kind: 'handoff',
        text: `Handed off (${handoff.reason}) to ${assignee ?? 'nobody'}: ${handoff.summary}`,
        meta: { assignError },
        repliedAt: new Date(),
      }),
    );
    if (assignee)
      await this.wati.updateContactAttributes(await this.accounts.connection(account.id), conversation.waId, {
        omni_handoff_reason: String(handoff.reason),
        omni_handoff_summary: handoff.summary.split('\n\nListed prices')[0].slice(0, 250),
        omni_listed_prices: parts
          .slice(-6)
          .map((p) => `${p.title || p.id}: ${p.price}`)
          .join('; ')
          .slice(0, 250),
      });
  }

  /** Parts (with listed prices) the assistant showed in this chat, oldest first. */
  private async partsShown(conversationId: string, current: PriceRef[]): Promise<PriceRef[]> {
    const rows = await this.messages.find({
      where: { conversationId, direction: 'out' },
      order: { createdAt: 'ASC' },
      take: 60,
    });
    const all = [...rows.flatMap((r) => (Array.isArray(r.meta?.seenParts) ? (r.meta!.seenParts as PriceRef[]) : [])), ...current];
    return [...new Map(all.filter((p) => p?.id && p.price).map((p) => [p.id, p])).values()];
  }

  /**
   * No query missed: any inbound message still unanswered after the
   * account's max silence (worker down, retries exhausted, WATI send
   * failing) is handed to a person.
   */
  async sweepUnanswered(): Promise<number> {
    const stale = await this.messages
      .createQueryBuilder('m')
      .innerJoin(WatiConversation, 'c', 'c.id = m.conversation_id')
      .innerJoin(WatiAccount, 'a', 'a.id = c.account_id')
      .where(`m.direction = 'in' AND m.replied_at IS NULL`)
      .andWhere(`a.mode <> 'off' AND a.is_active`)
      .andWhere(`m.created_at < now() - make_interval(secs => a.max_silence_seconds)`)
      .orderBy('m.createdAt', 'ASC')
      .limit(200)
      .getMany();
    const byConversation = new Map<string, WatiMessage[]>();
    for (const row of stale) {
      const list = byConversation.get(row.conversationId) ?? [];
      list.push(row);
      byConversation.set(row.conversationId, list);
    }
    let handed = 0;
    for (const [conversationId, rows] of byConversation) {
      const conversation = await this.conversations.findOneBy({ id: conversationId });
      if (!conversation) continue;
      if (await this.redis.exists(`wati:lock:${conversation.id}`)) continue; // a reply is being written
      const account = await this.accounts.get(conversation.accountId);
      if (conversation.status !== 'bot' || !answersFor(account, conversation.waId)) {
        await this.markReplied(rows);
        continue;
      }
      await this.handoff(account, conversation, rows, FALLBACK_REPLY, {
        reason: 'no_reply',
        summary: `No automatic reply within ${account.maxSilenceSeconds}s; please answer the customer.`,
      });
      handed++;
    }
    return handed;
  }

  /** Staff action: let the assistant answer this chat again. */
  async returnToBot(id: string): Promise<WatiConversation> {
    await this.conversations.update(id, { status: 'bot', handoffError: null });
    return this.conversations.findOneByOrFail({ id });
  }

  /** Staff action: take the chat over without the assistant. */
  async takeOver(id: string, userEmail: string | null): Promise<WatiConversation> {
    await this.conversations.update(id, {
      status: 'human',
      handoffReason: 'staff_took_over',
      handedOffAt: new Date(),
      handoffAssignee: userEmail,
    });
    return this.conversations.findOneByOrFail({ id });
  }
}

function describeInbound(payload: WatiWebhookPayload): string {
  const type = String(payload.type ?? 'text');
  const text = (payload.text ?? '').trim();
  const choice =
    payload.listReply?.title ??
    payload.interactiveButtonReply?.title ??
    payload.buttonReply?.text ??
    '';
  if (type === 'text' || (!type && text)) return text.slice(0, 4000);
  if (choice) return `[chose: ${choice}] ${text}`.trim().slice(0, 4000);
  if (type === 'location') return '[Customer shared a location]';
  const label: Record<string, string> = {
    image: 'a photo',
    video: 'a video',
    audio: 'a voice note',
    voice: 'a voice note',
    document: 'a document',
    sticker: 'a sticker',
  };
  return `[Customer sent ${label[type] ?? `a ${type} message`}${text ? ` with caption: ${text.slice(0, 1000)}` : ''}]`;
}

function higherStage(current: WatiLeadStage, next: WatiLeadStage | null): WatiLeadStage {
  if (!next) return current;
  return STAGE_ORDER.indexOf(next) > STAGE_ORDER.indexOf(current) ? next : current;
}

function prefixed(details: Record<string, string>, stage: WatiLeadStage): Record<string, string> {
  const out: Record<string, string> = { omni_lead_stage: stage };
  for (const [key, value] of Object.entries(details)) out[`omni_${key}`] = value;
  return out;
}

function hash(value: string): number {
  let h = 0;
  for (const char of value) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
}

function toTurn(row: WatiMessage): ChatTurn {
  return { role: row.direction === 'in' ? 'user' : 'assistant', text: row.text };
}

/**
 * Where the chat stands on price: the customer's first price question since
 * the last handoff/agent note, and how many assistant replies went out after it.
 */
export function priceAskState(
  rows: Pick<WatiMessage, 'direction' | 'text' | 'kind'>[],
): { repliesSince: number; question: string } | null {
  let start = 0;
  rows.forEach((r, i) => {
    // A handoff or an agent reply starts a new round; undelivered-reply notes do not.
    if (r.direction === 'note' && (r.kind === 'handoff' || r.kind === 'agent')) start = i + 1;
  });
  const idx = rows.findIndex((r, i) => i >= start && r.direction === 'in' && asksForPrice(r.text));
  if (idx < 0) return null;
  const repliesSince = rows.slice(idx + 1).filter((r) => r.direction === 'out').length;
  return { repliesSince, question: rows[idx].text };
}

function describeDetails(details: Record<string, string> | null | undefined): string {
  const parts = Object.entries(details ?? {})
    .filter(([, v]) => v)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
  return parts.length ? parts.join('; ') : 'see the chat';
}
