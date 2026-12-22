/**
 * queries/identities.ts — rattachement des identités SSO (décision D25).
 *
 * Une identité = (issuer, subject) fourni par l'IdP. La première connexion
 * crée le compte (auto-provisioning) ou rattache l'identité au compte local
 * portant le même email ; les deux connexions coexistent ensuite.
 */

import type { Pool } from "pg";

export async function findIdentityBySubject(
  pool: Pool,
  issuer: string,
  subject: string,
): Promise<{ user_id: string } | null> {
  const { rows } = await pool.query<{ user_id: string }>(
    "SELECT user_id FROM user_identities WHERE issuer = $1 AND subject = $2",
    [issuer, subject],
  );
  return rows[0] ?? null;
}

/** Rattache une identité ; false si déjà attachée (contrainte UNIQUE). */
export async function attachIdentity(
  pool: Pool,
  input: { userId: string; issuer: string; subject: string },
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO user_identities (user_id, issuer, subject)
     VALUES ($1, $2, $3)
     ON CONFLICT (issuer, subject) DO NOTHING`,
    [input.userId, input.issuer, input.subject],
  );
  return (rowCount ?? 0) > 0;
}