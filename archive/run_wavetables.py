"""
Turn a GPS activity (lat/lng + elevation) into wavetable frames.

Two modes:

  morph     The original method from the video: longitude, elevation and latitude
            each become one frame, and the 16-frame table morphs between them.

  progress  The wavetable position follows the run. The route is cut into
            stretches (by distance, so stops at traffic lights don't count; by
            default 20 stretches of 5% each, end to end), and each keyframe is built from its own stretch:
              - how far the road bends sideways from a straight line (smooth shape)
              - the direction of travel (jumps at every corner, adds brightness)
              - the climbs and descents in that stretch
            The frames between keyframes are gradual blends, so sweeping the
            wavetable position doesn't click. Every frame starts and ends at zero,
            so it loops without a click too. Sweeping the position plays the run
            from start to finish.
"""

import os

import numpy as np

from serum_wavetable import FRAME_SIZE, write_serum_wavetable

MODES = ("morph", "progress")
# Serum switches between frames as the wavetable position moves, so a big difference between
# neighbouring frames is heard as a click. 256 frames (Serum's maximum) keeps each step small.
DEFAULT_FRAMES = {"morph": 256, "progress": 256}


def wav_transform(arr, num_samples=FRAME_SIZE):
    """Stretch/compress a stream to num_samples, centre it on 0 and peak-normalise to +/-1."""
    arr = np.asarray(arr, dtype=float)
    out = np.interp(np.linspace(0, len(arr) - 1, num_samples), np.arange(len(arr)), arr)
    out -= np.mean(out)
    peak = np.max(np.abs(out))
    if peak > 0:
        out /= peak
    return out


def morph_frames(latlng, altitude, num_frames=16):
    """Original method: morph longitude -> elevation -> latitude across num_frames."""
    from osc_gen import sig

    latlng = np.asarray(latlng, dtype=float)
    waves = (wav_transform(latlng[:, 1]), wav_transform(altitude), wav_transform(latlng[:, 0]))
    return np.array(sig.morph(waves, num_frames))


def _to_metres(latlng):
    """Project lat/lng onto a flat local grid in metres (fine at the scale of one activity)."""
    lat, lng = latlng[:, 0], latlng[:, 1]
    x = (lng - lng[0]) * 111_320 * np.cos(np.radians(lat.mean()))
    y = (lat - lat[0]) * 110_540
    return x, y


def _detrend(v):
    """Remove the straight line from first to last value, so the frame starts and ends at 0."""
    return v - np.linspace(v[0], v[-1], len(v))


def _smooth(v, width):
    if width < 2:
        return v
    kernel = np.ones(width) / width
    padded = np.pad(v, width // 2, mode="edge")
    return np.convolve(padded, kernel, mode="same")[width // 2: width // 2 + len(v)]


def progress_frames(latlng, altitude, num_frames=256, brightness=0.5, elevation=0.5,
                    window=0.05, keyframes=20):
    """Run-progress wavetable: keyframes built from successive stretches of the route,
    with gradual blends between them filling num_frames.

    brightness: 0 = smooth (route bends only), 1 = bright (direction changes only).
    elevation:  how much the climbs in each stretch shape its frame (0 = ignore hills).
    window:     length of each stretch as a fraction of the route.
    keyframes:  how many stretches are turned into real frames. More = more detail from
                the run but bigger jumps between frames (clicks when sweeping in Serum).
                Set it equal to num_frames for no blending.
    """
    keyframes = max(2, min(keyframes, num_frames))
    keys = _progress_keyframes(latlng, altitude, keyframes, brightness, elevation, window)
    if keyframes == num_frames:
        return keys
    # Blend from each keyframe to the next, then bring every frame back to full level.
    pos = np.linspace(0, keyframes - 1, num_frames)
    i = np.minimum(pos.astype(int), keyframes - 2)
    t = (pos - i)[:, None]
    frames = (1 - t) * keys[i] + t * keys[i + 1]
    frames /= np.maximum(np.abs(frames).max(axis=1, keepdims=True), 1e-9)
    return frames


def _progress_keyframes(latlng, altitude, num_frames, brightness, elevation, window):
    latlng = np.asarray(latlng, dtype=float)
    altitude = np.asarray(altitude, dtype=float)
    x, y = _to_metres(latlng)

    # Resample evenly by distance, about every 2 m.
    dist = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
    keep = np.r_[True, np.diff(dist) > 0]  # drop stationary duplicates
    dist, x, y, altitude = dist[keep], x[keep], y[keep], altitude[keep]
    if len(dist) < 2 or dist[-1] < 50:
        raise ValueError("route too short for progress frames")
    step = 2.0
    n = max(int(dist[-1] / step), num_frames * 64)
    u = np.linspace(0, dist[-1], n)
    X, Y, A = (np.interp(u, dist, v) for v in (x, y, altitude))

    # Direction of travel, smoothed over ~20 m so GPS jitter doesn't read as corners.
    heading = np.unwrap(np.arctan2(np.gradient(Y), np.gradient(X)))
    heading = _smooth(heading, int(20 / (dist[-1] / n)))

    # Overlapping stretches of fixed length, sliding evenly from start to finish.
    width = min(max(window, 1 / num_frames), 1.0)
    starts = np.linspace(0, 1 - width, num_frames)
    parts = []
    for start in starts:
        a = int(start * n)
        b = min(int((start + width) * n), n)
        px, py = X[a:b], Y[a:b]
        cx, cy = px[-1] - px[0], py[-1] - py[0]
        chord = np.hypot(cx, cy) or 1.0
        side = ((px - px[0]) * cy - (py - py[0]) * cx) / chord  # signed distance from straight line
        turn = _detrend(heading[a:b])
        climb = _detrend(A[a:b])
        parts.append((side, turn, climb))

    # Scale each ingredient by its largest value across the whole run, so a gentle
    # stretch stays gentle relative to a twisty one before the frame is normalised.
    scale = [max(np.abs(p[i]).max() for p in parts) or 1.0 for i in range(3)]
    frames = []
    for side, turn, climb in parts:
        v = ((1 - brightness) * side / scale[0]
             + brightness * turn / scale[1]
             + elevation * climb / scale[2])
        frames.append(wav_transform(v))

    # Which way is "up" depends on which way the road bends. That's inaudible on a held note,
    # but flipping between neighbouring frames makes sweeps dip in volume, so keep each
    # frame the same way up as the one before it.
    for i in range(1, len(frames)):
        if np.dot(frames[i], frames[i - 1]) < 0:
            frames[i] = -frames[i]
    return np.array(frames)


def make_frames(latlng, altitude, mode="morph", num_frames=None, **opts):
    """Build frames with the given mode; num_frames defaults to DEFAULT_FRAMES[mode]."""
    if mode not in MODES:
        raise ValueError(f"unknown mode {mode!r}; choose from {MODES}")
    num_frames = num_frames or DEFAULT_FRAMES[mode]
    if mode == "morph":
        return morph_frames(latlng, altitude, num_frames)
    return progress_frames(latlng, altitude, num_frames, **opts)


def save_wavetables(frames, name, vital_dir, serum_dir=None, title=None, samplerate=48000):
    """Write <name>.wav (16-bit, as before, for Vital) and <name>_serum.wav. Returns both paths."""
    from osc_gen import wavetable

    serum_dir = serum_dir or vital_dir
    os.makedirs(vital_dir, exist_ok=True)
    os.makedirs(serum_dir, exist_ok=True)
    vital_path = os.path.join(vital_dir, name + ".wav")
    serum_path = os.path.join(serum_dir, name + "_serum.wav")
    wt = wavetable.WaveTable(len(frames))
    wt.waves = list(frames)
    wt.to_wav(vital_path, samplerate=samplerate)
    write_serum_wavetable(frames, serum_path, samplerate=samplerate, title=title or name)
    return vital_path, serum_path
