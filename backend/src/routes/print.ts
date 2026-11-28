import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { PHOTOS_DIR, PRINTER_NAME } from '../config';
import { readMeta, writeMeta } from '../jsonStore';

const router = Router();

// POST /api/print  { photoId, variant? }  variant: 'deco' (défaut) | 'raw'
router.post('/', (req: Request, res: Response) => {
  const { photoId, variant = 'deco' } = req.body;
  if (!photoId) { res.status(400).json({ error: 'photoId required' }); return; }

  const meta = readMeta();
  const photo = meta.find(p => p.id === photoId);
  if (!photo) { res.status(404).json({ error: 'Photo not found' }); return; }

  // Choix de la version à imprimer : décorée (défaut) ou brute. On retombe sur
  // la version décorée si la brute n'existe pas.
  const filename = variant === 'raw' && photo.filenameRaw ? photo.filenameRaw : photo.filename;
  const filePath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filePath)) { res.status(404).json({ error: 'File missing' }); return; }

  // Toujours 1 copie (décision produit).
  const cmd = `lp -d ${PRINTER_NAME} -n 1 "${filePath}"`;
  exec(cmd, (err, stdout, stderr) => {
    if (err) {
      res.status(500).json({ error: 'Print failed', detail: stderr });
      return;
    }
    // Relecture : les métadonnées ont pu changer pendant l'exécution de `lp`
    // (nouvelle photo sauvegardée, suppression) — on ne réécrit pas une copie périmée.
    const fresh = readMeta();
    const target = fresh.find(p => p.id === photoId);
    if (target) { target.printed = true; writeMeta(fresh); }
    res.json({ ok: true, jobInfo: stdout.trim() });
  });
});

export default router;
