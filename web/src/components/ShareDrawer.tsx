/**
 * Drawer « Partager » — volet latéral de la page document, MÊME pattern que le
 * panneau « En-tête YAML » (overlay fixed + `.nb-drawer`, aucun reflow du
 * layout verrouillé sur le viewport). Exigence utilisateur 2026-12-24 :
 * « Ouvrir le partage dans un volet comme pour l'entête yaml et non pas
 * charger une page entière ».
 *
 * Le corps est `SharePanel` (ex-ShareManagePage) — source de vérité unique
 * avec la page /share/:id (lien profond conservé).
 */

import { SharePanel } from '../pages/ShareManagePage';
import { Button } from './ui';

export interface ShareDrawerProps {
  projectId: string;
  onClose: () => void;
}

export function ShareDrawer({ projectId, onClose }: ShareDrawerProps) {
  return (
    <>
      <div className="nb-overlay" onClick={onClose} data-testid="share-overlay" aria-hidden="true" />
      <aside
        className="nb-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Partage du projet"
        data-testid="share-panel"
      >
        <div className="nb-drawer-header">
          <strong>Partage du projet</strong>
          <span className="nb-spacer" />
          <Button small onClick={onClose} aria-label="Fermer le panneau">
            Fermer
          </Button>
        </div>

        <div className="nb-drawer-body">
          <SharePanel projectId={projectId} />
        </div>
      </aside>
    </>
  );
}