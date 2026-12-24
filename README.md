# GPS-data-comparison

A web page that compares several GPX recordings of one route, estimates the true line, and shows where the files disagree. It is plain HTML and JavaScript with no build step, and it runs entirely in the browser.

## What it does

1. **Overlap check.** Files that share at least half of the shorter one's length (within 25 m) are grouped. Files that don't match are left out, and can be switched back on by hand.
2. **Route estimate.** Files are lined up in order along the route, then a robust weighted least squares fit finds the line closest to all of them. Reversed files, partial files, loops with different start points, detours and recording gaps are handled.
3. **Different routes.** Where a file runs more than 25 m from the others, that stretch is ignored in the estimate and the comparison, and listed on the page. The lead-in and lead-out (up to 400 m each) are part of it, and so are different starts and finishes.
4. **Accuracy.** Sideways and elevation accuracy are reported separately, for the whole route and at each point.
5. **Deviations.** On the map the route turns redder, and the files separate, as they move apart (from 12 m to 25 m). When zoomed out the gaps are drawn wider than life, and the key says by how much. The worst stretches are ranked and say which file is the odd one out.
6. **Accuracy analysis.** The sideways and elevation graphs can be zoomed, and the statistics follow the part in view: RMS, 50% and 95% error, error by compass direction, steady offsets with their 95% range, how far error drifts, and how far apart each two files are. By default each file is compared with a route made without it, because a file looks too good against a route it helped to make.
7. **Report.** "Print or save as PDF" opens a paper-sized report and the browser's print window. If the graphs are zoomed, the report covers that part of the route.
8. **Optional snap.** On request it suggests a version snapped to nearby OpenStreetMap paths. The estimate itself never uses map data.

Files traced on a map (assumed when a file has no timestamps) are compared but don't influence the estimate.

## Limits

- Accuracy comes from how well the files agree, so an error shared by every file cannot be seen.
- Only error across the path can be seen. North/south and east/west errors are inferred from how it changes as the route turns, and are left blank where the route hardly turns.
- With two recordings the estimate is the line between them.
- FIT files are not supported. Export them as GPX or TCX.
- Importing from a Strava, Garmin or Komoot link is not supported, because their sign-in needs a server.

## Privacy

Recordings are never uploaded. The map background requests tiles from OpenStreetMap, or Esri World Imagery for satellite, for the area on screen, and the snap button sends the route's bounding box to the Overpass API. This repository is public, so `.gitignore` excludes GPX, TCX and FIT files.

## Running and testing

    python3 -m http.server      # then open http://localhost:8000
    node --test tests/*.test.js

The tests simulate recordings of a known route and check that the estimate is closer to it than the best single file. They also check the accuracy statistics (`stats.js`) against known errors.

## Publishing

In the repository's Settings, open Pages, choose "Deploy from a branch", then `main` and `/ (root)`.

Leaflet 1.9.4 (BSD 2-Clause) and the Figtree font (SIL Open Font License) are included in `vendor/`.
