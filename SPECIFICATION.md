# Spécification logicielle — PhotoBooth

> **But** : décrire le comportement *attendu* du logiciel pour servir de contrat
> et éviter les dérives. Avant toute modification de comportement, consulter la
> section concernée (voir [`CLAUDE.md`](CLAUDE.md), règle n°2).
>
> Statut du document : **brouillon — à affiner ensemble**. Les sections marquées
> 🔧 sont à discuter/décider. L'existant est décrit dans [`FONCTIONNALITES.md`](FONCTIONNALITES.md).

## 0. Contexte & matériel

- Borne photo sur **Raspberry Pi 5**, écran tactile **1920×1080 (16:9)**
  *(constaté le 2026-12-06 ; la spéc parlait de 1024×768)*.
- Appareil photo : **Canon EOS R10**. **Aperçu par sa sortie HDMI** via un
  boîtier de capture USB 3.0 (Guermok / MS2130, UVC) ; **photo 24 MP par USB**
  (`gphoto2`). Live view USB = secours uniquement (§13, décision 2026-12-06).
  *(Les deux caméras CSI — Arducam 64MP + imx708 — ont été **retirées** le
  2026-11-28, code compris ; §3bis est conservé pour l'historique.)*
- Imprimante : Canon SELPHY CP1500 via CUPS (`lp`).
- Usage : événementiel (mariages, fêtes) — utilisateurs non techniques.

> ✅ **Décision commanditaire du 2026-11-28** : le Canon remplace les caméras
> CSI (§13 validée et implémentée en phase A, à tester sur le matériel).

## 1. Principes directeurs (invariants)

Ces règles ne doivent pas être violées sans décision explicite :

1. **Photo 3:2, carte exacte en revue, tirage recentré** — *(révisé le
   2026-12-21, décision commanditaire)* le fichier photo est en **3:2** (format
   natif du Canon et page d'impression de la SELPHY, 158,5 × 105,7 mm).
   **Zone réellement imprimée, MESURÉE le 2026-12-21** (carte test pleine page,
   1 couleur par mm, travail CUPS 32) : la SELPHY perd **13,5 mm à gauche,
   0,5 mm à droite, 5,5 mm en haut et en bas** de la page (±0,5 mm) — elle
   décale l'image vers la droite, pour **toutes** les impressions.
   Zone visible = 144,5 × 94,7 mm de page (rapport ≈ 1,526).
   **Recentrage** : la borne compense dans le fichier envoyé à l'imprimante.
   - **Photo simple** : page d'impression composée à l'envoi — page blanche
     où la photo 3:2 **couvre la zone visible, centrée dessus** (≈ 0,8 mm rognés
     en haut et en bas, rien sur les côtés). Le fichier enregistré (galerie,
     dossier Bureau) reste la photo entière.
   - **Photomaton** : grille placée dans la zone visible (§4) ; le fichier est
     déjà une page (drapeau `page`), imprimé tel quel.
   Source unique : `compositing.service.ts` (`PRINT_LOST_*_MM`, `VIS_*`), qui
   pose aussi les variables CSS `--pb-card-ratio`, `--pb-photo-*`,
   `--pb-print-*` au démarrage.
   *(Historique : 2026-12-10 carte 148 × 100 supposée centrée, puis décalage
   +5 mm mesuré sur un photomaton et appliqué au photomaton seulement.)*
   - **Revue** (« Tu la gardes ? ») : montre **exactement la zone imprimée**
     (rapport ≈ 1,526), photomaton compris.
   - **Aperçu en direct** : réglage admin **« Aperçu plein écran »**
     (`previewFullScreen`, défaut oui) — oui : cadre 3:2 en « cover » sur tout
     l'écran (pas de bandes, l'invité voit un peu moins haut que la carte) ;
     non : **carte exacte** sur toute la hauteur (≈ 1648 × 1080, bandes sur les
     côtés). En **édition d'une déco** l'aperçu est **toujours en carte exacte**, pour
     placer la décoration officielle au bon endroit.
   - Barres de boutons par-dessus l'image (fonds semi-opaques, **sans**
     `backdrop-filter`).
   *(Historique : 2026-11-28 cadre entre les barres ; 2026-12-06 cadre 3:2
   toute hauteur avec bandes ; 2026-12-10 matin « cover » partout.)*
2. **Stabilité caméra avant tout** — **un seul processus gphoto2** à la fois ;
   pas de relance en boucle (3 échecs → arrêt + message). Aperçu HDMI : il
   n'est **pas** interrompu par un déclenchement. Aperçu USB de secours : il
   est suspendu le temps d'un déclenchement. *(Les interdits CSI — résolution
   variable, stop/start en boucle, still mode — restent dans l'historique §3bis.)*
3. **Simplicité d'usage** — parcours sans friction pour un invité : aperçu →
   déclencher → revue → garder/imprimer. Les réglages avancés sont derrière une petite icône ⚙ (sans code depuis le 2026-12-21).
4. **Persistance fiable** — une photo « gardée » ne doit jamais être perdue ;
   métadonnées et fichiers cohérents.

## 2. Parcours utilisateur (nominal)

1. **Aperçu** : live view de l'appareil, choix minuteur / mode.
2. **Déclenchement** : décompte sonore → capture (simple ou rafale ×4).
3. **Revue** : aperçu du résultat.
4. **Décision** : *Garder* (sauvegarde deco + brut) ou *Reprendre*.
5. **Galerie** : revoir, ré-éditer, supprimer, imprimer.

## 3. Caméra

> Depuis le 2026-11-28 : **Canon EOS R10** — détails, erreurs et phase B en §13.

| Aspect | Spécifié |
|---|---|
| Source de l'aperçu | **Sortie HDMI du R10 → boîtier de capture UVC**, lu par le renderer avec **`getUserMedia` dans un `<video>`** (1920×1080 @ 60, 60 i/s affichées). **Secours** : `gphoto2 --capture-movie` (live view USB, ~960×640) servi en MJPEG sur 127.0.0.1 par `electron/camera.js` et peint dans un `<canvas>`, + avertissement visible |
| Zone utile | Le R10 sort le 3:2 centré dans du 16:9 : `object-fit: cover` dans le cadre 3:2 = **centre 3:2** (1620×1080) |
| Affichage | HDMI : **`<video>`** ; secours USB : **`<canvas>`** (décodage `createImageBitmap`). **Pas d'`<img>`** (voir §3ter). **Ne jamais relire les pixels du `<video>` en continu** (§13.6) |
| Photo | **Déclenchement réel** par USB (`eosremoterelease=Immediate`, 24 MP, timeout 10 s). Aperçu HDMI maintenu (noir ~0,25 s à l'obturation) ; aperçu USB de secours suspendu puis relancé |
| Secours | Échec du déclenchement → photo depuis la **dernière image de l'aperçu** + message d'erreur traduit (§13.5) |
| Miroir | *(Révisé le 2026-12-23, demande)* **Aperçu en direct en miroir** (l'invité se voit comme dans une glace) ; photo, revue, galerie et tirage **à l'endroit** ; décos jamais inversées, même place à l'écran et sur la photo. *(Avant, 2026-12-06, décision commanditaire : « retire tous les miroirs, on les remettra petit à petit »)* **AUCUN miroir** : aperçu et photo à l'endroit, décos exactement à leur place. *(Historique : aperçu + photo en miroir jusqu'au 2026-12-06.)* |
| Mise au point | `continuousaf=On` (AF continu, aperçu net) posé à chaque passage en HDMI + AF (`autofocusdrive=1`) juste avant chaque photo |
| Rotation | aucune (réglage retiré le 2026-12-10) |
| Latence | Aucune mise en file : seule la dernière image reçue est décodée |
| Interdits | Deux processus gphoto2 simultanés ; relance en boucle du live view ; afficher l'écran « No Video » du boîtier à l'invité |

## 3bis. Pourquoi le flux ne passe plus par getUserMedia

> *Historique (caméras CSI, retirées le 2026-11-28).* Décision 2026-09-06. Reste
> valable si des caméras CSI devaient revenir : ne pas repasser par
> `libcamerify`. Pour le Canon, `getUserMedia` ne redeviendra pertinent qu'avec
> la carte de capture HDMI de la phase B (§13.6).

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
- `captureFrame()` lit le canvas d'aperçu : c'est la **photo de secours** quand le
  déclenchement Canon échoue (§13.3).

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
reste montée, donc le flux tourne derrière eux. La galerie (opaque) **suspend la
peinture** de l'aperçu une fois ouverte (`CameraService.setPaused`) : le flux
gphoto2 n'est pas arrêté, seules les images reçues sont jetées ; reprise dès la
fermeture. La grille n'affiche **que des miniatures 480×320** (jamais le JPEG plein).

## 4. Capture & rafale

- Minuteurs autorisés : **3, 5, 10 s** (15 s retiré).
- *(Révisé le 2026-12-06)* Le déclenchement part **à la fin du décompte** (« 0 ») :
  avec l'aperçu HDMI, plus besoin de couper le live view, l'obturation suit
  l'ordre de ~0,3–0,5 s (AF compris). *(Avant : départ sur le « 1 » pour
  compenser ~1 s de délai du live view USB.)*
- **Flash d'écran** *(révisé le 2026-12-10)* : l'écran passe **blanc dès
  l'ordre de déclenchement** et le reste **jusqu'à l'arrivée de la photo** par
  USB (≈ 1,2–1,9 s), **0,8 s minimum, 3 s maximum**, + **250 ms**, puis
  **fondu 0,3 s**. Le son d'obturateur part à 0,7 s (obturation). Il éclaire
  les visages et masque tout ce que le R10 envoie en HDMI pendant la prise.
  **Mesuré le 2026-12-10** (HDMI filmé à 10 i/s) : dès la mise au point, le R10
  **incruste ses infos** (vitesse, ouverture, cadre AF, ISO), puis ~0,2 s de
  noir (obturation), puis encore ~0,7 s d'infos ; l'image redevient propre à
  peu près quand la photo est rapatriée. Avant (blanc fixe 0,8 s), les infos
  se voyaient pendant le fondu. Repère : `CameraService.waitCameraDone()`
  (retour de l'IPC `camera:capture`, avant décodage). Mesuré dans la borne :
  blanc tenu **2,25 s** (gphoto2 1,27 s) et **2,94 s** (gphoto2 2,01 s). *(Guetter ce noir dans
  l'aperçu a été écarté : relire les pixels du `<video>` coûte trop cher.)*
- Rafale : **4 photos** (figé), intervalle ~2 s, mini-décompte 2 s entre prises.
- **Photomaton** *(2026-12-10, décision commanditaire)* : la rafale produit
  **UNE carte** : grille **2×2** dans la zone visible mesurée (§1.1), fond **blanc**,
  marge extérieure 3 mm, **2,5 mm** entre les photos, **coins arrondis 2 mm**,
  chaque photo recadrée au centre (« cover ») dans sa case (≈ 68,0 × 43,1 mm de page).
  La grille est calculée dans la zone visible de la carte (§1.1) ; le reste de
  la page (bords perdus) est blanc. **Décoration officielle forcément
  désactivée** en rafale (bouton et calque masqués, rien d'incrusté).
  Galerie : **une seule photo** (le photomaton, versions décorée et brute
  identiques) ; dossier d'export : le photomaton dans `avec-deco/`, les **4
  photos d'origine** dans `sans-deco/` (`…-1.jpg` à `…-4.jpg`). Photo manquante
  (échec sans secours) : case grise.
- Chaque capture produit deux JPEG (qualité 0.95) : avec décorations + brut.

## 4bis. Sons *(2026-12-23)*

- **Bip du décompte : en même temps que son chiffre** (N affiché = bip de N, le
  premier compris ; aigu à partir de 3). Mesuré : ≤ 5 ms entre l'ordre du bip et
  le chiffre, + ~32 ms de sortie HDMI. *(Avant : le bip de N partait 1 s trop
  tard, avec le chiffre N−1.)*
- La sortie son reste **ouverte en permanence** (signal inaudible) : au repos,
  PipeWire met la sortie HDMI en veille et le premier bip se perdait ou tardait.
- **Volumes** : Réglages → « Son », un curseur pour le décompte et un pour le
  déclencheur, 0 à 100 % (0 = coupé, 50 % = niveau d'origine). On entend le
  niveau en relâchant. Clés `volumeCountdown` et `volumeShutter`.

## 5. Filtres

- **Aucun filtre.** La fonctionnalité de filtres a été retirée (décision
  commanditaire). Pas de sélecteur en aperçu, en revue ni à la ré-édition ;
  les photos sont enregistrées telles quelles (décorations uniquement).

## 6. Décorations

> *(Refondu le 2026-12-10, décision commanditaire : « je ne veux plus de
> système de sticker, on garde uniquement la décoration officielle ».)*

- **Décorations officielles** *(2026-12-10 : plusieurs possibles)* — des
  images (logos, cadres…) importées par l'admin, **autant qu'il veut**, chacune
  avec sa propre position / taille / rotation. **Plus aucun sticker** :
  l'invité ne pose, n'importe ni ne déplace rien. Plus de texte.
- **Dossier des décos** *(2026-12-23)* : `~/Desktop/Décos PhotoBooth/`, créé au
  démarrage. On y dépose les images ; « + Ajouter une image »
  montre leurs **vignettes dans la borne** (nom, taille en pixels) ; appui bref ou
  long = ajoutée. « Autre dossier… » ouvre la boîte du système, à éviter au
  doigt : un appui long la fait passer derrière la borne (signalé le 2026-12-23).
  L'image choisie est copiée dans `settings.json` : la retirer du dossier ne
  l'enlève pas de la borne.
- Position en **% du cadre 3:2** (indépendante de la résolution de sortie),
  échelle et rotation : réglées **une déco à la fois** *(2026-12-23)* : Réglages
  → « Affichage et déco » → **« Éditer »** sur la déco voulue → l'aperçu s'ouvre avec
  **cette seule déco** modifiable (les autres restent visibles, estompées et
  verrouillées). Glisser pour déplacer, poignées ⟳ / ↘, et barre du bas
  (taille − / +, rotation ↺ / ↻, « Centrer et redresser »), indispensable aux
  grands cadres dont les poignées sortent de l'écran. Déclencheur, galerie et
  réglages sont masqués pendant l'édition. **« Terminer »** (en haut à gauche)
  enregistre et revient à l'écran invité. Enregistré dans `settings.json`.
- **Une seule règle d'affichage pour toutes** :
  - **obligatoire** (`officialDecoMandatory`, réglé par l'admin) → toutes
    toujours sur l'aperçu et les photos, aucun bouton pour l'invité ;
  - **facultative** → bouton rond **icône seule** dans la barre du bas :
    l'invité les affiche ou les retire **toutes ensemble**. **Revient à
    « affichées »** après chaque prise (l'invité suivant les retrouve).
- **Jamais en rafale ×4** (photomaton, §4).
- Elle reste **visible pendant le décompte** (l'invité pose avec) ; elle est
  sur la photo si elle était affichée au déclenchement. Masquée seulement en
  revue (la photo montrée la contient déjà).
- Persistance : `settings.json` — `officialDecos` (liste : id, image, x, y,
  scale, rotate) + `officialDecoMandatory`. L'ancien `officialDeco` (une
  seule) est repris automatiquement comme 1re de la liste ; `enabled` et
  `customStickers` sont ignorés.

## 7. Stockage & format de sortie

| Élément | Spécifié | État actuel |
|---|---|---|
| **Un seul stockage** *(2026-12-23, demande)* | Les photos vivent dans le dossier `Photos PhotoBooth` du Bureau **ou** de la clé USB ; la **galerie et l'impression lisent directement ce dossier**. Plus de bibliothèque interne (`Application/<uuid>.jpg` + `metadata.json`). | ✅ `electron/library.js` |
| Rangement | `<journée>/avec-deco/AAAA-MM-JJ_HHhMMmSS.jpg` et `<journée>/sans-deco/` (même nom ; photomaton : les 4 originaux `-1`…`-4`). **Photo prise sans déco : une seule image, dans `sans-deco/`** *(2026-12-23 ; avant : la même image dans les deux dossiers)*. `_2`, `_3`… si même seconde. **Journée = de midi à midi** : une photo du 24/12 à 2 h va dans `2026-12-23`. | ✅ |
| Accessoires | `.photobooth/` dans le même dossier : `photos.json` (états d'impression, photomaton) et `thumbs/`. Facultatifs : sans eux les photos s'affichent quand même. | ✅ |
| Sortie | **3:2** — format natif du Canon (6000×4000), largeur bornée à [1620, 4000] px → **4000×2667** ; photo de secours (live view) ≥ 1620×1080 | ✅ 2026-11-28 |
| **Suppression en galerie** | Après **confirmation** *(2026-12-23)*. Efface les fichiers du stockage lu ; en « Les deux », aussi sur l'autre. | ✅ 2026-12-23 |
| **Ménage au démarrage** *(2026-12-23)* | 20 s après le lancement, sur le PC et la clé branchée : retire de `.photobooth/` les lignes et miniatures dont la photo n'existe plus (supprimée à la main). Ne touche jamais aux photos ; abandonné si un dossier est illisible. | ✅ |
| **Choix du stockage** *(2026-12-23)* | Réglage `photoDest` : `pc` (défaut) = lire et écrire sur le Bureau ; `usb` = lire et écrire sur la clé, **rien sur le PC** ; `both` = écrire sur les deux, lire sur le PC. `usb`/`both` proposés seulement si une clé est détectée. **Une photo n'est jamais perdue** : clé absente, pleine ou en erreur → écriture (et lecture) sur le PC, signalée dans l'onglet. **Clé débranchée ou éjectée → le réglage repasse à `pc`** *(2026-12-23, demande)* après ~4 s d'absence, avec un message à l'écran ; il faut re-choisir la clé après l'avoir rebranchée. Vérifié aussi au démarrage (après 15 s) ; sans effet pendant un formatage. | ✅ 2026-12-23 |
| **Rétention** | Pas de limite auto. **Purge manuelle en admin** : « tout effacer » et/ou « effacer avant une date ». | 🔧 à implémenter |

## 7bis. Galerie

- **Suppression** : réservée à l'**admin** (mode admin, sans code depuis le 2026-12-21). L'invité ne peut pas
  supprimer une photo. *(Divergence avec l'actuel : aujourd'hui n'importe qui peut
  supprimer — à corriger.)*
- **Plus de ré-édition** *(2026-12-10)* : l'éditeur servait à ajouter des
  stickers à une photo existante ; retiré avec les stickers. Chaque photo a
  déjà sa version décorée et sa version brute.
- **Grille** *(2026-12-23)* : chaque photo avec sa déco si elle en a une, sinon
  sans ; plus d'onglets. La bascule avec / sans déco n'existe que dans la
  **visionneuse**, et chaque photo s'y ouvre avec sa déco. *(2026-12-23)* Dans la
  visionneuse, **pas de bascule** si la photo n'a qu'une version (prise sans
  déco, photomaton).

## 8. Impression

- Via `lp -d <PRINTER_NAME> -n 1 -o StpiShrinkOutput=Expand <fichier>` : le
  fichier 3:2 remplit la page 3:2 du pilote (158,5 × 105,7 mm). Photo simple :
  le fichier envoyé est une **page recentrée** composée à l'envoi (§1.1), écrite
  dans un fichier temporaire supprimé dès que CUPS l'a reçue ; photomaton :
  fichier tel quel.
- **Choix de la version à imprimer** : décorée (`<id>.jpg`) **ou** brute (`<id>_raw.jpg`).
- **Copies** : **toujours 1** (pas de sélecteur de copies).
- **« Impression en cours… »** *(2026-12-23, demande)* : bouton de la galerie
  désactivé dès l'appui et **tant que la photo est dans la file** (avec ou sans
  déco) ; les autres photos restent imprimables. Pas d'estimation de durée.
- Au succès : marquer `printed = true` dans les métadonnées.
- ✅ Un seul accès aux photos, `electron/library.js` (2026-12-23),  et partagé par toutes
  les opérations (l'ancienne divergence `photos.ts`/`print.ts` a disparu avec le
  backend Express, supprimé le 2026-09-06).

## 9. Administration

- *(2026-12-21, demande : « retire le système de code admin, laisse juste un
  petit logo de réglages »)* **Plus de code** : une **petite icône ⚙** (52 px,
  en haut à gauche de l'aperçu) ouvre les réglages. *(2026-12-23 : ouvrir les
  réglages **ne rend plus les décos déplaçables** ; il faut passer par
  « Éditer », §6. « Mode admin » = édition d'une déco.)* Chaque réglage est
  enregistré **dès qu'on le touche** (plus de bouton « Enregistrer »). N'importe quel invité peut l'ouvrir (choix
  assumé). La clé `adminPin` de `settings.json` est ignorée.
- *(Historique 2026-12-06 : PIN `1234` — « 🔒 Admin » → PIN une fois → mode admin
  (déco officielle déplaçable sur l'aperçu) **et** « ⚙ Réglages » sans second
  code. « 🔓 Quitter admin » referme tout.)*
- **Thème** : on conserve **uniquement `studio`**. Festif et Minimal sont retirés
  (plus de sélecteur de thème). *(Divergence avec l'actuel — à nettoyer.)*
- Réglages : **dossier de stockage des photos**. *(2026-12-23 : couleur
  d'accent retirée — demande ; toujours celle du thème, clé `accentOverride`
  ignorée.)* *(2026-12-10 :
  taille des boutons, zoom de recadrage, partie conservée et bouton
  « Affichage plein écran » retirés — demande.)* Onglet **« Affichage et déco »** *(onglets « Affichage » et « Décoration » fusionnés le 2026-12-23)* : importer / remplacer / supprimer
  l'image officielle, la rendre **obligatoire** ou facultative.
  Paramètres : **« Aperçu plein écran »** oui/non (§1.1). Rappel affiché de la
  taille idéale d'une déco : **4000 × 2667 px** (3:2), PNG transparent *(2026-12-23)*.
  *(2026-12-10 : rotation de l'appareil retirée — l'appareil est toujours à
  l'endroit ; panneau « Diagnostic » de l'aperçu retiré.)*
- Onglet **« Stockage »** *(2026-12-23)* : place libre du PC et de la clé, choix
  de la destination (§7), « Copier depuis le PC » et « Éjecter la clé ».
  La copie se fait **par soirée** (dates et heures de la première et de la dernière photo),
  sans rien écraser ; à la fin, proposition de **supprimer ces photos du PC**,
  chacune seulement si elle est identique, octet par octet, sur la clé.
  **« Formater la clé »** *(2026-12-23, demande)* : efface **tout** le disque USB
  affiché et le recrée en exFAT (`PHOTOBOOTH`). Proposé aussi quand la clé est
  illisible. Garde-fous, car les réglages sont ouverts à tous : écran de
  confirmation (nom, taille, contenu actuel), bouton rouge à **maintenir 2 s**,
  refus si le disque n'est plus celui affiché, jamais le disque système.
- **Purge des photos** : « tout effacer » et/ou « effacer avant une date ».

## 10. Écarts spéc ↔ existant à résorber

Issus de la revue du 2026-06-25 (par ordre suggéré de priorité) :

1. ✅ **Chemin photos divergent** → résolu : `electron/library.js` (2026-12-23), avant dans
   `electron/main.js`. *(Reste à faire : le rendre réglable en admin — #8.)*
2. ⚠️ **Orientation caméra** : rotation 0/180° de l'appareil Canon en admin
   (`cameraRotation`). **À valider sur le matériel** (§13).
3. ✅ **Impression** : choix décorée/brute (suit l'onglet galerie) + 1 copie fixe.
4. **Suppression galerie** : restreindre à l'admin.
5. **Ré-édition non destructive** : créer une nouvelle photo, conserver l'original.
6. ~~Rotation/zoom admin~~ : faits puis **retirés tous deux le 2026-12-10**
   (demande) — image entière, appareil à l'endroit.
7. ✅ **Thèmes** : `studio` seul, sélecteur retiré.
8. **Dossier de stockage configurable** en admin (au lieu du chemin en dur).
9. **Purge admin** des photos (tout / avant date).
10. ✅ **Minuteurs** : 15 s retiré (3/5/10) — fait le 2026-11-28.
11. 🗑️ ~~Forcer le changement de PIN~~ : sans objet, code retiré le 2026-12-21.
12. **Aucun test automatisé** (dette transverse).
13. 🗑️ **Sélection d'objectif** : sans objet depuis le passage au Canon (2026-11-28).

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
- **Opérations exposées** : `getPhotos`, `savePhoto` (JPEG binaires
  `{ deco, raw, thumb }`, sans base64), `deletePhoto`, `getSettings`,
  `saveSettings`, `print`, `printerStatus`, `printerCancelAll`, `printerReset`,
  `cameraStatus`, `cameraStart`, `cameraStop`, `cameraCapture`.
- **Stockage** : écritures JSON **atomiques** (`.tmp` + rename) et lecture sûre
  (fichier corrompu → copie `.corrupt-<date>`), repris du backend de CANON. Le repli HTTP de `StorageService` a été **retiré** le 2026-09-06 :
  le pont Electron est la seule voie d'accès (le dev navigateur seul ne
  fonctionne donc plus).
- **Données** : `Photos PhotoBooth` (§7 ; avant le 2026-12-23 : dossier `Application/`) et
  **`PhotoBooth/settings.json`** (déplacé depuis `backend/` le 2026-09-06, même
  contenu).
- **Caméra** : Canon EOS R10 piloté par `gphoto2` (§3, §13). `run.sh` ne garde
  que **`--no-sandbox`**.
- **Backend Express** : ✅ **supprimé** le 2026-09-06 (`backend/`), ainsi que les
  maquettes `photobooth/`.


- **Démarrage automatique** *(2026-12-10)* : la borne se lance seule à
  l'ouverture de session (autologin) via `~/.config/autostart/photobooth.desktop`
  (hors dépôt), 8 s après, sortie dans `~/.cache/photobooth.log`. **Une seule
  instance** : `main.js` prend le verrou `requestSingleInstanceLock` ; une 2e
  instance (icône du bureau) se ferme aussitôt et remet la 1re au premier plan.

## 13. Caméra Canon EOS R10 (phase B : aperçu HDMI, implémentée le 2026-12-06)

> Statut : **validée le 2026-11-28** par le commanditaire (« on passe par un
> appareil Canon »). **Phase A implémentée**, compilée, **pas encore testée sur
> le matériel**. Adaptée à l'architecture Electron (IPC au lieu d'endpoints
> HTTP) et au format 3:2. Décisions commanditaire actées :
> - le Canon **REMPLACE** les caméras CSI ; le **code CSI est supprimé** ;
> - ~~photo en miroir comme l'aperçu~~ → **révisé le 2026-12-06 : aucun
>   miroir** (voir §3, ligne Miroir) ;
> - en cas d'échec du déclenchement : **photo de secours depuis l'aperçu +
>   message d'erreur** indiquant le problème et une cause probable ;
> - **phase A = prototype USB seul** (carte de capture pas encore reçue),
>   **phase B = carte de capture HDMI** quand le matériel arrive.
>

### 13.1 Matériel

| Phase | Aperçu (live) | Photo pleine résolution |
|---|---|---|
| **A — prototype** | USB-C, live view PTP via `gphoto2` (~960×640, ~15–30 fps attendus, **pas 60**) | USB-C, `gphoto2` (24 MP JPEG) |
| **B — en service (2026-12-06)** | Boîtier Guermok HDMI→USB 3.0 UVC (MS2130), lu en 1280×720 @ 60 fps (MJPEG) | USB-C, `gphoto2` |

Alimentation R10 : fausse batterie DR-E18 + AC-E6N. Prérequis Pi :
`sudo apt install gphoto2` et **désactiver l'auto-montage gvfs**
(`gvfs-gphoto2-volume-monitor`) qui verrouille l'appareil. **Pas de carte SD
nécessaire** : sans carte, l'appareil capture en RAM et gphoto2 rapatrie la
photo (vérifié le 2026-11-28).

Réglages appareil : **mode photo** (P/Av — en mode vidéo le R10 ne prend pas
de photo), **JPEG L fine uniquement**, extinction auto **OFF**, AF visage/œil,
son OFF. **HDMI** (mesuré le 2026-12-06) : « Affichage HDMI » = appareil +
moniteur, « Veille : basse rés. » = Désac., bouton **INFO** jusqu'à une image
sans icônes. Sans carte SD, le R10 incruste « Pas de carte » sur le HDMI :
**mettre une carte** (la photo reste capturée en RAM et rapatriée par USB).
Le boîtier met **~5 s** à se caler sur le signal à l'ouverture du flux (il
envoie entre-temps du noir puis son écran « No Video »).

### 13.2 Aperçu par USB (gphoto2 live view) — désormais SECOURS uniquement

- Le processus principal lance **un seul** `gphoto2 --capture-movie --stdout`
  (flux MJPEG du live view) et le diffuse en `multipart/x-mixed-replace` sur
  le tuyau local 127.0.0.1 (même mécanisme que l'ancien flux CSI).
- Le renderer le peint dans un **`<canvas>`** (§3ter) placé dans le cadre
  **3:2** (`object-fit: cover` ; live view 3:2 → aucun rognage).
- Le processus est arrêté à la fermeture de la capture / de l'app, et relancé
  à la demande. Pas de relance en boucle : en cas d'échec
  répété (3 essais), on s'arrête et on affiche l'erreur (cf. 13.5). On
  surveille ensuite seulement le **retour** de l'appareil (`--auto-detect`
  toutes les 5 s, sans réclamer l'USB) : un appareil revenu (rallumé, sorti de
  veille) relance le live view sans redémarrer la borne.

### 13.3 Capture (phases A et B)

1. Fin du décompte → IPC `camera:capture` (verrou : une seule à la fois).
2. Aperçu HDMI : rien n'est suspendu, gphoto2 déclenche directement. Aperçu
   USB de secours : le processus principal **suspend** le live view (le port USB ne sert qu'un
   processus gphoto2), déclenche par **`eosremoterelease=Immediate`** puis
   `--wait-event-and-download=FILEADDED` (timeout **10 s** ; *CAPTURECOMPLETE
   abandonné le 2026-12-06 : après une reconnexion USB le R10 ne l'envoyait
   plus et la photo arrivait après le timeout*), relâche
   (`Release Full`), puis **relance** le live view. *Mesuré le 2026-11-28 :
   ~1,2 s déclenchement + transfert, photo nette (l'appareil garde la mise au
   point de son AF continu). `--capture-image-and-download` échouait
   systématiquement sur le R10 (« Perhaps no focus? ») — gardé derrière
   `CAMERA_CAPTURE_MODE=af`.* L'aperçu est figé ~1–3 s, masqué
   par le flash + l'indicateur « Développement… ».
3. Le front compose (`composeBundle`) : photo **à l'endroit** (180° si
   `cameraRotation`), **3:2 sans rognage**, décorations, brut, miniature.
   Sortie bornée à 4000 px (6000×4000 → **4000×2667**).
4. **Secours** : si le déclenchement échoue, la photo est prise depuis la
   dernière image de l'aperçu (phase A ≈ 853×640, phase B ≈ 1440×1080), ET un
   **message d'erreur** s'affiche (cf. 13.5).
5. Rafale ×4 : captures enchaînées, intervalle adapté à la durée réelle.

### 13.4 Processus principal — opérations IPC (`electron/camera.js`)

| IPC | Rôle |
|---|---|
| `camera:start` / `camera:stop` | Ouvre / arrête le live view, renvoie l'URL du flux local |
| `camera:capture` | Déclenche + télécharge : `{ ok:true, jpeg, ms }` ou `{ ok:false, error:{ code, message, hint, raw } }` |
| `camera:status` | `gphoto2 --auto-detect`, modèle, port, live actif, dernière erreur |

Variables d'env. : `CAMERA_CAPTURE_TIMEOUT_MS` (10000), `CAMERA_CAPTURE_CONFIG`
(ex. `capturetarget=0` pour capturer en RAM sans carte SD), `GPHOTO2`.

Exécution via `spawn`/`execFile` (jamais de shell). Fichiers temp supprimés.

### 13.5 Messages d'erreur (traduction des erreurs gphoto2)

| Symptôme détecté | Message invité / admin | Cause probable affichée |
|---|---|---|
| Aucun appareil détecté | « Appareil photo non détecté » | Câble USB débranché ou appareil éteint |
| `Could not claim the USB device` | « Appareil occupé » | Un autre programme l'utilise (auto-montage gvfs) |
| Timeout / `I/O in progress` | « L'appareil ne répond pas » | Appareil en veille — désactiver l'extinction auto |
| AF impossible (`Out of Focus`) | « Mise au point impossible » | Trop sombre ou sujet trop proche |
| Carte pleine / absente | « Carte mémoire pleine ou absente » | Vider / insérer la carte SD |
| Autre | « Erreur appareil photo » | Message brut de gphoto2 (admin) |

La photo de secours est quand même proposée en revue ; le message reste visible
jusqu'à fermeture.

### 13.6 Phase B — aperçu HDMI (en service depuis le 2026-12-06)

- **Mesuré le 2026-12-06** : la sortie HDMI reste active pendant la session
  USB/PTP ; un déclenchement (1,26 s, 6000×4000) ne provoque que **~0,25 s de
  noir** sur le HDMI.
- Le renderer ouvre le boîtier par **`getUserMedia`** (périphérique choisi par
  libellé : `Guermok`, `MS2130`, `USB3 Video`, `HDMI`), 1920×1080 @ 60, dans un
  **`<video>`** en `object-fit: cover` (centre 3:2). Le processus principal n'a
  alors **aucun** processus d'aperçu (gphoto2 ne sert qu'à la photo).
- **Mesures du 2026-12-06** (Pi 5, écran 1920×1080) :
  | Voie | Affichées |
  |---|---|
  | `ffmpeg` (MJPEG copié) → tuyau local → `createImageBitmap` + canvas, 720p | 60 i/s mais flou (boîtier très compressé en 720p, ~32 Ko/image) |
  | idem en 1080p | **43 i/s** (19 ms décodage+peinture par image) |
  | `getUserMedia` + `<video>`, 1080p | **60 i/s** |
  | idem + relecture des pixels (canvas ou `VideoFrame.copyTo`, même 8 lignes) toutes les 40–200 ms | **17–19 i/s** (chaque relecture bloque ~30–100 ms) |
- **Format YUYV forcé** *(2026-12-10, décision commanditaire)* : Chromium
  préfère le **MJPEG** dès que la définition dépasse 640×480 (aucune option).
  Le boîtier fournit le même 1080p @ 60 en MJPEG (compressé) et en **YUYV**
  (non compressé, USB 3). Le R10 n'émet que du **1080p** : 2560×1440 au
  boîtier = simple agrandissement (+11 % de « détail » mesuré, à 32 i/s) →
  rejeté. `electron/v4l2-no-mjpeg.c` (chargé par `run.sh` via `LD_PRELOAD`,
  compilé à la volée) masque le MJPEG : Chromium prend le YUYV.
  | Format (1080p, mesuré par `requestVideoFrameCallback`) | Détail (arêtes) | Affichées |
  |---|---|---|
  | MJPEG | 226 | **60 i/s** |
  | YUYV | **330** (+46 %) | **~52 i/s** (fil de capture 18 % CPU) |
  ~~Choix : netteté (YUYV)~~ → **annulé le même jour : MJPEG par défaut**
  (décision commanditaire). En YUYV, le boîtier a eu des **erreurs USB `-71`
  suivies de réinitialisations** (jamais en MJPEG : 0 sur 2 essais contre 1
  sur 2, et une au démarrage de la borne → secours USB). YUYV reste
  disponible : `PB_YUYV=1 ./electron/run.sh`.
- **Reprise après réinitialisation du boîtier** *(2026-12-10)* : boîtier
  introuvable ou ouverture refusée → nouvel essai **chaque seconde pendant
  10 s** (`BOX_WAIT_MS`) avant le secours USB. Avant : un seul essai, pendant
  que le boîtier se ré-énumérait → secours USB immédiat.
  Piège : Chromium passe les requêtes `ioctl` en `int` signé (0xffffffffc0405602)
  — comparer sur 32 bits.
- **Signal absent au démarrage** (boîtier qui se cale ~5 s, appareil éteint,
  câble HDMI débranché) : tant qu'aucune image valide n'est vue, test 5×/s
  (vignette 32×18 : moyenne ≥ 6 et écart-type ≥ 4) et aperçu **masqué**
  (« Connexion… » : l'invité ne voit pas « No Video »). Dès la première image
  valide, **plus aucun test** (coût ci-dessus).
- **Secours USB** : aucune image HDMI valide pendant **25 s** (15 s au départ, parfois trop court), boîtier absent
  ou débranché (`track ended`) → live view USB (gphoto2) + **petit
  avertissement** (« ⚠ Aperçu USB »). Retour : **automatique** quand l'appareil,
  vu absent pendant le secours, réapparaît (rallumé, sorti de veille) ; sinon
  bouton admin « Revenir au HDMI » ou redémarrage.
- **Sortie de l'appareil** (constaté le 2026-12-06) : après un live view USB,
  le R10 reste en sortie « PC » et **n'envoie plus rien en HDMI**, même
  gphoto2 arrêté. Chaque passage en HDMI (`camera:start 'hdmi'`) remet donc
  `output=TFT` (+ `continuousaf=On`) par gphoto2, via la file exclusive. Tant
  que le secours USB tourne, le HDMI est forcément coupé.
- **Limite connue** : une perte du signal HDMI APRÈS le démarrage (appareil
  éteint en cours de soirée) n'est pas détectée — l'invité verrait l'écran
  « No Video » du boîtier.
- Photo de secours (déclenchement échoué) : image HDMI courante, 1620×1080.

### 13.7 Admin

- ~~Zoom de recadrage~~ (2026-12-06, **retiré le 2026-12-10** à la demande) :
  aperçu et photo = image entière. Le bandeau « Pas de carte » du R10 (≈ 14 %
  du haut de l'image HDMI) n'est donc plus masqué : mettre une carte SD dans
  l'appareil. Les clés `cameraZoom`/`cameraZoomAnchor` de `settings.json`
  sont ignorées.
- **Préparation de l'appareil** à chaque passage en HDMI (par gphoto2,
  `--set-config-index`) : sortie `TFT` (HDMI), AF continu `On`, extinction
  automatique `0` (jamais ; elle était à 600 s et l'appareil disparaissait de
  l'USB).

- Statut appareil (connecté / modèle / dernière erreur) + bouton « Photo test ».
- ~~Rotation 0/180°~~ (retirée le 2026-12-10). Zone utile : recadrage
  3:2 centré automatique (pas de calibration nécessaire, mesuré le 2026-12-06).
- Source de l'aperçu affichée (HDMI / USB de secours) + bouton « Revenir au HDMI ».
- Onglet **« Appareil photo »** : état, port, dernière erreur (message brut
  gphoto2 compris), bouton « Photo test » (déclenche sans enregistrer).
