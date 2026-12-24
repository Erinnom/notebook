/**
 * Gestion d'un PROJET (propriétaire ou membre « manage » — décisions D17/D26).
 *
 * `SharePanel` est le corps RÉUTILISABLE : il vit dans le drawer « Partager »
 * de la page document (exigence utilisateur 2026-12-24 : « ouvrir le partage
 * dans un volet comme pour l'entête yaml et non pas charger une page entière »
 * — voir components/ShareDrawer.tsx) ET dans la page /share/:id (lien profond,
 * conserve le comportement précédent).
 *
 *  - LIENS de partage (rôle read/write + expiration optionnelle) : le lien
 *    ouvre TOUS les documents du projet, présents et à venir ; créer, copier,
 *    révoquer (coupure WS immédiate côté server — contrat §5) ;
 *  - MEMBRES (D26) : ajout par email (rôles read/write/manage), changement de
 *    rôle, retrait ; transfert de propriété (propriétaire uniquement —
 *    l'ancien propriétaire devient « manage ») ; quitter le projet (membre).
 *
 * Accès : GET /api/projects/:id (404 sans accès — confidentialité D16) ;
 * la gestion (liens + membres) exige le rôle « manage » (ou le propriétaire).
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { MemberRole, ProjectDetail, ProjectMember, Share, ShareRole } from '../api/types';
import { useAuth } from '../auth';
import { Button, ErrorNotice, Field, Spinner } from '../components/ui';
import { UserPicker } from '../components/UserPicker';
import { useToasts, ToastStack } from '../components/Toast';
import { roleLabel } from './ProjectsPage';

function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'jamais';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

const MEMBER_ROLES: MemberRole[] = ['read', 'write', 'manage'];

export function SharePanel({ projectId }: { projectId: string }) {
  const { toasts, push, dismiss } = useToasts();
  const { user } = useAuth();

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [shares, setShares] = useState<Share[]>([]);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [role, setRole] = useState<ShareRole>('read');
  const [expiresAt, setExpiresAt] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  /** Dernier lien créé : le jeton en clair n'est retourné QUE par ce POST. */
  const [lastCreated, setLastCreated] = useState<{ token: string; url?: string } | null>(null);

  /* --- membres (D26) --- */
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<MemberRole>('read');
  const [addingMember, setAddingMember] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  /** Membre en cours de transfert de propriété. */
  const [transferringId, setTransferringId] = useState<string | null>(null);
  /** Membre en cours de retrait. */
  const [removingId, setRemovingId] = useState<string | null>(null);
  /** Quitter le projet en vol. */
  const [leaving, setLeaving] = useState(false);

  const canManage = project !== null && (project.myRole === 'owner' || project.myRole === 'manage');
  const isOwner = project !== null && project.myRole === 'owner';

  /** Ids masqués dans les suggestions : soi-même + membres actuels. */
  const excludeMemberIds = [
    ...(user ? [user.id] : []),
    ...members.map((member) => member.userId),
  ];

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      // Détail du projet ACCESSIBLE (propriétaire ou membre — D26) ;
      // 404 si le projet est absent ou sans accès (confidentialité D16).
      const detail = await api.getProject(projectId);
      setProject(detail);
      const [listShares, listMembers] = await Promise.all([
        api.listShares(projectId).catch(() => [] as Share[]),
        api.listMembers(projectId).catch(() => [] as ProjectMember[]),
      ]);
      setShares(listShares.filter((share) => !share.revokedAt));
      setMembers(listMembers);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const created = await api.createShare(projectId, {
        role,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      });
      setLastCreated({ token: created.token ?? '', url: created.url });
      setShares((previous) => [...previous, created]);
      setExpiresAt('');
      setRole('read');
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (share: Share): Promise<void> => {
    try {
      await api.revokeShare(projectId, share.id);
      setShares((previous) => previous.filter((item) => item.id !== share.id));
      push('Partage révoqué — les connexions concernées sont coupées.', 'success');
    } catch (error) {
      push(errorMessage(error));
    }
  };

  const handleCopy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      push('Lien copié.', 'success');
    } catch {
      push('Copie impossible — sélectionnez le lien manuellement.');
    }
  };

  /* ------------------------------------------------- membres (D26) */

  const handleAddMember = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!newEmail.trim()) {
      setMemberError("Saisissez l'email d'un compte inscrit.");
      return;
    }
    setMemberError(null);
    setAddingMember(true);
    try {
      const member = await api.addMember(projectId, { email: newEmail.trim(), role: newRole });
      setMembers((previous) => [...previous, member]);
      setNewEmail('');
      setNewRole('read');
    } catch (error) {
      setMemberError(errorMessage(error));
    } finally {
      setAddingMember(false);
    }
  };

  const handleRoleChange = async (member: ProjectMember, role: MemberRole): Promise<void> => {
    try {
      const updated = await api.setMemberRole(projectId, member.userId, role);
      setMembers((previous) => previous.map((item) => (item.userId === updated.userId ? updated : item)));
    } catch (error) {
      push(errorMessage(error));
      void load();
    }
  };

  const handleRemoveMember = async (member: ProjectMember): Promise<void> => {
    if (!window.confirm(`Retirer « ${member.pseudo} » du projet ? Il perdra l'accès à ses documents.`)) {
      return;
    }
    setRemovingId(member.userId);
    try {
      await api.removeMember(projectId, member.userId);
      setMembers((previous) => previous.filter((item) => item.userId !== member.userId));
      push('Membre retiré.', 'success');
    } catch (error) {
      push(errorMessage(error));
    } finally {
      setRemovingId(null);
    }
  };

  const handleTransfer = async (member: ProjectMember): Promise<void> => {
    if (
      !window.confirm(
        `Céder la propriété de « ${project?.name} » à « ${member.pseudo} » ? ` +
          'Vous deviendrez membre « Gestion » du projet.',
      )
    ) {
      return;
    }
    setTransferringId(member.userId);
    try {
      await api.transferProject(projectId, member.userId);
      push('Propriété transférée — rechargement…', 'success');
      await load();
    } catch (error) {
      push(errorMessage(error));
    } finally {
      setTransferringId(null);
    }
  };

  const handleLeave = async (): Promise<void> => {
    if (!window.confirm(`Quitter le projet « ${project?.name} » ? Vous perdrez l'accès à ses documents.`)) {
      return;
    }
    setLeaving(true);
    try {
      await api.leaveProject(projectId);
      push('Vous avez quitté le projet.', 'success');
      window.location.assign('/dashboard');
    } catch (error) {
      push(errorMessage(error));
      setLeaving(false);
    }
  };

  if (loadError) {
    return (
      <>
        <ErrorNotice message={loadError} />
        <Link to="/dashboard" className="nb-btn" style={{ marginTop: '0.75rem', display: 'inline-block' }}>
          Retour au tableau de bord
        </Link>
      </>
    );
  }

  if (!project) {
    return <Spinner label="Chargement" />;
  }

  return (
    <>
      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h2 style={{ margin: 0 }} data-testid="share-panel-title">
          Partages — {project.name}
        </h2>
        <span className="nb-spacer" style={{ flex: 1 }} />
        {!isOwner ? (
          <Button small disabled={leaving} onClick={() => void handleLeave()} data-testid="share-leave">
            {leaving ? '…' : 'Quitter le projet'}
          </Button>
        ) : null}
        <Link className="nb-btn" to={`/projects/${project.id}`}>
          Ouvrir le projet
        </Link>
      </div>

      <p className="nb-muted" style={{ marginBottom: '1rem' }}>
        Propriétaire : <strong>{project.ownerPseudo}</strong> · votre rôle :{' '}
        <strong>{project.myRole === 'owner' ? 'Propriétaire' : roleLabel(project.myRole)}</strong>
      </p>

      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {canManage ? (
        <>
          {/* ------------------------------------------- membres (D26) */}
          <section className="nb-card" aria-labelledby="member-list-title" data-testid="members-section">
            <h2 id="member-list-title">Membres ({members.length})</h2>
            <p className="nb-muted" style={{ marginBottom: '0.6rem' }}>
              Les membres accèdent à TOUS les documents du projet, présents et à venir.
            </p>
            {members.length === 0 ? <p className="nb-muted">Aucun membre — seul le propriétaire y a accès.</p> : null}
            <ul className="nb-project-list" data-testid="member-list">
              {members.map((member) => (
                <li key={member.userId} className="nb-project-item" data-testid={`member-${member.userId}`}>
                  <span>
                    <strong>{member.pseudo}</strong>{' '}
                    <span className="nb-project-meta nb-muted">{member.email}</span>
                  </span>
                  <span className="nb-spacer" style={{ flex: 1 }} />
                  <label className="nb-muted" style={{ fontSize: '0.85rem' }}>
                    {' '}
                    Rôle{' '}
                  </label>
                  <select
                    aria-label={`Rôle de ${member.pseudo}`}
                    value={member.role}
                    onChange={(event) => void handleRoleChange(member, event.target.value as MemberRole)}
                    data-testid={`member-role-${member.userId}`}
                  >
                    {MEMBER_ROLES.map((value) => (
                      <option key={value} value={value}>
                        {roleLabel(value)}
                      </option>
                    ))}
                  </select>
                  <Button
                    small
                    disabled={transferringId === member.userId}
                    onClick={() => void handleTransfer(member)}
                    data-testid={`member-transfer-${member.userId}`}
                  >
                    {transferringId === member.userId ? '…' : 'Céder la propriété'}
                  </Button>
                  <Button
                    small
                    disabled={removingId === member.userId}
                    onClick={() => void handleRemoveMember(member)}
                    data-testid={`member-remove-${member.userId}`}
                  >
                    Retirer
                  </Button>
                </li>
              ))}
            </ul>

            <form
              onSubmit={(event) => void handleAddMember(event)}
              className="nb-row"
              style={{ marginTop: '0.9rem' }}
              noValidate
            >
              <ErrorNotice message={memberError} />
              <div className="nb-field" style={{ flex: 1 }}>
                <label htmlFor="member-email">
                  Ajouter un membre (3 lettres suffisent pour la recherche)
                </label>
                <UserPicker
                  id="member-email"
                  value={newEmail}
                  onChange={setNewEmail}
                  excludeIds={excludeMemberIds}
                  ariaLabel="Email ou pseudo de l'utilisateur à ajouter"
                />
              </div>
              <div className="nb-field">
                <label htmlFor="member-role-new">Rôle</label>
                <select
                  id="member-role-new"
                  value={newRole}
                  onChange={(event) => setNewRole(event.target.value as MemberRole)}
                  data-testid="member-role-new"
                >
                  {MEMBER_ROLES.map((value) => (
                    <option key={value} value={value}>
                      {roleLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
              <Button type="submit" variant="primary" disabled={addingMember} data-testid="member-add">
                {addingMember ? '…' : 'Ajouter'}
              </Button>
            </form>
          </section>

          {/* -------------------------------------- liens de partage (D17) */}
          <section style={{ marginTop: '1.25rem' }} aria-labelledby="share-create-title">
            <h2 id="share-create-title">Créer un lien</h2>
            <p className="nb-muted" style={{ marginBottom: '0.6rem' }}>
              Un lien ouvre TOUT le projet : tous les documents, y compris ceux créés ensuite.
            </p>
            <form onSubmit={(event) => void handleCreate(event)} className="nb-card" noValidate>
              <ErrorNotice message={createError} />
              <Field label="Rôle" htmlFor="share-role">
                <select
                  id="share-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as ShareRole)}
                >
                  <option value="read">Lecture seule</option>
                  <option value="write">Lecture + écriture</option>
                </select>
              </Field>
              <Field label="Expiration (optionnel)" htmlFor="share-expires">
                <input
                  id="share-expires"
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(event) => setExpiresAt(event.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" disabled={creating}>
                {creating ? 'Création…' : 'Créer le lien'}
              </Button>
            </form>

            {lastCreated ? (
              <div style={{ marginTop: '0.9rem' }}>
                <p className="nb-muted">
                  Lien à partager (le jeton n'est affiché qu'une fois) :
                </p>
                <div className="nb-token-box" data-testid="created-token">
                  {lastCreated.url ?? `/s/${lastCreated.token}`}
                </div>
                <Button
                  small
                  onClick={() => void handleCopy(lastCreated.url ?? `/s/${lastCreated.token}`)}
                  style={{ marginTop: '0.4rem' }}
                >
                  Copier
                </Button>
              </div>
            ) : null}
          </section>

          <section style={{ marginTop: '1.25rem' }} aria-labelledby="share-list-title">
            <h2 id="share-list-title">Liens actifs ({shares.length})</h2>
            {shares.length === 0 ? <p className="nb-muted">Aucun partage actif.</p> : null}
            {shares.map((share) => (
              <div key={share.id} className="nb-share-item">
                <strong>{share.role === 'read' ? 'Lecture' : 'Lecture + écriture'}</strong>
                <span className="nb-muted">
                  créé le {formatDate(share.createdAt)} · expire le {formatDate(share.expiresAt)}
                  {share.lastUsedAt ? ` · utilisé le ${formatDate(share.lastUsedAt)}` : ''}
                </span>
                <span className="nb-spacer" style={{ flex: 1 }} />
                <Button small onClick={() => void handleRevoke(share)}>
                  Révoquer
                </Button>
              </div>
            ))}
          </section>
        </>
      ) : (
        <section className="nb-card">
          <h2>Accès en lecture seule</h2>
          <p className="nb-muted">
            Votre rôle ({project.myRole === 'owner' ? 'Propriétaire' : roleLabel(project.myRole)}) ne
            permet pas de gérer les membres ni les liens de partage.
          </p>
        </section>
      )}
    </>
  );
}

/**
 * Page /share/:id — lien PROFOND conservé (partage d'URL) ; la gestion vit
 * désormais aussi dans le drawer de la page document (ShareDrawer).
 */
export function ShareManagePage() {
  const { id = '' } = useParams<{ id: string }>();
  return (
    <main className="nb-page">
      <SharePanel projectId={id} />
    </main>
  );
}