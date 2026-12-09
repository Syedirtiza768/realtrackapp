import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SchedulerLeaderService } from '../../common/scheduler/scheduler-leader.service.js';
import { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import { PublishedListingsSyncService } from './published-listings-sync.service.js';

/** `off` disables one schedule; @Cron still needs a valid expression to register. */
const NEVER = '0 0 1 1 *';
const DELTA_CRON = process.env.PUBLISHED_LISTINGS_SYNC_CRON ?? '*/15 * * * *';
const FULL_CRON = process.env.PUBLISHED_LISTINGS_FULL_SYNC_CRON ?? '0 3 * * 0';
const isOff = (expr: string) => expr.trim().toLowerCase() === 'off';

@Injectable()
export class PublishedListingsSchedulerService {
  private readonly logger = new Logger(PublishedListingsSchedulerService.name);

  constructor(
    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,
    private readonly sync: PublishedListingsSyncService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  /** Delta sync: fetch only listings modified since lastSuccessfulSyncAt. */
  @Cron(isOff(DELTA_CRON) ? NEVER : DELTA_CRON, {
    name: 'published-listings-sync',
  })
  async scheduleDeltaSync(): Promise<void> {
    if (isOff(DELTA_CRON)) return;
    await this.runSync('delta');
  }

  /** Full sync: enumerate all listings + prune ended. Default weekly Sunday 3am. */
  @Cron(isOff(FULL_CRON) ? NEVER : FULL_CRON, {
    name: 'published-listings-full-sync',
  })
  async scheduleFullSync(): Promise<void> {
    if (isOff(FULL_CRON)) return;
    await this.runSync('full');
  }

  private async runSync(mode: 'delta' | 'full'): Promise<void> {
    if (
      process.env.PUBLISHED_LISTINGS_SYNC_DISABLED === '1' ||
      process.env.PUBLISHED_LISTINGS_SYNC_DISABLED === 'true'
    ) {
      this.logger.debug('Published listings sync cron disabled via env');
      return;
    }
    // One lock per mode: with a shared lock, a delta and a full schedule that
    // fire in the same minute race, and the loser is silently skipped (prod
    // ran only deltas from 2026-10-25, so nothing was ever pruned as ended).
    await this.leader.runIfLeader(
      `published-listings-sync-${mode}`,
      12 * 60,
      async () => {
        const scopedIds = (
          process.env.PUBLISHED_LISTINGS_SYNC_ACCOUNT_IDS || ''
        )
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        let accounts: ConnectedEbayAccount[];
        if (scopedIds.length > 0) {
          const found = await this.accountRepo.find({
            where: scopedIds.map((id) => ({ id, connectionStatus: 'active' })),
          });
          const byId = new Map(found.map((a) => [a.id, a]));
          accounts = scopedIds
            .map((id) => byId.get(id))
            .filter((a): a is ConnectedEbayAccount => Boolean(a));
        } else {
          accounts = await this.accountRepo.find({
            where: { connectionStatus: 'active' },
          });
        }

        for (const account of accounts) {
          try {
            await this.sync.enqueueSync({
              organizationId: account.organizationId,
              ebayAccountId: account.id,
              trigger: 'scheduled',
              syncMode: mode,
            });
          } catch (e) {
            this.logger.warn(
              `Failed to enqueue ${mode} sync for ${account.id}: ${
                e instanceof Error ? e.message : String(e)
              }`,
            );
          }
        }
        this.logger.log(
          `Enqueued ${mode} published listings sync for ${accounts.length} eBay account(s)`,
        );
      },
    );
  }
}
