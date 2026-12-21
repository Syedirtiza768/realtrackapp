import dataSource from '../data-source.js';
import {
  runPimAnalysis,
  withRefreshStats,
  type PimQuery,
} from '../pim/pim-analysis.js';
import { applyPimSuggestions } from '../pim/pim-apply.js';
import { syncCatalogToPim } from '../pim/pim-catalog-sync.js';
import { sessionTransaction } from '../pim/pim-import.js';
import { refreshPimSourcesInChunks } from '../pim/pim-sources.js';
import { PIM_SUGGESTION_RULES_BY_KEY } from '../pim/pim-rules.js';

/**
 * PIM maintenance without the web page.
 *
 *   npm run pim:run -- --analyze [--refresh]
 *   npm run pim:run -- --apply=rule1,rule2 [--min-confidence=0.8] [--analyze]
 *
 * --refresh   sync new and changed catalogue products into PIM, then re-read
 *             the catalogue, eBay listings and listing records (fitment,
 *             condition, photos, specifics) in slices, before the analysis
 * --analyze   run the analysis (findings, scores, suggestions, digest)
 * --apply     apply every pending suggestion of these rules, one rule per
 *             transaction, in the order given
 *
 * Connect it straight to Postgres, not PgBouncer: it sets session options.
 */
async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) =>
    args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const applyRules = (value('apply') ?? '').split(',').filter(Boolean);
  const minConfidence = value('min-confidence');
  const unknown = applyRules.filter((r) => !PIM_SUGGESTION_RULES_BY_KEY.has(r));
  if (unknown.length) throw new Error(`Unknown rule(s): ${unknown.join(', ')}`);
  const analyze = args.includes('--analyze') || args.includes('--refresh');
  if (!applyRules.length && !analyze) {
    console.error('Nothing to do: give --apply=…, --analyze or --refresh');
    process.exit(2);
  }

  await dataSource.initialize();
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  const query: PimQuery = (sql, params) => runner.query(sql, params);
  const log = (message: string) =>
    console.log(`[pim-run] ${new Date().toISOString()} ${message}`);
  try {
    await runner.query(`SET statement_timeout = 0`);
    await runner.query(`SET work_mem = '32MB'`);

    for (const rule of applyRules) {
      const params: unknown[] = [rule];
      let where = `rule = $1`;
      if (minConfidence !== undefined) {
        params.push(Number(minConfidence));
        where += ` AND confidence >= $2`;
      }
      await runner.startTransaction();
      try {
        const applied = await applyPimSuggestions(query, where, params, null);
        await runner.commitTransaction();
        log(`applied ${applied} suggestion(s) of ${rule}`);
      } catch (error) {
        await runner.rollbackTransaction();
        throw error;
      }
    }

    if (analyze) {
      const [run] = await query(
        `INSERT INTO pim_analysis_runs (status, trigger) VALUES ('running', 'script') RETURNING id`,
      );
      const runId = String(run.id);
      try {
        let refreshed: Parameters<typeof withRefreshStats>[1] = null;
        if (args.includes('--refresh')) {
          // Outside the analysis transaction, in small transactions.
          const inTx = sessionTransaction(query);
          const catalogSync = await syncCatalogToPim(query, inTx, { log });
          const sources = await refreshPimSourcesInChunks(inTx, { log });
          refreshed = { catalogSync, sources };
        }
        await runner.startTransaction();
        const result = await runPimAnalysis(query, {
          refreshSources: false,
          log,
        });
        await runner.commitTransaction();
        await query(
          `UPDATE pim_analysis_runs SET status = 'completed', finished_at = now(),
             product_count = $2, issue_count = $3, suggestion_count = $4, summary = $5::jsonb
           WHERE id = $1`,
          [
            runId,
            result.productCount,
            result.issueCount,
            result.suggestionCount,
            JSON.stringify(withRefreshStats(result.summary, refreshed)),
          ],
        );
        log(
          `analysis done: ${result.issueCount} findings, ${result.suggestionCount} pending suggestions; ` +
            `ready ${result.summary.ebay.ready}, optimize ${result.summary.ebay.optimize}, blocked ${result.summary.ebay.blocked}`,
        );
      } catch (error) {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await query(
          `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
          [runId, String((error as Error).message ?? error).slice(0, 2000)],
        );
        throw error;
      }
    }
  } finally {
    await runner.release();
    await dataSource.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
