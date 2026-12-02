#!/usr/bin/env bash
set -euo pipefail

# Extract version from package.json and generate Swift file
VERSION=$(node -p "require('../../package.json').version")
echo "let PACKAGE_VERSION = \"$VERSION\"" > Sources/Version.swift
swift build --configuration release
cp .build/release/aphex-swift aphex-swift
# The hardened runtime and a secure timestamp are both required for notarization (see notarize.sh)
# Set APHEX_CODESIGN_IDENTITY=- to sign ad hoc on machines without the Developer ID certificate.
# An ad hoc signed binary runs locally, but can't be notarized or released.
CODESIGN_IDENTITY="${APHEX_CODESIGN_IDENTITY:-Developer ID Application: Eric Mika (86294Z3YEC)}"
if [[ $CODESIGN_IDENTITY == "-" ]]; then
	codesign --force --options runtime --sign - --entitlements aphex-swift.entitlements aphex-swift
else
	codesign --force --options runtime --timestamp --sign "$CODESIGN_IDENTITY" --entitlements aphex-swift.entitlements aphex-swift
fi
codesign -dv --verbose=4 aphex-swift
chmod +x aphex-swift
mkdir -p ../../dist
mv aphex-swift ../../dist
