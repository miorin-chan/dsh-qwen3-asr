# Spracheingabe (Qwen3-ASR)

Nimm wie gewohnt in DSH auf. Nach dem Stoppen transkribiert Qwen die gesamte Aufnahme auf dem Mac mit Apple Chip,
auf dem DSH läuft.

**Alle vier Standardmodelle von Qwen3-ASR erkennen Chinesisch und Englisch in derselben Aufnahme.** 0.6B
und 1.7B gibt es jeweils als 4-Bit- und 8-Bit-Version.

- Wir empfehlen **0.6B 8-Bit** für die gute Balance aus Transkriptionsgeschwindigkeit, Genauigkeit und Speicherbedarf.
- **FormalASR** ist ein experimentelles Modell, das gesprochenes Chinesisch
  in geschriebenes Chinesisch umformulieren kann.

Aktiviere die integrierte **Spracheingabe** und dieses Plugin.
Wähle ein Modell und klicke auf **Für Spracheingabe nutzen**.
Wenn du Qwen bereits verwendest, klicke auf **Wechseln**, um das Modell zu wechseln.
Das Plugin verwendet deinen vorhandenen 1.7B-8-Bit-Download wieder.
Allein der Download ändert deine Spracheingabe-Engine nicht.

Wenn du dieses Plugin deaktivierst, wird Qwen beendet und deine heruntergeladenen Modelle bleiben erhalten.
