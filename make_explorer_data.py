#!/usr/bin/env python3
"""
Build data.json for the Route Wave Explorer page (explorer/index.html).

Each run becomes the route map, its 32 stretches with their bend / heading / hill
ingredients, the progress-mode keyframes, and morph mode's longitude / elevation /
latitude waves, all computed with the same code that makes the wavetables.

From GPX files:
    python3 make_explorer_data.py runs/*.gpx --out explorer/data.json

From Strava activity ids (uses strava_credentials.json, like generate_wavetables.py):
    python3 make_explorer_data.py --strava 21106601010 21071115436 --out explorer/data.json

For a public page, hide where your runs start and finish:
    --hide-ends 400   leaves the first and last 400 m off the map
    --rotate          turns each map by a random angle
Neither changes the wavetables: bends, turns and hills don't depend on which way the
map faces, and the hidden ends are still in the sound, just not drawn.
"""

import argparse
import json
import os
import random
import sys

import numpy as np

from run_wavetables import _detrend, _progress_keyframes, _smooth, _to_metres, wav_transform

NUM_KEYS = 32
WINDOW = 0.04
MAP_POINTS = 400
INGREDIENT_POINTS = 90
WAVE_SAMPLES = 512


def explorer_run(run_id, latlng, altitude, label, sub, hide_ends=0.0, rotate=False):
    latlng = np.asarray(latlng, dtype=float)
    altitude = np.asarray(altitude, dtype=float)
    x, y = _to_metres(latlng)
    dist = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
    keep = np.r_[True, np.diff(dist) > 0]
    dist, x, y, alt = dist[keep], x[keep], y[keep], altitude[keep]
    n = max(int(dist[-1] / 2.0), NUM_KEYS * 64)
    u = np.linspace(0, dist[-1], n)
    X, Y, A = (np.interp(u, dist, v) for v in (x, y, alt))
    heading = _smooth(np.unwrap(np.arctan2(np.gradient(Y), np.gradient(X))), int(20 / (dist[-1] / n)))

    # Map coordinates: optionally rotated, with the ends optionally hidden (None = not drawn).
    angle = random.uniform(0, 2 * np.pi) if rotate else 0.0
    c, s = np.cos(angle), np.sin(angle)
    MX, MY = X * c - Y * s, X * s + Y * c
    hidden = (u < hide_ends) | (u > dist[-1] - hide_ends)

    def point(i):
        return None if hidden[i] else [round(float(MX[i]), 1), round(float(MY[i]), 1)]

    idx = np.linspace(0, n - 1, MAP_POINTS).astype(int)
    route = [point(i) for i in idx]

    stretches = []
    for start in np.linspace(0, 1 - WINDOW, NUM_KEYS):
        a = int(start * n)
        b = min(int((start + WINDOW) * n), n)
        px, py = X[a:b], Y[a:b]
        cx, cy = px[-1] - px[0], py[-1] - py[0]
        chord = np.hypot(cx, cy) or 1.0
        side = ((px - px[0]) * cy - (py - py[0]) * cx) / chord
        turn = np.degrees(_detrend(heading[a:b]))
        k = np.linspace(0, b - a - 1, INGREDIENT_POINTS).astype(int)
        stretches.append({
            "a": round(a / (n - 1) * (MAP_POINTS - 1)),
            "b": round((b - 1) / (n - 1) * (MAP_POINTS - 1)),
            "km": [round(u[a] / 1000, 2), round(u[b - 1] / 1000, 2)],
            "p0": point(a), "p1": point(b - 1),
            "along": [round(float(u[a + i] - u[a])) for i in k],
            "side": [round(float(side[i]), 1) for i in k],
            "turn": [round(float(turn[i]), 1) for i in k],
            "elev": [round(float(A[a + i]), 1) for i in k],
        })

    keys = _progress_keyframes(latlng, altitude, NUM_KEYS, 0.5, 0.5, WINDOW)
    step = keys.shape[1] // WAVE_SAMPLES
    waves = [[round(float(v), 3) for v in kf[::step]] for kf in keys]

    # Morph mode's three source waves: each whole stream squeezed into one cycle.
    def axis(v):
        return [round(float(s), 3) for s in wav_transform(v)[::step]]
    axes = {"lon": axis(latlng[:, 1]), "ele": axis(altitude), "lat": axis(latlng[:, 0])}
    return {"id": run_id, "day": label, "where": sub, "km": round(dist[-1] / 1000, 2),
            "route": route, "stretches": stretches, "keys": waves, "axes": axes}


def from_gpx(path):
    from gpx_to_wavetable import read_gpx
    latlng, altitude, title = read_gpx(path)
    stem = os.path.splitext(os.path.basename(path))[0]
    return stem, latlng, altitude, title or stem, ""


def from_strava(ids, creds_path):
    import requests
    from generate_wavetables import fetch_streams, get_access_token, load_credentials
    creds = load_credentials(creds_path)
    header = {"Authorization": "Bearer " + get_access_token(creds, creds_path)}
    for aid in ids:
        res = requests.get(f"https://www.strava.com/api/v3/activities/{aid}", headers=header, timeout=30)
        res.raise_for_status()
        act = res.json()
        streams = fetch_streams(header, aid)
        if streams is None:
            print(f"{aid}: skipped (no GPS/elevation data)", file=sys.stderr)
            continue
        local = act.get("start_date_local", "")
        sub = f"{local[:10]} {local[11:16]}".strip()
        yield str(aid), streams[0], streams[1], act.get("name") or str(aid), sub


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("gpx", nargs="*", help="GPX files")
    parser.add_argument("--strava", nargs="+", default=[], metavar="ID", help="Strava activity ids")
    parser.add_argument("--credentials", default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                              "strava_credentials.json"))
    parser.add_argument("--out", default="explorer/data.json")
    parser.add_argument("--hide-ends", type=float, default=0, metavar="METRES",
                        help="leave this many metres off the map at the start and finish")
    parser.add_argument("--rotate", action="store_true", help="turn each map by a random angle")
    args = parser.parse_args()
    if not args.gpx and not args.strava:
        parser.error("give GPX files and/or --strava activity ids")

    sources = [from_gpx(p) for p in args.gpx]
    if args.strava:
        sources += list(from_strava(args.strava, args.credentials))

    runs = []
    for run_id, latlng, altitude, label, sub in sources:
        try:
            runs.append(explorer_run(run_id, latlng, altitude, label, sub, args.hide_ends, args.rotate))
            print(f"{label}: {runs[-1]['km']:.2f} km")
        except ValueError as e:
            print(f"{label}: skipped ({e})", file=sys.stderr)
    if not runs:
        sys.exit("no runs to write")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump({"runs": runs}, f, separators=(",", ":"))
    print(f"Wrote {args.out} ({os.path.getsize(args.out) // 1024} KB, {len(runs)} runs)")


if __name__ == "__main__":
    main()
