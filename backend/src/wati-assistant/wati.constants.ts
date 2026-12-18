export const WATI_INBOUND_QUEUE = 'wati-inbound';

export interface WatiInboundJob {
  conversationId: string;
}

/** Text a customer gets when the assistant cannot answer and a person takes over. */
export const FALLBACK_REPLY =
  'Thanks for your message! A member of our sales team will reply to you here shortly.';

/** Wait this long after an inbound message so a burst of messages gets one reply. */
export const WATI_DEBOUNCE_MS = Number(process.env.WATI_DEBOUNCE_MS ?? 1500);
