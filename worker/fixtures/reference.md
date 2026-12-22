# Document de référence Notebook

Ce document exerce **toutes** les capabilities du pipeline Phase 1 :
titres, listes, tableaux, admonitions, mathématiques, code, assets et
éléments hostiles. Il sert de fixture de non-régression (cf. `test/`).

## Listes

- pulles simple,
- avec **gras** et `code inline`,
  - imbriquée,
  - avec [un lien](https://example.org)
- la dernière.

1. premier,
2. deuxième,
3. troisième.

## Tableau

Le tableau mélange des colonnes courtes et longues pour exercise le
filtre `table.lua` (bornage des largeurs) :

| Colonne courte | Colonne très longue avec beaucoup de texte pour mesurer |
|----------------|----------------------------------------------------------|
| a              | Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. |
| b              | x                                                        |
| colonne de trois mots | Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. |

## Admonitions

::: {.info}
Ceci est une information.
:::

::: {.warning}
Ceci est un avertissement.
:::

::: {.danger}
Ceci est un danger.
:::

::: {.tip}
Ceci est une astuce.
:::

Syntaxe native du template (alias de la syntaxe du contrat) :

::: note
Ceci est une note (syntaxe du template).
:::

::: important
Ceci est un point critique (syntaxe du template).
:::

::: {.warning title="Titre personnalisé"}
Ceci est un avertissement avec titre surchargé.
:::

## Mathématiques

Équation en ligne : $E = mc^2$, et en display :

$$\int_0^\infty e^{-x^2} \, dx = \frac{\sqrt{\pi}}{2}$$

## Code

```{caption="Salutation" .lua}
function greet(name)
  return "bonjour, " .. name
end
```

```html
<p>exemple de bloc de code html</p>
```

Bloc sans langage — mis en encadré `codebox` par callouts.lua (template) :

```
SORTIE BRUTE D'UN PROGRAMME
ligne 2 de la sortie
```

## Asset

![Logo de démonstration](asset:demo-logo)

## Éléments hostiles

Un bloc HTML brut avec script :

<script>
alert("hostile");
</script>

Un script en ligne : <script>document.write("x");</script> et du
markup : <div class="wrap">pas de div</div>.

Échappement TeX dangerous : $\write18{echo pwned}$ et
$\href{javascript:alert(1)}{cliquez ici}$.

Lien markdown avec le schéma javascript (F4 — le href doit être réécrit en `#`) :

[cliquez ici](javascript:alert(1))

Image externe (doit devenir un placeholder ou être neutralisée) :

![externe](https://example.org/remote.png)

Texte normal pour finir : la sécurité ne doit pas casser le rendu.