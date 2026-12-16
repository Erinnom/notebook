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

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../deps.js";
import { requireDocument, routeParams } from "../lib/guard.js";
import { badRequest, conflict, forbidden, notFound, payloadTooLarge, unauthorized, unsupportedType } from "../lib/errors.js";
import { detectImageMime } from "../lib/magic.js";
import { sha256, tokenHash, uuid } from "../lib/ids.js";
import { sanitizeFilename } from "../lib/sanitize.js";
import { countAssets, createAsset, findAssetById, listAssetsByDocument, type AssetRow } from "../db/queries/assets.js";
import { findShareByTokenHash, touchShareLastUsed } from "../db/queries/shares.js";
import { getDocument } from "../db/queries/documents.js";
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

export async function assetRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  /* --------------------------------------------- listing (arborescence SPA) */
  // `GET /api/documents/:id/assets` (openapi : listDocumentAssets) — images
  // du document, tri stable (création croissante). Gardes : session
  // propriétaire (404 si étranger, comme GET /api/documents/:id) OU jeton de
  // partage ACTIF en rôle read/write sur ce document. Un lecteur voit les
  // images (l'aperçu les affiche déjà) ; 401 sans session ni jeton.
  app.get("/api/documents/:id/assets", async (request) => {
    const documentId = routeParams<{ id: string }>(request).id;
    const session = await authenticateFromCookie(pool, config, request);
    if (session) {
      await requireDocument(deps, session.userId, documentId, { notFoundIfForeign: true });
    } else {
      const headerToken = request.headers["x-share-token"];
      const token = typeof headerToken === "string" ? headerToken : undefined;
      if (!token) throw unauthorized("Session ou jeton de partage requis");
      if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
      const share = await findShareByTokenHash(pool, tokenHash(token));
      const active =
        share &&
        share.document_id === documentId &&
        share.revoked_at === null &&
        (share.expires_at === null || share.expires_at.getTime() > Date.now());
      if (!active) throw forbidden();
      await touchShareLastUsed(pool, share.id);
    }
    const assets = await listAssetsByDocument(pool, documentId);
    return assets.map((a) => ({
      id: a.id,
      filename: a.filename,
      mime: a.mime,
      byteSize: a.byte_size,
      createdAt: a.created_at.toISOString(),
    }));
  });

  /* ------------------------------------------------ upload (multipart) */
  app.post("/api/documents/:id/assets", async (request, reply) => {
    const documentId = routeParams<{ id: string }>(request).id;
    const session = await authenticateFromCookie(pool, config, request);
    if (session) {
      // Utilisateur : propriétaire du document (403 sinon, comme avant).
      await requireDocument(deps, session.userId, documentId);
    } else {
      // Invité : jeton de partage en en-tête (X-Share-Token). Extension
      // minimale du contrat openapi (aucune route guest d'upload n'y est
      // définie) : seul un partage ACTIF, en rôle `write`, sur CE document.
      const headerToken = request.headers["x-share-token"];
      const token = typeof headerToken === "string" ? headerToken : undefined;
      if (!token) throw unauthorized("Session ou jeton de partage requis");
      if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
      const share = await findShareByTokenHash(pool, tokenHash(token));
      const active =
        share &&
        share.document_id === documentId &&
        share.role === "write" &&
        share.revoked_at === null &&
        (share.expires_at === null || share.expires_at.getTime() > Date.now());
      if (!active) throw forbidden();
    }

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

  /* ----------------------------------------------------- service image */
  app.get("/api/assets/:assetId", async (request, reply) => {
    const asset = await findAssetById(pool, routeParams<{ assetId: string }>(request).assetId);
    if (!asset) throw notFound("Image introuvable");

    // Invité : capability `X-Share-Token` (openapi shareTokenHeader).
    const headerToken = request.headers["x-share-token"];
    const token = typeof headerToken === "string" ? headerToken : undefined;
    if (token) {
      if (!SHARE_TOKEN_RE.test(token)) throw forbidden();
      const share = await findShareByTokenHash(pool, tokenHash(token));
      const active =
        share &&
        share.document_id === asset.document_id &&
        share.revoked_at === null &&
        (share.expires_at === null || share.expires_at.getTime() > Date.now());
      if (!active) throw forbidden();
      await touchShareLastUsed(pool, share.id);
      return sendAsset(deps, asset, reply);
    }

    // Utilisateur : propriétaire du document (le contrat ne liste pas 401 ici).
    const session = await authenticateFromCookie(pool, config, request);
    if (!session) throw forbidden();
    const doc = await getDocument(pool, asset.document_id);
    if (!doc || doc.owner_id !== session.userId) throw forbidden();
    return sendAsset(deps, asset, reply);
  });
}