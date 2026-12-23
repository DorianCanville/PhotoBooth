# État des lieux des fonctionnalités — PhotoBooth

> Photographie de l'existant au **2026-11-28** (fusion `main` → `CANON`, passage au Canon EOS R10). À mettre à jour à chaque
> ajout/retrait/changement de comportement (voir [`CLAUDE.md`](CLAUDE.md)).
> Légende statut : ✅ fonctionne · ⚠️ fonctionne avec réserve / fragile · 🐞 anomalie connue.

## 1. Capture photo (`features/capture`)

| Fonction | Statut | Détails |
|---|---|---|
| Aperçu caméra live | ✅ *(testé le 2026-12-06 : 60 i/s en 1080p)* | **Canon EOS R10 → sortie HDMI → boîtier de capture Guermok (UVC, USB 3.0)**, lu par **`getUserMedia` dans un `<video>`** 1920×1080 @ 60, `object-fit: cover` dans le cadre 3:2 (centre 3:2 du 16:9 du R10). MJPEG par défaut ; YUYV non compressé en option (`PB_YUYV=1` : +46 % de détail, ~52 i/s, mais réinitialisations USB du boîtier constatées). Boîtier absent/réinitialisé : nouvel essai chaque seconde pendant 10 s avant le secours USB. **Aperçu plein écran ou carte exacte** (réglage admin « Aperçu plein écran », défaut oui ; toujours carte exacte en édition d'une déco). **Cadre plein écran** (2026-12-10) : 1920×1280, plus de bandes noires, ~8 % haut/bas hors écran mais imprimés. Masqué (« Connexion… ») tant qu'aucune image valide n'est arrivée (~5 s de calage). **Secours** : 25 s sans image HDMI ou boîtier absent → live view USB `gphoto2` dans un `<canvas>` + pastille « ⚠ Aperçu USB ». Cadre 3:2 entre les barres, jamais recouvert, partagé avec le calque de décos (WYSIWYG). Aucun miroir. AF continu de l'appareil activé automatiquement. |
| Déclenchement réel | ✅ *(à tester dans la borne)* | Fin du décompte (« 0 ») → déclenchement USB `eosremoterelease=Immediate` (24 MP, timeout 10 s). Aperçu HDMI **non coupé** (noir ~0,25 s à l'obturation) ; en secours USB, live view suspendu puis relancé. Indicateur « Développement… ». |
| Photo de secours | ✅ *(à tester)* | Si l'appareil échoue : photo depuis la dernière image de l'aperçu + message traduit (« Appareil occupé », « ne répond pas »…, spéc §13.5) affiché en revue. |
| Orientation | ✅ | **Rotation retirée** (2026-12-10) : appareil toujours à l'endroit. **Aperçu en miroir** (2026-12-23), photo et tirage à l'endroit. **Zoom de recadrage retiré** (2026-12-10) : image entière (le bandeau « Pas de carte » du R10 n'est plus masqué → carte SD dans l'appareil). |
| ~~Choix d'objectif / caméras CSI~~ | 🗑️ | Retiré le 2026-11-28 (Arducam 64MP + imx708, `rpicam-vid`, calibration AF). |
| Minuteur 3 / 5 / 10 s | ✅ | Bips de décompte (`AudioService`), synchronisés avec les chiffres ; volumes décompte / déclencheur dans Réglages → « Son » *(2026-12-23)*. 15 s retiré (spéc §4). |
| Mode rafale = **photomaton** | ✅ *(2026-12-10)* | 4 photos, intervalle ~2 s, mini-décompte entre les prises, **sans décoration** (bouton et calque masqués). Assemblées en **une carte 2×2** (`composeMontage`) : fond blanc, marges 3 mm, 2,5 mm entre les photos, coins arrondis 2 mm, grille calculée dans la zone visible de la carte. Chaque prise réduite aussitôt à sa case (1760×1155). Galerie / impression : une seule photo ; export : montage dans `avec-deco/`, 4 originaux dans `sans-deco/` (`-1` à `-4`). |
| Filtres | ❌ | Retirés (décision commanditaire) — plus de sélecteur ni de traitement. |
| Flash visuel + son d'obturateur | ✅ | Écran **blanc dès l'ordre de déclenchement (fin du décompte), tenu jusqu'à l'arrivée de la photo** (0,8 s min, 3 s max, + 250 ms ; ~2,2-2,9 s mesurés), puis fondu 0,3 s : cache les infos que le R10 incruste sur le HDMI pendant la prise (2026-12-10). Son d'obturateur à l'obturation (0,7 s). |
| Écran de revue (review) avant sauvegarde | ✅ | Aperçu du résultat avant de garder. |
| Garder / reprendre | ✅ | « Garder » sauvegarde toutes les photos ; « Refaire » repart en aperçu. Boutons verrouillés pendant l'enregistrement (anti double-tap). |
| Revue après capture | ✅ *(2026-12-21)* | **Carte exacte** : zone imprimée MESURÉE (rapport ≈ 1,526) — ce qui sort sur le papier, photomaton compris ; photo simple ≈ entière (0,8 mm rognés en haut/bas). Une seule image (plus de grille 2×2 ni de zoom). |
| Garder & imprimer | ✅ | Sauvegarde puis imprime la version décorée de chaque photo (1 copie) ; s'arrête au premier refus de l'imprimante avec le message CUPS réel. La photo reste enregistrée. |
| Stockage / clé USB | ✅ *(2026-12-23)* | Réglages → **Stockage** : place libre, et choix du stockage **lu et écrit** : PC (Bureau) / Clé USB (rien sur le PC) / Les deux (galerie lue sur le PC). Clé absente ou pleine → PC + alerte ; clé **débranchée ou éjectée → le réglage repasse sur PC**. « Copier depuis le PC » **par soirée**, puis « Supprimer du PC ? » (chaque photo comparée avant suppression). « Éjecter », « Formater » (exFAT, maintenir 2 s). `electron/library.js` (photos), `electron/usb.js` (clé). |
| Dossier photos par journée | ✅ *(unique stockage depuis le 2026-12-23)* | `Photos PhotoBooth/<AAAA-MM-JJ>/avec-deco/` et `…/sans-deco/` (photo prise sans déco : seulement `sans-deco/`, pas de bascule en galerie), journée **de midi à midi**. La **galerie lit ce dossier** : supprimer en galerie supprime le fichier. `.photobooth/` : états d'impression et miniatures. |
| Démarrage automatique | ✅ *(2026-12-10)* | Lancée à l'ouverture de session (autologin) par `~/.config/autostart/photobooth.desktop`, 8 s après ; journal `~/.cache/photobooth.log`. Instance unique : une 2e (icône du bureau) se ferme et remet la 1re au premier plan. |
| Double export deco + brut + miniature | ✅ | `<id>.jpg` (décorée), `<id>_raw.jpg` (brute), `<id>_thumb.jpg` (miniature 480×320 de la décorée), `<id>_thumbraw.jpg` (miniature du brut). Miniatures manquantes des anciennes photos générées en tâche de fond (`ThumbnailService`). **3:2**, jusqu'à 4000×2667 depuis le Canon. Encodage `toBlob` asynchrone, envoi en **binaire par IPC** (sans base64). |

## 2. Décoration officielle (`decoration-layer`, `DecorationService`, `CompositingService`)

> Refonte du 2026-12-10 (spéc §6) : **plus aucun sticker**, une seule décoration.

| Fonction | Statut | Détails |
|---|---|---|
| Décorations officielles | ✅ *(plusieurs depuis le 2026-12-10)* | Une ou **plusieurs** images (logos, cadres…) ajoutées par l'admin (Réglages → **Affichage et déco** : ajouter, éditer, supprimer avec confirmation). **« Éditer »** *(2026-12-23)* ouvre l'aperçu avec cette seule déco modifiable, les autres estompées et verrouillées : glisser, poignées ⟳ / ↘, barre du bas (taille, rotation, « Centrer et redresser »). « Terminer » en haut à gauche. `settings.json` : `officialDecos` (liste) + `officialDecoMandatory` ; l'ancien `officialDeco` est repris automatiquement. |
| Dossier des décos | ✅ *(2026-12-23)* | `~/Desktop/Décos PhotoBooth/` (créé au démarrage) : « + Ajouter une image » montre ses vignettes dans la borne (IPC `deco:list` / `deco:read`, PNG/JPEG/WebP/GIF/SVG) ; « Autre dossier… » = boîte native (`deco:pick`). |
| Obligatoires / facultatives | ✅ | **Une seule règle pour toutes** : réglage admin « Obligatoires » (`officialDecoMandatory`). Oui : toujours affichées, pas de bouton invité. Non : bouton rond icône seule (✦) à gauche de la barre du bas, affiche/retire **toutes** les décos ; revient à « affichées » après chaque prise. Jamais en rafale ×4. |
| Visible pendant le décompte | ✅ | L'invité pose avec ; masquée en revue seulement. Sur la photo si affichée au déclenchement. |
| ~~Stickers / textes / verrouillage~~ | 🗑️ | Retirés (2026-12-10 : stickers, sélecteur, placement admin ; textes avant). `customStickers` de `settings.json` ignoré. |

## 3. Galerie (`features/gallery`)

| Fonction | Statut | Détails |
|---|---|---|
| Liste des photos | ✅ | Galerie PLEIN ÉCRAN (fondu/translation), en-tête sur une ligne (titre, compteurs, fermer), grille `auto-fill minmax(280px,1fr)` de tuiles 4:3 uniformes (div à ratio explicite + img absolue `cover`), miniatures 480×320 (jamais le JPEG plein dans la grille), chargement paresseux. Peinture de l'aperçu caméra suspendue tant que la galerie est ouverte (fluidité du défilement). |
| Visualisation deco / brut | ✅ | Grille : version décorée si elle existe, sans onglets *(2026-12-23)* ; bascule avec / sans déco dans la visionneuse seulement. Visionneuse plein écran : image maximale, précédent/suivant + balayage tactile, imprimer (état « Impression… » par photo, badge « imprimée » mis à jour sans rechargement), éditer, supprimer. |
| Suppression | ✅ | Avec confirmation (miniature, Annuler / Supprimer) *(2026-12-23)*. Efface les fichiers du stockage lu. Restes des photos supprimées à la main (miniatures, ligne d'index) retirés au démarrage. |
| Compteur de photos (badge) | ✅ | Synchronisé avec la capture. |
| Impression | ✅ | *(Validée sur papier par l'utilisateur le 2026-12-23, photo simple avec déco ; Rafale ×4 pas encore testée.)* **Recentrée** *(2026-12-21)* : la SELPHY décale l'image (13,5 mm perdus à gauche, 0,5 à droite, 5,5 en haut/bas, mesuré) ; photo simple → page composée à l'envoi, photo posée sur la zone visible (fichier temporaire) ; photomaton → grille déjà placée. Choix version décorée/brute (suit l'onglet) + 1 copie fixe. Aussi depuis la revue (« Garder & imprimer »). |
| Fiabilité impression | ✅ | Bouton « Impression en cours… » bloqué tant que la photo est dans la file *(2026-12-23)*. `electron/printer.js` : vérifie l'état avant d'empiler, déduplique, suit le travail jusqu'à sa sortie réelle (`printed` seulement à ce moment). Bandeau d'état en galerie, surveillance après envoi (`PrintWatchService`), onglet Imprimante en admin (vider / réactiver). |

## 4. ~~Éditeur photo~~

🗑️ Retiré le 2026-12-10 avec les stickers (il ne servait qu'à en ajouter) ; plus de bouton « Éditer » en galerie.

## 5. Administration (`features/admin`)

| Fonction | Statut | Détails |
|---|---|---|
| Accès aux réglages | ✅ *(2026-12-21)* | **Sans code** : petite icône ⚙ en haut à gauche → panneau des réglages, menu à gauche (Affichage et déco, Appareil photo, Imprimante), réglages enregistrés dès qu'on les touche *(refondu le 2026-12-23)*. N'active plus le déplacement des décos. Code PIN et `pin-modal` supprimés (`adminPin` ignoré). |
| Thème | ✅ | `studio` uniquement (tokens CSS appliqués à la racine). Festif/Minimal et le sélecteur retirés (spéc §7). |
| ~~Couleur d'accent personnalisée~~ | 🗑️ | Retirée le 2026-12-23 (demande) ; couleur du thème, `accentOverride` ignoré. |
| Décorations officielles | ✅ | Onglet « Affichage et déco » (2026-12-10, fusionné le 2026-12-23) : interrupteur « Décorations toujours sur la photo », cartes sur damier avec « Éditer » / « Supprimer », « + Ajouter une image ». Remplace l'onglet « Stickers » et `official-editor`. |

## 6. Backend

**Supprimé le 2026-09-06.** Le backend Express (`backend/`) n'était plus utilisé
depuis le passage à Electron : toute la logique vit dans le processus principal
(§6bis). Les maquettes `photobooth/*.jsx` ont également été supprimées.

## 6bis. Application de bureau Electron (`electron/`)

| Fonction | Statut | Détails |
|---|---|---|
| Empaquetage bureau | ✅ | App Electron autonome (`electron/main.js`). Build Angular servi via protocole `app://`, fichiers photo via `pbphoto://`. Fenêtre plein écran, Échap pour quitter. |
| Logique en IPC | ✅ | `ipcMain.handle` : `photos:list/save/delete`, `settings:get/put`, `print`, `printer:status/cancelAll/reset`, `camera:status/start/stop/capture`. **Seule voie d'accès** (backend Express supprimé). |
| Appareil Canon dans Electron | ✅ | `electron/camera.js` : photo USB (gphoto2) et live view USB de secours ; aucun processus d'aperçu en HDMI (le renderer lit le boîtier). Un seul `gphoto2` à la fois, 3 échecs de live view → arrêt + erreur (pas de boucle). Onglet admin « Appareil photo » (état, source de l'aperçu, « Revenir au HDMI », dernière erreur, Photo test). |
| Persistance JSON | ✅ | `metadata.json` / `settings.json` : écriture atomique (`.tmp`+rename), copie `.corrupt-<date>` si illisible. |
| Données | ✅ | Dossier `Photos PhotoBooth` (Bureau ou clé, `electron/library.js`) et `PhotoBooth/settings.json` → photos & réglages existants conservés. |
| Raccourci Bureau | ✅ | `~/Desktop/PhotoBooth.desktop` → `electron/run.sh`. |
| Fluidité de l'aperçu | ✅ | 60 i/s affichées en HDMI (mesuré le 2026-12-06, `PB_FPS=1`). Secours USB limité par l'appareil. |

## 6ter. Banc d'essai caméras (`banc-cameras/`, hors projet)

Mini-projet Electron conçu pour les caméras **CSI** (rpicam-vid) — n'est plus
représentatif depuis le passage au Canon. Reste utile pour la méthode de mesure
(cadence réellement présentée à l'écran).

## 7. Points de fragilité transverses

- **Pipeline caméra CSI** : voir mémoire `camera-csi-pipeline`. Toute manipulation
  de résolution/flux peut figer la caméra jusqu'au reboot *(historique CSI)*.
- **Appareil Canon** : `gphoto2` requis (`sudo apt install gphoto2`) ; l'auto-montage
  `gvfs-gphoto2-volume-monitor` verrouille l'appareil (« Appareil occupé ») → à masquer.
- **Pas de dev navigateur** : l'app ne tourne que via `electron/run.sh`.
- **Effets CSS au-dessus de l'aperçu** : tout `backdrop-filter` posé sur le flux
  effondre la cadence (cause du lag historique, corrigée le 2026-09-06).
- **Performance (Pi)** : calque de décos en rAF ; mesure possible avec `?fps=1`.
- **Polices** : auto-hébergées (`@fontsource`), fonctionne hors-ligne.
- **Pas de tests automatisés** : aucune couverture de test à ce jour.
