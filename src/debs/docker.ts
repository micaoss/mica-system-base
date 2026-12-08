// Build this repository's packages on the host: every debs/<package>/Dockerfile
// outputs a fixed .deb, and this only discovers them, hands each the build images,
// the repository, its declared epoch and its pinned inputs, and files the
// archives into the pools.
//
// A package is a directory under debs/ with a control template, which declares
// the package's own Version and Source-Date-Epoch (mica-build-tools `deb pack`),
// a mica-inputs naming everything that decides its bytes (mica-build-tools
// `inputs`), and a Dockerfile whose first line declares what it is built for and
// from:
//
//   # mica-deb: arches=all|<arch>,... [inputs=<input>,...] [build=<package>,...] [sources=<name>,...]
//
// where <arch> is amd64, arm64 or armhf.
//
// `inputs` names Debian archives pinned as input.<input> in locks/upstream.lock
// (`bun src/container.ts pin-inputs` writes them), the build architecture's own;
// each is passed as the build
// argument MICA_INPUT_<NAME> holding its sha256, readable in the `cache` context
// at sha256/<sha256>. `build` names the Debian packages the build stage installs;
// their closure is pinned per C image architecture as build.<package>.<name> --
// amd64's for armhf, which is cross-compiled in amd64's image -- and passed as
// MICA_BUILD_PINS, the space-separated sha256 of each. `sources` names upstream
// source archives pinned as source.<name>, passed as MICA_SOURCE_<NAME>_VERSION,
// _URL and _SHA256 for the build to fetch and check. MICA_BUILD_IMAGE is the
// native environment image and MICA_BUILD_C_IMAGE the C image that builds the
// package's architecture, both by digest, and MICA_BUILD_PLATFORM that image's
// platform: an architecture's own for amd64 and arm64, which the builder emulates
// when foreign, and amd64's for armhf, which is cross-compiled there. The
// `tooling` context is the pinned mica-build-tools checkout, whose `deb pack`
// makes the archive. An `all` package is built once and filed into both pools.
import type { Arch, ImageArch, Row } from '../lock.ts'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { packDeclaration } from '@mica/build-tools'
import { fail } from '../errors.ts'
import { attached } from '../exec.ts'
import { ARCHES, imageArch, platformName, selectBuild, selectInputs, selectSource } from '../lock.ts'

export interface Declared {
  name: string
  arches: (Arch | 'all')[]
  inputs: string[]
  build: string[]
  sources: string[]
  version: string
  epoch: number
}

const HEADER = /^# mica-deb: (.*)$/

export function declared(repo: string): Declared[] {
  const root = join(repo, 'debs')
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort().map((name) => {
    const dockerfile = join(root, name, 'Dockerfile')
    if (!existsSync(dockerfile) || !existsSync(join(root, name, 'control')))
      fail(`debs/${name} needs a Dockerfile and a control template`)
    const header = HEADER.exec(readFileSync(dockerfile, 'utf8').split('\n')[0] ?? '')
    if (!header)
      fail(`debs/${name}/Dockerfile does not start with '# mica-deb: arches=...'`)
    const fields = new Map(header[1]!.trim().split(/\s+/).map((pair) => {
      const [key = '', value = ''] = pair.split('=')
      if (!['arches', 'inputs', 'build', 'sources'].includes(key) || !value)
        fail(`debs/${name}/Dockerfile declares '${pair}'`)
      return [key, value.split(',')]
    }))
    const arches = fields.get('arches') ?? []
    if (!arches.length || !(arches.join() === 'all' || arches.every(arch => (ARCHES as string[]).includes(arch))))
      fail(`debs/${name}/Dockerfile declares arches=${arches.join(',')}; use all, or some of ${ARCHES.join(', ')}`)
    const control = join(root, name, 'control')
    const { version, epoch } = packDeclaration(readFileSync(control, 'utf8'), `debs/${name}/control`)
    return { name, arches: arches as Declared['arches'], inputs: fields.get('inputs') ?? [], build: fields.get('build') ?? [], sources: fields.get('sources') ?? [], version, epoch }
  })
}

const argName = (prefix: string, name: string): string => `${prefix}_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`

function sha(rows: Row[], name: string, what: string): string {
  const row = rows.find(candidate => candidate.name === name)
  if (!row)
    fail(`no pinned ${what} ${name}`)
  return row.sha256
}

export interface BuildContext {
  repo: string
  cacheDir: string
  out: string
  builder: string
  image: string
  cImage: (arch: Arch) => string
  native: ImageArch
  repository: string
}

// What one build makes: each package for each of its architectures, an `all`
// package once, filed into every pool. Given an architecture, only that
// architecture's packages and the `all` packages, filed into its pool; each
// architecture's build then makes its own copy of an `all` package.
export function buildPlan(packages: Pick<Declared, 'name' | 'arches'>[], only?: Arch): { name: string, arch: Arch | 'all', pools: Arch[] }[] {
  return packages.flatMap(entry => entry.arches.filter(arch => !only || arch === 'all' || arch === only).map(arch => ({
    name: entry.name,
    arch,
    pools: arch === 'all' ? (only ? [only] : [...ARCHES]) : [arch],
  })))
}

export function buildDebs(context: BuildContext, only: string[] = [], target?: Arch): string[] {
  const packages = declared(context.repo).filter(entry => !only.length || only.includes(entry.name))
  if (only.length && packages.length !== only.length)
    fail(`no package named ${only.filter(name => !packages.some(entry => entry.name === name)).join(', ')} under debs/`)
  const built: string[] = []
  mkdirSync(context.out, { recursive: true })
  for (const { name, arch, pools } of buildPlan(packages, target)) {
    const entry = packages.find(candidate => candidate.name === name)!
    const rowsArch = arch === 'all' ? context.native : arch
    const args: string[] = []
    const inputs = selectInputs(context.repo, rowsArch).filter(row => row.architecture === rowsArch || row.architecture === 'all')
    for (const input of entry.inputs)
      args.push('--build-arg', `${argName('MICA_INPUT', input)}=${sha(inputs, input, `input of debs/${entry.name}`)}`)
    for (const source of entry.sources) {
      const { version, url, sha256 } = selectSource(context.repo, source)
      args.push('--build-arg', `${argName('MICA_SOURCE', source)}_VERSION=${version}`, '--build-arg', `${argName('MICA_SOURCE', source)}_URL=${url}`, '--build-arg', `${argName('MICA_SOURCE', source)}_SHA256=${sha256}`)
    }
    if (entry.build.length) {
      const pins = selectBuild(context.repo, imageArch(rowsArch), entry.name)
      for (const tool of entry.build)
        sha(pins, tool, `build package of debs/${entry.name}`)
      args.push('--build-arg', `MICA_BUILD_PINS=${pins.map(row => row.sha256).join(' ')}`)
    }
    for (const [key, value] of Object.entries({ MICA_DEB_SOURCE_REPO: context.repository, SOURCE_DATE_EPOCH: String(entry.epoch), MICA_DEB_ARCH: arch, MICA_BUILD_IMAGE: context.image, MICA_BUILD_C_IMAGE: context.cImage(rowsArch), MICA_BUILD_PLATFORM: platformName(imageArch(rowsArch)) }))
      args.push('--build-arg', `${key}=${value}`)
    const dest = mkdtempSync(join(context.out, `.${entry.name}-${arch}.`))
    try {
      // No layer cache: an archive is always the output of this checkout.
      const code = attached([
        'docker',
        'buildx',
        'build',
        '--builder',
        context.builder,
        '--no-cache',
        '--progress=plain',
        '--build-context',
        `payload=${join(context.repo, 'payload')}`,
        '--build-context',
        `debs=${join(context.repo, 'debs')}`,
        '--build-context',
        `tooling=${join(context.repo, 'repos/mica-build-tools')}`,
        '--build-context',
        `cache=${context.cacheDir}`,
        ...args,
        '--output',
        `type=local,dest=${dest}`,
        '--file',
        join(context.repo, 'debs', entry.name, 'Dockerfile'),
        join(context.repo, 'debs', entry.name),
      ])
      if (code !== 0)
        fail(`building debs/${entry.name} for ${arch} failed`)
      const archives = readdirSync(dest).filter(file => file.endsWith('.deb'))
      if (archives.length !== 1 || archives[0] !== `${entry.name}_${entry.version}_${arch}.deb`)
        fail(`debs/${entry.name} for ${arch} produced ${archives.join(', ') || 'nothing'}, not one ${entry.name}_${entry.version}_${arch}.deb`)
      for (const pool of pools) {
        mkdirSync(join(context.out, pool, 'pool'), { recursive: true })
        copyFileSync(join(dest, archives[0]!), join(context.out, pool, 'pool', archives[0]!))
        built.push(`${pool}/pool/${archives[0]}`)
      }
    }
    finally {
      rmSync(dest, { recursive: true, force: true })
    }
  }
  return built
}
