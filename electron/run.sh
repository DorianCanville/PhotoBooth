#!/bin/bash
# Lance la borne PhotoBooth en application de bureau Electron (autonome, sans
# backend HTTP ni Node séparé).
cd "$(dirname "$0")" || exit 1

# Appareil photo : Canon EOS R10 — aperçu par sa sortie HDMI via un boîtier de
# capture USB (lu par le renderer, getUserMedia), photo par USB (gphoto2,
# electron/camera.js). Prérequis : `sudo apt install gphoto2` et l'auto-montage
# gvfs-gphoto2 désactivé (voir INSTALL.md §4).
#
# Aperçu HDMI : par défaut Chromium lit le boîtier en MJPEG (60 i/s, stable).
# PB_YUYV=1 ./electron/run.sh : image non compressée, plus nette (~52 i/s),
# via v4l2-no-mjpeg.so qui masque le MJPEG — DÉSACTIVÉ par défaut depuis le
# 2026-12-10 : en YUYV le boîtier a eu des erreurs USB (-71) et des
# réinitialisations, dont une au démarrage → secours USB (spéc §13.6).
if [ -n "$PB_YUYV" ]; then
  if [ ! -f v4l2-no-mjpeg.so ] || [ v4l2-no-mjpeg.c -nt v4l2-no-mjpeg.so ]; then
    gcc -O2 -Wall -shared -fPIC -o v4l2-no-mjpeg.so v4l2-no-mjpeg.c -ldl \
      || echo "[run] compilation de v4l2-no-mjpeg.so impossible : aperçu en MJPEG" >&2
  fi
  [ -f v4l2-no-mjpeg.so ] && export LD_PRELOAD="$PWD/v4l2-no-mjpeg.so${LD_PRELOAD:+:$LD_PRELOAD}"
fi

# --no-sandbox reste requis : le chrome-sandbox fourni n'est pas setuid root
# sur cette borne locale.
exec ./node_modules/.bin/electron . --no-sandbox "$@"
