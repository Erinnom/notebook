/**
 * TreeSidebar — arborescence latérale du projet (« Projet » → documents →
 * images du document ouvert). Demandée par l'utilisateur 2026-12-16 :
 * « Je veux pouvoir voir sur le coté mon arboressance du projet, images
 * documents, etc... ».
 *
 * - Colonne gauche rétractable de la page document (grille 3 colonnes quand
 *   ouverte, 2 colonnes quand repliée — voir `.nb-doc-layout--tree` dans
 *   styles.css) ; le bouton de bascule vit dans l'en-tête de la page
 *   (`useTreeOpen` mémorise l'état en localStorage ; défaut OUVERT sur
 *   viewport ≥ 1280px, fermé en dessous).
 * - Section « Documents » (utilisateurs authentifiés seulement) : première
 *   page de `listDocuments` FILTRÉE par le projet du document ouvert
 *   (`projectId`, décision D16 — aucun écrasement inter-projets) ; clic =
 *   navigation, document courant surligné. L'INVITÉ (décision D17) ne peut
 *   pas appeler `listDocuments` (pas de session) : la page guest fournit la
 *   liste du projet via `externalDocuments` (résolution `/api/s/{token}`) et
 *   la bascule de document via `onSelectDocument` (pas de navigation).
 * - Section « Images » : `listDocumentAssets` (openapi listDocumentAssets) —
 *   périmètre PROJET depuis le bug 2026-12-24 : les images des documents
 *   frères du même projet sont listées aussi (référençables via
 *   `asset:<id>`), avec un marqueur discret « autre document » ;
 *   vignette via fetch (mécanisme `fetchAssetImage` — jeton pour l'invité) ;
 *   clic = insertion `![nom](asset:<id>)` au curseur si le partage/la session
 *   autorise l'écriture, sinon copie du markdown ; bouton « copier » par ligne.
 * - Invité en lecture seule : section Images seulement, clic = copie.
 *
 * Imbrication volontairement SIMPLE (sections + filets CSS, `ul/li`) — pas de
 * composant tree complet (aucune dépendance, DOM minimal).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { api } from '../api';
import type { DocumentAsset, DocumentMeta } from '../api/types';
import { imageAltFromFilename, imageMarkdown } from '../editor/images';

/** Clé localStorage de l'état du panneau (ouverte/fermée). */
export const TREE_OPEN_STORAGE_KEY = 'nb.tree-open';
/** Au-dessus de cette largeur (viewport), le panneau est ouvert par défaut. */
export const TREE_WIDE_MIN_PX = 1280;
/**
 * Période de re-fetch des listes (documents + images) : bug utilisateur
 * 2026-12-24 — « la création d'un nouveau document dans un projet partagé ne
 * s'actualise pas pour tout le monde, de même pour les images ». Les
 * créations D'AUTRES utilisateurs n'atteignaient l'arborescence qu'au
 * montage/navigation : re-périodique REST (même pattern que le statut de
 * rendu — aucun push WS, aucune dépendance nouvelle), suspendu onglet caché.
 */
export const TREE_POLL_MS = 10_000;

/**
 * État initial du panneau : valeur mémorisée (localStorage) sinon ouvert si le
 * viewport fait au moins TREE_WIDE_MIN_PX (défaut exigé par le brief).
 */
export function initialTreeOpen(): boolean {
  try {
    const stored = localStorage.getItem(TREE_OPEN_STORAGE_KEY);
    if (stored !== null) return stored === 'open';
  } catch {
    // Mode privé / stockage indisponible : on retombe sur la largeur.
  }
  return typeof window !== 'undefined' && window.matchMedia(`(min-width: ${TREE_WIDE_MIN_PX}px)`).matches;
}

/**
 * Hook de bascule du panneau : état initial (mémorisé ou largeur), bascule
 * mémorisée en localStorage. Utilisé par la page (bouton d'en-tête + grille).
 */
export function useTreeOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(initialTreeOpen);
  const toggle = useCallback((): void => {
    setOpen((previous) => {
      const next = !previous;
      try {
        localStorage.setItem(TREE_OPEN_STORAGE_KEY, next ? 'open' : 'closed');
      } catch {
        // Mémorisation optionnelle.
      }
      return next;
    });
  }, []);
  return [open, toggle];
}

/** Taille lisible en français (o / Ko / Mo) — mémo d'une image. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round((bytes / 1024) * 10) / 10} Ko`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} Mo`;
}

/** Markdown inséré/copié pour un asset (`![nom](asset:<id>)`). */
export function assetMarkdown(asset: DocumentAsset): string {
  return imageMarkdown(imageAltFromFilename(asset.filename) || 'image', `asset:${asset.id}`);
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface TreeSidebarProps {
  documentId: string;
  /** Utilisateur authentifié : section « Documents » + navigation au clic. */
  showDocuments: boolean;
  /**
   * Projet du document ouvert (décision D16) : la section « Documents » ne
   * liste QUE les documents de ce projet — aucun écrasement inter-projets.
   * `null`/absent (document hérité non rattaché) : listing sans filtre.
   */
  projectId?: string | null;
  /** Jeton de partage (invité) — listing des images + vignettes. */
  shareToken?: string;
  /**
   * Liste de documents FOURNIE par la page (invité — décision D17 : la
   * résolution `/api/s/{token}` porte tout le projet). Quand elle est
   * définie, la section « Documents » l'affiche SANS appel `listDocuments`
   * (l'invité n'a pas de session) et le clic passe par `onSelectDocument`.
   */
  externalDocuments?: DocumentMeta[] | null;
  /** Bascule de document fournie par la page (invité) ; sinon navigation. */
  onSelectDocument?: (documentId: string) => void;
  /** Insertion autorisée (propriétaire ou partage écriture) ; sinon clic = copie. */
  canInsert: boolean;
  onInsert: (markdown: string) => void;
  /**
   * Renommage en ligne dans l'arborescence (brief utilisateur 2026-12-17 :
   * « renommage des fichiers dans la partie arborescence et non dans la
   * partie header ») — propriétaire seulement ; l'invité n'a pas de PATCH.
   */
  canRename?: boolean;
  /** Appelé après un renommage réussi (la page met à jour ses métadonnées). */
  onRenamed?: (updated: DocumentMeta) => void;
  /**
   * Suppression de document depuis l'arborescence (brief utilisateur
   * 2026-12-20 : « plutôt que depuis l'en-tête de l'éditeur ») —
   * propriétaire seulement (DELETE exige une session) ; l'invité n'a pas
   * la section d'actions.
   */
  canDeleteDocuments?: boolean;
  /** Appelé après une suppression réussie (la page redirige ou notifie). */
  onDocumentDeleted?: (deletedId: string) => void;
  /** Incrémenté après un upload : rafraîchit la liste des images. */
  refreshToken?: number;
  /** Retour de copie (toast) — `true` si le presse-papiers a accepté. */
  onCopied?: (ok: boolean) => void;
  /**
   * Feedback des mutations d'images (renommage/suppression, brief utilisateur
   * 2026-12-20) — la page branche son pile de toasts.
   */
  onNotify?: (message: string, kind: 'success' | 'error') => void;
}

export function TreeSidebar({
  documentId,
  showDocuments,
  projectId,
  shareToken,
  externalDocuments,
  onSelectDocument,
  canInsert,
  onInsert,
  canRename = false,
  onRenamed,
  canDeleteDocuments = false,
  onDocumentDeleted,
  refreshToken = 0,
  onCopied,
  onNotify,
}: TreeSidebarProps) {
  const navigate = useNavigate();
  const [documents, setDocuments] = useState<DocumentMeta[] | null>(null);
  const [assets, setAssets] = useState<DocumentAsset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Ligne en cours de renommage (id du document) — null si aucune. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  /** Document en cours de suppression (attente réseau) — null si aucun. */
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  /** Image en cours de renommage (id) + valeur du champ en ligne. */
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null);
  const [assetRenameValue, setAssetRenameValue] = useState('');
  /** Image en cours de suppression (attente réseau) — null si aucune. */
  const [deletingAssetId, setDeletingAssetId] = useState<string | null>(null);

  // ---- liste des documents (première page, utilisateurs seulement) --------
  // Filtre par projet (D16) : seuls les documents du projet du document
  // ouvert sont listés ; `projectId` null (document hérité non rattaché) →
  // listing sans filtre (comportement antérieur). L'invité (D17) fournit
  // `externalDocuments` : aucun appel REST ici.
  // Re-périodique (TREE_POLL_MS) : les documents créés par d'AUTRES membres
  // du projet partagé apparaissent sans navigation manuelle (bug 2026-12-24).
  useEffect(() => {
    if (!showDocuments || externalDocuments !== undefined) return undefined;
    const controller = new AbortController();
    const fetchList = (): void => {
      void api
        .listDocuments(projectId ? { projectId } : {}, controller.signal)
        .then((list) => {
          if (!controller.signal.aborted) setDocuments(list.items);
        })
        .catch(() => {
          // Listing non bloquant : le panneau reste utilisable sans la section.
          if (!controller.signal.aborted) setDocuments([]);
        });
    };
    fetchList();
    const timer = window.setInterval(() => {
      if (!document.hidden) fetchList();
    }, TREE_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
    // `documentId` en dépendances : la navigation /doc/a → /doc/b (création
    // d'un document depuis la page) réutilise le composant — sans elle, un
    // NOUVEAU document n'apparaît pas dans l'arborescence (brief 2026-12-17).
  }, [showDocuments, projectId, externalDocuments, documentId]);

  const documentList = externalDocuments !== undefined ? externalDocuments : documents;

  const handleDocumentClick = useCallback(
    (target: DocumentMeta): void => {
      if (onSelectDocument) onSelectDocument(target.id);
      else navigate(`/doc/${target.id}`);
    },
    [onSelectDocument, navigate],
  );

  // ---- renommage en ligne (propriétaire, dans l'arborescence) --------------
  const startRename = useCallback((target: DocumentMeta): void => {
    setRenamingId(target.id);
    setRenameValue(target.title);
  }, []);

  const commitRename = useCallback(async (): Promise<void> => {
    const target = documents?.find((document) => document.id === renamingId);
    const next = renameValue.trim();
    setRenamingId(null);
    if (!target || !next || next === target.title) return;
    try {
      const updated = await api.updateDocument(target.id, { title: next });
      setDocuments((previous) =>
        previous ? previous.map((document) => (document.id === updated.id ? updated : document)) : previous,
      );
      onRenamed?.(updated);
    } catch {
      // Échec silencieux : la ligne revient au titre précédent au prochain rendu.
    }
  }, [documents, renamingId, renameValue, onRenamed]);

  // ---- suppression d'un document (corbeille douce, brief utilisateur
  // 2026-12-20 : la suppression vit dans l'arborescence, plus dans
  // l'en-tête de l'éditeur). La page est notifiée : si c'est le document
  // OUVERT, elle redirige (logique D17) ; sinon elle affiche un toast.
  const handleDocumentDelete = useCallback(
    (target: DocumentMeta): void => {
      if (!window.confirm(`Mettre « ${target.title} » à la corbeille ?`)) return;
      setDeletingDocId(target.id);
      void api
        .deleteDocument(target.id)
        .then(() => {
          setDocuments((previous) =>
            previous ? previous.filter((document) => document.id !== target.id) : previous,
          );
          onDocumentDeleted?.(target.id);
        })
        .catch(() => {
          onNotify?.('Suppression impossible.', 'error');
        })
        .finally(() => setDeletingDocId(null));
    },
    [onDocumentDeleted, onNotify],
  );

  // ---- liste des images du document ouvert --------------------------------
  // `refreshToken` déclenche un re-fetch après un téléversement (l'insertion
  // passe par onInsert côté page, qui incrémenta le jeton). Re-périodique
  // (TREE_POLL_MS) : les images téléversées par d'AUTRES membres apparaissent
  // aussi sans action (bug 2026-12-24 — périmètre projet, D30).
  useEffect(() => {
    const controller = new AbortController();
    const fetchAssets = (): void => {
      void api
        .listDocumentAssets(documentId, { shareToken, signal: controller.signal })
        .then((list) => {
          if (!controller.signal.aborted) {
            setAssets(list);
            setError(null);
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setAssets([]);
          setError('Images illisibles.');
        });
    };
    fetchAssets();
    const timer = window.setInterval(() => {
      if (!document.hidden) fetchAssets();
    }, TREE_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [documentId, shareToken, refreshToken]);

  const handleCopy = useCallback(
    (markdown: string): void => {
      void copyToClipboard(markdown).then((ok) => onCopied?.(ok));
    },
    [onCopied],
  );

  const handleImageClick = useCallback(
    (asset: DocumentAsset): void => {
      const markdown = assetMarkdown(asset);
      if (canInsert) onInsert(markdown);
      else handleCopy(markdown); // lecture seule : copie uniquement.
    },
    [canInsert, handleCopy, onInsert],
  );

  // ---- renommage en ligne d'une image (écriture : propriétaire ou invité
  // write — brief utilisateur 2026-12-20). Seul le nom d'AFFICHAGE change :
  // les références markdown (`asset:<id>`) suivent l'identifiant, aucun
  // recalage du document n'est nécessaire.
  const startAssetRename = useCallback((asset: DocumentAsset): void => {
    setRenamingAssetId(asset.id);
    setAssetRenameValue(asset.filename);
  }, []);

  const commitAssetRename = useCallback(async (): Promise<void> => {
    const target = assets?.find((asset) => asset.id === renamingAssetId);
    const next = assetRenameValue.trim();
    setRenamingAssetId(null);
    if (!target || !next || next === target.filename) return;
    try {
      const updated = await api.renameAsset(documentId, target.id, next, { shareToken });
      setAssets((previous) =>
        previous ? previous.map((asset) => (asset.id === updated.id ? updated : asset)) : previous,
      );
      onNotify?.('Image renommée.', 'success');
    } catch {
      onNotify?.('Renommage impossible.', 'error');
    }
  }, [assets, renamingAssetId, assetRenameValue, documentId, shareToken, onNotify]);

  // ---- suppression d'une image (confirmation : les références markdown
  // existantes cesseront de s'afficher — l'aperçu rendra une image cassée).
  const handleAssetDelete = useCallback(
    (asset: DocumentAsset): void => {
      if (!window.confirm(`Supprimer « ${asset.filename} » ?\n\nLes éventuelles références dans le document cesseront de s'afficher.`)) {
        return;
      }
      setDeletingAssetId(asset.id);
      void api
        .deleteAsset(documentId, asset.id, { shareToken })
        .then(() => {
          setAssets((previous) => (previous ? previous.filter((item) => item.id !== asset.id) : previous));
          onNotify?.('Image supprimée.', 'success');
        })
        .catch(() => {
          onNotify?.('Suppression impossible.', 'error');
        })
        .finally(() => setDeletingAssetId(null));
    },
    [documentId, shareToken, onNotify],
  );

  return (
    <nav className="nb-tree" id="tree-sidebar" aria-label="Arborescence du projet" data-testid="tree-sidebar">
      <div className="nb-tree-root">
        <strong>Projet</strong>
      </div>
      <div className="nb-tree-children">
        {showDocuments || externalDocuments !== undefined ? (
          <section className="nb-tree-section" aria-label="Documents">
            <h3>Documents</h3>
            <ul className="nb-tree-list" data-testid="tree-documents">
              {documentList === null ? (
                <li className="nb-tree-empty">Chargement…</li>
              ) : documentList.length === 0 ? (
                <li className="nb-tree-empty">Aucun document</li>
              ) : (
                documentList.map((document) =>
                  renamingId === document.id ? (
                    <li key={document.id} className="nb-tree-doc-row">
                      <input
                        className="nb-tree-rename"
                        aria-label={`Renommer « ${document.title} »`}
                        data-testid="tree-rename-input"
                        value={renameValue}
                        autoFocus
                        onChange={(event) => setRenameValue(event.target.value)}
                        onBlur={() => void commitRename()}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') setRenamingId(null);
                        }}
                      />
                    </li>
                  ) : (
                    <li key={document.id} className="nb-tree-doc-row">
                      <button
                        type="button"
                        className="nb-tree-doc"
                        aria-current={document.id === documentId ? 'page' : undefined}
                        title={document.title}
                        data-testid={`tree-doc-${document.id}`}
                        onClick={() => handleDocumentClick(document)}
                      >
                        {document.title}
                      </button>
                      {canRename ? (
                        <button
                          type="button"
                          className="nb-tree-rename-btn"
                          title="Renommer"
                          aria-label={`Renommer « ${document.title} »`}
                          data-testid={`tree-rename-${document.id}`}
                          onClick={() => startRename(document)}
                        >
                          ✎
                        </button>
                      ) : null}
                      {canDeleteDocuments ? (
                        <button
                          type="button"
                          className="nb-tree-act nb-tree-act--danger"
                          title="Mettre à la corbeille"
                          aria-label={`Mettre « ${document.title} » à la corbeille`}
                          data-testid={`tree-delete-${document.id}`}
                          disabled={deletingDocId === document.id}
                          onClick={() => handleDocumentDelete(document)}
                        >
                          {deletingDocId === document.id ? '…' : '✕'}
                        </button>
                      ) : null}
                    </li>
                  ),
                )
              )}
            </ul>
          </section>
        ) : null}

        <section className="nb-tree-section" aria-label="Images">
          <h3>Images{assets ? ` (${assets.length})` : ''}</h3>
          <ul className="nb-tree-list" data-testid="tree-assets">
            {assets === null ? (
              <li className="nb-tree-empty">Chargement…</li>
            ) : assets.length === 0 ? (
              <li className="nb-tree-empty" data-testid="tree-assets-empty">
                Aucune image
              </li>
            ) : (
              assets.map((asset) =>
                renamingAssetId === asset.id ? (
                  <li key={asset.id} className="nb-tree-img-row" data-testid={`tree-asset-${asset.id}`}>
                    <input
                      className="nb-tree-rename"
                      aria-label={`Renommer « ${asset.filename} »`}
                      data-testid="tree-asset-rename-input"
                      value={assetRenameValue}
                      autoFocus
                      onChange={(event) => setAssetRenameValue(event.target.value)}
                      onBlur={() => void commitAssetRename()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') setRenamingAssetId(null);
                      }}
                    />
                  </li>
                ) : (
                  <li key={asset.id} className="nb-tree-img-row" data-testid={`tree-asset-${asset.id}`}>
                    <button
                      type="button"
                      className="nb-tree-img"
                      title={canInsert ? 'Insérer au curseur' : 'Copier le markdown'}
                      onClick={() => handleImageClick(asset)}
                    >
                      <AssetThumb assetId={asset.id} shareToken={shareToken} name={asset.filename} />
                      <span className="nb-tree-img-text">
                        <span className="nb-tree-img-name" title={asset.filename}>
                          {asset.filename}
                        </span>
                        <span className="nb-tree-img-meta">
                          {asset.mime.replace('image/', '').toUpperCase()} · {formatBytes(asset.byteSize)}
                          {asset.documentId && asset.documentId !== documentId ? (
                            <span className="nb-tree-img-foreign" title="Image d'un autre document du projet">
                              {" "}· autre document
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                    <span className="nb-tree-img-actions">
                      <button
                        type="button"
                        className="nb-tree-copy"
                        title="Copier le markdown"
                        aria-label={`Copier le markdown de ${asset.filename}`}
                        data-testid={`tree-copy-${asset.id}`}
                        onClick={() => handleCopy(assetMarkdown(asset))}
                      >
                        ⧉
                      </button>
                      {canInsert ? (
                        <>
                          <button
                            type="button"
                            className="nb-tree-act"
                            title="Renommer"
                            aria-label={`Renommer ${asset.filename}`}
                            data-testid={`tree-rename-asset-${asset.id}`}
                            onClick={() => startAssetRename(asset)}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="nb-tree-act nb-tree-act--danger"
                            title="Supprimer"
                            aria-label={`Supprimer ${asset.filename}`}
                            data-testid={`tree-delete-asset-${asset.id}`}
                            disabled={deletingAssetId === asset.id}
                            onClick={() => handleAssetDelete(asset)}
                          >
                            {deletingAssetId === asset.id ? '…' : '✕'}
                          </button>
                        </>
                      ) : null}
                    </span>
                  </li>
                ),
              )
            )}
          </ul>
          {error ? (
            <p className="nb-tree-empty" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      </div>
    </nav>
  );
}

/**
 * Vignette d'une image : fetch binaire (cookie de session OU `x-share-token`
 * pour l'invité — même mécanisme que l'aperçu de l'upload) puis object URL.
 * Échec silencieux : un carré vide ne bloque pas la ligne.
 */
function AssetThumb({ assetId, shareToken, name }: { assetId: string; shareToken?: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .fetchAssetImage(assetId, { shareToken, signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        const objectUrl = URL.createObjectURL(blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = objectUrl;
        setUrl(objectUrl);
      })
      .catch(() => {
        // Vignette optionnelle.
      });
    return () => {
      controller.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [assetId, shareToken]);

  if (!url) {
    return <span className="nb-tree-thumb nb-tree-thumb--empty" aria-hidden="true" />;
  }
  return <img className="nb-tree-thumb" src={url} alt={`Vignette — ${name}`} />;
}