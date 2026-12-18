import { BadRequestException } from '@nestjs/common';
import { answersFor } from './entities/wati-account.entity.js';
import { TokenEncryptionService } from '../channels/token-encryption.service.js';
import { validateEndpoint, WatiAccountsService } from './wati-accounts.service.js';
import { splitMessage } from './wati.client.js';
import { compactDetail, compactPart, WatiAssistantService } from './wati-assistant.service.js';
import { priceAskState, WatiConversationService } from './wati-conversation.service.js';
import { asksForPrice } from './wati.constants.js';
import { FALLBACK_REPLY } from './wati.constants.js';

const ACCOUNT = {
  id: 'a1',
  name: 'Test WATI',
  mode: 'all' as const,
  isActive: true,
  testNumbers: [] as string[],
  handoffEmails: ['sales@x.com'],
  botOperatorEmail: null,
  businessName: 'PartsBazar360',
  partLinkTemplate: null,
  maxSilenceSeconds: 180,
  humanHoldHours: 24,
  maxAiTurnsPerDay: 40,
};

describe('answersFor (rollout modes)', () => {
  it('answers nobody when off or inactive', () => {
    expect(answersFor({ ...ACCOUNT, mode: 'off' }, '971500000001')).toBe(false);
    expect(answersFor({ ...ACCOUNT, isActive: false }, '971500000001')).toBe(false);
  });

  it('test mode answers only allow-listed numbers', () => {
    const account = { ...ACCOUNT, mode: 'test' as const, testNumbers: ['971500000001', '923001234567'] };
    expect(answersFor(account, '+971 50 000 0001')).toBe(true);
    expect(answersFor(account, '923001234567')).toBe(true);
    expect(answersFor(account, '971500000002')).toBe(false);
  });

  it('all mode answers everyone', () => {
    expect(answersFor(ACCOUNT, '1')).toBe(true);
  });
});

describe('validateEndpoint', () => {
  it('accepts a WATI endpoint and trims the trailing slash', () => {
    expect(validateEndpoint('https://live-mt-server.wati.io/123456/')).toBe('https://live-mt-server.wati.io/123456');
  });
  it.each(['http://live-mt-server.wati.io/1', 'https://127.0.0.1/1', 'https://localhost/1', 'https://x.wati.io/1?a=b', 'nope'])(
    'rejects %s',
    (url) => expect(() => validateEndpoint(url)).toThrow(BadRequestException),
  );
});

describe('splitMessage', () => {
  it('keeps short text whole and splits long text under the limit', () => {
    expect(splitMessage('hi')).toEqual(['hi']);
    const long = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'x'.repeat(200)}`).join('\n\n');
    const parts = splitMessage(long, 1000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
  });
});

describe('buyer-facing part data', () => {
  it('compactPart leaves out seller and source fields', () => {
    const out = compactPart(
      {
        id: 'p1',
        title: 'Brake pad',
        minPrice: 10,
        maxPrice: 12,
        currencies: ['AED'],
        sellerNames: ['Secret Supplier'],
        sourceTags: ['napa'],
        years: [2018, 2016, 2017],
      },
      'https://x/p1',
    );
    expect(JSON.stringify(out)).not.toMatch(/Secret Supplier|napa/);
    // Agents quote prices: Claude never sees them.
    expect(JSON.stringify(out)).not.toMatch(/AED|"10|12"|price/i);
    expect(out.fits.years).toBe('2016-2018');
  });

  it('compactDetail strips nested seller/cost keys', () => {
    const out = compactDetail({
      title: 'Pad',
      offers: [{ price: 10, sellerName: 'S', sellerBasePrice: 5, condition: 'new' }],
    });
    expect(JSON.stringify(out)).not.toMatch(/sellerName|BasePrice|price/i);
    expect(JSON.stringify(out)).toContain('"condition":"new"');
  });
});

describe('WatiAssistantService.run', () => {
  const partsSearch = {
    searchPublic: jest.fn().mockResolvedValue({
      results: [{ id: 'p1', title: 'Oil filter', minPrice: 20, currencies: ['AED'], inStock: true }],
      pagination: { totalResults: 1 },
      corrections: [],
    }),
  };

  it('runs tools then returns the final text and handoff', async () => {
    const create = jest
      .fn()
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 5 },
        content: [
          { type: 'tool_use', id: 't1', name: 'search_parts', input: { query: 'oil filter' } },
          {
            type: 'tool_use',
            id: 't2',
            name: 'handoff_to_human',
            input: { reason: 'ready_to_buy', summary: 'Wants p1 x2' },
          },
        ],
      })
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5 },
        content: [{ type: 'text', text: 'A specialist will continue here.' }],
      });
    const service = new WatiAssistantService(
      { create, isConfigured: () => true } as never,
      partsSearch as never,
      {} as never,
    );
    const result = await service.run({
      businessName: 'PartsBazar360',
      partLinkTemplate: 'https://shop.example/p/{id}',
      history: [{ role: 'user', text: 'I need an oil filter, I will take 2' }],
      customerName: null,
      customerDetails: {},
      leadStage: 'new',
    });
    expect(result.reply).toBe('A specialist will continue here.');
    expect(result.handoff).toEqual({ reason: 'ready_to_buy', summary: 'Wants p1 x2' });
    expect(result.leadStage).toBe('ready_to_buy');
    expect(partsSearch.searchPublic).toHaveBeenCalledWith(expect.objectContaining({ q: 'oil filter' }));
    expect(create.mock.calls[1][0].messages.at(-1).content[0].content).toContain('https://shop.example/p/p1');
    expect(create.mock.calls[1][0].messages.at(-1).content[0].content).not.toMatch(/AED|price/i);
    expect(result.seenParts).toEqual([{ id: 'p1', title: 'Oil filter', price: '20 AED' }]);
    // Second call carries the tool results back.
    const second = create.mock.calls[1][0].messages;
    expect(second[second.length - 1].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1' });
  });
});

describe('WatiAssistantService tools run in parallel', () => {
  it('starts every tool call of a round before the first one finishes', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const slow = () =>
      new Promise((resolve) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        setTimeout(() => {
          inFlight--;
          resolve({ results: [], pagination: { totalResults: 0 }, corrections: [] });
        }, 30);
      });
    const create = jest
      .fn()
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        usage: {},
        content: [
          { type: 'tool_use', id: 'a', name: 'search_parts', input: { query: 'camry tail light' } },
          { type: 'tool_use', id: 'b', name: 'search_parts', input: { query: 'camrey tail light' } },
        ],
      })
      .mockResolvedValueOnce({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: 'ok' }] });
    const service = new WatiAssistantService({ create, isConfigured: () => true } as never, { searchPublic: jest.fn(slow) } as never, {} as never);
    const r = await service.run({ businessName: 'X', partLinkTemplate: null, history: [{ role: 'user', text: 'tail light' }], customerName: null, customerDetails: {}, leadStage: 'new' });
    expect(maxInFlight).toBe(2);
    expect(r.timings.claudeMs).toHaveLength(2);
    const ids = create.mock.calls[1][0].messages.at(-1).content.map((b: { tool_use_id: string }) => b.tool_use_id);
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('price questions', () => {
  it.each(['How much is it?', 'price?', 'كم السعر', 'بكم', 'كم؟', 'كم تكلف', 'iska kitna hai', 'any discount?', 'قیمت کیا ہے', 'افرهول كم يكلف'])('detects %s', (t) =>
    expect(asksForPrice(t)).toBe(true),
  );
  it.each(['I need camry 2018 tail lights', 'left side please', 'السلام عليكم', 'وعليكم السلام، أحتاج فانوس'])('ignores %s', (t) =>
    expect(asksForPrice(t)).toBe(false),
  );

  it('counts assistant replies since the first price question, reset by a handoff note', () => {
    const r = (direction: string, text: string, kind = 'text') => ({ direction, text, kind }) as never;
    expect(priceAskState([r('in', 'tail light'), r('out', 'which side?')])).toBeNull();
    expect(priceAskState([r('in', 'how much?'), r('out', 'which side?'), r('in', 'left'), r('out', 'how many?')])?.repliesSince).toBe(2);
    expect(priceAskState([r('in', 'how much?'), r('note', 'handed off', 'handoff'), r('in', 'hello')])).toBeNull();
    expect(priceAskState([r('in', 'how much?'), r('note', 'not delivered', 'text'), r('out', 'x')])?.repliesSince).toBe(1);
  });
});

describe('assistant never sends a price', () => {
  it('asks Claude to rewrite a reply with a price, and hands off if it still has one', async () => {
    const reply = (text: string) => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text }] });
    const mk = (...replies: unknown[]) => {
      const create = jest.fn();
      for (const r of replies) create.mockResolvedValueOnce(r);
      return { create, service: new WatiAssistantService({ create, isConfigured: () => true } as never, {} as never, {} as never) };
    };
    const input = { businessName: 'X', partLinkTemplate: null, history: [{ role: 'user' as const, text: 'how much?' }], customerName: null, customerDetails: {}, leadStage: 'new' as const };

    const a = mk(reply('It is 185 AED'), reply('A sales specialist will send the best price shortly.'));
    const ra = await a.service.run(input);
    expect(ra.reply).toBe('A sales specialist will send the best price shortly.');
    expect(ra.handoff).toBeNull();
    expect(JSON.stringify(a.create.mock.calls[1][0].messages.at(-1))).toMatch(/Never state prices/);

    const b = mk(reply('It is 185 AED'), reply('Fine, USD 50'));
    const rb = await b.service.run(input);
    expect(rb.reply).toBe('');
    expect(rb.blockedReply).toBe('Fine, USD 50');
    expect(rb.handoff?.reason).toBe('price_or_discount');
  });
});

describe('WatiConversationService', () => {
  function build(accountPatch: Partial<typeof ACCOUNT>, assistantRun?: jest.Mock) {
    const account = { ...ACCOUNT, ...accountPatch };
    const conn = { endpoint: 'https://live-mt-server.wati.io/1', token: 't' };
    const accounts = {
      get: jest.fn().mockResolvedValue(account),
      connection: jest.fn().mockResolvedValue(conn),
      recordError: jest.fn(),
      touchWebhook: jest.fn(),
    };
    const conversation = {
      id: 'c1',
      accountId: 'a1',
      waId: '971500000001',
      status: 'bot',
      leadStage: 'new',
      customerDetails: {},
      aiTurns: 0,
      senderName: 'Ali',
    };
    const pending = [{ id: 'm1', direction: 'in', text: 'hi', createdAt: new Date(Date.now() - 2000) }];
    const conversations = {
      findOneBy: jest.fn().mockResolvedValue(conversation),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const qb: Record<string, jest.Mock> = {};
    for (const k of ['where', 'andWhere', 'update', 'set', 'whereInIds', 'innerJoin', 'orderBy', 'take', 'limit']) qb[k] = jest.fn(() => qb);
    qb.getCount = jest.fn().mockResolvedValue(0);
    qb.execute = jest.fn().mockResolvedValue({});
    const messages = {
      exist: jest.fn().mockResolvedValue(false),
      find: jest.fn().mockResolvedValue(pending),
      save: jest.fn().mockResolvedValue({}),
      create: jest.fn((v) => v),
      createQueryBuilder: jest.fn(() => qb),
    };
    const keys = new Set<string>();
    const redis = {
      set: jest.fn(async (k: string) => {
        keys.add(k);
        return 'OK';
      }),
      get: jest.fn(),
      del: jest.fn(),
      exists: jest.fn(async (k: string) => (keys.has(k) ? 1 : 0)),
    };
    const assistant = { configured: true, run: assistantRun ?? jest.fn() };
    const wati = {
      sendText: jest.fn().mockResolvedValue(['w1']),
      assignOperator: jest.fn().mockResolvedValue(undefined),
      updateContactAttributes: jest.fn().mockResolvedValue(undefined),
    };
    const service = new WatiConversationService(
      conversations as never,
      messages as never,
      {} as never,
      redis as never,
      assistant as never,
      wati as never,
      accounts as never,
    );
    return { service, conversations, messages, assistant, wati, qb, conn, redis, keys, account, conversation };
  }

  it('in test mode, a number not on the list is recorded only', async () => {
    const t = build({ mode: 'test', testNumbers: ['111111111'] });
    await t.service.process('c1');
    expect(t.assistant.run).not.toHaveBeenCalled();
    expect(t.wati.sendText).not.toHaveBeenCalled();
  });

  it('replies to a test number', async () => {
    const run = jest.fn().mockResolvedValue({ reply: 'Hello!', handoff: null, details: {}, leadStage: null, toolCalls: [], usage: {}, timings: { claudeMs: [], totalMs: 0 } });
    const t = build({ mode: 'test', testNumbers: ['971500000001'] }, run);
    await t.service.process('c1');
    expect(t.wati.sendText).toHaveBeenCalledWith(t.conn, '971500000001', 'Hello!', expect.any(String));
    // The send is tagged, so WATI's "message sent" echo is recognised as ours.
    const localId = t.wati.sendText.mock.calls[0][3];
    expect(t.keys.has(`wati:sent:${localId}`)).toBe(true);
    expect(t.wati.assignOperator).not.toHaveBeenCalled();
  });

  it('hands a ready buyer to a human operator', async () => {
    const run = jest.fn().mockResolvedValue({
      reply: 'A specialist will continue here.',
      handoff: { reason: 'ready_to_buy', summary: 'Wants p1' },
      details: { name: 'Ali' },
      leadStage: 'ready_to_buy',
      toolCalls: [],
      usage: {},
    });
    const t = build({}, run);
    await t.service.process('c1');
    expect(t.wati.sendText).toHaveBeenCalledWith(t.conn, '971500000001', 'A specialist will continue here.', expect.any(String));
    expect(t.wati.assignOperator).toHaveBeenCalledWith(t.conn, '971500000001', 'sales@x.com');
    expect(t.conversations.update).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ status: 'human', handoffReason: 'ready_to_buy', handoffAssignee: 'sales@x.com' }),
    );
  });

  it('falls back to the next agent when WATI does not know the first one', async () => {
    const run = jest.fn().mockResolvedValue({ reply: 'A specialist will continue.', handoff: { reason: 'ready_to_buy', summary: 'x' }, details: {}, leadStage: null, toolCalls: [], usage: {}, timings: { claudeMs: [], totalMs: 0 }, seenParts: [] });
    const t = build({ handoffEmails: ['ghost@x.com', 'real@x.com'] }, run);
    // Whichever agent is tried first is unknown to WATI; the other one takes the chat.
    t.wati.assignOperator.mockRejectedValueOnce(new Error('Assignee Not Found'));
    await t.service.process('c1');
    const [first, second] = t.wati.assignOperator.mock.calls.map((c: unknown[]) => c[2]);
    expect(new Set([first, second])).toEqual(new Set(['ghost@x.com', 'real@x.com']));
    const update = (t.conversations.update as jest.Mock).mock.calls.find((c) => c[1].status === 'human')[1];
    expect(update.handoffAssignee).toBe(second);
    expect(update.handoffError).toBe(`Assigned to ${second} after: ${first}: Assignee Not Found`);
  });

  it('when Claude fails, the customer still gets an answer and a human gets the chat', async () => {
    const run = jest.fn().mockRejectedValue(new Error('credit balance is too low'));
    const t = build({}, run);
    await t.service.process('c1');
    expect(t.wati.sendText).toHaveBeenCalledWith(t.conn, '971500000001', FALLBACK_REPLY, expect.any(String));
    expect(t.wati.assignOperator).toHaveBeenCalled();
    expect(t.conversations.update).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'human', handoffReason: 'ai_error' }));
  });

  describe('agent replies in WATI (Session Message Sent)', () => {
    const sent = { eventType: 'sessionMessageSent_v2', owner: true, waId: '971500000001', id: 'w-1', operatorEmail: 'agent@x.com' };
    const withConv = (t: ReturnType<typeof build>) => {
      (t.conversations as unknown as { findOneBy: jest.Mock }).findOneBy.mockResolvedValue(t.conversation);
      return t;
    };

    it('an agent reply makes the chat human', async () => {
      const t = withConv(build({}));
      const r = await t.service.ingest(t.account as never, sent);
      expect(r.reason).toBe('agent took over');
      expect(t.conversations.update).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'human', handoffReason: 'staff_replied', handoffAssignee: 'agent@x.com' }));
    });

    it("the assistant's own message is ignored (by localMessageId, also for split parts)", async () => {
      const t = withConv(build({}));
      t.keys.add('wati:sent:abc-123');
      expect((await t.service.ingest(t.account as never, { ...sent, localMessageId: 'abc-123' })).reason).toBe('own message');
      expect((await t.service.ingest(t.account as never, { ...sent, localMessageId: 'abc-123-1' })).reason).toBe('own message');
      expect(t.conversations.update).not.toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'human' }));
    });

    it('chatbot and operator-less messages are ignored', async () => {
      const t = withConv(build({}));
      expect((await t.service.ingest(t.account as never, { ...sent, chatbotTriggeredEventId: 'flow-1' })).reason).toBe('chatbot message');
      expect((await t.service.ingest(t.account as never, { ...sent, operatorEmail: null })).reason).toBe('not an agent');
    });
  });

  it('with answerAssignedChats, an auto-assignment does not silence the assistant', async () => {
    const t = build({ answerAssignedChats: true } as never);
    const conversations = t.conversations as unknown as Record<string, jest.Mock>;
    const qbIns: Record<string, jest.Mock> = {};
    for (const k of ['insert', 'into', 'values', 'orIgnore', 'returning']) qbIns[k] = jest.fn(() => qbIns);
    qbIns.execute = jest.fn().mockResolvedValue({ raw: [{ id: 'm9' }] });
    conversations.createQueryBuilder = jest.fn(() => qbIns);
    conversations.findOneByOrFail = jest.fn().mockResolvedValue({ ...t.conversation, status: 'human', handoffReason: 'staff_assigned' });
    (t.messages as unknown as Record<string, jest.Mock>).createQueryBuilder = jest.fn(() => qbIns);
    (t.service as unknown as { queue: unknown }).queue = { add: jest.fn() };
    await t.service.ingest(t.account as never, { eventType: 'message', type: 'text', text: 'hi', waId: '971500000001', whatsappMessageId: 'x', operatorEmail: 'auto@x.com' });
    expect(t.conversations.update).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'bot', handoffReason: null }));
  });

  it('after two replies since a price question, an agent takes over without asking Claude', async () => {
    const run = jest.fn();
    const t = build({}, run);
    const rows = [
      { id: 'r1', direction: 'in', kind: 'text', text: 'كم السعر part-0009', createdAt: new Date(), meta: null },
      { id: 'r2', direction: 'out', kind: 'text', text: 'يمين أو يسار؟', createdAt: new Date(), meta: { seenParts: [{ id: 'part-0009', title: 'Tail lamp', price: '199.99 USD' }] } },
      { id: 'r3', direction: 'in', kind: 'text', text: 'يسار', createdAt: new Date(), meta: null },
      { id: 'r4', direction: 'out', kind: 'text', text: 'كم قطعة؟', createdAt: new Date(), meta: null },
      { id: 'r5', direction: 'in', kind: 'text', text: 'واحدة', createdAt: new Date(), meta: null },
    ];
    (t.messages as unknown as { find: jest.Mock }).find.mockImplementation(async (q: { where: Record<string, unknown> }) => {
      if (q.where.repliedAt !== undefined) return [rows[4]];
      if (q.where.direction === 'out') return rows.filter((r) => r.direction === 'out');
      return [...rows].reverse();
    });
    await t.service.process('c1');
    expect(run).not.toHaveBeenCalled();
    expect(t.wati.sendText.mock.calls[0][2]).toMatch(/أفضل سعر/);
    const update = (t.conversations.update as jest.Mock).mock.calls.find((c) => c[1].status === 'human')[1];
    expect(update.handoffReason).toBe('price_or_discount');
    expect(update.handoffSummary).toContain('Tail lamp (id part-0009): 199.99 USD');
    expect(t.wati.updateContactAttributes).toHaveBeenCalledWith(t.conn, '971500000001', expect.objectContaining({ omni_listed_prices: 'Tail lamp: 199.99 USD' }));
  });

  it('sweeper hands over chats left unanswered', async () => {
    const t = build({});
    t.qb.getMany = jest.fn().mockResolvedValue([{ id: 'm1', conversationId: 'c1', direction: 'in' }]);
    const handed = await t.service.sweepUnanswered();
    expect(handed).toBe(1);
    expect(t.conversations.update).toHaveBeenCalledWith('c1', expect.objectContaining({ handoffReason: 'no_reply' }));
  });
});

describe('WatiAccountsService credentials', () => {
  it('stores the token and webhook secret encrypted and finds the account by secret', async () => {
    const crypto = new TokenEncryptionService({ get: (_k: string, d = '') => (_k === 'TOKEN_ENCRYPTION_KEY' ? 'a'.repeat(64) : d) } as never);
    let row: Record<string, unknown> = {};
    const qb = {
      addSelect: jest.fn(() => qb),
      where: jest.fn(() => qb),
      getOne: jest.fn(async () => ({ ...row })),
    };
    const repo = {
      exist: jest.fn().mockResolvedValue(false),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => (row = { ...v, id: 'a1' })),
      createQueryBuilder: jest.fn(() => qb),
      findOne: jest.fn(async ({ where }) => (where.webhookSecretHash === row.webhookSecretHash ? { id: 'a1' } : null)),
      update: jest.fn(),
    };
    const service = new WatiAccountsService(repo as never, crypto, {} as never);
    const token = 'eyJhbGciOiJIUzI1NiJ9.secret-token-value';
    const { webhookSecret } = await service.create(
      { name: 'Shop', apiEndpoint: 'https://live-mt-server.wati.io/99', apiToken: `Bearer ${token}` },
      null,
    );
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(webhookSecret);
    expect(await service.connection('a1')).toEqual({ endpoint: 'https://live-mt-server.wati.io/99', token });
    expect((await service.findBySecret(webhookSecret))?.id).toBe('a1');
    expect(await service.findBySecret('x'.repeat(32))).toBeNull();
  });
});
