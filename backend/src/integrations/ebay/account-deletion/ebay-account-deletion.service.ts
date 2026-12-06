import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { Repository } from 'typeorm';
import { FeatureFlagService } from '../../../common/feature-flags/feature-flag.service.js';
import { EbayAccountDeletionRequest } from './ebay-account-deletion-request.entity.js';
import {
  ACCOUNT_DELETION_ERASURE_FLAG,
  ACCOUNT_DELETION_TOPIC,
  computeChallengeResponse,
  decodeSignatureHeader,
  DEFAULT_ACCOUNT_DELETION_ENDPOINT,
  isValidVerificationToken,
  verifyNotificationSignature,
} from './ebay-account-deletion.util.js';
import {
  EbayNotificationPublicKey,
  EbayNotificationPublicKeyService,
} from './ebay-notification-public-key.service.js';

export type AccountDeletionOutcome = 'queued' | 'duplicate' | 'ignored_topic';

/**
 * eBay Marketplace Account Deletion endpoint logic.
 *
 * - GET challenge: SHA-256(challenge_code + EBAY_VERIFICATION_TOKEN + endpoint).
 * - POST notification: verify x-ebay-signature, store the request once per
 *   notification id with status `pending`, acknowledge.
 *
 * Logs carry only notification id, topic, event date and outcome. The eBay
 * username / user id / EIAS token are stored for erasure but never logged.
 */
@Injectable()
export class EbayAccountDeletionService {
  private readonly logger = new Logger('EbayAccountDeletion');

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(EbayAccountDeletionRequest)
    private readonly repo: Repository<EbayAccountDeletionRequest>,
    private readonly publicKeys: EbayNotificationPublicKeyService,
    private readonly flags: FeatureFlagService,
  ) {}

  /** The endpoint URL exactly as registered in the eBay portal. */
  endpointUrl(): string {
    return (
      this.config.get<string>('EBAY_ACCOUNT_DELETION_ENDPOINT')?.trim() ||
      DEFAULT_ACCOUNT_DELETION_ENDPOINT
    );
  }

  challengeResponse(challengeCode: unknown): string {
    if (typeof challengeCode !== 'string' || !challengeCode) {
      throw new BadRequestException('challenge_code is required');
    }
    const token = this.config.get<string>('EBAY_VERIFICATION_TOKEN')?.trim();
    if (!isValidVerificationToken(token)) {
      this.logger.error(
        'challenge failed outcome=not_configured (EBAY_VERIFICATION_TOKEN missing or not 32-80 chars of [A-Za-z0-9_-])',
      );
      throw new ServiceUnavailableException(
        'Account deletion endpoint is not configured',
      );
    }
    const response = computeChallengeResponse(
      challengeCode,
      token as string,
      this.endpointUrl(),
    );
    this.logger.log('challenge answered outcome=ok');
    return response;
  }

  async handleNotification(
    rawBody: Buffer | undefined,
    body: unknown,
    signatureHeader: string | string[] | undefined,
  ): Promise<AccountDeletionOutcome> {
    const header = decodeSignatureHeader(signatureHeader);
    if (!header) {
      this.logger.warn(
        'notification rejected outcome=missing_or_malformed_signature',
      );
      throw new HttpException(
        'Signature verification failed',
        HttpStatus.PRECONDITION_FAILED,
      );
    }

    let publicKey: EbayNotificationPublicKey;
    try {
      publicKey = await this.publicKeys.getKey(header.kid);
    } catch (err) {
      // We could not check the signature. 500 makes eBay retry later, which
      // is right for an eBay outage; a forged key id just keeps failing.
      this.logger.error(
        `notification not verified outcome=public_key_unavailable kid=${header.kid} reason=${err instanceof Error ? err.message : String(err)}`,
      );
      throw new InternalServerErrorException(
        'Could not verify signature right now',
      );
    }

    const reserialized =
      body && typeof body === 'object' ? JSON.stringify(body) : undefined;
    const verified = verifyNotificationSignature(
      [rawBody, reserialized],
      header.signature,
      publicKey.key,
      header.digest ?? publicKey.digest,
    );
    if (!verified) {
      this.logger.warn(
        `notification rejected outcome=invalid_signature kid=${header.kid}`,
      );
      throw new HttpException(
        'Signature verification failed',
        HttpStatus.PRECONDITION_FAILED,
      );
    }

    const payload = this.parsePayload(rawBody, body);
    const metadata = asRecord(payload.metadata);
    const notification = asRecord(payload.notification);
    const data = asRecord(notification.data);
    const topic = text(metadata.topic) ?? 'unknown';
    const eventDate = text(notification.eventDate);

    if (topic !== ACCOUNT_DELETION_TOPIC) {
      this.logger.log(
        `notification acknowledged outcome=ignored_topic topic=${safe(topic)}`,
      );
      return 'ignored_topic';
    }

    const notificationId =
      text(notification.notificationId)?.slice(0, 255) ??
      `body-sha256:${createHash('sha256')
        .update(rawBody ?? reserialized ?? '')
        .digest('hex')}`;

    const rows: unknown = await this.repo.query(
      `INSERT INTO "ebay_account_deletion_requests"
         ("notification_id", "topic", "schema_version", "event_date",
          "publish_date", "publish_attempt_count", "ebay_username",
          "ebay_user_id", "eias_token", "status")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
       ON CONFLICT ("notification_id") DO NOTHING
       RETURNING "id"`,
      [
        notificationId,
        topic,
        text(metadata.schemaVersion)?.slice(0, 20) ?? null,
        toDate(eventDate),
        toDate(text(notification.publishDate)),
        toInt(notification.publishAttemptCount),
        text(data.username)?.slice(0, 255) ?? null,
        text(data.userId)?.slice(0, 255) ?? null,
        text(data.eiasToken) ?? null,
      ],
    );

    const outcome: AccountDeletionOutcome =
      Array.isArray(rows) && rows.length > 0 ? 'queued' : 'duplicate';
    this.logger.log(
      `notification acknowledged outcome=${outcome} notificationId=${safe(notificationId)} topic=${topic} eventDate=${safe(eventDate ?? 'none')}`,
    );
    return outcome;
  }

  /**
   * Erasure entry point, gated by the `ebay_account_deletion_erasure` flag
   * (off by default). No erasure step exists yet: the data map and plan wait
   * for approval, so even with the flag on this only reports and leaves every
   * request `pending`. Nothing calls this on a schedule.
   */
  async runPendingErasure(): Promise<{
    status: 'disabled' | 'not_implemented';
    pending: number;
  }> {
    const pending = await this.repo.count({ where: { status: 'pending' } });
    if (!(await this.flags.isEnabled(ACCOUNT_DELETION_ERASURE_FLAG))) {
      return { status: 'disabled', pending };
    }
    this.logger.warn(
      `erasure flag is on but no erasure step is implemented; ${pending} request(s) stay pending`,
    );
    return { status: 'not_implemented', pending };
  }

  private parsePayload(
    rawBody: Buffer | undefined,
    body: unknown,
  ): Record<string, unknown> {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    try {
      return asRecord(JSON.parse(rawBody?.toString('utf8') ?? ''));
    } catch {
      return {};
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function toDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) && n >= 0 && n < 2_147_483_647 ? n : null;
}

/** Keep log lines single-line and bounded; values here are never personal data. */
function safe(value: string): string {
  return value.replace(/[^\w.:+-]/g, '_').slice(0, 120);
}
