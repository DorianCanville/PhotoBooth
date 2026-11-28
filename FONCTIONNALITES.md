# État des lieux des fonctionnalités — PhotoBooth

> Photographie de l'existant au **2026-11-28** (mise à jour). À mettre à jour à chaque
> ajout/retrait/changement de comportement (voir [`CLAUDE.md`](CLAUDE.md)).
> Légende statut : ✅ fonctionne · ⚠️ fonctionne avec réserve / fragile · 🐞 anomalie connue.

## 1. Capture photo (`features/capture`)

| Fonction | Statut | Détails |
|---|---|---|
| Aperçu caméra live | ✅ | Flux unique, résolution fixe par objectif. Aperçu dans un **cadre 4:3 centré** (bandes noires, WYSIWYG) : le grand-angle 16:9 est affiché rogné au centre 4:3, comme la photo. Le calque de décos épouse ce cadre. |
| Choix d'objectif `normal` / `wide` | ✅ | `normal` = 64MP Arducam (par défaut) · `wide` = imx708. Détection par libellé puis par ordre d'énumération. Changements sérialisés ; ignorés si même objectif ou flux en (ré)ouverture. |
| Orientation par objectif | ✅ | Rotation 0/180° **configurable en admin** (`lensRotation`), défaut normal=180 / wide=0. Aperçu + capture. |
| Minuteur 3 / 5 / 10 s | ✅ | Bips de décompte (`AudioService`). 15 s retiré (spéc §4). |
| Mode rafale (burst) | ✅ | 4 photos, intervalle ~2 s, mini-décompte entre les prises. |
| Filtres | ❌ | Retirés (décision commanditaire) — plus de sélecteur ni de traitement. |
| Flash visuel + son d'obturateur | ✅ | Overlay blanc + `shutterClick()`. |
| Écran de revue (review) avant sauvegarde | ✅ | Aperçu du résultat avant de garder. |
| Garder / reprendre | ✅ | « Garder » sauvegarde toutes les photos ; « Refaire » repart en aperçu. Boutons verrouillés pendant l'enregistrement (anti double-tap). |
| Revue après capture | ✅ | Photo 4:3 la plus grande possible (unités cq, sans défilement). Rafale : grille 2×2 ; toucher une photo l'agrandit, « Retour » revient à la grille ; les boutons s'appliquent aux 4. |
| Garder & imprimer | ✅ | Sauvegarde puis imprime la version décorée de chaque photo (1 copie). Si l'impression échoue, la photo reste enregistrée et un message s'affiche. |
| Double export deco + brut + miniature | ✅ | À la sauvegarde : `<id>.jpg` (avec décorations), `<id>_raw.jpg` (sans) et `<id>_thumb.jpg` (miniature 480×360). Encodage `toBlob` asynchrone, envoi multipart. |

## 2. Décorations (`decoration-*`, `DecorationService`, `CompositingService`)

| Fonction | Statut | Détails |
|---|---|---|
| Stickers personnalisés | ✅ | Import image, placement (x, y, échelle, rotation), persistés dans `settings.json`. |
| Textes enregistrés | ✅ | Objets riches : police, graisse, couleur, fond. Migration depuis ancien format `string[]`. |
| Couche de manipulation tactile | ✅ | `decoration-layer.component` : déplacer / pivoter / redimensionner. |
| Décoration « officielle » | ✅ | Sticker/texte/image imposé sur toutes les photos, activable, position verrouillable. Protégée par PIN. |
| Verrouillage de position (admin) | ✅ | Une déco peut être figée (non déplaçable/supprimable par l'utilisateur). |

## 3. Galerie (`features/gallery`)

| Fonction | Statut | Détails |
|---|---|---|
| Liste des photos | ✅ | Galerie PLEIN ÉCRAN (fondu/translation), en-tête sur une ligne (titre, compteurs, onglets, fermer), grille `auto-fill minmax(280px,1fr)` de tuiles 4:3 uniformes (div à ratio explicite + img absolue `cover`), miniatures, chargement paresseux. |
| Visualisation deco / brut | ✅ | Onglets `deco` / `raw`. Visionneuse plein écran : image maximale, précédent/suivant + balayage tactile, imprimer (état « Impression… » par photo, badge « imprimée » mis à jour sans rechargement), éditer, supprimer. |
| Suppression | ✅ | Supprime fichiers + métadonnées. |
| Compteur de photos (badge) | ✅ | Synchronisé avec la capture. |
| Impression | ✅ | Chemin partagé (`backend/src/config.ts`). Choix version décorée/brute (suit l'onglet) + 1 copie fixe. Aussi déclenchable depuis l'écran de revue (« Garder & imprimer »). |
| Fiabilité impression | ✅ | Avant chaque job : `lpstat` ; si la file CUPS est arrêtée/n'accepte plus, `cupsenable`/`cupsaccept` automatiques (erreur claire si droits insuffisants). L'id du job est renvoyé. `GET /api/print/status` + `POST /api/print/reset`. Après impression, le front surveille la file ~60 s et affiche « Imprimante arrêtée : … » ou « N impressions en attente ». Admin : bloc « Imprimante » + « Débloquer la file ». Installation Pi : voir `INSTALL.md`. |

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
| Gestion stickers / textes / déco officielle | ✅ | Onglets dédiés. |

## 6. Backend (`backend/src`)

| Endpoint | Statut | Détails |
|---|---|---|
| `GET /api/photos` | ✅ | Liste des métadonnées. |
| `POST /api/photos` | ✅ | Multipart (`deco`, `raw`, `thumb`) via `multer` ; écriture atomique. |
| `GET /api/photos/:id/file` | ✅ | Fichier d'une photo. |
| `DELETE /api/photos/:id` | ✅ | Supprime fichiers + métadonnées. |
| `GET/PUT /api/settings` | ✅ | Lecture/écriture `settings.json` (merge avec défauts). |
| `POST /api/print` | ✅ | `lp -d <PRINTER_NAME> -n 1` ; marque `printed` après relecture des métadonnées. |
| Service du build Angular en prod | ✅ | Sert `frontend/dist/frontend/browser` si présent. Lancement : `npm run start:prod` (build prod + backend). |
| Persistance JSON | ✅ | `metadata.json` / `settings.json` : écriture atomique (`.tmp`+rename), copie `.corrupt-<date>` si illisible (`backend/src/jsonStore.ts`). |

## 7. Points de fragilité transverses

- **Pipeline caméra CSI** : voir mémoire `camera-csi-pipeline`. Toute manipulation
  de résolution/flux peut figer la caméra jusqu'au reboot.
- **Chemins de stockage** : source unique `backend/src/config.ts` (l'ancienne divergence `photos.ts`/`print.ts` est résolue).
- **Performance (Pi)** : plus de `backdrop-filter` ; calque de décos en rAF ; mesure possible avec `?fps=1` (compteur FPS en haut à gauche).
- **Polices** : auto-hébergées (`@fontsource`), fonctionne hors-ligne ; API en chemin relatif `/api` (proxy dev `frontend/proxy.conf.json`).
- **Pas de tests automatisés** : aucune couverture de test à ce jour.
