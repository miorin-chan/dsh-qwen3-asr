# Spracheingabe (Qwen3-ASR)

Sobald du die Aufnahme stoppst, transkribiert Qwen sie vollständig auf dem DSH-Host, ohne Audiodaten hochzuladen.
Alle Standardmodelle von Qwen3-ASR erkennen Chinesisch und Englisch in derselben Aufnahme.

- Auf **Macs mit Apple Chip** stehen fünf MLX-Modelle zur Wahl.
  0.6B und 1.7B gibt es mit je 4 oder 8 Bit. Voreingestellt ist **0.6B mit 8 Bit**.
  Ein vorhandenes 1.7B-Modell mit 8 Bit verwendet Qwen weiter.
  Das experimentelle Modell **FormalASR** kann gesprochenes Chinesisch in Schriftsprache umformulieren.
- Auf **Intel-Macs** sowie unter **Windows** (x64 oder ARM64) und **Linux** (x64 oder ARM64,
  glibc 2.27+) läuft das ONNX-Q8-Modell auf der lokalen CPU.
  Zur Wahl stehen **0.6B** (Standard) und 1.7B.

Aktiviere die integrierte **Spracheingabe** und dieses Plugin.
Lade ein Modell herunter, wähle es aus und klicke auf **Für Spracheingabe nutzen**.
Ist Qwen bereits aktiv, klicke beim gewünschten Modell auf **Wechseln**.

Der Download ändert den aktiven Dienst nicht. Wenn du das Plugin deaktivierst, stoppt Qwen.
Die Modelle bleiben gespeichert.
