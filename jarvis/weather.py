#!/usr/bin/env python3
"""
Today's weather for the morning brief, from Open-Meteo (free, no API key).

Set the location below, either by coordinates (most exact) or just a place name
(looked up once through Open-Meteo's geocoder). Environment variables override:
    WEATHER_NAME, WEATHER_LAT, WEATHER_LON

    python weather.py                          # print today's spoken forecast
    python weather.py --lat 17.44 --lon 78.35  # try other coordinates
    python weather.py --name Secunderabad
"""
import datetime as dt
import os
import sys
import time

import httpx

# ============================ LOCATION ============================
PLACE = {
    "name": "Hyderabad",
    "lat": 17.385,        # set both lat and lon to use coordinates...
    "lon": 78.4867,       # ...or set them to None and the name is looked up instead
    "country": "IN",      # only used for the name lookup (avoids picking Hyderabad, Pakistan)
}

API = "https://api.open-meteo.com/v1/forecast"
GEO = "https://geocoding-api.open-meteo.com/v1/search"

# WMO weather codes -> noun phrases that read well after "expect ..."
WMO = {
    0: "clear skies", 1: "mostly clear skies", 2: "partly cloudy skies", 3: "overcast skies",
    45: "fog", 48: "fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
    80: "light rain showers", 81: "rain showers", 82: "heavy rain showers",
    85: "light snow showers", 86: "heavy snow showers",
    95: "thunderstorms", 96: "thunderstorms with hail", 99: "thunderstorms with heavy hail",
}


def _log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] weather: {msg}", flush=True)


def _location(place, client):
    """Return (name, lat, lon). Uses coordinates if given, otherwise geocodes the name."""
    name = os.environ.get("WEATHER_NAME") or place.get("name") or "your area"
    lat = os.environ.get("WEATHER_LAT") or place.get("lat")
    lon = os.environ.get("WEATHER_LON") or place.get("lon")
    if lat is not None and lon is not None:
        return name, float(lat), float(lon)
    r = client.get(GEO, params={"name": name, "count": 10, "language": "en", "format": "json"})
    r.raise_for_status()
    country = place.get("country")
    for hit in r.json().get("results", []):
        if not country or hit.get("country_code") == country:
            return hit.get("name", name), hit["latitude"], hit["longitude"]
    raise RuntimeError(f"could not find '{name}' with the geocoder; set lat/lon in weather.py")


def get(place=None, client=None):
    """Fetch today's forecast. Returns a dict (see keys below) or raises on failure."""
    place = place or PLACE
    own = client is None
    client = client or httpx.Client(timeout=20, follow_redirects=True)
    try:
        name, lat, lon = _location(place, client)
        params = {
            "latitude": lat, "longitude": lon, "timezone": "auto", "forecast_days": 1,
            "daily": ",".join([
                "weather_code", "temperature_2m_max", "temperature_2m_min",
                "apparent_temperature_max", "precipitation_probability_max", "precipitation_sum",
                "uv_index_max", "wind_speed_10m_max", "sunrise", "sunset"]),
        }
        last = None
        for attempt in range(3):
            try:
                r = client.get(API, params=params)
                r.raise_for_status()
                d = r.json()["daily"]
                break
            except Exception as e:           # network blip: wait and retry
                last = e
                _log(f"attempt {attempt + 1}/3 failed: {e}")
                time.sleep(3)
        else:
            raise RuntimeError(f"Open-Meteo unreachable: {last}")
        first = lambda k: (d.get(k) or [None])[0]
        rnd = lambda v: None if v is None else int(round(v))
        return {
            "place": name, "lat": lat, "lon": lon, "date": first("time"),
            "code": first("weather_code"), "desc": WMO.get(first("weather_code"), "mixed conditions"),
            "hi": rnd(first("temperature_2m_max")), "lo": rnd(first("temperature_2m_min")),
            "feels_hi": rnd(first("apparent_temperature_max")),
            "rain_pct": rnd(first("precipitation_probability_max")),
            "rain_mm": first("precipitation_sum"), "uv": first("uv_index_max"),
            "wind_max": rnd(first("wind_speed_10m_max")),
            "sunrise": first("sunrise"), "sunset": first("sunset"),
        }
    finally:
        if own:
            client.close()


def _clock(iso):
    """'2026-12-12T06:32' -> '6:32 AM'"""
    try:
        t = dt.datetime.fromisoformat(iso)
        return f"{t.hour % 12 or 12}:{t.minute:02d} {'AM' if t.hour < 12 else 'PM'}"
    except (TypeError, ValueError):
        return None


def spoken(w):
    """Plain sentences for text-to-speech (no markdown, no symbols)."""
    s = [f"Today in {w['place']}, expect {w['desc']}, with a high of {w['hi']} degrees and a low of {w['lo']}."]
    if w["feels_hi"] is not None and w["hi"] is not None and abs(w["feels_hi"] - w["hi"]) >= 3:
        s.append(f"It will feel closer to {w['feels_hi']}.")
    p, mm = w["rain_pct"], w["rain_mm"]
    if p is not None:
        if p >= 60:
            amount = f", around {round(mm)} millimetres" if mm and mm >= 1 else ""
            s.append(f"Rain is likely, {p} percent{amount}, so take an umbrella.")
        elif p >= 30:
            s.append(f"There is a {p} percent chance of rain.")
        else:
            s.append("No rain is expected.")
    uv = w["uv"]
    if uv is not None and uv >= 6:
        s.append(f"UV will be {'very high' if uv >= 8 else 'high'} around midday, so sun protection is worth it.")
    if w["wind_max"] is not None and w["wind_max"] >= 30:
        s.append(f"Winds may reach {w['wind_max']} kilometres per hour.")
    sr, ss = _clock(w["sunrise"]), _clock(w["sunset"])
    if sr and ss:
        s.append(f"Sunrise is at {sr} and sunset at {ss}.")
    return " ".join(s)


if __name__ == "__main__":
    place = dict(PLACE)
    args = sys.argv[1:]
    for flag, key in (("--name", "name"), ("--lat", "lat"), ("--lon", "lon")):
        if flag in args:
            place[key] = args[args.index(flag) + 1]
    if "--name" in args and "--lat" not in args:
        place["lat"] = place["lon"] = None            # a name given alone means "look it up"
    w = get(place)
    print(spoken(w))
    print(w)
