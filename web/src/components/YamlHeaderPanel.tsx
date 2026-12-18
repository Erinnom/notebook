/**
 * Panneau « En-tête YAML » — drawer latéral de la page document.
 *
 * Contrats utilisateur : « Ajouter les entêtes du document YAML dans une
 * section d'édition avec seulement les champs à remplir, rien à rajouter. »
 * → uniquement des champs fixes groupés (identité / structure / apparence /
 * avancé), AUCUN bouton « ajouter un champ » ni clé libre. Les clés YAML
 * absentes du panneau sont conservées à l'application (frontmatter.ts).
 *
 * Overlay fixed : aucun reflow du layout verrouillé sur le viewport
 * (`.nb-page--doc`). Les paramètres vivent dans la Y.Map `meta` (clé
 * `yaml`, sans délimiteurs) — JAMAIS dans le texte de l'éditeur : la
 * sauvegarde passe par `applyYaml` (opération atomique sur la map), le
 * rendu recompose le bloc au départ (`composeMarkdown`).
 */

import { useEffect, useState, type ChangeEvent } from 'react';

import {
  parseFieldsFromYaml,
  THEME_SLUGS,
  type FrontmatterFields,
} from '../frontmatter';
import { Button, Field } from './ui';

export interface YamlHeaderPanelProps {
  /**
   * YAML interne courant (Y.Map `meta`, clé `yaml`, SANS délimiteurs) —
   * `null` si aucun paramètre. Reflète l'état partagé du document.
   */
  yaml: string | null;
  onClose: () => void;
  /** Application des champs (le parent sérialise + écrit dans la Y.Map). */
  onSave: (fields: FrontmatterFields) => void;
}

export function YamlHeaderPanel({ yaml, onClose, onSave }: YamlHeaderPanelProps) {
  const [draft, setDraft] = useState<FrontmatterFields>(() => parseFieldsFromYaml(yaml));
  const [dirty, setDirty] = useState(false);

  // Ouverture : le draft repart de l'état courant du document.
  useEffect(() => {
    setDraft(parseFieldsFromYaml(yaml));
    setDirty(false);
    // Volontairement à l'ouverture seulement (lint: yaml lu à l'init).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Les paramètres changent ailleurs (pair distant, migration) : resynchroniser si non modifié.
  useEffect(() => {
    if (!dirty) setDraft(parseFieldsFromYaml(yaml));
  }, [yaml, dirty]);

  // Échap : fermeture.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const set = <K extends keyof FrontmatterFields>(key: K, value: FrontmatterFields[K]): void => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setDirty(true);
  };

  const onText =
    (key: keyof FrontmatterFields) =>
    (
      event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
    ): void =>
      set(key, event.target.value as FrontmatterFields[typeof key]);

  const handleAuthors = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    set('authors', event.target.value.split('\n'));
  };

  const accentIsHex = /^#[0-9a-fA-F]{6}$/.test(draft.accent.trim());

  const handleSave = (): void => {
    onSave({
      ...draft,
      authors: draft.authors.map((author) => author.trim()).filter((author) => author !== ''),
    });
  };

  return (
    <>
      <div className="nb-overlay" onClick={onClose} data-testid="yaml-overlay" aria-hidden="true" />
      <aside
        className="nb-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="En-tête YAML du document"
        data-testid="yaml-panel"
      >
        <div className="nb-drawer-header">
          <strong>En-tête YAML</strong>
          <span className="nb-spacer" />
          <Button small onClick={onClose} aria-label="Fermer le panneau">
            Fermer
          </Button>
        </div>

        <div className="nb-drawer-body">
          <p className="nb-muted nb-drawer-hint">
            Variables du template PDF (rendu). Les clés YAML non affichées ici sont conservées.
          </p>

          <fieldset>
            <legend>Identité</legend>
            <Field label="Titre" htmlFor="yaml-title">
              <input id="yaml-title" type="text" value={draft.title} onChange={onText('title')} />
            </Field>
            <Field label="Sous-titre" htmlFor="yaml-subtitle">
              <input id="yaml-subtitle" type="text" value={draft.subtitle} onChange={onText('subtitle')} />
            </Field>
            <Field label="Auteur(s) — un par ligne" htmlFor="yaml-authors">
              <textarea
                id="yaml-authors"
                rows={3}
                value={draft.authors.join('\n')}
                onChange={handleAuthors}
              />
            </Field>
            <Field label="Date" htmlFor="yaml-date">
              <input id="yaml-date" type="text" value={draft.date} onChange={onText('date')} />
            </Field>
            <Field label="Institution" htmlFor="yaml-institution">
              <input id="yaml-institution" type="text" value={draft.institution} onChange={onText('institution')} />
            </Field>
            <Field label="Version" htmlFor="yaml-version">
              <input id="yaml-version" type="text" value={draft.version} onChange={onText('version')} />
            </Field>
            <Field label="Confidentialité" htmlFor="yaml-confidentiality">
              <input
                id="yaml-confidentiality"
                type="text"
                value={draft.confidentiality}
                onChange={onText('confidentiality')}
              />
            </Field>
            <Field label="Copyright" htmlFor="yaml-copyright">
              <input id="yaml-copyright" type="text" value={draft.copyright} onChange={onText('copyright')} />
            </Field>
          </fieldset>

          <fieldset>
            <legend>Structure</legend>
            <div className="nb-field nb-field--check">
              <label htmlFor="yaml-titlepage">
                <input
                  id="yaml-titlepage"
                  type="checkbox"
                  checked={draft.titlepage}
                  onChange={(event) => set('titlepage', event.target.checked)}
                />
                Page de garde
              </label>
            </div>
            <div className="nb-field nb-field--check">
              <label htmlFor="yaml-toc">
                <input
                  id="yaml-toc"
                  type="checkbox"
                  checked={draft.toc}
                  onChange={(event) => set('toc', event.target.checked)}
                />
                Table des matières
              </label>
            </div>
            <Field label="Profondeur de la table des matières" htmlFor="yaml-toc-depth">
              <input
                id="yaml-toc-depth"
                type="number"
                min={0}
                max={6}
                value={draft.tocDepth}
                onChange={onText('tocDepth')}
              />
            </Field>
            <Field label="Titre de la table des matières" htmlFor="yaml-toc-title">
              <input id="yaml-toc-title" type="text" value={draft.tocTitle} onChange={onText('tocTitle')} />
            </Field>
            <div className="nb-field nb-field--check">
              <label htmlFor="yaml-numbersections">
                <input
                  id="yaml-numbersections"
                  type="checkbox"
                  checked={draft.numberSections}
                  onChange={(event) => set('numberSections', event.target.checked)}
                />
                Numéroter les sections
              </label>
            </div>
            <Field label="Profondeur de numérotation" htmlFor="yaml-secnumdepth">
              <input
                id="yaml-secnumdepth"
                type="number"
                min={0}
                max={6}
                value={draft.secnumDepth}
                onChange={onText('secnumDepth')}
              />
            </Field>
            <Field label="Résumé" htmlFor="yaml-abstract">
              <textarea id="yaml-abstract" rows={3} value={draft.abstract} onChange={onText('abstract')} />
            </Field>
            <Field label="Titre du résumé" htmlFor="yaml-abstract-title">
              <input id="yaml-abstract-title" type="text" value={draft.abstractTitle} onChange={onText('abstractTitle')} />
            </Field>
          </fieldset>

          <fieldset>
            <legend>Apparence</legend>
            <Field label="Couleur d'accent" htmlFor="yaml-accent">
              <div className="nb-accent-row">
                <input
                  aria-label="Couleur d'accent ( sélecteur )"
                  type="color"
                  value={accentIsHex ? draft.accent.trim() : '#2456a6'}
                  onChange={(event) => set('accent', event.target.value)}
                />
                <input
                  id="yaml-accent"
                  type="text"
                  placeholder="#RRGGBB"
                  value={draft.accent}
                  onChange={onText('accent')}
                />
              </div>
            </Field>
            <Field label="Langue" htmlFor="yaml-lang">
              <input id="yaml-lang" type="text" placeholder="fr" value={draft.lang} onChange={onText('lang')} />
            </Field>
            <Field label="Logo (id d'asset ou chemin)" htmlFor="yaml-logo">
              <input id="yaml-logo" type="text" value={draft.logo} onChange={onText('logo')} />
            </Field>
            <Field label="Logo d'en-tête (petit logo, id d'asset ou chemin)" htmlFor="yaml-logo-header">
              <input
                id="yaml-logo-header"
                type="text"
                value={draft.logoHeader}
                onChange={onText('logoHeader')}
              />
            </Field>
            <Field label="Thème" htmlFor="yaml-theme">
              <select id="yaml-theme" value={draft.theme} onChange={onText('theme')}>
                <option value="">— (thème par défaut)</option>
                {THEME_SLUGS.map((slug) => (
                  <option key={slug} value={slug}>
                    {slug}
                  </option>
                ))}
              </select>
            </Field>
          </fieldset>

          <fieldset>
            <legend>Avancé</legend>
            <Field label="Titre du journal des modifications" htmlFor="yaml-changelog-title">
              <input
                id="yaml-changelog-title"
                type="text"
                value={draft.changelogTitle}
                onChange={onText('changelogTitle')}
              />
            </Field>
          </fieldset>
        </div>

        <div className="nb-drawer-footer">
          <Button variant="primary" onClick={handleSave} data-testid="yaml-apply">
            Appliquer
          </Button>
          <Button onClick={onClose}>Annuler</Button>
        </div>
      </aside>
    </>
  );
}