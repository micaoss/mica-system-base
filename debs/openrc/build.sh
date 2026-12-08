#!/bin/sh
# Compiles OpenRC from Debian's source tree and stages the binary package `openrc`
# exactly as Debian's debian/rules and debhelper lay it out, then holds the staged
# tree to Debian's own openrc archive of the same version.
#
#   build.sh <arch> <source tree> <sysroot> <stage>
#
# <source tree> is Debian's openrc source with debian/ and every patch of
# debian/patches/series applied. <sysroot> holds the target architecture's
# libraries and headers the build links against (Debian archives unpacked, not
# installed), and under reference/ Debian's openrc, librc1t64 and libeinfo1
# archives of the same version, unpacked: the staged tree must have their file
# set, modes and link targets, every file that is not ELF byte for byte (the
# copyright excepted, which starts with Debian's and adds this build's sources),
# each ELF file the target's machine and loading what Debian's loads, and the
# librc and libeinfo built from this tree must export what Debian's export, which
# the root carries in their place. armhf is cross-compiled on amd64.
set -eu

arch=$1 src=$2 sysroot=$3 stage=$4
ref=$sysroot/reference

case "$arch" in
amd64) triplet=x86_64-linux-gnu machine=62 cross= ;;
arm64) triplet=aarch64-linux-gnu machine=183 cross= ;;
armhf) triplet=arm-linux-gnueabihf machine=40 cross=arm-linux-gnueabihf- ;;
*) echo "error: no architecture $arch" >&2; exit 1 ;;
esac

fail() {
    echo "error: $*" >&2
    exit 1
}

# Debian's flags for the target, as dpkg-buildpackage exports them.
eval "$(DEB_HOST_ARCH=$arch dpkg-buildflags --export=sh)"
lib=$sysroot/usr/lib/$triplet
CFLAGS="$CFLAGS -I$sysroot/usr/include"
CPPFLAGS="${CPPFLAGS:-} -I$sysroot/usr/include"
# The sysroot's libraries load others the link does not need to see.
LDFLAGS="$LDFLAGS -L$lib -Wl,--allow-shlib-undefined"
export CFLAGS CPPFLAGS LDFLAGS
export PKG_CONFIG_LIBDIR="$lib/pkgconfig:$sysroot/usr/share/pkgconfig" PKG_CONFIG_SYSROOT_DIR="$sysroot"
unset PKG_CONFIG_PATH

cross_file=
if [ -n "$cross" ]; then
    cross_file=/tmp/openrc-cross.ini
    cat >"$cross_file" <<EOF
[binaries]
c = '${cross}gcc'
ar = '${cross}ar'
strip = '${cross}strip'
pkg-config = 'pkg-config'

[host_machine]
system = 'linux'
cpu_family = 'arm'
cpu = 'armv7'
endian = 'little'
EOF
fi

# debian/rules: dh_auto_configure's meson arguments and its own. audit and
# SELinux are features Debian's build finds; here they are required.
build=/tmp/openrc-build
rm -rf "$build"
(
    cd "$src"
    meson setup "$build" ${cross_file:+--cross-file "$cross_file"} \
        --wrap-mode=nodownload --buildtype=plain --prefix=/usr --sysconfdir=/etc --localstatedir=/var \
        --libdir="lib/$triplet" --libexecdir=lib --bindir=/usr/bin --sbindir=/usr/sbin \
        -Dpam=true -Daudit=enabled -Dselinux=enabled >/tmp/openrc-meson.log 2>&1 ||
        { tail -40 /tmp/openrc-meson.log >&2; fail 'meson setup failed'; }
)
ninja -C "$build" >/tmp/openrc-ninja.log 2>&1 || { tail -40 /tmp/openrc-ninja.log >&2; fail 'the build failed'; }
tmp=/tmp/openrc-install
rm -rf "$tmp"
DESTDIR="$tmp" meson install -C "$build" --no-rebuild >/dev/null

# debian/openrc.install and debian/openrc.dirs.
rm -rf "$stage"
mkdir -p "$stage/etc/init.d" "$stage/usr/lib" "$stage/usr/share/man" "$stage/usr/share/bash-completion/completions" "$stage/usr/share/zsh/site-functions"
cp -a "$src/debian/rc" "$src/debian/rcS" "$stage/etc/init.d/"
cp -a "$tmp/usr/bin" "$stage/usr/"
cp -a "$tmp/etc" "$stage/"
cp -a "$tmp/usr/lib/rc" "$stage/usr/lib/"
cp -a "$tmp/usr/sbin" "$stage/usr/"
cp -a "$tmp/usr/share/man/man8" "$stage/usr/share/man/"
cp -a "$tmp/usr/share/bash-completion/completions" "$stage/usr/share/bash-completion/completions/"
cp -a "$tmp/usr/share/zsh/site-functions" "$stage/usr/share/zsh/site-functions/"
mkdir -p "$stage/etc/runlevels/off" "$stage/etc/runlevels/recovery"

# debian/rules' override_dh_install.
mv "$stage/usr/sbin/start-stop-daemon" "$stage/usr/lib/rc/sbin/"
rm -f "$stage/usr/sbin/runscript" "$stage/usr/sbin/rc" "$stage/usr/sbin/service"
rm -rf "$stage/etc/pam.d"
rm -f "$stage/usr/share/man/man8/service.8" "$stage/usr/share/man/man8/start-stop-daemon.8"
rm -rf "$stage/etc/sysctl.d" "$stage/etc/local.d"
find "$stage/etc/init.d/" "$stage/etc/conf.d/" ! -type d ! \( -name agetty -o -name savecache -o -name cgroups -o -name rc -o -name rcS \) -exec rm -f {} +
for dir in boot default sysinit shutdown; do
    rm -f "$stage/etc/runlevels/$dir"/*
done

# dh_installdocs, dh_installchangelogs and dh_lintian.
doc=$stage/usr/share/doc/openrc
mkdir -p "$doc" "$stage/usr/share/lintian/overrides"
cp "$src/debian/README.Debian" "$src/debian/copyright" "$src"/*guide.md "$src/README.md" "$src/TODO" "$doc/"
# debhelper trims the Debian changelog to the entries after Debian 10's release
# (2019-07-06), keeping at least four, and notes the trim.
python3 - "$src/debian/changelog" "$doc/changelog.Debian" <<'TRIM'
import re
import sys
from datetime import datetime, timezone

cutoff = datetime(2019, 7, 6, tzinfo=timezone.utc)
lines = open(sys.argv[1], encoding='utf-8').read().splitlines(keepends=True)
kept, entry, count, trimmed = [], '', 0, False
for index, line in enumerate(lines):
    entry += line
    match = re.match(r'^\s*--\s+.*?\s+<[^>]*>\s+(.*)$', line.rstrip('\n'))
    if not match:
        continue
    stamp = re.sub(r'^[A-Za-z]+, +', '', match.group(1))
    when = datetime.strptime(stamp, '%d %b %Y %H:%M:%S %z')
    if when < cutoff and count >= 4:
        trimmed = True
        break
    kept.append(entry)
    entry, count = '', count + 1
text = ''.join(kept)
if trimmed:
    text += '\n# Older entries have been removed from this changelog.\n# To read the complete changelog use `apt changelog openrc`.\n'
open(sys.argv[2], 'w', encoding='utf-8').write(text)
TRIM
cp "$src/HISTORY.md" "$doc/changelog"
cp "$src/debian/openrc.lintian-overrides" "$stage/usr/share/lintian/overrides/openrc"

# dh_compress: man pages, changelogs and documentation over 4 KiB.
for file in "$stage"/usr/share/man/man8/*.8 "$doc/changelog" "$doc/changelog.Debian"; do
    gzip -9nf "$file"
done
for file in "$doc"/*; do
    case "$file" in *.gz | */copyright) continue ;; esac
    [ "$(wc -c <"$file")" -le 4096 ] || gzip -9nf "$file"
done

# dh_link: a link to a path of the root is relative within the package.
find "$stage" -type l | while read -r link; do
    target=$(readlink "$link")
    case "$target" in /*) ;; *) continue ;; esac
    rel=$(python3 -c 'import os, sys; print(os.path.relpath(sys.argv[1], os.path.dirname(sys.argv[2])))' "$target" "/${link#"$stage"/}")
    ln -sfn "$rel" "$link"
done

# dh_fixperms and dh_strip.
find "$stage" -type d -exec chmod 0755 {} +
find "$stage/usr/share" -type f -exec chmod 0644 {} +
chmod 0644 "$stage/etc/rc.conf" "$stage/etc/conf.d"/*
chmod 0755 "$stage/etc/init.d"/* "$stage/usr/bin"/* "$stage/usr/sbin"/*
is_elf() {
    [ "$(head -c 4 "$1" | od -An -c | tr -d ' ')" = 177ELF ]
}
find "$stage" -type f | sort | while read -r file; do
    is_elf "$file" || continue
    "${cross}strip" --remove-section=.comment --remove-section=.note "$file"
done

# Held to Debian's archive: the file set, each entry's type and mode, the link
# targets, and the bytes of what is not ELF.
listing() {
    (cd "$1" && find . -mindepth 1 | LC_ALL=C sort | while read -r path; do
        if [ -L "$path" ]; then
            echo "l $path -> $(readlink "$path")"
        else
            echo "$(stat -c '%F %a' "$path" | sed 's/regular empty file/regular file/') $path"
        fi
    done)
}
listing "$ref/openrc" >/tmp/openrc-listing.debian
listing "$stage" >/tmp/openrc-listing.built
diff -u /tmp/openrc-listing.debian /tmp/openrc-listing.built >&2 || fail "the staged tree is not Debian's openrc file set"
echo "openrc $arch: file set, types, modes and link targets: Debian's ($(wc -l </tmp/openrc-listing.debian) entries)"
elves=0 others=0
for path in $(cd "$stage" && find . -type f | LC_ALL=C sort); do
    if is_elf "$stage/$path"; then
        elves=$((elves + 1))
        got=$(od -An -tu2 -j18 -N2 "$stage/$path" | tr -d ' ')
        [ "$got" = "$machine" ] || fail "$path is ELF machine $got, not $arch's $machine"
        if [ "$arch" = armhf ] && ! readelf -h "$stage/$path" | grep -q 'hard-float ABI'; then
            fail "$path is not hard-float EABI"
        fi
        needed() {
            readelf -d "$1" | sed -n 's/.*(NEEDED).*\[\(.*\)\]$/\1/p' | LC_ALL=C sort | tr '\n' ' '
        }
        [ "$(needed "$stage/$path")" = "$(needed "$ref/openrc/$path")" ] ||
            fail "$path loads $(needed "$stage/$path")where Debian's loads $(needed "$ref/openrc/$path")"
    elif [ "$path" = ./usr/share/doc/openrc/copyright ]; then
        # The pack stage adds this build's sources after Debian's text.
        others=$((others + 1))
        cmp -s -n "$(wc -c <"$ref/openrc/$path")" "$stage/$path" "$ref/openrc/$path" || fail "$path does not start with Debian's"
    else
        others=$((others + 1))
        cmp -s "$stage/$path" "$ref/openrc/$path" || fail "$path is not Debian's"
    fi
done
echo "openrc $arch: $others files byte-identical to Debian's (the copyright before the pack stage adds this build's sources), $elves ELF files of machine $machine loading what Debian's load"

# The libraries the root takes from Debian: those built from this tree have
# Debian's SONAME and export what Debian's export, names and versions, and every
# symbol of theirs the staged ELF files import, with its version, is among
# Debian's exports.
dynsyms() {
    readelf --dyn-syms -W "$1" | awk -v want="$2" 'NF >= 8 && $1 ~ /^[0-9]+:$/ && $5 != "LOCAL" && (want == "UND" ? $7 == "UND" : $7 != "UND") {print $8}' | sed 's/@@/@/' | LC_ALL=C sort -u
}
soname() {
    readelf -d "$1" | sed -n 's/.*(SONAME).*\[\(.*\)\]$/\1/p'
}
: >/tmp/openrc-exports.debian-all
: >/tmp/openrc-exports.built-names
for library in librc.so.1:librc1t64 libeinfo.so.1:libeinfo1; do
    name=${library%%:*} package=${library#*:}
    debian=$ref/$package/usr/lib/$triplet/$name
    built=$tmp/usr/lib/$triplet/$name
    [ -f "$debian" ] || fail "Debian's $package has no usr/lib/$triplet/$name"
    [ "$(soname "$built")" = "$(soname "$debian")" ] || fail "$name: SONAME $(soname "$built"), Debian's $(soname "$debian")"
    dynsyms "$debian" DEF >/tmp/openrc-exports.debian
    dynsyms "$built" DEF >/tmp/openrc-exports.built
    diff -u /tmp/openrc-exports.debian /tmp/openrc-exports.built >&2 || fail "$name does not export what Debian's $package exports"
    echo "openrc $arch: $name SONAME $(soname "$debian"), $(wc -l </tmp/openrc-exports.debian) exported symbols with their versions, as Debian's $package"
    cat /tmp/openrc-exports.debian >>/tmp/openrc-exports.debian-all
    sed 's/@.*//' /tmp/openrc-exports.built >>/tmp/openrc-exports.built-names
done
imports=0
for path in $(cd "$stage" && find . -type f | LC_ALL=C sort); do
    is_elf "$stage/$path" || continue
    for symbol in $(dynsyms "$stage/$path" UND); do
        grep -qx "${symbol%%@*}" /tmp/openrc-exports.built-names || continue
        imports=$((imports + 1))
        grep -qx "$symbol" /tmp/openrc-exports.debian-all || fail "$path imports $symbol, which neither Debian library exports"
    done
done
echo "openrc $arch: $imports librc/libeinfo imports of the staged ELF files, each exported by Debian's libraries"
