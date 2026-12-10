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

### ✅ Fait le 2026-11-28 sur la borne

Le Gutenprint de Debian trixie (5.3.4, snapshot de **juin 2022**) ne connaît
**pas** la CP1500 : il a fallu compiler **Gutenprint 5.3.5**. Procédure suivie :

```bash
sudo apt install -y libcups2-dev libcupsimage2-dev libusb-1.0-0-dev
mkdir -p ~/src && cd ~/src
curl -L -o gutenprint-5.3.5.tar.xz \
  https://sourceforge.net/projects/gimp-print/files/gutenprint-5.3/5.3.5/gutenprint-5.3.5.tar.xz/download
tar -xJf gutenprint-5.3.5.tar.xz && cd gutenprint-5.3.5
./configure --prefix=/usr --sysconfdir=/etc --disable-static --without-gimp2 \
  --disable-libgutenprintui2 --disable-samples --disable-escputil --disable-test --without-doc
make -j4
sudo bash /home/raspberry/Documents/photobooth/Application/PhotoBooth/scripts/install-selphy.sh
```

`scripts/install-selphy.sh` retire le Gutenprint Debian, installe la 5.3.5,
vérifie l'URI `gutenprint53+usb://` et le modèle CP1500 **avant** de toucher à la
file, puis la recrée sous le même nom. ⚠️ Ne pas réinstaller
`printer-driver-gutenprint` par apt (il écraserait la 5.3.5).

Si le 1er envoi échoue avec `libusb error -7` : l'imprimante est figée par un
ancien travail → l'éteindre/rallumer ; CUPS relance le travail sous 5 min.

### Procédure d'origine (pour mémoire)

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

## 2. Droits pour l'appli (dépannage de la file)

Depuis l'admin (« Imprimante » → « Vider la file » / « Réactiver »), l'appli
lance `cancel`, `cupsenable` et `cupsaccept` (`electron/printer.js`).
L'utilisateur qui lance la borne doit être dans `lpadmin` :

```bash
sudo usermod -aG lpadmin $USER
# puis se déconnecter / reconnecter (ou redémarrer)
```

Vérifications :

```bash
lpstat -p Canon_SELPHY_CP1500 -l   # état de l'imprimante
lpstat -o Canon_SELPHY_CP1500      # jobs en file
```

Si la file est bloquée : écran admin → « Imprimante » → « Vider la file » puis « Réactiver l'imprimante »
(ou `cancel -a Canon_SELPHY_CP1500 && cupsenable Canon_SELPHY_CP1500 && cupsaccept Canon_SELPHY_CP1500`).
Le nom de la file se change avec la variable d'environnement `PRINTER_NAME`.

---

## 3. Lancer la borne

L'appli est une **application de bureau Electron** (plus de backend Express ni
de Chromium en kiosque) :

```bash
npm install --prefix frontend && npm install --prefix electron   # après un pull
npm run build            # build prod du frontend (requis après modif du front)
./electron/run.sh        # lance la borne
PB_FPS=1 ./electron/run.sh   # idem + compteur FPS (fps + pire frame)
```

Le panneau « Diagnostic » de l'aperçu donne aussi la cadence reçue / affichée.

---

## 4. Canon EOS R10 (OBLIGATOIRE — voir SPECIFICATION.md §13)

```bash
sudo apt install -y gphoto2
gphoto2 --auto-detect          # doit lister le Canon EOS R10
v4l2-ctl --list-devices        # doit lister le boîtier HDMI (« Guermok USB3 Video »)
# L'auto-montage GNOME/gvfs verrouille l'appareil → le désactiver :
systemctl --user mask gvfs-gphoto2-volume-monitor.service 2>/dev/null
systemctl --user stop gvfs-gphoto2-volume-monitor.service 2>/dev/null
```

Branchements : **USB-C du R10 → Pi** (photo 24 MP) et **micro-HDMI du R10 →
boîtier de capture → port USB 3.0 (bleu) du Pi** (aperçu). Sans image HDMI, la
borne passe d'elle-même sur l'aperçu USB de secours (pastille « ⚠ Aperçu USB »).

Réglages boîtier : **mode photo** P/Av (en mode vidéo le R10 ne prend pas de
photo), JPEG L fine (pas de RAW seul), extinction auto OFF, son OFF.
Sortie HDMI (menu appareil photo, page 7) : « Affichage HDMI » = appareil +
moniteur, « Veille : basse rés. » = Désac. ; appuyer sur **INFO** jusqu'à une
image sans icônes. **Mettre une carte SD** : sans carte la photo marche (capture
en RAM, vérifié le 2026-11-28) mais le R10 incruste « Pas de carte » sur l'aperçu
HDMI. Penser à couper l'extinction auto : en veille, l'appareil
disparaît de l'USB ; la borne le reprend toute seule à son retour.

Vérification une fois l'appli lancée : admin → « Appareil photo » → « Photo test ».
Alimentation conseillée : fausse batterie DR-E18 + AC-E6N.
