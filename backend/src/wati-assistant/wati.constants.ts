export const WATI_INBOUND_QUEUE = 'wati-inbound';

export interface WatiInboundJob {
  conversationId: string;
}

/** Text a customer gets when the assistant cannot answer and a person takes over. */
export const FALLBACK_REPLY =
  'Thanks for your message! A member of our sales team will reply to you here shortly.';

/** Wait this long after an inbound message so a burst of messages gets one reply. */
export const WATI_DEBOUNCE_MS = Number(process.env.WATI_DEBOUNCE_MS ?? 1500);

/**
 * The customer asks about price (English, Arabic, Urdu/Hindi in Latin or
 * Arabic script). Agents quote prices; see priceAskState.
 */
const PRICE_ASK = [
  /\b(?:price|prices|pricing|cost|costs|quote|quotation|discount|how much|best rate|rate\?|final amount)\b/i,
  // كم / بكم ("how much") only as whole words: كم also ends عليكم ("peace be upon you").
  /(?<![\u0620-\u064a\u066e-\u06d3])(?:كم|بكم|کتنے|کتنا)(?![\u0620-\u064a\u066e-\u06d3])/,
  /(?:سعر|أسعار|اسعار|تكلف|التكلفة|خصم|قیمت|قيمت)/,
  /\b(?:kitne|kitna|qeemat|keemat|kimat|kya rate)\b/i,
];

export function asksForPrice(text: string): boolean {
  return PRICE_ASK.some((re) => re.test(text ?? ''));
}

/** Reply when an agent takes over for the price, in the customer's script. */
export const PRICE_HANDOFF_REPLY = (customerText: string): string =>
  /[\u0600-\u06ff]/.test(customerText ?? '')
    ? 'شكراً لك! سيرسل لك أحد مختصي المبيعات أفضل سعر هنا خلال لحظات.'
    : 'Thank you! One of our sales specialists will send you the best price here shortly.';
