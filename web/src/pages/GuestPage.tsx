/**
 * Page invité (`/s/:token`) — accès par lien de partage, sans compte.
 *
 * Flux (contrats openapi + websocket-protocol) :
 * 1. `GET /api/s/{token}` (public) → {documentId, title, role} — 404/410 gérés ;
 * 2. pseudo invité : query param `?pseudo=` sinon petit formulaire de join
 *    (le server nettoie et stamppe le pseudo — contrat §2/§3) ;
 * 3. connexion WS avec `token` (message d'auth du provider) ET `?token=&pseudo=`
 *    (requestParameters lus par onAuthenticate) ;
 * 4. role=read → éditeur en lecture seule + bandeau (le server impose le vrai
 *    readOnly ; ici c'est cohérent) ;
 * 5. rendus via `/api/s/{token}/render*` (le jeton dans le chemin = la preuve,
 *    aucun cookie ni CSRF requis).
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
import { insertMarkdownAtCursor } from '../editor/images';
import { applyFrontmatter, serializeFrontmatter, type FrontmatterFields } from '../frontmatter';
import { FaithfulPreview } from '../preview/FaithfulPreview';
import { QuickPreview } from '../preview/QuickPreview';
import { useRender, type RenderApi } from '../preview/useRender';
import { Button, ErrorNotice, Field, Spinner } from '../components/ui';
import { ImageDialog } from '../components/ImageDialog';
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
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<CollabDoc | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [previewTab, setPreviewTab] = useState<'quick' | 'faithful'>('quick');
  const [yamlOpen, setYamlOpen] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const editorViewRef = useRef<EditorView | null>(null);

  // ---- résolution du lien (public) ----------------------------------------
  useEffect(() => {
    const controller = new AbortController();
    void api
      .resolveShare(token, controller.signal)
      .then((resolved) => setResolution(resolved))
      .catch((error) => {
        if (controller.signal.aborted) return;
        setResolveError(errorMessage(error));
      });
    return () => controller.abort();
  }, [token]);

  // ---- bundle Yjs (StrictMode-safe) ----------------------------------------
  useEffect(() => {
    const created = createCollabDoc();
    setBundle(created);
    return () => {
      created.destroy();
      setBundle(null);
    };
  }, [token]);

  // ---- provider avec jeton de partage ---------------------------------------
  useEffect(() => {
    if (!bundle || !resolution || !joined) return undefined;
    initLocalUser(bundle.awareness, pseudo || 'Invité', pickTabColor());
    const provider = createCollabProvider({
      documentId: resolution.documentId,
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

    return () => {
      provider.off('status', onStatus);
      provider.off('authenticationFailed', onAuthFailed);
      provider.destroy();
    };
  }, [bundle, resolution, joined, pseudo, token, push]);

  // ---- markdown = vue du Y.Text ----------------------------------------------
  useEffect(() => {
    if (!bundle) return undefined;
    const ytext = bundle.ytext;
    const observer = (): void => setMarkdown(ytext.toString());
    ytext.observe(observer);
    setMarkdown(ytext.toString());
    return () => {
      ytext.unobserve(observer);
    };
  }, [bundle]);

  // ---- adapter de rendu (invité) ----------------------------------------------
  const renderApi = useMemo<RenderApi>(
    () => ({
      start: (body: RenderRequest, signal?: AbortSignal) => api.guestStartRender(token, body, signal),
      status: (jobId: string, signal?: AbortSignal) => api.guestRenderStatus(token, jobId, signal),
      fetchResult: async (url: string, signal?: AbortSignal) => {
        // Le jeton est dans le chemin : aucun cookie requis.
        const response = await fetch(resolveResultUrl(url), { signal, credentials: 'omit' });
        if (!response.ok) throw new ApiError(response.status, 'render_result', 'Résultat du rendu illisible.');
        return response.text();
      },
    }),
    [token],
  );

  const render = useRender({
    markdown,
    enabled: Boolean(resolution) && connection !== 'error' && joined,
    pseudo: pseudo || undefined,
    api: renderApi,
  });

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

  const insertImage = useCallback(
    (imageMarkdown: string): void => {
      if (!bundle) return;
      insertMarkdownAtCursor(bundle.ytext, editorViewRef.current, imageMarkdown);
    },
    [bundle],
  );

  const saveYaml = useCallback(
    (fields: FrontmatterFields): void => {
      if (!bundle) return;
      const block = serializeFrontmatter(fields, bundle.ytext.toString());
      applyFrontmatter(bundle.ytext, block);
      setYamlOpen(false);
      push('En-tête YAML enregistré.');
    },
    [bundle, push],
  );

  // ---- écrans d'état -----------------------------------------------------------
  if (resolveError) {
    return (
      <main className="nb-page nb-page--narrow">
        <ErrorNotice message={resolveError} />
        <p className="nb-muted">Demandez au propriétaire du document un nouveau lien.</p>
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

  if (!joined) {
    return (
      <main className="nb-page nb-page--narrow">
        <h1>{resolution.title}</h1>
        <form onSubmit={handleJoin} className="nb-card" noValidate>
          <p className="nb-muted">
            Vous accédez à ce document en {readOnly ? 'lecture seule' : 'lecture et écriture'}. Choisissez un
            pseudo pour être identifié aux autres participants.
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
        <strong>{resolution.title}</strong>
        <span>
          {readOnly ? 'Lecture seule' : 'Lecture + écriture'} · invité : {pseudo || 'Invité'}
        </span>
        <span className="nb-spacer" style={{ flex: 1 }} />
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
        <span className="nb-muted" data-testid="connection-status">
          {connection === 'connected' ? 'Connecté' : connection === 'error' ? 'Hors ligne' : 'Connexion…'}
        </span>
      </div>
      <main className="nb-page" style={{ maxWidth: '1280px' }}>
        <ToastStack toasts={toasts} onDismiss={dismiss} />
        <div className="nb-doc-layout">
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
          <YamlHeaderPanel markdown={markdown} onClose={() => setYamlOpen(false)} onSave={saveYaml} />
        ) : null}
        {imageOpen && resolution ? (
          <ImageDialog
            documentId={resolution.documentId}
            shareToken={token}
            onClose={() => setImageOpen(false)}
            onInsert={insertImage}
          />
        ) : null}
      </main>
    </div>
  );
}