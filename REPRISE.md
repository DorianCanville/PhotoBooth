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
npm install --prefix backend && npm install --prefix frontend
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

> Ajouter ici, daté : sorties clés (`lpstat -v`, version Gutenprint, résultat
> des tests d'impression), fps mesurés, cases de recette cochées/échouées.
> Toute modification de code → entrée dans `JOURNAL.md`. Commit sur `CANON`,
> puis `git push origin CANON` **seulement si l'utilisateur le demande**.

- _(vide)_
