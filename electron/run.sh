#!/bin/bash
# Lance la borne PhotoBooth en application de bureau Electron (autonome, sans
# backend HTTP ni Node séparé).
cd "$(dirname "$0")" || exit 1

# NOTE (2026-09-06) — `libcamerify` a été RETIRÉ.
# Les capteurs sont des caméras CSI pilotées par libcamera. On passait jusqu'ici
# par la couche de compatibilité V4L2 (`libcamerify`) pour que getUserMedia les
# voie, mais cette couche n'expose qu'UN SEUL capteur : la borne affichait
# toujours l'imx708 (grand angle) et la 64MP était inaccessible.
# Désormais le processus principal lance lui-même `rpicam-vid --camera N` et
# sert le flux en MJPEG sur la boucle locale (voir electron/camera.js).
# Conséquence : plus de LD_PRELOAD, donc `--no-zygote` n'est plus nécessaire
# (il ne servait qu'à contourner le crash du process GPU causé par ce preload).
#
# --no-sandbox reste requis : le chrome-sandbox fourni n'est pas setuid root
# sur cette borne locale.
exec ./node_modules/.bin/electron . --no-sandbox "$@"
