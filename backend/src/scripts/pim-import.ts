import * as fs from 'fs';
import dataSource from '../data-source.js';
import { importPimFile } from '../pim/pim-import.js';

/**
 * Loads a PIM export into the pim_* tables and runs the analysis.
 *
 *   npm run pim:import -- <pim_products.json | .json.gz> [--prune] [--no-analysis] [--limit=N]
 *
 * Reads the file as a stream (it is 2.8 GB), so it needs little memory. Run
 * it from a shell or a one-off container, not through the web app. Uses the
 * same DB_* environment variables as the migrations.
 */
async function main() {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file || !fs.existsSync(file)) {
    console.error(
      'Usage: pim-import <file.json> [--prune] [--no-analysis] [--limit=N]',
    );
    process.exit(2);
  }
  const limitArg = args.find((arg) => arg.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : undefined;

  await dataSource.initialize();
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    // Session-level, so the app pool's statement timeout does not apply.
    await runner.query(`SET statement_timeout = 0`);
    // The analysis groups and joins every product; production's default
    // work_mem (4 MB) would push each of those sorts to disk.
    await runner.query(`SET work_mem = '32MB'`);
    const result = await importPimFile(
      (sql, params) => runner.query(sql, params),
      file,
      {
        prune: args.includes('--prune'),
        skipAnalysis: args.includes('--no-analysis'),
        limit: limit && Number.isFinite(limit) && limit > 0 ? limit : undefined,
      },
      (message) => console.log(`[pim-import] ${message}`),
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await runner.release();
    await dataSource.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
