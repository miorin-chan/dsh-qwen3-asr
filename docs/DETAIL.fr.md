# Saisie vocale (Qwen3-ASR)

Quand vous arrêtez l’enregistrement, Qwen le transcrit en entier sur l’ordinateur qui exécute DSH,
sans envoyer l’audio à un serveur externe.
Tous les modèles standard de Qwen3-ASR reconnaissent le chinois et l’anglais dans un même enregistrement.

- Les **Mac à puce Apple** proposent cinq modèles MLX.
  Les modèles 0.6B et 1.7B existent en 4 et 8 bits.
  Le modèle par défaut est **0.6B 8 bits**.
  Qwen réutilise le modèle 1.7B 8 bits déjà téléchargé.
  Le modèle expérimental **FormalASR** peut reformuler le chinois parlé en chinois écrit.
- Sur **Mac à processeur Intel**, sous **Windows** (x64 ou ARM64) et sous **Linux** (x64 ou ARM64,
  glibc 2.27+), le modèle ONNX Q8 utilise le processeur local (CPU).
  Choisissez **0.6B** (par défaut) ou 1.7B.

Activez la **Saisie vocale** intégrée et ce plugin.
Téléchargez et sélectionnez un modèle, puis cliquez sur **Utiliser pour la dictée**.
Si Qwen est déjà actif, cliquez sur **Choisir** à côté du modèle voulu.

Le téléchargement ne change pas le moteur actif.
La désactivation du plugin arrête Qwen et conserve les modèles téléchargés.
