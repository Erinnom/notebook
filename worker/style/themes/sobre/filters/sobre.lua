-- ==========================================================
-- sobre.lua — filtre de thème « sobre » (registre de thèmes
-- Notebook : worker/style/themes/<slug>/filters/*.lua, appliqué
-- APRÈS les filtres globaux et AVANT safety.lua ; cf. contrat
-- render-job.md §6 et docs/decisions.md D14).
-- Marque le .tex intermédiaire : le thème choisi est identifiable
-- dans la sortie LaTeX (vérifié par les tests worker).
-- NB : le hook de niveau document est `Pandoc` (le constructeur
-- `Doc` n'est pas un hook de filtre dans pandoc >= 3.x).
-- ==========================================================

local IS_LATEX = FORMAT:match("latex") ~= nil or FORMAT:match("pdf") ~= nil

function Pandoc(el)
  if not IS_LATEX then return el end
  table.insert(
    el.blocks,
    1,
    pandoc.RawBlock("latex", "%% FILTRE-DE-THEME : sobre (registre de thèmes Notebook)")
  )
  return el
end