# AGENTS.local

This file supplements [AGENTS.md](AGENTS.md).

- Keep `README.md` (English) and `README.zh.md` (Chinese) for users; read [DESIGN.md](DESIGN.md)
  before changing product behavior, and find implementation notes through [docs/README.md](docs/README.md).
- The JavaScript Host entry is [index.js](index.js).
  [runtime.js](runtime.js) selects and prepares the runtime for the machine;
  [worker.js](worker.js) manages the resident Python process [worker.py](worker.py), which runs MLX or ONNX inference.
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
