# Archive: Strava runs to wavetables

> Where Kev's Kitchen started, kept for reference: nothing here is used by the plugins. Run the scripts from this folder.
This repository shows the process of pulling activities using Strava's API and creating sound waves from movement data using Python.

## Two kinds of wavetable

- **morph** (the original): longitude, elevation and latitude each become one frame, and the 16-frame table morphs between them.
- **progress**: the wavetable position follows the activity from start to finish. The route is cut into stretches by distance (by default 20, each 5% of the route, end to end), and each keyframe is built from its own stretch: how the road bends, the corners, and the hills. The frames in between are gradual blends, so sweeping the position doesn't click, and every frame loops without a click.
  - `--brightness` (0–1) goes from smooth (route bends only) to bright (sharp corners only).
  - `--elevation` sets how much the climbs shape each frame.
  - `--keyframes` (default 20) sets how many stretches become real frames. More gives more detail from the run but bigger jumps between frames, which click when sweeping in Serum.
- `--frames` defaults to 256, Serum's maximum, for both modes. Fewer frames means bigger steps, which click when sweeping.

Every wavetable is saved twice: `<name>.wav` for Vital and `<name>_serum.wav` for Serum. The Serum file includes the header Serum needs to find the 2048-sample frames, and the activity name.

| File | What it's for |
| --- | --- |
| `StravaAPI.ipynb` | The walkthrough from the video |
| `generate_wavetables.py` | Pulls new Strava activities and makes their wavetables; can run on a schedule |
| `gpx_to_wavetable.py` | Makes wavetables from GPX files, with no Strava API setup |
| `run_wavetables.py` | The shared wavetable code (both modes) |
| `serum_wavetable.py` | Writes Serum-compatible `.wav` files and converts existing Vital ones |
| `explorer/` + `make_explorer_data.py` | An interactive page that shows how progress mode turns a run into frames |
| `make_waverunner_data.py` | Builds the routes for the Waverunner synth (website and plugin) from GPX files or Strava; `--kind` tags each as a race, ride or hike for the menus, `--label` and `--full` set its short name and full name, and `--add` adds to the activities already there |
| `apple_health_routes.py` | Turns chosen workouts from an Apple Health export into small GPX files, with heart rate, ends trimmed and dates removed |

## Quick start without the Strava API

Download a GPX file of any activity: on Strava, open the activity's "..." menu and choose Export GPX. Garmin Connect and most other apps can export GPX too. Then:

```bash
pip install -r requirements.txt
python3 gpx_to_wavetable.py my_run.gpx --out-dir wavs --mode morph progress
```

## Running it automatically

`generate_wavetables.py` does the same thing as the notebook without needing Jupyter. Each run makes a Vital `.wav` and a Serum `_serum.wav` for every new activity with a GPS route. Add `--mode morph progress` to get both kinds. Activities that sync up to 7 days late are still picked up (`--lookback-days`).

1. Install the dependencies: `pip install -r requirements.txt`
2. Get a refresh token (Part 0 of the notebook), then create `strava_credentials.json` next to the script:
   ```json
   {"client_id": "...", "client_secret": "...", "refresh_token": "..."}
   ```
   The script also saves its current Strava login and any new refresh token here, so it doesn't have to log in every 15 minutes. It's in `.gitignore`, so it won't be committed.
3. Put your existing `strava_activities.csv` next to the script. Activities already in it aren't made again. Without it, the script processes your whole history on its first run.
4. Try it once by hand:
   ```bash
   python3 generate_wavetables.py --out-dir "/path/to/wavs"
   ```
   Add `--serum-dir "/other/path"` to save the Serum files somewhere else.
5. To schedule it on macOS, fill in the paths in `com.strava.wavetables.plist` and follow the steps in its header comment. It checks Strava every 15 minutes, so new wavetables appear shortly after your activity syncs.
6. To have them in Ableton, open the browser, click **Add Folder…** under Places, and choose the `--out-dir` folder. New files show up there as they're made.

On Linux, a cron line works too (`*/15` = every 15 minutes):
   ```
   */15 * * * * cd /path/to/kevs-kitchen/archive && python3 generate_wavetables.py --out-dir /path/to/Movements --mode morph progress >> wavetables.log 2>&1
   ```

## Route Wave Explorer

`explorer/index.html` is a standalone page: drag a WT POS slider along a run to see which stretch of road each frame comes from, its bend, heading and hill ingredients, and hear the frame. It needs a `data.json` beside it:

```bash
python3 make_explorer_data.py runs/*.gpx --out explorer/data.json --hide-ends 400 --rotate
```

Or use Strava activity ids instead of GPX files: `--strava 21106601010 21071115436`.

For a public page, `--hide-ends` leaves the start and finish off the map and `--rotate` turns each map by a random angle, so the route can't easily be matched to your street. Neither changes the sound.

To put it on a website, upload `index.html` and `data.json` to the same folder on any web host, or turn on GitHub Pages for this repo and embed the page with an iframe:

```html
<iframe src="https://YOUR-PAGE-URL/explorer/" width="100%" height="1700" style="border:0" title="Route Wave Explorer"></iframe>
```

## Workouts from Apple Health

Apple Health's export (Health app > your picture > Export All Health Data) unzips to a folder with `export.xml`, which can be gigabytes and holds every reading your phone and watch ever made, and `workout-routes/`, one GPX per workout but without heart rate. `apple_health_routes.py` reads that folder on your own computer and writes a small GPX for each workout you choose. Each file has heart rate from `export.xml`, rough cadence where the watch recorded it, the first and last 300 m cut off, and the date replaced by 2000-01-01, with the timing kept. Only those files need sharing.

```bash
python3 apple_health_routes.py ~/Downloads/apple_health_export --list
python3 apple_health_routes.py ~/Downloads/apple_health_export --pick 2025-06-14 --out ~/Desktop/waverunner-routes
```

`--type hiking` (or running, cycling, walking) narrows the list; a day with two workouts takes the start time too (`--pick 2025-06-14T07:05`); `--trim 0` keeps the ends and `--keep-dates` the real times.

To write named events, list them in a text file: an event's name, then its route files from `workout-routes/`. An event with several files (a trip over several days) becomes one track, with a segment per day in the order they were recorded and each day following the one before, so the nights don't play as hours of standing still. `[trim N]` after a name sets that event's trim, for example `[trim 0]` for a race that starts and ends in public.

```
Pisa-Florence
route_2025-10-05_8.56am.gpx
route_2025-10-06_9.19am.gpx

Eugene [trim 0]
route_2026-04-26_1.21pm.gpx
```

```bash
python3 apple_health_routes.py ~/Downloads/apple_health_export --events events.txt --out ~/Desktop/waverunner-routes
```

That writes `pisa-florence.gpx`, `eugene.gpx` and so on, and says for each how far it is, over how many days, what kind of workout it was, and whether it has heart rate and cadence.
