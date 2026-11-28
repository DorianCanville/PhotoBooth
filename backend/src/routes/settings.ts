import { Router, Request, Response } from 'express';
import * as path from 'path';
import { readJson, writeJsonAtomic } from '../jsonStore';

const router = Router();
const SETTINGS_FILE = path.join(__dirname, '../../settings.json');

const DEFAULTS = {
  theme: 'studio',
  accentOverride: '#d4a574',
  buttonSize: 1,
  adminPin: '1234',
  officialDeco: null as unknown,
  customStickers: [] as unknown[],
  savedTexts: [] as string[],
  // Rotation d'aperçu/capture par objectif (degrés, 0 ou 180). Les caméras
  // montées à l'envers se corrigent ici sans toucher au code.
  lensRotation: { normal: 180, wide: 0 } as Record<string, number>,
};

function readSettings() {
  // Fichier absent → défauts ; fichier corrompu → copie `.corrupt-<date>` puis défauts.
  return { ...DEFAULTS, ...readJson<Record<string, unknown>>(SETTINGS_FILE, {}) };
}

function writeSettings(data: unknown) {
  writeJsonAtomic(SETTINGS_FILE, data);
}

router.get('/', (_req: Request, res: Response) => {
  res.json(readSettings());
});

router.put('/', (req: Request, res: Response) => {
  const current = readSettings();
  const updated = { ...current, ...req.body };
  writeSettings(updated);
  res.json(updated);
});

export default router;
