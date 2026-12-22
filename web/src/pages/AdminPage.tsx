/**
 * Panneau d'administration (/admin — décision D24).
 *
 * Réservé à l'ADMINISTRATEUR (le premier compte de l'instance) : la page
 * redirige vers le tableau de bord sinon. Contenu :
 *  - réglages : bascule de l'inscription (settings.registration_enabled) ;
 *    état du SSO — configuré par variables d'environnement uniquement,
 *    affiché en lecture seule ;
 *  - comptes : liste, (ré)initialisation de mot de passe, suppression
 *    (garde server : soi-même et dernier admin → 409).
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';

import { useAuth } from '../auth';
import { api } from '../api';
import { errorMessage } from '../api/client';
import type { AdminStatus, AdminUser } from '../api/types';
import { Button, ErrorNotice } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

export function AdminPage() {
  const { user } = useAuth();
  const { toasts, push, dismiss } = useToasts();

  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  /** Compte en cours de (ré)initialisation de mot de passe. */
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetValue, setResetValue] = useState('');
  const resetInputRef = useRef<HTMLInputElement | null>(null);
  /** Suppression en vol (fige la ligne). */
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** Bascule d'inscription en vol. */
  const [toggling, setToggling] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const [nextStatus, nextUsers] = await Promise.all([api.adminStatus(), api.adminListUsers()]);
      setStatus(nextStatus);
      setUsers(nextUsers);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (resetId !== null) resetInputRef.current?.focus();
  }, [resetId]);

  // Garde : réservé à l'administrateur.
  if (user && !user.isAdmin) return <Navigate to="/dashboard" replace />;

  const handleToggleRegistration = async (): Promise<void> => {
    if (!status || toggling) return;
    setToggling(true);
    try {
      const updated = await api.adminUpdateSettings({ registrationEnabled: !status.registrationEnabled });
      setStatus((previous) => (previous ? { ...previous, registrationEnabled: updated.registrationEnabled } : previous));
      push(
        updated.registrationEnabled
          ? 'Inscription ouverte — de nouveaux comptes peuvent créer leur compte.'
          : 'Inscription fermée — seuls les comptes existants peuvent se connecter.',
        'success',
      );
    } catch (error) {
      push(errorMessage(error));
    } finally {
      setToggling(false);
    }
  };

  const commitReset = async (target: AdminUser): Promise<void> => {
    const password = resetValue;
    setResetId(null);
    setResetValue('');
    if (password.length < 10) {
      push('Le mot de passe doit contenir au moins 10 caractères.');
      return;
    }
    try {
      await api.adminResetPassword(target.id, password);
      push(`Mot de passe réinitialisé pour « ${target.pseudo} ».`);
    } catch (error) {
      push(errorMessage(error));
    }
  };

  const handleDelete = async (target: AdminUser): Promise<void> => {
    const message =
      target.isAdmin && (users?.filter((u) => u.isAdmin).length ?? 1) <= 1
        ? `Supprimer « ${target.pseudo} » ? C'est le dernier administrateur — la suppression sera refusée tant qu'il n'y en a pas d'autre.`
        : `Supprimer « ${target.pseudo} » ? Ses projets, documents, images et adhésions seront supprimés définitivement.`;
    if (!window.confirm(message)) return;
    setDeletingId(target.id);
    try {
      await api.adminDeleteUser(target.id);
      push('Compte supprimé.', 'success');
      await load();
    } catch (error) {
      push(errorMessage(error));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <main className="nb-page" data-testid="admin-page">
      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }}>Administration</h1>
        <span className="nb-spacer" style={{ flex: 1 }} />
        <Link className="nb-btn" to="/dashboard">
          Retour au tableau de bord
        </Link>
      </div>

      <ErrorNotice message={loadError} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {/* ------------------------------------------------------------ réglages */}
      <section className="nb-card" aria-labelledby="admin-settings-title" data-testid="admin-settings">
        <h2 id="admin-settings-title">Réglages de l'instance</h2>
        {status ? (
          <>
            <div className="nb-row" style={{ marginBottom: '0.6rem' }}>
              <label style={{ flex: 1 }}>
                <input
                  type="checkbox"
                  checked={status.registrationEnabled}
                  disabled={toggling}
                  onChange={() => void handleToggleRegistration()}
                  data-testid="admin-registration-toggle"
                />{' '}
                Inscription ouverte (de nouveaux comptes peuvent s'inscrire)
              </label>
            </div>
            <p className="nb-muted">
              Authentification unique (SSO) :{' '}
              <strong>{status.oidcEnabled ? 'configurée' : 'non configurée'}</strong>
              {status.oidcEnabled
                ? ' — se configure par variables d\u2019environnement du serveur (OIDC_ISSUER_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET).'
                : ' — se configure par variables d\u2019environnement du serveur, puis redémarrage.'}
            </p>
          </>
        ) : (
          <p className="nb-muted">Chargement…</p>
        )}
      </section>

      {/* ------------------------------------------------------------ comptes */}
      <section style={{ marginTop: '1.25rem' }} aria-labelledby="admin-users-title">
        <h2 id="admin-users-title">Comptes ({users?.length ?? '…'})</h2>
        {users === null && !loadError ? <p className="nb-muted">Chargement…</p> : null}
        {users?.length === 0 ? <p className="nb-muted">Aucun compte.</p> : null}
        <ul className="nb-project-list" data-testid="admin-user-list">
          {(users ?? []).map((account) => (
            <li key={account.id} className="nb-project-item" data-testid={`admin-user-${account.id}`}>
              <span>
                <strong>{account.pseudo}</strong>{' '}
                {account.isAdmin ? (
                  <span className="nb-badge nb-badge--admin" data-testid={`admin-badge-${account.id}`}>
                    admin
                  </span>
                ) : null}
              </span>
              <span className="nb-project-meta nb-muted">
                {account.email} · créé le {formatDate(account.createdAt)}
              </span>
              <span className="nb-spacer" style={{ flex: 1 }} />
              {resetId === account.id ? (
                <form
                  className="nb-row"
                  onSubmit={(event: FormEvent) => {
                    event.preventDefault();
                    event.currentTarget.querySelector('input')?.blur();
                  }}
                >
                  <input
                    ref={resetInputRef}
                    type="password"
                    autoComplete="new-password"
                    placeholder="Nouveau mot de passe (≥ 10)"
                    aria-label={`Nouveau mot de passe pour ${account.pseudo}`}
                    value={resetValue}
                    onChange={(event) => setResetValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setResetId(null);
                        setResetValue('');
                      }
                    }}
                    onBlur={() => void commitReset(account)}
                    data-testid={`admin-reset-input-${account.id}`}
                  />
                </form>
              ) : (
                <Button
                  small
                  disabled={deletingId === account.id}
                  onClick={() => {
                    setResetId(account.id);
                    setResetValue('');
                  }}
                  data-testid={`admin-reset-${account.id}`}
                >
                  Mot de passe
                </Button>
              )}
              <Button
                small
                variant="danger"
                disabled={deletingId === account.id || account.id === user?.id}
                title={account.id === user?.id ? 'Vous ne pouvez pas supprimer votre propre compte' : undefined}
                onClick={() => void handleDelete(account)}
                data-testid={`admin-delete-${account.id}`}
              >
                {deletingId === account.id ? 'Suppression…' : 'Supprimer'}
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}