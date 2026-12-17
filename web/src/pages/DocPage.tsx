/**
 * Page document : éditeur collaboratif + aperçus (rapide/fidèle).
 *
 * Cycle de vie (StrictMode-safe) :
 * - le bundle Yjs (ydoc/ytext/meta/awareness) est créé dans un effet et
 *   détruit au démontage ;
 * - le provider Hocuspocus est créé après le bundle (auth par cookie de
 *   session, voir collab/provider.ts) ;
 * - le markdown affiché/rendu est lu depuis le Y.Text (corps) + la Y.Map
 *   `meta` (paramètres), source de vérité unique — l'éditeur n'est qu'une
 *   vue. Les paramètres vivent HORS du texte : le markdown envoyé au rendu
 *   est composé (`composeMarkdown`) et les documents hérités portant
 *   encore un bloc `---` en tête sont migrés (`migrateFrontmatter`).
 *
 * Lecture seule : défensive (`ownerId !== user.id`) — le server renvoie déjà
 * 404 sur GET pour un non-propriétaire ; le vrai garde-fou est côté WS.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { EditorView } from '@codemirror/view';
import type { Awareness } from 'y-protocols/awareness';

import { api } from '../api';
import { ApiError, errorMessage } from '../api/client';
import type { Document, ProjectSummary, RenderRequest } from '../api/types';
import { useAuth } from '../auth';
import { createCollabProvider } from '../collab/provider';
import { createCollabDoc, initLocalUser, pickTabColor, type CollabDoc } from '../collab/ydoc';
import { exportPdfPath, resolveResultUrl } from '../config';
import { MarkdownEditor } from '../editor/MarkdownEditor';
import { insertMarkdownAtCursor } from '../editor/images';
import { applyYaml, clearYaml, composeMarkdown, migrateFrontmatter, observeYaml, readYaml, seedDefaultYaml, serializeYaml, type FrontmatterFields } from '../frontmatter';
import { FaithfulPreview } from '../preview/FaithfulPreview';
import { QuickPreview } from '../preview/QuickPreview';
import { useRender, type RenderApi } from '../preview/useRender';
import { Button, ErrorNotice, Spinner } from '../components/ui';
import { ImageDialog } from '../components/ImageDialog';
import { TreeSidebar, useTreeOpen } from '../components/TreeSidebar';
import { YamlHeaderPanel } from '../components/YamlHeaderPanel';
import { useToasts, ToastStack } from '../components/Toast';

/** Messages des codes de fermeture custom (contrat WS §3/§5). */
const CLOSE_MESSAGES: Record<number, string> = {
  4401: 'Session expirée — reconnectez-vous.',
  4403: 'Droits insuffisants sur ce document.',
  4404: 'Document introuvable.',
  4410: 'Lien de partage expiré ou révoqué.',
  4411: 'Message trop volumineux.',
};

export function DocPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { toasts, push, dismiss } = useToasts();

  const [doc, setDoc] = useState<Document | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  /** Projets de l'utilisateur (décision D16) : fil d'Ariane + « Déplacer vers… ». */
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [moving, setMoving] = useState(false);
  /** Corps du document (Y.Text) — SANS frontmatter (les paramètres sont ailleurs). */
  const [body, setBody] = useState('');
  /** Paramètres (Y.Map `meta`, clé `yaml`, sans délimiteurs) — null si aucun. */
  const [yaml, setYaml] = useState<string | null>(null);
  const [bundle, setBundle] = useState<CollabDoc | null>(null);
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<'quick' | 'faithful'>('quick');
  const [exporting, setExporting] = useState(false);
  const [yamlOpen, setYamlOpen] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  /** Arborescence latérale : bascule mémorisée + rafraîchissement des images
   *  après chaque insertion (upload inclus — l'insertion passe par insertImage). */
  const [treeOpen, toggleTree] = useTreeOpen();
  const [assetsRefresh, setAssetsRefresh] = useState(0);
  const editorViewRef = useRef<EditorView | null>(null);

  // ---- métadonnées --------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    void api
      .getDocument(id, controller.signal)
      .then((loaded) => {
        if (cancelled) return;
        setDoc(loaded);
        setTitle(loaded.title);
      })
      .catch((error) => {
        if (cancelled || controller.signal.aborted) return;
        setLoadError(errorMessage(error));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id]);

  // ---- projets de l'utilisateur (fil d'Ariane + déplacement, D16) ---------
  useEffect(() => {
    if (!user) return undefined;
    const controller = new AbortController();
    void api
      .listProjects(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setProjects(list.items);
      })
      .catch(() => {
        // Non bloquant : le sélecteur de déplacement restera masqué.
      });
    return () => controller.abort();
  }, [user]);

  // ---- bundle Yjs (StrictMode-safe : créé/détruit dans l'effet) ----------
  useEffect(() => {
    const created = createCollabDoc();
    setBundle(created);
    return () => {
      created.destroy();
      setBundle(null);
    };
  }, [id]);

  // ---- provider Hocuspocus -----------------------------------------------
  useEffect(() => {
    if (!bundle || !user) return undefined;
    initLocalUser(bundle.awareness, user.pseudo, pickTabColor());
    const provider = createCollabProvider({
      documentId: id,
      ydoc: bundle.ydoc,
      awareness: bundle.awareness,
    });

    const onStatus = ({ status }: { status: string }): void => {
      if (status === 'connected') {
        setConnection('connected');
        setConnectionError(null);
      } else if (status === 'disconnected') {
        setConnection((previous) => (previous === 'error' ? previous : 'connecting'));
      }
    };
    const onAuthFailed = ({ reason }: { reason?: unknown }): void => {
      setConnection('error');
      const message =
        typeof reason === 'object' && reason !== null && 'code' in reason
          ? (CLOSE_MESSAGES[reason.code as number] ?? `Connexion refusée (${String(reason.code)}).`)
          : 'Connexion refusée.';
      setConnectionError(message);
      if ((reason as { code?: number })?.code === 4401) {
        // Session expirée : retour à l'écran de connexion.
        navigate('/login', { state: { from: `/doc/${id}` } });
      }
    };
    const onClose = ({ event }: { event?: { code?: number } }): void => {
      const code = event?.code;
      if (code && CLOSE_MESSAGES[code]) {
        setConnection('error');
        setConnectionError(CLOSE_MESSAGES[code]);
        if (code === 4401) navigate('/login', { state: { from: `/doc/${id}` } });
      }
    };

    provider.on('status', onStatus);
    provider.on('authenticationFailed', onAuthFailed);
    provider.on('close', onClose);
    // Document NEUF (corps vide ET aucune clé meta) : préremplissage des
    // en-têtes YAML avec les valeurs par défaut effectives du template PDF
    // (`DEFAULT_YAML_FIELDS`). Déclenché après l'application de l'état
    // serveur (SyncStep2) : un document existant (corps ou meta non vides)
    // n'est JAMAIS écrasé ; une tombstone de `clearYaml` (tous les champs
    // vidés par l'utilisateur) empêche le re-semencage.
    const onSynced = (): void => {
      seedDefaultYaml(bundle.ytext, bundle.meta);
    };
    provider.on('synced', onSynced);

    return () => {
      provider.off('status', onStatus);
      provider.off('authenticationFailed', onAuthFailed);
      provider.off('close', onClose);
      provider.off('synced', onSynced);
      provider.destroy();
    };
  }, [bundle, id, user, navigate]);

  // ---- vue du document : corps (Y.Text) + paramètres (Y.Map « meta ») -----
  // Le Y.Text ne porte plus que le CORPS : les paramètres vivent dans la
  // Y.Map `meta` (clé `yaml`). Migration à la volée des documents hérités
  // (bloc `---` en tête + meta vide) : transaction unique, idempotente, et
  // sans doublon si un pair ancien maintient un bloc pendant que la map est
  // déjà remplie (migrateFrontmatter documente le comportement).
  useEffect(() => {
    if (!bundle) return undefined;
    const { ytext, meta } = bundle;
    const unobserveYaml = observeYaml(meta, setYaml);
    const onYtext = (): void => {
      migrateFrontmatter(ytext, meta);
      setBody(ytext.toString());
    };
    ytext.observe(onYtext);
    onYtext();
    return () => {
      ytext.unobserve(onYtext);
      unobserveYaml();
    };
  }, [bundle]);

  // ---- markdown envoyé au rendu : frontmatter COMPOSÉ en tête -------------
  // Le sourceHash/dédup de useRender porte ce markdown composé : un
  // changement de paramètre déclenche bien un re-rendu.
  const renderedMarkdown = useMemo(() => composeMarkdown(yaml, body), [yaml, body]);

  // ---- lecture seule (défensive) ------------------------------------------
  const readOnly = Boolean(doc?.ownerId && user && doc.ownerId !== user.id);

  // ---- projet du document (fil d'Ariane — décision D16) --------------------
  // `null` pour un document hérité non rattaché (project_id NULL) : le fil
  // d'Ariane se réduit alors à « Projets › <document> ».
  const currentProject = doc?.projectId ? projects?.find((project) => project.id === doc.projectId) ?? null : null;

  // ---- adapter de rendu (utilisateur) --------------------------------------
  const renderApi = useMemo<RenderApi>(
    () => ({
      start: (body: RenderRequest, signal?: AbortSignal) => api.startRender(id, body, signal),
      status: (jobId: string, signal?: AbortSignal) => api.renderStatus(id, jobId, signal),
      fetchResult: async (url: string, signal?: AbortSignal) => {
        const response = await fetch(resolveResultUrl(url), { signal, credentials: 'same-origin' });
        if (!response.ok) {
          throw new ApiError(response.status, 'render_result', 'Résultat du rendu illisible.');
        }
        return response.text();
      },
    }),
    [id],
  );

  const render = useRender({
    markdown: renderedMarkdown,
    enabled: Boolean(doc) && connection !== 'error',
    api: renderApi,
  });

  // ---- renommage ------------------------------------------------------------
  const commitTitle = useCallback(async (): Promise<void> => {
    const next = title.trim();
    if (!doc || !next || next === doc.title) {
      if (doc) setTitle(doc.title);
      return;
    }
    setTitleError(null);
    try {
      const updated = await api.updateDocument(doc.id, { title: next });
      setDoc(updated);
    } catch (error) {
      setTitleError(errorMessage(error));
      setTitle(doc.title);
    }
  }, [doc, title]);

  // ---- déplacement vers un autre projet (PATCH projectId — D16) ------------
  const handleMove = useCallback(
    async (projectId: string): Promise<void> => {
      if (!doc || projectId === '' || projectId === doc.projectId) return;
      setMoving(true);
      try {
        const updated = await api.updateDocument(doc.id, { projectId });
        setDoc(updated);
        const target = projects?.find((project) => project.id === projectId);
        push(`Document déplacé vers « ${target?.name ?? 'le projet choisi'} ».`);
      } catch (error) {
        push(errorMessage(error));
      } finally {
        setMoving(false);
      }
    },
    [doc, projects, push],
  );

  // ---- nouveau document dans le MÊME projet (décision D17 : l'étape
  // « Mes documents » ayant disparu, la création vit dans la page document) --
  const [creatingDoc, setCreatingDoc] = useState(false);
  const handleNewDoc = useCallback(async (): Promise<void> => {
    setCreatingDoc(true);
    try {
      const created = await api.createDocument({
        title: 'Sans titre',
        projectId: doc?.projectId ?? undefined,
      });
      navigate(`/doc/${created.id}`);
    } catch (error) {
      push(errorMessage(error));
      setCreatingDoc(false);
    }
  }, [doc, navigate, push]);

  // ---- corbeille (suppression du document ouvert) ----------------------------
  // La vue liste « Mes documents » ayant disparu (D17), la suppression vit
  // dans la page document : après DELETE, la redirection `/projects/:id`
  // ouvre le document le plus récemment modifié restant — ou en crée un si
  // le projet est vidé (logique D17 réutilisée).
  const [deletingDoc, setDeletingDoc] = useState(false);
  const handleDeleteDoc = useCallback(async (): Promise<void> => {
    if (!doc) return;
    if (!window.confirm(`Mettre « ${doc.title} » à la corbeille ?`)) return;
    setDeletingDoc(true);
    try {
      await api.deleteDocument(doc.id);
      navigate(doc.projectId ? `/projects/${doc.projectId}` : '/dashboard');
    } catch (error) {
      push(errorMessage(error));
      setDeletingDoc(false);
    }
  }, [doc, navigate, push]);

  // ---- export PDF ------------------------------------------------------------
  const handleExportPdf = useCallback(async (): Promise<void> => {
    setExporting(true);
    try {
      const response = await fetch(exportPdfPath(id), { credentials: 'same-origin' });
      if (response.status === 409) {
        push('Compilation déjà en cours — réessayez dans un instant.');
        return;
      }
      if (!response.ok) throw new ApiError(response.status, 'export_pdf', 'Export PDF impossible.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${doc?.title ?? 'document'}.pdf`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      push(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }, [id, doc, push]);

  // ---- image (upload + URL) ------------------------------------------------
  const handleEditorReady = useCallback((view: EditorView): void => {
    editorViewRef.current = view;
  }, []);

  const insertImage = useCallback(
    (imageMarkdown: string): void => {
      if (!bundle || readOnly) return;
      // Insertion au curseur via la chaîne Yjs (collaborative, persistante).
      insertMarkdownAtCursor(bundle.ytext, editorViewRef.current, imageMarkdown);
      // Rafraîchit l'arborescence : un téléversement vient d'ajouter un asset.
      setAssetsRefresh((count) => count + 1);
    },
    [bundle, readOnly],
  );

  // ---- en-tête YAML (frontmatter) -------------------------------------------
  const saveYaml = useCallback(
    (fields: FrontmatterFields): void => {
      if (!bundle) return;
      // Sérialisation depuis le YAML interne courant (clés inconnues
      // conservées), puis écriture atomique dans la Y.Map : le texte de
      // l'éditeur n'est jamais touché. Le rendu recompose le bloc.
      // Tous les champs vidés → TOMBSTONE (`clearYaml`) : « tout vidé » se
      // distingue de « jamais de paramètres », le préremplissage par défaut
      // ne reseme pas à la réouverture.
      const serialized = serializeYaml(fields, readYaml(bundle.meta));
      if (serialized === null) clearYaml(bundle.meta);
      else applyYaml(bundle.meta, serialized);
      setYamlOpen(false);
      push('En-tête YAML enregistré.');
    },
    [bundle, push],
  );

  // ---- rendu ------------------------------------------------------------------
  if (loadError) {
    return (
      <main className="nb-page">
        <ErrorNotice message={loadError} />
        <Link to="/dashboard" className="nb-btn" style={{ marginTop: '0.75rem' }}>
          Retour à mes projets
        </Link>
      </main>
    );
  }

  if (!doc) {
    return (
      <main className="nb-page">
        <Spinner label="Chargement du document" />
      </main>
    );
  }

  return (
    <main className="nb-page nb-page--doc">
      <nav className="nb-breadcrumb" aria-label="Fil d'Ariane" data-testid="doc-breadcrumb">
        <Link to="/dashboard">Projets</Link>
        {currentProject ? (
          <>
            <span aria-hidden="true"> › </span>
            <Link to={`/projects/${currentProject.id}`} data-testid="doc-breadcrumb-project">
              {currentProject.name}
            </Link>
          </>
        ) : null}
        <span aria-hidden="true"> › </span>
        <span aria-current="page" data-testid="doc-breadcrumb-title">
          {doc.title}
        </span>
      </nav>

      <div className="nb-row" style={{ marginBottom: '0.5rem' }}>
        <input
          className="nb-doc-title"
          aria-label="Titre du document"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => void commitTitle()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          style={{
            font: 'inherit',
            fontSize: '1.15rem',
            fontWeight: 600,
            border: '1px solid transparent',
            borderRadius: 'var(--nb-radius)',
            padding: '0.2rem 0.4rem',
            background: 'transparent',
            flex: 1,
            minWidth: '200px',
          }}
        />
        {!readOnly && projects !== null && projects.length > 0 ? (
          <select
            id="move-document"
            className="nb-move-select"
            aria-label="Déplacer vers…"
            data-testid="move-document"
            value=""
            disabled={moving}
            onChange={(event) => void handleMove(event.target.value)}
          >
            <option value="">Déplacer vers…</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : null}
        <span className="nb-spacer" />
        <span className="nb-muted" data-testid="connection-status">
          {connection === 'connected' ? 'Connecté' : connection === 'error' ? 'Hors ligne' : 'Connexion…'}
        </span>
        <Button
          small
          aria-expanded={treeOpen}
          aria-controls="tree-sidebar"
          onClick={toggleTree}
          data-testid="toggle-tree"
        >
          Arborescence
        </Button>
        {!readOnly ? (
          <>
            <Button small onClick={() => setYamlOpen(true)} data-testid="open-yaml-panel">
              En-tête YAML
            </Button>
            <Button small onClick={() => setImageOpen(true)} data-testid="open-image-dialog">
              Image
            </Button>
          </>
        ) : null}
        <Button small onClick={() => void handleNewDoc()} disabled={creatingDoc} data-testid="new-document">
          {creatingDoc ? 'Création…' : 'Nouveau document'}
        </Button>
        {!readOnly ? (
          <Button small onClick={() => void handleDeleteDoc()} disabled={deletingDoc} data-testid="delete-document">
            {deletingDoc ? 'Corbeille…' : 'Corbeille'}
          </Button>
        ) : null}
        {doc.projectId ? (
          <Link className="nb-btn" to={`/share/${doc.projectId}`} data-testid="share-project">
            Partager
          </Link>
        ) : null}
        <Button onClick={() => void handleExportPdf()} disabled={exporting}>
          {exporting ? 'Export…' : 'Exporter le PDF'}
        </Button>
      </div>

      <ErrorNotice message={titleError} />
      <ErrorNotice message={connectionError} kind="warn" />
      <ToastStack toasts={toasts} onDismiss={dismiss} />
      {readOnly ? (
        <ErrorNotice message="Lecture seule — ce document ne vous appartient pas." kind="warn" />
      ) : null}

      <div className={`nb-doc-layout${treeOpen ? ' nb-doc-layout--tree' : ''}`}>
        {treeOpen ? (
          <TreeSidebar
            documentId={id}
            showDocuments
            projectId={doc.projectId}
            canInsert={!readOnly}
            onInsert={insertImage}
            refreshToken={assetsRefresh}
            onCopied={(ok) =>
              push(ok ? 'Markdown copié.' : 'Copie impossible — presse-papiers indisponible.')
            }
          />
        ) : null}

        <section className="nb-pane" aria-label="Éditeur Markdown">
          <div className="nb-pane-header">
            <strong>Markdown</strong>
            <span className="nb-spacer" />
            {bundle ? <CollabPresence awareness={bundle.awareness} /> : null}
          </div>
          <div className="nb-pane-body">
            {bundle ? (
              <MarkdownEditor
                ytext={bundle.ytext}
                awareness={bundle.awareness}
                readOnly={readOnly}
                onReady={handleEditorReady}
              />
            ) : (
              <Spinner label="Initialisation" />
            )}
          </div>
        </section>

        <section className="nb-pane" aria-label="Aperçu">
          <div className="nb-pane-header">
            <div className="nb-tabs" role="group" aria-label="Type d'aperçu">
              <button
                type="button"
                className="nb-tab"
                aria-pressed={previewTab === 'quick'}
                onClick={() => setPreviewTab('quick')}
              >
                Aperçu rapide
              </button>
              <button
                type="button"
                className="nb-tab"
                aria-pressed={previewTab === 'faithful'}
                onClick={() => setPreviewTab('faithful')}
              >
                Aperçu fidèle
              </button>
            </div>
          </div>
          {previewTab === 'quick' ? (
            <QuickPreview html={render.quickHtml} phase={render.quickPhase} error={render.quickError} />
          ) : (
            <FaithfulPreview pdfUrl={render.pdfUrl} phase={render.pdfPhase} error={render.pdfError} />
          )}
        </section>
      </div>

      {yamlOpen && bundle ? (
        <YamlHeaderPanel yaml={yaml} onClose={() => setYamlOpen(false)} onSave={saveYaml} />
      ) : null}
      {imageOpen && doc ? (
        <ImageDialog
          documentId={doc.id}
          onClose={() => setImageOpen(false)}
          onInsert={insertImage}
        />
      ) : null}
    </main>
  );
}

/** Compteur de pairs connectés (awareness) — information minimale. */
function CollabPresence({ awareness }: { awareness: Awareness }) {
  const [, forceRender] = useState(0);
  useEffect(() => {
    const onChange = (): void => forceRender((count) => count + 1);
    awareness.on('change', onChange);
    return () => {
      awareness.off('change', onChange);
    };
  }, [awareness]);
  const peers = Math.max(0, awareness.getStates().size - 1);
  return (
    <span className="nb-muted" data-testid="peer-count">
      {peers === 0 ? 'Seul' : `${peers} pair(s)`}
    </span>
  );
}