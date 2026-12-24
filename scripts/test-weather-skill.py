"""Run with python scripts/test-weather-skill.py, without contacting weather services."""
import io
import json
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data/examples/skills/weather/scripts"))
import open_meteo
import wttr


class Clock(datetime):
    @classmethod
    def now(cls, tz):
        return datetime(2026, 12, 31, 20, tzinfo=timezone.utc).astimezone(tz)


def invoke(module, args, responses, exit_code=0):
    stdout, stderr = io.StringIO(), io.StringIO()
    target = "open_meteo.urlopen" if module is open_meteo else "urllib.request.urlopen"
    with patch.object(sys, "argv", ["weather", *args]), patch.object(open_meteo, "datetime", Clock), \
            patch(target, side_effect=responses) as fetch, redirect_stdout(stdout), redirect_stderr(stderr):
        code = module.main()
    if code != exit_code:
        raise AssertionError((code, stdout.getvalue(), stderr.getvalue()))
    urls = [call.args[0].full_url for call in fetch.call_args_list]
    if code:
        if stdout.getvalue():
            raise AssertionError("Failed query wrote to stdout")
        return json.loads(stderr.getvalue()), urls
    if module is wttr:
        return stdout.getvalue().strip(), urls
    return json.loads(stdout.getvalue()), urls


def response(data):
    return io.BytesIO(json.dumps(data).encode())


class WeatherTest(unittest.TestCase):
    def test_wttr_airport_and_network_location(self):
        summary = "Munich: ☁️  -1°C (feels like -3°C), ↓6km/h wind, 76% humidity"
        for args, path in [(["--location", "MUC"], "/MUC"), ([], "/")]:
            text, urls = invoke(wttr, args, [io.BytesIO(summary.encode())])
            self.assertEqual(text, summary)
            self.assertEqual(urlsplit(urls[0]).path, path)

    def test_wttr_text_and_json_reports(self):
        for view, report in (("rain", "Tokyo: ☀️  0.0mm"), ("current", "Weather report: Tokyo\nSunny +15(11) °C"),
                             ("forecast", "Weather report: Boston\nSunny +46 °F")):
            with self.subTest(view=view):
                text, _ = invoke(wttr, ["--view", view], [io.BytesIO(report.encode())])
                self.assertEqual(text, report)
        data = {"current_condition": [{"temp_C": "0"}], "weather": [{"date": "2027-01-01"}]}
        text, _ = invoke(wttr, ["--view", "json"], [response(data)])
        self.assertEqual(json.loads(text), data)

    def test_wttr_rejects_error_pages_and_malformed_responses(self):
        for view in wttr.VIEWS:
            with self.subTest(view=view):
                page = "<html><body>Service down. Cached 18°C, 0.0mm.</body></html>"
                result, _ = invoke(wttr, ["--view", view], [io.BytesIO(page.encode())], 1)
                self.assertEqual(result["error_type"], "InvalidResponse")
        for view, body in (("summary", b"Service unavailable"), ("rain", b""), ("current", b"\xff"),
                           ("json", b'{"error":"quota"}'), ("json", b'{"weather":['),
                           ("json", b'{"current_condition":[],"weather":[]}')):
            with self.subTest(view=view, body=body):
                result, _ = invoke(wttr, ["--view", view], [io.BytesIO(body)], 1)
                self.assertEqual(result["error_type"], "InvalidResponse")

    def test_wttr_interrupted_read_is_a_structured_failure(self):
        for error in (IncompleteRead(b"partial", 8), ConnectionResetError()):
            with self.subTest(error=error):
                stream = io.BytesIO()
                with patch.object(stream, "read", side_effect=error):
                    result, _ = invoke(wttr, [], [stream], 1)
                self.assertEqual(result["error_type"], type(error).__name__)

    def test_wttr_rate_limit(self):
        error = HTTPError("https://wttr.in/MUC", 429, "Busy", {}, None)
        result, urls = invoke(wttr, ["--location", "MUC"], [error], 1)
        self.assertEqual(result["status"], 429)
        self.assertEqual(len(urls), 1)

    def test_ambiguous_place_stops_before_forecast(self):
        places = [{"name": "Paris", "country_code": "US", "admin1": region, "population": 1000,
                   "latitude": lat, "longitude": -90} for region, lat in [("Texas", 33), ("Kentucky", 38)]]
        result, urls = invoke(open_meteo, ["--place", "Paris", "--country", "us"],
                              [response({"results": places})], 1)
        self.assertEqual(result["error"], "choose_place")
        self.assertEqual(len(result["candidates"]), 2)
        self.assertEqual(len(urls), 1)
        self.assertEqual(parse_qs(urlsplit(urls[0]).query)["countryCode"], ["US"])

    def test_unrelated_prefix_and_unconfirmed_village_do_not_trigger_a_forecast(self):
        for query, name, province in (("上海市", "上海市场社区", "河南"), ("丽江", "丽江", "湖南")):
            with self.subTest(query=query):
                place = {"name": name, "country_code": "CN", "admin1": province,
                         "feature_code": "PPL", "latitude": 30, "longitude": 112}
                result, urls = invoke(open_meteo, ["--place", query, "--country", "CN", "--now"],
                                      [response({"results": [place]})], 1)
                self.assertEqual(len(urls), 1)
                self.assertEqual(result["error"], "choose_place")
                self.assertIn(province, result["candidates"][0]["name"])

    def test_tomorrow_is_local_and_preserves_zero_and_missing_fields(self):
        hours = [f"2027-01-{day:02}T{hour:02}:00" for day in (1, 2) for hour in range(24)]
        values = {name: [0] * 48 for name in open_meteo.FIELDS["hourly"]}
        values["precipitation_probability"][25] = None
        forecast = {"timezone": "Asia/Shanghai", "utc_offset_seconds": 28800,
                    "hourly_units": {name: "unit" for name in values}, "hourly": {"time": hours, **values}}
        args = ["--coords", "31.23", "121.47", "--start", "tomorrow", "--hourly"]
        result, urls = invoke(open_meteo, args, [response(forecast)])
        self.assertEqual(len(urls), 1)
        self.assertEqual([row["time"] for row in result["hourly"]], hours[24:])
        self.assertEqual(result["hourly"][0]["precipitation_probability"], 0)
        self.assertIsNone(result["hourly"][1]["precipitation_probability"])
        self.assertEqual(result["partial_fields"], ["precipitation_probability"])
        hours.pop()
        error, _ = invoke(open_meteo, args, [response(forecast)], 1)
        self.assertEqual(error["error"], "response")

    def test_invalid_query_never_uses_network(self):
        for options in (["--days", "17"], ["--start", "tomorrow", "--days", "16"],
                        ["--now", "--hourly"], ["--start", "2027-02-30"], ["--country", "CN"]):
            with self.subTest(options=options):
                error, urls = invoke(open_meteo, ["--coords", "31.23", "121.47", *options], [], 1)
                self.assertEqual(error["error"], "arguments")
                self.assertEqual(urls, [])


if __name__ == "__main__":
    unittest.main()
