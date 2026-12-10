# REPRISE — passage de relais vers le Claude du Raspberry Pi

> Écrit le 2026-11-28 par la session Claude du PC de dev (Windows), qui **n'a
> pas accès au matériel** (Pi, caméras CSI, SELPHY, Canon). Tout ce qui suit a
> été compilé (`tsc` + `ng build` OK) mais **jamais testé sur le Pi**.
> Ton rôle : tester sur le vrai matériel, corriger l'imprimante, remonter les
> résultats.

## 0. À lire d'abord

1. [`CLAUDE.md`](CLAUDE.md) — règles du projet (journal obligatoire, spéc avant
   code, zones sensibles caméra CSI). **Les respecter à la lettre.**
2. Ce fichier, puis [`INSTALL.md`](INSTALL.md).
3. [`SPECIFICATION.md`](SPECIFICATION.md) §12 (Canon) et
   [`JOURNAL.md`](JOURNAL.md) (entrées du 2026-11-28).

## 1. Récupérer la branche

```bash
git fetch origin
git checkout CANON
git pull origin CANON
npm install --prefix frontend && npm install --prefix electron
npm run build && ./electron/run.sh
```

Commits de la branche (du plus ancien au plus récent) :

| Commit | Contenu |
|---|---|
| Perf 60 fps + correctifs | Flou « verre » retiré, cadre 4:3 WYSIWYG des décos, encodage `toBlob` + upload multipart, miniatures, JSON atomiques, polices locales, `start:prod`, compteur `?fps=1`, « Garder & imprimer » réparé, minuteurs 3/5/10 |
| Spéc §12 (×2) | Proposition d'intégration Canon EOS R10 — **pas encore validée** |
| Revue / galerie / impression | Revue photo en grand (rafale 2×2 + zoom), galerie plein écran, file CUPS relancée auto, `/api/print/status` et `/api/print/reset`, bloc « Imprimante » en admin |
| (ce commit) | `INSTALL.md` (procédure Gutenprint), `REPRISE.md` |

⚠️ Le format d'upload des photos a changé (multipart) : front et back doivent
être déployés **ensemble** (ce que fait `npm run start:prod`).

## 2. Tâche n°1 — PRIORITAIRE : réparer l'imprimante

Symptôme : seule la 1re impression sort, puis blocage jusqu'au redémarrage du
Pi **et** de l'imprimante. Diagnostic déjà fait par l'utilisateur :
`lpstat -v` → **`usb://Canon/...`** = backend USB standard de CUPS, connu pour
bloquer la CP1500 après le 1er travail.

➡️ Suivre **[`INSTALL.md` §1](INSTALL.md#1-imprimante-canon-selphy-cp1500--backend-gutenprint-obligatoire)**
pas à pas. Points d'attention :
- Les commandes `sudo` / `lpadmin -x` modifient le système : **demander
  l'accord de l'utilisateur** avant de supprimer/recréer la file.
- Si `lpinfo -v` ne montre **aucune** URI `gutenprint53+usb://` ou si
  `lpinfo -m` n'a **pas** de modèle CP1500 : Gutenprint trop ancien. **Ne pas**
  supprimer la file ; noter la version et les sorties, et en parler à
  l'utilisateur (il faudra compiler un Gutenprint récent).
- Garder le **même nom de file** `Canon_SELPHY_CP1500` (utilisé par le code,
  surchargeable par la variable d'env `PRINTER_NAME`).
- Puis `sudo usermod -aG lpadmin $USER` (INSTALL §2) et reconnexion.
- **Test d'acceptation** : 2 impressions d'affilée sans redémarrer, puis 2
  impressions depuis l'appli (galerie, puis « Garder & imprimer »).

## 3. Tâche n°2 — lancer en prod et mesurer

```bash
npm run start:prod
# Chromium kiosque : http://localhost:3000/?fps=1
```

Relever le compteur (fps + pire frame en ms) : aperçu seul, glisser un sticker,
pendant le décompte, galerie ouverte.

## 4. Tâche n°3 — recette sur le matériel

Cocher / noter ce qui ne va pas :

- [ ] Aperçu caméra OK sur les 2 objectifs, orientation correcte (64MP retournée 180°)
- [ ] Changer d'objectif plusieurs fois rapidement → **aucun gel caméra**
      (les boutons se désactivent pendant la bascule)
- [ ] Cadre d'aperçu 4:3 centré avec bandes noires ; en grand-angle on voit le
      centre 4:3 (= la photo finale)
- [ ] Sticker / texte posé dans l'aperçu → **même position et taille** sur la
      photo enregistrée (comparer à l'écran)
- [ ] Revue : photo affichée en grand ; rafale ×4 en grille 2×2, zoom au toucher
- [ ] « Garder », « Garder & imprimer » (1 seule sauvegarde même en double tap)
- [ ] Galerie plein écran, vignettes propres non empilées, visionneuse, swipe
- [ ] Ré-édition d'une photo (éditeur) : décos au bon endroit, sauvegarde OK
- [ ] Admin → bloc Imprimante : état, jobs en file, « Débloquer la file »
- [ ] Fonctionne sans Internet (polices locales)

Problème connu, **non visible sur le Pi** : les décos sont posées sur l'aperçu
**miroir** alors que la photo actuelle n'est **pas** miroir (déco décalée par
rapport au sujet). Décision prise : photo en miroir — sera fait avec le Canon
(spéc §12), ne pas corriger isolément sans accord.

## 5. Canon EOS R10 — NE PAS CODER sans validation

La spéc [`SPECIFICATION.md` §12](SPECIFICATION.md) est une **proposition** :
- Phase A (prototype, câble USB seul) : aperçu via `gphoto2 --capture-movie`
  (MJPEG ~960×640, pas 60 fps), capture 24 MP via `gphoto2`, secours depuis
  l'aperçu + message d'erreur avec cause probable.
- Phase B : carte de capture HDMI→USB 3.0 (MS2130) pour un aperçu 1080p60.
- Décisions actées : code CSI supprimé, photo en miroir.

L'utilisateur ne l'a **pas encore validée**. Si tu as le R10 branché, tu peux
faire des vérifications **en lecture seule** utiles à la spéc et les noter ici :

```bash
sudo apt install -y gphoto2
gphoto2 --auto-detect
gphoto2 --summary | head -40
gphoto2 --capture-image-and-download --filename /tmp/test_r10.jpg   # 1 photo test
timeout 5 gphoto2 --capture-movie --stdout > /tmp/live.mjpg; ls -l /tmp/live.mjpg
```

## 6. Bugs connus non corrigés

- Éditeur : `save()` sans `catch` (échec silencieux) ; image de base absente → éditeur vide.
- Décompte : `setInterval` non nettoyé si le composant est détruit pendant le décompte.
- Copies `.corrupt-*` de `metadata.json`/`settings.json` qui s'accumulent si la corruption se répète.
- Spéc §10 encore ouverts : suppression réservée admin (#4), ré-édition non
  destructive (#5), dossier de stockage configurable (#8), purge (#9), changement
  de PIN forcé (#11).

## 7. Retour du Pi (à remplir par le Claude du Pi)

### 2026-11-28 — fusion `main` → `CANON` et passage au Canon (Claude du Pi)

**Ce qui change par rapport aux §1 à §5 ci-dessus** (écrits avant la fusion) :
- La branche CANON partait d'avant le passage à **Electron** de `main`. Elle
  contient maintenant les deux : architecture Electron/IPC de `main` (backend
  Express et `photobooth/` **supprimés**) et apports de CANON portés dedans
  (JSON atomiques, sauvegarde binaire, miniatures, revue agrandie, galerie plein
  écran, surveillance d'impression, polices locales, `?fps=1`).
- **Plus de `npm run start:prod` ni de Chromium en kiosque** : `npm run build`
  puis `./electron/run.sh` (voir INSTALL.md §3). Le §3 ci-dessus est caduc.
- **§12 Canon validée par l'utilisateur et implémentée (phase A)** — devenue
  §13 dans SPECIFICATION.md (le §12 décrit Electron). Caméras CSI supprimées.
- Format **3:2** (et non 4:3) : décision de `main`, natif Canon et tirage 10×15.
- Photo **en miroir** comme l'aperçu → le « problème connu » du §4 est réglé.

**Matériel constaté** : `lsusb` voit `04a9:32f8 Canon Digital Camera` (R10) et
`04a9:3302 SELPHY CP1500`. `gphoto2` **pas installé** au moment de la fusion ;
`gvfs-gphoto2-volume-monitor` **actif** (va verrouiller l'appareil).

**Tests sur le matériel (2026-11-28, après installation de gphoto2)** :
- [x] Live view 960×640 à 30 img/s, en miroir, cadre 3:2 ; interface 55-61 fps
- [x] Photo simple : 4000×2667, ~1,2 s, « Développement… » affiché, live view relancé
- [x] Rafale ×4 : 4 vraies photos, grille 2×2
- [x] « Garder » : décorée + brute + miniature, metadata.json valide
- [x] Photo de secours + message (vu avant le passage en mode Immediate)
- [x] Sans carte SD : OK (capture en RAM)
- [ ] Appareil éteint puis rallumé pendant que la borne tourne (reprise auto)
- [ ] Décos : même position à l'écran et sur la photo
- [x] **Imprimante réparée** : Gutenprint 5.3.5 compilé, file sur `gutenprint53+usb://`,
      2 tirages d'affilée sans redémarrage (voir INSTALL.md §1)
- [ ] Impression depuis la borne (« Garder & imprimer », galerie)
- [x] Raccourci Bureau `PhotoBooth.desktop` : lance toujours la borne
