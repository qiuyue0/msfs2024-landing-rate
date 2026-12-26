# Landing Rate for MSFS 2024

Landing Rate records the last **8 NM** of your approach in the background, even with the toolbar panel closed. A summary opens at first touchdown with runway-relative and absolute vertical speed. Peak G and bounce count update in place.

Expand the summary to review your runway track, local slope at touchdown and the final 50 ft of the flare. Hover over either **RUNWAY** chart to see pitch and other readings at that point. Zoom with the mouse wheel or **− / +**, drag to pan, and double-click a chart or select **Reset** to restore its range.

**History** keeps the last **100 attempts**, counting each go-around separately. In **Settings**, choose a sample rate from 1 to 30 Hz and display runway distances and centerline offsets in feet or meters. Heights stay in ft, approach distance in NM, and speeds in kt or fpm.

Before playing back a flight, turn on **Replay mode** in **Settings** and select **Apply**. This pauses recording and touchdown popups without changing saved reports. Turn it off and select **Apply** to resume recording.

## Installation

1. Close MSFS 2024 and [download the v0.1.1 installation ZIP](https://github.com/qiuyue0/msfs2024-landing-rate/releases/download/v0.1.1/qiuyue-msfs2024-landing-rate-0.1.1.zip).
2. Extract the `qiuyue-msfs2024-landing-rate` folder into **Community**, replacing the previous version if installed. Check that the path is `Community\qiuyue-msfs2024-landing-rate\manifest.json`.
3. Start a flight. Recording is automatic. Open **Landing Rate** in the toolbar to review a previous approach.

## Screenshots

<img src="docs/images/summary.png" alt="Automatic touchdown summary" width="375">

| Runway | Approach | Flare |
| :---: | :---: | :---: |
| ![Runway distances in meters, height in feet and pitch at the cursor](docs/images/runway.png) | ![Height, groundspeed and centerline offset over the final eight miles](docs/images/approach.png) | ![Peak G and readings at 10-foot intervals](docs/images/flare.png) |

*Screenshots use a simulated example flight.*
