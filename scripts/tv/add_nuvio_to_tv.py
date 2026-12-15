#!/usr/bin/env python3
"""Add Nuvio to a Hisense VIDAA TV as its own app on the home screen.

The app is the same Nuvio as on the iPad, opened by the TV's app runtime:
full screen, no browser, and the remote's arrows, OK and Back go to Nuvio.
Updates to the site reach the TV app by themselves.

This uses Sidee (MIT, https://github.com/Empi9245/Sidee) to talk to the TV
the way Hisense's own phone remote app does. Run it from inside a copy of
Sidee, on a computer on the same Wi-Fi as the TV:

    python3 add_nuvio_to_tv.py            (Mac)
    py add_nuvio_to_tv.py                 (Windows)

The first run asks for the 4-digit code the TV shows. Running it again is
safe: the TV keeps one Nuvio app.
"""
from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

APP_ID = "nuviokai"
NAME = "Nuvio"
URL = "https://kai122.github.io/kai122-NuvioWeb/app/tv/"
ICON = "https://kai122.github.io/kai122-NuvioWeb/assets/pwa/icon-512.png"


def main() -> int:
    try:
        from core import client
    except ImportError:
        print("Put this file in the Sidee folder (the one with sidee.py) and run it there.")
        print("Sidee also needs: pip install -r requirements.txt")
        return 2

    session = None
    try:
        session = client.Session.load()
        print(f"Using the TV this computer is already paired with ({session.host}).")
    except Exception:  # no saved pairing yet
        session = None

    if session is None:
        print("Looking for your Hisense TV on this Wi-Fi...")
        tvs = [t for t in client.discover() if t.is_vidaa] or client.discover()
        if not tvs:
            host = input("No TV found. Type the TV's IP address "
                         "(Settings > Network on the TV): ").strip()
        elif len(tvs) == 1:
            host = tvs[0].host
            print(f"Found {tvs[0].friendly_name} at {host}.")
        else:
            for i, t in enumerate(tvs, 1):
                print(f"  {i}. {t.friendly_name} ({t.host})")
            host = tvs[int(input("Which TV? Type its number: ")) - 1].host
        session = client.pair(host, lambda: input("Type the 4-digit code shown on the TV: "))
        print("Paired.")

    for tile in client.list_tiles(session):
        if APP_ID in client.tile_ids(tile):
            print("Nuvio is already on the TV. Find it at the end of My Apps.")
            return 0

    print("Adding Nuvio to the TV (this takes about 20 seconds)...")
    apps = client.add_tile(session, APP_ID, NAME, URL, ICON)
    if any(client.tile_confirms_install(a, APP_ID, URL) for a in apps):
        print("Done. Nuvio is at the end of My Apps on the TV.")
        return 0
    print("The TV didn't confirm it. Check My Apps; if Nuvio isn't there, "
          "restart the TV and run this again.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
