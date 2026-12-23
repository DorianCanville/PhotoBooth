// Pont sécurisé renderer ↔ main. Expose une API minimale `window.photobooth`
// qui remplace les appels HTTP de l'ancien backend. contextIsolation = true,
// donc le renderer (Angular) n'a accès qu'à ces fonctions, rien d'autre.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('photobooth', {
  isElectron: true,
  getPhotos: () => ipcRenderer.invoke('photos:list'),
  // { deco, raw, thumb, thumbRaw } : JPEG binaires (Uint8Array), sans base64.
  savePhoto: (parts) => ipcRenderer.invoke('photos:save', parts),
  deletePhoto: (id) => ipcRenderer.invoke('photos:delete', id),
  // Génération a posteriori des miniatures manquantes (galerie fluide).
  readPhotoFile: (filename) => ipcRenderer.invoke('photos:read', filename),
  setThumbs: (id, parts) => ipcRenderer.invoke('photos:setThumbs', id, parts),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:put', patch),
  // Place libre, copie des soirées du PC vers la clé, éjection (library.js, usb.js).
  storageStatus: () => ipcRenderer.invoke('storage:status'),
  pcDays: () => ipcRenderer.invoke('storage:days'),
  copyDays: (days) => ipcRenderer.invoke('storage:copyDays', days),
  deleteDays: (days) => ipcRenderer.invoke('storage:deleteDays', days),
  storageProgress: () => ipcRenderer.invoke('storage:progress'),
  ejectKey: () => ipcRenderer.invoke('storage:eject'),
  formatKey: (id) => ipcRenderer.invoke('storage:format', id), // EFFACE la clé
  // Clé débranchée : le stockage vient de repasser sur le PC.
  onKeyLost: (cb) => { ipcRenderer.on('storage:keyLost', () => cb()); },
  // Images de « Décos PhotoBooth » : noms, puis { mime, bytes }.
  listDecos: () => ipcRenderer.invoke('deco:list'),
  readDeco: (name) => ipcRenderer.invoke('deco:read', name),
  // Boîte de choix ouverte sur « Décos PhotoBooth » (Bureau) → data URL ou null.
  pickDeco: () => ipcRenderer.invoke('deco:pick'),
  // Impression. `print` rend la main dès que CUPS a ACCEPTÉ le travail : la
  // photo n'est pas encore sortie. L'état réel se lit avec `printerStatus()`
  // (voir electron/printer.js et IMPRESSION-FILE-ATTENTE.md).
  print: (photoId, variant, page) => ipcRenderer.invoke('print', { photoId, variant, page }),
  printerStatus: () => ipcRenderer.invoke('printer:status'),
  printerCancelAll: () => ipcRenderer.invoke('printer:cancelAll'),
  printerReset: () => ipcRenderer.invoke('printer:reset'),
  // URL d'affichage d'un fichier photo (servi par le protocole pbphoto://).
  photoUrl: (filename) => `pbphoto://local/${filename}`,

  // Appareil photo Canon piloté par le processus principal — voir
  // electron/camera.js. L'aperçu (source 'hdmi' = boîtier de capture, 'usb' =
  // live view gphoto2 de secours) est servi en MJPEG sur la boucle locale ;
  // `cameraCapture` déclenche l'appareil par USB et renvoie le JPEG 24 MP.
  cameraStatus: () => ipcRenderer.invoke('camera:status'),
  cameraStart: (source) => ipcRenderer.invoke('camera:start', source),
  cameraStop: () => ipcRenderer.invoke('camera:stop'),
  cameraCapture: () => ipcRenderer.invoke('camera:capture'),
});
