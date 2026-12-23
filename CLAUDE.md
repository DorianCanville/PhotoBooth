# CLAUDE.md — Règles de travail sur le projet PhotoBooth

Ce fichier est lu automatiquement à chaque session. **Respecte-le à la lettre.**

## Pourquoi ces règles existent

Des modifications répétées ont provoqué des régressions et des comportements non
voulus (ex. pipeline caméra CSI bloqué jusqu'au reboot). Pour éviter de refaire
les mêmes erreurs, le projet est encadré par trois documents vivants. **Tu dois
les tenir à jour.**

| Fichier | Rôle | Quand le mettre à jour |
|---|---|---|
| [`JOURNAL.md`](JOURNAL.md) | Journal de bord chronologique de **toutes** les modifications | **Après chaque modification de code**, sans exception |
| [`FONCTIONNALITES.md`](FONCTIONNALITES.md) | État des lieux des fonctionnalités existantes | Quand une fonctionnalité est ajoutée / retirée / change de comportement |
| [`SPECIFICATION.md`](SPECIFICATION.md) | Spécification du comportement attendu (contrat) | Avant d'implémenter un nouveau comportement ; sert de garde-fou |

## Règle n°1 — Tenir le journal de bord

**Après toute modification de code**, ajoute une entrée en haut du tableau de
[`JOURNAL.md`](JOURNAL.md) avec : date, fichiers touchés, ce qui change, pourquoi,
et le risque/régression potentielle. Ne reporte jamais cette étape « pour plus
tard » : c'est la dernière action de chaque tâche de code.

## Règle n°2 — Vérifier la spécification avant de coder

Avant de modifier un comportement, lis la section concernée de
[`SPECIFICATION.md`](SPECIFICATION.md). Si ta modification contredit la spéc :
- soit elle est une erreur → ne la fais pas ;
- soit la spéc doit évoluer → propose la mise à jour de la spéc **avant** de coder,
  et fais-la valider.

## Règle n°3 — Zones sensibles (ne pas casser)

- **Appareil photo Canon EOS R10** (`electron/camera.js`, depuis le 2026-11-28) :
  **aperçu par la sortie HDMI** via le boîtier de capture (`getUserMedia` + `<video>`,
  depuis le 2026-12-06), **photo par USB** (`gphoto2`). Live view USB = **secours**
  seulement (avertissement affiché). **Un seul processus `gphoto2` à la fois**
  (en secours USB, le live view est suspendu pendant un déclenchement) ; **pas de
  relance en boucle** (3 échecs → arrêt + message). Toujours une photo pour l'invité : vraie photo 24 MP, sinon photo de
  secours depuis l'aperçu + message d'erreur. Voir SPECIFICATION.md §3 et §13.
  Les caméras CSI ont été retirées (historique : §3bis) — ne pas les réintroduire
  sans relire §3bis (`getUserMedia`/`libcamerify` n'exposaient qu'un capteur).
- **Ne PAS repasser l'aperçu en `<img>`** : une `<img>` sur le flux MJPEG plafonne
  à 33 images/s ; le `<canvas>` en affiche 60. Voir SPECIFICATION.md §3ter.
- **Aperçu HDMI = `<video>` (`getUserMedia`)** : ne PAS le repasser par le tuyau
  MJPEG + canvas (43 i/s en 1080p) et **ne JAMAIS relire ses pixels en continu**
  (`getImageData`/`VideoFrame.copyTo` : 60 → 17 i/s). Voir SPECIFICATION.md §13.6.
- **Aperçu HDMI en MJPEG** (défaut). `PB_YUYV=1 ./electron/run.sh` charge
  `electron/v4l2-no-mjpeg.so` (LD_PRELOAD) → image non compressée, plus nette
  (~52 i/s) **mais** erreurs USB `-71` et réinitialisations du boîtier
  constatées le 2026-12-10 (→ secours USB). Ne pas le remettre par défaut sans
  nouveau test (`journalctl -k | grep -- -71`). Ne pas demander plus de 1080p
  au boîtier : le R10 n'émet que du 1080p.
- **Sortie HDMI du R10** : un live view USB (`gphoto2 --capture-movie`) passe
  l'appareil en sortie « PC » → plus d'image HDMI. `camera.js` remet
  `output=TFT` à chaque passage en HDMI. Diagnostic manuel :
  `gphoto2 --get-config output`.
- **Une seule instance de la borne** : une instance oubliée garde le boîtier HDMI
  (→ secours USB) et l'USB de l'appareil. Arrêter le processus `electron/dist/electron`
  lui-même, pas seulement le lanceur `node …/.bin/electron`.
- **JAMAIS de `backdrop-filter` au-dessus de l'aperçu caméra.** Le point
  d'application est **`theme.service.ts`** (`glassBlur: 'none'`) : il pose les
  tokens en style inline sur `<html>` et **écrase `styles.scss`** — corriger le
  SCSS seul est sans effet. Chercher aussi dans les `styles: []` inline des
  composants `.ts`. Vérifier le style **calculé**, pas les sources. Le compositeur refait le flou de toute la zone à chaque
  image : c'était LA cause du lag de la borne. Galerie et admin se
  superposent à la capture **qui reste montée** — le flux tourne derrière, donc
  la règle vaut aussi pour eux. Voir SPECIFICATION.md §3quater.

## Diagnostic caméra

- `PB_FPS=1 ./electron/run.sh` (compteur FPS de l'interface). Le panneau
  « Diagnostic » de l'aperçu a été **retiré** le 2026-12-10 (demande) ; pour
  la cadence vidéo réellement affichée : `requestVideoFrameCallback` via
  `--remote-debugging-port` (méthode : JOURNAL.md 2026-12-10). Admin → « Appareil
  photo » : état gphoto2, source de l'aperçu (HDMI / USB de secours), « Revenir
  au HDMI », dernière erreur brute, « Photo test ». Boîtier HDMI : il met ~5 s à
  se caler sur le signal — tester avec un flux d'au moins 10 s, pas une image.
- `../../banc-cameras/run.sh` : banc conçu pour les caméras CSI, plus
  représentatif du Canon (reste utile pour la méthode de mesure).
- **Miroir** : **aperçu en direct seulement** depuis le 2026-12-23 (demande),
  en CSS sur `.camera-feed`. Photo, revue, galerie, tirage et décos **à
  l'endroit** : ne pas les inverser sans demande explicite. **Rotation retirée** le
  2026-12-10 (demande) : l'appareil est toujours à l'endroit.
- **Décorations** (2026-12-10) : **plus de stickers** — seules les décorations
  officielles existent : une ou plusieurs images placées par l'admin, **même
  règle on/off pour toutes** (obligatoires, ou au choix de l'invité via le
  bouton rond du bas). **Rien n'est déplaçable sur l'aperçu** sauf la déco
  ouverte par Réglages → Affichage et déco → « Éditer » (`editingId`, 2026-12-23),
  jusqu'à « Terminer ». Ne pas réintroduire de stickers sans demande. Voir
  SPECIFICATION.md §6.
- **Format de sortie 3:2** (natif Canon ET page d'impression du pilote
  SELPHY, 158,5 × 105,7 mm). La SELPHY **décale** l'image : perdus **13,5 mm
  à gauche, 0,5 à droite, 5,5 en haut/bas** (MESURÉ le 2026-12-21, carte test
  — `PRINT_LOST_*_MM` dans `compositing.service.ts`, source unique des
  variables CSS). **Toute impression est recentrée** : photo simple posée sur la
  zone visible à l'envoi (`printPage`), photomaton placé dedans. La
  **revue montre la carte exacte** ; l'aperçu en direct est plein écran
  (« cover ») ou carte exacte selon le réglage admin `previewFullScreen`, et
  **toujours carte exacte en édition d'une déco**. Rafale ×4 = **photomaton 2×2 sans
  déco**. Écran 1920×1080. Voir SPECIFICATION.md §1.1 et §4.
- **Démarrage automatique** (2026-12-10) : `~/.config/autostart/photobooth.desktop`
  (hors dépôt, autologin labwc) lance `run.sh` 8 s après l'ouverture de session,
  sortie dans `~/.cache/photobooth.log`. `main.js` refuse une 2e instance
  (`requestSingleInstanceLock`) : cliquer l'icône du bureau ne casse rien.
- **Dossier des décos** (2026-12-23) : `~/Desktop/Décos PhotoBooth/`, ouvert par
  défaut par « + Ajouter une image » : vignettes **dans la borne**. Ne pas revenir à la
  boîte native comme chemin normal (appui long au doigt → elle disparaît).
- **Clé USB** (2026-12-23) : `electron/usb.js`, réglage `photoDest`
  (`pc`/`usb`/`both`). Tout y est **asynchrone** (une clé lente figerait la
  borne) et un échec retombe toujours sur le PC. `lsblk` **avec la colonne
  `NAME`** (sinon liste à plat, aucune partition vue). `format()` EFFACE un
  disque : ne le tester que sur un disque virtuel (`udisksctl loop-setup`).
  Voir spéc §7 et §9.
- **Un seul stockage de photos** (2026-12-23) : `electron/library.js` lit et écrit
  directement `Photos PhotoBooth/<journée midi→midi>/avec-deco|sans-deco/`, sur le
  Bureau ou sur la clé. **Ne pas recréer de bibliothèque interne** ni de copie
  cachée. Tester avec `PHOTOS_EXPORT_DIR` et `SETTINGS_FILE` sur une COPIE :
  supprimer en galerie efface les vraies photos. Voir spéc §7.

## Démarrage du projet

```bash
./electron/run.sh            # lance la borne (app de bureau)
npm run build                # reconstruit le frontend Angular (requis après modif du front)
```
L'app ne tourne **que** comme application de bureau : il n'y a plus de serveur
HTTP ni de mode « dev navigateur » fonctionnel.

## Stack

- **Application de bureau** : Electron (`PhotoBooth/electron`) — `main.js`
  (logique : photos, réglages, impression, IPC), `camera.js` (flux caméra),
  `preload.js` (pont `window.photobooth`).
- **Frontend** : Angular 21 standalone + signals (`PhotoBooth/frontend`).
- **Réglages de borne** : `PhotoBooth/settings.json` (décos officielles, aperçu plein écran ; plus de PIN depuis le 2026-12-21) —
  hors git.
- *(Supprimés le 2026-09-06 : le backend Express `backend/` et les maquettes
  `photobooth/*.jsx`.)*
