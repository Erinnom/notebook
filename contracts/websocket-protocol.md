# Protocole WebSocket (`/collab`) — contrat

Statut : **Phase 0 — contrat, en attente de validation.**

## 1. Transport et routage

- Point d'entrée unique : `wss://<hôte>/collab` (Caddy proxifie l'`upgrade` vers
  `server:3000`, en transmettant `Cookie` et les query params).
- Côté server : Fastify et Hocuspocus partagent le même `http.Server`. L'adapter
  `crossws/adapters/node` est monté sur l'événement `upgrade` ; chaque pair est passé
  à `hocuspocus.handleConnection(peer.websocket, peer.request)`.
- **Origine** : l'upgrade n'est accepté que si l'en-tête `Origin` est dans la liste
  autorisée (`ALLOWED_ORIGINS`, en production = l'hôte public). Refus : `401` avant
  upgrade.
- Un seul « room » par document : `documentName = <uuid du document>`. Pas de rooms
  transversales en v1.

## 2. Messages

Le canal transporte les messages binaires standard de Hocuspocus/Yjs :

| Message | Protocole | Rôle |
|---------|-----------|------|
| Authentication | `y-protocols/auth` | Le client envoie son identité (jeton de partage). Pour les utilisateurs, l'identité vient du **cookie** transmis à l'upgrade (pas de message d'auth nécessaire) |
| Sync | `y-protocols/sync` | État du document (step-by-step, binaire) |
| Awareness | `y-protocols/awareness` | Présence : curseurs, sélections, pseudo, couleur |

Aucun message JSON applicatif n'est ajouté au canal en v1 (le polling REST couvre le
suivi de rendu — décision D7). Un message stateless Hocuspocus (`render:done`) est
prévu en amélioration, sans changer ce contrat.

### Charge d'Awareness (contrat front ↔ front, validé par le server)

```ts
// Chaque client publie son état dans awareness.setLocalStateField("user", {...})
interface AwarenessUser {
  pseudo: string;      // 1..64 caractères, déjà nettoyé (pas de HTML)
  color: string;       // hex #rrggbb, choisi côté client
  selection?: { anchor: number; head: number } | null; // offsets Yjs
  focus?: boolean;     // le client a le focus éditeur
}
```

- Le server **ESTAMPE** `pseudo`/`color` via le hook `beforeHandleAwareness` à partir
  du contexte d'authentification (un client ne peut pas usurper l'identité d'un pair :
  le server écrase `state.user` par `{pseudo, color} dérivés du contexte`). Pour les
  invités, le pseudo choisi à la connexion est stocké dans le contexte et stampé.
- Les sélections sont des offsets dans le texte Yjs (`Y.createKey`/positions) ; le
  rendu des décorations (curseurs colorés + étiquettes de pseudo) est purement client
  (`y-codemirror.next` + decorations CM6).

## 3. Authentification et autorisation (`onAuthenticate`)

Le hook reçoit `{ documentName, token, requestHeaders, requestParameters, request,
socketId, providerVersion, connection }` (v4 : `requestHeaders` est un `Headers`
standard). Logique **exclusive** :

```text
SI token non vide (invité) :
  1. share = SELECT ... WHERE token_hash = SHA-256(token)
  2. SI absent OU revoked_at NOT NULL OU expires_at < now()
       → throw (connexion rejetée, code 4401)
  3. SI share.project_id ≠ document.project_id (document HORS projet, D17)
       → throw (code 4403)
  4. connection.readOnly = (share.role = 'read')
  5. pseudo invité : requestParameters.get("pseudo") (1..64, nettoyé) — sinon "Invité"
  6. return contexte { kind:"guest", shareId, actorPseudo: pseudo,
                       documentId, role: share.role, expiresAt: share.expires_at }

SINON (utilisateur, cookie) :
  1. session = cookie "nb_session" → SHA-256 → SELECT sessions JOIN users
  2. SI absente/expirée → throw (4401)
  3. SI document.owner_id = session.user_id → role "owner", readOnly = false
     SINON rôle EFFECTIF sur le projet du document (D26/D28, resolveProjectRole) :
       - owner implicite (projects.owner_id) → role "owner", readOnly = false
       - adhésion « read » → role "read", readOnly = true
       - adhésion « write » ou « manage » → role "write", readOnly = false
       (le propriétaire du projet n'est JAMAIS membre — D26 ; sans cette
       branche, il était rejeté en 4403 sur un document créé par un membre)
     SINON partage ACTIF portant sur le PROJET du document (décision D17) :
        SI trouvé → role = share.role, readOnly = (role = 'read')
        SINON → throw (4403)
  4. return contexte { kind:"user", userId, actorPseudo: user.pseudo,
                       documentId, role, expiresAt: session.expires_at }
```

- Le contexte retourné est **la source de vérité** pour les hooks suivants ; le client
  ne peut rien y inférer de plus que ce que l'API lui donne.
- Codes de fermeture custom : `4401` non authentifié, `4403` droits insuffisants,
  `4404` document introuvable, `4410` share expiré/révoqué.

## 4. Imposition du lecture seule (server, non négociable)

- `connection.readOnly = true` (posé à l'authentification) : Hocuspocus v4 refuse les
  updates entrantes de cette connexion et ne les sync pas aux pairs. **C'est le
  mécanisme natif ; le client n'a aucune autorité** (masquer la toolbar est cosmétique).
- Les updates d'Awareness restent autorisées en lecture seule (le curseur de l'invité
  est visible) — sauf si le owner a activé « présence masquée » (hors v1).

## 5. Expiration et révocation à chaud

Trois garde-fous complémentaires, tous côté server :

1. **`beforeHandleMessage`** : à chaque message entrant, recharger `expiresAt`/
   `revokedAt` du contexte (cache en mémoire de 5 s maximum par share). Si expiré ou
   révoqué → `throw { reason: "share revoked or expired" }` avec code `4410` : la
   connexion est coupée. Coût : une lecture cache/DB toutes les 5 s par connexion
   active, jamais par message.
2. **Révocation immédiate (push)** : `DELETE /api/projects/{id}/shares/{shareId}`
   marque `revoked_at` puis notifie le process server (canal Redis pub/sub
   `share:revoked:<shareId>` — le server est seul consommateur) et ferme les
   connexions dont le contexte porte ce `shareId`. Coupure en < 1 s sans attendre le
   message suivant du client.
3. **`onTokenSync`** : si le client renvoie son jeton en session (`provider.sendToken()`
   après réouverture), le server revalide et peut basculer `connection.readOnly` à chaud
   (changement de rôle d'un share, cas limite).

## 6. Limitation de débit et anti-abus (WS)

- Buffer non authentifié borné (config Hocuspocus) : `maxUnauthenticatedQueueSize`
  2 MiB, `maxUnauthenticatedQueueMessages` 500, `maxPendingDocuments` 4,
  `timeout` 30 s (connexion close si aucune auth).
- Par connexion authentifiée : taille max d'un message binaire 1 MiB (protection
  contre les updates monstrueux) ; au-delà, la connexion est fermée (4411).
- Par document : max 50 connexions simultanées (au-delà : rejet 4429).
- Pas de ping/pong applicatif : le ping WebSocket natif (30 s) suffit à détecter les
  morts subites ; `onDisconnect` déclenche le flush de persistance.

## 7. Persistance (cycle de vie du document)

- `onLoadDocument` : lit `documents.yjs_state` (BLOB) ; s'il est NULL, renvoie un
  `Y.Doc` vide (document fraîchement créé). via `@hocuspocus/extension-database`
  (fetch/store implémentés sur PostgreSQL, requêtes paramétrées).
- `onStoreDocument` (débounce Hocuspocus ~2 s, `maxDebounce` 10 s) : écrit
  `yjs_state = Y.encodeStateAsUpdateV2(doc)` **et** régénère `content_md` depuis le
  doc (même transaction). Flush forcé à `onDisconnect` quand c'est la dernière
  connexion, et à l'arrêt (`Server.destroy()`).
- **Règle d'or** : `yjs_state` est la source de vérité ; `content_md` est un dérivé
  jetable (régénéérable à tout instant depuis le binaire).

## 8. Client (résumé — détail côté FRONT)

- `@hocuspocus/provider` : `url: "wss://…/collab"`, `name: <documentId>`,
  `document: ydoc`, `token: <shareToken>` (invités uniquement),
  `awareness: new Awareness(ydoc)` avec `setLocalStateField("user", …)`.
- Reconnexion : le provider gère le backoff ; après coupure réseau, resync complète
  automatique (critère d'acceptation FRONT : deux navigateurs convergent y compris
  après coupure — testé dans `web/test/e2e`).
- En lecture seule : le provider reste connecté (réception des updates) ; CM6 passe en
  `EditorState.readOnly = true` + `EditorState.tabFocus` conservé.