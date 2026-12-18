# Third-party notices

- The offline spelling dictionary combines the five JSON files in
  [CasePolice v2.2.1](https://github.com/made-in-common/case-police/tree/12999cfc321793cf846fdf9ed60bd1b93c2f9ae4/packages/case-police/dict)
  under the [MIT license](licenses/case-police-MIT.txt), copyright 2021 Anthony Fu.
- The AI name list contains only the `title` fields of the
  [LobeHub Icons v6.21.0 catalogue](https://github.com/lobehub/lobe-icons/blob/4ebfe28613454d2b6e71f7d40c44286d6624a155/src/toc.json),
  copyright 2023 LobeHub, under the [MIT license](licenses/lobe-icons-MIT.txt).
  Matching filters out ambiguous general words and gives CasePolice precedence on conflicts.
  The spelling of [MLX](https://github.com/ml-explore/mlx/tree/v0.30.0) follows Apple's project name.
- The dictation aliases in `asr-polish.json` are selected from the
  [asr-polish v0.19.3 correction dictionary](https://github.com/angus-hu-gzy/asr-polish/blob/db5f77436e433f3ede63e92400dd98dd1b594ccb/asr_polish/data/corrections.json),
  copyright 2026 angus-hu-gzy, under the [MIT license](licenses/asr-polish-MIT.txt).
  The plugin omits contextual entries and stores reviewed literal pairs with lowercase ASCII keys.
- `wanxiang.json` is adapted from the
  [Rime Wanxiang v18.4.1 mixed dictionary](https://github.com/amzxyz/rime-wanxiang/blob/7415c0dc523830bef3b919c1515bc2d9bffedda7/dicts/mixed.dict.yaml)
  by [amzxyz and contributors](https://github.com/amzxyz/rime-wanxiang), also credited
  to [Rime Wanxiang Data](https://github.com/amzxyz/rime-wanxiang-data).
  The technical names were selected, deduplicated, stripped of input codes and converted to JSON.
  This data, including the corresponding extracts from later releases, remains licensed
  under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ([license text](licenses/wanxiang-CC-BY-4.0.txt)).
  The plugin's MIT license applies to the integration code.
- Settings rows use `KnobsPanel` and `KnobRow` from `@miorin/dsh-plugin-knobs-ui@0.1.1`.
  The browser bundle includes these layouts under the [MIT license](licenses/dsh-plugin-knobs-ui-MIT.txt).
  DSH supplies React and its own UI controls at runtime.
- The waveform in `icon.svg` is from DeepSeek Harness's MIT-licensed
  [`@deepseek-ai/dsh-experimental-voice-input-bundle@0.2.2-rc.5`](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/experimental/voice-input-bundle),
  `packages/experimental/voice-input-bundle/icon.svg`.
  The waveform geometry and gradient are unchanged.
  See `licenses/deepseek-harness-MIT.txt` for the upstream copyright and license.
- The lower-right emblem is a simplified vector adaptation of the mark
  in [the Qwen3-ASR project's logo](https://qianwen-res.oss-cn-beijing.aliyuncs.com/Qwen3-ASR-Repo/logo.png),
  as displayed by the [upstream project](https://github.com/QwenLM/Qwen3-ASR).
  The text lockup is omitted.
  The mark identifies the model used by the plugin and does not imply affiliation or endorsement.
  See `licenses/qwen3-asr-Apache-2.0.txt` for the upstream project license, which does not grant trademark rights.
