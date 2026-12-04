// mica-openrc's helpers: mica-init against a fake OpenRC state directory and fake
// rc-service, rc-status and openrc-shutdown; the power button's acpid action; mica-udhcpc against a fake ip, and the metric
// mica-wifi-client hands it; mica-ntpd's
// servers.
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, test } from 'bun:test'
import { exec, fake, sandbox, SYSTEM_PATH } from './harness.ts'

const OPENRC = resolve(import.meta.dir, '../../debs/mica-openrc/payload/usr/lib/mica')
const box = sandbox('openrc')
afterAll(box.done)

describe('mica-init for OpenRC', () => {
  const bin = join(box.dir, 'init-bin')
  const svcdir = join(box.dir, 'openrc')
  const calls = join(box.dir, 'init-calls')
  fake(bin, 'rc-service', 'echo "rc-service $*" >> "$CALLS"\n[ "$2" = "$ACTIVE" ]')
  fake(bin, 'rc-status', 'echo "rc-status $*" >> "$CALLS"\nprintf "%s" "${CRASHED:-}"')
  fake(bin, 'openrc-shutdown', 'echo "openrc-shutdown $*" >> "$CALLS"')
  const init = (args: string[], env: Record<string, string> = {}): { code: number, out: string } =>
    exec(['sh', join(OPENRC, 'mica-init'), ...args], { PATH: `${bin}:${SYSTEM_PATH}`, MICA_RC_SVCDIR: svcdir, CALLS: calls, ACTIVE: 'mica-data-layout', ...env })
  // The services in each of OpenRC's state directories.
  const states = (listing: Record<string, string[]>, softlevel = 'default'): void => {
    rmSync(svcdir, { recursive: true, force: true })
    for (const directory of ['started', 'starting', 'stopping', 'failed']) {
      mkdirSync(join(svcdir, directory), { recursive: true })
      for (const service of listing[directory] ?? [])
        writeFileSync(join(svcdir, directory, service), '')
    }
    writeFileSync(join(svcdir, 'softlevel'), softlevel)
  }

  test('reboots and powers off through openrc-shutdown, and asks rc-service what is active', () => {
    writeFileSync(calls, '')
    init(['reboot'])
    init(['poweroff'])
    expect(init(['is-active', 'mica-data-layout']).code).toBe(0)
    expect(init(['is-active', 'micad']).code).not.toBe(0)
    expect(readFileSync(calls, 'utf8').split('\n')).toEqual(expect.arrayContaining([
      'openrc-shutdown --reboot now',
      'openrc-shutdown --poweroff now',
      'rc-service --quiet mica-data-layout status',
    ]))
  })

  test('the boot is starting while a service starts, degraded with a failed or crashed one, running otherwise', () => {
    states({ started: ['mica-mounts'], starting: ['mica-health', 'micad'] })
    expect(init(['state']).out.trim()).toBe('starting')
    expect(init(['jobs']).out.trim().split('\n')).toEqual(['mica-health', 'micad'])
    states({ started: ['mica-mounts'], failed: ['mica-ntpd'] })
    expect(init(['state']).out.trim()).toBe('degraded')
    expect(init(['failed']).out.trim()).toBe('mica-ntpd')
    states({ started: ['mica-mounts'] })
    expect(init(['state'], { CRASHED: 'micad\n' }).out.trim()).toBe('degraded')
    expect(init(['failed'], { CRASHED: 'micad\n' }).out.trim()).toBe('micad')
    expect(init(['state']).out.trim()).toBe('running')
    expect(init(['jobs']).out.trim()).toBe('')
    states({ stopping: ['micad'] }, 'reboot')
    expect(init(['state']).out.trim()).toBe('stopping')
  })

  test('an unknown request is a usage error', () => {
    expect(init(['restart']).code).toBe(2)
  })
})

describe('the power button under OpenRC', () => {
  const ACPI = join(OPENRC, 'acpi')
  const SERVICE = resolve(import.meta.dir, '../../debs/mica-openrc/payload/etc/init.d/mica-acpid')

  // busybox acpid runs <confdir>/<action> for an event that names the action's key;
  // the power key's event is PWRF.
  test('acpid maps the power key to /usr/lib/mica/acpi/power, a clean poweroff by mica-init', () => {
    const service = readFileSync(SERVICE, 'utf8')
    expect(service).toMatch(/^command_args="acpid -d -c \/usr\/lib\/mica\/acpi -a \/usr\/lib\/mica\/acpi\/actions"$/m)
    expect(service).toMatch(/^\s+after mica-mdev$/m)
    expect(readFileSync(join(ACPI, 'actions'), 'utf8').split('\n').filter(line => line && !line.startsWith('#'))).toEqual(['PWRF power'])
    const calls = join(box.dir, 'power-calls')
    const init = join(box.dir, 'power-init')
    writeFileSync(init, '#!/bin/sh\necho "mica-init $*" >> "$CALLS"\n', { mode: 0o755 })
    const power = join(box.dir, 'power')
    writeFileSync(power, readFileSync(join(ACPI, 'power'), 'utf8').replaceAll('/usr/lib/mica/mica-init', init))
    writeFileSync(calls, '')
    expect(exec(['sh', power], { PATH: SYSTEM_PATH, CALLS: calls }).code).toBe(0)
    expect(readFileSync(calls, 'utf8')).toBe('mica-init poweroff\n')
  })

  // busybox acpid gives up without an input event device, and supervise-daemon with
  // it: a machine without one starts no acpid and reports nothing failed.
  test('mica-acpid starts acpid only where an input event device exists', () => {
    const input = join(box.dir, 'input')
    const script = join(box.dir, 'mica-acpid')
    writeFileSync(script, readFileSync(SERVICE, 'utf8').replaceAll('/dev/input', input))
    const calls = join(box.dir, 'acpid-calls')
    const start = (): string => {
      writeFileSync(calls, '')
      const stubs = 'einfo() { echo "einfo $*" >> "$CALLS"; }; default_start() { echo "$command_args" >> "$CALLS"; }'
      expect(exec(['sh', '-c', `. ${script}; ${stubs}; start`], { PATH: SYSTEM_PATH, CALLS: calls }).code).toBe(0)
      return readFileSync(calls, 'utf8')
    }
    const none = `einfo No ${input}/event*; no power button to watch\n`
    rmSync(input, { recursive: true, force: true })
    expect(start()).toBe(none)
    mkdirSync(input)
    expect(start()).toBe(none)
    // A file that is not a character device is no input device either.
    writeFileSync(join(input, 'event0'), '')
    expect(start()).toBe(none)
    symlinkSync('/dev/null', join(input, 'event1'))
    expect(start()).toBe('acpid -d -c /usr/lib/mica/acpi -a /usr/lib/mica/acpi/actions\n')
  })
})

// A service that needs mica-dbus connects at its first start: mica-dbus is started
// once the bus answers a call, and fails when it never does.
describe('mica-dbus', () => {
  const SERVICE = resolve(import.meta.dir, '../../debs/mica-openrc/payload/etc/init.d/mica-dbus')
  const bin = join(box.dir, 'dbus-bin')
  const calls = join(box.dir, 'dbus-calls')
  // dbus-send answers from its $READY-th call on; sleep returns at once.
  fake(bin, 'dbus-send', 'echo "dbus-send $*" >> "$CALLS"\n[ "$(grep -c dbus-send "$CALLS")" -ge "$READY" ]')
  fake(bin, 'sleep', 'exit 0')
  const post = (ready: number): { code: number, out: string, calls: string[] } => {
    writeFileSync(calls, '')
    const ran = exec(['sh', '-c', `. ${SERVICE}; eerror() { echo "eerror $*"; }; start_post`], { PATH: `${bin}:${SYSTEM_PATH}`, CALLS: calls, READY: String(ready) })
    return { ...ran, calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean) }
  }

  test('is started once the bus answers', () => {
    const ready = post(3)
    expect(ready.code).toBe(0)
    expect(ready.calls).toHaveLength(3)
    expect(ready.calls[0]).toBe('dbus-send --system --print-reply --reply-timeout=2000 --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.GetId')
  })

  test('fails when the bus does not answer within 300 tries', () => {
    const never = post(1000)
    expect(never.code).toBe(1)
    expect(never.calls).toHaveLength(300)
    expect(never.out).toBe('eerror The system bus does not answer\n')
  })
})

describe('mica-udhcpc', () => {
  const bin = join(box.dir, 'udhcpc-bin')
  const calls = join(box.dir, 'ip-calls')
  const run = join(box.dir, 'run')
  // mica-udhcpc calls busybox's ip, logger and zcip applets; a route to 198.51.100.0/24
  // fails, and zcip stays up until it is stopped.
  fake(bin, 'busybox', 'case "$1" in zcip) echo "MICA_ZCIP=$MICA_ZCIP $*" >> "$CALLS.zcip"; exec sleep 30 ;; esac\necho "$*" >> "$CALLS"\ncase "$*" in "ip -4 route replace 198.51.100.0/24"* | "ip link set dev "*" mtu 99") exit 2 ;; esac')
  // The scripts write under /run/mica; the sandbox's run directory stands in for it.
  const resolv = join(box.dir, 'mica-resolv')
  const dns = join(box.dir, 'dns')
  writeFileSync(resolv, readFileSync(join(OPENRC, 'mica-resolv'), 'utf8').replaceAll('/run/mica', run).replaceAll('/var/lib/mica/dns', dns))
  const script = join(box.dir, 'mica-udhcpc')
  writeFileSync(script, readFileSync(join(OPENRC, 'mica-udhcpc'), 'utf8').replaceAll('/run/mica', run).replaceAll('/usr/lib/mica/mica-resolv', `sh ${resolv}`))
  const event = (name: string, lease: Record<string, string>): number =>
    exec(['sh', script, name], { PATH: `${bin}:${SYSTEM_PATH}`, CALLS: calls, ...lease }).code

  test('a lease configures the interface and each interface\'s servers make up resolv.conf', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth0', ip: '10.0.0.5', mask: '24', router: '10.0.0.1 10.0.0.2', dns: '10.0.0.53', domain: 'lab' })).toBe(0)
    expect(event('bound', { interface: 'eth1', ip: '10.1.0.5', dns: '10.1.0.53 10.1.0.54' })).toBe(0)
    expect(readFileSync(join(run, 'resolv.conf'), 'utf8')).toBe('search lab\nnameserver 10.0.0.53\nnameserver 10.1.0.53\nnameserver 10.1.0.54\n')
    expect(readFileSync(calls, 'utf8').split('\n')).toEqual(expect.arrayContaining([
      'ip -4 addr add 10.0.0.5/24 dev eth0',
      'ip -4 route replace default via 10.0.0.1 dev eth0',
    ]))
    // One router is the default route; the second is not.
    expect(readFileSync(calls, 'utf8')).not.toContain('via 10.0.0.2')
    // Losing a lease takes that interface's servers away.
    expect(event('deconfig', { interface: 'eth0' })).toBe(0)
    expect(readFileSync(join(run, 'resolv.conf'), 'utf8')).toBe('nameserver 10.1.0.53\nnameserver 10.1.0.54\n')
  })

  // micad's metric per interface: the stanza's `metric <n>`, which ifupdown exports as
  // IF_METRIC, or mica-wifi-client's. Two uplinks keep a default route each.
  test('IF_METRIC gives each interface\'s default route its own metric; none, no metric', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5', router: '10.8.0.1', IF_METRIC: '100' })).toBe(0)
    expect(event('renew', { interface: 'wlan0', ip: '10.2.0.5', router: '10.2.0.1', IF_METRIC: '600' })).toBe(0)
    expect(event('bound', { interface: 'eth9', ip: '10.9.0.5', router: '10.9.0.1', IF_METRIC: '' })).toBe(0)
    expect(readFileSync(calls, 'utf8').split('\n').filter(line => line.includes('route'))).toEqual([
      'ip -4 route replace default via 10.8.0.1 dev eth8 metric 100',
      'ip -4 route replace default via 10.2.0.1 dev wlan0 metric 600',
      'ip -4 route replace default via 10.9.0.1 dev eth9',
    ])
    for (const name of ['eth8', 'wlan0', 'eth9'])
      expect(event('deconfig', { interface: name })).toBe(0)
  })

  // micad's `internet: false`: the stanza's `internet 0`, which ifupdown exports as
  // IF_INTERNET. The lease's address and DNS, no default route.
  test('IF_INTERNET=0 keeps the interface off the default route; 1 or unset keeps it on', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5', router: '10.8.0.1', dns: '10.8.0.53', IF_METRIC: '100', IF_INTERNET: '0' })).toBe(0)
    expect(event('renew', { interface: 'eth8', ip: '10.8.0.5', router: '10.8.0.1', dns: '10.8.0.53', IF_METRIC: '100', IF_INTERNET: '0' })).toBe(0)
    expect(event('bound', { interface: 'eth9', ip: '10.9.0.5', router: '10.9.0.1', IF_METRIC: '110', IF_INTERNET: '1' })).toBe(0)
    expect(event('bound', { interface: 'wlan0', ip: '10.2.0.5', router: '10.2.0.1', IF_METRIC: '600' })).toBe(0)
    const lines = readFileSync(calls, 'utf8').split('\n')
    expect(lines).toEqual(expect.arrayContaining(['ip -4 addr add 10.8.0.5/24 dev eth8']))
    expect(lines.filter(line => line.includes('route'))).toEqual([
      'ip -4 route replace default via 10.9.0.1 dev eth9 metric 110',
      'ip -4 route replace default via 10.2.0.1 dev wlan0 metric 600',
    ])
    expect(readFileSync(join(run, 'resolv.d/eth8'), 'utf8')).toBe('nameserver 10.8.0.53\n')
    for (const name of ['eth8', 'eth9', 'wlan0'])
      expect(event('deconfig', { interface: name })).toBe(0)
  })

  // The interface's static routes: the stanza's route_<n>, which ifupdown exports as
  // IF_ROUTE_<n>, after the lease's address and default route, whatever IF_INTERNET says.
  test('IF_ROUTE_<n> are set in order after the default route and deleted on deconfig', () => {
    const lease = { interface: 'eth8', ip: '10.8.0.5', router: '10.8.0.1', IF_INTERNET: '0', IF_ROUTE_1: '192.168.50.0/24 via 10.8.0.254 metric 50', IF_ROUTE_2: '10.80.0.0/16', IF_ROUTE_4: '10.99.0.0/16' }
    for (const name of ['bound', 'renew']) {
      writeFileSync(calls, '')
      expect(event(name, lease)).toBe(0)
      const lines = readFileSync(calls, 'utf8').split('\n')
      expect(lines.filter(line => line.includes('route'))).toEqual([
        'ip -4 route replace 192.168.50.0/24 via 10.8.0.254 metric 50 dev eth8',
        'ip -4 route replace 10.80.0.0/16 dev eth8',
      ])
      expect(lines.indexOf('ip -4 route replace 192.168.50.0/24 via 10.8.0.254 metric 50 dev eth8')).toBeGreaterThan(lines.indexOf('ip -4 addr add 10.8.0.5/24 dev eth8'))
    }
    writeFileSync(calls, '')
    expect(event('deconfig', lease)).toBe(0)
    const lines = readFileSync(calls, 'utf8').split('\n')
    expect(lines.slice(0, 3)).toEqual([
      'ip -4 route del 192.168.50.0/24 via 10.8.0.254 metric 50 dev eth8',
      'ip -4 route del 10.80.0.0/16 dev eth8',
      'ip -4 addr flush dev eth8',
    ])
  })

  test('the default route comes before the static routes', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth9', ip: '10.9.0.5', router: '10.9.0.1', IF_METRIC: '110', IF_ROUTE_1: '10.90.0.0/16 via 10.9.0.254' })).toBe(0)
    expect(readFileSync(calls, 'utf8').split('\n').filter(line => line.includes('route'))).toEqual([
      'ip -4 route replace default via 10.9.0.1 dev eth9 metric 110',
      'ip -4 route replace 10.90.0.0/16 via 10.9.0.254 dev eth9',
    ])
    expect(event('deconfig', { interface: 'eth9' })).toBe(0)
  })

  test('no IF_ROUTE_<n>, no route beyond the default; a failing route is logged and the next one still applies', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5' })).toBe(0)
    expect(readFileSync(calls, 'utf8')).not.toContain('route')
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5', IF_ROUTE_1: '198.51.100.0/24 via 10.8.0.254', IF_ROUTE_2: '10.80.0.0/16' })).toBe(0)
    expect(readFileSync(calls, 'utf8').split('\n').filter(line => line.includes('route'))).toEqual([
      'ip -4 route replace 198.51.100.0/24 via 10.8.0.254 dev eth8',
      'logger -t mica-udhcpc route 198.51.100.0/24 via 10.8.0.254 dev eth8 failed',
      'ip -4 route replace 10.80.0.0/16 dev eth8',
    ])
    expect(event('deconfig', { interface: 'eth8' })).toBe(0)
  })

  test('the default network asks udhcpc for the MTU', () => {
    const network = readFileSync(resolve(import.meta.dir, '../../debs/mica-openrc/payload/etc/init.d/mica-network'), 'utf8')
    expect(network).toContain('udhcpc_opts -b -S -O mtu\\n')
  })

  // Option 26: the link takes the lease's MTU before its address; no MTU, no change.
  test('the lease\'s mtu is set on the link; none leaves it; a refused one is logged', () => {
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5', mtu: '1460' })).toBe(0)
    let lines = readFileSync(calls, 'utf8').split('\n')
    expect(lines.indexOf('ip link set dev eth8 mtu 1460')).toBeGreaterThanOrEqual(0)
    expect(lines.indexOf('ip link set dev eth8 mtu 1460')).toBeLessThan(lines.indexOf('ip -4 addr add 10.8.0.5/24 dev eth8'))
    writeFileSync(calls, '')
    expect(event('renew', { interface: 'eth8', ip: '10.8.0.5' })).toBe(0)
    expect(readFileSync(calls, 'utf8')).not.toContain('mtu')
    writeFileSync(calls, '')
    expect(event('bound', { interface: 'eth8', ip: '10.8.0.5', mtu: '99' })).toBe(0)
    lines = readFileSync(calls, 'utf8').split('\n')
    expect(lines).toEqual(expect.arrayContaining(['logger -t mica-udhcpc mtu 99 on eth8 failed', 'ip -4 addr add 10.8.0.5/24 dev eth8']))
    expect(event('deconfig', { interface: 'eth8' })).toBe(0)
  })

  // No DHCP server: a link-local address from BusyBox zcip until a lease comes.
  test('leasefail starts zcip once on the interface; bound stops it', () => {
    const zcipCalls = `${calls}.zcip`
    const pidfile = `${run}-zcip.eth7.pid`
    writeFileSync(zcipCalls, '')
    const started = (): string[] => {
      for (let i = 0; i < 50 && readFileSync(zcipCalls, 'utf8') === ''; i++)
        Bun.sleepSync(20)
      return readFileSync(zcipCalls, 'utf8').split('\n').filter(Boolean)
    }
    expect(event('leasefail', { interface: 'eth7' })).toBe(0)
    expect(started()).toEqual(['MICA_ZCIP=1 zcip -f eth7 /usr/lib/mica/mica-udhcpc'])
    const pid = Number(readFileSync(pidfile, 'utf8'))
    expect(() => process.kill(pid, 0)).not.toThrow()
    // udhcpc goes on asking, and each failure runs leasefail again: the same zcip stays.
    expect(event('leasefail', { interface: 'eth7' })).toBe(0)
    Bun.sleepSync(200)
    expect(started()).toHaveLength(1)
    expect(Number(readFileSync(pidfile, 'utf8'))).toBe(pid)
    // A lease stops it and takes its pid file away.
    expect(event('bound', { interface: 'eth7', ip: '10.7.0.5' })).toBe(0)
    // Stopped is gone or a zombie: nothing in the test container reaps an orphan.
    const alive = (): boolean => existsSync(`/proc/${pid}/stat`) && !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    for (let i = 0; i < 50 && alive(); i++)
      Bun.sleepSync(20)
    expect(alive()).toBe(false)
    expect(existsSync(pidfile)).toBe(false)
    expect(event('deconfig', { interface: 'eth7' })).toBe(0)
  })

  test('zcip\'s events: the link-local address with its subnet route, and no default route', () => {
    writeFileSync(calls, '')
    const zcip = (name: string, env: Record<string, string> = {}): number => event(name, { MICA_ZCIP: '1', interface: 'eth7', ...env })
    expect(zcip('init')).toBe(0)
    expect(zcip('config', { ip: '169.254.10.20' })).toBe(0)
    expect(zcip('deconfig', { ip: '169.254.10.20' })).toBe(0)
    expect(readFileSync(calls, 'utf8').split('\n').filter(Boolean)).toEqual([
      'ip link set eth7 up',
      'ip -4 addr add 169.254.10.20/16 dev eth7 scope link',
      'ip -4 addr del 169.254.10.20/16 dev eth7',
    ])
  })

  // micad's global DNS: resolv.global on DATA, while it exists, is resolv.conf alone.
  test('global, while it exists, makes up resolv.conf alone, through every lease change', () => {
    const resolvers = join(run, 'resolv.d')
    expect(event('bound', { interface: 'eth0', ip: '10.0.0.5', dns: '10.0.0.53' })).toBe(0)
    mkdirSync(dns, { recursive: true })
    writeFileSync(join(dns, 'resolv.global'), 'nameserver 9.9.9.9\n')
    // A file a writer stages under a dot name is never read.
    writeFileSync(join(resolvers, '.global.new'), 'nameserver 1.1.1.1\n')
    expect(exec(['sh', resolv], { PATH: SYSTEM_PATH }).code).toBe(0)
    expect(readFileSync(join(run, 'resolv.conf'), 'utf8')).toBe('nameserver 9.9.9.9\n')
    expect(event('renew', { interface: 'eth0', ip: '10.0.0.5', dns: '10.0.0.54' })).toBe(0)
    expect(readFileSync(join(run, 'resolv.conf'), 'utf8')).toBe('nameserver 9.9.9.9\n')
    rmSync(join(dns, 'resolv.global'))
    rmSync(join(resolvers, '.global.new'))
    expect(exec(['sh', resolv], { PATH: SYSTEM_PATH }).code).toBe(0)
    expect(readFileSync(join(run, 'resolv.conf'), 'utf8')).toBe('nameserver 10.0.0.54\nnameserver 10.1.0.53\nnameserver 10.1.0.54\n')
    // No temporary file is left beside it.
    expect(readdirSync(run).sort()).toEqual(['resolv.conf', 'resolv.d'])
  })

  // micad's uplink order: /run/mica/resolv.order names interfaces, the active uplink
  // first; their files lead, the rest follow by name as without it.
  test('the order file puts the named interfaces first; the rest follow by name', () => {
    const own = join(box.dir, 'order-run')
    const resolvers = join(own, 'resolv.d')
    const script = join(box.dir, 'mica-resolv-order')
    writeFileSync(script, readFileSync(join(OPENRC, 'mica-resolv'), 'utf8').replaceAll('/run/mica', own).replaceAll('/var/lib/mica/dns', join(box.dir, 'order-dns')))
    mkdirSync(resolvers, { recursive: true })
    for (const name of ['eth0', 'eth1', 'wlan0', 'wwan0'])
      writeFileSync(join(resolvers, name), `nameserver ${name}\n`)
    const conf = (): string => {
      expect(exec(['sh', script], { PATH: SYSTEM_PATH }).code).toBe(0)
      return readFileSync(join(own, 'resolv.conf'), 'utf8')
    }
    const order = (text: string): void => writeFileSync(join(own, 'resolv.order'), text)
    // No order file: by name.
    expect(conf()).toBe('nameserver eth0\nnameserver eth1\nnameserver wlan0\nnameserver wwan0\n')
    // The active uplink first, a down one last; the unnamed by name between.
    order('wwan0\neth0\n')
    expect(conf()).toBe('nameserver wwan0\nnameserver eth0\nnameserver eth1\nnameserver wlan0\n')
    // A name without a file (an uplink with no lease yet), a name twice, and lines that
    // are no interface name -- a path, a dot name, a command, blanks, two words -- are
    // skipped; the file is never run. A last line without its newline still counts.
    order('usb0\n../etc/passwd\n.global.new\n$(touch ' + join(own, 'ran') + ')\n  \nwlan0\nwlan0\neth1 x\neth1')
    expect(conf()).toBe('nameserver wlan0\nnameserver eth1\nnameserver eth0\nnameserver wwan0\n')
    expect(existsSync(join(own, 'ran'))).toBe(false)
    // micad's lines are resolv.d file names: per uplink 00-<interface>, its own declared
    // servers, then <interface>, the lease's or the static stanza's.
    writeFileSync(join(resolvers, '00-wwan0'), 'nameserver 00-wwan0\n')
    writeFileSync(join(resolvers, '00-eth0'), 'nameserver 00-eth0\n')
    order('00-wwan0\nwwan0\n00-eth0\neth0\n')
    expect(conf()).toBe('nameserver 00-wwan0\nnameserver wwan0\nnameserver 00-eth0\nnameserver eth0\nnameserver eth1\nnameserver wlan0\n')
    // A name of up to 18 bytes counts: 00- and the longest interface name, 15 bytes.
    // A longer one is no resolv.d name and is skipped.
    const long = `00-${'w'.repeat(15)}`
    const longer = `${long}x`
    writeFileSync(join(resolvers, long), `nameserver ${long}\n`)
    writeFileSync(join(resolvers, longer), `nameserver ${longer}\n`)
    order(`${longer}\n${long}\neth0\n`)
    expect(conf()).toBe(`nameserver ${long}\nnameserver eth0\nnameserver 00-eth0\nnameserver 00-wwan0\nnameserver ${longer}\nnameserver eth1\nnameserver wlan0\nnameserver wwan0\n`)
    rmSync(join(resolvers, long))
    rmSync(join(resolvers, longer))
    // Global DNS is resolv.conf alone, whatever the order.
    mkdirSync(join(box.dir, 'order-dns'), { recursive: true })
    writeFileSync(join(box.dir, 'order-dns', 'resolv.global'), 'nameserver 9.9.9.9\n')
    expect(conf()).toBe('nameserver 9.9.9.9\n')
  })

  test('with no file at all, resolv.conf is empty', () => {
    const empty = join(box.dir, 'empty-run')
    const script = join(box.dir, 'mica-resolv-empty')
    writeFileSync(script, readFileSync(join(OPENRC, 'mica-resolv'), 'utf8').replaceAll('/run/mica', empty))
    expect(exec(['sh', script], { PATH: SYSTEM_PATH }).code).toBe(0)
    expect(readFileSync(join(empty, 'resolv.conf'), 'utf8')).toBe('')
  })
})

// mica-wifi's station hands micad's `metric` of /var/lib/mica/wifi/client.env to udhcpc,
// and so to mica-udhcpc, as IF_METRIC.
describe('mica-wifi-client', () => {
  const bin = join(box.dir, 'wifi-bin')
  const calls = join(box.dir, 'wifi-calls')
  const env = join(box.dir, 'wifi-client.env')
  fake(bin, 'start-stop-daemon', 'exit 0')
  fake(bin, 'busybox', 'echo "IF_METRIC=${IF_METRIC-unset} $*" >> "$CALLS"')
  const script = join(box.dir, 'mica-wifi-client')
  writeFileSync(script, readFileSync(resolve(import.meta.dir, '../../debs/mica-wifi/mica-wifi-client.openrc'), 'utf8').replaceAll('/var/lib/mica/wifi/client.env', env))
  const start = (): string => {
    writeFileSync(calls, '')
    expect(exec(['sh', '-c', `ebegin() { :; }; eend() { return $1; }; eerror() { :; }; . ${script}; start`], { PATH: `${bin}:${SYSTEM_PATH}`, CALLS: calls }).code).toBe(0)
    return readFileSync(calls, 'utf8')
  }

  test('udhcpc runs with IF_METRIC from the file\'s metric, empty without one', () => {
    writeFileSync(env, 'interface=wlan0\nconfig=/tmp/wpa.conf\nmetric=600\n')
    expect(start()).toBe('IF_METRIC=600 udhcpc -b -S -R -O mtu -i wlan0 -p /run/mica-wifi-client.dhcp.pid -s /usr/lib/mica/mica-udhcpc\n')
    writeFileSync(env, 'interface=wlan0\nconfig=/tmp/wpa.conf\n')
    expect(start()).toBe('IF_METRIC= udhcpc -b -S -R -O mtu -i wlan0 -p /run/mica-wifi-client.dhcp.pid -s /usr/lib/mica/mica-udhcpc\n')
  })
})

describe('mica-ntpd', () => {
  const run = join(box.dir, 'ntpd-run')
  // The service reads /var/lib/mica/time/ntpd.conf; the sandbox's directory stands in for it.
  const script = join(box.dir, 'mica-ntpd')
  writeFileSync(script, readFileSync(resolve(OPENRC, '../../../etc/init.d/mica-ntpd'), 'utf8').replaceAll('/var/lib/mica/time', run))
  const args = (): string => exec(['sh', '-c', `. ${script}; start_pre; echo "$command_args"`], { PATH: SYSTEM_PATH }).out.trim()

  test('runs on the servers micad renders, or on Debian\'s pool when it has rendered none', () => {
    rmSync(run, { recursive: true, force: true })
    expect(args()).toBe('ntpd -n -p 0.debian.pool.ntp.org -p 1.debian.pool.ntp.org -p 2.debian.pool.ntp.org -p 3.debian.pool.ntp.org')
    mkdirSync(run, { recursive: true })
    writeFileSync(join(run, 'ntpd.conf'), 'ntp_servers="time.example ntp.example"\n')
    expect(args()).toBe('ntpd -n -p time.example -p ntp.example')
  })
})

// Runlevel membership is payload: the postinst removes the links no package owns --
// what openrc's and update-rc.d's scripts imported -- and keeps every owned one,
// whichever package owns it.
describe('mica-openrc postinst', () => {
  const runlevels = join(box.dir, 'runlevels')
  const bin = join(box.dir, 'postinst-bin')
  const script = join(box.dir, 'postinst')
  writeFileSync(script, readFileSync(resolve(OPENRC, '../../../../postinst'), 'utf8').replaceAll('/etc/runlevels', runlevels))
  // dpkg-query -S: owned when the path is listed in $OWNED.
  fake(bin, 'dpkg-query', '[ "$1" = -S ] && grep -qxF "$2" "$OWNED"')

  test('removes unowned links and keeps owned ones and cgroups', () => {
    const owned = join(box.dir, 'owned')
    const links: Record<string, string[]> = { sysinit: ['mica-kernfs', 'cgroups'], boot: ['mica-dbus', 'dbus'], default: ['micad', 'bluetooth', 'mica-stale'] }
    for (const [runlevel, names] of Object.entries(links)) {
      mkdirSync(join(runlevels, runlevel), { recursive: true })
      for (const name of names)
        writeFileSync(join(runlevels, runlevel, name), '')
    }
    writeFileSync(owned, ['sysinit/mica-kernfs', 'boot/mica-dbus', 'default/micad'].map(link => join(runlevels, link)).join('\n') + '\n')
    expect(exec(['sh', script, 'configure'], { PATH: `${bin}:${SYSTEM_PATH}`, OWNED: owned }).code).toBe(0)
    const left = (runlevel: string): string[] => readdirSync(join(runlevels, runlevel)).sort()
    expect(left('sysinit')).toEqual(['cgroups', 'mica-kernfs'])
    expect(left('boot')).toEqual(['mica-dbus'])
    expect(left('default')).toEqual(['micad'])
  })
})

// mica-kernfs and mica-data-layout's start, sourced with OpenRC's helpers and the
// commands they run stubbed: what they mount and check.
describe('the boot services of mica-openrc', () => {
  const INIT_D = resolve(OPENRC, '../../../etc/init.d')
  const calls = join(box.dir, 'boot-calls')
  const start = (service: string, stubs: string, text = readFileSync(join(INIT_D, service), 'utf8')): string => {
    const script = join(box.dir, service)
    writeFileSync(script, text)
    writeFileSync(calls, '')
    const code = exec(['sh', '-c', `. ${script}; ebegin() { :; }; eend() { return \${1:-0}; }; einfo() { :; }; ${stubs}; start`], { PATH: SYSTEM_PATH, CALLS: calls }).code
    expect(code).toBe(0)
    return readFileSync(calls, 'utf8')
  }

  test('mica-kernfs mounts securityfs only where the kernel has it', () => {
    const filesystems = join(box.dir, 'filesystems')
    const text = readFileSync(join(INIT_D, 'mica-kernfs'), 'utf8').replaceAll('/proc/filesystems', filesystems)
    const stubs = 'mount_if() { echo "$1" >> "$CALLS"; }; hostname() { :; }'
    writeFileSync(filesystems, 'nodev\tsysfs\nnodev\tdevtmpfs\nnodev\tmqueue\n')
    expect(start('mica-kernfs', stubs, text)).not.toContain('securityfs')
    writeFileSync(filesystems, 'nodev\tsysfs\nnodev\tsecurityfs\n')
    expect(start('mica-kernfs', stubs, text)).toContain('securityfs')
  })

  // mica-core's runkit has mounted DATA before the init runs: the check skips it.
  test('mica-data-layout checks only the file systems not yet mounted', () => {
    const text = readFileSync(join(INIT_D, 'mica-data-layout'), 'utf8').replaceAll('/usr/lib/mica/mica-data-layout', 'true')
    expect(start('mica-data-layout', 'fsck() { echo "fsck $*" >> "$CALLS"; }; mount() { :; }', text)).toContain('fsck -A -M -T -R -a')
  })
  // The runkit leaves the hardware watchdog armed: the feeder runs in sysinit, once
  // mdev has populated /dev, so DATA's grow, check and resize in boot are fed.
  test('mica-watchdog starts in sysinit, after mica-mdev (which provides dev)', () => {
    const text = readFileSync(join(INIT_D, 'mica-watchdog'), 'utf8')
    expect(/depend\(\) \{([^}]*)\}/.exec(text)?.[1]).toBe('\n    need dev\n')
    const runlevels = resolve(INIT_D, '../runlevels')
    expect(readlinkSync(join(runlevels, 'sysinit/mica-watchdog'))).toBe('/etc/init.d/mica-watchdog')
    expect(existsSync(join(runlevels, 'boot/mica-watchdog'))).toBe(false)
  })

  // The runkit names the device it armed in /run/mica/watchdog.env; without it, or
  // with anything but a /dev/watchdog<N> there, the feeder takes /dev/watchdog.
  test('mica-watchdog feeds the device the runkit armed, or /dev/watchdog', () => {
    const env = join(box.dir, 'watchdog.env')
    const text = readFileSync(join(INIT_D, 'mica-watchdog'), 'utf8').replaceAll('/run/mica/watchdog.env', env)
    const stubs = 'char_device() { case "$1" in /dev/watchdog | /dev/watchdog1) return 0 ;; esac; return 1; }; default_start() { echo "$command_args" >> "$CALLS"; }'
    rmSync(env, { force: true })
    expect(start('mica-watchdog', stubs, text)).toBe('watchdog -F -T 90 -t 30 /dev/watchdog\n')
    writeFileSync(env, '# written by the runkit\nWATCHDOG_DEVICE=/dev/watchdog1\n')
    expect(start('mica-watchdog', stubs, text)).toBe('watchdog -F -T 90 -t 30 /dev/watchdog1\n')
    for (const device of ['/dev/sda', '/tmp/watchdog1', '/dev/watchdog1;reboot', '']) {
      writeFileSync(env, `WATCHDOG_DEVICE=${device}\n`)
      expect([device, start('mica-watchdog', stubs, text)]).toEqual([device, 'watchdog -F -T 90 -t 30 /dev/watchdog\n'])
    }
    // A device the runkit names but the root does not have: no feeder, as without any.
    writeFileSync(env, 'WATCHDOG_DEVICE=/dev/watchdog2\n')
    expect(start('mica-watchdog', stubs, text)).toBe('')
  })
})
