# security/ — SECURITE

**Agent responsable : SECURITE.** Revue **indépendante** et tests offensifs ; ne corrige
pas lui-même (les correctifs sont appliqués par les agents concernés, puis contre-vérifiés).

Périmètre (phase 4) : revue du code de `worker/`, `server/`, `web/`, `infra/` + banc
d'essais reproductible dans `tests/`.

Pistes d'attaque minimales (chaune avec preuve reproductible) :
- **LaTeX** : lecture/écriture de fichiers via `\input`, `\openin`, `\write`,
  `\catcode`, `\csname`… (dépasser `openin_any=p`/`openout_any=p` ?).
- **XSS** : injection dans l'aperçu HTML (iframe sandboxée + CSP), SVG, `data:`.
- **IDOR** : accès croisé aux documents/partages via les API et le WS.
- **SSRF** : images, iframes, URLs distantes (doivent être neutralisées).
- **Déni de service** : tailles (markdown, images, sorties), débit, compilations
  concurrentes, zombies XeLaTeX.
- **Lecture seule** : contournement par un invité « write→read » ou messages WS bruts.

Livrable : rapport classé par gravité (critique/haute/moyenne/basse) avec preuve.
Critère de fini : **aucune faille critique ou haute ouverte**.