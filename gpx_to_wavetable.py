#!/usr/bin/env python3
"""
Turn GPX files into Vital and Serum wavetables, with no Strava API setup needed.

Get a GPX file from Strava (activity page -> "..." menu -> Export GPX), Garmin Connect,
Apple Health exporters, Komoot, etc. Then:

    python3 gpx_to_wavetable.py my_run.gpx --out-dir wavs
    python3 gpx_to_wavetable.py *.gpx --out-dir wavs --mode morph progress --keyframes 24

Each file becomes <name>.wav (Vital) and <name>_serum.wav (Serum), named after the GPX file.
"""

import argparse
import os
import sys
import xml.etree.ElementTree as ET

from run_wavetables import MODES, make_frames, save_wavetables


def read_gpx(path):
    """Return (latlng, altitude, title) from the track points (or route points) of a GPX file."""
    root = ET.parse(path).getroot()
    ns = root.tag[: root.tag.index("}") + 1] if root.tag.startswith("{") else ""
    points = root.findall(f".//{ns}trkpt") or root.findall(f".//{ns}rtept")
    latlng, altitude = [], []
    for p in points:
        ele = p.find(f"{ns}ele")
        latlng.append((float(p.get("lat")), float(p.get("lon"))))
        altitude.append(float(ele.text) if ele is not None and ele.text else None)
    if len(latlng) < 2:
        raise ValueError("no track points")
    # Fill missing elevations from the nearest known one (or 0 if the file has none).
    known = [a for a in altitude if a is not None]
    last = known[0] if known else 0.0
    for i, a in enumerate(altitude):
        altitude[i] = last = a if a is not None else last
    title = root.findtext(f".//{ns}trk/{ns}name") or root.findtext(f".//{ns}metadata/{ns}name")
    return latlng, altitude, title


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("gpx", nargs="+", help="one or more .gpx files")
    parser.add_argument("--out-dir", required=True, help="folder for the Vital .wav files")
    parser.add_argument("--serum-dir", help="folder for the Serum .wav files (default: same as --out-dir)")
    parser.add_argument("--mode", choices=MODES, nargs="+", default=["morph"],
                        help="one or both of: morph progress (default: morph)")
    parser.add_argument("--frames", type=int,
                        help="frames per wavetable, up to 256 (default 256)")
    parser.add_argument("--brightness", type=float, default=0.5,
                        help="progress mode: 0 = smooth route bends, 1 = sharp corners (default 0.5)")
    parser.add_argument("--elevation", type=float, default=0.5,
                        help="progress mode: how much hills shape each frame (default 0.5)")
    parser.add_argument("--keyframes", type=int, default=32,
                        help="progress mode: stretches of the run turned into real frames, with blends "
                             "in between; more = more detail but more clicking when sweeping (default 32)")
    args = parser.parse_args()
    if args.frames is not None and not 2 <= args.frames <= 256:
        sys.exit("--frames must be between 2 and 256 (Serum's limit)")
    opts = {"morph": {}, "progress": {"brightness": args.brightness, "elevation": args.elevation,
                                      "keyframes": args.keyframes}}

    failed = 0
    for path in args.gpx:
        stem = os.path.splitext(os.path.basename(path))[0]
        try:
            latlng, altitude, title = read_gpx(path)
        except (ET.ParseError, ValueError) as e:
            print(f"{path}: skipped ({e})", file=sys.stderr)
            failed += 1
            continue
        for mode in args.mode:
            name = stem if mode == "morph" else f"{stem}_{mode}"
            try:
                frames = make_frames(latlng, altitude, mode=mode, num_frames=args.frames, **opts[mode])
            except ValueError as e:
                print(f"{path}: {mode} skipped ({e})", file=sys.stderr)
                failed += 1
                continue
            vital, serum = save_wavetables(frames, name, args.out_dir, args.serum_dir, title=title or stem)
            print(f"{path} -> {vital}, {serum}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
