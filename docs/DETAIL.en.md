# Voice input (Qwen3-ASR)

Transcribes recordings locally on Apple Silicon with Qwen3-ASR 1.7B via MLX Audio.
The recorder works as before.

Run `npm run setup:mlx` in the plugin directory and select `Qwen3-ASR 1.7B (MLX, 8-bit)` in **Plugins → Voice input**.
Prepare about 2.47 GB of model files.
The process warms up before it reports ready, then stays loaded for later recordings.
