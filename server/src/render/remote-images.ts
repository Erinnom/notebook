/**
 * remote-images.ts — résolution des images distantes à l'enqueue du rendu.
 *
 * Le worker n'a PAS de réseau sortant (contracts/architecture.md §6) : les
 * images référencées par URL dans le markdown (`![…](https://…)` y compris
 * `<…>` + titre, et `<img src="…">`) sont téléchargées ici par le SERVER,
 * stockées comme des assets ordinaires (`uploads/<document_id>/<asset_id>.<ext>`
 * + ligne `assets`), puis le markdown DU JOB est réécrit en `asset:<id>`
 * (le markdown stocké du document n'est PAS réécrit — le client garde ses
 * URLs d'origine). Décision D15 (docs/decisions.md).
 *
 * - id d'asset déterministe : préfixe 12 car. de sha256(`<documentId>:<url>`)
 *   (formaté en UUID, la colonne assets.id étant une clé primaire GLOBALE —
 *   le hash est donc scopé par document ; cf. D15) → cache naturel : un asset
 *   déjà créé pour le document est réutilisé sans re-téléchargement (l'aperçu
 *   frappe-frappe ne re-télécharge pas à chaque frappe).
 * - SSRF : après résolution DNS, les adresses privé/boucle/liens-local sont
 *   rejetées (le server est exposé via Caddy ; une URL hostile ne doit pas
 *   sonder le réseau interne). Re-vérifié à chaque saut de redirection.
 * - Bornes alignées sur l'upload existant (data-model §3) : ≤ 5 MiO/image,
 *   ≤ 200 images/document ; timeout ~10 s par saut, ≤ 3 redirections ;
 *   ≤ 50 URLs par job (aligné sur MAX_IMAGES_PER_DOC du worker — l'excédent
 *   reste tel quel → placeholder, contrat render-job.md §8).
 * - Types : détection par MAGIC BYTES (comme l'upload, routes/assets.ts) ;
 *   un content-type non image est refusé en plus.
 * - Cela ne fait JAMAIS échouer le rendu : tout échec (DNS, SSRF, timeout,
 *   statut, type, taille) laisse l'URL telle quelle → le worker produira un
 *   placeholder (safety.lua).
 *
 * Trappes dédiées aux tests (REMOTE_IMAGE_ALLOW_HTTP /
 * REMOTE_IMAGE_ALLOW_PRIVATE, défaut false) : le serveur node:http des tests
 * est joint sur une adresse privée (127.0.0.1) en http. En production, les
 * deux défauts s'appliquent : https uniquement + adresses publiques.
 */

import dns from "node:dns/promises";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { AppDeps } from "../deps.js";
import { countAssets, createAsset, findAssetByIdAndDocument } from "../db/queries/assets.js";
import { detectImageMime, type MagicType } from "../lib/magic.js";
import { sha256, sha256Hex } from "../lib/ids.js";
import { sanitizeFilename } from "../lib/sanitize.js";

/** Borne par image — alignée sur l'upload (data-model §3, 5 MiB). */
const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024;
/** Nombre maximum de redirections suivies (re-vérifiées, SSRF). */
const MAX_REDIRECTS = 3;
/** Timeout par requête/saut (ms) — « timeout court » (D15). */
const REMOTE_IMAGE_TIMEOUT_MS = 10_000;
/** URLs uniques téléchargées par job — aligné sur MAX_IMAGES_PER_DOC du
 *  worker (render/src/render.ts) : au-delà → placeholder (contrat §8). */
const MAX_REMOTE_IMAGES_PER_JOB = 50;
/** Images par document — alignée sur l'upload (routes/assets.ts). */
const MAX_ASSETS_PER_DOCUMENT = 200;

export interface RemoteImageOptions {
  /** Autoriser `http:` en plus de `https:` (défaut : config.REMOTE_IMAGE_ALLOW_HTTP). */
  allowHttp?: boolean;
  /** Autoriser les adresses privé/boucle/liens-local (défaut : config.REMOTE_IMAGE_ALLOW_PRIVATE). */
  allowPrivate?: boolean;
}

/** Référence d'image distante trouvée dans le markdown. */
export interface RemoteImageRef {
  /** URL exacte telle qu'écrite dans le markdown. */
  url: string;
  /** Emprise de l'URL dans le markdown (réécriture sans ambiguïté). */
  start: number;
  end: number;
}

/* ------------------------------------------------------------------ */
/* Détection des références dans le markdown                          */
/* ------------------------------------------------------------------ */

/** Schéma distant ? https toujours ; http si la trappe de test l'autorise.
 *  `data:`, `asset:` et les URLs relatives n'y passent pas. */
function isRemoteScheme(raw: string, allowHttp: boolean): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === "https:" || (allowHttp && url.protocol === "http:");
}

/**
 * Scanne le markdown et retourne les emprises des URLs d'images distantes :
 * syntaxe `![…](https://…)` (destination nue ou `<…>`, titre optionnel) et
 * balises `<img src="…">` (guillemets doubles ou simples, insensibles à la
 * casse). Les liens markdown simples (`[txt](…)`) ne sont pas des images.
 */
export function findRemoteImageRefs(markdown: string, allowHttp: boolean): RemoteImageRef[] {
  const refs: RemoteImageRef[] = [];
  const push = (url: string, start: number): void => {
    if (url.length === 0) return;
    if (!isRemoteScheme(url, allowHttp)) return;
    refs.push({ url, start, end: start + url.length });
  };

  // Syntaxe markdown : ![alt](dest) — dest nue ou <…>, titre éventuel après
  // l'espace. La destination s'arrête à `)` (limite documentée : les URLs
  // avec parenthèses ne sont pas couvertes, comme côté worker).
  const mdRe = /!\[[^\]\n]*\]\(([^)\n]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(markdown)) !== null) {
    const inner = m[1] ?? "";
    // Position de la destination : le séparateur `](` est unique (le texte
    // alternatif ne peut pas contenir `]`).
    const base = m.index + m[0].indexOf("](") + 2;
    if (inner.startsWith("<")) {
      const close = inner.indexOf(">");
      // L'emprise couvre l'URL À L'INTÉRIEUR des `<…>` (les crochets sont
      // conservés : `![a](<asset:…>)` est une destination valide).
      if (close !== -1) push(inner.slice(1, close), base + 1);
    } else {
      const ws = inner.search(/\s/);
      push(ws === -1 ? inner : inner.slice(0, ws), base);
    }
  }

  // Balises HTML : <img src="…"> / <img src='…'>.
  const imgRe = /<img\b[^>]*>/gi;
  while ((m = imgRe.exec(markdown)) !== null) {
    const tag = m[0];
    const srcM = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (!srcM) continue;
    const url = srcM[1] ?? srcM[2] ?? "";
    if (url.length === 0) continue;
    const quote = srcM[1] !== undefined ? '"' : "'";
    push(url, m.index + srcM.index + srcM[0].indexOf(quote) + 1);
  }

  return refs;
}

/* ------------------------------------------------------------------ */
/* SSRF : adresses privé/boucle/liens-local                           */
/* ------------------------------------------------------------------ */

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  if (a === 0) return true; // 0.0.0.0/8 — non spécifiée/« this host »
  if (a === 127) return true; // 127.0.0.0/8 — boucle
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 — liens-local
  return false;
}

/** Développe une adresse IPv6 en 8 groupes 16 bits (gère `::` et l'IPv4
 *  embarqué `::a.b.c.d`). `null` si le texte n'est pas un IPv6 valide. */
function expandIpv6(ip: string): number[] | null {
  let head: string;
  let tail: string;
  const dbl = ip.indexOf("::");
  if (dbl === -1) {
    head = ip;
    tail = "";
  } else {
    head = ip.slice(0, dbl);
    tail = ip.slice(dbl + 2);
  }
  const headParts = head === "" ? [] : head.split(":");
  const tailParts = tail === "" ? [] : tail.split(":");
  const missing = 8 - headParts.length - tailParts.length;
  if (missing < 0) return null;
  const middle: string[] = Array.from({ length: missing }, () => "0");
  const groups: number[] = [];
  for (const part of [...headParts, ...middle, ...tailParts]) {
    if (part.includes(".")) {
      if (!net.isIPv4(part)) return null;
      const [w, x, y, z] = part.split(".").map(Number);
      groups.push(((w ?? 0) << 8) | (x ?? 0), ((y ?? 0) << 8) | (z ?? 0));
    } else {
      if (part.length === 0 || part.length > 4) return null;
      const g = Number.parseInt(part, 16);
      if (Number.isNaN(g)) return null;
      groups.push(g);
    }
  }
  return groups.length === 8 ? groups : null;
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1") return true; // boucle
  const mapped = /^::ffff:(.+)$/.exec(lower);
  if (mapped?.[1] !== undefined && net.isIPv4(mapped[1])) return isPrivateIPv4(mapped[1]);
  const groups = expandIpv6(lower);
  if (groups === null) return false;
  const g0 = groups[0] ?? 0;
  if (g0 >= 0xfc00 && g0 <= 0xfdff) return true; // fc00::/7 — unique local
  if (g0 >= 0xfe80 && g0 <= 0xfebf) return true; // fe80::/10 — liens-local
  return false;
}

/** Adresse IP (v4 ou v6) privé/boucle/liens-local ? Les crochets et le
 *  suffixe de zone (`fe80::1%eth0`) sont tolérés en entrée. */
export function isPrivateAddress(address: string): boolean {
  const ip = (address.replace(/^\[|\]$/g, "").split("%")[0] ?? address).trim();
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return false;
}

/** Résout l'hôte et rejette toute adresse privé/boucle/liens-local
 *  (fail-closed : échec DNS → rejet). Ré-appliqué à chaque saut de
 *  redirection. Limites résiduelles : DNS rebinding (vérifier-puis-se
 *  connecter, cf. D15). */
async function isPublicHost(hostname: string, allowPrivate: boolean): Promise<boolean> {
  if (allowPrivate) return true;
  const host = hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = net.isIP(host) !== 0 ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  } catch {
    return false;
  }
  if (addresses.length === 0) return false;
  return addresses.every((a) => !isPrivateAddress(a));
}

/* ------------------------------------------------------------------ */
/* Téléchargement borné                                               */
/* ------------------------------------------------------------------ */

/** Lit le corps en bornant la taille : `null` si > borne ou erreur flux. */
async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<Buffer | null> {
  if (body === null) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > MAX_REMOTE_IMAGE_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    return null; // timeout ou erreur de flux
  }
  return Buffer.concat(chunks);
}

/** Télécharge `url` (≤ 3 redirections, SSRF revérifié à chaque saut,
 *  ~10 s par saut, ≤ 5 MiO) ; `null` si le contenu n'est pas une image
 *  (magic bytes) ou si quelque chose a échoué. */
async function downloadRemoteImage(
  url: URL,
  allowPrivate: boolean,
): Promise<{ buf: Buffer; magic: MagicType } | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!(await isPublicHost(current.hostname, allowPrivate))) return null;

    let res: Response;
    try {
      res = await fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(REMOTE_IMAGE_TIMEOUT_MS),
        headers: { accept: "image/*,*/*;q=0.8", "user-agent": "notebook/remote-images" },
      });
    } catch {
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (location === null) return null;
      try {
        current = new URL(location, current);
      } catch {
        return null;
      }
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }

    // Content-type déclaré : refus si manifestement non image (octet-stream
    // toléré : type par défaut fréquent des CDN). La magie tranchera ensuite.
    const contentType = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      contentType !== undefined &&
      !contentType.startsWith("image/") &&
      contentType !== "application/octet-stream" &&
      contentType !== "binary/octet-stream"
    ) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_REMOTE_IMAGE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }

    const buf = await readCapped(res.body);
    if (buf === null || buf.byteLength === 0) return null;

    const magic = detectImageMime(buf);
    if (!magic) return null;
    return { buf, magic };
  }
  return null; // redirections épuisées
}

/* ------------------------------------------------------------------ */
/* Résolution + réécriture                                            */
/* ------------------------------------------------------------------ */

/**
 * id d'asset déterministe dérivé de (document, URL) : les 12 premiers
 * caractères de sha256(`<documentId>:<url>`). La colonne assets.id étant une
 * clé primaire GLOBALE, deux documents référençant la même URL ne peuvent pas
 * partager le même id — le hash est donc scopé par document (l'asset et son
 * fichier sont de toute façon stockés par document :
 * `uploads/<document_id>/<asset_id>.<ext>`). Ces 12 caractères sont répartis
 * sur les deux premiers groupes du UUID (8 + 4), complétés par des octets de
 * version/variante et la suite du hash : « même (document, URL) → même
 * asset » est déterministe, et les 48 bits de préfixe évitent toute collision
 * plausible. Divergence documentée dans D15.
 */
export function remoteAssetId(url: string, documentId: string): string {
  const hex = sha256Hex(`${documentId}:${url}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4000-8000-${hex.slice(12, 24)}`;
}

/** Nom de fichier affiché : basename de l'URL, sanitizé comme l'upload. */
function remoteFilename(u: URL): string {
  const base = u.pathname.split("/").pop() ?? "";
  let decoded = base;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    // % malformé : on garde le basename brut (sanitizé ensuite).
  }
  return sanitizeFilename(decoded);
}

/** Télécharge (ou réutilise) l'asset d'une URL ; `null` si échec. */
async function resolveOneUrl(
  deps: AppDeps,
  documentId: string,
  url: string,
  allowPrivate: boolean,
): Promise<{ url: string; assetId: string } | null> {
  const { pool, config } = deps;
  const assetId = remoteAssetId(url, documentId);

  // Cache naturel : l'asset existe déjà pour ce document → pas de
  // re-téléchargement (l'aperçu frappe-frappe ne re-télécharge pas).
  const existing = await findAssetByIdAndDocument(pool, assetId, documentId);
  if (existing) return { url, assetId };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const downloaded = await downloadRemoteImage(parsed, allowPrivate);
  if (downloaded === null) {
    console.warn(`[server] remote-images : ${url} ignorée (DNS/SSRF, timeout, statut, type ou taille)`);
    return null;
  }

  // Stockage + ligne : même chemin que l'upload existant (routes/assets.ts) —
  // fichier sous UPLOADS_DIR/<relPath> (contrat §4.1), convention DB `uploads/…`.
  const storagePath = `uploads/${documentId}/${assetId}.${downloaded.magic.ext}`;
  const full = path.join(config.UPLOADS_DIR, storagePath.replace(/^uploads\//, ""));
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, downloaded.buf);
  try {
    await createAsset(pool, {
      id: assetId,
      documentId,
      filename: remoteFilename(parsed),
      mime: downloaded.magic.mime,
      byteSize: downloaded.buf.byteLength,
      sha256: sha256(downloaded.buf),
      storagePath,
    });
  } catch (err) {
    // id déterministe (document+URL) : création concurrente possible →
    // on réutilise la ligne existante.
    if ((err as { code?: string }).code !== "23505") throw err;
  }
  return { url, assetId };
}

/** Remplace chaque URL résolue par `asset:<id>` (emplacements relevés au
 *  scan, du plus tardif au plus précoce : les splices ne se décalent pas). */
function rewriteRefs(
  markdown: string,
  refs: RemoteImageRef[],
  idByUrl: Map<string, string>,
): string {
  const resolved = refs.filter((r) => idByUrl.has(r.url));
  if (resolved.length === 0) return markdown;
  const sorted = [...resolved].sort((a, b) => b.start - a.start);
  let out = markdown;
  for (const r of sorted) {
    const id = idByUrl.get(r.url);
    if (id === undefined) continue;
    out = out.slice(0, r.start) + `asset:${id}` + out.slice(r.end);
  }
  return out;
}

async function resolveRemoteImagesInner(
  deps: AppDeps,
  documentId: string,
  markdown: string,
  opts: RemoteImageOptions,
): Promise<string> {
  const { pool, config } = deps;
  const allowHttp = opts.allowHttp ?? config.REMOTE_IMAGE_ALLOW_HTTP;
  const allowPrivate = opts.allowPrivate ?? config.REMOTE_IMAGE_ALLOW_PRIVATE;

  const refs = findRemoteImageRefs(markdown, allowHttp);
  if (refs.length === 0) return markdown;

  const unique = [...new Set(refs.map((r) => r.url))];

  // Bornes : images par document (alignées sur l'upload) et URLs téléchargées
  // par job (alignées sur le worker) ; l'excédent reste tel quel → placeholder.
  const count = await countAssets(pool, documentId);
  const budget = Math.min(
    unique.length,
    MAX_REMOTE_IMAGES_PER_JOB,
    Math.max(0, MAX_ASSETS_PER_DOCUMENT - count),
  );
  if (budget === 0) {
    console.warn(
      `[server] remote-images : budget atteint pour ${documentId} (${count}/${MAX_ASSETS_PER_DOCUMENT} images), ${unique.length} URL(s) laissée(s) telle(s) quelle(s)`,
    );
    return markdown;
  }

  const targets = unique.slice(0, budget);
  const resolved = await Promise.all(
    targets.map((url) => resolveOneUrl(deps, documentId, url, allowPrivate)),
  );

  const idByUrl = new Map<string, string>();
  for (const r of resolved) {
    if (r !== null) idByUrl.set(r.url, r.assetId);
  }
  return rewriteRefs(markdown, refs, idByUrl);
}

/**
 * Résout les images distantes du markdown pour le JOB de rendu : télécharge
 * (ou réutilise) chaque URL unique, insère les lignes `assets`, réécrit le
 * markdown en `asset:<id>`. Ne lève JAMAIS : en cas d'imprévu, le markdown
 * d'origine est retourné (le rendu continue, l'URL restante donnera un
 * placeholder côté worker).
 */
export async function resolveRemoteImages(
  deps: AppDeps,
  documentId: string,
  markdown: string,
  opts: RemoteImageOptions = {},
): Promise<string> {
  try {
    return await resolveRemoteImagesInner(deps, documentId, markdown, opts);
  } catch (err) {
    console.warn(
      `[server] remote-images : résolution impossible pour ${documentId} (${err instanceof Error ? err.message : String(err)})`,
    );
    return markdown;
  }
}