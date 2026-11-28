# Spécification logicielle — PhotoBooth

> **But** : décrire le comportement *attendu* du logiciel pour servir de contrat
> et éviter les dérives. Avant toute modification de comportement, consulter la
> section concernée (voir [`CLAUDE.md`](CLAUDE.md), règle n°2).
>
> Statut du document : **brouillon — à affiner ensemble**. Les sections marquées
> 🔧 sont à discuter/décider. L'existant est décrit dans [`FONCTIONNALITES.md`](FONCTIONNALITES.md).

## 0. Contexte & matériel

- Borne photo sur **Raspberry Pi** (libcamera / rp1-cfe), écran tactile.
- Deux caméras CSI : **64MP Arducam Hawkeye** (objectif `normal`, par défaut,
  montée à l'envers → rotation 180°) et **imx708** (objectif `wide`).
- Imprimante : Canon SELPHY CP1500 via CUPS (`lp`).
- Usage : événementiel (mariages, fêtes) — utilisateurs non techniques.

## 1. Principes directeurs (invariants)

Ces règles ne doivent pas être violées sans décision explicite :

1. **WYSIWYG 3:2** — *(révisé le 2026-09-06, remplace la règle « WYSIWYG 4:3 »)*
   la photo finale est en **3:2**, soit le rapport exact du tirage 10×15 : plus
   aucun rognage à l'impression. L'aperçu est en **16:9 plein écran, sans bandes
   noires** ; un **cadre orange** y délimite le 3:2 réellement enregistré et
   imprimé. Ce qui déborde à gauche et à droite est visible mais n'est pas gardé
   — c'est délibéré, pour voir qui entre dans le champ.
2. **Stabilité caméra avant tout** — flux caméra **unique**, **résolution fixe**,
   capture depuis le flux live. Interdit : changer la résolution en cours de flux,
   recréer le flux en boucle, basculer en still mode. (Cause de blocage matériel.)
3. **Simplicité d'usage** — parcours sans friction pour un invité : aperçu →
   déclencher → revue → garder/imprimer. Les réglages avancés sont derrière le PIN admin.
4. **Persistance fiable** — une photo « gardée » ne doit jamais être perdue ;
   métadonnées et fichiers cohérents.

## 2. Parcours utilisateur (nominal)

1. **Aperçu** : caméra live, choix objectif / minuteur / mode.
2. **Déclenchement** : décompte sonore → capture (simple ou rafale ×4).
3. **Revue** : aperçu du résultat.
4. **Décision** : *Garder* (sauvegarde deco + brut) ou *Reprendre*.
5. **Galerie** : revoir, ré-éditer, supprimer, imprimer.

## 3. Caméra

| Aspect | Spécifié |
|---|---|
| Source du flux | **`rpicam-vid --camera N`** piloté par le processus principal, servi en MJPEG sur 127.0.0.1. **Pas de getUserMedia, pas de `libcamerify`** (voir §3bis) |
| Affichage | **`<canvas>`** : le renderer lit le flux, décode (`createImageBitmap`) et peint. **Pas d'`<img>`** — elle plafonne à 33 images/s (voir §3ter) |
| Identification des capteurs | Par **nom de capteur** (`rpicam-vid --list-cameras`) : `arducam_64mp`→`normal`, `imx708`→`wide` |
| Objectif par défaut | `normal` (64MP) |
| Choix objectif | **Visible par l'invité** sur l'aperçu (bascule normal/wide libre) |
| Résolution | **1920×1080 (16:9) figée pour les deux objectifs** (2026-09-06 ; avant : 1280×960). Mesuré capteur par capteur avant bascule : à cette résolution la **hauteur du champ est identique** au 4:3 et la largeur augmente (×1,34 sur l'arducam, davantage sur l'imx708, 16:9 natif). |
| Cadence | **60 fps** (`--framerate` explicite : sans lui rpicam-vid retombe à 30) |
| Latence | Aucune mise en file : seule la dernière image reçue est décodée, les autres sont abandonnées |
| Autofocus | Continu (`--autofocus-mode continuous`) — sans lui la 64MP reste floue |
| Rotation | `normal` retournée 180° (aperçu + capture), configurable en admin |
| Zoom | **Réglage admin fixe** par objectif (l'invité ne le modifie pas) ; défaut 1:1 |
| Capture | `captureFrame()` depuis le flux live, recadrage centré pour zoom |
| Interdits | Changer la résolution en cours de flux, stop/start répétés, still mode |

> ⚠️ **Orientation** : rotation 0/180° configurable par objectif en admin
> (`lensRotation`). **À revalider depuis le passage à rpicam-vid** (2026-09-06) :
> l'orientation native peut différer de celle que produisait getUserMedia.

## 3bis. Pourquoi le flux ne passe plus par getUserMedia

> Décision 2026-09-06, à ne pas défaire sans relire ce qui suit.

Les capteurs sont des caméras CSI pilotées par libcamera. Pour que `getUserMedia`
les voie, la borne passait par `libcamerify` (couche de compatibilité V4L2).
**Cette couche n'expose qu'UN SEUL capteur** : Chromium énumérait 22 « caméras »
aux libellés tous identiques et tronqués à 31 caractères
(`/base/axi/pcie@1000120000/rp1/i`), qui sont des alias du même flux.

Preuve mesurée : l'écart moyen entre deux nœuds prétendument distincts (MAE
**1,06**) est **inférieur au bruit d'un même capteur entre deux prises** (MAE
**2,12**) — c'est la même source.

Conséquence : quel que soit l'objectif choisi, la borne affichait toujours
l'imx708 (le grand angle) et la 64MP était **inaccessible**. Aucun correctif
côté frontend n'était possible — d'où le pilotage direct de libcamera.

## 3ter. Pourquoi l'aperçu est peint dans un canvas

> Décision 2026-09-06, mesurée. Ne pas repasser à une `<img>`.

Pointer une `<img>` sur le flux MJPEG **plafonne à ~33 images/s affichées**, alors
que le décodage d'une image ne coûte que **6,8 ms** (soit un plafond théorique de
148 fps). Le goulot est le pipeline de rafraîchissement de l'`<img>` dans
Chromium. Ont été testés sans effet : la résolution (640×480 plafonne aussi à 40),
les plateformes (Wayland, X11), les flags GPU (`--disable-gpu`,
`--disable-gpu-compositing`, `--use-gl=egl`), les transforms CSS.

En décodant nous-mêmes et en peignant dans un `<canvas>` : **60 fps affichés
contre 33**, à flux et coût CPU identiques.

Corollaires à préserver :
- Le `fetch` du flux exige `Access-Control-Allow-Origin` (origine `app://local`).
- Ne jamais mettre les images en file : garder la dernière, jeter le reste.
- `captureFrame()` lit le canvas d'aperçu — ce que l'invité voit est ce qu'il obtient.

## 3quater. Pas de flou d'arrière-plan au-dessus de l'aperçu

> Cause racine du lag, trouvée et vérifiée le 2026-09-06. Ne pas revenir dessus.

Les panneaux de l'interface sont posés **au-dessus du flux caméra**. Leur donner
un `backdrop-filter: blur(...)` oblige le compositeur à recopier la zone située
derrière puis à y appliquer un flou gaussien **à chaque image du flux** (60/s).
Sur un Raspberry Pi, c'est le poste de coût dominant.

Preuve : un banc Electron minimal (`banc-cameras/`, même technologie) est
parfaitement fluide ; en lui ajoutant les mêmes panneaux, la cadence s'effondre
avec le flou et reste intacte sans lui.

Règle : `--pb-glass-blur` reste `none`, et les fonds sont opacifiés
(`--pb-glass: rgba(20,20,22,0.78)`) pour rester lisibles.

⚠️ **Le point d'application est `theme.service.ts`** (`glassBlur`, `glass`), pas
`styles.scss` : le service pose les tokens en style **inline sur `<html>`**, ce
qui écrase le `:root` du SCSS. Corriger le SCSS seul est sans effet — vérifier
le style **calculé**, pas les sources. Attention aussi aux `backdrop-filter`
écrits dans les `styles: []` **inline des composants TypeScript**
(cas de `pin-modal.component.ts`), invisibles à une recherche sur `.scss`. La règle vaut aussi
pour la galerie, l'admin et l'éditeur : ils se superposent à la capture, qui
reste montée, donc le flux tourne derrière eux.

## 4. Capture & rafale

- Minuteurs autorisés : **3, 5, 10 s** (15 s retiré).
- Rafale : **4 photos** (figé), intervalle ~2 s, mini-décompte 2 s entre prises.
- Chaque capture produit deux JPEG (qualité 0.95) : avec décorations + brut.

## 5. Filtres

- **Aucun filtre.** La fonctionnalité de filtres a été retirée (décision
  commanditaire). Pas de sélecteur en aperçu, en revue ni à la ré-édition ;
  les photos sont enregistrées telles quelles (décorations uniquement).

## 6. Décorations

- Types : `sticker`, `image`. **Le texte a été retiré** (décision commanditaire) :
  seules les décorations image sont disponibles. Pas de saisie de texte en capture,
  en admin ni en déco officielle.
- Position en **% du canvas** (indépendante de la résolution de sortie).
- **Création réservée à l'admin** : l'admin importe/configure les stickers ;
  l'invité ne fait que **les utiliser** (placer ceux mis à disposition). L'invité
  n'importe pas ses propres images.
- **Manipulation par l'invité** : libre (déplacer / pivoter / redimensionner /
  supprimer) **sauf** les éléments verrouillés par l'admin.
- Décoration **officielle** : configurée par l'admin (protégée par PIN), position
  **verrouillée**. Particularité : l'**invité peut choisir de l'afficher ou non**
  sur sa photo (visibilité à sa main, mais pas le positionnement).
- Persistance : stickers et déco officielle dans `settings.json`. Au chargement,
  une déco officielle enregistrée en ancien type `text` est ignorée (traitée comme
  absente).

## 7. Stockage & format de sortie

| Élément | Spécifié | État actuel |
|---|---|---|
| Dossier photos | unique, **configurable depuis l'admin**, source de vérité unique du processus principal | ⚠️ codé en dur (`PHOTOS_DIR`, voir §10 #8) |
| Nommage | `<uuid>.jpg` (deco) + `<uuid>_raw.jpg` (brut) | ✅ |
| Métadonnées | `metadata.json` : id, filename, filenameRaw, createdAt, printed | ✅ |
| Sortie | **3:2** — recadrage centré du flux (1620×1080 utiles, ré-échantillonné à 2400×1600 par `composePhoto`), soit ~274 dpi réels en tirage 10×15 contre 215 avant | ✅ 2026-09-06 |
| **Rétention** | Pas de limite auto. **Purge manuelle en admin** : « tout effacer » et/ou « effacer avant une date ». | 🔧 à implémenter |

## 7bis. Galerie & ré-édition

- **Suppression** : réservée à l'**admin** (PIN requis). L'invité ne peut pas
  supprimer une photo. *(Divergence avec l'actuel : aujourd'hui n'importe qui peut
  supprimer — à corriger.)*
- **Ré-édition** d'une photo sauvegardée (filtre/déco) : **non destructive**.
  L'original (brut `_raw`) est conservé ; l'édition produit une **nouvelle photo**
  ajoutée à la galerie. *(Divergence possible avec l'actuel — à vérifier/corriger.)*
- Visualisation deco / brut conservée (onglets).

## 8. Impression

- Via `lp -d <PRINTER_NAME> -n <copies> <fichier>`.
- **Choix de la version à imprimer** : décorée (`<id>.jpg`) **ou** brute (`<id>_raw.jpg`).
- **Copies** : **toujours 1** (pas de sélecteur de copies).
- Au succès : marquer `printed = true` dans les métadonnées.
- ✅ Un seul `PHOTOS_DIR`, défini dans `electron/main.js` et partagé par toutes
  les opérations (l'ancienne divergence `photos.ts`/`print.ts` a disparu avec le
  backend Express, supprimé le 2026-09-06).

## 9. Administration

- Accès par **PIN** (défaut `1234`, modifiable, stocké en clair dans `settings.json` —
  acceptable pour une borne locale hors-ligne). **Changement du PIN imposé à la
  première configuration.**
- **Thème** : on conserve **uniquement `studio`**. Festif et Minimal sont retirés
  (plus de sélecteur de thème). *(Divergence avec l'actuel — à nettoyer.)*
- Réglages : accent, taille boutons, **zoom par objectif**, **dossier de
  stockage des photos**, gestion des stickers et de la déco officielle (image).
- **Purge des photos** : « tout effacer » et/ou « effacer avant une date ».

## 10. Écarts spéc ↔ existant à résorber

Issus de la revue du 2026-06-25 (par ordre suggéré de priorité) :

1. ✅ **Chemin photos divergent** → résolu : `PHOTOS_DIR` unique dans
   `electron/main.js`. *(Reste à faire : le rendre réglable en admin — #8.)*
2. ⚠️ **Orientation caméra** : rotation configurable par objectif (0/180°) en admin
   (`lensRotation`). **À revalider** depuis le passage à rpicam-vid (§3).
3. ✅ **Impression** : choix décorée/brute (suit l'onglet galerie) + 1 copie fixe.
4. **Suppression galerie** : restreindre à l'admin (PIN).
5. **Ré-édition non destructive** : créer une nouvelle photo, conserver l'original.
6. ✅ **Rotation/zoom admin** : rotation faite (#2). *Zoom admin fixe* encore à faire.
7. ✅ **Thèmes** : `studio` seul, sélecteur retiré.
8. **Dossier de stockage configurable** en admin (au lieu du chemin en dur).
9. **Purge admin** des photos (tout / avant date).
10. **Minuteurs** : retirer 15 s (garder 3/5/10).
11. **Forcer le changement de PIN** à la première configuration.
12. **Aucun test automatisé** (dette transverse).
13. ✅ **Sélection d'objectif inopérante** (la 64MP était inaccessible) → résolu
    le 2026-09-06 par le pilotage direct de libcamera (§3bis).

## 11. Hors périmètre (non-objectifs)

- Pas de cloud / pas d'upload externe (borne locale).
- Pas de gestion multi-utilisateurs / comptes.
- 🔧 *À confirmer avec le commanditaire.*

## 12. Empaquetage en application de bureau (Electron)

> Décision 2026-06-27 : la borne est livrée comme **application de bureau
> Electron autonome**, sans serveur Node/Express ni API HTTP séparés.

- **Autonomie** : le processus principal Electron répond lui-même aux opérations
  (photos, réglages, impression, **caméra**) via **IPC** (`ipcMain.handle`),
  exposées au renderer par un preload sécurisé (`window.photobooth`,
  contextIsolation). Plus aucune API HTTP applicative.
- **Opérations exposées** : `getPhotos`, `savePhoto`, `deletePhoto`,
  `getSettings`, `saveSettings`, `print`, `cameraLenses`, `cameraStart`,
  `cameraStop`. Le repli HTTP de `StorageService` a été **retiré** le 2026-09-06 :
  le pont Electron est la seule voie d'accès (le dev navigateur seul ne
  fonctionne donc plus).
- **Données** : `PHOTOS_DIR` (dossier `Application/`) et
  **`PhotoBooth/settings.json`** (déplacé depuis `backend/` le 2026-09-06, même
  contenu).
- **Caméra (invariant matériel)** : les capteurs sont CSI/libcamera, pilotés
  directement par `rpicam-vid` (§3 et §3bis). `run.sh` ne garde que
  **`--no-sandbox`** : `libcamerify` et `--no-zygote` ont été retirés le
  2026-09-06 (ce dernier ne servait qu'à contourner le crash GPU causé par le
  LD_PRELOAD de `libcamerify`).
- **Latence vidéo** : traitée par la résolution du flux. Validée à 1280×960 le
  2026-09-06 ; le flux est passé à **1920×1080** le même jour (aperçu plein
  écran) — 2,25× plus de pixels à décoder, **fluidité à revalider sur le
  matériel**.
- **Backend Express** : ✅ **supprimé** le 2026-09-06 (`backend/`), ainsi que les
  maquettes `photobooth/`.
