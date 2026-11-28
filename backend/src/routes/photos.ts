import { Router, Request, Response, NextFunction } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { PHOTOS_DIR } from '../config';
import { readMeta, writeMeta, writeFileAtomic, PhotoMeta } from '../jsonStore';

const router = Router();
if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });

// Upload multipart en mémoire (3 JPEG de quelques Mo max chacun) : évite le
// base64 JSON (+33 % de taille, parse coûteux) utilisé auparavant.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024, files: 3 },
});
const uploadFields = upload.fields([
  { name: 'deco', maxCount: 1 },
  { name: 'raw', maxCount: 1 },
  { name: 'thumb', maxCount: 1 },
]);

// GET /api/photos
router.get('/', (_req: Request, res: Response) => {
  res.json(readMeta());
});

// GET /api/photos/:id/file
router.get('/:id/file', (req: Request, res: Response) => {
  const meta = readMeta();
  const photo = meta.find(p => p.id === req.params['id']);
  if (!photo) { res.status(404).json({ error: 'Photo not found' }); return; }
  const filePath = path.join(PHOTOS_DIR, photo.filename);
  if (!fs.existsSync(filePath)) { res.status(404).json({ error: 'File missing' }); return; }
  res.sendFile(filePath);
});

// POST /api/photos  (multipart/form-data : deco [obligatoire], raw?, thumb?)
router.post(
  '/',
  (req: Request, res: Response, next: NextFunction) => {
    uploadFields(req, res, (err: unknown) => {
      if (err) { res.status(400).json({ error: 'Upload invalide', detail: String(err) }); return; }
      next();
    });
  },
  (req: Request, res: Response) => {
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const deco = files['deco']?.[0];
    const raw = files['raw']?.[0];
    const thumb = files['thumb']?.[0];
    if (!deco) { res.status(400).json({ error: 'deco required' }); return; }

    const id = uuidv4();
    const filename = `${id}.jpg`;
    const filenameRaw = raw ? `${id}_raw.jpg` : undefined;
    const filenameThumb = thumb ? `${id}_thumb.jpg` : undefined;
    const written: string[] = [];

    try {
      writeFileAtomic(path.join(PHOTOS_DIR, filename), deco.buffer);
      written.push(filename);
      if (raw && filenameRaw) {
        writeFileAtomic(path.join(PHOTOS_DIR, filenameRaw), raw.buffer);
        written.push(filenameRaw);
      }
      if (thumb && filenameThumb) {
        writeFileAtomic(path.join(PHOTOS_DIR, filenameThumb), thumb.buffer);
        written.push(filenameThumb);
      }

      const photo: PhotoMeta = {
        id, filename, filenameRaw, filenameThumb,
        createdAt: new Date().toISOString(), printed: false,
      };
      const meta = readMeta();
      meta.push(photo);
      writeMeta(meta);
      res.status(201).json(photo);
    } catch (e) {
      // Échec d'écriture : on retire les fichiers orphelins (pas de photo « fantôme »).
      written.forEach(f => { try { fs.unlinkSync(path.join(PHOTOS_DIR, f)); } catch { /* déjà absent */ } });
      console.error('[photos] sauvegarde échouée :', e);
      res.status(500).json({ error: 'Save failed' });
    }
  },
);

// DELETE /api/photos/:id
router.delete('/:id', (req: Request, res: Response) => {
  const meta = readMeta();
  const idx = meta.findIndex(p => p.id === req.params['id']);
  if (idx === -1) { res.status(404).json({ error: 'Not found' }); return; }
  const [photo] = meta.splice(idx, 1);
  [photo.filename, photo.filenameRaw, photo.filenameThumb].filter(Boolean).forEach(f => {
    const fp = path.join(PHOTOS_DIR, f!);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  });
  writeMeta(meta);
  res.status(204).send();
});

export default router;
