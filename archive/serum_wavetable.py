"""
Write wavetables as .wav files that Serum (and Vital) load with the right frame size.

Serum looks for a 'clm ' chunk in the WAV header whose text starts with
"<!>2048" to know each frame is 2048 samples. Without it, Serum guesses the
frame boundaries, which usually slices a plain wavetable .wav incorrectly.
Vital assumes 2048-sample frames by default, so the same file works there too.
"""

import struct
import wave

import numpy as np

FRAME_SIZE = 2048
MAX_FRAMES = 256  # Serum's wavetable limit


def _clm_chunk(frame_size=FRAME_SIZE):
    # Same layout Serum itself writes: 48 bytes of ASCII.
    # The 8 digits after the frame size are flags; Serum only needs the "<!>NNNN" prefix.
    text = f"<!>{frame_size} 00000000 wavetable (www.xferrecords.com)".encode("ascii")
    return b"clm " + struct.pack("<I", len(text)) + text


def _info_chunk(title):
    # Standard RIFF INFO/INAM tag, so file browsers and DAWs can show the activity name.
    text = title.encode("utf-8", "replace") + b"\0"
    if len(text) % 2:
        text += b"\0"
    inam = b"INAM" + struct.pack("<I", len(text)) + text
    body = b"INFO" + inam
    return b"LIST" + struct.pack("<I", len(body)) + body


def write_serum_wavetable(frames, filename, samplerate=48000, title=None):
    """Write a sequence of equal-length single-cycle frames as a Serum wavetable.

    frames: 2D array-like (num_frames x 2048) or a 1D array whose length is a
            multiple of 2048. Values should be in [-1, 1].
    title:  optional name stored in the file's INFO tag (e.g. the activity name).
    Output is mono 32-bit float, which is what Serum exports.
    """
    data = np.asarray(frames, dtype=np.float32)
    if data.ndim == 2:
        if data.shape[1] != FRAME_SIZE:
            raise ValueError(f"each frame must be {FRAME_SIZE} samples, got {data.shape[1]}")
        data = data.reshape(-1)
    if data.ndim != 1 or len(data) % FRAME_SIZE:
        raise ValueError(f"total length must be a multiple of {FRAME_SIZE}")
    num_frames = len(data) // FRAME_SIZE
    if num_frames > MAX_FRAMES:
        raise ValueError(f"Serum supports at most {MAX_FRAMES} frames, got {num_frames}")

    data = np.clip(data, -1.0, 1.0).astype("<f4")
    payload = data.tobytes()

    # fmt chunk: WAVE_FORMAT_IEEE_FLOAT (3), mono, 32-bit, cbSize = 0
    fmt = struct.pack("<HHIIHHH", 3, 1, samplerate, samplerate * 4, 4, 32, 0)
    chunks = (
        b"fmt " + struct.pack("<I", len(fmt)) + fmt
        + b"fact" + struct.pack("<II", 4, len(data))
        + _clm_chunk()
        + (_info_chunk(title) if title else b"")
        + b"data" + struct.pack("<I", len(payload)) + payload
    )
    with open(filename, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WAVE" + chunks)


def read_wav_frames(filename):
    """Read a mono wavetable .wav (16-bit PCM or 32-bit float) into a float array."""
    try:
        import soundfile as sf
        data, _ = sf.read(filename, dtype="float32", always_2d=True)
        return data[:, 0]
    except ImportError:
        with wave.open(filename, "rb") as w:
            if w.getsampwidth() != 2:
                raise ValueError("install soundfile to read non-16-bit files")
            raw = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
            return raw[:: w.getnchannels()].astype(np.float32) / 32768.0


def convert_to_serum(in_path, out_path):
    """Re-save an existing 2048-sample-per-frame wavetable (e.g. one made for Vital) for Serum."""
    data = read_wav_frames(in_path)
    usable = len(data) - len(data) % FRAME_SIZE
    write_serum_wavetable(data[:usable], out_path)
    return usable // FRAME_SIZE
