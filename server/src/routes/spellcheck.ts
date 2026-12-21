/**
 * routes/spellcheck.ts — orthographe LanguageTool (décision D19).
 *
 * `POST /api/spellcheck` (session) — le corps porte le texte à vérifier et
 * facultativement la langue (code BCP-47 simplifié, défaut « fr »). La route
 * invité équivalente (`POST /api/s/:token/spellcheck`) vit dans guest.ts.
 *
 * Réponse TOUJOURS 200 : `{ available, language, matches }` — LanguageTool
 * injoignable = `available: false` (dégradation gracieuse, voir
 * lib/spellcheck.ts). Le rate-limit global s'applique.
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireUser } from "../lib/guard.js";
import { parse } from "../lib/validate.js";
import { checkSpell } from "../lib/spellcheck.js";

/** Corps de vérification : texte borné (200 ko), langue optionnelle. */
export const SpellcheckBody = z.object({
  text: z.string().max(200_000),
  /** Code de langue (défaut « fr »). Format : xx[-YY[ZZ]] — « fr », « en-US »,
   *  « pt-BR »… Validé ici, jamais interpolé dans une URL. */
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Code de langue invalide")
    .max(10)
    .optional(),
});

export async function spellcheckRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post("/api/spellcheck", async (request) => {
    await requireUser(deps, request);
    const body = parse(SpellcheckBody, request.body ?? {});
    return checkSpell(deps.config, body.text, body.language ?? "fr");
  });
}