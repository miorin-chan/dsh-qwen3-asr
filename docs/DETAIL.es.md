# Entrada de voz (Qwen3-ASR)

Graba como de costumbre en DSH.
Al detener la grabación, Qwen transcribe la grabación completa en el Mac con chip de Apple que ejecuta DSH.

**Los cuatro modelos estándar de Qwen3-ASR reconocen chino e inglés en una misma grabación.** Tanto el 0.6B
como el 1.7B existen en versión de 4 y 8 bits.

- Recomendamos **0.6B de 8 bits** por su equilibrio entre velocidad de transcripción, precisión y uso de memoria.
- **FormalASR** es un modelo experimental que puede reformular el chino hablado como chino escrito.

Activa la **Entrada de voz** integrada y este plugin.
Elige un modelo y pulsa **Usar para dictado**.
Si ya usas Qwen, pulsa **Cambiar** para cambiar de modelo.
El plugin reutiliza tu descarga existente de 1.7B de 8 bits.
Descargar por sí solo no cambia tu motor de voz.

Desactivar este plugin detiene Qwen y conserva tus modelos descargados.
