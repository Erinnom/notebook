-- 005_admin.sql ---------------------------------------------------------------
-- Administration de l'instance (décision D24) + comptes SSO (décision D25).
--
-- `settings` : réglages globaux clé/valeur (bascule inscription, …).
-- `users.is_admin` : un administrateur est un utilisateur classique avec un
--   panneau d'administration en plus (gestion des utilisateurs, état SSO).
--   Le PREMIER compte créé (assistant /launchpad, instance vide) est l'admin.
-- `users.password_hash` : NULLABLE — un compte créé par SSO n'a pas de mot
--   de passe local (la connexion passe par l'IdP).
-- `user_identities` : rattachement des identités IdP (issuer + subject).
--   Une première connexion SSO crée le compte ; un email déjà connu rattache
--   l'identité au compte existant (les deux connexions coexistent).

CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;

ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE IF NOT EXISTS user_identities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issuer     text NOT NULL,
  subject    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_identities_issuer_subject_key
  ON user_identities (issuer, subject);
CREATE INDEX IF NOT EXISTS user_identities_user_idx ON user_identities (user_id);