#!/usr/bin/env bash
# Builds dist/zenith-ops_<version>_all.deb — Zenith Ops as an installable Ubuntu/Debian app:
#   /opt/zenith-ops (launcher + www), /usr/bin/zenith-ops, app-grid entry and icon.
# Install:   sudo apt install ./dist/zenith-ops_5.0_all.deb     Remove:  sudo apt remove zenith-ops
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
VER="$(sed -n "s/^VERSION = '\(.*\)'/\1/p" "$DIR/pc/zenith_ops.py")"
OUT="$DIR/dist"; R="$(mktemp -d)/zenith-ops_${VER}_all"
mkdir -p "$R/DEBIAN" "$R/opt/zenith-ops/pc" "$R/usr/bin" "$R/usr/share/applications" "$R/usr/share/icons/hicolor/scalable/apps" "$R/usr/share/doc/zenith-ops" "$OUT"
cp "$DIR/pc/zenith_ops.py" "$R/opt/zenith-ops/pc/"
[ ! -f "$DIR/pc/zops_addon.py" ] || cp "$DIR/pc/zops_addon.py" "$R/opt/zenith-ops/pc/"  # optional add-on
(cd "$DIR" && tar --exclude='app.js.map' -cf - www) | tar -xf - -C "$R/opt/zenith-ops/"
cp "$DIR/www/icon.svg" "$R/usr/share/icons/hicolor/scalable/apps/zenith-ops.svg"
cp "$DIR"/licenses/* "$R/usr/share/doc/zenith-ops/"
cat > "$R/usr/bin/zenith-ops" <<'SH'
#!/bin/sh
# Zenith Ops desktop app: starts the local launcher (serves /opt/zenith-ops/www on 127.0.0.1) and opens the app window.
exec python3 /opt/zenith-ops/pc/zenith_ops.py "$@"
SH
cat > "$R/usr/share/applications/zenith-ops.desktop" <<'DESK'
[Desktop Entry]
Type=Application
Version=1.5
Name=Zenith Ops
GenericName=Live sky, air, weather and events console
Comment=AR sky, flat map, globe and City 3D: aircraft, satellites, cyclones, weather, quakes and live events
Exec=zenith-ops
Icon=zenith-ops
Terminal=false
Categories=Science;Education;Geography;
Keywords=satellite;aircraft;flight;cyclone;weather;AR;sky;map;globe;GodsEye;Akvan;
Actions=safe;

[Desktop Action safe]
Name=Open with safe graphics (no GPU)
Exec=zenith-ops --safe-graphics
DESK
cat > "$R/usr/share/doc/zenith-ops/README" <<DOC
Zenith Ops ${VER} for Ubuntu (Zenith AR + Akvan cyclone tracker + GodsEye).
Open it from the app grid ("Zenith Ops") or run: zenith-ops
It serves the app on http://127.0.0.1:8890 (next free port if busy) and opens a Chrome/Chromium/Edge/Brave app
window, or your default browser. The small local server keeps running in the background after you close the
window, so the next launch is instant; it stops when you log out.
Data sources and licences: /opt/zenith-ops/www/NOTICE.html. Uninstall: sudo apt remove zenith-ops
DOC
SIZE=$(du -sk "$R/opt" "$R/usr" | awk '{s+=$1} END {print s}')
cat > "$R/DEBIAN/control" <<CTL
Package: zenith-ops
Version: ${VER}
Section: science
Priority: optional
Architecture: all
Depends: python3 (>= 3.8)
Suggests: google-chrome-stable | chromium | microsoft-edge-stable
Installed-Size: ${SIZE}
Maintainer: Rj <rj@batcomputer.local>
Description: AR sky, maps, globe and City 3D for aircraft, satellites, weather and events
 Zenith Ops merges Zenith AR, the Akvan cyclone tracker and GodsEye: live aircraft
 (with a worldwide snapshot), satellites, cyclones, earthquakes, wind, pressure,
 clouds, rain, live news events ranked by severity, novae and supernovae, and a
 3-D city view, in linked AR, flat-map, globe and city views.
CTL
find "$R" -type d -exec chmod 755 {} +; find "$R" -type f -exec chmod 644 {} +
chmod 755 "$R/usr/bin/zenith-ops" "$R/opt/zenith-ops/pc/zenith_ops.py"
dpkg-deb --root-owner-group -Zxz --build "$R" "$OUT/zenith-ops_${VER}_all.deb" >/dev/null
rm -rf "$(dirname "$R")"
echo "Done: dist/zenith-ops_${VER}_all.deb   (install: sudo apt install ./dist/zenith-ops_${VER}_all.deb)"
