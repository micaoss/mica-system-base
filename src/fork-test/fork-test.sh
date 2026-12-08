#!/bin/sh
# The fork-delay test of openrc-run, run as PID 1 of a container of an OpenRC root,
# with /fork-test holding this script, the service fast, mica-fork-delay.so built for
# the root and Debian's openrc-run of the same version. fast's start returns at once;
# it is started 20 times per case by the root's openrc-run with the parent delayed
# after fork (mica-fork-delay.so), and by Debian's, which waits for ever for a child
# reaped before it knew its pid. A run that has not returned within 3 seconds has
# hung and is killed. One line per case on standard output.
set -u
install -m 0755 /fork-test/fast /etc/init.d/fast
install -D -m 0644 /fork-test/mica-fork-delay.so /usr/local/lib/mica-fork-delay.so
# OpenRC's state under /run, as openrc lays it out at boot.
for dir in daemons exclusive failed hotplugged inactive options scheduled started starting stopping tmp wasinactive; do
    mkdir -p "/run/openrc/$dir"
done
: >/run/openrc/softlevel
finished() {
    ! kill -0 "$1" 2>/dev/null || [ "$(sed 's/.*) \(.\).*/\1/' "/proc/$1/stat" 2>/dev/null)" = Z ]
}
trial() { # trial <case> <openrc-run> <delay ms, 0 for none>
    started=0 hung=0 i=0
    : >/tmp/fork-delay.log
    while [ "$i" -lt 20 ]; do
        i=$((i + 1))
        rc-service fast zap >/dev/null 2>&1
        delay=
        [ "$3" = 0 ] || delay="$3 fast"
        MICA_FORK_DELAY=$delay MICA_FORK_DELAY_LOG=/tmp/fork-delay.log LD_PRELOAD=/usr/local/lib/mica-fork-delay.so \
            "$2" /etc/init.d/fast start </dev/null >/dev/null 2>&1 &
        pid=$!
        t=0
        while [ "$t" -lt 30 ] && ! finished "$pid"; do
            sleep 0.1
            t=$((t + 1))
        done
        if finished "$pid"; then
            wait "$pid" && [ -e /run/openrc/started/fast ] && started=$((started + 1))
        else
            hung=$((hung + 1))
            kill -9 "$pid"
            wait "$pid" 2>/dev/null
        fi
    done
    echo "fork-test: $1: 20 runs, $started started, $hung hung; the child ended during the delay $(grep -c ' ended ' /tmp/fork-delay.log), reaped during it $(grep -c ' reaped ' /tmp/fork-delay.log)"
}
trial 'openrc, no delay' /usr/sbin/openrc-run 0
trial 'openrc, 200 ms' /usr/sbin/openrc-run 200
trial 'openrc, 1000 ms' /usr/sbin/openrc-run 1000
trial "Debian's openrc-run, no delay" /fork-test/debian/openrc-run 0
trial "Debian's openrc-run, 200 ms" /fork-test/debian/openrc-run 200
trial "Debian's openrc-run, 1000 ms" /fork-test/debian/openrc-run 1000
