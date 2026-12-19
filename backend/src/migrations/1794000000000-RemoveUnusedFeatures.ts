import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Removes four features that were never used in production (owner decision,
 * 2026-12-19, docs/audits/2026-12-19-app-coherence-audit.md):
 * Motors Intelligence (with its review queue), the legacy Ingestion jobs,
 * Automation rules and Listing templates.
 *
 * 1. Deletes their permissions. The registry sync adds keys but never deletes
 *    them, and setRolePermissions rejects keys that are not in the registry, so a
 *    stale key left on a role would make saving that role fail.
 *    role_permissions rows go with them (ON DELETE CASCADE).
 * 2. Drops their tables, but only when every one of them is empty. On
 *    2026-12-19 all 13 held 0 rows on prod and no other table referenced them.
 *    If any has gained rows, nothing is dropped and a NOTICE says which.
 *    `ebay_category_mappings` (from the Motors schema, still used by publishing)
 *    is kept; its entity moved to channels/ebay/entities.
 *
 * down() puts the permissions back. It does not recreate the tables: to bring a
 * feature back, revert the code and recreate them from the original migrations
 * (1709164800000-Phase2AutomationAndTemplates, 1709769600000-MotorsIntelligenceSystem,
 * and the ingestion_jobs / ai_results tables from the initial schema).
 */
const REMOVED_PERMISSION_KEYS = [
  'ingestion.view',
  'ingestion.create',
  'ingestion.manage',
  'motors.view',
  'motors.manage',
  'motors.review',
  'automation.view',
  'automation.manage',
  'templates.view',
  'templates.manage',
];

/** Children before parents. */
const REMOVED_TABLES = [
  'ai_results',
  'ingestion_jobs',
  'motors_feedback_logs',
  'listing_generations',
  'review_tasks',
  'validation_results',
  'extracted_attributes',
  'product_candidates',
  'correction_rules',
  'ebay_aspect_requirements',
  'motors_products',
  'automation_rules',
  'listing_templates',
];

export class RemoveUnusedFeatures1794000000000 implements MigrationInterface {
  name = 'RemoveUnusedFeatures1794000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`DELETE FROM "permissions" WHERE "key" = ANY($1)`, [
      REMOVED_PERMISSION_KEYS,
    ]);

    const nonEmpty: string[] = [];
    for (const table of REMOVED_TABLES) {
      const exists = await q.query(`SELECT to_regclass($1) AS t`, [
        `public.${table}`,
      ]);
      if (!exists[0]?.t) continue;
      const rows = await q.query(
        `SELECT EXISTS (SELECT 1 FROM "${table}" LIMIT 1) AS has_rows`,
      );
      if (rows[0]?.has_rows) nonEmpty.push(table);
    }

    if (nonEmpty.length > 0) {
      await q.query(
        `DO $$ BEGIN RAISE NOTICE 'RemoveUnusedFeatures: tables kept because they hold rows: ${nonEmpty.join(', ')}'; END $$`,
      );
      return;
    }

    for (const table of REMOVED_TABLES) {
      // CASCADE only removes foreign keys between these tables (and to them);
      // on prod nothing outside this list referenced them.
      await q.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }
  }

  async down(q: QueryRunner): Promise<void> {
    // The permission sync (RbacService.syncFromRegistry) recreates registry keys
    // on boot, so this only matters if the code is reverted without a restart.
    for (const key of REMOVED_PERMISSION_KEYS) {
      const module = key.split('.')[0];
      await q.query(
        `INSERT INTO "permissions" ("key", "label", "module")
         VALUES ($1, $1, $2)
         ON CONFLICT ("key") DO NOTHING`,
        [key, module],
      );
    }
  }
}
