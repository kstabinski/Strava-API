#!/usr/bin/env python3
"""
Build waverunner.json for the Waverunner page (synth and explainer) on kevinstabinski.com.

Each run is stored as its GPS track only: latitude and longitude in millionths of a degree
and altitude in tenths of a metre, each as the change from the previous point. That is
lossless for Strava's and most watches' precision, and small. The page works out the route
map, stretches, keyframes and synth wavetables itself, the same way it does for a GPX file.

    python3 make_waverunner_data.py --out ../kevinstabinski.com/waverunner.json \\
        --run cherry-blossom "Cherry Blossom 10 Miler" "Apr 2026" strava:18079400374 \\
        --run eugene "Eugene Marathon" "Apr 2026" runs/eugene.gpx

A source is a GPX file or strava:<activity id> (uses strava_credentials.json, like
generate_wavetables.py, and fetches every GPS point).
"""

import argparse
import json
import os
import sys

import numpy as np

from run_wavetables import _to_metres


def track_of(source, creds_path):
    if source.startswith("strava:"):
        from generate_wavetables import fetch_streams, get_access_token, load_credentials
        creds = load_credentials(creds_path)
        header = {"Authorization": "Bearer " + get_access_token(creds, creds_path)}
        streams = fetch_streams(header, source.split(":", 1)[1])
        if streams is None:
            raise ValueError("no GPS/elevation data")
        return np.asarray(streams[0], float), np.asarray(streams[1], float)
    from gpx_to_wavetable import read_gpx
    latlng, altitude, _ = read_gpx(source)
    return np.asarray(latlng, float), np.asarray(altitude, float)


def encode(latlng, altitude):
    lat = np.round(latlng[:, 0] * 1e6).astype(np.int64)
    lng = np.round(latlng[:, 1] * 1e6).astype(np.int64)
    alt = np.round(altitude * 10).astype(np.int64)
    delta = lambda v: [int(v[0])] + np.diff(v).tolist()
    return {"lat": delta(lat), "lng": delta(lng), "alt": delta(alt)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run", nargs=4, action="append", required=True, metavar=("ID", "LABEL", "SUB", "SOURCE"),
                        help="one run: page id, button label, small text (e.g. the month), GPX path or strava:<id>")
    parser.add_argument("--credentials", default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                              "strava_credentials.json"))
    parser.add_argument("--out", default="waverunner.json")
    args = parser.parse_args()

    runs = []
    for run_id, label, sub, source in args.run:
        try:
            latlng, altitude = track_of(source, args.credentials)
        except (OSError, ValueError) as e:
            print(f"{label}: skipped ({e})", file=sys.stderr)
            continue
        x, y = _to_metres(latlng)
        km = round(float(np.hypot(np.diff(x), np.diff(y)).sum()) / 1000, 2)
        runs.append({"id": run_id, "day": label, "where": sub, "km": km, "track": encode(latlng, altitude)})
        print(f"{label}: {km:.2f} km, {len(latlng)} points")
    if not runs:
        sys.exit("no runs to write")
    with open(args.out, "w") as f:
        json.dump({"runs": runs}, f, separators=(",", ":"))
    print(f"Wrote {args.out} ({os.path.getsize(args.out) // 1024} KB, {len(runs)} runs)")


if __name__ == "__main__":
    main()
