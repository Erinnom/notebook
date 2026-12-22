/**
 * Assistant de premier lancement (/launchpad — décision D24).
 *
 * Consulté à CHAQUE entrée de l'application (route index) :
 *  - instance VIDE → formulaire « créer l'administrateur » : le premier
 *    compte créé est l'administrateur (côté server) ; l'inscription est
 *    toujours ouverte dans ce cas ;
 *  - instance non vide → redirection : /dashboard si une session existe,
 *    /login sinon (la page n'est alors jamais qu'un carrefour).
 *
 * Le SSO (D25) se configure par variables d'environnement : son état est
 * simplement AFFICHÉ ici (et au login), jamais saisi.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';

import { useAuth } from '../auth';
import { api } from '../api';
import { errorMessage } from '../api/client';
import type { AdminStatus } from '../api/types';
import { Button, ErrorNotice, Field } from '../components/ui';

export function LaunchpadPage() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [pseudo, setPseudo] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        setStatus(await api.adminStatus(controller.signal));
      } catch (statusError) {
        if (!controller.signal.aborted) setLoadError(errorMessage(statusError));
      }
    })();
    return () => controller.abort();
  }, []);

  // Instance déjà amorcée : simple carrefour.
  if (status && !status.instanceEmpty) {
    if (user) return <Navigate to="/dashboard" replace />;
    return <Navigate to="/login" replace />;
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // Le PREMIER compte d'une instance vide est l'administrateur (D24).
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
    <main className="nb-page nb-page--narrow" data-testid="launchpad">
      <h1>Bienvenue</h1>
      <p className="nb-muted">
        Cette instance n'a pas encore d'utilisateur. Créez le premier compte : il devient{' '}
        <strong>administrateur</strong> (gestion des comptes et de l'inscription depuis le panneau
        d'administration).
      </p>

      {status?.oidcEnabled ? (
        <p className="nb-muted" style={{ marginTop: '0.5rem' }}>
          Un fournisseur d'identité (SSO) est configuré : la connexion pourra aussi se faire via le
          bouton « Se connecter avec SSO ».
        </p>
      ) : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="nb-card" noValidate>
        <ErrorNotice message={error ?? loadError} />
        <Field label="Pseudo" htmlFor="launchpad-pseudo">
          <input
            id="launchpad-pseudo"
            type="text"
            autoComplete="nickname"
            required
            minLength={1}
            maxLength={64}
            value={pseudo}
            onChange={(event) => setPseudo(event.target.value)}
            data-testid="launchpad-pseudo"
          />
        </Field>
        <Field label="Email" htmlFor="launchpad-email">
          <input
            id="launchpad-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            data-testid="launchpad-email"
          />
        </Field>
        <Field label="Mot de passe" htmlFor="launchpad-password">
          <input
            id="launchpad-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            data-testid="launchpad-password"
          />
        </Field>
        <Button type="submit" variant="primary" disabled={busy} data-testid="launchpad-submit">
          {busy ? 'Création…' : 'Créer le compte administrateur'}
        </Button>
        <p className="nb-muted" style={{ marginTop: '0.75rem' }}>
          Déjà un compte ? <Link to="/login">Se connecter</Link>
        </p>
      </form>
    </main>
  );
}