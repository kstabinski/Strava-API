#!/usr/bin/env python3
"""
Turn chosen workouts from an Apple Health export into small GPX files for Waverunner.

Apple Health's export (Health app > your picture > Export All Health Data) unzips to a folder
"apple_health_export" holding export.xml (every reading the phone and watch ever made, often
gigabytes) and workout-routes/*.gpx (each workout's GPS track, without heart rate). This script
reads the folder on your own computer and writes one GPX per workout you pick, with:

  - the route, as recorded;
  - heart rate at each point, taken from export.xml (nearest watch reading within 15 s);
  - cadence where the watch recorded it (cycling cadence, or steps per minute on foot), roughly;
  - the first and last 300 m cut off, so the file doesn't start or end at your front door;
  - the date taken out (times start at 2000-01-01 00:00 UTC; how long it took is kept).

Only those files need sharing. Nothing else from export.xml leaves your computer.

    python3 apple_health_routes.py ~/Downloads/apple_health_export --list
    python3 apple_health_routes.py ~/Downloads/apple_health_export --list --type hiking
    python3 apple_health_routes.py ~/Downloads/apple_health_export --pick 2025-06-14 --pick 2024-09-02T07:05 \\
        --out ~/Desktop/waverunner-routes

--list shows workouts that have a route: when, what, how far and how long. --pick takes a date
(YYYY-MM-DD), or a date and start time (YYYY-MM-DDTHH:MM) when a day has more than one. --trim
sets how much to cut from each end in meters (0 keeps it all); --keep-dates keeps the real times.
Needs only Python 3 (macOS has it). Reading a large export.xml takes a minute or two.
"""

import argparse
import bisect
import math
import os
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

HR = "HKQuantityTypeIdentifierHeartRate"
CYCLING_CAD = "HKQuantityTypeIdentifierCyclingCadence"
STEPS = "HKQuantityTypeIdentifierStepCount"
EPOCH = datetime(2000, 1, 1, tzinfo=timezone.utc)


def local(tag):
    return tag.rsplit("}", 1)[-1]


def health_time(s):
    """Apple Health's '2025-06-14 07:05:12 -0400'."""
    return datetime.strptime(s, "%Y-%m-%d %H:%M:%S %z")


def iso_time(s):
    return datetime.fromisoformat(s.strip().replace("Z", "+00:00"))


def walk(export_xml, want):
    """Yield (tag, element) for the elements named in want, keeping memory flat on huge files."""
    context = ET.iterparse(export_xml, events=("start", "end"))
    _, root = next(context)
    depth = 0
    for event, el in context:
        if event == "start":
            depth += 1
            continue
        depth -= 1
        tag = local(el.tag)
        if tag in want:
            yield tag, el
        if depth == 0:   # a direct child of HealthData is finished: drop it
            root.clear()


def workouts(folder):
    """Every workout with a route: start, end, kind, the route file."""
    found = []
    for _, w in walk(os.path.join(folder, "export.xml"), {"Workout"}):
        ref = None
        for r in w.iter():
            if local(r.tag) == "FileReference" and r.get("path"):
                ref = r.get("path")
        if not ref:
            continue
        path = os.path.join(folder, ref.lstrip("/"))
        kind = w.get("workoutActivityType", "").replace("HKWorkoutActivityType", "") or "Workout"
        found.append({"start": health_time(w.get("startDate")), "end": health_time(w.get("endDate")), "kind": kind, "route": path})
    found.sort(key=lambda x: x["start"])
    return found


def read_route(path):
    """[(time, lat, lon, ele or None)] from a workout-routes GPX."""
    pts = []
    for el in ET.parse(path).iter():
        if local(el.tag) != "trkpt":
            continue
        kids = {local(c.tag): (c.text or "") for c in el}
        if "time" not in kids:
            continue
        ele = float(kids["ele"]) if kids.get("ele", "").strip() else None
        pts.append((iso_time(kids["time"]), float(el.get("lat")), float(el.get("lon")), ele))
    pts.sort(key=lambda p: p[0])
    return pts


def meters(a, b):
    """Distance between two (lat, lon) points."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(min(1.0, h)))


def length(pts):
    return sum(meters(pts[i - 1][1:3], pts[i][1:3]) for i in range(1, len(pts)))


def trimmed(pts, cut):
    if cut <= 0 or len(pts) < 3:
        return pts
    along = [0.0]
    for i in range(1, len(pts)):
        along.append(along[-1] + meters(pts[i - 1][1:3], pts[i][1:3]))
    keep = [p for p, d in zip(pts, along) if cut <= d <= along[-1] - cut]
    return keep if len(keep) >= 2 else []


def readings(folder, windows):
    """Heart rate and cadence samples inside the chosen workouts' times: {kind: [(time, value)]}."""
    out = {"hr": [], "cad": [], "steps": []}
    lo = min(a for a, _ in windows) - timedelta(minutes=1)
    hi = max(b for _, b in windows) + timedelta(minutes=1)
    inside = lambda t: lo <= t <= hi and any(a - timedelta(minutes=1) <= t <= b + timedelta(minutes=1) for a, b in windows)
    for _, r in walk(os.path.join(folder, "export.xml"), {"Record"}):
        kind = r.get("type")
        if kind not in (HR, CYCLING_CAD, STEPS):
            continue
        try:
            t0, t1, v = health_time(r.get("startDate")), health_time(r.get("endDate")), float(r.get("value"))
        except (TypeError, ValueError):
            continue
        mid = t0 + (t1 - t0) / 2
        if not inside(mid):
            continue
        if kind == HR:
            out["hr"].append((mid, v))
        elif kind == CYCLING_CAD:
            out["cad"].append((mid, v))
        else:
            secs = (t1 - t0).total_seconds()
            if 5 <= secs <= 180 and v > 0:   # short step counts only: long ones are day totals
                out["steps"].append((mid, 60.0 * v / secs))
    for k in out:
        out[k].sort(key=lambda x: x[0])
    return out


def nearest(samples, times, t, within=15):
    """The reading closest to t, if one is within `within` seconds."""
    i = bisect.bisect_left(times, t)
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(samples):
            gap = abs((samples[j][0] - t).total_seconds())
            if gap <= within and (best is None or gap < best[0]):
                best = (gap, samples[j][1])
    return best[1] if best else None


def write_gpx(path, name, pts, hr, cad, keep_dates):
    shift = timedelta(0) if keep_dates else (EPOCH - pts[0][0])
    hr_t, cad_t = [x[0] for x in hr], [x[0] for x in cad]
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<gpx version="1.1" creator="apple_health_routes.py" xmlns="http://www.topografix.com/GPX/1/1"'
             ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
             f"  <trk><name>{name}</name><trkseg>"]
    for t, lat, lon, ele in pts:
        when = (t + shift).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        h, c = nearest(hr, hr_t, t), nearest(cad, cad_t, t, within=90)
        ext = ""
        if h is not None or c is not None:
            ext = "<extensions><gpxtpx:TrackPointExtension>"
            ext += f"<gpxtpx:hr>{round(h)}</gpxtpx:hr>" if h is not None else ""
            ext += f"<gpxtpx:cad>{round(c)}</gpxtpx:cad>" if c is not None else ""
            ext += "</gpxtpx:TrackPointExtension></extensions>"
        e = f"<ele>{ele:.1f}</ele>" if ele is not None else ""
        lines.append(f'    <trkpt lat="{lat:.6f}" lon="{lon:.6f}">{e}<time>{when}</time>{ext}</trkpt>')
    lines += ["  </trkseg></trk>", "</gpx>", ""]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def matches(w, pick):
    s = w["start"]
    if "T" in pick:
        return s.strftime("%Y-%m-%dT%H:%M") == pick
    return s.strftime("%Y-%m-%d") == pick


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", help="the unzipped apple_health_export folder")
    ap.add_argument("--list", action="store_true", help="list workouts that have a route")
    ap.add_argument("--type", help="only this kind (running, cycling, hiking, walking...)")
    ap.add_argument("--pick", action="append", default=[], help="a workout to write: YYYY-MM-DD or YYYY-MM-DDTHH:MM")
    ap.add_argument("--out", default="waverunner-routes", help="folder for the GPX files")
    ap.add_argument("--trim", type=float, default=300, help="meters to cut from each end (default 300)")
    ap.add_argument("--keep-dates", action="store_true", help="keep the real dates and times")
    a = ap.parse_args()

    if not os.path.isfile(os.path.join(a.folder, "export.xml")):
        sys.exit(f"No export.xml in {a.folder}: give the unzipped apple_health_export folder.")
    if not a.list and not a.pick:
        sys.exit("Say --list to see your workouts, or --pick DATE to write one.")
    print("Reading the workouts in export.xml (a minute or two for a big export)...", file=sys.stderr)
    found = [w for w in workouts(a.folder) if not a.type or w["kind"].lower() == a.type.lower()]

    if a.list:
        print(f"{'start':17}  {'type':16} {'km':>6} {'time':>8}  route")
        for w in found:
            km = length(read_route(w["route"])) / 1000 if os.path.isfile(w["route"]) else float("nan")
            mins = (w["end"] - w["start"]).total_seconds() / 60
            print(f"{w['start'].strftime('%Y-%m-%dT%H:%M'):17}  {w['kind']:16} {km:6.1f} {int(mins // 60)}:{int(mins % 60):02d}:00  {os.path.basename(w['route'])}")
        if not a.pick:
            return

    chosen = []
    for p in a.pick:
        hits = [w for w in found if matches(w, p)]
        if not hits:
            sys.exit(f"No workout with a route starts at {p}. Try --list.")
        if len(hits) > 1:
            sys.exit(f"{len(hits)} workouts start on {p}: add the start time, e.g. " + " or ".join(w["start"].strftime("%Y-%m-%dT%H:%M") for w in hits))
        chosen.append(hits[0])

    print("Reading heart rate and cadence for those workouts...", file=sys.stderr)
    data = readings(a.folder, [(w["start"], w["end"]) for w in chosen])
    os.makedirs(a.out, exist_ok=True)
    for w in chosen:
        pts = read_route(w["route"])
        km = length(pts) / 1000
        pts = trimmed(pts, a.trim)
        if not pts:
            print(f"  {w['start']:%Y-%m-%d}: too short to trim {a.trim:.0f} m from each end, skipped", file=sys.stderr)
            continue
        inside = lambda s: [x for x in s if w["start"] - timedelta(minutes=1) <= x[0] <= w["end"] + timedelta(minutes=1)]
        hr = inside(data["hr"])
        cad = inside(data["cad"]) or inside(data["steps"])
        name = f"{w['kind']} {w['start']:%Y-%m-%d}"
        out = os.path.join(a.out, f"{w['start']:%Y-%m-%d}-{w['kind'].lower()}.gpx")
        write_gpx(out, name, pts, hr, cad, a.keep_dates)
        print(f"  {out}: {km:.1f} km, {len(pts)} points, heart rate {'yes' if hr else 'no'}, cadence {'yes' if cad else 'no'}")


if __name__ == "__main__":
    main()
