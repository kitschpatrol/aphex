#!/usr/bin/env bash
set -euo pipefail

# Notarizes the signed binary produced by build.sh.
#
# Credentials come from the "notarytool" Keychain profile. One-time setup:
#   xcrun notarytool store-credentials notarytool --apple-id <apple-id-email> --team-id 86294Z3YEC
#
# A notarization ticket can't be stapled to a bare Mach-O binary, so the binary
# is left unmodified and Gatekeeper looks its ticket up online.

KEYCHAIN_PROFILE="notarytool"

cd "$(dirname "${BASH_SOURCE[0]}")"

BINARY="../../dist/aphex-swift"
ARCHIVE=".build/aphex-swift-notarization.zip"

if [[ ! -f $BINARY ]]; then
	echo "Nothing to notarize at $BINARY. Run 'pnpm build' first." >&2
	exit 1
fi

ditto -c -k "$BINARY" "$ARCHIVE"

echo "Submitting $BINARY for notarization..."
if ! RESULT=$(xcrun notarytool submit "$ARCHIVE" --keychain-profile "$KEYCHAIN_PROFILE" --wait --output-format json); then
	echo "Notarization submission failed. If the \"$KEYCHAIN_PROFILE\" Keychain profile is missing, create it with:" >&2
	echo "  xcrun notarytool store-credentials $KEYCHAIN_PROFILE --apple-id <apple-id-email> --team-id 86294Z3YEC" >&2
	exit 1
fi
rm -f "$ARCHIVE"

# The submit command exits successfully even when the notary service rejects the binary
SUBMISSION_ID=$(node -p "JSON.parse(process.argv[1]).id" "$RESULT")
STATUS=$(node -p "JSON.parse(process.argv[1]).status" "$RESULT")

if [[ $STATUS != "Accepted" ]]; then
	echo "Notarization of $BINARY finished with status \"$STATUS\". Notary log:" >&2
	xcrun notarytool log "$SUBMISSION_ID" --keychain-profile "$KEYCHAIN_PROFILE" >&2
	exit 1
fi

echo "Notarization accepted (submission $SUBMISSION_ID)"
