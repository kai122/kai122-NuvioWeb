# Add Nuvio to the TV as its own app

This puts Nuvio in **My Apps** on a Hisense VIDAA TV. It then opens full
screen like any other TV app, and the remote's arrows, OK and Back all work.
It's a one-time step, and Nuvio updates itself after that.

Hisense doesn't let a web link add apps, so something on the same Wi-Fi as
the TV has to send the request once. An iPad works.

## From an iPad (no computer)

1. Install **a-Shell** (free) from the App Store and open it.
2. Paste these three lines and press Return:

   ```
   pip install "paho-mqtt<3"
   curl -L -o tv.py https://raw.githubusercontent.com/kai122/kai122-NuvioWeb/main/scripts/tv/add_nuvio_to_tv.py
   python3 tv.py
   ```

3. If iPadOS asks to let a-Shell find devices on your network, tap **Allow**.
4. If it asks for the TV's IP address, find it on the TV under
   Settings > Network (Network Information) and type it in.
5. Type the 4-digit code the TV shows. Nuvio appears at the end of My Apps.

## From a Windows PC or Mac

Install Python 3, download `add_nuvio_to_tv.py`, then run
`pip install "paho-mqtt<3"` and `python3 add_nuvio_to_tv.py`
(`py` instead of `python3` on Windows). The rest is the same.

Running it again is safe: the TV keeps one Nuvio app.

The script uses [Sidee](https://github.com/Empi9245/Sidee) (MIT), downloading
a fixed version of it on the first run.
