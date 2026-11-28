// Pont sécurisé renderer ↔ main. Expose une API minimale `window.photobooth`
// qui remplace les appels HTTP de l'ancien backend. contextIsolation = true,
// donc le renderer (Angular) n'a accès qu'à ces fonctions, rien d'autre.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('photobooth', {
  isElectron: true,
  getPhotos: () => ipcRenderer.invoke('photos:list'),
  savePhoto: (dataUrl, dataUrlRaw) => ipcRenderer.invoke('photos:save', { dataUrl, dataUrlRaw }),
  deletePhoto: (id) => ipcRenderer.invoke('photos:delete', id),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:put', patch),
  // Impression. `print` rend la main dès que CUPS a ACCEPTÉ le travail : la
  // photo n'est pas encore sortie. L'état réel se lit avec `printerStatus()`
  // (voir electron/printer.js et IMPRESSION-FILE-ATTENTE.md).
  print: (photoId, variant) => ipcRenderer.invoke('print', { photoId, variant }),
  printerStatus: () => ipcRenderer.invoke('printer:status'),
  printerCancelAll: () => ipcRenderer.invoke('printer:cancelAll'),
  printerReset: () => ipcRenderer.invoke('printer:reset'),
  // URL d'affichage d'un fichier photo (servi par le protocole pbphoto://).
  photoUrl: (filename) => `pbphoto://local/${filename}`,

  // Caméra : le flux est produit par rpicam-vid côté processus principal et
  // servi en MJPEG sur la boucle locale (voir electron/camera.js). Le renderer
  // n'ouvre plus lui-même la caméra — getUserMedia ne savait pas choisir le
  // capteur sur cette borne.
  cameraLenses: () => ipcRenderer.invoke('camera:lenses'),
  cameraStart: (lens) => ipcRenderer.invoke('camera:start', lens),
  cameraStop: () => ipcRenderer.invoke('camera:stop'),
});
