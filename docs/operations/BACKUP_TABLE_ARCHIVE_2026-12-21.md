# Backup-table archive and drop (2026-12-21)

Owner decision 4 of the [app coherence audit](../audits/2026-12-19-app-coherence-audit.md): archive every one-off backup table, then drop the ones older than 7 days. The owner gave the go-ahead at run time on 2026-12-21.

## What was done

1. **Archive (2026-12-20/21).** Every backup table in `public` (196 tables: `*_backup_2026MMDD`, `*_bak_*`, `merge_backup_*`, `_backup_*`) was dumped one table per file with `pg_dump -Fc -Z 9 --no-owner`.
   - Each dump was checked by counting its data rows with `pg_restore -a` against `count(*)` in the database: 196/196 match (1,877,870 rows, 85 MB of dumps).
   - The archive changed nothing in the database.
2. **Drop (2026-12-21 02:11:54 UTC).** The 124 tables dated 2026-12-13 or earlier were dropped in one transaction (`DROP TABLE`, no `CASCADE`, `lock_timeout` 10 s).
   - Before dropping, every one of the 124 had an `OK` manifest row and a dump on the server and locally, and its row count was unchanged since the archive.
   - Nothing depended on them (no foreign keys, views or triggers).
   - 1,359,721 rows dropped; the database went from about 15 GB to about 14 GB. The backend health check stayed 200.
3. **Kept:** the 72 backup tables dated 2026-12-14 to 2026-12-20 stay in the database for now. Their dumps are in the same archive.

## Where the archive is

| Copy | Path |
|---|---|
| Production server | `/home/ubuntu/db-archive/backup-tables-20261221/` (`<table>.dump`, `manifest.csv`, `drop_list.txt`, `drop.sql`, `drop.log`, `now_counts.csv`) |
| Operator machine | `output/db-archive-backup-tables-20261221/backup-tables-20261221/` (gitignored; same dumps, md5s match `manifest.csv`) |

The script is `/home/ubuntu/db-archive/archive_bk.sh`; the table list it read is `/home/ubuntu/db-archive/bk_list.txt`.

`manifest.csv` columns: `table,db_rows,dump_rows,bytes,md5,status`.

## Restoring a dropped table

```bash
cd /home/ubuntu/db-archive/backup-tables-20261221
docker exec -i realtrackapp-postgres-1 pg_restore -U postgres -d listingpro --no-owner < <table>.dump
```

This recreates the table with its rows under its original name. Check the md5 in `manifest.csv` first if the file was copied.

Rollback scripts that read a dropped table need it restored first. One is known: `scripts/ops/sku-enrichment-2026-11-27/rollback_2026_11_27.sql` reads `sku_enrich_backup_20261127`.

## Personal data in the archive

`merge_backup_20261118_orders` (dropped) held buyer names, emails and addresses. Its dump is still in both archive copies. An eBay account-deletion request that matches one of those buyers must also be handled in that dump (see [EBAY_ACCOUNT_DELETION](EBAY_ACCOUNT_DELETION.md)), or the dump deleted if it is no longer needed.

## Not done

- No S3 copy. The audit plan said "server + S3"; the second copy is the operator machine instead.
- The 72 newer backup tables are not dropped. Under the same rule they become eligible 7 days after their date (the last on 2026-12-27) and need a new go-ahead.
