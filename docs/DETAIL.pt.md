# Entrada de voz (Qwen3-ASR)

Quando você para de gravar, o Qwen transcreve a gravação inteira no computador que executa o DSH,
sem enviar o áudio para a nuvem.
Todos os modelos padrão do Qwen3-ASR reconhecem chinês e inglês na mesma gravação.

- Os **Macs com chip da Apple** oferecem cinco modelos MLX.
  Tanto o 0.6B quanto o 1.7B têm versões de 4 e 8 bits.
  O padrão é **0.6B de 8 bits**. O Qwen reutiliza o modelo 1.7B de 8 bits se você já o baixou.
  O modelo experimental **FormalASR** pode reformular o chinês falado em chinês escrito.
- Em **Macs com Intel**, no **Windows** (x64 ou ARM64) e no **Linux** (x64 ou ARM64,
  glibc 2.27+), o modelo ONNX Q8 usa a CPU local.
  Escolha entre **0.6B** (padrão) e 1.7B.

Ative a **Entrada de voz** integrada e este plugin.
Baixe e selecione um modelo e clique em **Usar para ditado**.
Se você já usa o Qwen, clique em **Trocar** ao lado do modelo desejado.

O download não altera o mecanismo ativo.
Desativar o plugin interrompe o Qwen e mantém os modelos baixados.
