-- codealias.lua — normalise les aliases courts de langages en noms
-- canoniques (contrat render-job.md §6, 5e filtre ; ordre :
-- table, admonition, assets, codealias, safety).
--
-- Pourquoi : pandoc 3.14 paie ~400 ms CONSTANTS par processus pour
-- résoudre certains aliases courts (js, py, rb, sh, ts, yml, jsx) dans le
-- writer HTML/LaTeX — mesuré Phase 1 (REPORT-phase1.md). Les noms
-- canoniques (javascript, python, …) coûtent < 20 ms. En transformant
-- l'alias en canonique ici, on supprime le piège sans perdre la
-- coloration syntaxique (vs --syntax-highlighting=none).
--
-- La map ne contient QUE des aliases vérifiés absents de la liste
-- canonique (`pandoc --list-highlight-languages`) au 2026-12-14 ;
-- l'étendre = vérifier d'abord que la cible est canonique.

local ALIASES = {
  js  = "javascript",
  py  = "python",
  rb  = "ruby",
  sh  = "bash",
  ts  = "typescript",
  yml = "yaml",
  jsx = "javascriptreact",
}

function CodeBlock(el)
  local lang = el.classes[1]
  if lang ~= nil then
    local canonical = ALIASES[lang]
    if canonical ~= nil then
      el.classes[1] = canonical
    end
  end
  return el
end