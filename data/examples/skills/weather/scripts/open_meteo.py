#!/usr/bin/env python3
"""Look up one place and query Open-Meteo in its local time. Python 3.9+."""
import argparse
import concurrent.futures
import http.client
import json
import math
import socket
import sys
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


SEARCH = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST = "https://api.open-meteo.com/v1/forecast"
FIELDS = {
    "current": ("temperature_2m", "apparent_temperature", "relative_humidity_2m",
                "precipitation", "wind_speed_10m", "wind_direction_10m", "weather_code"),
    "hourly": ("temperature_2m", "apparent_temperature", "precipitation_probability",
               "precipitation", "wind_speed_10m", "weather_code"),
    "daily": ("temperature_2m_min", "temperature_2m_max", "apparent_temperature_min",
              "apparent_temperature_max", "precipitation_probability_max",
              "precipitation_sum", "wind_speed_10m_max", "weather_code"),
}
WEATHER = {
    0: "晴", 1: "大部晴朗", 2: "局部多云", 3: "阴", 45: "雾", 48: "雾凇",
    51: "微弱毛毛雨", 53: "中等毛毛雨", 55: "浓密毛毛雨",
    56: "轻微冻毛毛雨", 57: "较强冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "轻微冻雨", 67: "较强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "米雪",
    80: "小阵雨", 81: "中等阵雨", 82: "强阵雨", 85: "小阵雪", 86: "强阵雪",
    95: "雷暴", 96: "雷暴伴小冰雹", 99: "雷暴伴大冰雹",
}


class Problem(Exception):
    def __init__(self, kind, message, **details):
        super().__init__(message)
        self.payload = {"error": kind, "message": message, **details}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Problem("arguments", message)


def arguments():
    p = Parser(description="查询地点当地的天气。默认查询今天的逐日预报。", allow_abbrev=False)
    where = p.add_mutually_exclusive_group(required=True)
    where.add_argument("--place", help="地名，可用英文逗号附加省、州或国家")
    where.add_argument("--coords", type=float, nargs=2, metavar=("LAT", "LON"))
    p.add_argument("--country", help="限定地名的两位国家代码，如 CN")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--now", action="store_true", help="当前天气")
    mode.add_argument("--hourly", action="store_true", help="所选日期的逐小时预报")
    p.add_argument("--start", help="today、tomorrow 或 YYYY-MM-DD")
    p.add_argument("--days", type=int, help="逐日预报天数，默认 1，含今天最多 16 天")
    p.add_argument("--timeout", type=int, default=20, help="总等待秒数，默认 20")
    a = p.parse_args()
    if a.coords and not valid_coords(*a.coords):
        p.error("纬度须在 -90 至 90 之间，经度须在 -180 至 180 之间。")
    if a.country is not None:
        if not a.place or not (len(a.country) == 2 and a.country.isascii() and a.country.isalpha()):
            p.error("--country 须与 --place 同用，并提供两位国家代码。")
        a.country = a.country.upper()
    if not 1 <= a.timeout <= 300:
        p.error("--timeout 须为 1 到 300 之间的整数。")
    if (a.now and a.start is not None) or ((a.now or a.hourly) and a.days is not None):
        p.error("--now 不接受日期，--days 仅用于逐日预报。")
    a.days = 1 if a.days is None else a.days
    if not 1 <= a.days <= (15 if a.start == "tomorrow" else 16):
        p.error("预报范围限当地今天起的 16 天内。")
    if a.start not in (None, "today", "tomorrow"):
        try:
            start = date.fromisoformat(a.start)
            if start.isoformat() != a.start:
                raise ValueError
        except ValueError:
            p.error("--start 须为 today、tomorrow 或有效的 YYYY-MM-DD 日期。")
        # Until the API resolves the timezone, allow one day either side of UTC.
        utc_day = datetime.now(timezone.utc).date()
        if not -1 <= (start - utc_day).days <= 17 - a.days:
            p.error("预报日期超出当地今天起的 16 天范围。")
        a.start = start
    return a


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def valid_coords(lat, lon):
    return number(lat) and number(lon) and -90 <= lat <= 90 and -180 <= lon <= 180


def request(url, params, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    req = Request(url + "?" + urlencode(params, safe=","), headers={"User-Agent": "OpenMeteoWeatherSkill/1"})
    try:
        with urlopen(req, timeout=remaining) as response:
            data = json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        with exc:
            try:
                detail = json.loads(exc.read().decode("utf-8")).get("reason")
            except (ValueError, AttributeError, OSError, http.client.HTTPException):
                detail = None
        hint = "请求过于频繁，请稍后重试。" if exc.code == 429 else detail or exc.reason
        raise Problem("http", f"Open-Meteo HTTP {exc.code}，{hint}") from exc
    except URLError as exc:
        if isinstance(exc.reason, (TimeoutError, socket.timeout)):
            raise TimeoutError from exc
        raise Problem("network", f"无法访问 {req.host}，{exc.reason}") from exc
    except ValueError as exc:
        raise Problem("response", "服务返回的内容并非有效的 UTF-8 JSON。") from exc
    if not isinstance(data, dict) or data.get("error"):
        raise Problem("response", "服务未返回有效的数据对象。")
    return data


def normalized(text):
    return "".join(ch for ch in unicodedata.normalize("NFKD", text.casefold())
                   if not unicodedata.combining(ch)).strip()


def place_info(row):
    names = [row[k] for k in ("name", "admin3", "admin2", "admin1", "country") if row.get(k)]
    return {"name": ", ".join(dict.fromkeys(names)),
            "latitude": row["latitude"], "longitude": row["longitude"]}


def resolve(a, deadline):
    if a.coords:
        return {"latitude": a.coords[0], "longitude": a.coords[1]}
    parts = [s.strip() for s in a.place.replace("，", ",").split(",")]
    if len(parts) > 2 or not all(parts):
        raise Problem("arguments", "请用“地名”或“地名, 省或州”查询，国家可另用 --country 限定。")
    params = {"name": ", ".join(parts), "count": 10,
              "language": "zh" if any("\u4e00" <= c <= "\u9fff" for c in a.place) else "en"}
    if a.country:
        params["countryCode"] = a.country
    rows = request(SEARCH, params, deadline).get("results", [])
    if not isinstance(rows, list):
        raise Problem("response", "地点查询结果格式无效。")
    matches = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("name"), str) or not row["name"]:
            raise Problem("response", "地点数据缺少名称。")
        if not valid_coords(row.get("latitude"), row.get("longitude")):
            raise Problem("response", "地点数据缺少有效坐标。")
        if not a.country or row.get("country_code") == a.country:
            matches.setdefault((row["latitude"], row["longitude"]), row)
    retry_hint = "若目标城市明确但未命中，可保留地区限制，换用全称、简称或英文名重查一次。"
    if not matches:
        raise Problem("not_found", "没有找到该地点。" + retry_hint)

    # The search API also returns prefix hits. Never silently select one.
    name = normalized(parts[0])
    exact = [r for r in matches.values() if normalized(r["name"]) == name]
    # A city can share its name with minor localities. An isolated settlement
    # with no population data is weak evidence even if the spelling matches.
    cities = [r for r in exact if r.get("feature_code") in ("PPLC", "PPLA", "PPLA2")]
    if len(exact) == 1:
        match = exact[0]
        if match.get("population") or match.get("feature_code") in ("PPLA3", "PPLA4"):
            return place_info(match)
    if len(cities) == 1 and all(r is cities[0] or not r.get("population") for r in exact):
        return place_info(cities[0])
    choices = [dict(place_info(r), feature_code=r.get("feature_code"))
               for r in (exact or list(matches.values()))]
    raise Problem("choose_place", "请核对候选地名及行政区。" + retry_hint, candidates=choices)


def forecast(a, deadline):
    place = resolve(a, deadline)
    mode = "current" if a.now else "hourly" if a.hourly else "daily"
    fields = FIELDS[mode]
    params = {"latitude": place["latitude"], "longitude": place["longitude"],
              "timezone": "auto", mode: ",".join(fields)}
    skip = int(a.start == "tomorrow")
    if isinstance(a.start, date):
        params["start_date"] = a.start.isoformat()
        params["end_date"] = (a.start + timedelta(days=a.days - 1)).isoformat()
    elif not a.now:
        params["forecast_days"] = a.days + skip
    data = request(FORECAST, params, deadline)
    zone = data.get("timezone")
    offset = data.get("utc_offset_seconds")
    if not isinstance(zone, str) or not zone or not number(offset) or abs(offset) >= 86400:
        raise Problem("response", "天气数据缺少有效时区。")
    local_day = (datetime.now(timezone.utc) + timedelta(seconds=offset)).date()
    start = a.start if isinstance(a.start, date) else local_day + timedelta(days=skip)
    if not 0 <= (start - local_day).days <= 16 - a.days:
        raise Problem("arguments", f"预报范围为当地 {local_day} 起的 16 天。")

    return format_weather(data, place, mode, a.days, start, skip)


def format_weather(data, place, mode, days, start, skip):
    fields = FIELDS[mode]
    current = mode == "current"
    per_day = 24 if mode == "hourly" else 1
    block = data.get(mode)
    units = data.get(mode + "_units")
    if not isinstance(block, dict) or not isinstance(units, dict):
        raise Problem("response", f"返回结果缺少 {mode} 数据或单位。")
    output = {"location": place, "timezone": data["timezone"], "source": "https://open-meteo.com/",
              "license": "https://creativecommons.org/licenses/by/4.0/", "units": {}}
    length = (days + skip) * per_day
    times = [block.get("time")] if current else block.get("time")
    if not isinstance(times, list) or len(times) != length:
        raise Problem("response", "返回时间序列不完整。")
    if current:
        if not isinstance(times[0], str) or "T" not in times[0]:
            raise Problem("response", "当前天气缺少有效时间。")
        try:
            stamp = datetime.fromisoformat(times[0])
        except ValueError as exc:
            raise Problem("response", "当前天气时间无效。") from exc
        if stamp.date() != start:
            raise Problem("response", "当前天气的日期与查询地今天不符。")
    else:
        # ISO timestamps and daily boundaries use the API's fixed UTC offset.
        first_day = start - timedelta(days=skip)
        expected = ([f"{first_day + timedelta(days=i // 24)}T{i % 24:02}:00" for i in range(length)]
                    if mode == "hourly" else [str(first_day + timedelta(days=i)) for i in range(length)])
        if times != expected:
            raise Problem("response", "返回的预报日期或时段与请求不符，请重新查询。")
    rows = [{"time": stamp} for stamp in times]
    for key in fields:
        values = [block.get(key)] if current else block.get(key)
        if key not in block or not isinstance(values, list) or len(values) != length:
            raise Problem("response", f"天气字段 {key} 缺失或长度与时间不符。")
        if not isinstance(units.get(key), str) or not units[key]:
            raise Problem("response", f"天气字段 {key} 缺少单位。")
        output["units"][key] = units[key]
        for row, value in zip(rows, values):
            if value is not None and not number(value):
                raise Problem("response", f"天气字段 {key} 的值无效。")
            row[key] = value
            if key == "weather_code":
                row["weather"] = WEATHER.get(value, "未知") if value is not None else None
    rows = rows[skip * per_day:]
    if any(all(row[k] is None for k in fields) for row in rows):
        raise Problem("response", "所选时段缺少天气数据。")
    missing = [k for k in fields if any(row[k] is None for row in rows)]
    if missing:
        output["partial_fields"] = missing
    if current:
        interval = block.get("interval")
        if not number(interval) or interval <= 0:
            raise Problem("response", "缺少当前降水量的统计时长。")
        output["interval_seconds"] = interval
    output[mode] = rows[0] if current else rows
    return output


def run(a):
    # A socket timeout alone does not bound DNS resolution or a slow stream.
    deadline = time.monotonic() + a.timeout
    result = concurrent.futures.Future()

    def fetch():
        try:
            result.set_result(forecast(a, deadline))
        except Exception as exc:
            result.set_exception(exc)

    threading.Thread(target=fetch, daemon=True).start()
    return result.result(timeout=max(0, deadline - time.monotonic()))


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    try:
        result = run(arguments())
    except Problem as exc:
        error = exc.payload
    except (TimeoutError, socket.timeout, concurrent.futures.TimeoutError):
        error = {"error": "timeout", "message": "查询超时，请稍后重试或调整 --timeout。"}
    except (OSError, http.client.HTTPException) as exc:
        error = {"error": "network", "message": f"连接失败或传输中断，{exc}"}
    except (ValueError, TypeError, OverflowError, RecursionError):
        error = {"error": "response", "message": "服务返回的数据格式异常。"}
    else:
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return 0
    print(json.dumps(error, ensure_ascii=False), file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
