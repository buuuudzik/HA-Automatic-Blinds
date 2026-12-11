# Automatic Blinds

Home Assistant app for day/night scenes and solar shading. The ingress panel shows live blind positions, the latest decision for each zone, manual locks, control history and diagnostic logs. The interface follows Home Assistant’s language when it supports that language. Choose your language in **Settings**, or follow Home Assistant automatically. Existing screens use English where a translation is missing.

[![Add Automatic Blinds to Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fbuuuudzik%2FHA-Automatic-Blinds)

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/buuuudzik)

1. Use the button to add this repository to a Home Assistant installation with Supervisor. Install and start **Automatic Blinds** from the app store.
2. Open the web UI, select **Settings** and drop a JSON file into the import area or choose it using **Choose JSON file**. Start with [the example](examples/basic.json) and substitute your Home Assistant entities, or fill out the configuration form directly.
3. Review the decisions in **Overview** while control is paused. If migrating from Node-RED, disable the corresponding flow, then choose **Enable control**.

## Screenshots

The English interface shown with sample zones, control decisions and sensor readings.

### Overview

Compare each blind’s current and target position, check why a room is shading and control individual zones.

![Overview with blind positions, solar minimaps and automation controls](screenshots/en/overview.png)

<details>
<summary>Conditions, Sun today and the solar map</summary>

### Conditions

See how porch brightness changes over time and compare the readings with the next six hours of weather.

![Conditions tab with outdoor readings, a brightness chart and an hourly forecast](screenshots/en/conditions.png)

### Sun today

Choose a meeting window and compare the expected glare and suggested blind closedness in each room.

![Sun today tab comparing direct sunlight and glare levels for four rooms](screenshots/en/sun-today.png)

### Solar map

See which parts of the sky trigger shading. Recreate a glare event by date and time or by azimuth and elevation.

![Solar map with yellow, orange and red shading cells and position simulation controls](screenshots/en/solar-map.png)

</details>

<details>
<summary>Activity, Widgets and 360° photos</summary>

### Activity · Control history

Filter commands by date, entity or result. Each row shows the requested position and why it was chosen.

![Control history with scheduled and manual movements accepted by Home Assistant](screenshots/en/control-history.png)

### Activity · Logs

Trace automation decisions and troubleshoot device or connection events.

![Logs with timestamps, source filters and messages about sample movements](screenshots/en/logs.png)

### Widgets

Preview system and room cards, then copy their YAML into a Home Assistant dashboard.

![Widget setup with dashboard resources, copyable YAML and two card previews](screenshots/en/widgets.png)

### 360° photos

Load a panorama, align north and convert it into a sky map with solar paths to use as a window background.

![360-degree photo converter showing the source panorama and circular sky map](screenshots/en/photos-360.png)

Sample panorama by ambientCG / Lennart Demes, [CC0 via Wikimedia Commons](https://commons.wikimedia.org/wiki/File:DaySkyHDRI041A_16K-TONEMAPPED.jpg).

</details>

<details>
<summary>Settings and Guide</summary>

### Settings

Edit shared automation settings and choose Home Assistant entities independently of the zone editor.

![General settings with scene grouping, solar controls and entity fields](screenshots/en/settings.png)

### Guide

Set up a first blind step by step and explore worked examples for office glare, winter solar heating, patio doors and passing clouds.

![Guide with first setup steps and four example room scenarios](screenshots/en/guide.png)

</details>

## How it works

- The app checks the scene schedule every minute in Home Assistant’s time zone. Set an independent [schedule for each scene](#schedule-day-and-night-scenes).
- A change to the scene helper directly opens or closes the blinds. A zone marked **isBedroom** skips the opening action when the day scene starts.
- At night, Overview shows a fully closed target. With control enabled, Automatic Blinds checks for blinds that remain open, including after connecting to Home Assistant. It respects automation locks and active manual overrides. Repeated attempts slow down after three requests. A manually locked blind shows the lock deadline and can be returned to night control with **Resume and close**.
- Solar correction runs during the day, at least 15 minutes after the scene changed and with the sun at least 5° above the horizon. By default it runs at :00, :15, :30 and :45. It checks the zone’s solar geometry, the configured minimum outdoor temperature and the rainy weather state.
- Blinds with **hasDayNightStripes** use 95% closedness for shading. Other blinds target the open position. Solar correction ignores differences of 5 percentage points or less.
- An observed movement from outside the app puts the blind under a two-hour manual lock. Automatic Blinds matches its own commands using the Home Assistant context or, for devices that omit it, by checking movement toward the requested position within five minutes. Attribute-only updates and the first state received after a restart or reconnect serve as state information without starting a lock. Verified locks and command history survive restarts. An accepted day scene command can override and clear a manual lock. The night scene waits for the lock to expire.
- Set **positionInversed** when the device reports 100 as fully open. The dashboard displays closedness, where 0% is fully open and 100% is fully closed.

## Configuration

Use **Settings** to create or edit the automation settings, Home Assistant entity IDs, zones and blinds. Each zone has its own enable switch, bedroom rule, logging override and optional solar geometry. Use **Edit general settings** to change automation settings and shared entities separately from zones. Saving edits preserves the current automation state. Choose the interface language in **Settings**. Open the **?** tab for a setup walkthrough and room examples.

| Field | Purpose |
| --- | --- |
| entities.dayNightScene | An input_boolean with on for day and off for night |
| entities.daySceneHour, entities.nightSceneHour | Time-only input_datetime helpers for existing schedules |
| entities.sunStatus | Sun entity, usually sun.sun |
| entities.enabledStatus | Optional main input_boolean. The app and widget use its current state and their main control buttons change that entity. With no entity configured the add-on uses its own saved switch. |
| entities.temperature, entities.weather | Optional outdoor temperature and weather entities |
| settings.notAfterSun, settings.notBeforeSun | Let the solar threshold advance a transition in existing helper-based schedules |
| settings.minTemp | Optional shading temperature threshold in the outdoor sensor’s unit |
| settings.sunCorrectionOnlyAtQuarterHours | Defaults to true. Set to false for solar correction every minute |
| settings.logging, zones[].logging | Enable verbose decisions globally or override per zone |
| zones[].sunConfig | Window direction, azimuth offsets and elevation range in degrees |
| zones[].enabled | Set to false to skip a zone |

Download your configuration from the panel to back it up. Importing any configuration pauses control. Keep household-specific configuration in a separate local directory.

## Manual zone control

In **Overview**, use **Open all** or **Close all** to move the blinds in one zone. In **Settings → Zones → Custom zone position**, you can add a third button with a name, an icon and a closedness between 1% and 99%. The button also appears on the zone dashboard card. Manual movements use Home Assistant cover controls and can be requested while automation is paused. The app records each panel request in **Activity → Control history**. App diagnostics are under **Activity → Logs**.

## Automation locks

Use **Overview** to control automation, the day scene, the night scene and solar shading independently for the whole app or for one zone. A global lock also applies to every zone. Global day and night locks also prevent scheduled transitions to their respective scenes. Zone-only locks leave the shared scene helper available to other zones.

Choose **Service**, **Cleaning** or **Other**, then **4 h**, **8 h** or **1 d** to pause all automatic actions in that scope. The panel shows the time remaining, the end time and elapsed progress. Use **End pause** to lift it early. The countdown and permanent switches survive a restart. Automation resumes on the normal schedule after a pause. The app does not replay scene actions skipped during the pause.

## Schedule day and night scenes

Open **Settings → Edit general settings → Day and night schedule**. Choose a mode independently for each scene.

| Mode | When it switches |
| --- | --- |
| Fixed time | At the chosen local time. |
| Sun elevation | When the elevation meets the scene threshold during its allowed hours. |
| Sun elevation within a time window | When the elevation meets the threshold at or after the earliest time. At the latest time the scene switches even if the threshold was not reached or the sun sensor is unavailable. |
| Before or after sunrise or sunset | At the calculated event plus the signed offset. For example, choose **Sunset** and **120 minutes** for night two hours after sunset. An event with an offset outside the scene’s allowed hours is skipped. This mode uses the location configured in Home Assistant and the calculated horizon crossing. |

Day transitions are allowed **03:00–13:00** and night transitions **13:30–01:00**, including both endpoints. For night, a time after midnight belongs to the preceding evening. After a restart or reconnection, a due transition can still run within its allowed hours. Existing helper-based schedules keep their original behavior while both scenes use the existing helper mode.

The shared threshold defaults to **0°**. Set it to **−6°** to treat elevations above −6° as day and elevations at or below −6° as night. To use a different elevation for night, fill in **Night elevation override**. An empty field uses the shared threshold. These settings apply to the shared scene for all zones.

## Stagger day and night scenes

Set each zone’s distance from the bedroom in rooms (B0 for the bedroom, then B1, B2, and so on). The day scene starts with the farthest participating blinds. The night scene starts with the nearest. The existing **Bedroom** setting keeps that zone out of the day scene.

In **Edit full configuration**, choose a limit (four blinds at a time by default), two groups (**Bedroom and other rooms**), or **All at once**. For staggered scenes, the next group starts after the longest configured travel time in the previous group. Each blind defaults to 30 seconds.

Solar shading waits 15 minutes by default after the estimated end of the last day-scene movement in each zone. Change the default globally or override it per zone. The regular solar correction schedule still determines the first eligible check after the delay. Enable **Go straight to shading at zero delay** to use the shading position as the day scene target for a zone whose effective delay is zero and whose solar rules call for shading at the transition. These blinds still move in their assigned groups.

Mark an individual blind **Very loud** to give it its own opening group during a scene. The zone-level option applies to each of its blinds. The next group waits for the configured travel time, even in **All at once** mode.

## Zone behaviour and weather thresholds

**Solar behaviour** controls how long a change in solar exposure must be expected to last. **Fast** is the default and uses the existing correction schedule. **Normal** checks the next 15 minutes. **Lazy** checks the next 30 minutes. The look-ahead uses the active solar map or angular range and the location from Home Assistant. It skips both a short shading request and a short gap in an otherwise shaded period. Without a location, the app uses the current solar position.

Set optional minimum porch brightness, minimum outdoor temperature and maximum wind speed per zone. The brightness threshold uses the shared porch sensor. A zone's minimum temperature replaces the global value for that zone. A wind limit on an indoor zone only affects solar shading.

For **Outdoor blinds or awnings**, enter the manufacturer's wind limit in km/h and select the position that physically retracts the device. The app uses the highest available reading from the optional wind sensor and the weather entity's current wind speed and gusts. At or above the limit, armed control requests retraction and blocks extension. If all wind readings are unavailable, the app blocks extension until a valid reading returns. Contact protection takes precedence if retraction would close a blind over an open door or window. This protection applies to commands sent through Automatic Blinds.

## Plan around today's sunlight

Open **Sun today** to compare zones along a local-time axis. Select a time range to see the highest glare level and minutes of direct sun for each zone. Expand the time windows to see each interval and the suggested closedness. The schedule uses painted masks, including maps kept as previews, or falls back to the configured angles. It estimates direct sun from geometry. Clouds, current blind positions and diffuse daylight can change how bright a room feels.

Set the yellow, orange and red closedness percentages per zone. The defaults are 30%, 65% and 100%. A painted cell sets the level, and the strongest visible window determines the zone's level. With angles only, the level is red below 15° of elevation, orange from 15° to below 30°, and yellow from 30° up. To use the percentages for movement, enable **Use zone shading levels for this opaque blind** on the individual blind. The schedule still calculates them when the existing translucent or striped-blind mode is used.

In the solar map, show the current Sun, choose a local date and time, or enter azimuth and elevation directly. Use the zone's notes field to record measurements or exceptions. Saved notes are also visible from the zone's Overview card.

## Set up a zone before installing blinds

New zones start without blinds. In **Settings**, choose **Add zone** or **Edit zone** to open a form for just that zone. Save from the toolbar above the form. Use **Edit general settings** for automation settings and common entities, or **Edit full configuration** to work across several zones. Zone sections start collapsed in that form. Saving edits preserves the current automation state. Use **Add blind** for each cover when you are ready. Zone minimaps mark the current Sun. A dimmer flare at the rim shows its direction below the horizon.

## Prepare 360° photos

Open **360° photos** and drop in a circular fisheye photo or a stitched 2:1 panorama. For fisheye photos, choose **Crop lens circle** to clean up an off-center capture. The top and left edges of the crop start at zero. Adjust the radius with the slider or the right and bottom handles. Enable **Allow manual crop positioning** to move the circle or adjust the top and left offsets. Then choose **Apply crop**. Calibration and export use the centered crop. You can reopen the crop editor to adjust it against the original photo or choose **Restore original photo**. Choose the lens projection and field of view. The editor starts with the lens pointing straight up. For a tilted fisheye capture, open **Camera orientation** and adjust the tilt and direction of the zenith relative to the source image. Drag the model or focus it and use the keyboard arrows to inspect it from another angle. Use the 90° buttons to rotate the camera for the current photo. Camera orientation is set per photo. The model highlights which part of the upper hemisphere the lens captured and samples the photo there. The dashed horizon, sky dome, sky circle, and export update to match. **Reset camera orientation** returns to the upright position. Choose **Set north** and click a landmark due north, or align using the Sun in the sky dome. The sky circle compass labels and export become available after alignment. Use **Reset north** to clear the orientation while keeping the crop and lens settings. The preview places north at the top, the zenith at the center and the horizon around the rim. Portions of the sky outside the source image appear blank.

Switch to **Sky dome · 360°** to look straight up from inside the calibrated sky hemisphere. The circular fisheye view opens at the zenith and lets you look down to the horizon. Drag, use the onscreen arrows, or focus the preview and use the keyboard arrows. Scroll to zoom. Choose **Mark N in the view** and click a known northern landmark, or center it and choose **Set center as N**. The dome always displays N, E, S and W. Solid markers locate directions on the visible horizon, and dashed markers point outside the current view. The directions are provisional until you confirm north. The markers, round view and PNG export update when you change the alignment. The viewer leaves parts outside the source camera’s field of view blank. Use **Show Sun paths** on either preview to check the alignment against today’s path and the annual minimum and maximum. The paths use the Home Assistant location and time zone. They are preview overlays and are not baked into exported images.

Use **Clean up photo sections** to remove entire quadrants or custom azimuth and elevation ranges. The same cutouts appear in both previews and the exported background. Restore individual sections or all sections while editing. The zone’s automation grid is unchanged.

If you know the bearing of a visible landmark, open **Align using a measured bearing**. Enter its azimuth from true north (0–360°, decimals accepted), choose **Mark reference point**, and click the landmark or aim the crosshair and press Enter. The editor uses that bearing to align all four directions.

If the Sun is visible, open **Align using the Sun** in the 360° preview. Enter the capture date, local time, UTC offset in effect when the photo was taken, and camera coordinates. The editor pre-fills coordinates from Home Assistant when available. Choose **Mark the Sun** and click the center of its disk. The computed solar azimuth aligns the compass directions and PNG export. The elevation difference can help you check the camera level and lens calibration. After alignment, **Show the Sun** overlays a flare on the previews. It uses the entered capture time and camera coordinates when available, or the current Sun position from Home Assistant. Toggle it to compare the computed position with the original photo.

Use **Lens corrections and camera profiles** to reuse calibration across photos. The ABM preset loads the original elevation corrections. In the JSON, `elevation` contains pairs of [true elevation in degrees, apparent minus true elevation in degrees]. Intermediate points are interpolated. The optional `radial` array contains four polynomial coefficients applied to the lens angle in radians. Fisheye profiles also save the applied crop and camera orientation. On another photo, select the profile and use **Apply saved crop** and **Apply saved camera orientation** independently. Crop proportions scale to the new photo. North is set per photo. Profiles are kept in the current browser.

Download the compass-marked PNG or apply the clean circular background to an existing or new window and save the draft under **Settings**. The resulting photo already incorporates the calibration, so the solar grid and sun paths keep their normal geographical coordinates. The converter works locally and uses one circular lens image at a time for raw files.

## Solar maps

Each zone has a clickable minimap in **Overview** and **Settings**. The shaded angular interval shows the configured azimuth and elevation range without snapping to cells. A dashed outline identifies an inactive angle range when the painted grid controls shading. The minimap in Settings updates as you edit the angles. Open **Settings → Zones → Solar map** for the larger view. Upload a 2:1 equirectangular panorama or choose **Circular crop / fisheye** and adjust the center and zoom. To align the image with Home Assistant azimuth, select a geographical direction and mark where it appears in the photo. The map shows north at the top, the horizon on the outer edge and the zenith at the center.

Paint the cells where sunlight reaches the window. The grid has 18 elevation bands of 5° and 96 azimuth segments of 3.75°. Level 0 means blocked or unmarked. Levels 1–3 let you annotate each window, and the combined grid takes the highest level per cell. Add up to 12 windows with individual photos and masks for each zone.

Enable **Use map for solar control** to use the combined mask instead of the zone’s angle ranges. A nonzero cell permits shading when the existing weather, temperature and schedule rules allow it. Levels 1–3 use the same blind target. Select **Apply to draft**, then **Save configuration**. The saved map is available from the zone in **Overview**.

The map plots today’s path and the paths on the dates with the lowest and highest annual solar noon elevation. The calculated paths use Home Assistant’s location and time zone. The current sun marker uses the configured sun entity. The app stores compressed photos locally and includes them in downloaded JSON backups. The backup size limit is 12 MB.

## Home Assistant dashboard widgets

1. Open **Widgets** in the app and choose **Install cards and integration**.
2. Choose **Add to configuration.yaml**, or add `automatic_blinds:` at the top level manually. Restart Home Assistant after enabling the integration.
3. Add the stable URL shown in **Dashboard resource** as a JavaScript module in your dashboard resources.
4. Copy the YAML for the system card or select a zone in the app to generate its card. Paste the YAML into a manual dashboard card. The app shows a preview of both cards.

The **system card** shows the scene, automation state, global locks and recent zone decisions. It shows each blind’s current position and, for administrators, the sun position and weather readings when configured. Each zone has its own open, close and vent buttons. Vent uses the zone’s custom position when configured and otherwise sets supported blinds to 90% closed. It can arm or pause control, request a scene, move all configured covers manually and manage timed pauses. The **zone card** shows live and target positions, zone locks and individual or grouped open, stop and close controls. Manual movements use Home Assistant cover services and respect the configured position convention. These requests act directly on the covers, while the lock switches govern automatic actions.

```yaml
type: custom:automatic-blinds
```

```yaml
type: custom:automatic-blinds-zone
zone_id: "living-room"
```

Use the zone ID generated by the app. Add `controls: false` for a read-only card. Standard Home Assistant accounts can view covers they have permission to read. Automation and manual actions on these cards require an administrator. To restrict card access, enable **Administrator-only dashboard cards** in Settings. Restart Home Assistant Core after the integration files are updated. The add-on installs updated cards at startup. Reload the dashboard to load them using the same address. If the registered resource uses `/local/automatic_blinds/automatic-blinds-cards.js`, replace that entry with `/local/automatic_blinds/dashboard.js` and reload the dashboard. The new address bypasses old copies of the original resource. The card displays its loaded version while waiting for Home Assistant or reporting a connection error. In **Widgets**, use **Test card connection** to check the Home Assistant WebSocket and add-on connection for your signed-in account.

## Blind appearance and movement

In **Settings**, choose the appearance and closing direction for each blind or curtain. The Overview and zone widget draw the measured closedness and a dashed target marker. Available appearances include roller, day/night, Venetian, pleated and roller shutters, plus curtains. The default closing direction is **top to bottom**. Use **from both sides toward the center** for curtains that open from the center toward both sides. Other directions include bottom to top, left to right, right to left and from the center toward both sides. These options change the drawing. The **position inversion** setting controls conversion between Home Assistant position and closedness.

## Diagnostics

**Overview** shows Home Assistant inputs, the latest evaluation and each blind’s live position, target and reason. **Control history** records previews and requests with service results. *Accepted by Home Assistant* confirms the service call succeeded. Use the live position to verify physical movement. **Logs** shows connection events, imports, service errors and optional detailed decisions. The app retains up to 1,000 entries per view for 30 days. Recent checks, control history, and logs show 25 entries per page and can be filtered by words or a date range. Date filters use the Home Assistant time zone. Service and connection logs also appear in Supervisor.

Configuration, control state and diagnostics are stored in the app’s persistent data directory. The app retains up to 1,440 evaluations, 1,000 control records and 1,000 log entries. The overview lists the last 200 evaluations.

## Development

Requires Node.js 24.

```sh
cd automatic_blinds
npm ci
npm test
AUTOMATIC_BLINDS_DEV=1 AUTOMATIC_BLINDS_DATA=/tmp/automatic-blinds.json node server.mjs
```

Open http://127.0.0.1:8099. For a live development connection, set AUTOMATIC_BLINDS_HA_URL to the Home Assistant base URL and provide a Home Assistant access token through SUPERVISOR_TOKEN.

## Weather monitor and room rules

In **Edit general settings**, set the outdoor temperature and relative humidity sensors, the porch illuminance sensor, and a Home Assistant weather entity with an hourly forecast, such as Open-Meteo or Met.no. **Conditions** shows the local readings, dew point, one hour of porch light and up to six hours of readings collected since the add-on started. It also shows six hours of forecast and identifies periods with precipitation or possible changeable clouds. The forecast comes from Home Assistant's `weather.get_forecasts` action. It estimates hourly risk, while the porch sensor identifies short changes on site.

Set the porch brightness threshold to suit the location of your sensor. The initial setting is 10,000 lx. The model requires three readings on one side of the threshold for a stable classification. It flags at least two transitions between the bands below 80% and above 120% of the threshold in the past 15 minutes. Enable **Use porch light to filter solar shading in changeable weather** to hold solar corrections during variable light or while light is stabilizing. Steady low light suspends the shading request. If the light sensor is unavailable, the existing solar rules apply. Forecast risk, humidity and dew point remain monitor indicators.

In each zone, add one or more presence sensors and optionally a room temperature sensor. An active sensor is enough to detect presence, while absence requires all sensors to report inactive. Add active-low sensors to the inversion list. Set separate minimum durations for presence and absence in minutes. A pending reading holds the position when the zone has an active room rule. Choose normal automation, hold, fully open, fully closed or solar heating independently for occupied and empty rooms. Solar heating uses the outdoor temperature, the room temperature and the porch light. It applies when outdoors is at or below the configured maximum (10 °C by default) and the room is below its target (21 °C by default). Steady bright daylight opens the blind. Steady dim conditions or night close it. Changes in light delay the decision.

Set a zone’s **Maximum cloud cover for shading** to use the current cloud coverage reported by the Home Assistant weather entity. A reading above the limit cancels solar shading. If the entity does not provide current cloud coverage, shading waits when the sun would otherwise call for it.

In **Decision diagnostics**, check the draft with live readings to see the current and target positions, the reason for the target, and conditions that are holding the blind. **Simulation** can override temperature, cloud cover, weather state, wind, illuminance, light stability and the day or night scene. It evaluates immediately without waiting for the next quarter hour. The controls in this panel leave the installed configuration and physical blinds untouched.

- **PL** · W regułach pomieszczenia dodaj kilka czujników, wybierz sygnały do odwrócenia i ustaw osobne czasy obecności i nieobecności. Ustaw próg zachmurzenia w strefie, a w diagnostyce sprawdź bieżący powód decyzji lub wymuś ocenę z nadpisaną pogodą bez ruchu rolet.
- **DE** · Füge mehrere Anwesenheitssensoren hinzu, kehre ausgewählte Signale um und setze eigene Zeiten für Anwesenheit und Abwesenheit. Lege eine Bewölkungsgrenze fest und prüfe in der Diagnose die Entscheidung oder simuliere Wetterwerte, ohne die Rollos zu bewegen.
- **ES** · Añade varios sensores de presencia, invierte las señales que lo necesiten y fija tiempos independientes para presencia y ausencia. Configura un límite de nubosidad y consulta el motivo de la decisión o simula otros valores meteorológicos sin mover las persianas.
- **FR** · Ajoutez plusieurs capteurs de présence, inversez les signaux voulus et définissez des délais distincts de présence et d’absence. Réglez une limite de nébulosité et consultez la raison de la décision ou simulez d’autres conditions météo sans déplacer les stores.
- **IT** · Aggiungi più sensori di presenza, inverti i segnali desiderati e imposta tempi distinti di presenza e assenza. Imposta un limite di nuvolosità e consulta il motivo della decisione o simula altre condizioni meteo senza muovere le tapparelle.
- **PT** · Adicione vários sensores de presença, inverta os sinais pretendidos e defina tempos distintos de presença e ausência. Configure um limite de nebulosidade e consulte o motivo da decisão ou simule outras condições meteorológicas sem mover os estores.

In **Door and window protection**, enter comma-separated `binary_sensor.*` entity IDs. A zone list protects all its blinds. Each blind can also have its own additional contacts. A contact reporting `on` blocks closing and requests full opening while automatic control is armed. An unavailable contact blocks closing. After the contact closes, the add-on blocks closing for another 15 minutes. The optional two-hour exception applies to open contacts in that zone. Leave it off where a blind could hit a door or window. This software interlock covers commands sent by Automatic Blinds, including its manual controls. Commands issued directly to a cover outside the add-on can bypass it.
