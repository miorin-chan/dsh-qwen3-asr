# Agent Guidelines

Bundle-specific rules for `@miorin/dsh-qwen3-asr`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, `plugins/AGENTS.md`, and `.agents/skills/`.

- Keep `README.md` (English) and `README.zh.md` (Chinese) for users; read [DESIGN.md](DESIGN.md)
  before changing product behavior, and find implementation notes through [docs/README.md](docs/README.md).
- The JavaScript Host entry is [index.js](index.js).
- [runtime.js](runtime.js) selects and prepares the available engines for the machine (`transcribe.cpp` `gguf`
  by default on prebuilt platforms, plus Python `mlx` or `onnx`); [worker.js](worker.js) supervises either the
  isolated Node process [worker-gguf.js](worker-gguf.js) (using [wav.js](wav.js) to parse 16 kHz mono PCM16 WAV)
  or the resident Python process [worker.py](worker.py).
- [manager.js](manager.js) handles model selection and permissions, and [models.js](models.js) pins versions,
  file sizes, and SHA-256 checksums.
- `npm run build` bundles the settings panel from [panel.js](panel.js) into `client.js`, which Git ignores.
  Migrate to TypeScript as separate work.
- The package name, plugin row id, and provider ID affect installed links and voice selection.
  To change a display name, update only the metadata in `locale/`.
- Model the settings panel on the native voice input settings, reusing host controls, icons, and theme variables.
  Check side spacing, control alignment, keyboard focus, and model preparation feedback
  in light and dark themes and narrow layouts.
- Keep models, machine-specific settings, and local dependencies out of Git.
- Before committing, run the checks in the README and format Markdown with `docs/scripts/reflow md <path>`.
