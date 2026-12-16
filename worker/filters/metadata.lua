-- metadata.lua — contrat render-job.md §6.
--
-- Normalise les variables du bloc YAML metadata (frontmatter) que le
-- template PDF (worker/style/template.latex, Erinnom/pdf-template)
-- accepte. Le filtre ne touche QU'à ces clés ; toutes les autres
-- traversent intactes.
--
--   accent : "#RRGGBB" ou "RRGGBB" -> "RRGGBB". Le template fait
--            \definecolor{accent}{HTML}{$accent$} et pandoc échappe le `#`
--            en `\#` : un `#` subsistant casserait la compilation.
--            Hex invalide -> clé supprimée (repli : palette du template).
--
--   logo, logo-header : si la valeur est l'ID ou le relPath d'un asset du
--            manifeste du job (assets-manifest.lua, même mécanisme de
--            lecture que assets.lua), le fichier est copié dans
--            jobDir/assets/ (si pas déjà copié) et la valeur réécrite en
--            chemin relatif résolvable depuis jobDir (`assets/<fichier>`,
--            --resource-path). Sinon : valeur laissée telle quelle (chemin
--            fourni par l'utilisateur) ; entrée du manifeste introuvable ou
--            > 5 MiO (contrat §8) -> clé supprimée (pas de \includegraphics
--            cassé). La racine des assets est fournie par le pipeline via
--            UPLOADS_DIR (§9). NB : --sandbox ne borne pas les IO des
--            filtres Lua (pandoc 3.14) — seule la copie est concernée.
--
--   booléens connus (toc, numbersections, listings, multirow, strikeout,
--   svg, titlepage, logo-header) : booléen YAML OU chaîne "true"/"false"
--   (toutes casse) -> booléen. Indispensable : dans un template pandoc la
--   chaîne "false" est VRAIE pour $if(clé)$ (chaîne non vide), alors que
--   MetaBool(false) est fausse. Valeur invalide -> clé supprimée.
--   logo-header sort après la résolution asset : booléen en repli.
--
--   date / \today : le marqueur « aujourd'hui » doit rester une commande
--   LaTeX. Dans le frontmatter, quelle que soit la citation YAML, la
--   chaîne reconstituée est \today ; le template fait \date{$date$} et une
--   chaîne metadata est échappée par pandoc (\textbackslash today ->
--   littéral dans le PDF). La clé date est donc réécrite en
--   RawInline("latex", "\today") en sortie LaTeX (résolution XeLaTeX) ;
--   en sortie HTML (où le latex brut est ignoré), en date du jour
--   formatée JJ/MM/AAAA. Un \today littéral en corps de document arrive
--   comme un simple Str (raw_tex désactivé) : même traitement. Sans date
--   ni \today, le template utilise déjà son \today (rien à faire).
--
-- Représentations Lua des valeurs de metadata lues (pandoc 3.14) :
--   MetaString            -> string
--   MetaBool              -> boolean
--   chaîne YAML           -> table d'inlines (userdata Str/Space) ;
--                            « \today » non quoté -> RawInline("tex")
--   (callouts.lua, exécuté avant, convertit déjà logo/logo-header en
--    table de RawInline("latex", …) pour la sortie LaTeX.)

local function load_manifest()
  local f = io.open("assets-manifest.lua", "r")
  if not f then return {} end
  local src = f:read("*a")
  f:close()
  local chunk = load(src, "assets-manifest")
  if chunk == nil then return {} end
  local ok, t = pcall(chunk)
  if ok and type(t) == "table" then return t end
  return {}
end

local MANIFEST = load_manifest()

-- Contrat §8 : borne par image (cohérent avec prepareAssets côté TS).
local MAX_IMAGE_BYTES = 5 * 1024 * 1024

local IS_LATEX = FORMAT:match("latex") ~= nil or FORMAT:match("pdf") ~= nil

-- Marqueur « aujourd'hui » et repli HTML (date du jour formatée).
local TODAY = "\\today"

local function today_str()
  return os.date("%d/%m/%Y")
end

-- Segmentation d'une chaîne autour des occurrences du marqueur « \today »
-- non collées à une lettre (sinon c'est un autre nom de commande, cf.
-- « \todayfoo »). Le lecteur markdown absorbe la ponctuation qui entoure
-- le marqueur dans le même Str (« \today. », « (\today), ») : on remplace
-- l'occurrence et on conserve le reste (ré-échappé par le writer).
-- Segments : { text = chaîne } ou { today = true }.
local function today_segments(text)
  local segs = {}
  local buf = ""
  local rest = text
  while true do
    local s, e = rest:find(TODAY, 1, true)
    if s == nil then break end
    local prev = s > 1 and rest:sub(s - 1, s - 1) or ""
    local next_ch = rest:sub(e + 1, e + 1)
    local marker = (prev == "" or prev:match("[A-Za-z]") == nil)
      and (next_ch == "" or next_ch:match("[A-Za-z]") == nil)
    buf = buf .. rest:sub(1, s - 1)
    if marker then
      if buf ~= "" then segs[#segs + 1] = { text = buf } end
      buf = ""
      segs[#segs + 1] = { today = true }
    else
      buf = buf .. rest:sub(s, e)
    end
    rest = rest:sub(e + 1)
  end
  if buf ~= "" then segs[#segs + 1] = { text = buf } end
  if rest ~= "" then segs[#segs + 1] = { text = rest } end
  return segs
end

-- Segments -> inlines : commande LaTeX brute (sortie LaTeX) ou date du
-- jour formatée (sortie HTML) pour le marqueur ; texte inchangé ailleurs.
local function today_inlines(segs)
  local out = {}
  for _, seg in ipairs(segs) do
    if seg.today then
      if IS_LATEX then
        out[#out + 1] = pandoc.RawInline("latex", TODAY)
      else
        out[#out + 1] = pandoc.Str(today_str())
      end
    elseif seg.text ~= "" then
      out[#out + 1] = pandoc.Str(seg.text)
    end
  end
  return out
end

local function trim(s)
  return s:match("^%s*(.-)%s*$")
end

-- Reconstitution texte d'une valeur de metadata scalaire :
-- MetaString -> string ; inlines Str/Space -> texte ; RawInline latex/tex
-- -> texte (représentations posées par callouts.lua ou par le parseur YAML
-- de pandoc). Toute autre forme (liste, map, booléen) -> nil.
local function meta_text(v)
  if type(v) == "string" then return v end
  if type(v) ~= "table" then return nil end
  local parts = {}
  for _, el in ipairs(v) do
    if type(el) ~= "userdata" then return nil end
    if el.t == "Str" then
      parts[#parts + 1] = el.text
    elseif el.t == "Space" then
      parts[#parts + 1] = " "
    elseif el.t == "RawInline" and (el.format == "latex" or el.format == "tex") then
      parts[#parts + 1] = el.text
    else
      return nil
    end
  end
  return table.concat(parts)
end

-- Entrée du manifeste correspondant à un id OU à un relPath.
local function find_asset(value)
  local byId = MANIFEST[value]
  if type(byId) == "table" then return byId end
  for _, entry in pairs(MANIFEST) do
    if type(entry) == "table" and entry.relPath == value then return entry end
  end
  return nil
end

local function file_exists(p)
  local f = io.open(p, "r")
  if f == nil then return false end
  f:close()
  return true
end

local function file_size(p)
  local f = io.open(p, "rb")
  if f == nil then return nil end
  local n = f:seek("end")
  f:close()
  return n
end

-- Copie binaire src -> dest (lecture par blocs ; le montage uploads est en
-- lecture seule en production, la destination jobDir/assets/ en écriture).
local function copy_file(src, dest)
  local r = io.open(src, "rb")
  if r == nil then return false end
  local w, werr = io.open(dest, "wb")
  if w == nil then
    r:close()
    io.stderr:write("metadata.lua : copie impossible (" .. tostring(werr) .. ")\n")
    return false
  end
  while true do
    local chunk = r:read(65536)
    if chunk == nil then break end
    w:write(chunk)
  end
  r:close()
  w:close()
  return true
end

-- Résolution logo / logo-header : "set:<chemin>" (réécrire), "keep"
-- (laisser la valeur : pas un asset du job, ou valeur structurelle),
-- "drop" (supprimer la clé : entrée du manifeste irrécupérable).
local function logo_action(value)
  local text = meta_text(value)
  if text == nil then return "keep" end
  local entry = find_asset(trim(text))
  if entry == nil then return "keep" end
  local dest = entry.file
  if type(dest) ~= "string" or dest == "" then return "keep" end
  if file_exists(dest) then return "set:" .. dest end
  local uploads = os.getenv("UPLOADS_DIR")
  local rel = entry.relPath
  if type(uploads) ~= "string" or uploads == "" or type(rel) ~= "string" or rel == "" then
    return "drop"
  end
  local src = uploads .. "/" .. rel
  local size = file_size(src)
  if size == nil then return "drop" end
  if size > MAX_IMAGE_BYTES then return "drop" end
  if not copy_file(src, dest) then return "drop" end
  return "set:" .. dest
end

-- Écrit une valeur de chemin dans la metadata : RawInline latex pour la
-- sortie LaTeX (comme callouts.lua : pas d'échappement du chemin, cf. `_`),
-- MetaString pour les autres cibles.
local function set_meta_path(meta, key, value)
  if IS_LATEX then
    meta[key] = pandoc.MetaInlines({ pandoc.RawInline("latex", value) })
  else
    meta[key] = pandoc.MetaString(value)
  end
end

-- Normalisation booléenne : booléen déjà Lua -> conservé ; chaîne
-- "true"/"false" (toutes casse) -> MetaBool ; sinon nil (suppression).
local function normalize_bool(value)
  if type(value) == "boolean" then return value end
  local text = meta_text(value)
  if text == nil then return nil end
  local t = trim(text):lower()
  if t == "true" then return true end
  if t == "false" then return false end
  return nil
end

-- Clés booléennes pures (logo-header est traité à part, après la
-- résolution asset).
local BOOL_KEYS = { "toc", "numbersections", "listings", "multirow", "strikeout", "svg", "titlepage" }

function Meta(meta)
  -- accent : #RRGGBB ou RRGGBB -> RRGGBB ; hex invalide -> suppression.
  if meta["accent"] ~= nil then
    local text = meta_text(meta["accent"])
    local hex = nil
    if text ~= nil then
      local t = trim(text)
      if t:sub(1, 1) == "#" then t = t:sub(2) end
      if #t == 6 and t:match("^%x+$") then hex = t:upper() end
    end
    if hex ~= nil then
      meta["accent"] = pandoc.MetaString(hex)
    else
      meta["accent"] = nil
    end
  end

  -- logo / logo-header : résolution contre le manifeste du job.
  local headerResolved = false
  for _, key in ipairs({ "logo", "logo-header" }) do
    if meta[key] ~= nil then
      local action = logo_action(meta[key])
      if action:sub(1, 4) == "set:" then
        set_meta_path(meta, key, action:sub(5))
        if key == "logo-header" then headerResolved = true end
      elseif action == "drop" then
        meta[key] = nil
      end
      -- "keep" : la valeur traverse telle quelle.
    end
  end

  -- logo-header : repli booléen UNIQUEMENT si la résolution asset n'a pas
  -- déjà réécrit la clé (clé booléenne connue du contrat).
  if not headerResolved and meta["logo-header"] ~= nil then
    local b = normalize_bool(meta["logo-header"])
    if b ~= nil then
      meta["logo-header"] = pandoc.MetaBool(b)
    else
      meta["logo-header"] = nil
    end
  end

  -- date : « \today » -> commande LaTeX brute (sortie LaTeX, résolue par
  -- XeLaTeX) ou date du jour formatée (sortie HTML). Les autres valeurs
  -- traversent intactes.
  if meta["date"] ~= nil then
    local text = meta_text(meta["date"])
    if text ~= nil then
      local segs = today_segments(trim(text))
      local has_today = false
      for _, seg in ipairs(segs) do
        if seg.today then
          has_today = true
          break
        end
      end
      if has_today then
        if IS_LATEX then
          meta["date"] = pandoc.MetaInlines(today_inlines(segs))
        else
          local parts = {}
          for _, seg in ipairs(segs) do
            parts[#parts + 1] = seg.today and today_str() or seg.text
          end
          meta["date"] = pandoc.MetaString(table.concat(parts))
        end
      end
    end
  end

  -- booléens connus.
  for _, key in ipairs(BOOL_KEYS) do
    if meta[key] ~= nil and type(meta[key]) ~= "boolean" then
      local b = normalize_bool(meta[key])
      if b ~= nil then
        meta[key] = pandoc.MetaBool(b)
      else
        meta[key] = nil
      end
    end
  end

  return meta
end

-- Corps de document : « \today » littéral (simple Str, car le pipeline
-- lit en markdown-raw_tex-raw_attribute) -> commande LaTeX brute en
-- sortie LaTeX ; date du jour formatée en sortie HTML.
function Str(el)
  local text = el.text or ""
  if not text:find(TODAY, 1, true) then return nil end
  local out = today_inlines(today_segments(text))
  if #out == 0 then return nil end
  if #out == 1 then return out[1] end
  return out
end