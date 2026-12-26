/**
 * Requests and answers of the Trading calls behind the store workspace's
 * Messages, Offers and Feedback views. Pure text in, plain objects out, so the
 * formats can be tested without eBay. Rules: docs/product/store-workspace.md.
 */

// ─── XML ───

export function xmlEscape(value: string): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function xmlDecode(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(value);
  if (cdata) return cdata[1];
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) =>
      String.fromCodePoint(parseInt(h, 16)),
    )
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

/**
 * `Men&apos;s` → `Men's`. Some listing titles are kept in the synced copy
 * with their XML escapes still on (KNOWN_ISSUES R41); this is for showing
 * them, the stored value is left alone.
 */
export const plainTitle = (title: string): string =>
  /&(?:#\d+|#x[0-9a-f]+|amp|quot|apos|lt|gt);/i.test(title)
    ? xmlDecode(title)
    : title;

const open = (name: string) => `<${name}(?:\\s[^>]*)?>`;

/** The text of the first `<name>` element, decoded; null when it is absent. */
export function tag(xml: string, name: string): string | null {
  const m = new RegExp(`${open(name)}([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? xmlDecode(m[1]).trim() : null;
}

/**
 * Words a person typed (a question, a title, feedback). eBay escapes these
 * twice (`I&amp;#039;m`), so what is left after the first pass is decoded again.
 */
export function words(xml: string, name: string): string | null {
  const once = tag(xml, name);
  if (once == null) return null;
  return /&(?:#\d+|#x[0-9a-f]+|amp|quot|apos|lt|gt);/i.test(once)
    ? xmlDecode(once)
    : once;
}

/** The inside of every `<name>` element, still as XML. */
export function blocks(xml: string, name: string): string[] {
  return [
    ...xml.matchAll(new RegExp(`${open(name)}([\\s\\S]*?)</${name}>`, 'g')),
  ].map((m) => m[1]);
}

/** An amount element such as `<Price currencyID="USD">12.50</Price>`. */
export function money(
  xml: string,
  name: string,
): { value: number; currency: string } | null {
  const m = new RegExp(
    `<${name}\\s[^>]*currencyID="([A-Z]{3})"[^>]*>([^<]*)</${name}>`,
  ).exec(xml);
  if (!m) return null;
  const value = Number(m[2]);
  return Number.isFinite(value) ? { value, currency: m[1] } : null;
}

const bool = (v: string | null) => v === 'true';
const int = (v: string | null) => {
  const n = Number(v);
  return v != null && Number.isFinite(n) ? n : null;
};

/** What eBay answered when it refused: its long message, else the short one. */
export function tradingFailure(xml: string): string | null {
  if (!/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) return null;
  const errors = blocks(xml, 'Errors')
    .filter((e) => tag(e, 'SeverityCode') !== 'Warning')
    .map((e) => tag(e, 'LongMessage') ?? tag(e, 'ShortMessage'))
    .filter((t): t is string => Boolean(t));
  return errors.length ? [...new Set(errors)].join(' ') : 'eBay refused it';
}

export class TradingRefusal extends Error {}

/** Throws eBay's own words when the call failed. */
export function assertTradingOk(xml: string): string {
  const failure = tradingFailure(xml);
  if (failure) throw new TradingRefusal(failure);
  return xml;
}

const pages = (xml: string) => ({
  total: int(tag(xml, 'TotalNumberOfEntries')) ?? 0,
  pages: int(tag(xml, 'TotalNumberOfPages')) ?? 0,
});

const pagination = (page: number, size: number) =>
  `  <Pagination><EntriesPerPage>${size}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>`;

// ─── Buyer questions (GetMemberMessages) ───

export type BuyerQuestion = {
  messageId: string;
  /** Unanswered or Answered. */
  status: string;
  buyer: string;
  subject: string;
  body: string;
  itemId: string | null;
  itemTitle: string | null;
  /** General, Shipping, Payment, MultipleItemShipping, CustomizedSubject… */
  questionType: string | null;
  askedAt: string | null;
  answers: string[];
  /** Pictures the buyer attached. */
  pictures: string[];
};

/** eBay answers at most 90 days back and needs the dates when no item is named. */
export function memberMessagesRequest(input: {
  from: Date;
  to: Date;
  status?: 'Unanswered' | 'Answered';
  itemId?: string;
  page?: number;
}): string {
  return [
    '  <MailMessageType>All</MailMessageType>',
    input.status ? `  <MessageStatus>${input.status}</MessageStatus>` : '',
    input.itemId ? `  <ItemID>${xmlEscape(input.itemId)}</ItemID>` : '',
    `  <StartCreationTime>${input.from.toISOString()}</StartCreationTime>`,
    `  <EndCreationTime>${input.to.toISOString()}</EndCreationTime>`,
    pagination(input.page ?? 1, 100),
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseMemberMessages(xml: string): {
  questions: BuyerQuestion[];
  total: number;
  pages: number;
} {
  const questions = blocks(xml, 'MemberMessageExchange').flatMap((x) => {
    const [question] = blocks(x, 'Question');
    const messageId = question && tag(question, 'MessageID');
    if (!question || !messageId) return [];
    const [item] = blocks(x, 'Item');
    return [
      {
        messageId,
        status: tag(x, 'MessageStatus') ?? 'Unanswered',
        buyer: tag(question, 'SenderID') ?? '',
        subject: words(question, 'Subject') ?? '',
        body: words(question, 'Body') ?? '',
        itemId: item ? tag(item, 'ItemID') : null,
        itemTitle: item ? words(item, 'Title') : null,
        questionType: tag(question, 'QuestionType'),
        askedAt: tag(x, 'CreationDate'),
        // A <Response> directly under the exchange is the seller's answer.
        // eBay leaves the answers out of most lists, so this is often empty.
        answers: blocks(
          x.replace(/<Question>[\s\S]*?<\/Question>/, ''),
          'Response',
        )
          .map((r) => xmlDecode(xmlDecode(r)).trim())
          .filter(Boolean),
        pictures: blocks(x, 'MessageMedia')
          .map((m) => tag(m, 'MediaURL'))
          .filter((u): u is string => Boolean(u && /^https:\/\//.test(u))),
      },
    ];
  });
  return { questions, ...pages(xml) };
}

/** An answer to a buyer's question; eBay allows 2,000 characters. */
export function replyToQuestionRequest(input: {
  parentMessageId: string;
  buyer: string;
  body: string;
  itemId?: string | null;
  /** Shown on the listing for every buyer to read. */
  showOnListing?: boolean;
}): string {
  return [
    input.itemId ? `  <ItemID>${xmlEscape(input.itemId)}</ItemID>` : '',
    '  <MemberMessage>',
    `    <Body>${xmlEscape(input.body)}</Body>`,
    `    <DisplayToPublic>${input.showOnListing ? 'true' : 'false'}</DisplayToPublic>`,
    '    <EmailCopyToSender>false</EmailCopyToSender>',
    `    <ParentMessageID>${xmlEscape(input.parentMessageId)}</ParentMessageID>`,
    `    <RecipientID>${xmlEscape(input.buyer)}</RecipientID>`,
    '  </MemberMessage>',
  ]
    .filter(Boolean)
    .join('\n');
}

export const BUYER_MESSAGE_TOPICS = [
  'General',
  'Shipping',
  'Payment',
  'MultipleItemShipping',
  'CustomizedSubject',
] as const;
export type BuyerMessageTopic = (typeof BUYER_MESSAGE_TOPICS)[number];

/** A new message to the buyer of an order (eBay: within 90 days of the sale). */
export function messageToBuyerRequest(input: {
  itemId: string;
  buyer: string;
  subject: string;
  body: string;
  topic?: BuyerMessageTopic;
}): string {
  return [
    `  <ItemID>${xmlEscape(input.itemId)}</ItemID>`,
    '  <MemberMessage>',
    `    <Subject>${xmlEscape(input.subject)}</Subject>`,
    `    <Body>${xmlEscape(input.body)}</Body>`,
    '    <EmailCopyToSender>false</EmailCopyToSender>',
    `    <QuestionType>${input.topic ?? 'General'}</QuestionType>`,
    `    <RecipientID>${xmlEscape(input.buyer)}</RecipientID>`,
    '  </MemberMessage>',
  ].join('\n');
}

// ─── eBay inbox (GetMyMessages) ───

export type InboxMessage = {
  messageId: string;
  sender: string;
  subject: string;
  receivedAt: string | null;
  read: boolean;
  replied: boolean;
  flagged: boolean;
  itemId: string | null;
  itemTitle: string | null;
  /** AskSellerQuestion, ResponseToASQQuestion, ContactEbayMember, … */
  type: string | null;
  canReply: boolean;
};

/** Headers only: the text of a message costs another call. */
export function inboxRequest(input: { from: Date; to: Date; page?: number }) {
  return [
    '  <DetailLevel>ReturnHeaders</DetailLevel>',
    '  <FolderID>0</FolderID>',
    `  <StartTime>${input.from.toISOString()}</StartTime>`,
    `  <EndTime>${input.to.toISOString()}</EndTime>`,
    pagination(input.page ?? 1, 100),
  ].join('\n');
}

export function parseInbox(xml: string): InboxMessage[] {
  return blocks(xml, 'Message').flatMap((m) => {
    const messageId = tag(m, 'MessageID');
    if (!messageId) return [];
    return [
      {
        messageId,
        sender: tag(m, 'Sender') ?? '',
        subject: words(m, 'Subject') ?? '',
        receivedAt: tag(m, 'ReceiveDate'),
        read: bool(tag(m, 'Read')),
        replied: bool(tag(m, 'Replied')),
        flagged: bool(tag(m, 'Flagged')),
        itemId: tag(m, 'ItemID'),
        itemTitle: words(m, 'ItemTitle'),
        type: tag(m, 'MessageType'),
        canReply: bool(tag(m, 'ResponseEnabled')),
      },
    ];
  });
}

/** Up to 10 messages with their text. */
export function inboxTextRequest(messageIds: string[]): string {
  return [
    '  <DetailLevel>ReturnMessages</DetailLevel>',
    '  <MessageIDs>',
    ...messageIds
      .slice(0, 10)
      .map((id) => `    <MessageID>${xmlEscape(id)}</MessageID>`),
    '  </MessageIDs>',
  ].join('\n');
}

/**
 * The words of an eBay inbox message. eBay sends a whole e-mail page; scripts,
 * styles and markup are dropped so only readable text reaches the screen.
 */
export function inboxText(
  xml: string,
): Array<{ messageId: string; text: string }> {
  return blocks(xml, 'Message').flatMap((m) => {
    const messageId = tag(m, 'MessageID');
    if (!messageId) return [];
    const html = tag(m, 'Text') ?? tag(m, 'Content') ?? '';
    const text = xmlDecode(
      html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' '),
    )
      .replace(/[ \t\r]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return [{ messageId, text: text.slice(0, 20_000) }];
  });
}

// ─── Which question an inbox message is, and what was written before ───

export type InboxQuestion = {
  /** The number the same message has in GetMemberMessages. */
  questionId: string;
  messageId: string;
  /** Someone answered it on eBay, even where eBay still lists it as unanswered. */
  replied: boolean;
};

/** The inbox messages that are buyer questions, with both their numbers. */
export function parseInboxQuestions(xml: string): InboxQuestion[] {
  return blocks(xml, 'Message').flatMap((m) => {
    const messageId = tag(m, 'MessageID');
    const questionId = tag(m, 'ExternalMessageID');
    return messageId && questionId
      ? [{ messageId, questionId, replied: bool(tag(m, 'Replied')) }]
      : [];
  });
}

export type ConversationPart = { from: 'us' | 'buyer'; text: string };

/**
 * What was written before an inbox message, oldest first. eBay sends it inside
 * the message's page, newest first, each part under "Your previous message" or
 * the other member's name.
 */
export function parseConversation(xml: string): ConversationPart[] {
  const [message] = blocks(xml, 'Message');
  const html = message ? (tag(message, 'Text') ?? '') : '';
  const plain = (s: string) =>
    xmlDecode(
      xmlDecode(s.replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')),
    )
      .replace(/[ \t\r\u00a0]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  return html
    .split(/(?=<[^>]*\sid=["']MessageHistory\d+["'])/)
    .flatMap((part): ConversationPart[] => {
      const written =
        /<div[^>]*\sid=["']UserInputtedText\d+["'][^>]*>([\s\S]*?)<\/div>/.exec(
          part,
        );
      const text = written ? plain(written[1]) : '';
      if (!text) return [];
      const ours = /Your previous message/i.test(part.slice(0, written!.index));
      return [{ from: ours ? 'us' : 'buyer', text }];
    })
    .reverse();
}

// ─── What a listing says (GetItem) ───

export function listingFactsRequest(itemId: string): string {
  return [
    `  <ItemID>${xmlEscape(itemId)}</ItemID>`,
    '  <DetailLevel>ReturnAll</DetailLevel>',
    '  <IncludeItemSpecifics>true</IncludeItemSpecifics>',
  ].join('\n');
}

export type ShippingChoice = {
  service: string;
  cost: string;
  /** eBay's estimate after the parcel is handed over, in business days. */
  days: string | null;
  to?: string[];
};
export type ListingFacts = {
  title: string;
  sku: string | null;
  state: string;
  price: string | null;
  available: number | null;
  acceptsOffers: boolean;
  condition: string | null;
  conditionNote: string | null;
  specifics: Record<string, string>;
  shipsWithinBusinessDays: number | null;
  shipsFrom: string | null;
  shippingInCountry: ShippingChoice[];
  shippingAbroad: ShippingChoice[];
  notShippedTo: string[];
  description: string | null;
};

/** What a buyer could read on the listing, without the page around it. */
export function parseListingFacts(xml: string): ListingFacts | null {
  const [item] = blocks(xml, 'Item');
  const title = item ? words(item, 'Title') : null;
  if (!item || !title) return null;
  const cash = (x: string, name: string) => {
    const m = money(x, name);
    return m ? `${m.value.toFixed(2)} ${m.currency}` : null;
  };
  const choices = (name: string): ShippingChoice[] =>
    blocks(item, name).map((s) => {
      const min = int(tag(s, 'ShippingTimeMin'));
      const max = int(tag(s, 'ShippingTimeMax'));
      const to = blocks(s, 'ShipToLocation').map(xmlDecode);
      const free =
        tag(s, 'FreeShipping') === 'true' ||
        money(s, 'ShippingServiceCost')?.value === 0;
      return {
        service: (tag(s, 'ShippingService') ?? '')
          .replace(/^US_/, '')
          .replaceAll('_', ' '),
        cost: free ? 'free' : (cash(s, 'ShippingServiceCost') ?? 'not known'),
        days: min != null && max != null ? `${min} to ${max}` : null,
        ...(to.length ? { to } : {}),
      };
    });
  const [status] = blocks(item, 'SellingStatus');
  const quantity = int(tag(item, 'Quantity'));
  const sold = status ? int(tag(status, 'QuantitySold')) : null;
  const [offers] = blocks(item, 'BestOfferDetails');
  const specifics = blocks(
    blocks(item, 'ItemSpecifics')[0] ?? '',
    'NameValueList',
  )
    .map(
      (n) =>
        [
          words(n, 'Name') ?? '',
          blocks(n, 'Value')
            .map((v) => xmlDecode(xmlDecode(v)))
            .join(', '),
        ] as const,
    )
    .filter(([name, v]) => name && v);
  const description = (tag(item, 'Description') ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const [details] = blocks(item, 'ShippingDetails');
  return {
    title,
    sku: tag(item, 'SKU'),
    state: (status && tag(status, 'ListingStatus')) ?? 'not known',
    price: status ? cash(status, 'CurrentPrice') : null,
    available: quantity == null ? null : Math.max(0, quantity - (sold ?? 0)),
    acceptsOffers: Boolean(
      offers && tag(offers, 'BestOfferEnabled') === 'true',
    ),
    condition: tag(item, 'ConditionDisplayName'),
    conditionNote: words(item, 'ConditionDescription'),
    specifics: Object.fromEntries(specifics),
    shipsWithinBusinessDays: int(tag(item, 'DispatchTimeMax')),
    shipsFrom: words(item, 'Location'),
    shippingInCountry: choices('ShippingServiceOptions'),
    shippingAbroad: choices('InternationalShippingServiceOption'),
    notShippedTo: blocks(details ?? '', 'ExcludeShipToLocation').map(xmlDecode),
    description:
      xmlDecode(xmlDecode(description))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 4000) || null,
  };
}

export function markInboxRequest(messageIds: string[], read: boolean): string {
  return [
    '  <MessageIDs>',
    ...messageIds
      .slice(0, 10)
      .map((id) => `    <MessageID>${xmlEscape(id)}</MessageID>`),
    '  </MessageIDs>',
    `  <Read>${read ? 'true' : 'false'}</Read>`,
  ].join('\n');
}

// ─── Best offers ───

export type BestOffer = {
  offerId: string;
  itemId: string;
  itemTitle: string | null;
  /** The listing's own price. */
  listPrice: { value: number; currency: string } | null;
  offer: { value: number; currency: string } | null;
  quantity: number;
  /** Pending, Active, Accepted, Declined, Expired, Retracted, Countered… */
  status: string;
  /** BuyerBestOffer, BuyerCounterOffer or SellerCounterOffer. */
  kind: string | null;
  buyer: string;
  buyerFeedback: number | null;
  buyerMessage: string | null;
  sellerMessage: string | null;
  expiresAt: string | null;
};

/** Every offer on the seller's listings; `Active` = still waiting for an answer. */
export function bestOffersRequest(input: {
  status: 'Active' | 'All';
  page?: number;
}): string {
  return [
    `  <BestOfferStatus>${input.status}</BestOfferStatus>`,
    '  <DetailLevel>ReturnAll</DetailLevel>',
    pagination(input.page ?? 1, 100),
  ].join('\n');
}

export function parseBestOffers(xml: string): BestOffer[] {
  const read = (offer: string, item: string): BestOffer[] => {
    const offerId = tag(offer, 'BestOfferID');
    const itemId = tag(item, 'ItemID');
    if (!offerId || !itemId) return [];
    const [buyer] = blocks(offer, 'Buyer');
    return [
      {
        offerId,
        itemId,
        itemTitle: words(item, 'Title'),
        listPrice: money(item, 'BuyItNowPrice') ?? money(item, 'CurrentPrice'),
        offer: money(offer, 'Price'),
        quantity: int(tag(offer, 'Quantity')) ?? 1,
        status: tag(offer, 'Status') ?? '',
        kind: tag(offer, 'BestOfferCodeType'),
        buyer: buyer ? (tag(buyer, 'UserID') ?? '') : '',
        buyerFeedback: buyer ? int(tag(buyer, 'FeedbackScore')) : null,
        buyerMessage: words(offer, 'BuyerMessage'),
        sellerMessage: words(offer, 'SellerMessage'),
        expiresAt: tag(offer, 'ExpirationTime'),
      },
    ];
  };
  const grouped = blocks(xml, 'ItemBestOffers');
  if (grouped.length)
    return grouped.flatMap((g) => {
      const item = blocks(g, 'Item')[0] ?? '';
      return blocks(g, 'BestOffer').flatMap((o) => read(o, item));
    });
  // With an ItemID in the request eBay answers one flat list and one <Item>.
  const item = blocks(xml, 'Item')[0] ?? '';
  return blocks(xml, 'BestOffer').flatMap((o) => read(o, item));
}

export type OfferAnswer =
  | { action: 'Accept' | 'Decline'; message?: string }
  | {
      action: 'Counter';
      price: number;
      currency: string;
      quantity: number;
      message?: string;
    };

export function respondToOfferRequest(
  itemId: string,
  offerId: string,
  answer: OfferAnswer,
): string {
  return [
    `  <ItemID>${xmlEscape(itemId)}</ItemID>`,
    `  <BestOfferID>${xmlEscape(offerId)}</BestOfferID>`,
    `  <Action>${answer.action}</Action>`,
    answer.message?.trim()
      ? `  <SellerResponse>${xmlEscape(answer.message.trim())}</SellerResponse>`
      : '',
    answer.action === 'Counter'
      ? `  <CounterOfferPrice currencyID="${xmlEscape(answer.currency)}">${answer.price.toFixed(2)}</CounterOfferPrice>\n  <CounterOfferQuantity>${Math.trunc(answer.quantity)}</CounterOfferQuantity>`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** eBay answers per offer; a refused one carries its own reason. */
export function offerAnswerResult(xml: string, offerId: string): string | null {
  for (const b of blocks(xml, 'BestOffer')) {
    if (tag(b, 'BestOfferID') !== offerId) continue;
    const status = tag(b, 'CallStatus');
    if (status && status !== 'Success')
      return tag(b, 'LongMessage') ?? tag(b, 'ShortMessage') ?? status;
  }
  return null;
}

// ─── Feedback ───

export type FeedbackEntry = {
  feedbackId: string;
  from: string;
  fromScore: number | null;
  /** Positive, Neutral or Negative. */
  rating: string;
  text: string;
  at: string | null;
  itemId: string | null;
  itemTitle: string | null;
  price: { value: number; currency: string } | null;
  transactionId: string | null;
  orderLineItemId: string | null;
  /** The seller's reply, when one was given. */
  reply: string | null;
};

export type FeedbackSummary = {
  score: number | null;
  positive: number | null;
  neutral: number | null;
  negative: number | null;
  /** Share of positive ratings in the last 12 months, 0 to 100. */
  positivePercent: number | null;
};

export function feedbackRequest(input: {
  page?: number;
  rating?: 'Positive' | 'Neutral' | 'Negative';
}): string {
  return [
    '  <DetailLevel>ReturnAll</DetailLevel>',
    '  <FeedbackType>FeedbackReceivedAsSeller</FeedbackType>',
    input.rating ? `  <CommentType>${input.rating}</CommentType>` : '',
    pagination(input.page ?? 1, 50),
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseFeedback(xml: string): {
  entries: FeedbackEntry[];
  summary: FeedbackSummary;
  total: number;
  pages: number;
} {
  const entries = blocks(xml, 'FeedbackDetail').flatMap((f) => {
    const feedbackId = tag(f, 'FeedbackID');
    if (!feedbackId) return [];
    return [
      {
        feedbackId,
        from: tag(f, 'CommentingUser') ?? '',
        fromScore: int(tag(f, 'CommentingUserScore')),
        rating: tag(f, 'CommentType') ?? '',
        text: words(f, 'CommentText') ?? '',
        at: tag(f, 'CommentTime'),
        itemId: tag(f, 'ItemID'),
        itemTitle: words(f, 'ItemTitle'),
        price: money(f, 'ItemPrice'),
        transactionId: tag(f, 'TransactionID'),
        orderLineItemId: tag(f, 'OrderLineItemID'),
        reply: words(f, 'FeedbackResponse'),
      },
    ];
  });
  const [summary] = blocks(xml, 'FeedbackSummary');
  const positive = summary
    ? int(tag(summary, 'UniquePositiveFeedbackCount'))
    : null;
  const negative = summary
    ? int(tag(summary, 'UniqueNegativeFeedbackCount'))
    : null;
  return {
    entries,
    summary: {
      score: int(tag(xml, 'FeedbackScore')),
      positive,
      neutral: summary ? int(tag(summary, 'UniqueNeutralFeedbackCount')) : null,
      negative,
      positivePercent:
        positive != null && negative != null && positive + negative > 0
          ? Math.round((positive / (positive + negative)) * 1000) / 10
          : null,
    },
    ...pages(xml),
  };
}

/** A public reply under a buyer's feedback; eBay allows 500 characters. */
export function replyToFeedbackRequest(input: {
  feedbackId: string;
  buyer: string;
  text: string;
  itemId?: string | null;
  transactionId?: string | null;
  orderLineItemId?: string | null;
}): string {
  return [
    `  <FeedbackID>${xmlEscape(input.feedbackId)}</FeedbackID>`,
    input.itemId ? `  <ItemID>${xmlEscape(input.itemId)}</ItemID>` : '',
    input.orderLineItemId
      ? `  <OrderLineItemID>${xmlEscape(input.orderLineItemId)}</OrderLineItemID>`
      : input.transactionId
        ? `  <TransactionID>${xmlEscape(input.transactionId)}</TransactionID>`
        : '',
    `  <ResponseText>${xmlEscape(input.text)}</ResponseText>`,
    '  <ResponseType>Reply</ResponseType>',
    `  <TargetUserID>${xmlEscape(input.buyer)}</TargetUserID>`,
  ]
    .filter(Boolean)
    .join('\n');
}

export type AwaitingFeedback = {
  itemId: string;
  itemTitle: string | null;
  buyer: string;
  transactionId: string | null;
  orderLineItemId: string | null;
  endedAt: string | null;
};

export function awaitingFeedbackRequest(page = 1): string {
  return ['  <Sort>EndTimeDescending</Sort>', pagination(page, 100)].join('\n');
}

/** Sales the seller has not left feedback for yet. */
export function parseAwaitingFeedback(xml: string): {
  items: AwaitingFeedback[];
  total: number;
  pages: number;
} {
  const items = blocks(xml, 'Transaction').flatMap((t) => {
    const [item] = blocks(t, 'Item');
    const [buyer] = blocks(t, 'Buyer');
    const itemId = item && tag(item, 'ItemID');
    const user = buyer && tag(buyer, 'UserID');
    // eBay lists purchases too (no <Buyer>), and sales the seller has already
    // rated while the buyer has not (<FeedbackLeft>). Neither needs anything.
    if (!itemId || !user || /<FeedbackLeft>/.test(t)) return [];
    return [
      {
        itemId,
        itemTitle: words(item, 'Title'),
        buyer: user,
        transactionId: tag(t, 'TransactionID'),
        orderLineItemId: tag(t, 'OrderLineItemID'),
        endedAt: tag(item, 'EndTime'),
      },
    ];
  });
  return { items, ...pages(xml) };
}

/** Sellers can only leave positive feedback; eBay allows 500 characters. */
export function leaveFeedbackRequest(input: {
  itemId: string;
  buyer: string;
  text: string;
  transactionId?: string | null;
  orderLineItemId?: string | null;
}): string {
  return [
    `  <ItemID>${xmlEscape(input.itemId)}</ItemID>`,
    input.orderLineItemId
      ? `  <OrderLineItemID>${xmlEscape(input.orderLineItemId)}</OrderLineItemID>`
      : input.transactionId
        ? `  <TransactionID>${xmlEscape(input.transactionId)}</TransactionID>`
        : '',
    `  <CommentText>${xmlEscape(input.text)}</CommentText>`,
    '  <CommentType>Positive</CommentType>',
    `  <TargetUser>${xmlEscape(input.buyer)}</TargetUser>`,
  ]
    .filter(Boolean)
    .join('\n');
}
