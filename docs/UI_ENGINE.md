# UI Engine – Compact Diagnostic Workstation (v2.8.0 baseline)

## Audit and implementation
The source baseline was matched to `main` commit `7ac0022a166e9e0d44a6e4199afb98ce764ca9ed`.
Before the changes, the renderer held both presentation and workflow state.
Fullscreen used the HTML document API with overlapping CSS rules; both worklist
and chat resize called `fitToScreen()`, resetting manual view framing. Patient
age was not in the DICOM tag dictionary, and the viewport used birth date
instead of age.

- UI/presentation: `src/engines/uiEngine.js` owns fullscreen state, panel
  appearance/sizing, worklist rendering, counts, study identity, and details.
  Compact styling lives in `src/renderer/ui.css`; legacy styling stays separate.
- Native window: `src/main/uiWindowController.js` uses the existing
  BrowserWindow. Two narrowly scoped IPC channels report confirmed native
  fullscreen and request a boolean state. No renderer reinitialization.
- Application controller: `src/renderer/app.js` provides snapshots and commands;
  active study, AI/report workflow, DICOM tool handlers remain where they were.
- DICOM framing: `src/dicom/viewportGeometry.js` is a pure geometry function.
  Resizing preserves manually chosen zoom and the image center coordinate.
  Auto-fit adapts to the size. Canvas geometry is observed, not reloaded.
- DICOM tags now include (0010,1010) Patient Age (AS); fallback is valid birth
  date and study date. Missing metadata remains explicitly unavailable.
- Database/AI engine code, storage, report schema, and DICOM pixel decoder
  algorithms are unchanged. Legacy renderer still has additional visual/tool
  logic: this is targeted separation for the agreed workstation features,
  not a full rewrite of every UI view.

## Fullscreen acceptance test (Windows 10/11)
1. Open a local synthetic/deidentified study in a regular window and maximize.
2. Verify compact worklist, filter/search, checkbox, column drag, patient
   switching, study selection, and collapsible detail. Verify AI and report tabs.
3. Select a series; verify patient ID/name, age/sex and study description in
   the viewport. Repeat with a different study and missing Age/Study Date.
4. Set manual zoom, pan, window level, active slice, and create a measurement;
   open AI chat and an unsaved draft.
5. Click Full/F11. Verify only native diagnostic viewer, its toolbar, series,
   overlays and tools occupy the current monitor. The Windows title bar,
   taskbar, worklist, AI/report panel and application navigation are absent.
6. Press Escape, or click Exit. Verify prior layout, manual zoom/pan, active
   slice, window level, measurements, draft, conversation and panel state.
7. Repeat with series hidden, AI hidden/maximized, 1x1/2x2/ACS, CT Cardiac and
   a running AI request. Ensure AI responses are not marked seen while hidden.
8. Move to a second monitor first, then repeat fullscreen and restore; verify
   the other monitor is unaffected and DPI/resolution changes are handled.

## Verification
`npm test`: baseline 4 tests passed; updated suite 9 tests passed, covering
DICOM parser/decoder, import, isolated reports, consent and AI templates,
metadata, round-trip view geometry, fullscreen state transitions and mocked
native window events. `git diff --check` and JavaScript syntax checks pass.
Live GUI smoke testing was attempted but the available execution environment
has no usable Chromium/Electron GUI executable. Native Windows/taskbar,
multi-monitor, manual visual review and live provider behavior remain
acceptance tests before release. No change to database schema or deployed
Windows installation.
