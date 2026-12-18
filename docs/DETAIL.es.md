# Entrada de voz (Qwen3-ASR)

Al detener la grabación, Qwen la transcribe por completo en el equipo que ejecuta DSH sin subir el audio a la nube.
Todos los modelos estándar de Qwen3-ASR reconocen chino e inglés en una misma grabación.

- Los **Mac con chip de Apple** ofrecen cinco modelos MLX.
  Tanto 0.6B como 1.7B tienen versiones de 4 y 8 bits.
  El modelo predeterminado es **0.6B de 8 bits**.
  Qwen reutiliza la descarga de 1.7B de 8 bits si ya existe.
  El modelo experimental **FormalASR** puede reformular el chino hablado como chino escrito.
- En **Mac con Intel**, **Windows** (x64 o ARM64) y **Linux** (x64 o ARM64, glibc 2.27+),
  la CPU local ejecuta el modelo ONNX Q8 que elijas.
  Puedes usar **0.6B** (predeterminado) o 1.7B.

Activa la **Entrada de voz** integrada y este plugin.
Descarga y selecciona un modelo y pulsa **Usar para dictado**.
Si ya usas Qwen, pulsa **Cambiar** junto al modelo que prefieras.

La descarga no cambia el motor activo.
Al desactivar el plugin, Qwen se detiene y los modelos descargados se conservan.
