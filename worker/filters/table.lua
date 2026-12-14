-- table.lua — contrat render-job.md §6 : restructure les Table.
--
-- Rôle : borner les largeurs de colonnes (proportionnelles à la longueur
-- du contenu, plancher et plafond bornés) pour que les tableaux rendent
-- de façon lisible et cohérente en HTML comme en LaTeX. Les en-têtes,
-- règles et captions sont stylés par le .sty (booktabs) et le
-- preview.css, pas ici.
--
-- Mécanisme vérifié sur pandoc 3.14 (cf. REPORT-phase1.md) :
--   * les largeurs de colonne vivent dans `el.colspecs`, représentée
--     POSITIONNELLEMENT : colspecs[i] = { alignment, width? } — c'est
--     `colspecs[i][2]` (fraction 0..1) que le writer LaTeX/HTML émet ;
--   * les composants de table (Row, Cell, TableBody) ne sont PAS
--     dispatchés comme filtres Lua (jgm/pandoc#9877) : on itère donc
--     manuellement head.rows / bodies[*].body / foot.rows à l'intérieur
--     du filtre Table.

local MIN_WEIGHT = 1      -- poids minimum par colonne
local MAX_WEIGHT = 40     -- évite qu'une colonne géante écrase les autres
local MIN_FRACTION = 0.08 -- largeur minimale par colonne

-- Longueur texte approximative d'un élément quelconque de l'AST.
-- Récursion défensive : les nœuds pandoc sont des tables ou des
-- userdata avec des champs nommés (attr/content/contents/text…) ;
-- on ne compte que les chaînes des nœuds de texte.
local function measure(el)
  if el == nil then return 0 end
  local t = el.t or el.tag
  if t == "Str" or t == "Code" or t == "Math" then
    return #(el.text or "")
  end
  if t == "Space" or t == "SoftBreak" or t == "HardBreak" or t == "LineBreak" then
    return 1
  end
  local total = 0
  for _, v in pairs(el) do
    local tv = type(v)
    if tv == "table" or tv == "userdata" then
      total = total + measure(v)
    end
  end
  return total
end

local function row_weight(weights, row)
  if row == nil or row.cells == nil then return end
  for c = 1, #row.cells do
    local cell = row.cells[c]
    if cell ~= nil and cell.contents ~= nil then
      local len = measure(cell.contents)
      if len > weights[c] then weights[c] = len end
    end
  end
end

function Table(el)
  local n = #el.colspecs
  if n == 0 then return nil end

  local weights = {}
  for c = 1, n do weights[c] = MIN_WEIGHT end

  -- en-têtes
  if el.head ~= nil and el.head.rows ~= nil then
    for _, row in ipairs(el.head.rows) do row_weight(weights, row) end
  end
  -- corps
  if el.bodies ~= nil then
    for _, body in ipairs(el.bodies) do
      if body.body ~= nil then
        for _, row in ipairs(body.body) do row_weight(weights, row) end
      end
    end
  end
  -- pied de tableau
  if el.foot ~= nil and el.foot.rows ~= nil then
    for _, row in ipairs(el.foot.rows) do row_weight(weights, row) end
  end

  -- bornage + normalisation en fractions
  local sum = 0
  for c = 1, n do
    local w = weights[c]
    if w > MAX_WEIGHT then w = MAX_WEIGHT end
    if w < MIN_WEIGHT then w = MIN_WEIGHT end
    weights[c] = w
    sum = sum + w
  end

  local fractions = {}
  local used = 0
  for c = 1, n do
    local f = weights[c] / sum
    if f < MIN_FRACTION then f = MIN_FRACTION end
    fractions[c] = f
    used = used + f
  end
  if used > 0 then
    for c = 1, n do fractions[c] = fractions[c] / used end
  end

  -- écriture positionnelle : colspecs[i][2] = largeur (fraction)
  for c = 1, n do
    el.colspecs[c][2] = fractions[c]
  end

  return el
end