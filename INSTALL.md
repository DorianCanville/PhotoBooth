# Installation — notes Raspberry Pi (impression)

Commandes à exécuter UNE FOIS sur le Pi (imprimante Canon SELPHY CP1500).

```bash
# 1. Ne pas stopper la file CUPS après une erreur : on réessaie le job courant.
#    (par défaut CUPS applique « stop-printer » : la file s'arrête et les jobs
#    suivants sont acceptés par `lp` mais restent bloqués.)
sudo lpadmin -p Canon_SELPHY_CP1500 -o printer-error-policy=retry-current-job

# 2. L'utilisateur qui lance le backend doit pouvoir faire cupsenable/cupsaccept/cancel.
sudo usermod -aG lpadmin $USER
#    puis se déconnecter / reconnecter (ou redémarrer) pour activer le groupe.
```

Vérifications :

```bash
lpstat -p Canon_SELPHY_CP1500 -l   # état de l'imprimante
lpstat -o Canon_SELPHY_CP1500      # jobs en file
lpoptions -p Canon_SELPHY_CP1500 -l | grep -i error   # (ou: lpadmin -p ... -l)
```

Si la file est bloquée : écran admin → « Imprimante » → « Débloquer la file »
(ou `cancel -a Canon_SELPHY_CP1500 && cupsenable Canon_SELPHY_CP1500 && cupsaccept Canon_SELPHY_CP1500`).
Le nom de la file se change avec la variable d'environnement `PRINTER_NAME`.
