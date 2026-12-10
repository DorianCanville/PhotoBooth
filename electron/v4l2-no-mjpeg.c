// v4l2-no-mjpeg — cache le format MJPEG des périphériques vidéo à la borne.
//
// POURQUOI (mesuré le 2026-12-10, voir SPECIFICATION.md §13.6) : Chromium,
// dès que la définition demandée dépasse 640×480, PRÉFÈRE le MJPEG s'il est
// proposé (v4l2_capture_delegate.cc, aucune option pour l'en empêcher). Le
// boîtier HDMI Guermok/MS2130 propose le même 1920×1080 @ 60 en MJPEG
// (compressé, ~30 % de détail en moins) ET en YUYV (non compressé, USB 3).
// En masquant le MJPEG, Chromium prend le YUYV : image nette, rien de plus à
// faire tourner (pas de ffmpeg ni de v4l2loopback).
//
// Chargé par electron/run.sh via LD_PRELOAD UNIQUEMENT avec PB_YUYV=1
// (désactivé par défaut depuis le 2026-12-10 : réinitialisations USB du
// boîtier en YUYV, voir SPECIFICATION.md §13.6). Compilé par run.sh s'il
// manque ou si ce fichier est plus récent.
//
// Effets : VIDIOC_ENUM_FMT saute les formats MJPEG/JPEG (indices renumérotés),
// VIDIOC_S_FMT / TRY_FMT / ENUM_FRAMESIZES / ENUM_FRAMEINTERVALS les refusent
// (EINVAL). Tout le reste passe tel quel au vrai ioctl.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdarg.h>
#include <sys/ioctl.h>
#include <linux/videodev2.h>

static int (*real_ioctl)(int, unsigned long, ...);

static int is_jpeg(__u32 f) {
  return f == V4L2_PIX_FMT_MJPEG || f == V4L2_PIX_FMT_JPEG;
}

int ioctl(int fd, unsigned long req, ...) {
  va_list ap;
  va_start(ap, req);
  void *arg = va_arg(ap, void *);
  va_end(ap);
  if (!real_ioctl) real_ioctl = (int (*)(int, unsigned long, ...))dlsym(RTLD_NEXT, "ioctl");

  // Chromium passe la requête en `int` signé : 0xc0405602 arrive en
  // 0xffffffffc0405602. Le noyau n'en lit que les 32 bits bas ; idem ici.
  switch ((unsigned int)req) {
    case VIDIOC_ENUM_FMT: {
      struct v4l2_fmtdesc *d = arg;
      __u32 want = d->index, seen = 0;
      for (__u32 real = 0;; real++) {
        d->index = real;
        int r = real_ioctl(fd, req, d);
        if (r < 0) { d->index = want; return r; }
        if (is_jpeg(d->pixelformat)) continue;
        if (seen++ == want) { d->index = want; return r; }
      }
    }
    case VIDIOC_S_FMT:
    case VIDIOC_TRY_FMT: {
      struct v4l2_format *f = arg;
      if (f->type == V4L2_BUF_TYPE_VIDEO_CAPTURE && is_jpeg(f->fmt.pix.pixelformat)) {
        errno = EINVAL;
        return -1;
      }
      break;
    }
    case VIDIOC_ENUM_FRAMESIZES:
      if (is_jpeg(((struct v4l2_frmsizeenum *)arg)->pixel_format)) { errno = EINVAL; return -1; }
      break;
    case VIDIOC_ENUM_FRAMEINTERVALS:
      if (is_jpeg(((struct v4l2_frmivalenum *)arg)->pixel_format)) { errno = EINVAL; return -1; }
      break;
  }
  return real_ioctl(fd, req, arg);
}
