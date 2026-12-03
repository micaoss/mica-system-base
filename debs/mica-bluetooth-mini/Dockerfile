# mica-deb: arches=amd64,arm64,armhf inputs=libdbus-1-3,libdbus-1-dev,libgio-2.0-dev,libglib2.0-0t64 sources=bluez
# mica-bluetooth-mini: mica-bluetooth's payload with a bluez of its own --
# bluetoothd and btattach compiled from the upstream bluez release source.bluez of
# locks/upstream.lock without udev, CUPS, OBEX, the client or the monitor, its
# D-Bus policy and activation file, and bluetooth.service enabled as Debian's
# bluez enables it. GLib and libdbus come from the pinned Debian inputs of the
# target architecture, unpacked into a sysroot rather than installed, so armhf
# is cross-compiled in amd64's C image exactly as amd64 and arm64 are compiled
# in their own: the headers and the libraries linked against are those of the
# root's own GLib and libdbus. The source is fetched and checked natively and
# the package packed natively.
ARG MICA_BUILD_IMAGE
ARG MICA_BUILD_C_IMAGE
ARG MICA_BUILD_PLATFORM
ARG MICA_DEB_ARCH

FROM ${MICA_BUILD_IMAGE} AS source
ARG MICA_SOURCE_BLUEZ_URL
ARG MICA_SOURCE_BLUEZ_SHA256
RUN set -eu; \
    curl -fsSL --retry 3 -o /bluez.tar.xz "${MICA_SOURCE_BLUEZ_URL}"; \
    echo "${MICA_SOURCE_BLUEZ_SHA256}  /bluez.tar.xz" | sha256sum -c -; \
    mkdir /src; \
    tar -xJf /bluez.tar.xz -C /src --strip-components=1 --no-same-owner

# bluetoothd may load libc, GLib and libdbus and nothing else; btattach libc
# alone. GLib's and libdbus's own libraries are not in the sysroot: they are the
# root's, so the link allows what they leave undefined.
# C17: bluez 5.88 returns false from a function returning a pointer
# (src/shared/ad.c, bt_ad_has_data), which C23's bool refuses.
FROM --platform=${MICA_BUILD_PLATFORM} ${MICA_BUILD_C_IMAGE} AS build
ARG MICA_DEB_ARCH
ARG MICA_SOURCE_BLUEZ_VERSION
ARG MICA_INPUT_LIBGIO_2_0_DEV
ARG MICA_INPUT_LIBGLIB2_0_0T64
ARG MICA_INPUT_LIBDBUS_1_DEV
ARG MICA_INPUT_LIBDBUS_1_3
ARG SOURCE_DATE_EPOCH
COPY --from=source /src /src
RUN --mount=type=bind,from=cache,target=/cache \
    set -eu; \
    for input in "libgio-2.0-dev ${MICA_INPUT_LIBGIO_2_0_DEV}" "libglib2.0-0t64 ${MICA_INPUT_LIBGLIB2_0_0T64}" "libdbus-1-dev ${MICA_INPUT_LIBDBUS_1_DEV}" "libdbus-1-3 ${MICA_INPUT_LIBDBUS_1_3}"; do \
        set -- $input; \
        deb="/cache/sha256/$2"; \
        [ "$(sha256sum "$deb" | cut -d' ' -f1)" = "$2" ] || { echo "error: $deb is not the pinned $1" >&2; exit 1; }; \
        [ "$(dpkg-deb -f "$deb" Package):$(dpkg-deb -f "$deb" Architecture)" = "$1:${MICA_DEB_ARCH}" ] || { echo "error: $deb is not $1 for ${MICA_DEB_ARCH}" >&2; exit 1; }; \
        dpkg-deb -x "$deb" /sysroot; \
    done; \
    case "${MICA_DEB_ARCH}" in \
    amd64) triplet=x86_64-linux-gnu; host= ;; \
    arm64) triplet=aarch64-linux-gnu; host= ;; \
    armhf) triplet=arm-linux-gnueabihf; host=--host=arm-linux-gnueabihf ;; \
    esac; \
    lib="/sysroot/usr/lib/${triplet}"; \
    cd /src; \
    export SOURCE_DATE_EPOCH; \
    ./configure ${host} --prefix=/usr --libexecdir=/usr/libexec --sysconfdir=/etc --localstatedir=/var \
        --with-dbusconfdir=/usr/share \
        --with-dbussystembusdir=/usr/share/dbus-1/system-services \
        --with-dbussessionbusdir=/usr/share/dbus-1/services \
        --with-systemdsystemunitdir=/usr/lib/systemd/system \
        --with-systemduserunitdir=/usr/lib/systemd/user \
        --disable-udev --disable-cups --disable-obex --disable-client --disable-manpages --disable-monitor \
        GLIB_CFLAGS="-I/sysroot/usr/include/glib-2.0 -I${lib}/glib-2.0/include" GLIB_LIBS="-L${lib} -lglib-2.0" \
        DBUS_CFLAGS="-I/sysroot/usr/include/dbus-1.0 -I${lib}/dbus-1.0/include" DBUS_LIBS="-L${lib} -ldbus-1" \
        CFLAGS="-O2 -std=gnu17" LDFLAGS="-Wl,--allow-shlib-undefined" >/dev/null; \
    grep -qx "#define VERSION \"${MICA_SOURCE_BLUEZ_VERSION}\"" config.h || { echo "error: config.h is not bluez ${MICA_SOURCE_BLUEZ_VERSION}" >&2; exit 1; }; \
    make -s src/builtin.h; \
    make -s -j"$(nproc)" src/bluetoothd tools/btattach src/bluetooth.service; \
    strip_tool=strip; [ "${MICA_DEB_ARCH}" = armhf ] && strip_tool=arm-linux-gnueabihf-strip; \
    mkdir /out; \
    cp src/bluetoothd tools/btattach /out/; \
    "$strip_tool" /out/bluetoothd /out/btattach; \
    for bin in /out/bluetoothd /out/btattach; do \
        machine="$(od -An -tu2 -j18 -N2 "$bin" | tr -d ' ')"; \
        case "${MICA_DEB_ARCH}:${machine}" in amd64:62|arm64:183|armhf:40) ;; *) echo "error: $bin is ELF machine $machine, not ${MICA_DEB_ARCH}" >&2; exit 1 ;; esac; \
        if [ "${MICA_DEB_ARCH}" = armhf ] && ! readelf -h "$bin" | grep 'hard-float ABI' >/dev/null; then echo "error: $bin is not hard-float EABI" >&2; exit 1; fi; \
        case "$bin" in */bluetoothd) allowed='libc.so.6 libglib-2.0.so.0 libdbus-1.so.3' ;; *) allowed='libc.so.6' ;; esac; \
        for needed in $(readelf -d "$bin" | sed -n 's/.*(NEEDED).*\[\(.*\)\]$/\1/p'); do \
            case " $allowed " in *" $needed "*) ;; *) echo "error: $bin loads $needed" >&2; exit 1 ;; esac; \
        done; \
    done; \
    grep -qx 'ExecStart=/usr/libexec/bluetooth/bluetoothd' src/bluetooth.service || { echo 'error: bluetooth.service does not start /usr/libexec/bluetooth/bluetoothd' >&2; exit 1; }; \
    cp src/bluetooth.service src/bluetooth.conf src/org.bluez.service COPYING COPYING.LIB /out/

FROM ${MICA_BUILD_IMAGE} AS pack
ARG MICA_DEB_ARCH
ARG MICA_DEB_SOURCE_REPO
ARG SOURCE_DATE_EPOCH
ARG MICA_SOURCE_BLUEZ_VERSION
ARG MICA_SOURCE_BLUEZ_URL
ARG MICA_SOURCE_BLUEZ_SHA256
COPY --from=build /out/ /in/build/
RUN --mount=type=bind,from=debs,target=/in/debs \
    --mount=type=bind,from=tooling,target=/tooling \
    set -eu; \
    declared="$(sed -n 's/^Version: //p' /in/debs/mica-bluetooth-mini/control)"; \
    [ "${declared%-mica*}" = "${MICA_SOURCE_BLUEZ_VERSION}" ] || { echo "error: source.bluez pins ${MICA_SOURCE_BLUEZ_VERSION} and debs/mica-bluetooth-mini/control declares $declared" >&2; exit 1; }; \
    S=/stage; mkdir -p "$S"; \
    cp -a /in/debs/mica-bluetooth/payload/. "$S/"; \
    find "$S" -type d -exec chmod 0755 {} +; \
    find "$S" -type f -perm /111 -exec chmod 0755 {} +; \
    find "$S" -type f ! -perm /111 -exec chmod 0644 {} +; \
    install -D -m 0755 /in/build/bluetoothd "$S/usr/libexec/bluetooth/bluetoothd"; \
    install -D -m 0755 /in/build/btattach "$S/usr/bin/btattach"; \
    install -D -m 0644 /in/build/bluetooth.conf "$S/usr/share/dbus-1/system.d/bluetooth.conf"; \
    install -D -m 0644 /in/build/org.bluez.service "$S/usr/share/dbus-1/system-services/org.bluez.service"; \
    install -D -m 0644 /in/build/bluetooth.service "$S/usr/lib/systemd/system/bluetooth.service"; \
    install -d -m 0755 "$S/etc/systemd/system/bluetooth.target.wants"; \
    ln -s /usr/lib/systemd/system/bluetooth.service "$S/etc/systemd/system/bluetooth.target.wants/bluetooth.service"; \
    ln -s /usr/lib/systemd/system/bluetooth.service "$S/etc/systemd/system/dbus-org.bluez.service"; \
    install -d -m 0755 "$S/usr/share/doc/mica-bluetooth-mini"; \
    { \
        echo 'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/'; \
        echo 'Upstream-Name: BlueZ'; \
        echo "Source: ${MICA_SOURCE_BLUEZ_URL}"; \
        echo "Comment: /usr/libexec/bluetooth/bluetoothd and /usr/bin/btattach are BlueZ ${MICA_SOURCE_BLUEZ_VERSION},"; \
        echo ' compiled unmodified from the release archive above, sha256'; \
        echo " ${MICA_SOURCE_BLUEZ_SHA256},"; \
        echo ' with the configure options in debs/mica-bluetooth-mini/Dockerfile of'; \
        echo " https://github.com/micaoss/${MICA_DEB_SOURCE_REPO}; bluetooth.conf, org.bluez.service"; \
        echo ' and bluetooth.service are the release'"'"'s. That archive and those options are'; \
        echo ' its complete corresponding source. The part authored by Mica OS is the'; \
        echo ' packaging, the payload of debs/mica-bluetooth and this file.'; \
        echo ''; \
        echo 'Files: *'; \
        echo 'Copyright: the BlueZ authors'; \
        echo 'License: GPL-2+ and LGPL-2.1+'; \
        echo ' The COPYING and COPYING.LIB files of the release are reproduced below,'; \
        echo ' verbatim.'; \
        echo ''; \
        echo '# --------------------------------------------------------------------------'; \
        echo "# Below: COPYING of bluez-${MICA_SOURCE_BLUEZ_VERSION}. Reproduced verbatim."; \
        echo '# --------------------------------------------------------------------------'; \
        echo ''; \
        cat /in/build/COPYING; \
        echo ''; \
        echo '# --------------------------------------------------------------------------'; \
        echo "# Below: COPYING.LIB of bluez-${MICA_SOURCE_BLUEZ_VERSION}. Reproduced verbatim."; \
        echo '# --------------------------------------------------------------------------'; \
        echo ''; \
        cat /in/build/COPYING.LIB; \
    } >"$S/usr/share/doc/mica-bluetooth-mini/copyright"; \
    chmod 0644 "$S/usr/share/doc/mica-bluetooth-mini/copyright"; \
    bun /tooling/src/cli.ts deb pack --arch "$MICA_DEB_ARCH" --root "$S" --control /in/debs/mica-bluetooth-mini/control --out /out
FROM scratch
COPY --from=pack /out/*.deb /
