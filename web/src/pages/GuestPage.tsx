/**
 * Page invité (`/s/:token`) — accès par lien de partage, sans compte.
 *
 * Décision D17 : le partage porte le PROJET — la résolution liste TOUS ses
 * documents ; l'invité bascule de document sans re-authentification (même
 * jeton, nouveau provider).
 *
 * Flux (contrats openapi + websocket-protocol) :
 * 1. `GET /api/s/{token}` (public) → {projectId, projectName, role,
 *    documents[]} — 404/410 gérés ;
 * 2. pseudo invité : query param `?pseudo=` sinon petit formulaire de join
 *    (le server nettoie et stamppe le pseudo — contrat §2/§3) ;
 * 3. connexion WS avec `token` (message d'auth du provider) ET `?token=&pseudo=`
 *    (requestParameters lus par onAuthenticate) — le document ouvert est le
 *    premier de la liste (le plus récemment modifié) ;
 * 4. role=read → éditeur en lecture seule + bandeau (le server impose le vrai
 *    readOnly ; ici c'est cohérent) ;
 * 5. rendus via `/api/s/{token}/render*` avec le `documentId` du document
 *    ouvert (le jeton dans le chemin = la preuve, aucun cookie ni CSRF).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router';
import type { EditorView } from '@codemirror/view';

import { api } from '../api';
import { ApiError, errorMessage } from '../api/client';
import type { RenderRequest, ShareResolution } from '../api/types';
import { createCollabProvider } from '../collab/provider';
import { createCollabDoc, initLocalUser, pickTabColor, type CollabDoc } from '../collab/ydoc';
import { resolveResultUrl } from '../config';
import { MarkdownEditor } from '../editor/MarkdownEditor';
import type { SpellcheckFetch } from '../editor/spellcheck';
import { insertMarkdownAtCursor } from '../editor/images';
import { applyYaml, clearYaml, composeMarkdown, migrateFrontmatter, observeYaml, parseFieldsFromYaml, readYaml, seedDefaultYaml, serializeYaml, type FrontmatterFields } from '../frontmatter';
import { FaithfulPreview } from '../preview/FaithfulPreview';
import { QuickPreview } from '../preview/QuickPreview';
import { useRender, type RenderApi } from '../preview/useRender';
import { Button, ErrorNotice, Field, Spinner } from '../components/ui';
import { ImageDialog } from '../components/ImageDialog';
import { ThemeToggle } from '../components/ThemeToggle';
import { TreeSidebar, TREE_POLL_MS, useTreeOpen } from '../components/TreeSidebar';
import { VersionStamp } from '../components/VersionStamp';
import { YamlHeaderPanel } from '../components/YamlHeaderPanel';
import { useToasts, ToastStack } from '../components/Toast';

export function GuestPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [searchParams] = useSearchParams();
  const { toasts, push, dismiss } = useToasts();

  const pseudoFromQuery = searchParams.get('pseudo') ?? '';
  const [pseudo, setPseudo] = useState(pseudoFromQuery.slice(0, 64));
  const [joined, setJoined] = useState(Boolean(pseudoFromQuery.trim()));

  const [resolution, setResolution] = useState<ShareResolution | null>(null);
  /** Document ouvert (décision D17) : le PLUS RÉCEMMENT modifié du projet par
   *  défaut ; la bascule se fait depuis l'arborescence, même jeton. */
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<CollabDoc | null>(null);
  /** Corps du document (Y.Text) — SANS frontmatter (paramètres dans la Y.Map). */
  const [body, setBody] = useState('');
  /** Paramètres (Y.Map `meta`, clé `yaml`, sans délimiteurs) — null si aucun. */
  const [yaml, setYaml] = useState<string | null>(null);
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [previewTab, setPreviewTab] = useState<'quick' | 'faithful'>('quick');
  const [yamlOpen, setYamlOpen] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  /** Arborescence latérale (section Images uniquement pour l'invité) :
   *  bascule mémorisée + rafraîchissement des images après une insertion. */
  const [treeOpen, toggleTree] = useTreeOpen();
  const [assetsRefresh, setAssetsRefresh] = useState(0);
  const editorViewRef = useRef<EditorView | null>(null);

  // ---- résolution du lien (public) ----------------------------------------
  // Re-périodique (TREE_POLL_MS, même motif que l'arborescence) : les
  // documents créés par les membres du projet partagé atteignent l'invité
  // sans rechargement (bug 2026-12-24 — « ne s'actualise pas pour tout le
  // monde »). Le document OUVERT n'est jamais réinitialisé par un poll :
  // il n'est choisi qu'à la PREMIÈRE résolution, puis conservé s'il existe
  // toujours dans la liste (sinon on retombe sur le plus récent).
  useEffect(() => {
    const controller = new AbortController();
    const fetchResolution = (first: boolean): void => {
      void api
        .resolveShare(token, controller.signal)
        .then((resolved) => {
          // Pas de nouvelle référence si rien n'a changé : `resolution` est
          // une dépendance de l'effet provider (WS) — un objet neuf à chaque
          // poll le détruirait et le recréerait toutes les TREE_POLL_MS.
          setResolution((previous) =>
            previous !== null &&
            previous.projectId === resolved.projectId &&
            previous.projectName === resolved.projectName &&
            previous.role === resolved.role &&
            JSON.stringify(previous.documents) === JSON.stringify(resolved.documents)
              ? previous
              : resolved,
          );
          if (first) {
            // Le premier élément est le document le plus récemment modifié
            // (tri `updated_at DESC` côté server).
            setActiveDocId(resolved.documents[0]?.id ?? null);
          } else {
            setActiveDocId((previous) =>
              previous !== null && resolved.documents.some((document) => document.id === previous)
                ? previous
                : (resolved.documents[0]?.id ?? null),
            );
          }
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          // Erreur au premier chargement : écran d'erreur ; sur un poll,
          // on garde la dernière résolution connue (pas d'écran d'erreur
          // éphémère).
          if (first) setResolveError(errorMessage(error));
        });
    };
    fetchResolution(true);
    const timer = window.setInterval(() => {
      if (!document.hidden) fetchResolution(false);
    }, TREE_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [token]);

  // ---- bundle Yjs (StrictMode-safe) ----------------------------------------
  // Recréé à CHAQUE bascule de document (D17) : le contenu voyage dans le
  // ydoc du document ouvert.
  useEffect(() => {
    const created = createCollabDoc();
    setBundle(created);
    return () => {
      created.destroy();
      setBundle(null);
    };
  }, [token, activeDocId]);

  // ---- provider avec jeton de partage ---------------------------------------
  useEffect(() => {
    if (!bundle || !resolution || !joined || !activeDocId) return undefined;
    initLocalUser(bundle.awareness, pseudo || 'Invité', pickTabColor());
    const provider = createCollabProvider({
      documentId: activeDocId,
      ydoc: bundle.ydoc,
      awareness: bundle.awareness,
      token,
      pseudo: pseudo || undefined,
    });

    const onStatus = ({ status }: { status: string }): void => {
      if (status === 'connected') setConnection('connected');
      else if (status === 'disconnected') setConnection('connecting');
    };
    const onAuthFailed = (): void => {
      setConnection('error');
      push('Connexion refusée — le lien a peut-être expiré ou été révoqué.');
    };

    provider.on('status', onStatus);
    provider.on('authenticationFailed', onAuthFailed);
    // Document vide (corps ET meta vides, ex. document fraîchement créé que
    // l'invité ouvre le premier) : préremplissage des en-têtes YAML avec les
    // valeurs par défaut du template PDF. Un document existant n'est jamais
    // écrasé ; une tombstone `clearYaml` empêche le re-semencage.
    const onSynced = (): void => {
      seedDefaultYaml(bundle.ytext, bundle.meta);
    };
    provider.on('synced', onSynced);

    return () => {
      provider.off('status', onStatus);
      provider.off('authenticationFailed', onAuthFailed);
      provider.off('synced', onSynced);
      provider.destroy();
    };
  }, [bundle, resolution, joined, activeDocId, pseudo, token, push]);

  // ---- vue du document : corps (Y.Text) + paramètres (Y.Map « meta ») ------
  // Même contrat que DocPage : le Y.Text ne porte plus que le CORPS, les
  // paramètres vivent dans la Y.Map `meta` (clé `yaml`). Migration à la
  // volée des documents hérités (bloc `---` en tête + meta vide), sans
  // doublon si un pair ancien maintient un bloc (migrateFrontmatter).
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

  // ---- adapter de rendu (invité) ----------------------------------------------
  // `documentId` : le document ouvert doit appartenir au projet partagé
  // (décision D17) — le server valide et répond 403 sinon.
  const renderApi = useMemo<RenderApi>(
    () => ({
      start: (body: RenderRequest, signal?: AbortSignal) =>
        api.guestStartRender(token, { ...body, documentId: activeDocId ?? undefined }, signal),
      status: (jobId: string, signal?: AbortSignal) => api.guestRenderStatus(token, jobId, signal),
      fetchResult: async (url: string, signal?: AbortSignal) => {
        // Le jeton est dans le chemin : aucun cookie requis.
        const response = await fetch(resolveResultUrl(url), { signal, credentials: 'omit' });
        if (!response.ok) throw new ApiError(response.status, 'render_result', 'Résultat du rendu illisible.');
        return response.text();
      },
    }),
    [token, activeDocId],
  );

  const render = useRender({
    markdown: renderedMarkdown,
    enabled: Boolean(resolution) && connection !== 'error' && joined,
    pseudo: pseudo || undefined,
    api: renderApi,
  });

  // ---- passage rapide → fidèle : le PDF se charge TOUT SEUL (exigence
  // utilisateur 2026-12-24, idem DocPage). Le bouton « Relancer le rendu
  // PDF » reste le déclencheur de rafraîchissement ; un échec ne boucle pas.
  const faithfulAutoLoaded = useRef(false);
  useEffect(() => {
    if (previewTab !== 'faithful') {
      faithfulAutoLoaded.current = false;
      return;
    }
    if (faithfulAutoLoaded.current) return;
    if (render.pdfUrl || render.pdfPhase === 'pending') {
      faithfulAutoLoaded.current = true;
      return;
    }
    faithfulAutoLoaded.current = true;
    render.renderFaithful();
  }, [previewTab, render.pdfUrl, render.pdfPhase, render.renderFaithful]);

  // ---- orthographe (LanguageTool, décision D19) ----------------------------
  // Langue : champ YAML `lang` du document (défaut « fr ») ; référence stable
  // pour que l'adaptateur mémorisé [] ne force pas la recréation de la vue CM.
  const spellcheckLangRef = useRef('fr');
  useEffect(() => {
    const lang = parseFieldsFromYaml(yaml).lang?.trim();
    spellcheckLangRef.current = lang || 'fr';
  }, [yaml]);

  const spellcheckFetch = useCallback<SpellcheckFetch>(
    (text) => api.guestSpellcheck(token, text, spellcheckLangRef.current),
    [token],
  );

  const handleJoin = (event: FormEvent): void => {
    event.preventDefault();
    const cleaned = pseudo.replace(/\s+/g, ' ').trim().slice(0, 64);
    if (!cleaned) return;
    setPseudo(cleaned);
    setJoined(true);
  };

  // ---- image / en-tête YAML (invité en écriture) -----------------------------
  const handleEditorReady = useCallback((view: EditorView): void => {
    editorViewRef.current = view;
  }, []);

  // ---- double-clic sur l'aperçu → curseur dans la source (décision D20) ---
  // Idem DocPage : le mapping vit dans `preview/source-map.ts`.
  const handleGotoSource = useCallback((offset: number): void => {
    const view = editorViewRef.current;
    if (!view) return;
    const pos = Math.max(0, Math.min(offset, view.state.doc.length));
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  }, []);

  const insertImage = useCallback(
    (imageMarkdown: string): void => {
      if (!bundle) return;
      insertMarkdownAtCursor(bundle.ytext, editorViewRef.current, imageMarkdown);
      // Rafraîchit l'arborescence : un téléversement vient d'ajouter un asset.
      setAssetsRefresh((count) => count + 1);
    },
    [bundle],
  );

  const saveYaml = useCallback(
    (fields: FrontmatterFields): void => {
      if (!bundle) return;
      // Sérialisation depuis le YAML interne courant (clés inconnues
      // conservées), puis écriture atomique dans la Y.Map : le texte de
      // l'éditeur n'est jamais touché. Le rendu recompose le bloc.
      // Tous les champs vidés → TOMBSTONE (`clearYaml`) : le préremplissage
      // par défaut ne reseme pas à la réouverture.
      const serialized = serializeYaml(fields, readYaml(bundle.meta));
      if (serialized === null) clearYaml(bundle.meta);
      else applyYaml(bundle.meta, serialized);
      setYamlOpen(false);
      push('En-tête YAML enregistré.', 'success');
    },
    [bundle, push],
  );

  // ---- écrans d'état -----------------------------------------------------------
  if (resolveError) {
    return (
      <main className="nb-page nb-page--narrow">
        <ErrorNotice message={resolveError} />
        <p className="nb-muted">Demandez au propriétaire du projet un nouveau lien.</p>
      </main>
    );
  }

  if (!resolution) {
    return (
      <main className="nb-page">
        <Spinner label="Vérification du lien" />
      </main>
    );
  }

  const readOnly = resolution.role === 'read';
  /** Document ouvert (titre) — pour le bandeau et l'ImageDialog. */
  const activeDoc = resolution.documents.find((document) => document.id === activeDocId) ?? null;

  if (!joined) {
    return (
      <main className="nb-page nb-page--narrow">
        <h1>{resolution.projectName}</h1>
        <form onSubmit={handleJoin} className="nb-card" noValidate>
          <p className="nb-muted">
            Vous accédez à ce projet en {readOnly ? 'lecture seule' : 'lecture et écriture'} — tous ses
            documents ({resolution.documents.length}). Choisissez un pseudo pour être identifié aux
            autres participants.
          </p>
          <Field label="Pseudo" htmlFor="guest-pseudo">
            <input
              id="guest-pseudo"
              type="text"
              autoFocus
              required
              minLength={1}
              maxLength={64}
              value={pseudo}
              onChange={(event) => setPseudo(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary">
            Rejoindre
          </Button>
        </form>
      </main>
    );
  }

  return (
    <div className="nb-app">
      <div className="nb-guest-banner" role="status">
        <strong data-testid="guest-project-name">{resolution.projectName}</strong>
        <span data-testid="guest-document-name">{activeDoc?.title ?? '…'}</span>
        <span>
          {readOnly ? 'Lecture seule' : 'Lecture + écriture'} · invité : {pseudo || 'Invité'}
        </span>
        <span className="nb-spacer" style={{ flex: 1 }} />
        {/* Bascule thème : le bandeau invité est une coque à part (pas
            d'AppShell) — la bascule est donc dupliquée ici. */}
        <ThemeToggle />
        <Button
          small
          className="nb-btn--ghost"
          aria-expanded={treeOpen}
          aria-controls="tree-sidebar"
          onClick={toggleTree}
          data-testid="toggle-tree"
        >
          Arborescence
        </Button>
        {!readOnly ? (
          <>
            <Button small className="nb-btn--ghost" onClick={() => setYamlOpen(true)} data-testid="open-yaml-panel">
              En-tête YAML
            </Button>
            <Button small className="nb-btn--ghost" onClick={() => setImageOpen(true)} data-testid="open-image-dialog">
              Image
            </Button>
          </>
        ) : null}
        <span className="nb-muted" data-testid="connection-status">
          {connection === 'connected' ? 'Connecté' : connection === 'error' ? 'Hors ligne' : 'Connexion…'}
        </span>
        {/* Version + dépôt GitHub : même tampon discret que la topbar
            (le bandeau invité est une coque à part, hors AppShell). */}
        <VersionStamp />
      </div>
      <div className="nb-app-content">
        {/* Page document : même coque que DocPage — la zone remplit l'espace
            sous le bandeau et les blocs scrollent en interne (la page, elle,
            ne scrolle pas). */}
        <main className="nb-page nb-page--doc">
          <ToastStack toasts={toasts} onDismiss={dismiss} />
          <div className={`nb-doc-layout${treeOpen ? ' nb-doc-layout--tree' : ''}`}>
            {treeOpen ? (
              <TreeSidebar
                documentId={activeDocId ?? ''}
                showDocuments
                externalDocuments={resolution.documents}
                onSelectDocument={setActiveDocId}
                shareToken={token}
                canInsert={!readOnly}
                onInsert={insertImage}
                refreshToken={assetsRefresh}
                onNotify={(message, kind) => push(message, kind)}
                onCopied={(ok) =>
                  push(
                    ok ? 'Markdown copié.' : 'Copie impossible — presse-papiers indisponible.',
                    ok ? 'success' : 'error',
                  )
                }
              />
            ) : null}

            <section className="nb-pane" aria-label="Éditeur Markdown">
              <div className="nb-pane-header">
                <strong>Markdown</strong>
              </div>
              <div className="nb-pane-body">
                {bundle ? (
                  <MarkdownEditor
                    ytext={bundle.ytext}
                    awareness={bundle.awareness}
                    readOnly={readOnly}
                    onReady={handleEditorReady}
                    spellcheck={readOnly ? undefined : spellcheckFetch}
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
                {/* Le PDF se charge automatiquement au passage sur l'onglet
                    fidèle (exigence 2026-12-24, idem DocPage) ; ce bouton ne
                    sert qu'à rafraîchir. */}
                {previewTab === 'faithful' ? (
                  <div className="nb-row" style={{ alignItems: 'center', gap: '0.5rem' }}>
                    {render.pdfStale ? (
                      <span className="nb-muted" data-testid="pdf-stale-hint">
                        contenu modifié depuis le dernier rendu
                      </span>
                    ) : null}
                    <Button
                      small
                      onClick={render.renderFaithful}
                      disabled={render.pdfPhase === 'pending'}
                      data-testid="pdf-reload"
                    >
                      Relancer le rendu PDF
                    </Button>
                  </div>
                ) : null}
              </div>
              {previewTab === 'quick' ? (
                <QuickPreview
                  html={render.quickHtml}
                  phase={render.quickPhase}
                  error={render.quickError}
                  source={body}
                  onGotoSource={handleGotoSource}
                />
              ) : (
                <FaithfulPreview
                  pdfUrl={render.pdfUrl}
                  phase={render.pdfPhase}
                  error={render.pdfError}
                  source={body}
                  onGotoSource={handleGotoSource}
                />
              )}
            </section>
          </div>

          {yamlOpen && bundle ? (
            <YamlHeaderPanel yaml={yaml} onClose={() => setYamlOpen(false)} onSave={saveYaml} />
          ) : null}
          {imageOpen && activeDocId ? (
            <ImageDialog
              documentId={activeDocId}
              shareToken={token}
              onClose={() => setImageOpen(false)}
              onInsert={insertImage}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}