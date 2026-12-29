#!/bin/bash
# Crea dist/Modulor-macOS.zip (Modulor.app universale Intel + Apple Silicon, Library, info.txt). Da eseguire su macOS:
#   bash tools/package-macos.sh
set -euo pipefail
cd "$(dirname "$0")/.."
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build:mac
APP="src-tauri/target/universal-apple-darwin/release/bundle/macos/Modulor.app"
[ -d "$APP" ] || { echo "Non trovo $APP"; exit 1; }
rm -rf dist && mkdir -p dist/Modulor/Library/{Tiles,Configurations,Timelines,Frames}
ditto "$APP" dist/Modulor/Modulor.app
cp dist-template/macos/info.txt dist/Modulor/info.txt
codesign --verify --deep dist/Modulor/Modulor.app && echo "Firma ad-hoc presente"
# senza --keepParent: Library, app e info.txt stanno direttamente nello zip
ditto -c -k --norsrc --noextattr dist/Modulor dist/Modulor-macOS.zip
echo "Pronto: dist/Modulor-macOS.zip"
