#!/usr/bin/env bash
# Builds the swap guard (programs/swap-guard) reproducibly in Docker and prints the program's size and sha256.
#
#   scripts/guard-build.sh            build, then compare with programs/swap-guard/swap_guard.so.sha256
#   scripts/guard-build.sh --record   build and write that checksum file (only when the source changes on purpose)
#
# Everything is pinned: the base image by digest, Anza's platform-tools release by version and sha256, every crate by
# Cargo.lock (cargo --locked). The build always runs as linux/arm64 (emulated on an x86 host) so every machine uses
# the same compiler binary. The crate is copied to /w inside the container and CARGO_HOME is /w/.cargo-home, because
# the compiler writes those paths into the program (panic locations); a different path gives a different hash.
# Network: crates are fetched once with the network on; the compile itself runs with --network none.
# Output: programs/swap-guard/target/deploy/swap_guard.so (ignored by git). Nothing else on this machine is written.
set -euo pipefail
cd "$(dirname "$0")/.."

# node:24.22.2-bookworm-slim (Debian 12), linux/arm64; only its tar and apt are used, never Node itself
BASE_IMAGE="node@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9"
PT_VERSION="v1.57"                          # https://github.com/anza-xyz/platform-tools/releases/tag/v1.57
PT_SHA256="f2f31c9325cb2d00244df23b4a1a0904e51819cec49d39235a3ed3ee2320375d" # platform-tools-linux-aarch64.tar.bz2
IMAGE="longtail-guard-build:pt-${PT_VERSION}"
CRATE="programs/swap-guard"
OUT="$CRATE/target/deploy"
SUM_FILE="$CRATE/swap_guard.so.sha256"

# The toolchain image: made with docker run + docker commit (not docker build, which asks the registry for the base
# image's metadata even when it is already here). Made once; later builds reuse it.
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  TOOLS="longtail-guard-tools-$$"
  docker run --name "$TOOLS" --platform linux/arm64 "$BASE_IMAGE" sh -euc "
    apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl bzip2 >/dev/null && rm -rf /var/lib/apt/lists/*
    curl -fsSL -o /tmp/pt.tar.bz2 https://github.com/anza-xyz/platform-tools/releases/download/${PT_VERSION}/platform-tools-linux-aarch64.tar.bz2
    echo '${PT_SHA256}  /tmp/pt.tar.bz2' | sha256sum -c -
    mkdir -p /opt/platform-tools && tar xjf /tmp/pt.tar.bz2 -C /opt/platform-tools && rm /tmp/pt.tar.bz2"
  docker commit --change 'ENV PATH=/opt/platform-tools/rust/bin:/opt/platform-tools/llvm/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' \
    --change 'WORKDIR /w' --change 'ENTRYPOINT []' --change 'CMD ["sh"]' "$TOOLS" "$IMAGE" >/dev/null
  docker rm "$TOOLS" >/dev/null
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp "$CRATE/Cargo.toml" "$CRATE/Cargo.lock" "$WORK/"
cp -R "$CRATE/src" "$WORK/src"
RUN=(docker run --rm --platform linux/arm64 --cap-drop ALL --security-opt no-new-privileges -u "$(id -u):$(id -g)"
     -e CARGO_HOME=/w/.cargo-home -e HOME=/tmp -v "$WORK":/w -w /w "$IMAGE")
"${RUN[@]}" cargo fetch --locked >/dev/null 2>&1 || "${RUN[@]}" cargo fetch --locked
docker run --rm --network none --platform linux/arm64 --cap-drop ALL --security-opt no-new-privileges -u "$(id -u):$(id -g)" \
  -e CARGO_HOME=/w/.cargo-home -e HOME=/tmp -v "$WORK":/w -w /w "$IMAGE" \
  cargo build --release --locked --offline --target sbpf-solana-solana

mkdir -p "$OUT"
cp "$WORK/target/sbpf-solana-solana/release/swap_guard.so" "$OUT/swap_guard.so"
SIZE="$(wc -c < "$OUT/swap_guard.so" | tr -d ' ')"
SUM="$(shasum -a 256 "$OUT/swap_guard.so" | cut -d' ' -f1)"
echo "built $OUT/swap_guard.so: $SIZE bytes, sha256 $SUM"

if [ "${1:-}" = "--record" ]; then
  echo "$SUM  swap_guard.so" > "$SUM_FILE"
  echo "recorded in $SUM_FILE"
  exit 0
fi
WANT="$(cut -d' ' -f1 "$SUM_FILE")"
if [ "$SUM" = "$WANT" ]; then echo "matches $SUM_FILE"; else echo "DOES NOT MATCH $SUM_FILE ($WANT)" >&2; exit 1; fi
