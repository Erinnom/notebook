-- assets.lua — contrat render-job.md §6.
--
-- Résout `asset:<id>` vers le chemin local de l'asset copié dans le
-- répertoire de tâche (TMP_DIR/<jobId>/assets/) :
--   HTML  : <img src="assets/<fichier>"> puis --embed-resources inline
--           en data: URI (c'est le writer pandoc qui fait l'inlining) ;
--   LaTeX : \includegraphics{assets/<fichier>} (résolu via --resource-path).
--
-- Le manifeste des assets est écrit par le pipeline (render.ts) dans le
-- répertoire de tâche sous forme `assets-manifest.lua` (table Lua :
-- id -> { file, relPath, mime, size, present }). Les bornes de taille par image
-- (5 MiB) et le nombre d'images sont appliqués à la préparation : un
-- entrée `present = false` produit un placeholder « image manquante ».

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

local function placeholder(text)
  return pandoc.Str(text)
end

function Image(el)
  local src = el.src or ""
  local id = src:match("^asset:(.+)$")
  if id == nil then
    -- src non `asset:` : laissé tel quel, safety.lua tranchera.
    return nil
  end
  local entry = MANIFEST[id]
  if entry == nil or not entry.present then
    return placeholder("[image manquante : " .. id .. "]")
  end
  el.src = entry.file
  return el
end