# Nuvio as its own app on a Hisense VIDAA TV

`add_nuvio_to_tv.py` puts Nuvio on the TV's home screen (end of My Apps). The
app opens https://kai122.github.io/kai122-NuvioWeb/app/tv/ in the TV's app
runtime: full screen, no browser, and the remote's arrows, OK and Back go to
Nuvio. Site updates reach it by themselves.

It talks to the TV through Sidee (MIT): https://github.com/Empi9245/Sidee

1. On a computer on the same Wi-Fi as the TV, install Python 3 if it isn't there.
2. Download Sidee's code (Code > Download ZIP on its GitHub page) and unzip it.
3. Copy `add_nuvio_to_tv.py` into the unzipped Sidee folder (next to `sidee.py`).
4. In a terminal in that folder: `pip install -r requirements.txt`, then
   `python3 add_nuvio_to_tv.py` (Mac) or `py add_nuvio_to_tv.py` (Windows).
5. Type the 4-digit code the TV shows. Nuvio then appears at the end of My Apps.
