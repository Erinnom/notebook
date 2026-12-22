/**
 * Écran de connexion (cookie de session posé par le server).
 *
 * D24 : le lien « Créer un compte » disparaît si l'inscription est fermée.
 * D25 : si le SSO est configuré (variables d'environnement côté server), un
 * bouton « Se connecter avec SSO » lance le flux (navigation navigateur vers
 * /api/auth/oidc/login ; retour ici avec ?error=… en cas d'échec).
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../auth';
import { api } from '../api';
import { errorMessage } from '../api/client';
import type { AdminStatus } from '../api/types';
import { Button, ErrorNotice, Field } from '../components/ui';

/** Messages d'échec du flux OIDC (redirections /login?error=… côté server). */
const OIDC_ERRORS: Record<string, string> = {
  oidc: 'Connexion par SSO impossible — réessayez ou utilisez votre mot de passe.',
  state: 'Connexion par SSO interrompue (session expirée ?) — réessayez.',
  noemail: "Le fournisseur d'identité n'a pas fourni d'adresse email — la connexion SSO est impossible.",
};

export function LoginPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);

  // Redirection après connexion vers la page d'origine (si gardée).
  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard';

  // Retour du flux OIDC : message d'échec traduit.
  useEffect(() => {
    const oidcError = searchParams.get('error');
    if (oidcError) setError(OIDC_ERRORS[oidcError] ?? 'Connexion par SSO impossible.');
  }, [searchParams]);

  // État public de l'instance : SSO proposé ? inscription ouverte ?
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const status: AdminStatus = await api.adminStatus(controller.signal);
        setOidcEnabled(status.oidcEnabled);
        setRegistrationEnabled(status.registrationEnabled);
      } catch {
        // Dégradation gracieuse : ni bouton SSO ni changement de lien.
      }
    })();
    return () => controller.abort();
  }, []);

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
        {oidcEnabled ? (
          <>
            <a
              className="nb-btn nb-btn--primary"
              href={api.oidcLoginUrl(from)}
              style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}
              data-testid="login-sso"
            >
              Se connecter avec SSO
            </a>
            <p className="nb-muted" style={{ margin: '0.75rem 0', textAlign: 'center' }}>
              ou avec votre mot de passe
            </p>
          </>
        ) : null}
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
        {registrationEnabled ? (
          <p className="nb-muted" style={{ marginTop: '0.75rem' }}>
            Pas de compte ? <Link to="/register">Créer un compte</Link>
          </p>
        ) : (
          <p className="nb-muted" style={{ marginTop: '0.75rem' }}>
            Inscription fermée par l'administrateur.
          </p>
        )}
      </form>
    </main>
  );
}