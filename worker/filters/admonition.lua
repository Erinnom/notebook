-- admonition.lua — contrat render-job.md §6.
--
-- Transforme les Div aux classes `info`, `warning`, `danger`, `tip`
-- (syntaxe ::: {.info} ... :::) en boîtes stylées :
--   HTML  : <div class="admonition info"> ... </div>
--           (pandoc émet class="admonition info" pour une Div à ces classes)
--   LaTeX : environnement tcolorbox du template PDF (Erinnom/pdf-template,
--           style/template-style.sty) : calloutnote / callouttip /
--           calloutwarning / calloutimportant, avec titre (valeur par défaut
--           du template ou attribut title="..." sur la Div).
--
-- Alias de la syntaxe native du template : `note` ≡ `info`,
-- `important` ≡ `danger` (même rendu ; callouts.lua, qui traite aussi ces
-- classes, est en aval dans la chaîne et ne les revoit plus).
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
  -- Alias de la syntaxe native du template (callouts.lua) :
  note = "info",
  important = "danger",
}

-- Environnements + titres par défaut du template (template-style.sty).
local LATEX_ENVS = {
  info = { env = "calloutnote", title = "Note" },
  warning = { env = "calloutwarning", title = "Attention" },
  danger = { env = "calloutimportant", title = "Important" },
  tip = { env = "callouttip", title = "Astuce" },
}

-- Normalise la classe : alias → classe canonique ; nil si ni classe ni alias.
local function admonition_class(el)
  for _, c in ipairs(el.classes or {}) do
    local m = ADMONITIONS[c]
    if m ~= nil then
      return type(m) == "string" and m or c
    end
  end
  return nil
end

-- Échappement LaTeX minimal du titre (même table que callouts.lua).
local function escape_latex(s)
  local map = {
    ["\\"] = "\\textbackslash{}", ["&"] = "\\&", ["%"] = "\\%", ["$"] = "\\$",
    ["#"] = "\\#", ["_"] = "\\_", ["{"] = "\\{", ["}"] = "\\}",
    ["~"] = "\\textasciitilde{}", ["^"] = "\\textasciicircum{}",
  }
  return (s:gsub("[\\&%%$#_{}~^]", map))
end

function Div(el)
  local kind = admonition_class(el)
  if kind == nil then return nil end

  if FORMAT == "html" then
    -- <div class="admonition info"> (les alias sont normalisés ci-dessus :
    -- `::: note` previewe comme une info, `::: important` comme un danger).
    el.classes = { "admonition", kind }
    return el
  end

  -- LaTeX : sandwich de RawBlock autour du contenu d'origine, dans
  -- l'environnement tcolorbox du template avec son titre.
  local def = LATEX_ENVS[kind]
  local title = el.attributes["title"] or def.title
  -- (el.content est une liste pandoc ; on recopie explicitement —
  --  `unpack` global n'existe pas en Lua 5.4, et la liste n'est pas
  --  forcément une table nue.)
  local out = { pandoc.RawBlock("latex", "\\begin{" .. def.env .. "}{" .. escape_latex(title) .. "}") }
  for _, block in ipairs(el.content) do
    out[#out + 1] = block
  end
  out[#out + 1] = pandoc.RawBlock("latex", "\\end{" .. def.env .. "}")
  return out
end
