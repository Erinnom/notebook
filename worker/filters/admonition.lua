-- admonition.lua — contrat render-job.md §6.
--
-- Transforme les Div aux classes `info`, `warning`, `danger`, `tip`
-- (syntaxe ::: {.info} ... :::) en boîtes stylées :
--   HTML  : <div class="admonition info"> ... </div>
--           (pandoc émet class="admonition info" pour une Div à ces classes)
--   LaTeX : \begin{notebox}{info} ... \end{notebox}
--           (environnement tcolorbox défini dans style/notebook.sty)
--
-- Toute autre Div est conservée neutre (nil).
--
-- Note : le writer LaTeX ne mappe pas les Div vers des environnements ;
-- on entoure donc le contenu de RawBlock("latex", ...) — les RawBlock sont
-- émis à leur position dans le flux de blocs. Le branchement sur FORMAT
-- garantit que le HTML n'emmet jamais de TeX brut et inversement.

local ADMONITIONS = {
  info = true,
  warning = true,
  danger = true,
  tip = true,
}

local function admonition_class(el)
  for _, c in ipairs(el.classes or {}) do
    if ADMONITIONS[c] then return c end
  end
  return nil
end

function Div(el)
  local kind = admonition_class(el)
  if kind == nil then return nil end

  if FORMAT == "html" then
    -- <div class="admonition info">
    el.classes = { "admonition", kind }
    return el
  end

  -- LaTeX : sandwich de RawBlock autour du contenu d'origine.
  -- (el.content est une liste pandoc ; on recopie explicitement —
  --  `unpack` global n'existe pas en Lua 5.4, et la liste n'est pas
  --  forcément une table nue.)
  local out = { pandoc.RawBlock("latex", "\\begin{notebox}{" .. kind .. "}") }
  for _, block in ipairs(el.content) do
    out[#out + 1] = block
  end
  out[#out + 1] = pandoc.RawBlock("latex", "\\end{notebox}")
  return out
end