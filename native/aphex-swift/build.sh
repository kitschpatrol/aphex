#!/usr/bin/env bash
set -euo pipefail

# Extract version from package.json and generate Swift file
VERSION=$(node -p "require('../../package.json').version")
echo "let PACKAGE_VERSION = \"$VERSION\"" > Sources/Version.swift
swift build --configuration release
cp .build/release/aphex-swift aphex-swift
# The hardened runtime and a secure timestamp are both required for notarization (see notarize.sh)
codesign --force --options runtime --timestamp --sign "Developer ID Application: Eric Mika (86294Z3YEC)" --entitlements aphex-swift.entitlements aphex-swift
codesign -dv --verbose=4 aphex-swift
chmod +x aphex-swift
mkdir -p ../../dist
mv aphex-swift ../../dist
