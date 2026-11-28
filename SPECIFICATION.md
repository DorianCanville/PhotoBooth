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

> 🔧 **Évolution proposée (branche `CANON`)** : remplacement des caméras CSI par
> un **Canon EOS R10** — voir [§12](#12-caméra-canon-eos-r10--proposition-à-valider).
> Tant que §12 n'est pas validée, §0/§1.2/§3 décrivent toujours le CSI.

## 1. Principes directeurs (invariants)

Ces règles ne doivent pas être violées sans décision explicite :

1. **WYSIWYG 4:3** — la photo finale est en **4:3**. L'écran 16:9 affiche des
   bandes noires : c'est voulu, l'utilisateur voit le cadrage réel.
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
| Objectif par défaut | `normal` (64MP) |
| Choix objectif | **Visible par l'invité** sur l'aperçu (bascule normal/wide libre) |
| Résolution `normal` | 2312×1736 (4:3, plein champ) |
| Résolution `wide` | 2304×1296 (16:9, plein champ) |
| Rotation | `normal` retournée 180° (aperçu + capture) |
| Zoom | **Réglage admin fixe** par objectif (l'invité ne le modifie pas) ; défaut 1:1 |
| Capture | `captureFrame()` depuis le flux live, recadrage centré pour zoom |
| Interdits | applyConstraints en cours, stop/start répétés, still mode |

> 🐞 **Anomalie à traiter — orientation** : l'aperçu/la photo apparaît parfois
> retourné(e) dans le mauvais sens selon l'objectif. La rotation 180° est
> aujourd'hui codée en dur par objectif (`UPSIDE_DOWN`). **Spéc cible** :
> l'orientation doit être correcte (sujet à l'endroit) pour **chaque** objectif
> de façon fiable ; envisager un réglage de rotation par objectif côté admin si
> le montage matériel varie.

## 4. Capture & rafale

- Minuteurs autorisés : **3, 5, 10 s** (15 s retiré).
- Rafale : **4 photos** (figé), intervalle ~2 s, mini-décompte 2 s entre prises.
- Chaque capture produit deux JPEG (qualité 0.95) : avec décorations + brut.

## 5. Filtres

- **Aucun filtre.** La fonctionnalité de filtres a été retirée (décision
  commanditaire). Pas de sélecteur en aperçu, en revue ni à la ré-édition ;
  les photos sont enregistrées telles quelles (décorations uniquement).

## 6. Décorations

- Types : `sticker`, `text`, `image`.
- Position en **% du canvas** (indépendante de la résolution de sortie).
- **Création réservée à l'admin** : l'admin importe/configure stickers et textes ;
  l'invité ne fait que **les utiliser** (placer ceux mis à disposition). L'invité
  n'importe pas ses propres images.
- **Manipulation par l'invité** : libre (déplacer / pivoter / redimensionner /
  supprimer) **sauf** les éléments verrouillés par l'admin.
- Décoration **officielle** : configurée par l'admin (protégée par PIN), position
  **verrouillée**. Particularité : l'**invité peut choisir de l'afficher ou non**
  sur sa photo (visibilité à sa main, mais pas le positionnement).
- Persistance : stickers, textes et déco officielle dans `settings.json`.

## 7. Stockage & format de sortie

| Élément | Spécifié | État actuel |
|---|---|---|
| Dossier photos | unique, **configurable depuis l'admin**, source de vérité partagée par tout le backend | ⚠️ divergent + codé en dur (voir §10) |
| Nommage | `<uuid>.jpg` (deco) + `<uuid>_raw.jpg` (brut) | ✅ |
| Métadonnées | `metadata.json` : id, filename, filenameRaw, filenameThumb (optionnel, miniature galerie), createdAt, printed | ✅ |
| Sortie | 4:3, largeur bornée à [2400, 4000] px | ✅ |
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
- 🐞 **Anomalie connue à corriger** : `print.ts` lit un `metadata.json` différent
  de celui écrit par `photos.ts` (chemin relatif `backend/../../photos` vs chemin
  absolu `Application/`). **Spéc cible** : un seul `PHOTOS_DIR` partagé par tous
  les modules backend (constante/variable d'env commune).

## 9. Administration

- Accès par **PIN** (défaut `1234`, modifiable, stocké côté backend en clair —
  acceptable pour une borne locale hors-ligne). **Changement du PIN imposé à la
  première configuration.**
- **Thème** : on conserve **uniquement `studio`**. Festif et Minimal sont retirés
  (plus de sélecteur de thème). *(Divergence avec l'actuel — à nettoyer.)*
- Réglages : accent, taille boutons, **zoom par objectif**, **dossier de
  stockage des photos**, gestion stickers/textes/déco officielle.
- **Purge des photos** : « tout effacer » et/ou « effacer avant une date ».

## 10. Écarts spéc ↔ existant à résorber

Issus de la revue du 2026-06-25 (par ordre suggéré de priorité) :

1. ✅ **Chemin photos divergent** (`photos.ts` vs `print.ts`) → corrigé : module
   `backend/src/config.ts` partagé. *(Reste à faire : rendre `PHOTOS_DIR` réglable en admin — #8.)*
2. ✅ **Orientation caméra** : rotation configurable par objectif (0/180°) en admin
   (`lensRotation`). À valider sur le matériel.
3. ✅ **Impression** : choix décorée/brute (suit l'onglet galerie) + 1 copie fixe.
4. **Suppression galerie** : restreindre à l'admin (PIN).
5. **Ré-édition non destructive** : créer une nouvelle photo, conserver l'original.
6. ✅ **Rotation/zoom admin** : rotation faite (#2). *Zoom admin fixe* encore à faire.
7. **Thèmes** : ne garder que `studio`, retirer Festif/Minimal et le sélecteur.
8. **Dossier de stockage configurable** en admin (au lieu du chemin en dur).
9. **Purge admin** des photos (tout / avant date).
10. ✅ **Minuteurs** : 15 s retiré (3/5/10) — fait le 2026-11-28.
11. **Forcer le changement de PIN** à la première configuration.
12. **Aucun test automatisé** (dette transverse).

## 11. Hors périmètre (non-objectifs)

- Pas de cloud / pas d'upload externe (borne locale).
- Pas de gestion multi-utilisateurs / comptes.
- 🔧 *À confirmer avec le commanditaire.*

## 12. Caméra Canon EOS R10 — 🔧 PROPOSITION À VALIDER

> Statut : **proposition** (2026-11-28, révisée). Rien n'est implémenté.
> Décisions commanditaire actées :
> - le Canon **REMPLACE** les caméras CSI ; le **code CSI est supprimé** ;
> - **photo en miroir** comme l'aperçu (décos exactes, WYSIWYG) ;
> - en cas d'échec du déclenchement : **photo de secours depuis l'aperçu +
>   message d'erreur** indiquant le problème et une cause probable ;
> - **phase A = prototype USB seul** (carte de capture pas encore reçue),
>   **phase B = carte de capture HDMI** quand le matériel arrive.
>
> Une fois validée, §0, §1.2, §3 et §4 seront réécrits pour pointer ici.

### 12.1 Matériel

| Phase | Aperçu (live) | Photo pleine résolution |
|---|---|---|
| **A — prototype** | USB-C, live view PTP via `gphoto2` (~960×640, ~15–30 fps attendus, **pas 60**) | USB-C, `gphoto2` (24 MP JPEG) |
| **B — cible** | Carte de capture HDMI→USB 3.0 UVC (MS2130), 1920×1080 @ 60 fps | USB-C, `gphoto2` |

Alimentation R10 : fausse batterie DR-E18 + AC-E6N. Prérequis Pi :
`sudo apt install gphoto2` et **désactiver l'auto-montage gvfs**
(`gvfs-gphoto2-volume-monitor`) qui verrouille l'appareil.

Réglages appareil : mode photo (P/Av), **JPEG L fine uniquement**, extinction
auto **OFF**, sortie HDMI sans infos (phase B), AF visage/œil, son OFF.

### 12.2 Phase A — aperçu par USB (gphoto2 live view)

- Le backend lance **un seul** processus `gphoto2 --capture-movie --stdout`
  (flux MJPEG du live view) et le diffuse en
  `multipart/x-mixed-replace` sur `GET /api/camera/live`.
- Le front l'affiche dans un `<img>` placé dans le cadre 4:3 existant
  (`object-fit: cover` → centre 4:3 de l'image 3:2 = recadrage de la photo).
- Un seul client à la fois ; le processus est arrêté quand plus personne ne
  regarde, et relancé à la demande. Pas de relance en boucle : en cas d'échec
  répété (3 essais), on s'arrête et on affiche l'erreur (cf. 12.5).

### 12.3 Capture (phases A et B)

1. Fin du décompte → `POST /api/camera/capture` (verrou : une seule à la fois).
2. Phase A : le backend **suspend** le live view (le port USB ne sert qu'un
   processus gphoto2), lance `gphoto2 --capture-image-and-download` (timeout
   **10 s**), puis **relance** le live view. L'aperçu est figé ~1–3 s, masqué
   par le flash + l'indicateur « Développement… ».
3. Le front compose (`composeBundle`) : **miroir horizontal**, recadrage
   « cover » 3:2 → 4:3 centré, décorations, brut, miniature. Sortie bornée à
   4000 px (6000×4000 → **4000×3000**).
4. **Secours** : si le déclenchement échoue, la photo est prise depuis la
   dernière image de l'aperçu (phase A ≈ 853×640, phase B ≈ 1440×1080), ET un
   **message d'erreur** s'affiche (cf. 12.5).
5. Rafale ×4 : captures enchaînées, intervalle adapté à la durée réelle.

### 12.4 Backend — endpoints

| Endpoint | Rôle |
|---|---|
| `GET /api/camera/live` | Flux MJPEG du live view (phase A) |
| `POST /api/camera/capture` | Déclenche + télécharge, renvoie `image/jpeg`, ou 503 `{ code, message, hint }` |
| `GET /api/camera/status` | `gphoto2 --auto-detect`, modèle, dernière erreur |

Exécution via `spawn`/`execFile` (jamais de shell). Fichiers temp supprimés.

### 12.5 Messages d'erreur (traduction des erreurs gphoto2)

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

### 12.6 Phase B — carte de capture (plus tard)

L'aperçu passe sur la carte de capture (`getUserMedia`, 1920×1080 @ 60 fps,
sélection par libellé `USB3 Video`/`MS2130`/`HDMI`), zone utile 3:2 calibrable
en admin. Le live view USB n'est plus utilisé : gphoto2 ne sert qu'à la capture.
**À vérifier sur le matériel** : la sortie HDMI reste active pendant la session
USB/PTP.

### 12.7 Admin

- Statut appareil (connecté / modèle / dernière erreur) + bouton « Photo test ».
- Rotation 0/180° (défaut 0°). Calibration zone utile (phase B).
