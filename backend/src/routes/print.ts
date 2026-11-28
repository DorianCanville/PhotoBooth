import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { PHOTOS_DIR, PRINTER_NAME } from '../config';
import { readMeta, writeMeta } from '../jsonStore';

const router = Router();

interface CmdResult { ok: boolean; stdout: string; stderr: string; }

/** Exécute une commande SANS shell (pas d'injection, pas de souci de quotes). */
function run(cmd: string, args: string[]): Promise<CmdResult> {
  return new Promise(resolve => {
    // LC_ALL=C : sortie CUPS en anglais quelle que soit la langue du Pi, sinon le
    // parsing de lpstat (« disabled », « is idle »…) échoue avec un locale français.
    execFile(cmd, args, { timeout: 15000, env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? err?.message ?? '') });
    });
  });
}

type PrinterState = 'idle' | 'printing' | 'stopped' | 'unknown';

interface PrinterStatus {
  printer: string;
  state: PrinterState;
  reason: string;
  accepting: boolean;
  jobs: { id: string; user?: string; size?: string; date?: string }[];
}

/** Lit l'état de la file CUPS (lpstat -p -l, -a, -o). */
async function getStatus(): Promise<PrinterStatus> {
  const status: PrinterStatus = { printer: PRINTER_NAME, state: 'unknown', reason: '', accepting: true, jobs: [] };

  const p = await run('lpstat', ['-p', PRINTER_NAME, '-l']);
  if (p.ok) {
    const head = p.stdout.split('\n')[0] ?? '';
    // « printer X is idle.  enabled since … » / « now printing X-12.  enabled since … » /
    // « printer X disabled since … - <raison> »
    if (/disabled/i.test(head)) status.state = 'stopped';
    else if (/now printing/i.test(head)) status.state = 'printing';
    else if (/is idle/i.test(head)) status.state = 'idle';
    const dash = head.indexOf(' - ');
    if (dash >= 0) status.reason = head.slice(dash + 3).trim();
    // Raison détaillée éventuelle (« Alerts: … » dans la sortie longue).
    const alerts = p.stdout.match(/Alerts:\s*(.+)/i);
    if (alerts && !status.reason) status.reason = alerts[1].trim();
  } else {
    status.reason = p.stderr.trim() || 'lpstat indisponible';
  }

  const a = await run('lpstat', ['-a', PRINTER_NAME]);
  if (a.ok) status.accepting = !/not accepting/i.test(a.stdout);

  const o = await run('lpstat', ['-o', PRINTER_NAME]);
  if (o.ok) {
    // « Canon_SELPHY_CP1500-12   user   1234567   Sat 28 Nov 2026 10:00:00 »
    for (const line of o.stdout.split('\n')) {
      const m = line.match(/^(\S+-\d+)\s+(\S+)\s+(\d+)\s+(.*)$/);
      if (m) status.jobs.push({ id: m[1], user: m[2], size: m[3], date: m[4].trim() });
    }
  }
  return status;
}

/**
 * Réactive la file si CUPS l'a arrêtée (politique d'erreur par défaut
 * « stop-printer ») ou si elle n'accepte plus de jobs. Renvoie un message
 * d'erreur si c'est impossible (droits), sinon null.
 */
async function ensureQueueReady(): Promise<string | null> {
  const st = await getStatus();
  if (st.state === 'stopped') {
    console.warn(`[Print] File « ${PRINTER_NAME} » arrêtée (${st.reason || 'raison inconnue'}) → cupsenable`);
    const r = await run('cupsenable', [PRINTER_NAME]);
    if (!r.ok) return `File d'impression arrêtée et impossible de la relancer : ${r.stderr.trim()}`;
  }
  if (!st.accepting) {
    console.warn(`[Print] File « ${PRINTER_NAME} » n'accepte plus de jobs → cupsaccept`);
    const r = await run('cupsaccept', [PRINTER_NAME]);
    if (!r.ok) return `La file d'impression refuse les jobs : ${r.stderr.trim()}`;
  }
  return null;
}

// POST /api/print  { photoId, variant? }  variant: 'deco' (défaut) | 'raw'
router.post('/', async (req: Request, res: Response) => {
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

  // Débloque la file si CUPS l'a stoppée après une erreur précédente.
  const blocked = await ensureQueueReady();
  if (blocked) { res.status(500).json({ error: 'Print failed', detail: blocked }); return; }

  // Toujours 1 copie (décision produit).
  const r = await run('lp', ['-d', PRINTER_NAME, '-n', '1', filePath]);
  if (!r.ok) {
    res.status(500).json({ error: 'Print failed', detail: r.stderr });
    return;
  }
  // « request id is Canon_SELPHY_CP1500-12 (1 file(s)) »
  const jobId = r.stdout.match(/request id is (\S+)/i)?.[1];

  // Relecture : les métadonnées ont pu changer pendant l'exécution de `lp`
  // (nouvelle photo sauvegardée, suppression) — on ne réécrit pas une copie périmée.
  const fresh = readMeta();
  const target = fresh.find(p => p.id === photoId);
  if (target) { target.printed = true; writeMeta(fresh); }
  res.json({ ok: true, jobId, jobInfo: r.stdout.trim() });
});

// GET /api/print/status — état de l'imprimante et de la file
router.get('/status', async (_req: Request, res: Response) => {
  res.json(await getStatus());
});

// POST /api/print/reset — annule tous les jobs puis réactive la file (admin)
router.post('/reset', async (_req: Request, res: Response) => {
  const c = await run('cancel', ['-a', PRINTER_NAME]);
  const e = await run('cupsenable', [PRINTER_NAME]);
  const a = await run('cupsaccept', [PRINTER_NAME]);
  console.warn(`[Print] Reset file « ${PRINTER_NAME} » : cancel=${c.ok} enable=${e.ok} accept=${a.ok}`);
  if (!e.ok || !a.ok) {
    res.status(500).json({ error: 'Reset failed', detail: (e.stderr || a.stderr).trim() });
    return;
  }
  res.json({ ok: true, status: await getStatus() });
});

export default router;
