# grap-map-tiles · Node tile crawler and offline static map service

![node](https://img.shields.io/badge/node-%3E%3D12-brightgreen.svg)
![license](https://img.shields.io/badge/license-MIT-blue.svg)

**English** | [简体中文](./README.zh-CN.md)

Maps are often needed in closed, offline environments, so this is a small program that **crawls online map tiles on demand and serves them as a static basemap**. The browser (Leaflet) requests a tile → if it exists locally it is returned immediately; if not, it is queued for download, shown as soon as it arrives, and cached locally.

> The default tile source is **Amap / Gaode** (reachable from mainland China networks). Through the URL template you can switch to OpenStreetMap / ArcGIS or any other tile service in one edit (see "Configuration").

## User flow

1. **Open the page**: run `npm run dev` in the project root to start the service, then visit `http://localhost:3000/` (or open `client/index.html` directly)
2. **Scroll the mouse over the page**: wheel to zoom, drag to pan — the areas you browse automatically trigger tile requests
3. **Watch the Node console**: live download logs (tile URL / size / remaining queue), and finished tiles **appear on the page immediately (no refresh needed)**

## Demo

![image](./images/image.png)

## How it works

| Module | Responsibility |
| --- | --- |
| `app.js` | Static tile service: handles `/org/{z}/{x}/{y}.png` requests; if the tile exists locally → stream it back; if not → enqueue the download and hold the response, **returning the image as soon as the download finishes (page updates automatically, no refresh)**, falling back to `202` only on failure / timeout |
| `downloadMap.js` | Download queue: serial downloads (1 second apart, friendly to tile servers), saved to `org/{z}/{x}/{y}.png`; automatic de-duplication (concurrent requests share one download) and retries (discard after 3 failures and notify waiters), so the queue never gets stuck |

Flow:

```
Leaflet requests a tile ──► app.js looks in the local org/ directory
                             ├─ hit ──► return the image stream immediately
                             └─ miss ─► enqueue the download and wait
                                         └─► downloadMap.js fetches one tile per second, writes to org/
                                               └─► returns the image as soon as it lands (page updates automatically, no refresh)
```

## Quick start

**Requirements**: Node.js >= 12 (14 / 16 / 18 recommended)

```bash
# 1. Install dependencies (working directory: project root; currently zero-dependency, this only initializes)
npm install

# 2. Start the tile service (default port 3000)
npm run dev        # equivalent to node app.js

# 3. Open the demo page in a browser
#    Option 1 (recommended): visit http://localhost:3000/
#    Option 2: open client/index.html directly
```

Once open, zoom with the mouse wheel over the map: tiles for areas you browse for the first time are downloaded one by one into the local `org/` directory and **displayed automatically (no page refresh)**. Afterwards, even offline, already-downloaded areas remain viewable.

## Project structure

```
├── app.js               # Tile static service entry (port / tile source / storage dir constants at the top of the file)
├── downloadMap.js       # Tile download queue (serial download + de-dup + retry)
├── client/
│   └── index.html       # Leaflet demo page (points at the local tile service)
├── org/                 # Local tile store (z/x/y.png, accumulates on demand; only levels 0-5 are committed)
├── images/
│   └── image.png        # Demo screenshot
└── package.json
```

## Configuration

| Option | Location | Default | Description |
| --- | --- | --- | --- |
| `PORT` | constant at the top of `app.js` / `PORT` env var | `3000` | Service listen port (env var wins) |
| `TILE_URL_TEMPLATE` | constant at the top of `app.js` | Amap vector tiles | Online tile URL template (`{z}`/`{x}`/`{y}` placeholders); OSM / ArcGIS alternatives are included in the file |
| `TILE_DIR` | `app.js` / `downloadMap.js` | `org/` | Local tile storage directory |
| `POLL_INTERVAL` | constant at the top of `downloadMap.js` | `1000` | Download interval (ms) |
| `MAX_RETRY` | constant at the top of `downloadMap.js` | `3` | Max attempts per link before it is dropped |

## Client notes

- `client/index.html` uses [Leaflet](https://leafletjs.com/) to load the local tile service: `http://localhost:3000/org/{z}/{x}/{y}.png`
- ⚠️ **Offline / closed environments**: the page currently pulls Leaflet 1.3.4 from the unpkg CDN; when offline, download `leaflet.css` / `leaflet.js` locally and update the `<link>` / `<script>` paths
- The default is Amap tiles and the page credits `© 高德地图`; when switching tile sources, update the `attribution` in `client/index.html` accordingly and comply with the terms of the corresponding source

## Known constraints and compliance notes

- The default Amap tiles use the **GCJ02 coordinate system**, which is offset by a few hundred meters from OSM's WGS84 (invisible in a demo, but exact positioning needs coordinate conversion)
- Every tile source has terms of use (Amap open platform terms / [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/)); this project is only suitable for **learning / demos / small internal networks**. For production or large-scale offline use, **build your own tile service** or purchase licensed commercial tile data
- Tiles are downloaded incrementally on demand; if you crawl whole zoom levels, control the rate and scope yourself

## FAQ

| Problem | Handling |
| --- | --- |
| Port already in use | Change the `PORT` constant at the top of `app.js`, and update the port in the tile URL in `client/index.html` to match |
| Tiles are blank in an area on first browse | Expected: tiles download one by one through the queue and show up when finished (no refresh needed); the console prints download progress |
| The `org/` directory keeps growing | That is normal cache accumulation; `.gitignore` already ignores zoom level 6 and above (only the small-scale 0-5 basemap levels are committed) |
| Want a different tile source | Edit `TILE_URL_TEMPLATE` at the top of `app.js` (the file includes Amap / OSM / ArcGIS examples); mind the coordinate system differences (WGS84 / GCJ02 / CGCS2000) and the URL order (ArcGIS is z/y/x) |

## Map notes (experience log)

- ArcGIS officially uses the dojo.js plugin to embed basemaps, and dojo.js conflicts with require.js
- ArcGIS tooling splits into ArcMap (basemap authoring client) and ArcGIS Server (layer server)
- When publishing a service from ArcMap, make sure the parameters are set correctly, otherwise Leaflet cannot consume the basemap
- Leaflet offers plenty of APIs and plugins for building map tools; since Leaflet has no layer server of its own, it always consumes third-party layers, which imposes limits in some scenarios (e.g. map rotation angle)

## License

[MIT](./package.json)
