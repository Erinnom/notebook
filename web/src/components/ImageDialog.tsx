/**
 * Dialogue « Image » — deux voies d'insertion au curseur :
 *
 * 1. Fichier : input file → `POST /api/documents/:id/assets` (multipart
 *    existant, garde serveur : propriétaire OU invité avec partage en
 *    écriture) → insertion `![<nom>](asset:<id>)` + aperçu immédiat
 *    (l'asset est servi par `/api/assets/:id` ; le worker l'inlinera au
 *    rendu via le manifeste du job).
 * 2. URL : champ texte → insertion `![<alt>](<url>)` — le server résout
 *    les images `https://` à l'enqueue du rendu (décision D15, contrat
 *    render-job §8.1).
 *
 * L'insertion passe par le Y.Text de l'éditeur (`insertMarkdownAtCursor`) :
 * collaborative et persistante comme la frappe.
 */

import { useEffect, useRef, useState, type ChangeEvent } from 'react';

import { api } from '../api';
import { errorMessage } from '../api/client';
import { imageAltFromFilename, imageMarkdown } from '../editor/images';
import { Button, ErrorNotice, Field } from './ui';

export interface ImageDialogProps {
  documentId: string;
  /** Jeton de partage (invité) — en-tête `x-share-token` sur l'upload. */
  shareToken?: string;
  onClose: () => void;
  onInsert: (markdown: string) => void;
}

export function ImageDialog({ documentId, shareToken, onClose, onInsert }: ImageDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [alt, setAlt] = useState('');
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const previewRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Révoquer l'object URL au démontage.
  useEffect(() => {
    return () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, []);

  // Échap : fermeture.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const showPreview = async (assetId: string, name: string): Promise<void> => {
    try {
      const blob = await api.fetchAssetImage(assetId, { shareToken });
      const objectUrl = URL.createObjectURL(blob);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = objectUrl;
      setPreview({ url: objectUrl, name });
    } catch {
      // Aperçu optionnel : un échec ne bloque pas l'insertion.
    }
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const asset = await api.uploadAsset(documentId, file, { shareToken });
      const name = imageAltFromFilename(asset.filename || file.name);
      onInsert(imageMarkdown(name, `asset:${asset.id}`));
      void showPreview(asset.id, name);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      input.value = '';
    }
  };

  const handleUrlInsert = (): void => {
    const target = url.trim();
    if (!target) {
      setError('Renseignez une URL d\u2019image.');
      return;
    }
    setError(null);
    onInsert(imageMarkdown(alt, target));
    onClose();
  };

  return (
    <>
      <div className="nb-overlay" onClick={onClose} data-testid="image-overlay" aria-hidden="true" />
      <div
        className="nb-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Insérer une image"
        data-testid="image-dialog"
      >
        <div className="nb-drawer-header">
          <strong>Image</strong>
          <span className="nb-spacer" />
          <Button small onClick={onClose} aria-label="Fermer">
            Fermer
          </Button>
        </div>

        <div className="nb-dialog-body">
          <ErrorNotice message={error} />

          <fieldset>
            <legend>Fichier</legend>
            <p className="nb-muted">
              PNG, JPEG, GIF ou WebP — 5 MiB max. L’image est téléversée puis insérée au curseur.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              disabled={busy}
              data-testid="image-file-input"
              onChange={(event) => void handleFile(event)}
            />
            {busy ? <span className="nb-muted" role="status">Téléversement…</span> : null}
            {preview ? (
              <div className="nb-image-preview">
                <img src={preview.url} alt={`Aperçu — ${preview.name}`} />
                <span className="nb-muted">Insérée dans le document.</span>
              </div>
            ) : null}
          </fieldset>

          <fieldset>
            <legend>URL distante</legend>
            <p className="nb-muted">
              Une URL https:// est téléchargée par le serveur au rendu (images hors réseau bloquées).
            </p>
            <Field label="Adresse de l\u2019image" htmlFor="image-url">
              <input
                id="image-url"
                type="url"
                placeholder="https://…"
                value={url}
                data-testid="image-url-input"
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
            <Field label="Texte alternatif (optionnel)" htmlFor="image-alt">
              <input
                id="image-alt"
                type="text"
                value={alt}
                data-testid="image-alt-input"
                onChange={(event) => setAlt(event.target.value)}
              />
            </Field>
            <Button variant="primary" onClick={handleUrlInsert} data-testid="image-url-insert">
              Insérer l’URL
            </Button>
          </fieldset>
        </div>
      </div>
    </>
  );
}