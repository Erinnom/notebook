/**
 * Composants UI partagés, minimaux — pas de framework CSS externe.
 * Voir `src/styles.css` pour le thème global.
 */

import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'danger';
  small?: boolean;
}

export function Button({ variant = 'default', small = false, className = '', ...rest }: ButtonProps) {
  const classes = ['nb-btn'];
  if (variant === 'primary') classes.push('nb-btn--primary');
  if (variant === 'danger') classes.push('nb-btn--danger');
  if (small) classes.push('nb-btn--small');
  if (className) classes.push(className);
  return <button type="button" className={classes.join(' ')} {...rest} />;
}

interface FieldProps {
  label: string;
  htmlFor: string;
  error?: string | null;
  children: ReactNode;
}

/** Champ de formulaire labelé avec message d'erreur associé. */
export function Field({ label, htmlFor, error, children }: FieldProps) {
  return (
    <div className="nb-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <span className="nb-field-error" role="alert">{error}</span> : null}
    </div>
  );
}

interface ErrorNoticeProps {
  message: string | null;
  kind?: 'error' | 'warn' | 'ok';
}

/** Bandeau d'information/erreur inline. */
export function ErrorNotice({ message, kind = 'error' }: ErrorNoticeProps) {
  if (!message) return null;
  return (
    <div className={`nb-notice nb-notice--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {message}
    </div>
  );
}

export function Spinner({ label = 'Chargement' }: { label?: string }) {
  // Le label vit À CÔTÉ de l'anneau : dans la boîte de l'anneau (1rem),
  // il tournait avec lui (bug « le texte tourne aussi »).
  return (
    <span className="nb-spinner-wrap" role="status" aria-label={label}>
      <span className="nb-spinner" aria-hidden="true" />
      <span className="nb-muted">{label}</span>
    </span>
  );
}