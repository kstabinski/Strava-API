#!/usr/bin/env python3
"""
Pull new Strava activities and turn each GPS activity into Vital and Serum wavetables.

Same steps as StravaAPI.ipynb, packaged to run unattended (cron, launchd, Task Scheduler):
  1. Refresh the Strava access token (and save the new refresh token if Strava rotates it).
  2. Fetch recent activities and skip any whose id is already in strava_activities.csv.
     It looks back a few days past the latest one, so activities that sync late still get made.
  3. For every activity with a GPS route (runs, rides, walks, hikes, ...), build a wavetable
     and save it once for Vital and once for Serum.
  4. Append the new activities to strava_activities.csv.

Modes (see run_wavetables.py):
  morph     the original longitude -> elevation -> latitude morph (default)
  progress  the wavetable position follows the run from start to finish
Pass both (--mode morph progress) to get both versions of every activity.

Credentials come from a JSON file (default: strava_credentials.json next to this script):
    {"client_id": "...", "client_secret": "...", "refresh_token": "..."}
or from the STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET / STRAVA_REFRESH_TOKEN environment
variables, which take precedence. Keep that file out of git (it is in .gitignore).

Examples:
    python3 generate_wavetables.py --out-dir "/path/to/wavs"
    python3 generate_wavetables.py --out-dir "/path/to/wavs" --mode morph progress
"""

import argparse
import json
import logging
import os
import sys
import time
from calendar import timegm

import pandas as pd
import requests

from run_wavetables import MODES, make_frames, save_wavetables

HERE = os.path.dirname(os.path.abspath(__file__))
AUTH_URL = "https://www.strava.com/oauth/token"
ACTIVITIES_URL = "https://www.strava.com/api/v3/athlete/activities"
STREAMS_URL = "https://www.strava.com/api/v3/activities/{id}/streams"

log = logging.getLogger("wavetables")


def load_credentials(path):
    creds = {}
    if os.path.exists(path):
        with open(path) as f:
            creds = json.load(f)
    for key in ("client_id", "client_secret", "refresh_token"):
        env = os.environ.get(f"STRAVA_{key.upper()}")
        if env:
            creds[key] = env
    missing = [k for k in ("client_id", "client_secret", "refresh_token") if not creds.get(k)]
    if missing:
        sys.exit(f"Missing Strava credentials: {', '.join(missing)} (see {path} or STRAVA_* env vars)")
    return creds


def get_access_token(creds, creds_path):
    # Reuse the last access token while it has more than 5 minutes left (they last about 6 hours),
    # so running every 15 minutes doesn't log in to Strava each time.
    if creds.get("access_token") and creds.get("expires_at", 0) > time.time() + 300:
        return creds["access_token"]
    res = requests.post(AUTH_URL, data={
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
        "refresh_token": creds["refresh_token"],
        "grant_type": "refresh_token",
    }, timeout=30)
    res.raise_for_status()
    body = res.json()
    # Strava may issue a new refresh token; the old one stops working once it does.
    new_refresh = body.get("refresh_token")
    rotated = bool(new_refresh) and new_refresh != creds["refresh_token"]
    if rotated:
        creds["refresh_token"] = new_refresh
    creds["access_token"], creds["expires_at"] = body["access_token"], body.get("expires_at", 0)
    if os.path.exists(creds_path):
        with open(creds_path, "w") as f:
            json.dump(creds, f, indent=2)
        if rotated:
            log.info("Saved rotated refresh token to %s", creds_path)
    elif rotated:
        log.warning("Strava issued a new refresh token; update STRAVA_REFRESH_TOKEN")
    return body["access_token"]


def fetch_activities(header, after_epoch):
    activities, page = [], 1
    while True:
        res = requests.get(ACTIVITIES_URL, headers=header, timeout=30,
                           params={"after": after_epoch, "per_page": 200, "page": page})
        res.raise_for_status()
        batch = res.json()
        if not batch:
            return activities
        activities.extend(batch)
        page += 1


def fetch_streams(header, activity_id):
    res = requests.get(STREAMS_URL.format(id=activity_id), headers=header, timeout=30,
                       params={"keys": "latlng,altitude", "key_by_type": "true"})
    if res.status_code == 404:
        return None
    res.raise_for_status()
    streams = res.json()
    if "latlng" not in streams or "altitude" not in streams:
        return None
    return streams["latlng"]["data"], streams["altitude"]["data"]


def file_name(prefix, activity, mode):
    # Local start date and time, so two runs on the same day don't overwrite each other.
    local = activity.get("start_date_local") or activity["start_date"]
    kind = (activity.get("sport_type") or activity["type"]).lower()
    stamp = local[:10] + "_" + local[11:16].replace(":", "")
    name = f"{prefix}_{kind}_{stamp}"
    return name if mode == "morph" else f"{name}_{mode}"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out-dir", required=True, help="folder for the Vital .wav files")
    parser.add_argument("--serum-dir", help="folder for the Serum .wav files (default: same as --out-dir)")
    parser.add_argument("--csv", default=os.path.join(HERE, "strava_activities.csv"),
                        help="activity history; activities whose id is already in it are skipped")
    parser.add_argument("--credentials", default=os.path.join(HERE, "strava_credentials.json"))
    parser.add_argument("--prefix", default="kev", help="file name prefix (default: kev)")
    parser.add_argument("--mode", choices=MODES, nargs="+", default=["morph"],
                        help="one or both of: morph progress (default: morph)")
    parser.add_argument("--frames", type=int,
                        help="frames per wavetable, up to 256 (default 256)")
    parser.add_argument("--brightness", type=float, default=0.5,
                        help="progress mode: 0 = smooth route bends, 1 = sharp corners (default 0.5)")
    parser.add_argument("--elevation", type=float, default=0.5,
                        help="progress mode: how much hills shape each frame (default 0.5)")
    parser.add_argument("--keyframes", type=int, default=20,
                        help="progress mode: stretches of the run turned into real frames, with blends "
                             "in between; more = more detail but more clicking when sweeping (default 20)")
    parser.add_argument("--lookback-days", type=float, default=7,
                        help="also re-check this many days before the latest saved activity, "
                             "to catch activities that synced late (default 7)")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.frames is not None and not 2 <= args.frames <= 256:
        sys.exit("--frames must be between 2 and 256 (Serum's limit)")
    if "morph" in args.mode and args.frames is not None and args.frames < 4:
        sys.exit("morph mode needs at least 4 frames")
    opts = {"morph": {}, "progress": {"brightness": args.brightness, "elevation": args.elevation,
                                      "keyframes": args.keyframes}}

    if os.path.exists(args.csv):
        history = pd.read_csv(args.csv)
        seen = set(history["id"].astype(str))
        latest = time.strptime(history["start_date"].max(), "%Y-%m-%dT%H:%M:%SZ")
        after_epoch = max(0, timegm(latest) - int(args.lookback_days * 86400))
    else:
        log.info("No %s yet; fetching the full activity history", args.csv)
        history, seen, after_epoch = pd.DataFrame(), set(), 0

    creds = load_credentials(args.credentials)
    header = {"Authorization": "Bearer " + get_access_token(creds, args.credentials)}

    new = [a for a in fetch_activities(header, after_epoch) if str(a["id"]) not in seen]
    log.info("%d new activities", len(new))
    if not new:
        return

    made = 0
    for act in new:
        # Skip activities with no route (gym sessions, treadmill and indoor rides) without an extra request.
        if not act.get("start_latlng"):
            continue
        streams = fetch_streams(header, act["id"])
        if streams is None:
            log.info("Skipping %s: no GPS/elevation data", file_name(args.prefix, act, "morph"))
            continue
        for mode in args.mode:
            name = file_name(args.prefix, act, mode)
            try:
                frames = make_frames(*streams, mode=mode, num_frames=args.frames, **opts[mode])
            except ValueError as e:
                log.info("Skipping %s: %s", name, e)
                continue
            save_wavetables(frames, name, args.out_dir, args.serum_dir, title=act.get("name"))
            log.info("Wrote %s (.wav + _serum.wav)", name)
            made += 1

    # Only record activities once their wavetables are written, so a crash means a retry next run.
    history = pd.concat([history, pd.json_normalize(new)], ignore_index=True)
    history.sort_values("start_date", ascending=False).to_csv(args.csv, index=False)
    log.info("Made %d wavetables; history saved to %s", made, args.csv)


if __name__ == "__main__":
    main()
