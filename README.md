# google-photo-rotate

Fix the orientation of camera JPEGs **losslessly** on disk, and then make the copies in **Google Photos** match — without the (long gone) Google Photos write API.

Written for a Panasonic DMC-FZ300 library on Windows, where photos rotated in Windows Photo Viewer ended up with conflicting rotation tags (`Orientation` vs. `Panasonic:Rotation`). Different viewers, and Google Photos, then showed them sideways. The model is a config setting, so other cameras with similar problems should work too.

## How it works

**Local (`local.js`)**

- Reads metadata with [ExifTool](https://exiftool.org/) and classifies each photo of the configured camera model as `ok`, `auto` (a known safe pattern) or `review`.
- Rotates pixels with `jpegtran -perfect` (libjpeg-turbo): no re-encoding, no quality loss.
- Every rotation is verified: rotating back must give byte-identical decoded pixels, otherwise the file is left alone.
- Afterwards `Orientation` and `Panasonic:Rotation` are reset to 1. The width/height tags and the embedded thumbnail are updated, and the file's modification date is kept.
- Files are overwritten in place (no backups), so try it on a copy first.
- Anything unusual is never fixed blindly: `sheet` makes a contact sheet so you can confirm the direction first.

**Google Photos (`gphotos.js`)**

Google removed the API for editing photos, and searching photo by photo gets automated sessions signed out quickly. So the script attaches with Playwright to a normal Chrome window in which you are signed in, and browses the timeline the way a person would:

- It opens one entry photo per folder and walks the timeline with the arrow keys.
- It matches photos by the filename in the info panel and by the capture time (whole-hour time-zone shifts are allowed).
- It compares the photo shown in Google with the (now correct) local file and presses `Shift+R` (rotate 90° counter-clockwise) as often as needed. Then it checks the result.
- No clear match means nothing is pressed; the photo is only logged.
- When a local camera original differs from Google, it is flagged as `local-differs` and Google is not changed. In that case it is usually the Google copy that was fixed by hand.

Compared with a Google Takeout re-upload, or tools that need broad account access, this changes only the rotation of photos that need it. It keeps albums, sharing and edits intact.

## Requirements

- Windows, Node.js 20+, Google Chrome
- [ExifTool](https://exiftool.org/)
- jpegtran from libjpeg-turbo, for example `winget install -e --id libjpeg-turbo.libjpeg-turbo.VC`

## Setup

```cmd
npm install
copy config.example.json config.json
```

Edit `config.json`:

- `root`: your pictures folder, with one subfolder per date or event, e.g. `2024-07-14 Holiday`
- `model`: the EXIF camera model to touch; other cameras are ignored
- `exiftool`, `jpegtran`: paths to the executables

## Usage

Local, in this order:

| Command | What it does |
|---|---|
| `node local.js scan` | Overview in `logs\local-scan.csv`; changes nothing |
| `node local.js fix` | Fixes the known safe pattern in all folders |
| `node local.js sheet "2024-07-14 Holiday"` | Contact sheet + `logs\review\<folder>.csv` for the review files |
| `node local.js apply "2024-07-14 Holiday"` | Applies the angles you filled in that csv |
| `node local.js apply-list list.txt` | Lines `path<TAB>angle`; angle 0 = only reset the tags |

Google Photos:

| Command | What it does |
|---|---|
| `start-chrome.cmd` | Chrome with its own profile; sign in once and leave it open |
| `node gphotos.js "2024-07-14 Holiday" --dry` | Shows what would be pressed |
| `node gphotos.js "2024-07-14 Holiday"` | One folder |
| `node gphotos.js --list folders.txt` | Folders from a file, one per line |
| `powershell -ExecutionPolicy Bypass -File run-awake.ps1 node gphotos.js --all` | All folders, keeping the PC awake |

All runs log to `logs\*.csv` and can be resumed: files that are already done are skipped.

## Notes

- Console messages are in Dutch. The Google Photos labels are matched for the Dutch and English UI. The date-search fallback uses Dutch month names.
- Keep the pace calm: the default waits are deliberate. Expect about 15 s per photo that is rotated in Google.
- Google Photos changes its UI from time to time, so the selectors may need updates.
- `notfound` usually means the photo was deleted from Google Photos.

## Development

```cmd
npm run lint
npm test
```

CI runs both on Node 22, 24 and 26 for every push and pull request. The tests cover the classification and CSV helpers and need no photos or external tools.

## License

MIT
