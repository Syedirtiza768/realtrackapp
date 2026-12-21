import type { DataSource, EntityManager } from 'typeorm';

/**
 * Runs `UPDATE … RETURNING` and gives back the rows. On PostgreSQL, TypeORM's
 * raw `query()` returns `[rows, affectedCount]` for UPDATE and DELETE (but
 * plain rows for SELECT and INSERT), which silently breaks `const [row] = …`.
 */
export async function updateReturning<T>(
  db: DataSource | EntityManager,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result: unknown = await db.query(sql, params);
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  )
    return result[0] as T[];
  return (result ?? []) as T[];
}
