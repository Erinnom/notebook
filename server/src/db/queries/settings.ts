/**
 * queries/settings.ts — réglages globaux clé/valeur (décision D24).
 *
 * Table `settings` (migration 005). Seule clé exploitée à ce jour :
 * `registration_enabled` (activation/désactivation de l'inscription).
 * Défaut Absent → true (l'inscription est ouverte tant qu'on ne l'a pas
 * désactivée).
 */

import type { Pool } from "pg";

export const REGISTRATION_KEY = "registration_enabled";

export async function getSetting(pool: Pool, key: string): Promise<string | null> {
  const { rows } = await pool.query<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key],
  );
  return rows[0]?.value ?? null;
}

/** Upsert (INSERT … ON CONFLICT) — touche `updated_at`. */
export async function setSetting(pool: Pool, key: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO settings (key, value)
     VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
}

/** Inscription ouverte ? Défaut true (clé absente). */
export async function isRegistrationEnabled(pool: Pool): Promise<boolean> {
  const value = await getSetting(pool, REGISTRATION_KEY);
  return value !== "false";
}