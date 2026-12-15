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

import { Range, RangeSet, Decoration, WidgetType, ViewPlugin, type ViewUpdate, type EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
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
  anchor?: unknown;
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
      const absolute = Y.createAbsolutePositionFromRelativePosition(relativeHead as Y.RelativePositionSpec, ydoc);
      if (absolute && absolute.type && typeof absolute.index === 'number') return clamp(absolute.index);
    } catch {
      // Position relative invalide (doc détruit) : pas de decoration.
    }
  }
  return null;
}

/** Widget d'étiquette de pseudo (caret coloré fourni par yRemoteSelections). */
class CursorLabelWidget extends WidgetType {
  constructor(
    readonly pseudo: string,
    readonly color: string,
    readonly idle: boolean,
  ) {
    super();
  }

  eq(other: CursorLabelWidget): boolean {
    return other.pseudo === this.pseudo && other.color === this.color && other.idle === this.idle;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = this.idle ? 'nb-cursor nb-cursor--idle' : 'nb-cursor';
    wrap.style.setProperty('--nb-cursor-color', this.color);
    const label = document.createElement('span');
    label.className = 'nb-cursor__label';
    label.textContent = this.pseudo;
    wrap.appendChild(label);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function computeLabels(
  view: EditorView,
  awareness: Awareness,
  docLength: number,
): RangeSet<Decoration> {
  const ydoc = awareness.doc;
  const ranges: Array<Range<Decoration>> = [];
  awareness.getStates().forEach((state: Record<string, unknown>, clientId: number) => {
    if (clientId === awareness.clientID) return;
    const user = state?.user as RemoteUserState | undefined;
    const cursor = state?.cursor as RemoteCursorState | undefined;
    const position = resolvePosition(user, cursor, ydoc, docLength);
    if (position === null) return;
    ranges.push(
      Range.at(
        position,
        Decoration.widget({
          widget: new CursorLabelWidget(
            sanitizePseudo(user?.pseudo),
            sanitizeColor(user?.color),
            user?.focus === false,
          ),
          side: 1,
        }),
      ),
    );
  });
  ranges.sort((a, b) => a.from - b.from);
  return RangeSet.of(ranges, true);
}

class RemoteCursorLabelsPlugin {
  decorations: RangeSet<Decoration>;

  private readonly view: EditorView;
  private readonly awareness: Awareness;
  private readonly onAwarenessChange: () => void;

  constructor(view: EditorView, awareness: Awareness) {
    this.view = view;
    this.awareness = awareness;
    this.decorations = computeLabels(view, awareness, view.state.doc.length);
    this.onAwarenessChange = () => {
      this.decorations = computeLabels(this.view, this.awareness, this.view.state.doc.length);
      this.view.requestRedraw();
    };
    awareness.on('change', this.onAwarenessChange);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) {
      this.decorations = computeLabels(this.view, this.awareness, update.state.doc.length);
    }
  }

  destroy(): void {
    this.awareness.off('change', this.onAwarenessChange);
  }
}

/** Extension d'éditor : étiquettes de pseudo pour les pairs connectés. */
export function remoteCursorLabels(ytext: Y.Text, awareness: Awareness | null): Extension {
  if (!awareness) return [];
  return [
    ViewPlugin.fromClass(
      class extends RemoteCursorLabelsPlugin {
        constructor(view: EditorView) {
          super(view, awareness);
        }
      },
      {
        decorations: (instance) => instance.decorations,
      },
    ),
  ];
}