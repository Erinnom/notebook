/**
 * UserPicker — champ email avec suggestions d'utilisateurs inscrits
 * (décision utilisateur 2026-12-22, D26).
 *
 * Dès que la saisie atteint 3 caractères, `GET /api/users/search` interroge
 * les comptes correspondant (pseudo ou email) ; la liste proposée s'affiche
 * sous le champ. Cliquez une suggestion → son email remplit le champ
 * (sélection explicite, la soumission reste la même). La saisie manuelle
 * d'un email libre continue de fonctionner (le server exige un compte inscrit
 * à l'ajout — 404 sinon).
 *
 * Accessibilité : role="combobox" + listbox/option, flèches Haut/Bas,
 * Entrée pour choisir, Échap pour fermer, aria-activedescendant.
 * Debounce 250 ms + AbortController (la dernière requête gagne).
 */

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { api } from '../api';
import type { UserSummary } from '../api/types';

export const USER_PICKER_MIN_CHARS = 3;
const DEBOUNCE_MS = 250;

export interface UserPickerProps {
  /** Email saisi (valeur contrôlée — le formulaire la soumet). */
  value: string;
  onChange: (email: string) => void;
  /** Ids à masquer (soi-même, membres actuels du projet). */
  excludeIds?: string[];
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Label du champ (rendu par le parent via Field — propagé en aria-label). */
  ariaLabel?: string;
}

export function UserPicker({
  value,
  onChange,
  excludeIds = [],
  id,
  placeholder = 'prenom.nom@exemple.fr',
  disabled = false,
  invalid = false,
  ariaLabel = 'Email de l’utilisateur',
}: UserPickerProps) {
  const listboxId = useId();
  const [suggestions, setSuggestions] = useState<UserSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** La saisie au moment de la dernière requête envoyée (ignore les réponses périmées). */
  const lastQueryRef = useRef('');

  const excludedKey = excludeIds.join(',');

  const fetchSuggestions = useCallback(
    async (trimmed: string): Promise<void> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const { items } = await api.searchUsers(trimmed, controller.signal);
        if (controller.signal.aborted) return;
        lastQueryRef.current = trimmed;
        const excluded = new Set(excludedKey ? excludedKey.split(',') : []);
        setSuggestions(items.filter((user) => !excluded.has(user.id)));
        setOpen(true);
        setActiveIndex(-1);
      } catch {
        // Abort (saisie suivante) ou erreur réseau : on n'affiche rien —
        // la saisie manuelle de l'email reste possible.
        if (!controller.signal.aborted) {
          setSuggestions([]);
          setOpen(false);
        }
      }
    },
    [excludedKey],
  );

  // Debounce : chaque frappe relance le timer ; < 3 caractères → pas d'appel.
  useEffect(() => {
    const trimmed = value.trim();
    if (trimmed.length < USER_PICKER_MIN_CHARS) {
      abortRef.current?.abort();
      setSuggestions([]);
      setOpen(false);
      return;
    }
    const timer = window.setTimeout(() => void fetchSuggestions(trimmed), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [value, fetchSuggestions]);

  // Fermeture à l'extérieur du composant (clic ailleurs).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (!inputRef.current?.parentElement?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const pick = (user: UserSummary): void => {
    onChange(user.email);
    setOpen(false);
    setSuggestions([]);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (!open || suggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((previous) => (previous + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((previous) => (previous - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      const user = suggestions[activeIndex];
      if (user) pick(user);
    }
  };

  return (
    <span style={{ position: 'relative', display: 'block' }}>
      <input
        ref={inputRef}
        id={id}
        type="email"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open && suggestions.length > 0}
        aria-controls={open ? listboxId : undefined}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (suggestions.length > 0 && value.trim().length >= USER_PICKER_MIN_CHARS) setOpen(true);
        }}
        data-testid="user-picker-input"
      />
      {open && suggestions.length > 0 ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Utilisateurs correspondants"
          className="nb-picker-list"
          data-testid="user-picker-list"
        >
          {suggestions.map((user, index) => (
            <li key={user.id} role="option" aria-selected={index === activeIndex}>
              <button
                type="button"
                className={index === activeIndex ? 'nb-picker-item nb-picker-item--active' : 'nb-picker-item'}
                // mousedown (pas click) : attraper avant la fermeture « clic
                // ailleurs » ; le champ garde ensuite le focus.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(user);
                }}
                onMouseEnter={() => setActiveIndex(index)}
                data-testid={`user-picker-${user.id}`}
              >
                <strong>{user.pseudo}</strong>
                <span className="nb-muted">{user.email}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}