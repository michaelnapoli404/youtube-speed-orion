# YouTube Speed Control

A speed bar for YouTube watch pages, rebuilt from the prototypes in `prototype/`.

- **Bar** at the bottom: speed number (double-tap for 1×), play, settings, movie mode, and a slider from 0× to your top speed with a sticky 1×.
- **Settings** slide up from the bar: top speed, where 1× sits, snap to 1×, hide recommendations.
- **Desktop:** `S` slower, `D` faster (keys and step size are in Settings). Movie mode hides the bar and shows a small speed badge in the top-left; `Esc` exits.
- **iPhone (Orion):** movie mode swaps the bar for a thumb pad. Slide to change speed, tap to pause, double-tap the left or right third to skip, double-tap the middle for 1×.

## Install

Downloads are on the [latest release](https://github.com/michaelnapoli404/youtube-speed-orion/releases/latest).

**iPhone (Orion):** download `youtube-speed-orion.zip`, then in Orion open Settings → Extensions → + → Install from file and pick it. If the file is greyed out, move it to *On My iPhone* in the Files app, or try the `.xpi` instead.

**Chrome on a computer:** download `youtube-speed-chrome.zip` and unzip it. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick the unzipped folder.

## Build

```
python3 extension/build.py
```

This writes `extension/dist/` (Chrome zip, Orion zip and xpi, and an unpacked Chrome folder).
