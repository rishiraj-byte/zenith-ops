#!/usr/bin/env bash
# Adds "Zenith Ops" to the Ubuntu app menu. Run once from inside the ZenithOps folder.
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p ~/.local/share/applications ~/.local/share/icons
cp "$DIR/www/icon.svg" ~/.local/share/icons/zenith-ops.svg
cat > ~/.local/share/applications/zenith-ops.desktop <<DESK
[Desktop Entry]
Type=Application
Name=Zenith Ops
Comment=AR sky, flat map and globe: satellites, aircraft, cyclones, quakes
Exec=python3 "$DIR/pc/zenith_ops.py"
Icon=$HOME/.local/share/icons/zenith-ops.svg
Terminal=false
Categories=Science;Education;
Actions=safe;

[Desktop Action safe]
Name=Open with safe graphics (no GPU)
Exec=python3 "$DIR/pc/zenith_ops.py" --safe-graphics
DESK
chmod +x "$DIR/pc/zenith_ops.py"
update-desktop-database ~/.local/share/applications 2>/dev/null || true
echo "Installed. Search 'Zenith Ops' in your app menu."
