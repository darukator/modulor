#!/bin/bash
# Crea dist/Modulor-macOS.zip (Modulor.app universale Intel + Apple Silicon, Library, LEGGIMI.txt). Da eseguire su macOS:
#   bash tools/package-macos.sh
set -euo pipefail
cd "$(dirname "$0")/.."
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build:mac
APP="src-tauri/target/universal-apple-darwin/release/bundle/macos/Modulor.app"
[ -d "$APP" ] || { echo "Non trovo $APP"; exit 1; }
rm -rf dist && mkdir -p dist/Modulor/Library/{Tiles,Configurations,Timelines}
ditto "$APP" dist/Modulor/Modulor.app
cp dist-template/LEGGIMI.txt dist/Modulor/LEGGIMI.txt
codesign --verify --deep dist/Modulor/Modulor.app && echo "Firma ad-hoc presente"
( cd dist && ditto -c -k --sequesterRsrc --keepParent Modulor Modulor-macOS.zip )
echo "Pronto: dist/Modulor-macOS.zip"
