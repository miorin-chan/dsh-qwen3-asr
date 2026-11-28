"""Resident MLX Qwen3-ASR worker. Stdout is reserved for the JSON protocol."""

import contextlib
import json
import os
from pathlib import Path
import sys
import time
import traceback
import wave


def send(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def read_wav(path):
    with wave.open(path, 'rb') as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            raise ValueError('Expected a 16 kHz mono PCM16 WAV recording')
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(np.float32) / 32768


def generate(model, audio, language=None, hotwords=None):
    return model.generate(
        audio, language=language, hotwords=hotwords, temperature=0.0,
        max_tokens=int(os.environ['QWEN3_MAX_NEW_TOKENS']), chunk_duration=1200,
    )


with contextlib.redirect_stdout(sys.stderr):
    import mlx.core as mx
    import numpy as np
    from mlx_audio.stt.utils import load_model

    if not mx.metal.is_available():
        raise RuntimeError('Qwen3-ASR requires MLX with an Apple GPU')
    mx.set_default_device(mx.gpu)
    model = load_model(Path(os.environ['QWEN3_MODEL_DIR']))
    # Execute the inference path once per process without reading a microphone.
    generate(model, np.zeros(16000, dtype=np.float32))
send({'type': 'ready'})

for line in sys.stdin:
    try:
        request = json.loads(line)
        request_id = request['id']
    except (ValueError, KeyError, TypeError):
        continue
    try:
        started = time.perf_counter()
        pcm = read_wav(request['wavPath'])
        with contextlib.redirect_stdout(sys.stderr):
            result = generate(model, pcm, request.get('language'), request.get('hotwords'))
        send({
            'id': request_id, 'text': result.text, 'audioSeconds': len(pcm) / 16000,
            'inferenceSeconds': time.perf_counter() - started,
        })
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        send({'id': request_id, 'error': str(error)})
