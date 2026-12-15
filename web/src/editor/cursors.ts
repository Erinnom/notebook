/**
 * Décorations de présence distante — curseurs/pseudos depuis l'awareness
 * (`contracts/websocket-protocol.md` §2).
 *
 * Le plugin intégré de y-codemirror.next (`yRemoteSelections`) dessine les
 * carets colorés à partir des positions RELATIVES Yjs (`state.cursor`,
 * publiées automatiquement par chaque pair). Ce module ajoute par-dessus les
 * ÉTIQUETTES de pseudo persistantes, lues depuis la charge du contrat
 * (`state.user.pseudo` + `state.user.selection`, offsets Yjs), avec repli sur
 * `state.cursor` si le server écrase `user` lors du stamping.
 *
 * Le HTML des étiquettes passe par `textContent` : jamais d'injection.
 */

import { RangeSet, RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

/** Forme tolérante de la charge `user` reçue (le server stamppe pseudo/color). */
interface RemoteUserState {
  pseudo?: unknown;
  color?: unknown;
  selection?: { anchor?: unknown; head?: unknown } | null;
  focus?: unknown;
}

interface RemoteCursorState {
  head?: unknown;
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_COLOR = '#5c6470';

function sanitizePseudo(value: unknown): string {
  if (typeof value !== 'string') return 'Invité';
  const cleaned = value.replace(/\s+/g, ' ').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'Invité';
}

function sanitizeColor(value: unknown): string {
  return typeof value === 'string' && COLOR_PATTERN.test(value) ? value : FALLBACK_COLOR;
}

/** Résout la position d'un pair : offsets du contrat en priorité, repli `cursor`. */
function resolvePosition(
  userState: RemoteUserState | undefined,
  cursorState: RemoteCursorState | undefined,
  ydoc: Y.Doc,
  docLength: number,
): number | null {
  const clamp = (value: number): number => Math.max(0, Math.min(docLength, Math.round(value)));
  const head = userState?.selection?.head;
  if (typeof head === 'number' && Number.isFinite(head)) return clamp(head);
  const relativeHead = cursorState?.head;
  if (relativeHead && typeof relativeHead === 'object') {
    try {
      // La forme au repos est le JSON de position relative (wire format
      // awareness) : reconstruction via l'utilitaire yjs dédié.
      const relative = Y.createRelativePositionFromJSON(relativeHead);
      const absolute = Y.createAbsolutePositionFromRelativePosition(relative, ydoc);
      if (absolute !== null && typeof absolute.index === 'number') return clamp(absolute.index);
    } catch {
      // Position relative invalide (doc détruit / garbage collecté) : pas de decoration.
    }
  }
  return null;
}

/** Widget d'étiquette de pseudo (caret coloré fourni par yRemoteSelections). */
class CursorLabelWidget extends WidgetType {
  constructor(
    private readonly pseudo: string,
    private readonly color: string,
    private readonly idle: boolean,
  ) {
    super();
  }

  override eq(other: CursorLabelWidget): boolean {
    return other.pseudo === this.pseudo && other.color === this.color && other.idle === this.idle;
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = this.idle ? 'nb-cursor nb-cursor--idle' : 'nb-cursor';
    wrap.style.setProperty('--nb-cursor-color', this.color);
    const label = document.createElement('span');
    label.className = 'nb-cursor__label';
    label.textContent = this.pseudo;
    wrap.appendChild(label);
    return wrap;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

interface LabelEntry {
  position: number;
  pseudo: string;
  color: string;
  idle: boolean;
}

function computeLabels(view: EditorView, awareness: Awareness, docLength: number): RangeSet<Decoration> {
  const ydoc = awareness.doc;
  const entries: LabelEntry[] = [];
  awareness.getStates().forEach((state: Record<string, unknown>, clientId: number) => {
    if (clientId === awareness.clientID) return;
    const user = state?.user as RemoteUserState | undefined;
    const cursor = state?.cursor as RemoteCursorState | undefined;
    const position = resolvePosition(user, cursor, ydoc, docLength);
    if (position === null) return;
    entries.push({
      position,
      pseudo: sanitizePseudo(user?.pseudo),
      color: sanitizeColor(user?.color),
      idle: user?.focus === false,
    });
  });
  entries.sort((a, b) => a.position - b.position);
  // RangeSetBuilder : API publique (@codemirror/state) — Range n'a pas de
  // constructeur public, et Range.create est @internal (absent du .d.ts).
  const builder = new RangeSetBuilder<Decoration>();
  for (const entry of entries) {
    builder.add(
      entry.position,
      entry.position,
      Decoration.widget({
        widget: new CursorLabelWidget(entry.pseudo, entry.color, entry.idle),
        side: 1,
      }),
    );
  }
  return builder.finish();
}

/** Extension d'éditor : étiquettes de pseudo pour les pairs connectés. */
export function remoteCursorLabels(_ytext: Y.Text, awareness: Awareness | null): Extension {
  if (!awareness) return [];
  const aw = awareness;
  return [
    ViewPlugin.fromClass(
      class {
        decorations: RangeSet<Decoration>;

        private readonly view: EditorView;
        private readonly onAwarenessChange: () => void;

        constructor(view: EditorView) {
          this.view = view;
          this.decorations = computeLabels(view, aw, view.state.doc.length);
          this.onAwarenessChange = () => {
            this.decorations = computeLabels(this.view, aw, this.view.state.doc.length);
            // Transaction vide : force le CM à relire les décorations.
            this.view.dispatch({});
          };
          aw.on('change', this.onAwarenessChange);
        }

        update(update: ViewUpdate): void {
          if (update.docChanged) {
            this.decorations = computeLabels(this.view, aw, update.state.doc.length);
          }
        }

        destroy(): void {
          aw.off('change', this.onAwarenessChange);
        }
      },
      {
        decorations: (instance: { decorations: RangeSet<Decoration> }) => instance.decorations,
      },
    ),
  ];
}