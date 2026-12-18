# Entrada de voz (Qwen3-ASR)

Grave como de costume no DSH. Ao parar, o Qwen transcreve a gravação inteira no Mac com chip da Apple que executa o DSH.

**Os quatro modelos padrão do Qwen3-ASR reconhecem chinês e inglês na mesma gravação.** Tanto o 0.6B quanto
o 1.7B têm versões de 4 e 8 bits.

- Recomendamos o **0.6B de 8 bits** pelo equilíbrio entre velocidade de transcrição, precisão e uso de memória.
- **FormalASR** é um modelo experimental que pode reformular o chinês falado em chinês escrito.

Ative a **Entrada de voz** integrada e este plugin.
Escolha um modelo e clique em **Usar para ditado**.
Se você já usa o Qwen, clique em **Trocar** para mudar de modelo.
O plugin reutiliza o download existente do 1.7B de 8 bits.
Apenas baixar não altera o mecanismo de voz.

Desativar este plugin interrompe o Qwen e mantém os modelos baixados.
