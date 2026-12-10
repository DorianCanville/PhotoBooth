# À corriger — File d'attente d'impression qui s'accumule

> Document de travail rédigé le **2026-09-09** après un vidage manuel de la file
> CUPS. **Aucune ligne de code n'a encore été modifiée.** Ce fichier décrit le
> constat, le diagnostic et le plan de correction, pour reprendre le sujet plus tard.
>
> Voir [`SPECIFICATION.md`](SPECIFICATION.md) §8 (Impression) et
> [`CLAUDE.md`](CLAUDE.md) règle n°1 (journal à mettre à jour au moment du correctif).

---

## 1. Constat

Le 2026-09-09 à 21:17, l'imprimante **Canon SELPHY CP1500** avait :

- **5 travaux en attente** (`Canon_SELPHY_CP1500-10, -13, -16, -17, -18`), le plus
  ancien déposé à **21:05**, soit plus de 10 minutes de retard ;
- **18 travaux** au total dans l'historique de la journée, dont des rafales
  quasi simultanées :

  | Travail | Heure de dépôt |
  |---|---|
  | `-11` | 21:10:27 |
  | `-12` | 21:11:03 |
  | `-13` | 21:11:06 |
  | `-14` | 21:11:08 |
  | `-15` | 21:11:21 |
  | `-16` | 21:11:24 |

  → **6 tirages demandés en 1 minute**, dont 3 en 5 secondes. Ce ne sont pas des
  tirages voulus : ce sont des appuis répétés sur le bouton « Imprimer » parce que
  rien ne sortait.

- un état résiduel : `lpstat -p` annonce
  `now printing Canon_SELPHY_CP1500-0 … Printing page 1, 92%`
  alors qu'**aucun travail n'est actif** (`lpstat -W not-completed -o` est vide).
  Le travail `-0` n'existe pas dans l'historique : c'est un état bloqué du backend USB.

Action corrective appliquée sur le moment (rien de plus) :

```bash
cancel -a Canon_SELPHY_CP1500
```

---

## 2. Diagnostic

### Cause immédiate : `lp` rend la main sans rien imprimer

`electron/main.js` (handler `print`, ~ligne 126) :

```js
exec(`lp -d ${PRINTER_NAME} -n 1 -o ${PRINT_FIT} "${filePath}"`, (err, stdout, stderr) => {
  if (err) return reject(new Error(stderr || 'Print failed'));
  photo.printed = true;          // ← marqué imprimé alors que rien n'est sorti
  writeMeta(meta);
  resolve({ ok: true, jobInfo: stdout.trim() });
});
```

`lp` ne fait qu'**empiler un travail dans CUPS** : il réussit tant que le
démon accepte la requête, même si l'imprimante est hors papier, hors cartouche,
débranchée, ou bloquée comme ici. Conséquences en chaîne :

1. l'application affiche « OK » et écrit `printed = true` → **l'information est fausse** ;
2. l'utilisateur ne voit aucune photo sortir, et rappuie ;
3. chaque appui ajoute un travail : la file grossit sans limite ;
4. quand l'imprimante repart, elle sort **toute la pile** — plusieurs exemplaires
   de la même photo, et du papier gâché (encre SELPHY = consommable par cartouche).

### Cause du blocage initial (non confirmée)

Le travail fantôme `-0` figé à 92 % pointe vers le **backend USB**
(`usb://Canon/SELPHY%20CP1500?serial=B326013118067063`) : fin de papier, fin de
cartouche, ou perte du lien USB en cours de tirage. À confirmer au prochain
incident, en lisant le journal CUPS (nécessite root) :

```bash
sudo tail -n 100 /var/log/cups/error_log
lpstat -l -p Canon_SELPHY_CP1500     # « Alerts » / raisons d'état
```

### Facteur aggravant : aucun garde-fou côté interface

`gallery.component.ts` a bien un signal `printing` qui désactive le bouton
**pendant** l'appel IPC, mais celui-ci se termine en ~100 ms (le temps que `lp`
réponde). Rien n'empêche donc d'enchaîner les appuis, ni de demander un tirage
alors que 5 travaux attendent déjà.

---

## 3. Plan de correction

À faire dans cet ordre : le point A rend le problème visible, le B empêche de
l'aggraver, le C nettoie.

### A. Dire la vérité sur l'état du tirage *(priorité 1)*

- Récupérer l'**identifiant du travail** rendu par `lp` (`stdout` du type
  `request id is Canon_SELPHY_CP1500-42 (1 file(s))`) et le conserver.
- Nouveau handler IPC `printer:status` → exécute
  `lpstat -W not-completed -o -p <PRINTER_NAME>` et renvoie
  `{ jobs: [...], printerState, stateReasons, blocked }`.
- Ne plus écrire `printed = true` à l'empilement : passer la photo à
  `printed = true` seulement quand le travail **a disparu de la file des
  non-terminés** (donc réellement sorti). Stocker en attendant
  `printJobId` + `printStatus: 'queued' | 'done' | 'failed'` dans `metadata.json`.
- Côté galerie : remplacer le « OK » immédiat par un état « en cours d'impression »,
  et afficher un message explicite si le travail reste en file au-delà d'un délai
  (~60 s pour une SELPHY, un tirage prend ~45 s).

### B. Empêcher l'empilement *(priorité 1)*

- **Refuser** un nouveau tirage si la file contient déjà un travail non terminé
  pour cette imprimante, ou si l'imprimante est `stopped` / a des `stateReasons`
  d'erreur. Renvoyer une erreur explicite (« imprimante occupée / bloquée »),
  pas un `ok: true`.
- Verrou côté `main.js` (pas seulement côté composant) : l'IPC est la seule porte
  d'entrée, c'est là que la règle doit vivre.
- Garder le bouton désactivé jusqu'à ce que `printer:status` indique la file vide,
  et non jusqu'au retour de `lp`.

### C. Vider / réparer sans passer par le terminal *(priorité 2)*

- Handler IPC `printer:cancelAll` → `cancel -a <PRINTER_NAME>`, exposé dans
  l'**écran admin derrière le PIN** (« Vider la file d'attente »), avec
  confirmation et affichage du nombre de travaux annulés.
- Bouton « Réactiver l'imprimante » → `cupsenable <PRINTER_NAME>` +
  `cupsaccept <PRINTER_NAME>` (utile après un blocage : CUPS met souvent la file
  en `stopped`).
- Afficher la file dans l'admin (nombre de travaux, plus ancien dépôt) : c'est
  l'information qui manquait le 2026-09-09.

### D. Réglages CUPS à vérifier *(priorité 3)*

À évaluer, sans les appliquer à l'aveugle :

```bash
cupsctl                       # voir la configuration courante
# Pistes :
#   ErrorPolicy=abort-job     → un travail en échec est abandonné au lieu de
#                               bloquer la file (défaut = stop-printer)
#   MaxJobs / PreserveJobHistory / PreserveJobFiles
#                             → borner l'historique (18 travaux conservés ici)
```

Un `ErrorPolicy` en `abort-job` correspond mieux à une borne photo : mieux vaut
perdre un tirage que geler la file toute la soirée. À décider, puis à inscrire
dans [`SPECIFICATION.md`](SPECIFICATION.md) §8.

### E. Purge de l'état résiduel

L'état fantôme (`now printing … 92%`) ne part pas avec `cancel -a`. Séquence de
remise à zéro complète (demande root) :

```bash
cancel -a -x Canon_SELPHY_CP1500      # + supprime l'historique des travaux
sudo systemctl restart cups
lpstat -t                             # doit être propre : « scheduler is running », file vide
```

---

## 4. Commandes de diagnostic à garder sous la main

| But | Commande |
|---|---|
| Travaux réellement en attente | `lpstat -W not-completed -o` |
| Historique (terminés + annulés) | `lpstat -W all -o` |
| État de l'imprimante + raisons | `lpstat -l -p Canon_SELPHY_CP1500` |
| Vue d'ensemble CUPS | `lpstat -t` |
| Annuler tous les travaux | `cancel -a Canon_SELPHY_CP1500` |
| Annuler + purger l'historique | `cancel -a -x Canon_SELPHY_CP1500` |
| Réactiver une file arrêtée | `cupsenable Canon_SELPHY_CP1500` |
| Journal CUPS (root) | `sudo tail -f /var/log/cups/error_log` |

---

## 5. Fichiers à toucher au moment du correctif

| Fichier | Modification attendue |
|---|---|
| `electron/main.js` | handler `print` (suivi du travail, verrou), nouveaux handlers `printer:status`, `printer:cancelAll`, `printer:enable` |
| `electron/preload.js` | exposer les nouveaux canaux IPC |
| `frontend/src/app/core/services/storage.service.ts` | signatures `printerStatus()`, `cancelAllPrints()`, type `Photo` enrichi (`printJobId`, `printStatus`) |
| `frontend/.../gallery/gallery.component.ts/.html` | état « en cours d'impression », blocage si file non vide, message d'erreur explicite |
| `frontend/.../admin/…` | panneau file d'attente + boutons vider / réactiver |
| `SPECIFICATION.md` §8 | contrat : `printed = true` **seulement** après sortie réelle ; un seul travail en file à la fois ; `ErrorPolicy` retenue |
| `FONCTIONNALITES.md` | nouvelle fonctionnalité « gestion de la file d'impression » |
| `JOURNAL.md` | entrée en haut du tableau (règle n°1) |

---

## 6. Critères de vérification

1. Imprimante **débranchée** → un appui sur « Imprimer » affiche une erreur claire,
   `printed` reste `false`, **aucun** travail n'est empilé.
2. Imprimante **sans papier** → même comportement ; après rechargement, le tirage
   en attente sort **une seule fois**.
3. **10 appuis rapides** sur « Imprimer » → **1 seul** travail dans `lpstat -o`.
4. Tirage normal → `printed = true` seulement quand la photo est sortie.
5. Admin → « Vider la file » ramène `lpstat -W not-completed -o` à vide.
