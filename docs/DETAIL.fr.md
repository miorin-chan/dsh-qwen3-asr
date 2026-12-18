# Saisie vocale (Qwen3-ASR)

Enregistrez comme d’habitude dans DSH.
Une fois l’enregistrement arrêté, Qwen transcrit l’intégralité de la prise sur le Mac à puce Apple qui exécute DSH.

**Les quatre modèles standard de Qwen3-ASR reconnaissent le chinois et l’anglais dans un même enregistrement.**
Les modèles 0.6B et 1.7B existent chacun en version 4 bits et 8 bits.

- Nous conseillons **0.6B 8 bits** pour son équilibre entre vitesse de transcription, précision et mémoire utilisée.
- **FormalASR** est un modèle expérimental qui peut reformuler le chinois parlé en chinois écrit.

Activez **Saisie vocale** intégrée et ce plugin.
Choisissez un modèle et cliquez sur **Utiliser pour la dictée**.
Si vous utilisez déjà Qwen, cliquez sur **Choisir** pour changer de modèle.
Le plugin réutilise votre téléchargement 1.7B 8 bits existant.
Le téléchargement seul ne modifie pas votre moteur de saisie vocale.

La désactivation de ce plugin arrête Qwen et conserve vos modèles téléchargés.
