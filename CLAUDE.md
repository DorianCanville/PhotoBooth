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

- **Pipeline caméra CSI** (`electron/camera.js`) : le flux vient de
  `rpicam-vid`, à **résolution figée (1280×960)**. NE PAS rendre cette résolution
  variable, NE PAS stopper/recréer le flux en boucle. Cela fige libcamera jusqu'au
  redémarrage du Raspberry. Flux unique, capture depuis le flux live.
  Voir mémoire `camera-csi-pipeline` et `camera-fov-aspect`.
- **Ne PAS revenir à `getUserMedia` / `libcamerify`** : cette couche n'expose
  qu'un seul capteur, ce qui rendait la 64MP inaccessible. Voir SPECIFICATION.md §3bis.
- **Ne PAS repasser l'aperçu en `<img>`** : une `<img>` sur le flux MJPEG plafonne
  à 33 images/s ; le `<canvas>` en affiche 60. Voir SPECIFICATION.md §3ter.
- **JAMAIS de `backdrop-filter` au-dessus de l'aperçu caméra.** Le point
  d'application est **`theme.service.ts`** (`glassBlur: 'none'`) : il pose les
  tokens en style inline sur `<html>` et **écrase `styles.scss`** — corriger le
  SCSS seul est sans effet. Chercher aussi dans les `styles: []` inline des
  composants `.ts`. Vérifier le style **calculé**, pas les sources. Le compositeur refait le flou de toute la zone à chaque
  image : c'était LA cause du lag de la borne. Galerie, admin et éditeur se
  superposent à la capture **qui reste montée** — le flux tourne derrière, donc
  la règle vaut aussi pour eux. Voir SPECIFICATION.md §3quater.

## Outil de diagnostic caméra

`../../banc-cameras/run.sh` — mini-projet Electron autonome qui affiche les deux
caméras avec réglages commutables et mesures en direct (dont la **cadence
réellement présentée à l'écran**, la seule qui compte). À utiliser avant toute
hypothèse sur la fluidité ou la qualité de l'aperçu.
- **Caméras montées à l'envers** : la 64MP (`normal`) est retournée de 180°
  (aperçu + capture). Conserver ce comportement.
- **Format de sortie 4:3** : l'écran est 16:9, la photo reste 4:3 (bandes noires
  assumées, WYSIWYG voulu). Ne pas « corriger ».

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
- **Réglages de borne** : `PhotoBooth/settings.json` (stickers, PIN, rotations) —
  hors git.
- *(Supprimés le 2026-09-06 : le backend Express `backend/` et les maquettes
  `photobooth/*.jsx`.)*
