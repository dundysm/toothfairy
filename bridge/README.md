# Toothfairy imaging bridge

A small program for each operatory PC that has X-ray sensors or an intraoral
camera. It does two things:

1. **Opens your imaging software on the right patient.** In Toothfairy, the
   patient's Imaging tab gets an **Open in imaging software** button.
2. **Sends new images back.** Images your imaging software exports to a folder
   are uploaded to the patient last opened on that PC, and appear on their
   Imaging tab within a few seconds.

It needs [Node.js](https://nodejs.org) 18 or newer and nothing else.

## Set up a computer

1. In Toothfairy, go to **Practice → Imaging computers**, type the computer's
   name (e.g. *Op 2*) and click **Add**. Copy the settings it shows — the
   token is shown only once.
2. On that PC, put `toothfairy-bridge.mjs` in a folder and save the settings
   next to it as `bridge.config.json`.
3. Fill in, from your imaging software's own bridge documentation:
   - `launch.program` — the program to start.
   - `launch.args` — its command-line arguments. Use `{chartNo}`, `{id}`,
     `{firstName}`, `{lastName}`, `{sex}`, `{birthDate:YYYYMMDD}` (any
     `YYYY` / `MM` / `DD` layout) for patient details.
   - or `launch.patientFile` — some programs read the patient from a file
     instead: `{ "path": "C:\\Bridge\\patient.txt", "content": "ID={chartNo}\nLAST={lastName}" }`
     is written just before the program starts.
   - `watch` — the folder(s) your imaging software exports to, and what kind
     of image lands there (`periapical`, `bitewing`, `pano`, `ceph`,
     `intraoral_photo`, `other`).
4. Run `node toothfairy-bridge.mjs`. It prints the practice it connected to.
   Set it to start with Windows (Task Scheduler, "At log on").
5. In the browser on that PC, open **Practice → Imaging computers** and click
   **Use on this computer** next to its name.

Leave `launch.program` out to use the bridge only for uploading.

## Safety

- It listens only on `127.0.0.1` (this PC), and only accepts requests from your
  Toothfairy address.
- Toothfairy signs each "open this patient" request for this computer's token;
  requests expire after 60 seconds and can't be replayed. Other web pages
  can't drive it.
- The program and arguments come from `bridge.config.json` on this PC, never
  from the web page, and are run without a shell.
- Existing files in the watched folders are skipped the first time it runs (use
  `--backfill` to upload them). Images that arrive when no patient is open are
  logged and **not** uploaded, so nothing lands on the wrong chart.
- Remove a computer under **Practice → Imaging computers** and its token stops
  working immediately.

## Formats

JPEG, PNG, TIFF, HEIC and DICOM (uncompressed, or JPEG baseline). Compressed
DICOM variants (JPEG lossless, JPEG 2000) are refused with a message — set the
imaging software to export uncompressed DICOM, TIFF or PNG.
