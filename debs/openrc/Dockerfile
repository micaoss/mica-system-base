# mica-deb: arches=amd64,arm64,armhf inputs=libaudit-dev,libaudit1,libcap-dev,libcap-ng-dev,libcap2,libeinfo1,libpam0g,libpam0g-dev,libpcre2-dev,librc1t64,libselinux1,libselinux1-dev,libsepol-dev,openrc build=meson,ninja-build sources=openrc,openrc-debian
# openrc: Debian's binary package openrc, built here from Debian's source of the
# same version -- the upstream archive source.openrc and Debian's packaging
# source.openrc-debian of locks/upstream.lock, every patch of its series -- with
# the patches of debs/openrc/patches after them. build.sh compiles it as
# debian/rules configures it, stages it as debhelper lays it out, and holds the
# tree to Debian's own openrc archive of that version (input.openrc): its file set,
# modes and link targets, every file that is not ELF, and each ELF file's machine
# and libraries; and the librc and libeinfo of this tree to Debian's librc1t64 and
# libeinfo1 (input.*), which the root keeps. Depends, Suggests, Conflicts and the
# maintainer scripts are those of Debian's archive; Replaces is left out and
# conffiles are not marked. The libraries and headers the build links against are
# the pinned Debian inputs of the target architecture, unpacked into a sysroot, so
# armhf is cross-compiled in amd64's C image exactly as amd64 and arm64 are
# compiled in their own, with meson and ninja pinned as build.openrc.* of the C
# image's architecture. The source is fetched and checked natively and the package
# packed natively.
ARG MICA_BUILD_IMAGE
ARG MICA_BUILD_C_IMAGE
ARG MICA_BUILD_PLATFORM
ARG MICA_DEB_ARCH

FROM ${MICA_BUILD_IMAGE} AS source
ARG MICA_SOURCE_OPENRC_VERSION
ARG MICA_SOURCE_OPENRC_URL
ARG MICA_SOURCE_OPENRC_SHA256
ARG MICA_SOURCE_OPENRC_DEBIAN_VERSION
ARG MICA_SOURCE_OPENRC_DEBIAN_URL
ARG MICA_SOURCE_OPENRC_DEBIAN_SHA256
RUN set -eu; \
    [ "${MICA_SOURCE_OPENRC_DEBIAN_VERSION%-*}" = "${MICA_SOURCE_OPENRC_VERSION}" ] || { echo "error: source.openrc-debian ${MICA_SOURCE_OPENRC_DEBIAN_VERSION} is not a packaging of source.openrc ${MICA_SOURCE_OPENRC_VERSION}" >&2; exit 1; }; \
    curl -fsSL --retry 3 -o /orig.tar.xz "${MICA_SOURCE_OPENRC_URL}"; \
    echo "${MICA_SOURCE_OPENRC_SHA256}  /orig.tar.xz" | sha256sum -c -; \
    curl -fsSL --retry 3 -o /debian.tar.xz "${MICA_SOURCE_OPENRC_DEBIAN_URL}"; \
    echo "${MICA_SOURCE_OPENRC_DEBIAN_SHA256}  /debian.tar.xz" | sha256sum -c -; \
    mkdir /src; \
    tar -xJf /orig.tar.xz -C /src --strip-components=1 --no-same-owner; \
    tar -xJf /debian.tar.xz -C /src --no-same-owner; \
    head -n 1 /src/debian/changelog | grep -q "^openrc (${MICA_SOURCE_OPENRC_DEBIAN_VERSION}) " || { echo "error: debian/changelog is not openrc ${MICA_SOURCE_OPENRC_DEBIAN_VERSION}" >&2; exit 1; }

FROM --platform=${MICA_BUILD_PLATFORM} ${MICA_BUILD_C_IMAGE} AS build
ARG MICA_DEB_ARCH
ARG MICA_BUILD_PINS
ARG MICA_SOURCE_OPENRC_DEBIAN_VERSION
ARG MICA_INPUT_LIBAUDIT_DEV
ARG MICA_INPUT_LIBAUDIT1
ARG MICA_INPUT_LIBCAP_DEV
ARG MICA_INPUT_LIBCAP_NG_DEV
ARG MICA_INPUT_LIBCAP2
ARG MICA_INPUT_LIBEINFO1
ARG MICA_INPUT_LIBPAM0G
ARG MICA_INPUT_LIBPAM0G_DEV
ARG MICA_INPUT_LIBPCRE2_DEV
ARG MICA_INPUT_LIBRC1T64
ARG MICA_INPUT_LIBSELINUX1
ARG MICA_INPUT_LIBSELINUX1_DEV
ARG MICA_INPUT_LIBSEPOL_DEV
ARG MICA_INPUT_OPENRC
ARG SOURCE_DATE_EPOCH
COPY --from=source /src /src
COPY build.sh /build.sh
COPY patches/ /patches/
RUN --mount=type=bind,from=cache,target=/cache \
    set -eu; \
    [ -n "${MICA_BUILD_PINS}" ] || { echo 'error: no build packages were passed' >&2; exit 1; }; \
    set --; \
    for sha in ${MICA_BUILD_PINS}; do \
        deb="/cache/sha256/${sha}"; \
        [ "$(sha256sum "$deb" | cut -d' ' -f1)" = "$sha" ] || { echo "error: $deb is not the pinned build package" >&2; exit 1; }; \
        set -- "$@" "$deb"; \
    done; \
    DEBIAN_FRONTEND=noninteractive dpkg -i "$@" >/dev/null; \
    pinned() { \
        deb="/cache/sha256/$2"; \
        [ "$(sha256sum "$deb" | cut -d' ' -f1)" = "$2" ] || { echo "error: $deb is not the pinned $1" >&2; exit 1; }; \
        [ "$(dpkg-deb -f "$deb" Package):$(dpkg-deb -f "$deb" Architecture)" = "$1:${MICA_DEB_ARCH}" ] || { echo "error: $deb is not $1 for ${MICA_DEB_ARCH}" >&2; exit 1; }; \
    }; \
    for input in "libaudit-dev ${MICA_INPUT_LIBAUDIT_DEV}" "libaudit1 ${MICA_INPUT_LIBAUDIT1}" "libcap-dev ${MICA_INPUT_LIBCAP_DEV}" "libcap-ng-dev ${MICA_INPUT_LIBCAP_NG_DEV}" "libcap2 ${MICA_INPUT_LIBCAP2}" "libpam0g ${MICA_INPUT_LIBPAM0G}" "libpam0g-dev ${MICA_INPUT_LIBPAM0G_DEV}" "libpcre2-dev ${MICA_INPUT_LIBPCRE2_DEV}" "libselinux1 ${MICA_INPUT_LIBSELINUX1}" "libselinux1-dev ${MICA_INPUT_LIBSELINUX1_DEV}" "libsepol-dev ${MICA_INPUT_LIBSEPOL_DEV}"; do \
        set -- $input; \
        pinned "$1" "$2"; \
        dpkg-deb -x "/cache/sha256/$2" /sysroot; \
    done; \
    for input in "openrc ${MICA_INPUT_OPENRC}" "librc1t64 ${MICA_INPUT_LIBRC1T64}" "libeinfo1 ${MICA_INPUT_LIBEINFO1}"; do \
        set -- $input; \
        pinned "$1" "$2"; \
        deb="/cache/sha256/$2"; \
        [ "$(dpkg-deb -f "$deb" Version)" = "${MICA_SOURCE_OPENRC_DEBIAN_VERSION}" ] || { echo "error: the pinned $1 is $(dpkg-deb -f "$deb" Version), not ${MICA_SOURCE_OPENRC_DEBIAN_VERSION}" >&2; exit 1; }; \
        mkdir -p "/sysroot/reference/$1"; \
        dpkg-deb -x "$deb" "/sysroot/reference/$1"; \
    done; \
    mkdir -p /out/debian/scripts; \
    deb="/cache/sha256/${MICA_INPUT_OPENRC}"; \
    dpkg-deb -e "$deb" /tmp/control; \
    for script in preinst postinst prerm postrm; do \
        [ ! -f "/tmp/control/$script" ] || cp "/tmp/control/$script" /out/debian/scripts/; \
    done; \
    for field in Depends Suggests Conflicts; do \
        dpkg-deb -f "$deb" "$field" >"/out/debian/$field"; \
    done; \
    cd /src; \
    while read -r patch; do \
        patch -p1 --forward --fuzz=0 --no-backup-if-mismatch -s <"debian/patches/$patch"; \
    done <debian/patches/series; \
    for patch in /patches/*.patch; do \
        patch -p1 --forward --fuzz=0 --no-backup-if-mismatch -s <"$patch" || { echo "error: $patch does not apply to Debian's openrc ${MICA_SOURCE_OPENRC_DEBIAN_VERSION}" >&2; exit 1; }; \
    done; \
    grep -q 'sigprocmask(SIG_SETMASK, &full, &old);' src/openrc-run/openrc-run.c || { echo 'error: openrc-run.c does not mask signals around its fork' >&2; exit 1; }; \
    export SOURCE_DATE_EPOCH; \
    sh /build.sh "${MICA_DEB_ARCH}" /src /sysroot /out/stage

FROM ${MICA_BUILD_IMAGE} AS pack
ARG MICA_DEB_ARCH
ARG MICA_DEB_SOURCE_REPO
ARG SOURCE_DATE_EPOCH
ARG MICA_SOURCE_OPENRC_VERSION
ARG MICA_SOURCE_OPENRC_URL
ARG MICA_SOURCE_OPENRC_SHA256
ARG MICA_SOURCE_OPENRC_DEBIAN_VERSION
ARG MICA_SOURCE_OPENRC_DEBIAN_URL
ARG MICA_SOURCE_OPENRC_DEBIAN_SHA256
COPY --from=build /out/ /in/build/
RUN --mount=type=bind,from=debs,target=/in/debs \
    --mount=type=bind,from=tooling,target=/tooling \
    set -eu; \
    declared="$(sed -n 's/^Version: //p' /in/debs/openrc/control)"; \
    [ "${declared%-mica*}" = "${MICA_SOURCE_OPENRC_VERSION}" ] || { echo "error: source.openrc pins ${MICA_SOURCE_OPENRC_VERSION} and debs/openrc/control declares $declared" >&2; exit 1; }; \
    S=/in/build/stage; \
    { \
        echo ''; \
        echo '# --------------------------------------------------------------------------'; \
        echo '# Above: the copyright file of Debian'"'"'s openrc, verbatim. Below: this build.'; \
        echo '# --------------------------------------------------------------------------'; \
        echo "# Mica OS built this archive from Debian's openrc ${MICA_SOURCE_OPENRC_DEBIAN_VERSION} source:"; \
        echo "#  ${MICA_SOURCE_OPENRC_URL}"; \
        echo "#   sha256 ${MICA_SOURCE_OPENRC_SHA256}"; \
        echo "#  ${MICA_SOURCE_OPENRC_DEBIAN_URL}"; \
        echo "#   sha256 ${MICA_SOURCE_OPENRC_DEBIAN_SHA256}"; \
        echo "# with every patch of its debian/patches/series and, after them, these of"; \
        echo "# debs/openrc/patches in https://github.com/micaoss/${MICA_DEB_SOURCE_REPO}:"; \
        for patch in /in/debs/openrc/patches/*.patch; do \
            echo "#  ${patch##*/}"; \
            echo "#   sha256 $(sha256sum "$patch" | cut -d' ' -f1)"; \
        done; \
        echo '# Those archives and those patches are its complete corresponding source. The'; \
        echo '# part authored by Mica OS is the packaging, debs/openrc of that repository.'; \
    } >>"$S/usr/share/doc/openrc/copyright"; \
    set --; \
    for field in Depends Suggests Conflicts; do \
        value="$(cat "/in/build/debian/$field")"; \
        [ -n "$value" ] || { echo "error: Debian's openrc declares no $field" >&2; exit 1; }; \
        set -- "$@" --substitute "debian:$field=$value"; \
    done; \
    bun /tooling/src/cli.ts deb pack --arch "$MICA_DEB_ARCH" --root "$S" --control /in/debs/openrc/control --maintainer-scripts /in/build/debian/scripts "$@" --out /out
FROM scratch
COPY --from=pack /out/*.deb /
