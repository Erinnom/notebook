-- ==========================================================
-- PROVENANCE : https://github.com/Erinnom/pdf-template
-- commit df035decfb95552b76037e394ca2c3df56ea6a28 (2026-12-01)
-- filtre repris tel quel (sha256 : 6c094a3e…) ; il gère la syntaxe
-- native du template (::: note|tip|warning|important), les blocs
-- de code sans langage (codebox) et le style des tableaux.
-- La syntaxe du contrat Notebook (.info/.warning/.danger/.tip) est
-- traitée AVANT lui par admonition.lua (mêmes environnements).
-- ==========================================================
-- callouts.lua : filtre pandoc pour la sortie LaTeX / PDF
--
-- 1. Encadrés :  ::: note | tip | warning | important
--       ::: {.note title="Titre optionnel"}
--       Contenu en Markdown
--       :::
-- 2. Blocs de code sans langage : mis dans le même encadré que les autres
-- 3. En-têtes de tableaux : mis en gras

local envs = {
  note      = { env = "calloutnote",      title = "Note" },
  tip       = { env = "callouttip",       title = "Astuce" },
  warning   = { env = "calloutwarning",   title = "Attention" },
  important = { env = "calloutimportant", title = "Important" },
}

local function is_latex()
  return FORMAT:match("latex") or FORMAT:match("pdf")
end

local function escape_latex(s)
  local map = {
    ["\\"] = "\\textbackslash{}", ["&"] = "\\&", ["%"] = "\\%", ["$"] = "\\$",
    ["#"] = "\\#", ["_"] = "\\_", ["{"] = "\\{", ["}"] = "\\}",
    ["~"] = "\\textasciitilde{}", ["^"] = "\\textasciicircum{}",
  }
  return (s:gsub("[\\&%%$#_{}~^]", map))
end

function Div(el)
  if not is_latex() then return nil end
  for _, cls in ipairs(el.classes) do
    local def = envs[cls]
    if def then
      local title = el.attributes["title"] or def.title
      local out = { pandoc.RawBlock("latex",
        "\\begin{" .. def.env .. "}{" .. escape_latex(title) .. "}") }
      for _, b in ipairs(el.content) do out[#out + 1] = b end
      out[#out + 1] = pandoc.RawBlock("latex", "\\end{" .. def.env .. "}")
      return out
    end
  end
end

function CodeBlock(el)
  if not is_latex() then return nil end
  if #el.classes == 0 then
    return pandoc.RawBlock("latex",
      "\\begin{codebox}\n\\begin{Verbatim}[breaklines,fontsize=\\small]\n"
      .. el.text .. "\n\\end{Verbatim}\n\\end{codebox}")
  end
end

-- Tableaux : en-tête coloré, lignes alternées, filet de fin accentué.
-- Le tableau est rendu par pandoc, puis la spécification de colonnes est
-- ajustée pour que le fond coloré déborde un peu autour du texte.
local function has_header(tbl)
  for _, row in ipairs(tbl.head.rows) do
    for _, cell in ipairs(row.cells) do
      if #cell.contents > 0 then return true end
    end
  end
  return false
end

local function prepend_raw(cell, tex)
  local first = cell.contents[1]
  if first and (first.t == "Plain" or first.t == "Para") then
    table.insert(first.content, 1, pandoc.RawInline("latex", tex))
  else
    table.insert(cell.contents, 1, pandoc.Plain({ pandoc.RawInline("latex", tex) }))
  end
end

function Table(tbl)
  if not is_latex() then return nil end
  local header = has_header(tbl)

  if header then
    for _, row in ipairs(tbl.head.rows) do
      for c, cell in ipairs(row.cells) do
        for i, block in ipairs(cell.contents) do
          if block.t == "Plain" or block.t == "Para" then
            cell.contents[i] = pandoc.Plain({ pandoc.Strong(block.content) })
          end
        end
        prepend_raw(cell, "\\cellcolor{accent}\\color{white}")
      end
    end
  end

  -- lignes alternées
  local n = 0
  for _, body in ipairs(tbl.bodies) do
    for _, row in ipairs(body.body) do
      n = n + 1
      if n % 2 == 0 and row.cells[1] then
        prepend_raw(row.cells[1], "\\rowcolor{accent!7}")
      end
    end
  end

  local latex = pandoc.write(pandoc.Pandoc({ tbl }), "latex")

  -- marges internes : on retire les @{} de bord et on corrige les largeurs p{}
  local s, e = latex:find("\\begin{longtable}%b[]%b{}")
  if s then
    local spec = latex:sub(s, e)
    spec = spec:gsub("{@{}", "{", 1)
    spec = spec:gsub("@{}}$", "}")
    spec = spec:gsub("\\linewidth %- (%d+)\\tabcolsep", function(k)
      return "\\linewidth - " .. (tonumber(k) + 2) .. "\\tabcolsep"
    end)
    latex = latex:sub(1, s - 1) .. spec .. latex:sub(e + 1)
  end

  if header then
    latex = latex:gsub("\\toprule\\noalign{}\n", "")
    latex = latex:gsub("\\midrule\\noalign{}\n", "")
  end

  return pandoc.RawBlock("latex",
    "{\\small\\arrayrulecolor{accent}\\setlength{\\heavyrulewidth}{1.2pt}"
    .. "\\renewcommand{\\arraystretch}{1.45}\n" .. latex .. "}")
end

-- Chemins des logos : on les passe tels quels à LaTeX (sans échapper « _ », « % »...)
function Meta(meta)
  if not is_latex() then return nil end
  for _, key in ipairs({ "logo", "logo-header" }) do
    if meta[key] then
      local path = pandoc.utils.stringify(meta[key])
      meta[key] = pandoc.MetaInlines({ pandoc.RawInline("latex", path) })
    end
  end
  return meta
end
