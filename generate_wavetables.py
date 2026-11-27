#!/usr/bin/env python3
"""
Pull new Strava activities and turn each GPS activity into Vital and Serum wavetables.

Same steps as StravaAPI.ipynb, packaged to run unattended (cron, launchd, Task Scheduler):
  1. Refresh the Strava access token (and save the new refresh token if Strava rotates it).
  2. Fetch every activity newer than the latest one in strava_activities.csv.
  3. For runs, rides and walks, build a 16-frame wavetable morphing
     longitude -> elevation -> latitude, saved once for Vital and once for Serum.
  4. Append the new activities to strava_activities.csv.

Credentials come from a JSON file (default: strava_credentials.json next to this script):
    {"client_id": "...", "client_secret": "...", "refresh_token": "..."}
or from the STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET / STRAVA_REFRESH_TOKEN environment
variables, which take precedence. Keep that file out of git (it is in .gitignore).

Example:
    python3 generate_wavetables.py --out-dir "/path/to/wavs"
"""

import argparse
import json
import logging
import os
import sys
import time
from calendar import timegm

import numpy as np
import pandas as pd
import requests
from osc_gen import sig, wavetable

from serum_wavetable import write_serum_wavetable

HERE = os.path.dirname(os.path.abspath(__file__))
AUTH_URL = "https://www.strava.com/oauth/token"
ACTIVITIES_URL = "https://www.strava.com/api/v3/athlete/activities"
STREAMS_URL = "https://www.strava.com/api/v3/activities/{id}/streams"
GPS_TYPES = {"run", "ride", "walk"}
NUM_FRAMES = 16

log = logging.getLogger("wavetables")


def wav_transform(arr, num_samples=2048):
    """Stretch/compress a stream to num_samples, centre it on 0 and peak-normalise to +/-1."""
    arr = np.asarray(arr, dtype=float)
    out = np.interp(np.linspace(0, len(arr) - 1, num_samples), np.arange(len(arr)), arr)
    out -= np.mean(out)
    peak = np.max(np.abs(out))
    if peak > 0:
        out /= peak
    return out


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
    if new_refresh and new_refresh != creds["refresh_token"]:
        creds["refresh_token"] = new_refresh
        if os.path.exists(creds_path):
            with open(creds_path, "w") as f:
                json.dump(creds, f, indent=2)
            log.info("Saved rotated refresh token to %s", creds_path)
        else:
            log.warning("Strava issued a new refresh token; update STRAVA_REFRESH_TOKEN")
    return body["access_token"]


def fetch_new_activities(header, after_epoch):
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
    return streams


def build_wavetable(streams):
    latlng = np.asarray(streams["latlng"]["data"], dtype=float)
    elevation = streams["altitude"]["data"]
    waves = (wav_transform(latlng[:, 1]),   # longitude
             wav_transform(elevation),
             wav_transform(latlng[:, 0]))   # latitude
    wt = wavetable.WaveTable(NUM_FRAMES)
    wt.waves = sig.morph(waves, NUM_FRAMES)
    return wt


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out-dir", required=True, help="folder for the Vital .wav files")
    parser.add_argument("--serum-dir", help="folder for the Serum .wav files (default: same as --out-dir)")
    parser.add_argument("--csv", default=os.path.join(HERE, "strava_activities.csv"),
                        help="activity history; only activities newer than its latest start_date are processed")
    parser.add_argument("--credentials", default=os.path.join(HERE, "strava_credentials.json"))
    parser.add_argument("--prefix", default="kev", help="file name prefix (default: kev)")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    serum_dir = args.serum_dir or args.out_dir
    os.makedirs(args.out_dir, exist_ok=True)
    os.makedirs(serum_dir, exist_ok=True)

    if os.path.exists(args.csv):
        history = pd.read_csv(args.csv)
        latest = time.strptime(history["start_date"].max(), "%Y-%m-%dT%H:%M:%SZ")
        after_epoch = timegm(latest) + 1
    else:
        log.info("No %s yet; fetching the full activity history", args.csv)
        history, after_epoch = pd.DataFrame(), 0

    creds = load_credentials(args.credentials)
    header = {"Authorization": "Bearer " + get_access_token(creds, args.credentials)}

    new = fetch_new_activities(header, after_epoch)
    log.info("%d new activities", len(new))
    if not new:
        return

    made = 0
    for act in new:
        kind = act["type"].lower()
        date = act["start_date"].split("T")[0]
        if kind not in GPS_TYPES:
            continue
        streams = fetch_streams(header, act["id"])
        if streams is None:
            log.info("Skipping %s on %s: no GPS/elevation data", kind, date)
            continue
        wt = build_wavetable(streams)
        name = f"{args.prefix}_{kind}_{date}"
        wt.to_wav(os.path.join(args.out_dir, name + ".wav"), samplerate=48000)
        write_serum_wavetable(wt.waves, os.path.join(serum_dir, name + "_serum.wav"))
        log.info("Wrote %s (.wav + _serum.wav)", name)
        made += 1

    # Only record activities once their wavetables are written, so a crash means a retry next run.
    history = pd.concat([history, pd.json_normalize(new)], ignore_index=True)
    history.sort_values("start_date", ascending=False).to_csv(args.csv, index=False)
    log.info("Made %d wavetables; history saved to %s", made, args.csv)


if __name__ == "__main__":
    main()
