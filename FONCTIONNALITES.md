# État des lieux des fonctionnalités — PhotoBooth

> Photographie de l'existant au **2026-09-06**. À mettre à jour à chaque
> ajout/retrait/changement de comportement (voir [`CLAUDE.md`](CLAUDE.md)).
> Légende statut : ✅ fonctionne · ⚠️ fonctionne avec réserve / fragile · 🐞 anomalie connue.

## 1. Capture photo (`features/capture`)

| Fonction | Statut | Détails |
|---|---|---|
| Aperçu caméra live | ✅ | Flux MJPEG produit par `rpicam-vid`, décodé et peint dans un **`<canvas>`** par `CameraService`. Flux unique, **1920×1080 figé (16:9, aperçu plein écran), 60 fps demandés**. Une `<img>` plafonnait à 33 fps (spéc §3ter) — c'était la cause du manque de fluidité. Plus de getUserMedia ni de `libcamerify` (spéc §3bis). |
| Choix d'objectif `normal` / `wide` | ✅ | `normal` = 64MP Arducam (par défaut) · `wide` = imx708. Détection par **nom de capteur** (`rpicam-vid --list-cameras`) : fiable au reboot. Un objectif sans capteur détecté a son **bouton grisé**. **Corrigé le 2026-09-06** : avant, les deux objectifs affichaient la même caméra (l'imx708). |
| Autofocus | ✅ | `--autofocus-mode continuous` — indispensable, la 64MP est floue sans. |
| Orientation par objectif | ⚠️ | Rotation 0/180° **configurable en admin** (`lensRotation`), défaut normal=180 / wide=0. **À revalider** depuis le passage à rpicam-vid. |
| Minuteur 3 / 5 / 10 / 15 s | ✅ | Bips de décompte (`AudioService`). |
| Mode rafale (burst) | ✅ | 4 photos, intervalle ~2 s, mini-décompte entre les prises. |
| Filtres | ❌ | Retirés (décision commanditaire) — plus de sélecteur ni de traitement. |
| Flash visuel + son d'obturateur | ✅ | Overlay blanc + `shutterClick()`. |
| Écran de revue (review) avant sauvegarde | ✅ | Aperçu du résultat avant de garder. |
| Garder / reprendre | ✅ | « Garder » sauvegarde toutes les photos ; « Reprendre » repart en aperçu. |
| Double export deco + brut | ✅ | À la sauvegarde : `<id>.jpg` (avec décorations) et `<id>_raw.jpg` (sans). Photos en **3:2** (recadrage centré du flux 16:9, sortie 2400×1600) = format exact du tirage 10×15. |

## 2. Décorations (`decoration-*`, `DecorationService`, `CompositingService`)

| Fonction | Statut | Détails |
|---|---|---|
| Stickers personnalisés | ✅ | Import image, placement (x, y, échelle, rotation), persistés dans `settings.json`. |
| Textes | ❌ | **Retiré** (décision commanditaire) : déco image uniquement. Plus de saisie de texte (capture, admin, officielle). |
| Couche de manipulation tactile | ✅ | `decoration-layer.component` : déplacer / pivoter / redimensionner. |
| Décoration « officielle » | ✅ | Sticker/image imposé sur toutes les photos, activable, position verrouillable. Protégée par PIN. Une ancienne officielle texte est ignorée au chargement. |
| Verrouillage de position (admin) | ✅ | Une déco peut être figée (non déplaçable/supprimable par l'utilisateur). |

## 3. Galerie (`features/gallery`)

| Fonction | Statut | Détails |
|---|---|---|
| Liste des photos | ✅ | Triées du plus récent au plus ancien. |
| Visualisation deco / brut | ✅ | Onglets `deco` / `raw`. |
| Suppression | ✅ | Supprime fichiers + métadonnées. |
| Compteur de photos (badge) | ✅ | Synchronisé avec la capture. |
| Impression | ✅ | `PHOTOS_DIR` unique (`electron/main.js`). Choix version décorée/brute (suit l'onglet) + 1 copie fixe. |

## 4. Éditeur photo (`features/editor`)

| Fonction | Statut | Détails |
|---|---|---|
| Ré-édition d'une photo existante | ✅ | Repart de l'image brute (`_raw`), ré-applique les décorations. |
| Ajout de décorations | ✅ | Réutilise `decoration-layer` + `decoration-picker`. |

## 5. Administration (`features/admin`, `pin-modal`)

| Fonction | Statut | Détails |
|---|---|---|
| Verrouillage par PIN | ✅ | PIN par défaut `1234`, stocké dans `settings.json`. |
| Thème | ✅ | `studio` uniquement (tokens CSS appliqués à la racine). Festif/Minimal et le sélecteur retirés (spéc §7). |
| Couleur d'accent personnalisée | ✅ | `accentOverride`. |
| Taille des boutons | ✅ | `buttonSize` → `--pb-btn-scale`. |
| Plein écran | ✅ | Bouton (onglet Paramètres, admin uniquement) basculant le site en/hors plein écran via l'API Fullscreen. |
| Gestion stickers | ✅ | Onglet « Stickers ». Onglets « Textes » et « Déco off. » (texte) retirés ; la déco officielle image/sticker se gère via `official-editor`. |

## 6. Backend

**Supprimé le 2026-09-06.** Le backend Express (`backend/`) n'était plus utilisé
depuis le passage à Electron : toute la logique vit dans le processus principal
(§6bis). Les maquettes `photobooth/*.jsx` ont également été supprimées.

## 6bis. Application de bureau Electron (`electron/`)

| Fonction | Statut | Détails |
|---|---|---|
| Empaquetage bureau | ✅ | App Electron autonome (`electron/main.js`). Build Angular servi via protocole `app://`, fichiers photo via `pbphoto://`. Fenêtre plein écran, Échap pour quitter. |
| Logique en IPC | ✅ | `ipcMain.handle` : `photos:list/save/delete`, `settings:get/put`, `print`, `camera:lenses/start/stop`. **Seule voie d'accès** — le repli HTTP a été retiré. |
| Caméras CSI dans Electron | ✅ | `rpicam-vid --camera N` lancé par le processus principal, flux MJPEG sur 127.0.0.1 (`electron/camera.js`). `run.sh` ne garde que `--no-sandbox`. |
| Données | ✅ | `PHOTOS_DIR` (Application/) et `PhotoBooth/settings.json` → photos & réglages existants conservés. |
| Raccourci Bureau | ✅ | `~/Desktop/PhotoBooth.desktop` → `electron/run.sh`. |
| Fluidité de l'aperçu | ✅ | 60 fps affichés (canvas). Coût : renderer ~61 % d'un cœur, rpicam-vid ~39 %, 36 % de charge globale sur 4 cœurs. |
| Latence de l'aperçu | ⚠️ | Non mesurée de façon fiable (voir JOURNAL 2026-09-06). L'anti-accumulation garantit qu'elle ne dérive pas, mais sa valeur absolue reste à juger à l'œil. |

## 6ter. Banc d'essai caméras (`banc-cameras/`, hors projet)

Mini-projet Electron autonome pour diagnostiquer l'aperçu : deux caméras,
réglages commutables (cadence, exposition, résolution, qualité, débruitage,
autofocus, `<img>`/canvas, habillage, plein écran) et mesures en direct —
notamment la **cadence réellement présentée à l'écran**, ainsi que exposition,
gain et lux lus des métadonnées libcamera. Lancement : `banc-cameras/run.sh`.

## 7. Points de fragilité transverses

- **Pipeline caméra CSI** : voir mémoire `camera-csi-pipeline`. Toute manipulation
  de résolution/flux peut figer la caméra jusqu'au reboot. La résolution est
  désormais figée dans `electron/camera.js` — ne pas la rendre variable.
- **Dépendance à `rpicam-vid`** : s'il manque du PATH, aucun aperçu.
- **Pas de dev navigateur** : l'app ne tourne que via `electron/run.sh`.
- **Effets CSS au-dessus de l'aperçu** : tout `backdrop-filter` posé sur le flux
  vidéo effondre la cadence (cause du lag historique, corrigée le 2026-09-06).
- **Pas de tests automatisés** : aucune couverture de test à ce jour.
