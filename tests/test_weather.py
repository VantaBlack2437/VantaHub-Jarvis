"""Weather module: phrasing, coordinates vs. name lookup, retries. Uses a mocked Open-Meteo, no network."""
import pathlib
import sys
import unittest

import httpx

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "jarvis"))
import weather  # noqa: E402

weather.time.sleep = lambda s: None      # never wait during tests


def daily(**kw):
    base = dict(time=["2026-12-12"], weather_code=[2], temperature_2m_max=[29.4], temperature_2m_min=[16.6],
                apparent_temperature_max=[28.1], precipitation_probability_max=[5], precipitation_sum=[0.0],
                uv_index_max=[7.2], wind_speed_10m_max=[14.0], sunrise=["2026-12-12T06:32"], sunset=["2026-12-12T17:48"])
    base.update({k: [v] for k, v in kw.items()})
    return {"daily": base}


def client_for(payload, calls=None):
    def handler(req):
        if calls is not None:
            calls.append(str(req.url))
        if "geocoding" in str(req.url):
            return httpx.Response(200, json={"results": [
                {"name": "Hyderabad", "country_code": "PK", "latitude": 25.39, "longitude": 68.37},
                {"name": "Hyderabad", "country_code": "IN", "latitude": 17.38, "longitude": 78.47}]})
        return httpx.Response(200, json=payload)
    return httpx.Client(transport=httpx.MockTransport(handler))


class WeatherTests(unittest.TestCase):
    def test_coordinates_skip_geocoding(self):
        calls = []
        w = weather.get(client=client_for(daily(), calls))
        self.assertEqual((w["hi"], w["lo"], w["desc"]), (29, 17, "partly cloudy skies"))
        self.assertTrue(all("geocoding" not in c for c in calls))

    def test_sentence_for_a_dry_day(self):
        text = weather.spoken(weather.get(client=client_for(daily())))
        self.assertIn("expect partly cloudy skies", text)
        self.assertIn("No rain is expected.", text)
        self.assertIn("Sunrise is at 6:32 AM and sunset at 5:48 PM.", text)

    def test_rainy_day_mentions_umbrella_and_wind(self):
        w = weather.get(client=client_for(daily(weather_code=63, precipitation_probability_max=80,
                                                precipitation_sum=12.4, wind_speed_10m_max=38.0)))
        text = weather.spoken(w)
        self.assertIn("take an umbrella", text)
        self.assertIn("around 12 millimetres", text)
        self.assertIn("Winds may reach 38", text)

    def test_name_lookup_prefers_the_requested_country(self):
        w = weather.get({"name": "Hyderabad", "lat": None, "lon": None, "country": "IN"}, client=client_for(daily()))
        self.assertAlmostEqual(w["lat"], 17.38)

    def test_outage_raises_after_retries(self):
        down = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(500)))
        with self.assertRaises(RuntimeError):
            weather.get(client=down)


if __name__ == "__main__":
    unittest.main()
