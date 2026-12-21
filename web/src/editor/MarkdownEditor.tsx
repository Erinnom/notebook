/**
 * Éditeur Markdown collaboratif : CodeMirror 6 + Yjs.
 *
 * Composition (voir REPORT-phase2.md pour la motivation) :
 * - `yCollab(ytext, awareness, { undoManager })` (y-codemirror.next 0.3.6) :
 *   synchronisation Y.Text ↔ document CM, carets distants via positions
 *   relatives (plugin intégré), undo/redo collaboratif (UndoManager sur ytext).
 * - `remoteCursorLabels` (src/editor/cursors.ts) : étiquettes de pseudo
 *   persistantes par-dessus les carets intégrés (charge `user` du contrat).
 * - Présence locale : sélection/focus publiés dans l'awareness (throttle
 *   100 ms), offsets convertis en offsets Yjs (contrat §2).
 * - Lecture seule : `EditorState.readOnly` + `EditorView.editable` (le server
 *   impose le vrai readOnly côté connexion — ici c'est cosmétique + cohérent).
 */

import { basicSetup } from 'codemirror';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { yCollab, ySyncAnnotation, ySyncFacet } from 'y-codemirror.next';
import * as Y from 'yjs';

import { cmPositionToYjsOffset, setLocalPresence } from '../collab/ydoc';
import { markdownExtensions } from './markdown';
import { remoteCursorLabels } from './cursors';
import { spellcheckLinter, type SpellcheckFetch } from './spellcheck';
import { useTheme } from '../theme';

/** Throttle de la publication de présence (pas de spam à chaque frappe). */
const PRESENCE_THROTTLE_MS = 100;

export interface MarkdownEditorProps {
  ytext: Y.Text;
  awareness: Awareness;
  /** Lecture seule (invité role=read, ou document non propriétaire). */
  readOnly?: boolean;
  /** Callback après création de la vue (tests, focus programmatique). */
  onReady?: (view: EditorView) => void;
  /** Callback sur chaque changement de contenu (aperçus). */
  onContentChange?: (markdown: string) => void;
  /** Vérification orthographique (proxy LanguageTool, décision D19).
   *  Absente (ou document en lecture seule) → aucune vérification. */
  spellcheck?: SpellcheckFetch;
}

/**
 * Thème éditeur du thème CLAIR de l'app — « éditeur simple sans mise en page »
 * (brief 2026-12-16, commit ac3c10f) : typographie uniforme, police système
 * sans-serif, coloration MINIMALE via les classes `nb-md-*` (voir
 * editor/markdown.ts — `simpleHighlightStyle` émet ces classes, IDENTIQUES
 * dans les deux thèmes : seules les valeurs de couleurs changent). AUCUNE
 * mise en page : pas de tailles graduées de titres, pas de panneaux de code,
 * pas de filets, pas d'espacements spéciaux. L'ordre des specs suit celui du
 * HighlightStyle : en cas de conflit, la spec la plus BASSE l'emporte
 * (`nb-md-fence` réinitialise le style de code inline à l'intérieur des
 * blocs clôturés).
 */
const lightEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--nb-surface)',
    color: 'var(--nb-text)',
    fontSize: '1rem',
  },
  '.cm-content': {
    fontFamily: 'var(--nb-font)',
    padding: '1.25rem 2rem',
    lineHeight: '1.7',
    caretColor: 'var(--nb-accent)',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--nb-accent) 16%, transparent)',
  },
  '& ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--nb-accent) 16%, transparent)',
  },
  // Ligne active : pas de surlignage (éditeur sobre).
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--nb-surface)',
    borderRight: 'none',
    color: 'var(--nb-text-muted)',
    fontSize: '0.72rem',
    /* Alignement numéros/texte (bug utilisateur 2026-12-21) : le gutter
       porte SA PROPRE hauteur de ligne (celle de sa police réduite), alors
       que le contenu hérite de 1.7 — chaque numéro se retrouvait ~5 px au-
       dessus du centre de sa ligne. On impose ici la MÊME boîte de ligne que
       `.cm-content` (1.7 × 1rem), calculée en absolute pour ne pas dépendre
       de la police réduite du gutter. */
    lineHeight: 'calc(1.7 * 1rem)',
  },
  '&.cm-focused': {
    outline: 'none',
  },

  /* Coloration minimale — coloration, pas mise en page. */
  '.nb-md-heading': {
    fontWeight: '700',
  },
  '.nb-md-strong': {
    fontWeight: '700',
  },
  '.nb-md-emphasis': {
    fontStyle: 'italic',
  },
  '.nb-md-strikethrough': {
    textDecoration: 'line-through',
  },
  '.nb-md-link': {
    color: 'var(--nb-accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    textDecorationThickness: '1px',
  },
  '.nb-md-url': {
    color: 'var(--nb-text-muted)',
  },
  /* Curseur : CodeMirror le dessine avec une bordure (base theme : NOIRE,
     claire seulement sous la classe .cm-dark jamais posée ici) — le
     caretColor ne touche que le curseur natif, masqué par CM6. */
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--nb-accent)',
  },
  /* Code INLINE : teinté (fond doux, texte rouge sombre, mono). */
  '.nb-md-code': {
    fontFamily: 'var(--nb-font-mono)',
    fontSize: '0.88em',
    color: 'var(--nb-danger)',
    backgroundColor: 'color-mix(in srgb, var(--nb-text) 7%, transparent)',
    borderRadius: '4px',
    padding: '0.1em 0.3em',
  },
  /* Code CLOTURÉ : mono neutre, style inline réinitialisé. Le mécanisme est
     la décoration de LIGNE `nb-md-fenced` (ViewPlugin fencedLineDeco de
     editor/markdown.ts) : un reset par descendance `.nb-md-fence` est
     impossible — les décorations CM6 s'aplatissent sur le texte, aucun span
     wrapper n'existe dans le DOM. */
  '.nb-md-fenced .nb-md-code': {
    fontSize: '1em',
    backgroundColor: 'transparent',
    color: 'var(--nb-text)',
    borderRadius: '0',
    padding: '0',
  },
  /* Citations : texte atténué (pas de filet). Listes : seuls les marqueurs
     (- , 1.) sont accentués, pas le texte. */
  '.nb-md-quote': {
    color: 'var(--nb-text-muted)',
  },
  '.nb-md-list-marker': {
    color: 'var(--nb-accent)',
    fontWeight: '600',
  },
  /* Ponctuation de markup et métadonnées : atténuées (lisibilité). */
  '.nb-md-mark': {
    color: 'var(--nb-text-muted)',
  },
  '.nb-md-meta': {
    color: 'var(--nb-text-muted)',
    fontStyle: 'italic',
  },
  '.nb-md-hr': {
    color: 'var(--nb-text-muted)',
  },
});

/**
 * Thème éditeur du thème SOMBRE de l'app — « rendu proche d'un éditeur vim »
 * (brief utilisateur 2026-12-16, commit ff491c5) : fond de terminal sombre,
 * MONOSPACE uniforme (une seule taille pour tout — coloration, pas mise en
 * page), coloration syntaxique dans l'esprit des schémas classiques de
 * vim-markdown (titres bleus gras, emphase italique jaune pâle, code orange,
 * citations vertes comme des commentaires, liens bleus soulignés), curseur
 * bloc, goutter de numéros discret. Aucune mise en page : pas de tailles
 * graduées de titres (un seul gabarit gras), pas de panneaux de code, pas de
 * filets, pas d'espacements spéciaux. Les classes `nb-md-*` sont IDENTIQUES à
 * celles du thème clair (voir editor/markdown.ts) ; seules les valeurs de
 * couleurs changent.
 */
/* Palette via les tokens `--nb-vim-*` de styles.css (refonte design
   2026-12-17 : tokens avant pixels — aucune couleur littérale dans les
   composants). */
const VIM_BG = 'var(--nb-vim-bg)';
const VIM_FG = 'var(--nb-vim-fg)';
const VIM_MUTED = 'var(--nb-vim-muted)';
const VIM_HEADING = 'var(--nb-vim-heading)';
const VIM_EMPH = 'var(--nb-vim-emph)';
const VIM_CODE = 'var(--nb-vim-code)';
const VIM_LINK = 'var(--nb-vim-link)';
const VIM_COMMENT = 'var(--nb-vim-comment)';

const darkEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: VIM_BG,
    color: VIM_FG,
    fontSize: '1rem',
  },
  '.cm-content': {
    fontFamily: 'var(--nb-font-mono)',
    padding: '1rem 1.25rem',
    lineHeight: '1.55',
    caretColor: VIM_FG,
  },
  /* Curseur : CodeMirror le dessine avec une bordure NOIRE (base theme — la
     variante claire exige la classe .cm-dark, jamais posée ici) : sans cette
     règle le curseur est INVISIBLE sur le fond sombre. */
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: VIM_FG,
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-selectionBackground': {
    backgroundColor: 'var(--nb-vim-selection)',
  },
  '& ::selection': {
    backgroundColor: 'var(--nb-vim-selection)',
  },
  // Ligne active : pas de surlignage (vim ne le fait pas).
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
  },
  '.cm-gutters': {
    backgroundColor: VIM_BG,
    borderRight: '1px solid var(--nb-vim-gutter-border)',
    color: VIM_MUTED,
    fontSize: '0.75rem',
    /* Idem thème clair : la boîte de ligne du gutter doit valoir celle du
       contenu (1.55 × 1rem) pour que les numéros restent centrés sur leur
       ligne (bug utilisateur 2026-12-21). */
    lineHeight: 'calc(1.55 * 1rem)',
  },
  '&.cm-focused': {
    outline: 'none',
  },

  /* Coloration vim-like — coloration, pas mise en page. */
  '.nb-md-heading': {
    color: VIM_HEADING,
    fontWeight: '700',
  },
  '.nb-md-strong': {
    color: 'var(--nb-vim-strong)',
    fontWeight: '700',
  },
  '.nb-md-emphasis': {
    color: VIM_EMPH,
    fontStyle: 'italic',
  },
  '.nb-md-strikethrough': {
    color: VIM_MUTED,
    textDecoration: 'line-through',
  },
  '.nb-md-link': {
    color: VIM_LINK,
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    textDecorationThickness: '1px',
  },
  '.nb-md-url': {
    color: VIM_MUTED,
  },
  /* Code INLINE : teinté comme dans le thème clair (fond doux clair sur
     terminal sombre) — MÊME affichage structurel que le clair (brief
     utilisateur 2026-12-17 : le code doit s'afficher de la même façon dans
     les deux thèmes, seules les couleurs adaptent). */
  '.nb-md-code': {
    fontFamily: 'var(--nb-font-mono)',
    fontSize: '0.88em',
    color: VIM_CODE,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: '4px',
    padding: '0.1em 0.3em',
  },
  /* Code CLOTURÉ : mono neutre, même mécanisme que le thème clair —
     décoration de ligne `nb-md-fenced` (fencedLineDeco). */
  '.nb-md-fenced .nb-md-code': {
    fontSize: '1em',
    backgroundColor: 'transparent',
    color: VIM_FG,
    borderRadius: '0',
    padding: '0',
  },
  /* Citations : vert « commentaire », comme vim. Listes : seuls les
     marqueurs (- , 1.) sont colorés, pas le texte. */
  '.nb-md-quote': {
    color: VIM_COMMENT,
    fontStyle: 'italic',
  },
  '.nb-md-list-marker': {
    color: VIM_HEADING,
    fontWeight: '600',
  },
  /* Ponctuation de markup et métadonnées : atténuées (lisibilité). */
  '.nb-md-mark': {
    color: VIM_MUTED,
  },
  '.nb-md-meta': {
    color: VIM_COMMENT,
    fontStyle: 'italic',
  },
  '.nb-md-hr': {
    color: VIM_MUTED,
  },
});

export function MarkdownEditor({
  ytext,
  awareness,
  readOnly = false,
  onReady,
  onContentChange,
  spellcheck,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // Le thème éditeur suit le thème de l'app (store module-level, voir
  // src/theme.ts) : clair → « éditeur simple » sobre, sombre → « vim ».
  const { theme } = useTheme();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    let view: EditorView | null = null;
    let lastPresence = 0;
    let pendingPresence: ReturnType<typeof setTimeout> | null = null;

    const publishPresence = (): void => {
      if (!view) return;
      const now = Date.now();
      const apply = (): void => {
        if (!view) return;
        lastPresence = Date.now();
        pendingPresence = null;
        const range = view.state.selection.main;
        if (!range) {
          setLocalPresence(awareness, null, view.hasFocus);
          return;
        }
        const anchor = cmPositionToYjsOffset(ytext, ytext.doc, range.anchor);
        const head = cmPositionToYjsOffset(ytext, ytext.doc, range.head);
        setLocalPresence(awareness, { anchor, head }, view.hasFocus);
      };
      if (now - lastPresence >= PRESENCE_THROTTLE_MS) {
        apply();
      } else if (!pendingPresence) {
        pendingPresence = setTimeout(apply, PRESENCE_THROTTLE_MS - (now - lastPresence));
      }
    };

    // UndoManager explicite (undo collaboratif : les edits locaux sont
    // undo-able, les edits distants ne polluent pas la pile) — détruit au
    // démontage.
    const undoManager = new Y.UndoManager(ytext);

    const extensions: Extension[] = [
      basicSetup,
      markdownExtensions(),
      EditorView.lineWrapping,
      yCollab(ytext, awareness, { undoManager }),
      remoteCursorLabels(ytext, awareness),
      theme === 'dark' ? darkEditorTheme : lightEditorTheme,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.focusChanged || update.docChanged) {
          publishPresence();
        }
        if (update.docChanged && onContentChange) {
          onContentChange(update.state.doc.toString());
        }
      }),
      EditorView.domEventHandlers({
        focus: () => false,
        blur: () => {
          publishPresence();
          return false;
        },
      }),
    ];

    // Orthographe (décision D19) : vérification différée via le proxy
    // LanguageTool du server. Jamais en lecture seule, jamais sans
    // adaptateur fourni — l'absence d'adaptateur = pas de squiggles.
    if (spellcheck && !readOnly) {
      extensions.push(spellcheckLinter(spellcheck));
    }

    view = new EditorView({
      state: EditorState.create({ extensions }),
      parent: host,
    });
    // y-codemirror ne réinjecte JAMAIS le contenu de ytext dans une vue
    // fraîchement créée : il n'applique que les changements SUIVANTS (l'
    // observeur Y.Text ne se déclenche que sur de nouveaux events). Sans
    // ceci, la recréation de la vue (changement de thème, readOnly) afficherait
    // un éditeur vide alors que ytext est plein. On réaligne donc le doc sur
    // ytext avec l'annotation de sync — la boucle de renvoi vers ytext est
    // coupée (ySync.update ignore les transactions annotées du même conf), et
    // aucun risque de doublon : la sync réseau n'arrive jamais dans ce tick.
    const ySyncConf = view.state.facet(ySyncFacet);
    const yTextContent = ytext.toString();
    if (yTextContent !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: yTextContent },
        annotations: [ySyncAnnotation.of(ySyncConf)],
      });
    }
    // Présence initiale : focus faux tant que l'utilisateur n'a pas interagi.
    setLocalPresence(awareness, null, false);
    view.dom.addEventListener('focusin', publishPresence);
    onReady?.(view);

    return () => {
      view?.dom.removeEventListener('focusin', publishPresence);
      if (pendingPresence) clearTimeout(pendingPresence);
      undoManager.destroy();
      view?.destroy();
      view = null;
    };
    // La vue est recréée si readOnly change (EditorState.readOnly figé à la
    // création) ET si le thème de l'app change (le thème éditeur est figé à
    // la création de la vue). ytext/awareness sont stables par document
    // (gérés par l'appelant) ; onReady/onContentChange/spellcheck doivent
    // être stables (useCallback).
  }, [readOnly, theme, ytext, awareness, onReady, onContentChange, spellcheck]);

  return (
    <div
      ref={hostRef}
      className="nb-editor-host"
      data-readonly={readOnly ? 'true' : 'false'}
      data-editor-theme={theme}
    />
  );
}