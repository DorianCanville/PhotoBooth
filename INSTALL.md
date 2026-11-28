# Installation — notes Raspberry Pi

Commandes à exécuter **une fois** sur le Pi. Voir aussi [`REPRISE.md`](REPRISE.md)
pour l'état de la branche `CANON` et la suite du travail.

---

## 1. Imprimante Canon SELPHY CP1500 — backend Gutenprint (OBLIGATOIRE)

### Pourquoi

Symptôme constaté en soirée : **seule la 1re impression sort**, les suivantes
restent bloquées, et il faut redémarrer le Pi **et** l'imprimante. Ce n'est pas
le code de l'appli (elle ne fait qu'un `lp -d Canon_SELPHY_CP1500 -n 1 <fichier>`).

Cause : la file CUPS utilise le **backend USB standard** (`usb://Canon/...`).
D'après le mainteneur de Gutenprint, la CP1500 ne respecte pas complètement la
classe USB imprimante : avec ce backend, le dialogue USB se bloque après le
1er travail. Il recommande le **backend USB de Gutenprint** (support CP1500
ajouté en oct. 2022), et **pas** `ipp-usb`.
Sources : [Gutenprint SF — CP1500](https://sourceforge.net/p/gimp-print/discussion/4359/thread/b93ee68000/),
[Gutenprint SF — libusb](https://sourceforge.net/p/gimp-print/discussion/4359/thread/75f8bd2f3b/),
[pibooth #473](https://github.com/pibooth/pibooth/issues/473).

Vérifier le backend actuel :

```bash
lpstat -v Canon_SELPHY_CP1500
#   usb://Canon/...                → backend standard : À CORRIGER (cas constaté)
#   gutenprint53+usb://...         → bon backend
#   ipp://localhost:60000/...      → ipp-usb : à remplacer aussi
```

### Procédure (imprimante allumée, branchée en USB)

```bash
# 1) Gutenprint à jour
sudo apt update && sudo apt install -y printer-driver-gutenprint
dpkg -l | grep -i gutenprint          # noter la version

# 2) URI et modèle Gutenprint de la CP1500
sudo lpinfo -v | grep -i -E "gutenprint|selphy|canon"
lpinfo -m | grep -i cp1500
#   Il faut : une URI « gutenprint53+usb://... » ET une ligne modèle CP1500.
#   Si l'une manque → Gutenprint trop ancien pour la CP1500 : NE PAS supprimer
#   la file, s'arrêter et noter les sorties (il faudra un Gutenprint ≥ snapshot
#   2022-10 compilé depuis les sources).

# 3) Écarter ipp-usb (il accapare l'imprimante) — sans effet s'il est absent
sudo systemctl disable --now ipp-usb 2>/dev/null; true

# 4) Recréer la file avec le MÊME nom (l'appli n'a rien à changer)
sudo lpadmin -x Canon_SELPHY_CP1500
sudo lpadmin -p Canon_SELPHY_CP1500 -E \
  -v '<URI de l'étape 2>' \
  -m '<MODELE de l'étape 2>' \
  -o printer-error-policy=retry-current-job

# 5) Format par défaut = carte postale (100×148 mm)
lpoptions -p Canon_SELPHY_CP1500 -l | grep -i -E "pagesize|media"
sudo lpadmin -p Canon_SELPHY_CP1500 -o PageSize=<valeur Postcard listée ci-dessus>
```

### Test d'acceptation

Deux impressions d'affilée **sans redémarrer** :

```bash
F="$(ls -t /home/raspberry/Documents/photobooth/Application/*_raw.jpg | head -1)"
lp -d Canon_SELPHY_CP1500 "$F"
# attendre la sortie de la 1re photo, puis :
lp -d Canon_SELPHY_CP1500 "$F"
lpstat -o Canon_SELPHY_CP1500        # la file doit être vide à la fin
```

En cas d'échec, regarder **juste après** :

```bash
sudo tail -n 80 /var/log/cups/error_log
```

---

## 2. Droits pour l'appli (relance automatique de la file)

Le backend relance la file si CUPS l'a stoppée (`cupsenable`, `cupsaccept`,
`cancel`). L'utilisateur qui lance le backend doit être dans `lpadmin` :

```bash
sudo usermod -aG lpadmin $USER
# puis se déconnecter / reconnecter (ou redémarrer)
```

Vérifications :

```bash
lpstat -p Canon_SELPHY_CP1500 -l   # état de l'imprimante
lpstat -o Canon_SELPHY_CP1500      # jobs en file
```

Si la file est bloquée : écran admin → « Imprimante » → « Débloquer la file »
(ou `cancel -a Canon_SELPHY_CP1500 && cupsenable Canon_SELPHY_CP1500 && cupsaccept Canon_SELPHY_CP1500`).
Le nom de la file se change avec la variable d'environnement `PRINTER_NAME`.

---

## 3. Lancer l'appli en production (fluidité)

`npm run dev` (= `ng serve`) n'est **pas optimisé**. Sur la borne :

```bash
npm install --prefix backend && npm install --prefix frontend   # après un pull
npm run start:prod      # build prod du front + backend qui le sert sur :3000
```

Chromium en kiosque sur `http://localhost:3000`. Mesure des fps :
`http://localhost:3000/?fps=1` (compteur en haut à gauche : fps + pire frame).

---

## 4. Canon EOS R10 (à venir — voir SPECIFICATION.md §12)

```bash
sudo apt install -y gphoto2
gphoto2 --auto-detect          # doit lister le Canon EOS R10
# L'auto-montage GNOME/gvfs verrouille l'appareil → le désactiver :
systemctl --user mask gvfs-gphoto2-volume-monitor.service 2>/dev/null
systemctl --user stop gvfs-gphoto2-volume-monitor.service 2>/dev/null
```

Réglages boîtier : JPEG L fine (pas de RAW), extinction auto OFF, son OFF.
Alimentation conseillée : fausse batterie DR-E18 + AC-E6N.
