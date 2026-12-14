/**
 * pool.ts — pg.Pool (aucun ORM : SQL paramétré partout, data-model §1).
 */

import pg from "pg";

export function createPool(databaseUrl: string, max = 10): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max,
    // Les requêtes sont toutes paramétrées ; pas de parsing côté driver requis.
  });
}

export type Pool = pg.Pool;