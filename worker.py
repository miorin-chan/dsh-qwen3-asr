"""Resident Qwen3-ASR worker. Stdout is reserved for the UTF-8 JSON protocol."""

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


def load_mlx(directory, max_tokens):
    import mlx.core as mx
    from mlx_audio.stt.utils import load_model

    if not mx.metal.is_available():
        raise RuntimeError('Qwen3-ASR requires MLX with an Apple GPU')
    mx.set_default_device(mx.gpu)
    model = load_model(directory)

    def generate(audio, language=None, hotwords=None):
        return model.generate(
            audio, language=language, hotwords=hotwords, temperature=0.0,
            max_tokens=max_tokens, chunk_duration=1200,
        ).text

    return generate


def load_onnx(directory, max_tokens):
    import sherpa_onnx

    # Only pass ASCII paths to the native model loader, even on a Windows
    # profile with a non-ASCII name. WAV paths are absolute and opened by Python.
    os.chdir(directory)
    recognizer = sherpa_onnx.OfflineRecognizer.from_qwen3_asr(
        conv_frontend='conv_frontend.onnx', encoder='encoder.int8.onnx',
        decoder='decoder.int8.onnx', tokenizer='.', provider='cpu', num_threads=4,
        # ~1560 audio tokens at 120 s, plus prompt and up to 2048 output tokens.
        # The default 512-token cache truncates long recordings before decoding.
        max_total_len=4096, max_new_tokens=max_tokens,
    )
    languages = {'zh': 'Chinese', 'en': 'English', 'yue': 'Cantonese', 'ja': 'Japanese', 'ko': 'Korean'}

    def generate(audio, language=None, hotwords=None):
        stream = recognizer.create_stream()
        if language:
            stream.set_option('language', languages[language])
        if hotwords:
            stream.set_option('hotwords', ','.join(hotwords))
        stream.accept_waveform(16000, audio)
        recognizer.decode_stream(stream)
        return stream.result.text

    return generate


with contextlib.redirect_stdout(sys.stderr):
    import numpy as np

    load = {'mlx': load_mlx, 'onnx': load_onnx}[os.environ['QWEN3_BACKEND']]
    generate = load(Path(os.environ['QWEN3_MODEL_DIR']), int(os.environ['QWEN3_MAX_NEW_TOKENS']))
    # Execute the inference path once per process without reading a microphone.
    generate(np.zeros(16000, dtype=np.float32))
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
            text = generate(pcm, request.get('language'), request.get('hotwords'))
        send({
            'id': request_id, 'text': text, 'audioSeconds': len(pcm) / 16000,
            'inferenceSeconds': time.perf_counter() - started,
        })
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        send({'id': request_id, 'error': str(error)})
