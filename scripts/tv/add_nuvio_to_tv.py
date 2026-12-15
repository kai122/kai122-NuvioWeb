#!/usr/bin/env python3
"""Add Nuvio to a Hisense VIDAA TV as its own app on the home screen.

The app is the same Nuvio as on the iPad, opened by the TV's app runtime:
full screen, no browser, and the remote's arrows, OK and Back go to Nuvio.
Updates to the site reach the TV app by themselves.

This uses Sidee (MIT, https://github.com/Empi9245/Sidee) to talk to the TV
the way Hisense's own phone remote app does. If Sidee isn't next to this file,
the script downloads a fixed version of it from GitHub on first run.

Run it on anything with Python on the same Wi-Fi as the TV, including an
iPad with the free a-Shell app:

    pip install "paho-mqtt<3"
    python3 add_nuvio_to_tv.py

The first run asks for the 4-digit code the TV shows. Running it again is
safe: the TV keeps one Nuvio app.
"""
from __future__ import annotations

import io
import os
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

# A fixed Sidee version, so a later change there can't change what runs here.
SIDEE_COMMIT = "f7472ad12d14d8fbd6332905db659d24d19bce54"
SIDEE_ZIP = f"https://codeload.github.com/Empi9245/Sidee/zip/{SIDEE_COMMIT}"
SIDEE_DIR = HERE / f"Sidee-{SIDEE_COMMIT}"


def use_local_folders() -> None:
    """Keep Sidee's pairing and temporary files next to this script.

    On an iPad (a-Shell) only the Documents folder can be written, so the
    default ~/.sidee and the system temp folder can fail."""
    state = HERE / ".sidee"
    temp = HERE / ".sidee-tmp"
    for folder in (state, temp):
        folder.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("SIDEE_STATE_DIR", str(state))
    os.environ["TMPDIR"] = str(temp)
    tempfile.tempdir = str(temp)

APP_ID = "nuviokai"
NAME = "Nuvio"
URL = "https://kai122.github.io/kai122-NuvioWeb/app/tv/"
ICON = "https://kai122.github.io/kai122-NuvioWeb/assets/pwa/icon-512.png"


def fetch_sidee() -> None:
    """Download Sidee next to this file once, and make it importable."""
    if not (SIDEE_DIR / "core" / "client.py").is_file():
        print("Downloading Sidee, the part that talks to the TV (once only)...")
        with urllib.request.urlopen(SIDEE_ZIP, timeout=60) as response:
            zipfile.ZipFile(io.BytesIO(response.read())).extractall(HERE)
    sys.path.insert(0, str(SIDEE_DIR))


def main() -> int:
    try:
        import paho.mqtt.client  # noqa: F401
    except ImportError:
        print('First run this, then run this file again:  pip install "paho-mqtt<3"')
        return 2
    use_local_folders()
    if not (HERE / "core" / "client.py").is_file():
        fetch_sidee()
    from core import client

    session = None
    try:
        session = client.Session.load()
        print(f"Using the TV this computer is already paired with ({session.host}).")
    except Exception:  # no saved pairing yet
        session = None

    if session is None:
        print("Looking for your Hisense TV on this Wi-Fi...")
        try:
            found = client.discover()
        except OSError:  # some devices (like an iPad) can't search the Wi-Fi
            found = []
        tvs = [t for t in found if t.is_vidaa] or found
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
