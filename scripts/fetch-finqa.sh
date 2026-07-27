#!/usr/bin/env bash

set -euo pipefail

readonly repository_url="https://github.com/czyssrs/FinQA.git"
readonly commit="0f16e2867befa6840783e58be38c9efb9229d742"
readonly destination="${1:-tmp/public-data/finqa}"

if [[ -e "${destination}" ]]; then
  echo "Destination already exists: ${destination}" >&2
  exit 1
fi

mkdir -p "${destination}"
git -C "${destination}" init --quiet
git -C "${destination}" remote add origin "${repository_url}"
git -C "${destination}" fetch --quiet --depth 1 origin "${commit}"
git -C "${destination}" checkout --quiet --detach FETCH_HEAD

(
  cd "${destination}"
  shasum -a 256 -c <<'CHECKSUMS'
49f237eb9779b569473b26b08048867d04635a7cc39ad6a7a5664c55bb428db6  dataset/train.json
a847fb7e0d61a3125a1e2909852df6b89f1ee64d2c5ff1bf689e332214deee51  dataset/dev.json
831dbfb2e785dbc227f895ce3f24046433467aec67b09db2bd6ac7692a8a30dc  dataset/test.json
CHECKSUMS
)

echo "FinQA ${commit} is ready at ${destination}"
