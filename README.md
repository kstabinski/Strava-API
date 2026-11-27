# Strava-API
This repository shows the process of pulling activities using Strava's API and creating sound waves from movement data using Python.

## Running it automatically

`generate_wavetables.py` does the same thing as the notebook without needing Jupyter. Each run makes a Vital `.wav` and a Serum `_serum.wav` for every new run, ride and walk.

1. Install the dependencies: `pip install numpy pandas requests osc_gen`
2. Get a refresh token (Part 0 of the notebook), then create `strava_credentials.json` next to the script:
   ```json
   {"client_id": "...", "client_secret": "...", "refresh_token": "..."}
   ```
   The script rewrites this file when Strava issues a new refresh token. It's in `.gitignore`, so it won't be committed.
3. Put your existing `strava_activities.csv` next to the script. Only activities newer than the latest one in it are processed. Without it, the script processes your whole history on its first run.
4. Try it once by hand:
   ```bash
   python3 generate_wavetables.py --out-dir "/path/to/wavs"
   ```
   Add `--serum-dir "/other/path"` to save the Serum files somewhere else.
5. To schedule it on macOS, fill in the paths in `com.strava.wavetables.plist` and follow the steps in its header comment. On Linux, a cron line works too:
   ```
   0 21 * * * cd /path/to/Strava-API && python3 generate_wavetables.py --out-dir /path/to/wavs >> wavetables.log 2>&1
   ```
