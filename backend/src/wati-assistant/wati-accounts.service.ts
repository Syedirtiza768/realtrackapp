import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TokenEncryptionService } from '../channels/token-encryption.service.js';
import { WatiAccount, type WatiAssistantMode } from './entities/wati-account.entity.js';
import { WatiClient, type WatiConnection } from './wati.client.js';

export interface WatiAccountInput {
  name?: string;
  apiEndpoint?: string;
  /** Write-only. Omit on update to keep the stored token. */
  apiToken?: string;
  mode?: WatiAssistantMode;
  isActive?: boolean;
  testNumbers?: string[];
  handoffEmails?: string[];
  botOperatorEmail?: string | null;
  businessName?: string;
  partLinkTemplate?: string | null;
  maxSilenceSeconds?: number;
  humanHoldHours?: number;
  maxAiTurnsPerDay?: number;
  answerAssignedChats?: boolean;
}

const CACHE_MS = 30_000;

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/**
 * Connected WATI workspaces: CRUD, encrypted credentials, webhook secrets and
 * a connection check. Settings are cached for 30 s per process and dropped on
 * every change made through this service.
 */
@Injectable()
export class WatiAccountsService {
  private readonly cache = new Map<string, { at: number; account: WatiAccount; conn: WatiConnection }>();

  constructor(
    @InjectRepository(WatiAccount) private readonly accounts: Repository<WatiAccount>,
    private readonly crypto: TokenEncryptionService,
    private readonly client: WatiClient,
  ) {}

  list(): Promise<WatiAccount[]> {
    return this.accounts.find({ order: { createdAt: 'ASC' } });
  }

  async get(id: string): Promise<WatiAccount> {
    return (await this.load(id)).account;
  }

  async connection(id: string): Promise<WatiConnection> {
    return (await this.load(id)).conn;
  }

  private async load(id: string) {
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit;
    const account = await this.accounts
      .createQueryBuilder('a')
      .addSelect('a.apiTokenEnc')
      .where('a.id = :id', { id })
      .getOne();
    if (!account) throw new NotFoundException('WATI account not found');
    const entry = {
      at: Date.now(),
      account,
      conn: { endpoint: account.apiEndpoint, token: this.crypto.decrypt(account.apiTokenEnc) },
    };
    delete (entry.account as Partial<WatiAccount>).apiTokenEnc;
    this.cache.set(id, entry);
    return entry;
  }

  /** The account a webhook secret belongs to, or null. */
  async findBySecret(secret: string): Promise<WatiAccount | null> {
    if (!secret || secret.length < 16 || secret.length > 200) return null;
    const row = await this.accounts.findOne({ where: { webhookSecretHash: hashSecret(secret) }, select: ['id'] });
    return row ? this.get(row.id) : null;
  }

  async create(input: WatiAccountInput, userId: string | null): Promise<{ account: WatiAccount; webhookSecret: string }> {
    if (!input.name?.trim()) throw new BadRequestException('name is required');
    if (!input.apiEndpoint) throw new BadRequestException('apiEndpoint is required');
    if (!input.apiToken?.trim()) throw new BadRequestException('apiToken is required');
    if (await this.accounts.exist({ where: { name: input.name.trim() } }))
      throw new ConflictException('A WATI account with this name exists');
    const secret = randomBytes(24).toString('base64url');
    const entity = this.accounts.create({
      ...this.clean(input),
      apiTokenEnc: this.crypto.encrypt(cleanToken(input.apiToken)),
      webhookSecretEnc: this.crypto.encrypt(secret),
      webhookSecretHash: hashSecret(secret),
      createdBy: userId,
    });
    const saved = await this.accounts.save(entity);
    return { account: await this.get(saved.id), webhookSecret: secret };
  }

  async update(id: string, input: WatiAccountInput): Promise<WatiAccount> {
    await this.get(id);
    const patch: Partial<WatiAccount> = this.clean(input);
    if (input.apiToken?.trim()) patch.apiTokenEnc = this.crypto.encrypt(cleanToken(input.apiToken));
    if (Object.keys(patch).length) await this.accounts.update(id, patch);
    this.cache.delete(id);
    return this.get(id);
  }

  async rotateSecret(id: string): Promise<string> {
    await this.get(id);
    const secret = randomBytes(24).toString('base64url');
    await this.accounts.update(id, {
      webhookSecretEnc: this.crypto.encrypt(secret),
      webhookSecretHash: hashSecret(secret),
    });
    this.cache.delete(id);
    return secret;
  }

  async revealSecret(id: string): Promise<string> {
    const row = await this.accounts
      .createQueryBuilder('a')
      .addSelect('a.webhookSecretEnc')
      .where('a.id = :id', { id })
      .getOne();
    if (!row) throw new NotFoundException('WATI account not found');
    return this.crypto.decrypt(row.webhookSecretEnc);
  }

  /** Check the endpoint and token against WATI and remember the result. */
  async test(id: string): Promise<{ ok: boolean; error?: string }> {
    const conn = await this.connection(id);
    let result: { ok: boolean; error?: string };
    try {
      await this.client.ping(conn);
      result = { ok: true };
    } catch (error) {
      result = { ok: false, error: (error as Error).message.slice(0, 500) };
    }
    await this.accounts.update(id, {
      lastTestedAt: new Date(),
      lastTestOk: result.ok,
      lastError: result.ok ? null : result.error ?? null,
    });
    this.cache.delete(id);
    return result;
  }

  async touchWebhook(id: string): Promise<void> {
    await this.accounts.update(id, { lastWebhookAt: new Date() });
  }

  async recordError(id: string, message: string): Promise<void> {
    await this.accounts.update(id, { lastError: message.slice(0, 1000) });
  }

  private clean(input: WatiAccountInput): Partial<WatiAccount> {
    const out: Partial<WatiAccount> = {};
    if (input.name !== undefined) out.name = input.name.trim().slice(0, 120);
    if (input.apiEndpoint !== undefined) out.apiEndpoint = validateEndpoint(input.apiEndpoint);
    if (input.mode !== undefined) out.mode = input.mode;
    if (input.isActive !== undefined) out.isActive = input.isActive;
    if (input.testNumbers !== undefined)
      out.testNumbers = [...new Set(input.testNumbers.map((n) => n.replace(/[^0-9]/g, '')).filter((n) => n.length >= 7))];
    if (input.handoffEmails !== undefined)
      out.handoffEmails = [...new Set(input.handoffEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    if (input.botOperatorEmail !== undefined) out.botOperatorEmail = input.botOperatorEmail?.trim().toLowerCase() || null;
    if (input.businessName !== undefined) out.businessName = input.businessName.trim().slice(0, 120) || 'PartsBazar360';
    if (input.partLinkTemplate !== undefined) {
      const template = input.partLinkTemplate?.trim() || null;
      if (template && (!/^https:\/\//.test(template) || !template.includes('{id}')))
        throw new BadRequestException('partLinkTemplate must be an https URL containing {id}');
      out.partLinkTemplate = template;
    }
    if (input.maxSilenceSeconds !== undefined) out.maxSilenceSeconds = input.maxSilenceSeconds;
    if (input.humanHoldHours !== undefined) out.humanHoldHours = input.humanHoldHours;
    if (input.maxAiTurnsPerDay !== undefined) out.maxAiTurnsPerDay = input.maxAiTurnsPerDay;
    if (input.answerAssignedChats !== undefined) out.answerAssignedChats = input.answerAssignedChats;
    if (out.mode === 'test' && input.testNumbers !== undefined && !out.testNumbers?.length)
      throw new BadRequestException('Test mode needs at least one test number');
    return out;
  }
}

function cleanToken(token: string): string {
  return token.trim().replace(/^Bearer\s+/i, '');
}

/** https only, no IP literals or local hosts (the backend calls this URL with the token). */
export function validateEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new BadRequestException('apiEndpoint must be a URL, e.g. https://live-mt-server.wati.io/123456');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') throw new BadRequestException('apiEndpoint must use https');
  if (isIP(host.replace(/^\[|\]$/g, '')) || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.'))
    throw new BadRequestException('apiEndpoint must be a public WATI host name');
  if (url.username || url.password || url.search || url.hash)
    throw new BadRequestException('apiEndpoint must not contain credentials, a query or a fragment');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
