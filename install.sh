#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="$(python3 -c "import json, sys; print(json.load(open(sys.argv[1]))['uuid'])" "$SCRIPT_DIR/metadata.json")"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"
BUNDLE="$SCRIPT_DIR/${UUID}.shell-extension.zip"

pack_extension() {
    rm -f "$BUNDLE"
    (
        cd "$SCRIPT_DIR"
        zip -rq "$BUNDLE" \
            metadata.json \
            extension.js \
            podCanvas.js \
            dynamicIsland.js \
            liquidGlass.js \
            aap_helper.py \
            stylesheet.css \
            LICENSE \
            assets/case.png \
            assets/pod_left.png \
            assets/pod_right.png
    )
    echo "Packed: $BUNDLE"
}

install_extension() {
    pack_extension
    gnome-extensions install --force "$BUNDLE"
    chmod +x "$EXT_DIR/aap_helper.py" 2>/dev/null || true
    gnome-extensions enable "$UUID" 2>/dev/null || true
    rm -f "$BUNDLE"
    echo "Installed $UUID -> $EXT_DIR"
    echo "On Wayland, log out and log back in if this is a fresh install."
}

uninstall_extension() {
    gnome-extensions disable "$UUID" 2>/dev/null || true
    gnome-extensions uninstall "$UUID" 2>/dev/null || rm -rf "$EXT_DIR"
    echo "Uninstalled $UUID"
}

case "${1:-install}" in
    install)   install_extension ;;
    pack)      pack_extension ;;
    uninstall) uninstall_extension ;;
    *)
        echo "Usage: $0 [install|pack|uninstall]"
        exit 1
        ;;
esac
