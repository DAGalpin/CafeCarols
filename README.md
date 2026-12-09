# Café Carolers — Zero-Backend Web App

Standalone, 100% client-side web version of Google's **Café Carolers** app. Runs on GitHub Pages (`https://dagalpin.github.io/CafeCarols/`), Firebase Hosting, Cloud Storage, or locally with zero backend and zero build step.

## Run Locally

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in any modern desktop or mobile browser.

## Features
- **Full `CafeCarols2026.pdf` Songbook**: All 52 pages pre-rendered as crisp, offline-ready lossless images with pinch/wheel/double-tap zoom, drag pan, touch swipe, and keyboard page turns (`←` / `→`), plus client-side **Open Local PDF** support.
- **Instant Songbook Search (`/`, `Ctrl+K`)**: Search across titles, aliases, lyrics, composers, keys, song numbers, and page numbers, with quick key-filter pills.
- **Auto-Detected Keys & Floating Pitch/Piano Popup (`K`)**: Displays the detected key for every carol (with inline manual override), instant **Root** & **Arpeggio (1–3–5–8)** buttons, starting pickup pitch buttons, 4 Web Audio API choral timbres (*Warm Piano*, *Pitch Pipe*, *Choir Organ*, *Holiday Chime*), multi-touch + glissando finger-played piano keyboard, and computer-keyboard playing (`A W S E D F T G Y H U J K O L P ;`).
- **4-Part SATB Practice Mode (`P`)**: Plays all 40 carols with live color-coded notehead highlighting locked to the sheet music, independent S/A/T/B + All voice toggles, real-time tempo control, smooth tie sustain, full repeat & 1st/2nd ending unfolding (`1st Ending` / `Repeat` / `2nd Ending`), tap-to-play note auditioning, right-click/long-press seek, and automatic suppression of tonic chord auto-play whenever the Practice panel is open.
- **Offline PWA**: Includes `manifest.json` and `sw.js` for installable offline caching once visited.

## SoundFont Attribution
- `assets/grand_piano.sf2` is a compact 26-zone multi-sampled acoustic grand piano built from the **Zenph Studios Yamaha Disklavier Pro** multisamples curated by the **FreePats** project, licensed under **CC-BY 3.0**.
