---
name: weather
description: "Check current weather, hourly conditions on a specific date, or daily forecasts for up to 16 days. Use for temperature, wind, humidity, precipitation and timing outdoor activities. Excludes historical observations, official warnings, air quality, and aviation or marine reports."
compatibility: "Requires Python 3.9+ with the standard library and network access to wttr.in or Open-Meteo. No API key required."
---

# Weather

Run the examples from the skill directory or use absolute script paths. Summarize stdout in the user's language and show raw JSON only on request.

## Choose a location

- For “here”, “near me” or “当前位置”, run `python scripts/wttr.py` directly without `--location`. No city name or separate IP lookup is needed. Name the inferred place and flag it as approximate because a VPN or proxy can change the network exit location.
- For a named destination, use the place or coordinates in the request or conversation. Never replace an unresolved destination with the network location.
- If neither a destination nor a request for local weather is clear, ask which city to check.

## Quick conditions, airports and current area

Use [wttr.in](scripts/wttr.py) for a quick summary, a three-letter airport code, or “here”. Allow 45 seconds.

```sh
python scripts/wttr.py --location MUC
python scripts/wttr.py --location Tokyo --view rain
python scripts/wttr.py --view today
```

If network location fails or the user says it is wrong, ask for their city. Confirm an inferred city before using it for a longer forecast with Open-Meteo.

The default `--view summary` gives current conditions. Other views include `current`, `rain`, `today`, `tomorrow`, `day-after`, `forecast` (three days), and `json`. Some views include earlier days. Check dates and answer only for the requested period.

## Detailed conditions and forecasts

Use [Open-Meteo](scripts/open_meteo.py) for coordinates, precise fields, hourly forecasts or daily ranges. Its [free API](https://open-meteo.com/en/terms) is for non-commercial use only. Allow 30 seconds for the default 20-second request budget, adjustable with `--timeout SECONDS`.

```sh
python scripts/open_meteo.py --place 北京 --country CN --now
python scripts/open_meteo.py --place "Paris, Texas" --country US --start tomorrow --hourly
python scripts/open_meteo.py --coords 31.23 121.47 --days 7
```

- Pass a city with an optional province, state or country after a comma. Use `--country` for a known two-letter country code, or use `--coords LAT LON` alone for the location.
- Check the returned place and administrative region, even for a single result. A matching name may belong to a village or island elsewhere.
- When the intended city is clear, retry **once** if the result is wrong, the `choose_place` candidates omit the city, or the search returns `not_found`. Try a full name, short name or English spelling. Keep the known country, region and forecast options. For example, try 上海市 → 上海 or 丽江 → 丽江市 with `--country CN`, and 东京 → Tokyo with `--country JP`.
- If `choose_place` includes the intended location, use its coordinates only when the request or conversation uniquely identifies it. If the location is still unclear, ask for the region or coordinates. Never choose by rank or substitute a nearby city.
- Use `--now` alone for current conditions. For forecasts, `--start` accepts `today` (default), `tomorrow` or `YYYY-MM-DD`. Use `--hourly` for one day's time slots or `--days N` for daily summaries (default 1). The entire range must fit within 16 days including local today.
- Use the returned timezone and units. The API uses a fixed offset for the response, so avoid precise clock conversions across a daylight saving change. Current values are model estimates. Current precipitation covers the previous `interval_seconds`. Hourly precipitation and its probability refer to the preceding hour. Daily probability is the hourly maximum and daily weather represents the strongest event.
- Preserve zero values. Report unavailable fields marked by `null` in the requested period. Credit results with “Weather data by [Open-Meteo](https://open-meteo.com/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)”, translated into the user's language.

## Failures and retries

Read errors from stderr. For an outage, timeout, interrupted transfer, invalid response or rate limit, try the other provider once only if it covers the same confirmed location, time range and requested detail and the user did not require a particular provider. Never substitute a daily summary for hourly data. Reuse results within the same request and report any remaining gaps.
