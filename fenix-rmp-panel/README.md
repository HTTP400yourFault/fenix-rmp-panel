# Fenix A320 RMP Toolbar Panel (MSFS 2024)

A toolbar panel for MSFS 2024. Type a frequency on the numpad and the panel
tunes the Fenix RMP standby window by turning its knobs through LVars. It
checks the standby readout after every step, then presses the transfer key.

## Keys (click inside the panel first)

| Key | Action |
|---|---|
| `0-9` | Type a frequency. The leading `1` is optional, so `2435` means 124.350 |
| `.` | Optional decimal point (`118.95` means 118.950) |
| `Enter` | Load the typed frequency into STBY |
| `+` | Transfer (swap STBY and ACTIVE) |
| `*` | Load and transfer in one step |
| `-` / `Esc` | Clear the entry |
| `/` | Switch between RMP 1 and RMP 2 |
| `Backspace` | Delete the last digit |

While the entry box has focus, the panel calls `Coherent.trigger("FOCUS_INPUT_FIELD")`
so the sim ignores your keystrokes. The numpad won't move the camera while
you type. Click outside the panel to give the keys back to the sim.

## Build

1. Turn on Developer Mode in MSFS 2024.
2. In the menu, open **Tools > Project Editor > Open project**, and select `fenix-rmp-panel.xml`.
3. Click **Build All**. This compiles `InGamePanels/FenixRmpPanel.xml` to `.spb` and copies `html_ui`.
4. Copy the built `Packages/fenix-rmp-panel` folder into your Community folder.
   You can also run the SDK's `fspackagetool.exe` on the project XML from the command line.
5. Restart MSFS. The radio icon appears in the toolbar. If it doesn't, check
   **Toolbar settings** to confirm it isn't hidden.

## Check before first use

These LVar names come from community reports, mostly from MSFS 2020 users.
Open the Fenix, go to **Dev Mode > Tools > Behaviors**, filter on `RMP1`,
turn the real RMP knob, and confirm the following:

| LVar | Expected behavior | Set in `FenixRmpPanel.js` |
|---|---|---|
| `L:E_PED_RMP1_OUTER` | Changes by +1/-1 per MHz detent | knob names in `driveKnob()` |
| `L:E_PED_RMP1_INNER` | Changes by +1/-1 per kHz detent | same |
| `L:N_PED_RMP1_STDBY` | Shows the standby frequency (unit is auto-detected: MHz, kHz or Hz) | `toKhz()` |
| `L:N_PED_RMP1_ACTIVE` | Shows the active frequency | `poll()` |
| `L:S_PED_RMP1_XFER` | One press of the transfer key | `CFG.XFER_INCREMENT` (default 2) |

You don't need to configure knob direction. If a knob moves the wrong way,
the panel notices and reverses it. If the readout doesn't change for 4 steps
in a row, the panel stops and shows "RMP not responding". That usually means
an LVar name is wrong or the RMP is off.

On the 8.33 kHz grid, an exact frequency may not exist. In that case the
panel stops at the closest channel and the status line says "(closest channel)".

## Files

```
fenix-rmp-panel.xml                    SDK project
PackageDefinitions/fenix-rmp-panel.xml package definition (SPB + Copy asset groups)
PackageSources/InGamePanels/FenixRmpPanel.xml           toolbar panel definition
PackageSources/html_ui/InGamePanels/FenixRmpPanel/*     panel HTML / CSS / JS
PackageSources/html_ui/icons/toolbar/ICON_TOOLBAR_FENIX_RMP.svg
preview/                               browser preview with a simulated RMP (not shipped)
```

## Browser preview

From the folder that contains both `fenix-rmp-panel/` and `preview/`:

```
python -m http.server 8765
```

Then open `http://localhost:8765/preview/preview.html`. `mock-simvar.js`
simulates the RMP knobs, so you can test the logic without the sim.
