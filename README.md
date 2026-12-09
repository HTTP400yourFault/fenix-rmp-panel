# Fenix A320 RMP Toolbar Panel (MSFS 2024)

Created by Carlos Argueta.

A toolbar panel for Microsoft Flight Simulator 2024 that lets you type a COM frequency on the numpad and tune the Fenix A320's Radio Management Panel (RMP), without reaching for the RMP knobs in the cockpit. It's styled after the real A320 RMP.

## How it works

The Fenix ignores the standard MSFS COM radio events, so the panel works through the Fenix's own variables instead. It "turns" the RMP knobs (`L:E_PED_RMP#_OUTER` / `_INNER`), reads the standby display back (`L:N_PED_RMP#_STDBY`) and presses the transfer key (`L:S_PED_RMP#_XFER`).

To tune quickly, it learns how far one knob click moves the display, jumps most of the remaining distance in one write, waits for the Fenix to finish applying it, and then finishes with single clicks. If the Fenix only counts one click per write, the panel detects that and falls back to single clicks.

## Using it

Click the radio icon in the toolbar, then click inside the panel so it takes your keystrokes. While the panel has focus, the sim ignores the keyboard.

| Key (default) | Action |
|---|---|
| `0`-`9` | Type a frequency. The leading `1` is optional: `2435` means 124.350 |
| `.` | Optional decimal point |
| `*` | Load the typed frequency into STBY |
| `S` | Swap STBY and ACTIVE |
| `Enter` | Load and swap in one step |
| `-` | Clear the entry (`Esc` always clears too) |
| `/` | Switch between RMP 1 and RMP 2 |
| `Backspace` | Delete the last digit |

### Show/hide hotkey

While the panel is open, it intercepts the sim command **ATC PANEL CHOICE 9** (`ATC_MENU_9`) and uses it to show or hide itself. To use it:

1. In **Settings > Controls**, open your keyboard profile, search for **ATC PANEL CHOICE 9** and bind it to a key (for example numpad `*`). Remove any other binding on that command.
2. Open the panel from the toolbar once per flight.
3. Press the key while flying to show the panel. It appears with the entry box focused, so you can type straight away. Press the key again to hide it.

After **load and swap** puts the new frequency in ACTIVE, the panel hides itself after about a second. **Load** alone leaves it open. Hidden means invisible and click-through, not closed. Opening the panel from the toolbar always shows it. To use a different sim command, change `HOTKEY_EVENT` in `FenixRmpPanel.js`.

### Changing keys

Click a hint in the panel's bottom row, then press the new key (`Esc` cancels). Bindings are saved with the sim's data storage and load every time the panel opens. Digits, `.` and `Backspace` are reserved for typing. If you pick a key another action already uses, the two actions trade keys. A **reset** link restores the defaults.

Numpad keys work with Num Lock on or off.

## Building

1. Install the MSFS 2024 SDK and turn on Developer Mode.
2. In Dev Mode, open `fenix-rmp-panel/fenix-rmp-panel.xml` with **File > Open Project**.
3. Click **Project Editor > Build All**.
4. For permanent use, copy `fenix-rmp-panel/Packages/fenix-rmp-panel` into your Community folder.

The sim caches toolbar panel scripts and styles. After changing the HTML, CSS or JS, restart the sim, or rename the file (for example `FenixRmpPanel-v2.css`) and update the reference to it.

## Project layout

```
fenix-rmp-panel/
  fenix-rmp-panel.xml                   SDK project
  PackageDefinitions/                   package definition (order hint: INSTRUMENT_PATCH)
  PackageSources/InGamePanels/          toolbar panel definition (compiled to .spb)
  PackageSources/html_ui/InGamePanels/FenixRmpPanel/
    FenixRmpPanel.html / .js            panel markup and logic
    FenixRmpPanel-v2.css                generated stylesheet (do not edit by hand)
    fonts/                              DSEG7 seven-segment font + license
  PackageSources/html_ui/icons/toolbar/ toolbar icon
  css-src/                              stylesheet source + build_css.py
preview/                                browser preview with a simulated Fenix RMP
```

### Editing styles

Edit `fenix-rmp-panel/css-src/FenixRmpPanel.src.css`, then run `python fenix-rmp-panel/css-src/build_css.py`. In the source, `s(N)` means "N pixels at 1080p" and is expanded so the panel scales with the sim's resolution.

### Browser preview

From the repository root, run `python -m http.server 8765` and open `http://localhost:8765/preview/preview.html`. `mock-simvar.js` simulates the Fenix RMP. Set `window.__mockFrameApply = true` or `window.__mockSingleDetent = true` before it loads to mimic other knob behaviors.

## License

MIT © 2026 Carlos Argueta. See [LICENSE](LICENSE).
The bundled DSEG7 font keeps its own SIL Open Font License (`fonts/DSEG-LICENSE.txt`).

## Credits

- Seven-segment font: [DSEG](https://www.keshikan.net/fonts-e.html) by keshikan, licensed under the SIL Open Font License 1.1 (see `fonts/DSEG-LICENSE.txt`).
- Fenix variable names come from community reports (AVSIM and simFlight forums) and were checked against the Fenix A320 in MSFS 2024.
