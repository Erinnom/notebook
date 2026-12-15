/**
 * Écran d'inscription — le server pose la session dès l'inscription (201),
 * on rafraîchit le contexte auth et on atterrit sur le tableau de bord.
 */

import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';

import { useAuth } from '../auth';
import { api } from '../api';
import { errorMessage } from '../api/client';
import { Button, ErrorNotice, Field } from '../components/ui';

export function RegisterPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pseudo, setPseudo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.register({ email, password, pseudo });
      await refresh();
      navigate('/dashboard', { replace: true });
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="nb-page nb-page--narrow">
      <h1>Créer un compte</h1>
      <form onSubmit={(event) => void handleSubmit(event)} className="nb-card" noValidate>
        <ErrorNotice message={error} />
        <Field label="Pseudo" htmlFor="register-pseudo">
          <input
            id="register-pseudo"
            type="text"
            autoComplete="nickname"
            required
            minLength={1}
            maxLength={64}
            value={pseudo}
            onChange={(event) => setPseudo(event.target.value)}
          />
        </Field>
        <Field label="Email" htmlFor="register-email">
          <input
            id="register-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field label="Mot de passe" htmlFor="register-password">
          <input
            id="register-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Création…' : 'Créer le compte'}
        </Button>
        <p className="nb-muted" style={{ marginTop: '0.75rem' }}>
          Déjà inscrit ? <Link to="/login">Se connecter</Link>
        </p>
      </form>
    </main>
  );
}