#!/usr/bin/env python3
"""
Build data/waverunner.json: Waverunner's built-in activities (the plugin builds it in, and
tools/publish_site.js copies it to the website).

Each run is stored as its GPS track: latitude and longitude in millionths of a degree and
altitude in tenths of a metre, plus seconds, heart rate, cadence and power when the activity has them,
each as the change from the previous point. That is lossless for Strava's and most watches'
precision, and small. The synth works out the route, stretches, wavetables, timing and the
heart rate / cadence / pace modulation itself, the same way it does for a GPX file.

    python3 tools/make_waverunner_data.py --out data/waverunner.json \\
        --run cherry-blossom "Cherry Blossom 10 Miler" "Apr 2026" strava:18079400374 \\
        --run eugene "Eugene Marathon" "Apr 2026" runs/eugene.gpx

Each run can be tagged with a kind, which groups the race menus (races, rides, hikes):

    python3 tools/make_waverunner_data.py --out data/waverunner.json --add --points 1200 \\
        --run lake-serene "Lake Serene" "May 2026" lake-serene.gpx --kind lake-serene hike --kind eugene race

--label and --full rename a run and give it a full name (its tooltip), for runs already there too.
--add keeps the runs already in --out (a run with the same id is replaced) and adds these after
them, so the file can grow without fetching every run again; --kind can also tag runs already
there. A source is a GPX file or strava:<activity id> (fetches every GPS point; needs
tools/strava_credentials.json, {"client_id", "client_secret", "refresh_token"}, or the same as
STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET / STRAVA_REFRESH_TOKEN; it's never committed). Add --points N to thin a track to
about N points (the site uses 1200 per race to keep the file small).
"""

import argparse
import json
import os
import sys

import numpy as np



def _to_metres(latlng):
    """Project lat/lng onto a flat local grid in metres (fine at the scale of one activity)."""
    lat, lng = latlng[:, 0], latlng[:, 1]
    return (lng - lng[0]) * 111_320 * np.cos(np.radians(lat.mean())), (lat - lat[0]) * 110_540


def strava_token(path):
    """An access token from Strava, from the credentials file (or STRAVA_* variables). Strava may
    issue a new refresh token; the file keeps it, as the old one stops working."""
    import requests
    creds = {}
    if os.path.exists(path):
        with open(path) as f:
            creds = json.load(f)
    for key in ("client_id", "client_secret", "refresh_token"):
        creds[key] = os.environ.get(f"STRAVA_{key.upper()}") or creds.get(key)
    missing = [k for k in ("client_id", "client_secret", "refresh_token") if not creds.get(k)]
    if missing:
        sys.exit(f"Missing Strava credentials: {', '.join(missing)} (see {path} or STRAVA_* variables)")
    res = requests.post("https://www.strava.com/oauth/token", timeout=30, data={
        "client_id": creds["client_id"], "client_secret": creds["client_secret"],
        "refresh_token": creds["refresh_token"], "grant_type": "refresh_token"})
    res.raise_for_status()
    body = res.json()
    if body.get("refresh_token") and body["refresh_token"] != creds["refresh_token"] and os.path.exists(path):
        creds["refresh_token"] = body["refresh_token"]
        with open(path, "w") as f:
            json.dump(creds, f, indent=2)
    return body["access_token"]


def from_strava(activity_id, creds_path):
    import requests
    header = {"Authorization": "Bearer " + strava_token(creds_path)}
    res = requests.get(f"https://www.strava.com/api/v3/activities/{activity_id}/streams", headers=header, timeout=60,
                       params={"keys": "time,latlng,altitude,heartrate,cadence,watts", "key_by_type": "true"})
    res.raise_for_status()
    s = res.json()
    if "latlng" not in s or "altitude" not in s:
        raise ValueError("no GPS/elevation data")
    get = lambda k: np.asarray(s[k]["data"], float) if k in s else None
    return {"latlng": get("latlng"), "alt": get("altitude"), "time": get("time"), "hr": get("heartrate"), "cad": get("cadence"), "pwr": get("watts")}


def from_gpx(path):
    """GPX track points, with time and the heart rate / cadence that watches put in extensions."""
    import xml.etree.ElementTree as ET
    from datetime import datetime
    local = lambda el: el.tag.rsplit("}", 1)[-1]
    pts = [el for el in ET.parse(path).iter() if local(el) in ("trkpt", "rtept")]
    rows = []
    for p in pts:
        kids = {local(c): c.text for c in p.iter() if c is not p}
        t = kids.get("time")
        try:
            secs = datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp() if t else np.nan
        except ValueError:
            secs = np.nan
        num = lambda k: float(kids[k]) if kids.get(k) not in (None, "") else np.nan
        power = next((num(k) for k in ("power", "PowerInWatts", "Watts") if kids.get(k) not in (None, "")), np.nan)
        rows.append((float(p.get("lat")), float(p.get("lon")), num("ele"), secs, num("hr"), num("cad"), power))
    if len(rows) < 2:
        raise ValueError("no track points")
    a = np.array(rows, float)
    mostly = lambda col: col if np.isfinite(col).mean() > 0.5 else None
    fill = lambda col: None if col is None else np.interp(np.arange(len(col)), np.flatnonzero(np.isfinite(col)), col[np.isfinite(col)])
    alt = fill(a[:, 2]) if np.isfinite(a[:, 2]).any() else np.zeros(len(a))
    t = fill(mostly(a[:, 3]))
    return {"latlng": a[:, :2], "alt": alt, "time": None if t is None else t - t[0], "hr": fill(mostly(a[:, 4])), "cad": fill(mostly(a[:, 5])), "pwr": fill(mostly(a[:, 6]))}


def fill_altitude_dropouts(alt, latlng, floor=1.0, gap=20.0):
    """Watches sometimes record 0 m for a stretch (often just after a pause) while the route is
    hundreds of metres up. A run of readings at or below `floor` with real readings at least `gap`
    above it on both sides is replaced by the line between those two, by distance along the route.
    A route that really is at sea level is left alone."""
    alt = np.array(alt, float)
    x, y = _to_metres(np.asarray(latlng, float))
    dist = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    low = alt <= floor
    i, n = 0, len(alt)
    while i < n:
        if not low[i]:
            i += 1
            continue
        j = i
        while j < n and low[j]:
            j += 1
        before, after = i - 1, j   # the real readings either side
        if before >= 0 and after < n and alt[before] > floor + gap and alt[after] > floor + gap:
            span = max(dist[after] - dist[before], 1e-9)
            alt[i:j] = alt[before] + (alt[after] - alt[before]) * (dist[i:j] - dist[before]) / span
        i = j
    return alt


def track_of(source, creds_path):
    track = from_strava(source.split(":", 1)[1], creds_path) if source.startswith("strava:") else from_gpx(source)
    track["alt"] = fill_altitude_dropouts(track["alt"], track["latlng"])
    return track


def thin(track, points):
    n = len(track["latlng"])
    if not points or n <= points:
        return track
    idx = np.unique(np.linspace(0, n - 1, points).round().astype(int))
    return {k: (None if v is None else v[idx]) for k, v in track.items()}


def encode(track):
    delta = lambda v: [int(v[0])] + np.diff(v).tolist()
    ll = track["latlng"]
    out = {"lat": delta(np.round(ll[:, 0] * 1e6).astype(np.int64)), "lng": delta(np.round(ll[:, 1] * 1e6).astype(np.int64)),
           "alt": delta(np.round(track["alt"] * 10).astype(np.int64))}
    for key, src in (("time", "time"), ("hr", "hr"), ("cad", "cad"), ("pwr", "pwr")):
        if track.get(src) is not None:
            out[key] = delta(np.round(track[src]).astype(np.int64))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run", nargs=4, action="append", default=[], metavar=("ID", "LABEL", "SUB", "SOURCE"),
                        help="one run: page id, button label, small text (e.g. the month), GPX path or strava:<id>")
    parser.add_argument("--credentials", default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                              "strava_credentials.json"))
    parser.add_argument("--out", default="waverunner.json")
    parser.add_argument("--points", type=int, default=0, help="thin each track to about this many points")
    parser.add_argument("--kind", nargs=2, action="append", default=[], metavar=("ID", "KIND"),
                        help="tag a run as race, ride or hike (or any word): the menus group runs by it")
    parser.add_argument("--add", action="store_true", help="keep the runs already in --out and add these to them")
    parser.add_argument("--label", nargs=2, action="append", default=[], metavar=("ID", "LABEL"),
                        help="rename a run (its short name in the menus); with --add, runs already there too")
    parser.add_argument("--full", nargs=2, action="append", default=[], metavar=("ID", "NAME"),
                        help="a run's full name, shown as its tooltip (e.g. the race's official name)")
    args = parser.parse_args()

    runs = []
    for run_id, label, sub, source in args.run:
        try:
            track = thin(track_of(source, args.credentials), args.points)
        except (OSError, ValueError) as e:
            print(f"{label}: skipped ({e})", file=sys.stderr)
            continue
        x, y = _to_metres(track["latlng"])
        km = round(float(np.hypot(np.diff(x), np.diff(y)).sum()) / 1000, 2)
        runs.append({"id": run_id, "day": label, "where": sub, "km": km, "track": encode(track)})
        extras = ", ".join(k for k in ("time", "hr", "cad", "pwr") if track.get(k) is not None) or "no time or heart rate"
        print(f"{label}: {km:.2f} km, {len(track['latlng'])} points ({extras})")
    if args.add and os.path.exists(args.out):
        with open(args.out) as f:
            kept = [r for r in json.load(f)["runs"] if r["id"] not in {n["id"] for n in runs}]
        runs = kept + runs
    for flag, key, given in (("--kind", "kind", args.kind), ("--label", "day", args.label), ("--full", "fullName", args.full)):
        wanted = dict(given)
        for r in runs:
            if r["id"] in wanted:
                r[key] = wanted[r["id"]]
        unknown = set(wanted) - {r["id"] for r in runs}
        if unknown:
            print(f"{flag} for no such run: " + ", ".join(sorted(unknown)), file=sys.stderr)
    if not runs:
        sys.exit("no runs to write")
    with open(args.out, "w") as f:
        json.dump({"runs": runs}, f, separators=(",", ":"))
    print(f"Wrote {args.out} ({os.path.getsize(args.out) // 1024} KB, {len(runs)} runs)")


if __name__ == "__main__":
    main()
