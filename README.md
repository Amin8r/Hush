# Hush

A lightweight, zero-root GNOME Shell extension (GNOME 46–51, Wayland) for **Apple AirPods Pro 2**, featuring a GPU-accelerated Apple Liquid Glass interface, mode-reactive ear-tip acoustic waves, full macOS AirPods settings, and a resizable **Dynamic Island** overlay.

## Features

* **Listening Mode Control:** Switch between **Off**, **Active Noise Cancellation**, **Transparency**, and **Adaptive Audio** (with a live Adaptive Noise Filter slider) over Bluetooth L2CAP (`PSM 0x1001`).
* **GPU Liquid Glass UI:** Single-pass squircle refraction shader (`Clutter.ShaderEffect`) over blurred desktop wallpaper (`Shell.BlurEffect`), gliding-lens segmented controls, and elongated liquid-droplet switches.
* **Animated Hardware Stage:** Shows the charging case when buds are docked and scales up out-of-case AirPods with mode-specific acoustic wave animations.
* **Dynamic Island Overlay:** Top-center spring-animated pill that displays over fullscreen media, pins while the charging case lid is open, renders color-coded circular L/R battery gauges, casts a mode-colored glow over its dark backdrop, and supports custom sizing (`75%–145%`).
* **Full macOS AirPods Settings:** Configure the Press-and-Hold stem mode cycle, Left/Right stem actions, Conversation Awareness, Personalized Volume, Loud Sound Reduction, Automatic Ear Detection, Microphone selection, One-Bud ANC, Tone Volume, and touch speeds.
* **Minimal Tray Icon:** Icon-only top bar indicator switching automatically between Case and Headphone glyphs.

## Requirements

* GNOME Shell **46 – 51** (Wayland or X11)
* Python 3 (standard library only — no third-party pip packages)
* Paired AirPods Pro 2 connected via BlueZ (`bluetoothctl` / GNOME Settings)
* Optional: `fonts-inter` or Apple SF Pro fonts for closest macOS typography

## Installation

### Option 1: From GitHub Releases (Recommended)

1. Download `hush@linux.shell-extension.zip` from the [Releases](https://github.com/Amin8r/hush/releases) page.
2. Install and enable:
```bash
gnome-extensions install --force hush@linux.shell-extension.zip
gnome-extensions enable hush@linux
```
3. On Wayland, log out and log back in for GNOME Shell to load the extension.

### Option 2: From Source

```bash
git clone https://github.com/Amin8r/hush.git
cd hush
./install.sh
```

To uninstall:

```bash
./install.sh uninstall
```

## Optional: Loud Sound Reduction

All standard listening controls, battery telemetry, ear detection, and stem cycle settings work with zero root privileges. On newer AirPods Pro 2 firmware, **Loud Sound Reduction** requires BlueZ to advertise an Apple Vendor ID in `/etc/bluetooth/main.conf`:

```ini
[General]
DeviceID = bluetooth:004C:0000:0000
```

Then restart Bluetooth (`sudo systemctl restart bluetooth`).

## License

Released under the [GNU General Public License v3.0](LICENSE).
