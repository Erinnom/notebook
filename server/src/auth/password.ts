/**
 * password.ts — Argon2id (encodage PHC complet), paramètres épinglés via config.
 */

import { hash, verify } from "@node-rs/argon2";
import type { Config } from "../config.js";

export async function hashPassword(password: string, config: Config): Promise<string> {
  return hash(password, {
    memoryCost: config.ARGON2_MEMORY_COST,
    timeCost: config.ARGON2_TIME_COST,
    parallelism: config.ARGON2_PARALLELISM,
  });
}

/** `verify` lève sur divergence : normalisé en boolean. */
export async function verifyPassword(phc: string, password: string): Promise<boolean> {
  try {
    return await verify(phc, password);
  } catch {
    return false;
  }
}