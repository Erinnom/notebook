-- safety.lua — contrat render-job.md §6 (2) et (3), appliqué EN DERNIER
-- (ordre d'application : table, admonition, assets, codealias, safety).
--
-- (1) Neutralise le HTML brut : supprime les RawBlock/RawInline de format
--     "html" (défense en profondeur : --from retire raw_attribute, mais
--     raw_html reste actif pour le HTML source).
-- (2) Filtre les commandes TeX dangereuses (liste du contrat §6) : la
--     commande est supprimée, les arguments entre accolades restent
--     inertes. Nuance D21 (2026-12-22) : les commandes de DÉFINITION
--     (\def, \renewcommand, \newcommand, \let) ne sont filtrées que dans
--     les nœuds Math — sous --from=markdown-raw_tex-raw_attribute le
--     reader ne produit AUCUN bloc brut latex, donc les blocs bruts
--     présents quand safety tourne sont tous émis par les filtres amont
--     (mécanique des tableaux : {\def\LTcaptype{none}},
--     \renewcommand{\arraystretch}{1.45}) ou reproduisent du code
--     utilisateur en verbatim (encadré codebox). Les filtrer ici cassait
--     le rendu : `\def`/`\renewcommand` supprimés laissaient des groupes
--     nus typesetés au-dessus des tableaux (« 1.31.45 tablenone »).
-- (3) Bloque les URLs d'images non résolues depuis `asset:` (tout ce qui
--     n'est pas `assets/<fichier>` issu du manifeste) : placeholder.
--
-- Extension motivée (voir REPORT-phase1.md) : les URLs `javascript:` des
-- liens sont neutralisées (vecteur XSS classique dans un aperçu HTML).

-- Commandes dangereuses filtrées dans les blocs bruts ET les nœuds Math
-- (E/S fichiers, catcodes, expansion). Par longueur décroissante
-- (\write18 avant \write, \includeonly avant \include) : la logique de
-- préfixe ci-dessous ne protège que les csnames plus longs suivis d'une
-- lettre.
local DANGEROUS = {
  "\\includeonly",
  "\\expandafter",
  "\\scantokens",
  "\\write18",
  "\\openout",
  "\\openin",
  "\\include",
  "\\catcode",
  "\\csname",
  "\\endcsname",
  "\\input",
  "\\write",
}

-- Commandes de DÉFINITION de macros : filtrées dans les nœuds Math
-- SEULEMENT (D21). Voir le commentaire (2) en tête de fichier.
local DEFINITIONS = {
  "\\renewcommand",
  "\\newcommand",
  "\\def",
  "\\let",
}

-- Liste complète appliquée aux nœuds Math (E/S + définitions).
local DANGEROUS_WITH_DEFINITIONS = {}
for _, cmd in ipairs(DANGEROUS) do
  DANGEROUS_WITH_DEFINITIONS[#DANGEROUS_WITH_DEFINITIONS + 1] = cmd
end
for _, cmd in ipairs(DEFINITIONS) do
  DANGEROUS_WITH_DEFINITIONS[#DANGEROUS_WITH_DEFINITIONS + 1] = cmd
end

-- Supprime une commande TeX dangereuse si elle n'est pas le préfixe
-- d'un nom de commande plus long (\def ne touche pas \definecolor).
local function scrub(text, cmds)
  for _, cmd in ipairs(cmds) do
    local from = 1
    local found = true
    while found do
      local s, e = string.find(text, cmd, from, true)
      if s == nil then
        found = false
      else
        local next_char = string.sub(text, e + 1, e + 1)
        if next_char:match("[%a]") then
          -- fait partie d'un csname plus long : on continue après
          from = e + 1
        else
          text = text:sub(1, s - 1) .. text:sub(e + 1)
          from = s
        end
      end
    end
  end
  return text
end

-- Extension motivée (cohérente avec la neutralisation des liens
-- javascript: ci-dessous) : le schéma `javascript:` survit-il dans le
-- TEX brut des nœuds Math (\href{javascript:...} serait un lien
-- cliquable dans le PDF) ou dans des blocs bruts latex. On remplace
-- `javascript:<cible>` par `#` (cible = jusqu'à `}` ou `%`).
local function scrub_js_scheme(text)
  return text:gsub("javascript:[^}%%]*", "#")
end

local function blocked_placeholder()
  return pandoc.Str("[image bloquée]")
end

function RawBlock(el)
  if el.format == "html" then
    return {}
  end
  if el.format == "latex" then
    local t = scrub_js_scheme(scrub(el.text, DANGEROUS))
    if t == el.text then return nil end
    return pandoc.RawBlock("latex", t)
  end
  return nil
end

function RawInline(el)
  if el.format == "html" then
    return {}
  end
  if el.format == "latex" then
    local t = scrub_js_scheme(scrub(el.text, DANGEROUS))
    if t == el.text then return nil end
    return pandoc.RawInline("latex", t)
  end
  return nil
end

function Math(el)
  local t = el.text or ""
  local scrubbed = scrub_js_scheme(scrub(t, DANGEROUS_WITH_DEFINITIONS))
  if scrubbed == t then return nil end
  el.text = scrubbed
  return el
end

function Image(el)
  local src = el.src or ""
  -- `assets/...` : image résolue depuis le manifeste par assets.lua.
  if src:match("^assets/") then return nil end
  -- `asset:...` résiduel : ne devrait pas survivre (assets.lua a tourné
  -- avant safety) ; bloqué par précaution.
  return blocked_placeholder()
end

function Link(el)
  -- Extension motivée (contrat muet sur les liens) : URLs javascript:.
  -- F4 (audit phase 4) : sous pandoc 3.14, une modification en place n'est
  -- conservée que si le filtre RETOURNE l'élément ; `return nil` la jetait
  -- et le href `javascript:` survivait. Le `return el` ci-dessous aligne ce
  -- handler sur le handler `Math` (même motif, vérifié fonctionnel).
  if (el.target or ""):match("^javascript:") then
    el.target = "#"
  end
  return el
end