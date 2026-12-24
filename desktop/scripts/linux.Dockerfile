# Build box for the Linux packages and the Windows installer. Linux uses Ubuntu 22.04 on
# purpose: an AppImage or .deb needs at least the glibc it was built against. Windows passes
# BASE=ubuntu:24.04, because 22.04's NSIS is too old for Tauri's installer script.
ARG BASE=ubuntu:22.04
FROM ${BASE}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget file xdg-utils patchelf build-essential pkg-config python3 \
      libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev \
      nsis llvm lld clang
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal \
      --default-toolchain 1.99.1 --target x86_64-pc-windows-msvc \
 && cargo install --locked cargo-xwin --version 0.25.0
# No FUSE in a container: the AppImage tools unpack themselves instead.
ENV APPIMAGE_EXTRACT_AND_RUN=1
