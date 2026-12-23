#!/bin/sh
# Builds Tnesh.apk (the game server for Android) into this folder.
# Needs the toolchain in ~/Android (JDK 21, SDK with NDK 27 and CMake 3.22.1).
set -e
cd "$(dirname "$0")"
export JAVA_HOME="${JAVA_HOME_ANDROID:-$HOME/Android/jdk21}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"

# Node.js for Android (nodejs-mobile), too big for git: download it once
NODE_MOBILE=v18.20.4
if [ ! -f app/libnode/bin/arm64-v8a/libnode.so ]; then
  tmp=$(mktemp -d)
  curl -fL -o "$tmp/nm.zip" "https://github.com/nodejs-mobile/nodejs-mobile/releases/download/$NODE_MOBILE/nodejs-mobile-$NODE_MOBILE-android.zip"
  unzip -q "$tmp/nm.zip" -d "$tmp/nm"
  mkdir -p app/libnode/bin
  rm -rf app/libnode/include && cp -r "$tmp/nm/include" app/libnode/
  cp -r "$tmp/nm/bin/arm64-v8a" "$tmp/nm/bin/armeabi-v7a" app/libnode/bin/
  rm -rf "$tmp"
fi

# The phone gets its own self-signed certificate (for HTTPS motion controls), not the laptop's
if [ ! -f certs/key.pem ]; then
  mkdir -p certs
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout certs/key.pem -out certs/cert.pem -subj "/CN=tnesh.local" 2>/dev/null
fi
./gradlew --no-daemon assembleRelease
cp app/build/outputs/apk/release/app-release.apk Tnesh.apk
echo "Built $(pwd)/Tnesh.apk"
