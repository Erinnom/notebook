/**
 * routes/assets.ts — téléversement et service des images (openapi :
 * uploadAsset, getAsset).
 *
 * - Type vérifié par MAGIC BYS uniquement (le Content-Type déclaré est ignoré).
 * - Garde upload : propriétaire (session) OU invité muni d'un jeton de partage
 *   ACTIF en rôle `write` sur ce document (`X-Share-Token`) — extension
 *   minimale acceptée côté front. Le LISTING (`GET /api/documents/:id/assets`,
 *   arborescence latérale du SPA) accepte en plus un partage ACTIF en rôle
 *   `read` : un lecteur doit voir les images (l'aperçu les affiche déjà).
 *   401 sans session ni jeton ; 403 jeton inactif/étranger ; 404 document
 *   inconnu (ou étranger à la session, comme GET /api/documents/:id).
 * - `storage_path` déterministe `uploads/<document_id>/<asset_id>.<ext>` :
 *   aucune part du nom d'origine dans le chemin (nom = affichage seulement).
 * - Bornes data-model §3 : ≤ 5 MiB/image, ≤ 10 fichiers/téléversement,
 *   ≤ 200 images/document.
 * - Ambiguïté contrat : le schéma `Asset` est singulier alors que le
 *   téléversement accepte jusqu'à 10 fichiers — on retourne le premier
 *   (voir REPORT-phase2.md).
 */

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireDocumentAccess, routeParams } from "../lib/guard.js";
import { badRequest, conflict, forbidden, notFound, payloadTooLarge, unauthorized, unsupportedType } from "../lib/errors.js";
import { detectImageMime } from "../lib/magic.js";
import { sha256, tokenHash, uuid } from "../lib/ids.js";
import { sanitizeFilename } from "../lib/sanitize.js";
import { parse } from "../lib/validate.js";
import {
  countAssets,
  createAsset,
  deleteAsset,
  findAssetById,
  listProjectAssets,
  renameAsset,
  sameProject,
  type AssetRow,
} from "../db/queries/assets.js";
import { findActiveShareForTokenAndDocument, touchShareLastUsed } from "../db/queries/shares.js";
import { authenticateFromCookie } from "../auth/sessions.js";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 10;
const MAX_ASSETS_PER_DOCUMENT = 200;
const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function assetJson(a: AssetRow) {
  return {
    id: a.id,
    filename: a.filename,
    mime: a.mime,
    byteSize: a.byte_size,
    url: `/api/assets/${a.id}`,
    markdownRef: `![alt](asset:${a.id})`,
  };
}

async function sendAsset(deps: AppDeps, asset: AssetRow, reply: import("fastify").FastifyReply) {
  // `storage_path` = `uploads/<doc>/<asset>` (convention DB) ; le fichier vit
  // sous UPLOADS_DIR/<relPath> (contrat render-job §4.1 : relPath relatif à
  // la racine UPLOADS_DIR, préfixe `uploads/` retiré — même lecture que
  // listAssetManifest côté worker).
  const full = path.join(deps.config.UPLOADS_DIR, asset.storage_path.replace(/^uploads\//, ""));
  let body: Buffer;
  try {
    const info = await stat(full);
    if (!info.isFile()) throw new Error("not a file");
    body = await readFile(full);
  } catch {
    throw notFound("Fichier manquant");
  }
  return reply
    .header("Content-Type", asset.mime)
    .header("Content-Length", body.byteLength)
    .header("Cache-Control", "private, max-age=31536000, immutable")
    .send(body);
}

/**
 * Garde d'ÉCRITURE sur les images du document (téléversement, renommage,
 * suppression) : propriétaire OU membre du projet avec un rôle ≥ write (D26)
 * — 403 sinon, comme les PATCH/DELETE documents — OU invité muni d'un jeton
 * de partage ACTIF en rôle `write` portant sur le PROJET du document
 * (décision D17). 401 sans session ni jeton.
 */
async function requireAssetWrite(deps: AppDeps, request: FastifyRequest, documentId: string): Promise<void> {
  const { config, pool } = deps;
  const session = await authenticateFromCookie(pool, config, request);
  if (session) {
    await requireDocumentAccess(deps, session.userId, documentId, { minRole: "write" });
    return;
  }
  const headerToken = request.headers["x-share-token"];
  const token = typeof headerToken === "string" ? headerToken : undefined;
  if (!token) throw unauthorized("Session ou jeton de partage requis");
  if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
  const share = await findActiveShareForTokenAndDocument(pool, tokenHash(token), documentId);
  const active = share && share.role === "write";
  if (!active) throw forbidden();
}

/** Corps de renommage d'image : nom d'affichage borné comme `sanitizeFilename`
 *  (espaces seuls refusés — trim avant la borne). */
const RenameAssetBody = z.object({
  filename: z.string().transform((s) => s.trim()).refine((s) => s.length >= 1 && s.length <= 200, {
    message: "Nom d'affichage requis (1..200, espaces seuls refusés)",
  }),
});

export async function assetRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  /* --------------------------------------------- listing (arborescence SPA) */
  // `GET /api/documents/:id/assets` (openapi : listDocumentAssets) — images
  // du PROJET du document (document ouvert + documents frères, bug
  // 2026-12-24 : référencer une image d'un autre document), tri stable
  // (création croissante), chaque item portant son `documentId`. Gardes :
  // session avec accès au document (404 si étranger, comme GET
  // /api/documents/:id) OU jeton de partage ACTIF portant sur le PROJET du
  // document (décision D17). Un lecteur voit les images (l'aperçu les affiche
  // déjà) ; 401 sans session ni jeton.
  app.get("/api/documents/:id/assets", async (request) => {
    const documentId = routeParams<{ id: string }>(request).id;
    const session = await authenticateFromCookie(pool, config, request);
    if (session) {
      await requireDocumentAccess(deps, session.userId, documentId, { notFoundIfForeign: true });
    } else {
      const headerToken = request.headers["x-share-token"];
      const token = typeof headerToken === "string" ? headerToken : undefined;
      if (!token) throw unauthorized("Session ou jeton de partage requis");
      if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
      // D17 : le partage porte sur le PROJET du document — actif tant que le
      // document appartient au projet partagé.
      const share = await findActiveShareForTokenAndDocument(pool, tokenHash(token), documentId);
      if (!share) throw forbidden();
      await touchShareLastUsed(pool, share.id);
    }
    const assets = await listProjectAssets(pool, documentId);
    return assets.map((a) => ({
      id: a.id,
      documentId: a.document_id,
      filename: a.filename,
      mime: a.mime,
      byteSize: a.byte_size,
      createdAt: a.created_at.toISOString(),
    }));
  });

  /* ------------------------------------------------ upload (multipart) */
  app.post("/api/documents/:id/assets", async (request, reply) => {
    const documentId = routeParams<{ id: string }>(request).id;
    await requireAssetWrite(deps, request, documentId);

    const count = await countAssets(pool, documentId);
    if (count + MAX_FILES_PER_UPLOAD > MAX_ASSETS_PER_DOCUMENT) {
      throw conflict(`Limite de ${MAX_ASSETS_PER_DOCUMENT} images par document atteinte`);
    }

    interface Upload { filename: string; buf: Buffer }
    const uploads: Upload[] = [];

    const parts = request.parts();
    for await (const part of parts) {
      if (part.type === "file") {
        if (uploads.length >= MAX_FILES_PER_UPLOAD) {
          throw badRequest(`Maximum ${MAX_FILES_PER_UPLOAD} fichiers par téléversement`);
        }
        let buf: Buffer;
        try {
          buf = await part.toBuffer();
        } catch (error) {
          if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") {
            throw payloadTooLarge("Fichier trop volumineux (max 5 MiB)");
          }
          throw error;
        }
        if (buf.byteLength === 0) throw badRequest("Fichier vide");
        if (buf.byteLength > MAX_FILE_BYTES) {
          throw payloadTooLarge("Fichier trop volumineux (max 5 MiB)");
        }
        uploads.push({ filename: part.filename ?? "image", buf });
      } else {
        // Champs texte : absorbés (contrat : un seul champ `file`).
        void part.value;
      }
    }

    if (uploads.length === 0) throw badRequest("Champ `file` requis");

    const first = await (async () => {
      let firstAsset: AssetRow | null = null;
      for (const upload of uploads) {
        const magic = detectImageMime(upload.buf);
        if (!magic) throw unsupportedType("Type non supporté (PNG, JPEG, GIF, WebP attendus)");
        const assetId = uuid();
        const storagePath = `uploads/${documentId}/${assetId}.${magic.ext}`;
        // Fichier sous UPLOADS_DIR/<relPath> (contrat render-job §4.1) ; la DB
        // conserve la convention déterministe `uploads/…` (sendAsset et
        // listAssetManifest retirent le préfixe).
        const full = path.join(config.UPLOADS_DIR, storagePath.replace(/^uploads\//, ""));
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, upload.buf);
        const row = await createAsset(pool, {
          // Id EXPLICITE == id du chemin de stockage (sinon la ligne DB porte
          // un uuid généré par la base, différent de `storage_path` — le
          // manifeste de rendu et `asset:<id>` divergeaient).
          id: assetId,
          documentId,
          filename: sanitizeFilename(upload.filename),
          mime: magic.mime,
          byteSize: upload.buf.byteLength,
          sha256: sha256(upload.buf),
          storagePath,
        });
        if (!firstAsset) firstAsset = row;
      }
      return firstAsset!;
    })();

    return reply.status(201).send(assetJson(first));
  });

  /* ------------------------------------- renommage + suppression (arborescence) */
  // `PATCH /api/documents/:id/assets/:assetId` (openapi : renameAsset) — seul
  // le nom d'AFFICHAGE change : les références markdown (`asset:<id>`) et le
  // chemin de stockage suivent l'id, aucun recalage du document n'est requis.
  // L'image peut appartenir à un DOCUMENT FRÈRE du même projet (arborescence
  // projet — bug 2026-12-24) : le garde porte sur le projet, pas sur le
  // document unique.
  app.patch("/api/documents/:id/assets/:assetId", async (request) => {
    const { id, assetId } = routeParams<{ id: string; assetId: string }>(request);
    await requireAssetWrite(deps, request, id);
    const asset = await findAssetById(pool, assetId);
    if (!asset) throw notFound("Image introuvable");
    if (asset.document_id !== id && !(await sameProject(pool, id, asset.document_id))) {
      throw notFound("Image introuvable");
    }
    const body = parse(RenameAssetBody, request.body ?? {});
    const updated = await renameAsset(pool, assetId, asset.document_id, sanitizeFilename(body.filename));
    if (!updated) throw notFound("Image introuvable");
    return {
      id: updated.id,
      documentId: updated.document_id,
      filename: updated.filename,
      mime: updated.mime,
      byteSize: updated.byte_size,
      createdAt: updated.created_at.toISOString(),
    };
  });

  // `DELETE /api/documents/:id/assets/:assetId` (openapi : deleteAsset) — 204 ;
  // le fichier sous UPLOADS_DIR est purgé best-effort après la suppression de
  // la ligne (même posture que la cascade projet). Les références markdown
  // existantes cessent de résoudre : l'aperçu rendra une image cassée.
  // Idem PATCH : une image d'un document FRÈRE du même projet est autorisée.
  app.delete("/api/documents/:id/assets/:assetId", async (request, reply) => {
    const { id, assetId } = routeParams<{ id: string; assetId: string }>(request);
    await requireAssetWrite(deps, request, id);
    const asset = await findAssetById(pool, assetId);
    if (!asset) throw notFound("Image introuvable");
    if (asset.document_id !== id && !(await sameProject(pool, id, asset.document_id))) {
      throw notFound("Image introuvable");
    }
    const removed = await deleteAsset(pool, assetId, asset.document_id);
    if (!removed) throw notFound("Image introuvable");
    const full = path.join(config.UPLOADS_DIR, removed.storage_path.replace(/^uploads\//, ""));
    await rm(full, { force: true }).catch(() => undefined);
    return reply.status(204).send();
  });

  /* ----------------------------------------------------- service image */
  app.get("/api/assets/:assetId", async (request, reply) => {
    const asset = await findAssetById(pool, routeParams<{ assetId: string }>(request).assetId);
    if (!asset) throw notFound("Image introuvable");

    // Invité : capability `X-Share-Token` (openapi shareTokenHeader).
    const headerToken = request.headers["x-share-token"];
    const token = typeof headerToken === "string" ? headerToken : undefined;
    if (token) {
      if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
      const share = await findActiveShareForTokenAndDocument(pool, tokenHash(token), asset.document_id);
      if (!share) throw forbidden();
      await touchShareLastUsed(pool, share.id);
      return sendAsset(deps, asset, reply);
    }

    // Utilisateur : propriétaire du document OU membre du projet (D26) —
    // le contrat ne liste pas 401 ici ; sans accès, 403 comme avant.
    const session = await authenticateFromCookie(pool, config, request);
    if (!session) throw forbidden();
    try {
      await requireDocumentAccess(deps, session.userId, asset.document_id);
    } catch {
      throw forbidden();
    }
    return sendAsset(deps, asset, reply);
  });
}