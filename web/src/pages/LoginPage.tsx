/**
 * Écran de connexion (cookie de session posé par le server).
 */

import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { useAuth } from '../auth';
import { api } from '../api';
import { errorMessage } from '../api/client';
import { Button, ErrorNotice, Field } from '../components/ui';

export function LoginPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Redirection après connexion vers la page d'origine (si gardée).
  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard';

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.login({ email, password });
      await refresh();
      navigate(from, { replace: true });
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="nb-page nb-page--narrow">
      <h1>Connexion</h1>
      <form onSubmit={(event) => void handleSubmit(event)} className="nb-card" noValidate>
        <ErrorNotice message={error} />
        <Field label="Email" htmlFor="login-email">
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field label="Mot de passe" htmlFor="login-password">
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </Button>
        <p className="nb-muted" style={{ marginTop: '0.75rem' }}>
          Pas de compte ? <Link to="/register">Créer un compte</Link>
        </p>
      </form>
    </main>
  );
}