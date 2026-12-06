// mica-unit, the user's services on DATA state: mica-systemd's against a fake
// systemctl over a fixture unit directory, mica-openrc's against a fake rc-service
// over a fixture /usr/local/etc; mica-local and mica-mounts' bind of that directory.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, test } from 'bun:test'
import { exec, fake, sandbox, SYSTEM_PATH, SYSTEMD_PAYLOAD } from './harness.ts'

const OPENRC_PAYLOAD = resolve(import.meta.dir, '../../debs/mica-openrc/payload')
const box = sandbox('unit')
afterAll(box.done)

const TAILSCALED = '[Unit]\nDescription=Tailscale node agent\n\n[Service]\nExecStart=/srv/tailscaled/tailscaled\n\n[Install]\nWantedBy=multi-user.target\n'

interface Case { dir: string, units: string, shipped: string, bin: string, calls: string, src: string }

function newCase(name: string, tool: 'systemctl' | 'rc-service'): Case {
  const dir = join(box.dir, name)
  rmSync(dir, { recursive: true, force: true })
  const c = { dir, units: join(dir, 'units'), shipped: join(dir, 'shipped'), bin: join(dir, 'bin'), calls: join(dir, 'calls'), src: join(dir, 'src') }
  for (const path of [c.units, c.shipped, c.src])
    mkdirSync(path, { recursive: true })
  writeFileSync(c.calls, '')
  fake(c.bin, tool, `echo "${tool} $*" >> "$CALLS"`)
  return c
}

const calls = (c: Case): string[] => readFileSync(c.calls, 'utf8').split('\n').filter(Boolean)
const link = (path: string): string | undefined => existsSync(path) || lstatExists(path) ? readlinkSync(path) : undefined
function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  }
  catch {
    return false
  }
}

describe('mica-unit for systemd', () => {
  const script = join(SYSTEMD_PAYLOAD, 'usr/lib/mica/mica-unit')
  const unit = (c: Case, ...args: string[]): { code: number, out: string } =>
    exec(['sh', script, ...args], { PATH: `${c.bin}:${SYSTEM_PATH}`, CALLS: c.calls, MICA_UNIT_DIR: c.units, MICA_UNIT_SHIPPED: c.shipped })
  const source = (c: Case, name: string, text: string): string => {
    writeFileSync(join(c.src, name), text)
    return join(c.src, name)
  }

  test('installs a unit into the DATA directory and enables it by its [Install] section', () => {
    const c = newCase('systemd-enable', 'systemctl')
    expect(unit(c, 'install', source(c, 'tailscaled.service', TAILSCALED)).code).toBe(0)
    expect(readFileSync(join(c.units, 'tailscaled.service'), 'utf8')).toBe(TAILSCALED)
    expect(statSync(join(c.units, 'tailscaled.service')).mode & 0o777).toBe(0o644)
    expect(unit(c, 'enable', '--now', 'tailscaled').code).toBe(0)
    expect(link(join(c.units, 'multi-user.target.wants/tailscaled.service'))).toBe('../tailscaled.service')
    expect(calls(c)).toEqual(['systemctl daemon-reload', 'systemctl daemon-reload', 'systemctl start tailscaled.service'])
  })

  test('links RequiredBy= and Alias= too, and an instance of a template', () => {
    const c = newCase('systemd-links', 'systemctl')
    unit(c, 'install', source(c, 'relay.service', '[Service]\nExecStart=/srv/relay\n[Install]\nRequiredBy=network.target\nAlias=relayd.service\nWantedBy=multi-user.target timers.target\n'))
    expect(unit(c, 'enable', 'relay.service').code).toBe(0)
    expect(link(join(c.units, 'network.target.requires/relay.service'))).toBe('../relay.service')
    expect(link(join(c.units, 'multi-user.target.wants/relay.service'))).toBe('../relay.service')
    expect(link(join(c.units, 'timers.target.wants/relay.service'))).toBe('../relay.service')
    expect(link(join(c.units, 'relayd.service'))).toBe('relay.service')
    unit(c, 'install', source(c, 'tunnel@.service', '[Service]\nExecStart=/srv/tunnel %i\n[Install]\nWantedBy=multi-user.target\n'))
    expect(unit(c, 'enable', 'tunnel@eu').code).toBe(0)
    expect(link(join(c.units, 'multi-user.target.wants/tunnel@eu.service'))).toBe('../tunnel@.service')
  })

  test('disables, stops and removes what it enabled', () => {
    const c = newCase('systemd-disable', 'systemctl')
    unit(c, 'install', source(c, 'tailscaled.service', TAILSCALED))
    unit(c, 'enable', 'tailscaled')
    writeFileSync(c.calls, '')
    expect(unit(c, 'disable', '--now', 'tailscaled').code).toBe(0)
    expect(lstatExists(join(c.units, 'multi-user.target.wants/tailscaled.service'))).toBe(false)
    expect(existsSync(join(c.units, 'tailscaled.service'))).toBe(true)
    expect(calls(c)).toEqual(['systemctl stop tailscaled.service', 'systemctl daemon-reload'])
    unit(c, 'enable', 'tailscaled')
    writeFileSync(c.calls, '')
    expect(unit(c, 'remove', 'tailscaled').code).toBe(0)
    expect(existsSync(join(c.units, 'tailscaled.service'))).toBe(false)
    expect(lstatExists(join(c.units, 'multi-user.target.wants/tailscaled.service'))).toBe(false)
    expect(calls(c)).toEqual(['systemctl stop tailscaled.service', 'systemctl daemon-reload'])
  })

  test('lists the installed units and whether each is enabled', () => {
    const c = newCase('systemd-list', 'systemctl')
    unit(c, 'install', source(c, 'tailscaled.service', TAILSCALED), source(c, 'idle.service', TAILSCALED))
    unit(c, 'enable', 'tailscaled')
    expect(unit(c, 'list').out).toBe('idle.service\tdisabled\ntailscaled.service\tenabled\n')
  })

  // A Mica unit cannot be shadowed or masked from DATA: the root's own units keep
  // their meaning across every update.
  test('refuses a name the root ships, a unit with no [Install] and a name that is no unit', () => {
    const c = newCase('systemd-refusals', 'systemctl')
    writeFileSync(join(c.shipped, 'micad.service'), '')
    const shipped = unit(c, 'install', source(c, 'micad.service', TAILSCALED))
    expect(shipped.code).not.toBe(0)
    expect(shipped.out).toContain('micad.service is shipped by the root')
    expect(existsSync(join(c.units, 'micad.service'))).toBe(false)
    unit(c, 'install', source(c, 'shadow.service', '[Service]\nExecStart=/srv/x\n[Install]\nAlias=micad.service\n'))
    expect(unit(c, 'enable', 'shadow').out).toContain('micad.service is shipped by the root')
    expect(lstatExists(join(c.units, 'micad.service'))).toBe(false)
    unit(c, 'install', source(c, 'bare.service', '[Service]\nExecStart=/srv/x\n'))
    expect(unit(c, 'enable', 'bare').out).toContain('bare.service has no WantedBy=, RequiredBy= or Alias=')
    expect(unit(c, 'install', source(c, 'notes.txt', 'x')).out).toContain('notes.txt is not a unit name')
    expect(unit(c, 'enable', 'absent').out).toContain('absent.service is not installed')
    expect(unit(c, 'frobnicate').code).toBe(2)
    expect(calls(c)).not.toContain('systemctl start micad.service')
  })
})

// The tool behind the operator's `mica unit` (core's /usr/bin/mica), off PATH under
// both inits.
test('mica-unit lives in /usr/lib/mica, not on PATH', () => {
  for (const payload of [SYSTEMD_PAYLOAD, OPENRC_PAYLOAD]) {
    expect(statSync(join(payload, 'usr/lib/mica/mica-unit')).mode & 0o111).toBe(0o111)
    expect(existsSync(join(payload, 'usr/sbin/mica-unit'))).toBe(false)
  }
})

// At boot the units on DATA are loaded once their bind is up, after micad, as
// before, but never needing it: a user service starts even when micad does not.
test('mica-load-extensions orders after micad without requiring it', () => {
  const service = readFileSync(join(SYSTEMD_PAYLOAD, 'etc/systemd/system/mica-load-extensions.service'), 'utf8')
  expect(service).toMatch(/^After=.*\bmicad\.service\b/m)
  expect(service).not.toMatch(/^(Requires|BindsTo|Requisite)=.*micad/m)
  expect(service).toMatch(/^Requires=usr-local-lib-systemd-system\.mount$/m)
})

const SCRIPT = '#!/sbin/openrc-run\ncommand=/srv/tailscaled/tailscaled\ncommand_background=yes\npidfile=/run/tailscaled.pid\n'

describe('mica-unit for OpenRC', () => {
  const script = join(OPENRC_PAYLOAD, 'usr/lib/mica/mica-unit')
  const unit = (c: Case, ...args: string[]): { code: number, out: string } =>
    exec(['sh', script, ...args], { PATH: `${c.bin}:${SYSTEM_PATH}`, CALLS: c.calls, MICA_UNIT_DIR: c.units, MICA_UNIT_SHIPPED: c.shipped })
  const source = (c: Case, name: string, text: string): string => {
    writeFileSync(join(c.src, name), text)
    return join(c.src, name)
  }

  test('installs a script and its conf.d file, and enables it for every boot', () => {
    const c = newCase('openrc-enable', 'rc-service')
    expect(unit(c, 'install', source(c, 'tailscaled', SCRIPT)).code).toBe(0)
    expect(unit(c, 'install', '--conf', source(c, 'tailscaled.conf', 'command_args="--state=/srv/tailscaled/state"\n')).code).toBe(0)
    expect(statSync(join(c.units, 'init.d/tailscaled')).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(c.units, 'conf.d/tailscaled'), 'utf8')).toContain('command_args')
    expect(unit(c, 'enable', '--now', 'tailscaled').code).toBe(0)
    expect(link(join(c.units, 'enabled/tailscaled'))).toBe('../init.d/tailscaled')
    expect(calls(c)).toEqual(['rc-service tailscaled start'])
  })

  test('disables, stops and removes what it enabled, and lists the rest', () => {
    const c = newCase('openrc-disable', 'rc-service')
    unit(c, 'install', source(c, 'tailscaled', SCRIPT), source(c, 'idle', SCRIPT))
    unit(c, 'enable', 'tailscaled')
    expect(unit(c, 'list').out).toBe('idle\tdisabled\ntailscaled\tenabled\n')
    expect(unit(c, 'disable', '--now', 'tailscaled').code).toBe(0)
    expect(lstatExists(join(c.units, 'enabled/tailscaled'))).toBe(false)
    expect(existsSync(join(c.units, 'init.d/tailscaled'))).toBe(true)
    unit(c, 'enable', 'tailscaled')
    writeFileSync(c.calls, '')
    expect(unit(c, 'remove', 'tailscaled').code).toBe(0)
    expect(existsSync(join(c.units, 'init.d/tailscaled'))).toBe(false)
    expect(lstatExists(join(c.units, 'enabled/tailscaled'))).toBe(false)
    expect(calls(c)).toEqual(['rc-service tailscaled stop'])
  })

  test('refuses a name the root ships and a file that is no openrc-run script', () => {
    const c = newCase('openrc-refusals', 'rc-service')
    writeFileSync(join(c.shipped, 'micad'), '')
    const shipped = unit(c, 'install', source(c, 'micad', SCRIPT))
    expect(shipped.code).not.toBe(0)
    expect(shipped.out).toContain('micad is shipped by the root')
    expect(existsSync(join(c.units, 'init.d/micad'))).toBe(false)
    expect(unit(c, 'install', source(c, 'plain', '#!/bin/sh\nexec /srv/x\n')).out).toContain('plain is not an openrc-run script')
    expect(unit(c, 'enable', 'absent').out).toContain('absent is not installed')
    expect(unit(c, 'frobnicate').code).toBe(2)
  })
})

describe('mica-local', () => {
  const text = readFileSync(join(OPENRC_PAYLOAD, 'etc/init.d/mica-local'), 'utf8')

  // In the default runlevel, after micad's bus: a user service starts even when micad
  // does not.
  test('starts every enabled script, after the bus and never needing micad', () => {
    const c = newCase('local-start', 'rc-service')
    mkdirSync(join(c.units, 'enabled'), { recursive: true })
    mkdirSync(join(c.units, 'init.d'), { recursive: true })
    for (const name of ['beta', 'alpha']) {
      writeFileSync(join(c.units, 'init.d', name), SCRIPT)
      Bun.spawnSync(['ln', '-s', `../init.d/${name}`, join(c.units, 'enabled', name)])
    }
    const script = join(c.dir, 'mica-local')
    writeFileSync(script, text)
    const ran = exec(['sh', '-c', `. ${script}; ebegin() { :; }; eend() { return \${1:-0}; }; ewarn() { echo "$*"; }; start`], { PATH: `${c.bin}:${SYSTEM_PATH}`, CALLS: c.calls, MICA_UNIT_DIR: c.units })
    expect(ran.code).toBe(0)
    expect(calls(c)).toEqual(['rc-service alpha start', 'rc-service beta start'])
    expect(/depend\(\) \{([^}]*)\}/.exec(text)?.[1]).not.toMatch(/need[^\n]*micad/)
    expect(readlinkSync(join(OPENRC_PAYLOAD, 'etc/runlevels/default/mica-local'))).toBe('/etc/init.d/mica-local')
  })
})

describe('mica-mounts', () => {
  // The user's scripts live on DATA state, bound over /usr/local/etc, which librc
  // searches after /etc for init.d and conf.d.
  test('binds DATA/state/openrc-local over /usr/local/etc, and unbinds it at shutdown', () => {
    const c = newCase('mounts', 'rc-service')
    const state = join(c.dir, 'openrc-local')
    const text = readFileSync(join(OPENRC_PAYLOAD, 'etc/init.d/mica-mounts'), 'utf8').replaceAll('/mnt/data/state/openrc-local', state)
    const script = join(c.dir, 'mica-mounts')
    writeFileSync(script, text.replaceAll('/usr/lib/mica/mica-hosts', 'mica_hosts').replaceAll('/usr/lib/mica/mica-accounts', 'mica_accounts'))
    const stubs = 'bind() { echo "bind $*" >> "$CALLS"; }; mount() { :; }; seed() { :; }; hostname() { echo "hostname $*" >> "$CALLS"; }; mica_hosts() { echo mica-hosts >> "$CALLS"; }; mica_accounts() { echo "mica-accounts $*" >> "$CALLS"; }; tmpfiles() { :; }'
    const ran = exec(['sh', '-c', `. ${script}; ebegin() { :; }; eend() { return \${1:-0}; }; ${stubs}; start`], { PATH: SYSTEM_PATH, CALLS: c.calls })
    expect(ran.code).toBe(0)
    expect(calls(c)).toContain(`bind ${state} /usr/local/etc`)
    for (const leaf of ['init.d', 'conf.d', 'enabled'])
      expect(statSync(join(state, leaf)).isDirectory()).toBe(true)
    expect(text).toMatch(/^unbinds="[^"]*\/var \/usr\/local\/etc \/etc\/hostname/m)
    // /run/mica/hosts is written once the persisted hostname is applied, before the
    // services after mica-mounts resolve a name.
    const order = calls(c)
    expect(order.indexOf('mica-hosts')).toBe(order.indexOf('hostname -F /etc/hostname') + 1)
    // The accounts are bound next, before the user's services and the var tree.
    expect(order.indexOf('mica-accounts build')).toBe(order.indexOf('mica-hosts') + 1)
  })

  // At shutdown: the processes holding DATA named, TERM to them and their parents,
  // KILL to what is left, each for a time and not a number of rounds, then the
  // unbinds; a bind that stays, or DATA not left read-only, fails the stop.
  describe('stop', () => {
    const c = newCase('mounts-stop', 'rc-service')
    const proc = join(c.dir, 'proc')
    const bin = join(c.dir, 'stop-bin')
    const script = join(c.dir, 'mica-mounts-stop')
    writeFileSync(script, readFileSync(join(OPENRC_PAYLOAD, 'etc/init.d/mica-mounts'), 'utf8').replaceAll('/proc/', `${proc}/`))
    // logger is run under timeout, so it is a program here.
    fake(bin, 'logger', 'echo "logger $*" >> "$CALLS"')
    // A process: its comm, parent, cwd and open files (symbolic links, as in /proc).
    const process = (pid: number, comm: string, ppid: number, cwd: string, fds: string[] = []): void => {
      const dir = join(proc, String(pid))
      mkdirSync(join(dir, 'fd'), { recursive: true })
      writeFileSync(join(dir, 'comm'), `${comm}\n`)
      writeFileSync(join(dir, 'status'), `Name:\t${comm}\nPPid:\t${ppid}\n`)
      symlinkSync(cwd, join(dir, 'cwd'))
      symlinkSync('/', join(dir, 'root'))
      fds.forEach((target, fd) => symlinkSync(target, join(dir, 'fd', String(fd))))
    }
    // /var, /var/lib/mica and /mnt/data are mounted. kill records and ends a process,
    // except a stubborn one on TERM and an immortal one ever; a process whose parent
    // is a supervise-daemon that lives on is started again as <pid + 100>. sleep moves
    // the clock (/proc/uptime) on by its time. umount and mount fail as $FAIL says.
    const stubs = [
      'mountinfo() { [ "$1" = -q ] && shift; case " /var /var/lib/mica /mnt/data " in *" $1 "*) return 0 ;; esac; return 1; }',
      'kill() {',
      '  echo "kill $*" >> "$CALLS"; signal=$2; shift 2; gone=',
      '  for pid; do',
      '    [ -d "$PROC/$pid" ] || continue',
      '    case "$(cat "$PROC/$pid/comm"):$signal" in stubborn:TERM | immortal:*) continue ;; esac',
      '    gone="$gone $pid"',
      '  done',
      '  for pid in $gone; do',
      '    parent=$(awk \'/^PPid:/ { print $2 }\' "$PROC/$pid/status")',
      '    case " $gone " in *" $parent "*) ;; *) if [ "$(cat "$PROC/$parent/comm" 2>/dev/null)" = supervise-daemon ]; then cp -a "$PROC/$pid" "$PROC/$((pid + 100))"; fi ;; esac',
      '    rm -rf "${PROC:?}/$pid"',
      '  done',
      '}',
      'sleep() { awk -v by="$1" \'{ printf "%.1f 0\\n", $1 + by }\' "$PROC/uptime" > "$PROC/uptime.new" && mv "$PROC/uptime.new" "$PROC/uptime"; }',
      'umount() { echo "umount $*" >> "$CALLS"; [ "$FAIL" != umount ]; }',
      'mount() { echo "mount $*" >> "$CALLS"; [ "$FAIL" != mount ]; }',
      'sync() { :; }; ebegin() { echo "ebegin $*"; }; eend() { echo "eend $*"; return "$1"; }',
    ].join('\n')
    const stop = (fail = ''): { code: number, out: string } => {
      writeFileSync(c.calls, '')
      return exec(['sh', '-c', `. ${script}\n${stubs}\nstop`], { PATH: `${bin}:${SYSTEM_PATH}`, CALLS: c.calls, PROC: proc, FAIL: fail })
    }
    const kills = (): string[] => calls(c).filter(line => line.startsWith('kill '))
    const clock = (): number => Number(readFileSync(join(proc, 'uptime'), 'utf8').split(' ')[0])
    const reset = (): void => {
      rmSync(proc, { recursive: true, force: true })
      mkdirSync(proc)
      writeFileSync(join(proc, 'uptime'), '100.0 0\n')
      process(1, 'init', 0, '/var')
      process(50, 'idle', 1, '/', ['/dev/null', '/srv/file', '/varnish'])
    }

    test('with no holder: no line, no signal, the binds down, DATA read-only', () => {
      reset()
      expect(stop()).toEqual({ code: 0, out: 'ebegin Unbinding DATA\neend 0\n' })
      expect(calls(c)).toEqual(['umount -n /var/lib/mica', 'umount -n /var', 'mount -n -o remount,ro /mnt/data'])
    })

    test('names each holder once, TERMs it and its parents, KILLs what stays, then unbinds', () => {
      reset()
      process(60, 'sleep', 1, '/var/tmp', ['/dev/null', '/var/tmp/held'])
      process(61, 'writer', 50, '/', ['/mnt/data/var/log/x (deleted)'])
      process(62, 'stubborn', 1, '/', ['/var/lib/mica/state'])
      const ran = stop()
      expect(ran.code).toBe(0)
      expect(ran.out).toBe([
        'mica-mounts: 60 sleep ppid=1 holds /var/tmp',
        'mica-mounts: 61 writer ppid=50 holds /mnt/data/var/log/x (deleted)',
        'mica-mounts: 62 stubborn ppid=1 holds /var/lib/mica/state',
        'ebegin Unbinding DATA',
        'eend 0',
        '',
      ].join('\n'))
      expect(calls(c).filter(line => line.startsWith('logger '))).toEqual([
        'logger -t mica-mounts 60 sleep ppid=1 holds /var/tmp',
        'logger -t mica-mounts 61 writer ppid=50 holds /mnt/data/var/log/x (deleted)',
        'logger -t mica-mounts 62 stubborn ppid=1 holds /var/lib/mica/state',
      ])
      // The writer's parent (idle) gets TERM with it; the stubborn one is TERMed for
      // 5 seconds, then KILLed.
      expect(kills()[0]).toBe('kill -s TERM 60 50 61 62')
      expect(new Set(kills().slice(1, -1))).toEqual(new Set(['kill -s TERM 62']))
      expect(kills().at(-1)).toBe('kill -s KILL 62')
      expect(calls(c).slice(-3)).toEqual(['umount -n /var/lib/mica', 'umount -n /var', 'mount -n -o remount,ro /mnt/data'])
    })

    test('a supervised holder: the supervisor is ended with it, so nothing starts it again', () => {
      reset()
      process(71, 'supervise-daemon', 1, '/')
      process(70, 'busybox', 71, '/', ['/var/log/messages'])
      const ran = stop()
      expect(ran).toEqual({ code: 0, out: 'mica-mounts: 70 busybox ppid=71 holds /var/log/messages\nebegin Unbinding DATA\neend 0\n' })
      expect(kills()).toEqual(['kill -s TERM 71 70'])
      expect(readdirSync(proc).sort()).toEqual(['1', '50', 'uptime'])
    })

    test('a holder that never goes: TERM for 5 seconds, KILL for 2, then the stop goes on', () => {
      reset()
      process(80, 'immortal', 1, '/var')
      const ran = stop('umount')
      expect(ran).toEqual({ code: 1, out: 'mica-mounts: 80 immortal ppid=1 holds /var\nebegin Unbinding DATA\neend 1\n' })
      expect(kills()[0]).toBe('kill -s TERM 80')
      expect(kills().at(-1)).toBe('kill -s KILL 80')
      // Whole seconds of /proc/uptime: at most 5 + 2 seconds and a round.
      expect(clock() - 100).toBeGreaterThanOrEqual(6)
      expect(clock() - 100).toBeLessThanOrEqual(8)
    })

    test('spares PID 1 and its own ancestors', () => {
      reset()
      // The shell that runs stop is a process too, holding /var here.
      const ran = exec(['sh', '-c', `. ${script}\n${stubs}\nmkdir -p "$PROC/$$/fd" && ln -s /var "$PROC/$$/cwd" && echo comm > "$PROC/$$/comm" && printf 'PPid:\\t1\\n' > "$PROC/$$/status" && holders`], { PATH: SYSTEM_PATH, CALLS: c.calls, PROC: proc })
      expect(ran).toEqual({ code: 0, out: '' })
    })

    test('a bind that stays, or DATA not read-only, fails the stop', () => {
      reset()
      expect(stop('umount')).toEqual({ code: 1, out: 'ebegin Unbinding DATA\neend 1\n' })
      expect(stop('mount')).toEqual({ code: 1, out: 'ebegin Unbinding DATA\neend 1\n' })
    })
  })
})
