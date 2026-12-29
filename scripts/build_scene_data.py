#!/usr/bin/env python3
"""Parse real OSM + Open-Meteo elevation data for Oued Harbil (700m hero zone)
and generate scene_data.js, oued_harbil_hero_700m.json, and oued_harbil_hero_700m.obj.
"""
import json
import math
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path("/home/antigravity/oued-harbil-sim")
OSM_XML = ROOT / "data" / "osm_hero_wide.xml"
ELEV_JSON = ROOT / "data" / "elevation_grid.json"
OUT_JSON = ROOT / "data" / "oued_harbil_hero_700m.json"
OUT_JS = ROOT / "web" / "scene_data.js"
OUT_OBJ = ROOT / "exports" / "oued_harbil_hero_700m.obj"

MOSQUE_WAY_ID = "398665828"
FUEL_NODE_ID = "4226539289"

with open(ELEV_JSON, "r", encoding="utf-8") as f:
    elev_data = json.load(f)

ORIGIN_LAT = elev_data["origin_lat"]
ORIGIN_LON = elev_data["origin_lon"]
HALF_M = elev_data["half_m"]
GRID_N = elev_data["grid_n"]
STEP_M = elev_data["step_m"]
ELEVS = elev_data["elevations"]

M_PER_LAT = 111132.92 - 559.82 * math.cos(2 * math.radians(ORIGIN_LAT))
M_PER_LON = 111412.84 * math.cos(math.radians(ORIGIN_LAT))


def to_local(lat: float, lon: float):
    x = (lon - ORIGIN_LON) * M_PER_LON
    z = -(lat - ORIGIN_LAT) * M_PER_LAT
    return x, z


def sample_elev_abs(x: float, z: float) -> float:
    fx = (x + HALF_M) / STEP_M
    fz = (z + HALF_M) / STEP_M
    fx = max(0.0, min(GRID_N - 1.0001, fx))
    fz = max(0.0, min(GRID_N - 1.0001, fz))
    ix = int(fx)
    iz = int(fz)
    tx = fx - ix
    tz = fz - iz
    e00 = ELEVS[iz * GRID_N + ix]
    e10 = ELEVS[iz * GRID_N + ix + 1]
    e01 = ELEVS[(iz + 1) * GRID_N + ix]
    e11 = ELEVS[(iz + 1) * GRID_N + ix + 1]
    e0 = e00 + (e10 - e00) * tx
    e1 = e01 + (e11 - e01) * tx
    return e0 + (e1 - e0) * tz


BASE_ELEV = sample_elev_abs(0.0, 0.0)


def sample_elev_rel(x: float, z: float) -> float:
    return sample_elev_abs(x, z) - BASE_ELEV


def pt_in_box(x, z, half):
    return abs(x) <= half and abs(z) <= half


def rnd(v, d=2):
    return round(v, d)


tree = ET.parse(OSM_XML)
root = tree.getroot()

nodes = {}
ways = []
for child in root:
    if child.tag == "node":
        nid = child.attrib["id"]
        lat = float(child.attrib["lat"])
        lon = float(child.attrib["lon"])
        tags = {t.attrib["k"]: t.attrib["v"] for t in child.findall("tag")}
        nodes[nid] = (lat, lon, tags)
    elif child.tag == "way":
        wid = child.attrib["id"]
        nds = [nd.attrib["ref"] for nd in child.findall("nd")]
        tags = {t.attrib["k"]: t.attrib["v"] for t in child.findall("tag")}
        ways.append((wid, nds, tags))

roads = []
buildings = []
areas = []
mosque_info = None
fuel_info = None
pois = []

# Collect roads
for wid, nds, tags in ways:
    hw = tags.get("highway")
    if not hw:
        continue
    if hw in ("footway", "path", "steps", "cycleway", "pedestrian"):
        continue
    pts = []
    any_in = False
    for nid in nds:
        if nid not in nodes:
            continue
        lat, lon, _ = nodes[nid]
        x, z = to_local(lat, lon)
        if pt_in_box(x, z, 560):
            any_in = True
        pts.append([rnd(x), rnd(z)])
    if not any_in or len(pts) < 2:
        continue
    ref = tags.get("ref", "")
    is_rn18 = ("18" in ref) or (hw == "primary" and "RN" in ref.upper())
    if is_rn18:
        kind = "rn18"
        width = 10.4
    elif hw == "primary":
        kind = "primary"
        width = 9.0
    elif hw == "secondary":
        kind = "secondary"
        width = 7.4
    elif hw == "tertiary":
        kind = "tertiary"
        width = 6.6
    elif hw in ("residential", "unclassified"):
        kind = "residential"
        width = 5.6
    else:
        kind = "service"
        width = 4.2
    roads.append({
        "id": wid,
        "kind": kind,
        "hw": hw,
        "ref": ref,
        "name": tags.get("name", tags.get("name:ar", tags.get("name:fr", ""))),
        "width": width,
        "pts": pts,
    })

# Collect buildings & special landmarks
for wid, nds, tags in ways:
    if "building" in tags:
        raw_pts = []
        for nid in nds:
            if nid in nodes:
                lat, lon, _ = nodes[nid]
                x, z = to_local(lat, lon)
                raw_pts.append([x, z])
        if len(raw_pts) < 3:
            continue
        if raw_pts[0] == raw_pts[-1]:
            raw_pts = raw_pts[:-1]
        if len(raw_pts) < 3:
            continue
        cx = sum(p[0] for p in raw_pts) / len(raw_pts)
        cz = sum(p[1] for p in raw_pts) / len(raw_pts)
        if not pt_in_box(cx, cz, 410):
            continue
        # Parse height / levels deterministically (no random coordinates!)
        h = None
        if "height" in tags:
            try:
                h = float(tags["height"].replace("m", "").strip())
            except ValueError:
                h = None
        if h is None and "building:levels" in tags:
            try:
                h = float(tags["building:levels"]) * 3.2 + 0.8
            except ValueError:
                h = None
        if h is None:
            # Deterministic realistic Algerian village building height from area + id hash
            area = 0.0
            for i in range(len(raw_pts)):
                x1, z1 = raw_pts[i]
                x2, z2 = raw_pts[(i + 1) % len(raw_pts)]
                area += (x1 * z2 - x2 * z1)
            area = abs(area) * 0.5
            id_num = int(wid) if wid.isdigit() else 0
            if tags.get("building") in ("garage", "shed", "hut", "kiosk"):
                h = 3.2
            elif area > 180:
                h = 6.8 + (id_num % 3) * 1.4
            elif area > 85:
                h = 5.8 + (id_num % 3) * 1.6
            else:
                h = 3.8 + (id_num % 2) * 2.6

        poly = [[rnd(p[0]), rnd(p[1])] for p in raw_pts]
        if wid == MOSQUE_WAY_ID:
            mosque_info = {
                "id": wid,
                "name": tags.get("name:ar", "مسجد عمر بن عبد العزيز"),
                "name_fr": tags.get("name:fr", "Mosquée Omar ibn Abd al-Aziz"),
                "lat": 36.2263950,
                "lon": 2.6290926,
                "cx": rnd(cx),
                "cz": rnd(cz),
                "poly": poly,
            }
            continue

        buildings.append({
            "id": wid,
            "cx": rnd(cx),
            "cz": rnd(cz),
            "h": rnd(h, 1),
            "type": tags.get("building", "yes"),
            "amenity": tags.get("amenity", ""),
            "name": tags.get("name", ""),
            "poly": poly,
        })

    elif "leisure" in tags or "landuse" in tags:
        kind = tags.get("leisure") or tags.get("landuse")
        if kind not in ("pitch", "plant_nursery", "orchard", "retail"):
            continue
        raw_pts = []
        for nid in nds:
            if nid in nodes:
                lat, lon, _ = nodes[nid]
                x, z = to_local(lat, lon)
                raw_pts.append([x, z])
        if len(raw_pts) < 3:
            continue
        if raw_pts[0] == raw_pts[-1]:
            raw_pts = raw_pts[:-1]
        cx = sum(p[0] for p in raw_pts) / len(raw_pts)
        cz = sum(p[1] for p in raw_pts) / len(raw_pts)
        if not pt_in_box(cx, cz, 480):
            continue
        areas.append({
            "id": wid,
            "kind": kind,
            "surface": tags.get("surface", ""),
            "name": tags.get("name:ar", tags.get("name", "")),
            "poly": [[rnd(p[0]), rnd(p[1])] for p in raw_pts],
        })

# Helper: find nearest point and tangent on RN 18
rn18_segs = []
for r in roads:
    if r["kind"] == "rn18":
        for i in range(len(r["pts"]) - 1):
            p0, p1 = r["pts"][i], r["pts"][i + 1]
            rn18_segs.append((p0[0], p0[1], p1[0], p1[1]))


def nearest_rn18(px, pz):
    best_d2 = 1e18
    best = (px, pz, 1.0, 0.0)
    for x0, z0, x1, z1 in rn18_segs:
        dx, dz = x1 - x0, z1 - z0
        l2 = dx * dx + dz * dz
        if l2 < 1e-6:
            continue
        t = max(0.0, min(1.0, ((px - x0) * dx + (pz - z0) * dz) / l2))
        qx, qz = x0 + t * dx, z0 + t * dz
        d2 = (px - qx) ** 2 + (pz - qz) ** 2
        if d2 < best_d2:
            best_d2 = d2
            ln = math.sqrt(l2)
            best = (qx, qz, dx / ln, dz / ln)
    return best, math.sqrt(best_d2)


# Fuel station (unbranded blue & yellow as requested!)
if FUEL_NODE_ID in nodes:
    lat, lon, tags = nodes[FUEL_NODE_ID]
    fx, fz = to_local(lat, lon)
    (qx, qz, tx, tz), dist = nearest_rn18(fx, fz)
    # Normal pointing from road toward fuel station
    nx, nz = fx - qx, fz - qz
    nlen = math.hypot(nx, nz) or 1.0
    nx, nz = nx / nlen, nz / nlen
    fuel_info = {
        "id": FUEL_NODE_ID,
        "lat": round(lat, 7),
        "lon": round(lon, 7),
        "x": rnd(fx),
        "z": rnd(fz),
        "road_x": rnd(qx),
        "road_z": rnd(qz),
        "tx": rnd(tx, 4),
        "tz": rnd(tz, 4),
        "nx": rnd(nx, 4),
        "nz": rnd(nz, 4),
        "dist_to_rn18": rnd(dist, 2),
        "has_lpg": tags.get("fuel:lpg") == "yes",
        "capacity": int(tags.get("capacity", 4)) if str(tags.get("capacity", "")).isdigit() else 4,
    }

# Collect real OSM POIs (speed bumps, crossings, bus stops, post office, etc.)
for nid, (lat, lon, tags) in nodes.items():
    if not tags or nid == FUEL_NODE_ID:
        continue
    x, z = to_local(lat, lon)
    if not pt_in_box(x, z, 380):
        continue
    kind = None
    if tags.get("traffic_calming") == "bump":
        kind = "bump"
    elif tags.get("crossing") == "zebra":
        kind = "crossing"
    elif tags.get("highway") == "bus_stop":
        kind = "bus_stop"
    elif tags.get("amenity") in ("post_office", "pharmacy", "cafe", "restaurant", "car_wash"):
        kind = tags["amenity"]
    elif tags.get("place") == "village":
        kind = "village_label"
    if kind:
        (qx, qz, tx, tz), dist = nearest_rn18(x, z)
        pois.append({
            "id": nid,
            "kind": kind,
            "x": rnd(x),
            "z": rnd(z),
            "tx": rnd(tx, 4),
            "tz": rnd(tz, 4),
            "name": tags.get("name:ar", tags.get("name", "")),
        })

# Determine ideal hero spawn point ON RN 18 between mosque and fuel station
# Let's place car at x=-20, snapped to RN 18, facing East-Southeast toward fuel station & passing right by mosque area!
spawn_near, _ = nearest_rn18(-35.0, -25.0)
sx, sz, stx, stz = spawn_near
# Ensure tangent points East (+X) toward the fuel station
if stx < 0:
    stx, stz = -stx, -stz

scene_data = {
    "meta": {
        "title": "Oued Harbil Open World Driving Simulator",
        "commune": "وادي حربيل - دائرة وامري - ولاية المدية، الجزائر",
        "origin_lat": round(ORIGIN_LAT, 6),
        "origin_lon": round(ORIGIN_LON, 6),
        "base_elev_m": round(BASE_ELEV, 1),
        "min_elev_m": round(elev_data["min_elev"], 1),
        "max_elev_m": round(elev_data["max_elev"], 1),
        "hero_size_m": 700,
        "osm_buildings": len(buildings),
        "osm_roads": len(roads),
    },
    "terrain": {
        "half_m": HALF_M,
        "grid_n": GRID_N,
        "step_m": STEP_M,
        "heights": [rnd(e - BASE_ELEV, 2) for e in ELEVS],
    },
    "spawn": {
        "x": rnd(sx),
        "z": rnd(sz),
        "yaw": rnd(math.atan2(stx, stz), 4),
    },
    "mosque": mosque_info,
    "fuel": fuel_info,
    "roads": roads,
    "buildings": buildings,
    "areas": areas,
    "pois": pois,
}

with open(OUT_JSON, "w", encoding="utf-8") as f:
    json.dump(scene_data, f, ensure_ascii=False)

with open(OUT_JS, "w", encoding="utf-8") as f:
    f.write("window.OUED_HARBIL_DATA = ")
    json.dump(scene_data, f, ensure_ascii=False, separators=(",", ":"))
    f.write(";\n")

# Export real Wavefront OBJ (terrain 350m hero + buildings + mosque)
v_idx = 1
obj_lines = [
    "# Oued Harbil Hero 700m Zone (Real OSM + Open-Meteo SRTM Elevation)",
    f"# Origin: {ORIGIN_LAT:.6f}, {ORIGIN_LON:.6f} (Base elev: {BASE_ELEV:.1f} m)",
    "o terrain_700m",
]
T_N = 29
T_HALF = 350.0
for iz in range(T_N):
    z = -T_HALF + (2 * T_HALF) * iz / (T_N - 1)
    for ix in range(T_N):
        x = -T_HALF + (2 * T_HALF) * ix / (T_N - 1)
        y = sample_elev_rel(x, z)
        obj_lines.append(f"v {x:.2f} {y:.2f} {z:.2f}")
for iz in range(T_N - 1):
    for ix in range(T_N - 1):
        a = v_idx + iz * T_N + ix
        b = a + 1
        c = a + T_N
        d = c + 1
        obj_lines.append(f"f {a} {c} {b}")
        obj_lines.append(f"f {b} {c} {d}")
v_idx += T_N * T_N


def add_extruded_poly(name, poly, height):
    global v_idx
    obj_lines.append(f"o {name}")
    cx = sum(p[0] for p in poly) / len(poly)
    cz = sum(p[1] for p in poly) / len(poly)
    base_y = sample_elev_rel(cx, cz) - 0.5
    top_y = base_y + height + 0.5
    n = len(poly)
    for x, z in poly:
        obj_lines.append(f"v {x:.2f} {base_y:.2f} {z:.2f}")
    for x, z in poly:
        obj_lines.append(f"v {x:.2f} {top_y:.2f} {z:.2f}")
    # Side faces
    for i in range(n):
        j = (i + 1) % n
        b0 = v_idx + i
        b1 = v_idx + j
        t0 = v_idx + n + i
        t1 = v_idx + n + j
        obj_lines.append(f"f {b0} {b1} {t1} {t0}")
    # Roof fan
    roof = [str(v_idx + n + i) for i in range(n)]
    obj_lines.append("f " + " ".join(roof))
    v_idx += 2 * n


for b in buildings:
    if pt_in_box(b["cx"], b["cz"], 350):
        add_extruded_poly(f"bldg_{b['id']}", b["poly"], b["h"])
if mosque_info:
    add_extruded_poly("mosque_omar_ibn_abdelaziz", mosque_info["poly"], 9.5)

with open(OUT_OBJ, "w", encoding="utf-8") as f:
    f.write("\n".join(obj_lines) + "\n")

print(f"Done! JS={OUT_JS.stat().st_size/1024:.1f}KB, OBJ={OUT_OBJ.stat().st_size/1024:.1f}KB")
print(f"Roads: {len(roads)}, Buildings: {len(buildings)}, Areas: {len(areas)}, POIs: {len(pois)}")
print("Spawn:", scene_data["spawn"])
print("Mosque:", mosque_info["cx"], mosque_info["cz"], "pts:", len(mosque_info["poly"]))
print("Fuel:", fuel_info)
