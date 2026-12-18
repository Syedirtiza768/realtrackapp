import { Injectable, Logger } from '@nestjs/common';

export class WatiApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'WatiApiError';
  }
}

/** Where and how to call one WATI workspace. */
export interface WatiConnection {
  /** API Endpoint incl. tenant id, e.g. https://live-mt-server.wati.io/123456 */
  endpoint: string;
  token: string;
}

/** WhatsApp allows 4096 characters per text message. */
const MAX_TEXT = 4000;

/**
 * Thin client for the WATI endpoints the assistant needs:
 * sendSessionMessage (reply inside the 24 h window), operator assignment
 * (handoff) and contact attributes. Auth: `Authorization: Bearer <token>`.
 * Stateless: every call names the account's connection, so any number of
 * WATI workspaces can be served at once.
 */
@Injectable()
export class WatiClient {
  private readonly logger = new Logger(WatiClient.name);

  /** https://live-mt-server.wati.io/123456 → https://live-mt-server.wati.io */
  private origin(conn: WatiConnection): string {
    try {
      return new URL(conn.endpoint).origin;
    } catch {
      return conn.endpoint;
    }
  }

  private async call(
    conn: WatiConnection,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    if (!conn.endpoint || !conn.token)
      throw new WatiApiError('This WATI account has no API endpoint or token', null);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${conn.token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new WatiApiError(`WATI request failed: ${(error as Error).message}`, null);
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text.slice(0, 500) };
    }
    if (!res.ok)
      throw new WatiApiError(
        `WATI ${method} ${new URL(url).pathname} → HTTP ${res.status} ${text.slice(0, 300)}`,
        res.status,
      );
    // v1 endpoints answer 200 with result:false on logical failures.
    if (json.result === false || json.ok === false)
      throw new WatiApiError(
        `WATI ${new URL(url).pathname} refused: ${String(json.info ?? json.message ?? text.slice(0, 300))}`,
        res.status,
      );
    return json;
  }

  /** Send a free-text reply; long text is split at paragraph boundaries. */
  async sendText(conn: WatiConnection, waId: string, text: string, localMessageId?: string): Promise<string[]> {
    const ids: string[] = [];
    const parts = splitMessage(text);
    for (const [i, part] of parts.entries()) {
      // WATI echoes localMessageId in its "message sent" webhook, which tells our own sends from an agent's.
      const local = localMessageId ? `&localMessageId=${encodeURIComponent(i ? `${localMessageId}-${i}` : localMessageId)}` : '';
      const url = `${conn.endpoint}/api/v1/sendSessionMessage/${encodeURIComponent(waId)}?messageText=${encodeURIComponent(part)}${local}`;
      const json = await this.call(conn, 'POST', url);
      const message = json.message as { id?: string } | null | undefined;
      if (message?.id) ids.push(message.id);
    }
    return ids;
  }

  /**
   * Assign the chat to a human operator. Tries the documented v3 route, then
   * the legacy v1 route that older WATI workspaces still serve.
   */
  async assignOperator(conn: WatiConnection, waId: string, email: string): Promise<void> {
    const attempts: Array<() => Promise<unknown>> = [
      () =>
        this.call(conn, 'PUT', `${this.origin(conn)}/api/ext/v3/conversations/${encodeURIComponent(waId)}/operator`, {
          assignee_email: email,
        }),
      () =>
        this.call(
          conn,
          'POST',
          `${conn.endpoint}/api/v1/assignOperator?email=${encodeURIComponent(email)}&whatsappNumber=${encodeURIComponent(waId)}`,
        ),
    ];
    const errors: string[] = [];
    for (const attempt of attempts) {
      try {
        await attempt();
        return;
      } catch (error) {
        errors.push((error as Error).message);
        // Auth problems will not get better on the other route.
        if (error instanceof WatiApiError && (error.status === 401 || error.status === 403)) break;
      }
    }
    throw new WatiApiError(errors.join(' | '), null);
  }

  /** Save what the customer told us on their WATI contact (best effort). */
  /** Cheap authenticated read to check an endpoint + token pair. */
  async ping(conn: WatiConnection): Promise<void> {
    await this.call(conn, 'GET', `${conn.endpoint}/api/v1/getContacts?pageSize=1&pageNumber=1`);
  }

  async updateContactAttributes(
    conn: WatiConnection,
    waId: string,
    attributes: Record<string, string>,
  ): Promise<void> {
    const customParams = Object.entries(attributes)
      .filter(([, value]) => value)
      .map(([name, value]) => ({ name, value: String(value).slice(0, 250) }));
    if (!customParams.length) return;
    try {
      await this.call(
        conn,
        'POST',
        `${conn.endpoint}/api/v1/updateContactAttributes/${encodeURIComponent(waId)}`,
        { customParams },
      );
    } catch (error) {
      this.logger.warn(`updateContactAttributes failed for a contact: ${(error as Error).message}`);
    }
  }
}

export function splitMessage(text: string, max = MAX_TEXT): string[] {
  const clean = text.trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
