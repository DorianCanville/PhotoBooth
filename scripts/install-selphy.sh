#!/bin/bash
# Installe Gutenprint 5.3.5 (compilé dans ~/src/gutenprint-5.3.5) et recrée la
# file Canon_SELPHY_CP1500 sur le backend USB Gutenprint (au lieu de usb://).
# Voir PhotoBooth/INSTALL.md §1. À lancer avec : sudo bash scripts/install-selphy.sh
set -euo pipefail

QUEUE=Canon_SELPHY_CP1500
SRC=${SRC:-/home/raspberry/src/gutenprint-5.3.5}
export LC_ALL=C

[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo"; exit 1; }
[ -x "$SRC/src/cups/backend_gutenprint" ] || { echo "Build introuvable dans $SRC"; exit 1; }

echo "== 1/5 Retrait du Gutenprint Debian (5.3.4 de 2022, sans CP1500)"
apt-get remove -y printer-driver-gutenprint libgutenprint9 libgutenprint-common

echo "== 2/5 Installation de Gutenprint 5.3.5"
make -C "$SRC" install >/tmp/gutenprint-install.log 2>&1 || { tail -20 /tmp/gutenprint-install.log; exit 1; }
ldconfig
systemctl restart cups
sleep 3

echo "== 3/5 Détection (rien n'est supprimé tant que tout n'est pas trouvé)"
URI=$(lpinfo -v | awk '{print $2}' | grep -iE '^gutenprint53\+usb://.*(cp1500|selphy)' | head -1 || true)
MODEL=$(lpinfo -m | awk '{print $1}' | grep -iE 'canon-cp1500' | grep -v simple | head -1 || true)
echo "   URI    : ${URI:-INTROUVABLE}"
echo "   Modèle : ${MODEL:-INTROUVABLE}"
if [ -z "$URI" ] || [ -z "$MODEL" ]; then
  echo "!! Arrêt : la file actuelle est conservée. Sorties utiles :"
  lpinfo -v | grep -iE 'usb|canon|gutenprint' || true
  lpinfo -m | grep -i cp1 || true
  exit 2
fi

echo "== 4/5 Recréation de la file $QUEUE (même nom : l'appli n'a rien à changer)"
cancel -a "$QUEUE" 2>/dev/null || true          # travail -26 bloqué depuis le 13/09
lpadmin -x "$QUEUE" 2>/dev/null || true
lpadmin -p "$QUEUE" -E -v "$URI" -m "$MODEL" -o printer-error-policy=retry-current-job
# Format carte postale 100×148 si proposé
PS=$(lpoptions -p "$QUEUE" -l | grep -i '^PageSize' | grep -oiE '\b(w288h432|Postcard[A-Za-z0-9]*)\b' | head -1 || true)
[ -n "$PS" ] && lpadmin -p "$QUEUE" -o PageSize="$PS" && echo "   PageSize = $PS"

echo "== 5/5 État"
lpstat -v "$QUEUE"
lpstat -l -p "$QUEUE" | head -3 || true
lpoptions -p "$QUEUE" -l | grep -iE '^(PageSize|StpiShrinkOutput)' || true
echo "OK — test : 2 impressions d'affilée sans redémarrer."
