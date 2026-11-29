import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const readPlist = file => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], {
  encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
}))
const sourceFiles = {
  'React-RCTFabric': 'RCTTextInputComponentView.mm',
  'React-FabricComponents': 'RCTAttributedTextUtils.mm',
}
const sourcePaths = {
  'React-RCTFabric': 'React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm',
  'React-FabricComponents': 'ReactCommon/react/renderer/textlayoutmanager/platform/ios/react/renderer/textlayoutmanager/RCTAttributedTextUtils.mm',
}

export function verifyInstalledTextInputPatch(root) {
  const app = readJson(path.join(root, 'package.json'))
  const require = createRequire(path.join(root, 'package.json'))
  const rn = path.dirname(require.resolve('react-native/package.json'))
  const provenance = readJson(path.join(root, 'patches/react-native@0.86.0.metadata.json'))
  assert.equal(provenance.version, '0.86.0')
  assert.equal(provenance.upstreamCommit, 'a91468ffe62122bc49d964a08b493374f0af4775')
  assert.equal(app.dependencies['react-native'], provenance.version, 'Review the native backport before changing React Native')
  assert.equal(readJson(path.join(rn, 'package.json')).version, provenance.version)
  assert.equal(digest(path.join(root, 'patches/react-native@0.86.0.patch')), provenance.patchSha256,
    'React Native patch differs from the reviewed backport')
  assert.equal(Object.keys(provenance.files).length, 5, 'Expected three production files and two native test files')
  for (const [file, expected] of Object.entries(provenance.files)) {
    assert.ok(!path.isAbsolute(file) && !file.split('/').includes('..'))
    assert.equal(digest(path.join(rn, file)), expected, `Installed React Native backport differs: ${file}`)
  }
  const config = readJson(path.join(root, 'app.json')).expo
  const buildProperties = config.plugins.filter(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')
  assert.equal(buildProperties.length, 1)
  assert.equal(buildProperties[0][1].ios.buildReactNativeFromSource, true,
    'A source patch cannot ship in precompiled React Native')
  return { version: provenance.version, upstreamCommit: provenance.upstreamCommit, patchSha256: provenance.patchSha256 }
}

// Inspect the actual CocoaPods targets and source build phases, not comments or
// a source filename merely present somewhere in the generated Xcode project.
export function validateReactNativeSourceBuild({ properties, locks, podsProject, podspecs, projectDirectory,
  expectedSources, canonicalize = fs.realpathSync, environment = {} }) {
  assert.equal(properties['ios.buildReactNativeFromSource'], 'true', 'Generated Podfile properties must enable source-built React Native')
  for (const key of ['RCT_USE_PREBUILT_RNCORE', 'RCT_USE_RN_DEP']) {
    assert.ok(environment[key] === undefined || environment[key] === '0', `${key} must not override source compilation`)
  }
  const objects = podsProject.objects ?? {}
  const project = objects[podsProject.rootObject]
  assert.equal(project?.isa, 'PBXProject', 'Missing generated Pods project')
  assert.ok(path.isAbsolute(projectDirectory), 'Pods project directory must be absolute')
  const filePaths = new Map()
  const visit = (id, directory, ancestors = new Set()) => {
    assert.ok(!ancestors.has(id), 'Cycle in generated Pods groups')
    const object = objects[id]
    if (!object || !['<group>', 'SOURCE_ROOT', '<absolute>'].includes(object.sourceTree)) return
    const base = object.sourceTree === 'SOURCE_ROOT' ? projectDirectory : directory
    if (object.sourceTree === '<absolute>') assert.ok(path.isAbsolute(object.path), 'Invalid absolute Pods source path')
    const resolved = object.path ? path.resolve(base, object.path) : base
    if (object.isa === 'PBXGroup') {
      for (const child of object.children ?? []) visit(child, resolved, new Set([...ancestors, id]))
    } else if (object.isa === 'PBXFileReference') {
      assert.ok(!filePaths.has(id), 'Ambiguous generated Pods source group')
      filePaths.set(id, resolved)
    }
  }
  visit(project.mainGroup, projectDirectory)
  const targets = (project.targets ?? []).map(id => objects[id])
  for (const [name, file] of Object.entries(sourceFiles)) {
    const matches = targets.filter(target => target?.isa === 'PBXNativeTarget' && target.name === name)
    assert.equal(matches.length, 1, `Expected one source target for ${name}`)
    const sources = (matches[0].buildPhases ?? []).map(id => objects[id])
      .filter(phase => phase?.isa === 'PBXSourcesBuildPhase')
      .flatMap(phase => phase.files ?? []).map(id => filePaths.get(objects[id]?.fileRef))
      .filter(Boolean)
    const candidates = sources.filter(source => path.basename(source) === file)
    assert.equal(candidates.length, 1, `${name} must compile ${file}`)
    assert.doesNotMatch(candidates[0], /\$[({]/, 'Unresolved native source build path')
    assert.equal(canonicalize(candidates[0]), canonicalize(expectedSources[name]),
      `${name} must compile the exact hashed installed React Native source`)
    assert.equal(podspecs[name]?.version, '0.86.0', `${name} local podspec must match the patched package`)
    for (const [label, lock] of Object.entries(locks)) {
      assert.match(lock, new RegExp(`^  - ${name} \\(0\\.86\\.0\\)(?::|$)`, 'm'), `${label} has a different ${name}`)
      assert.doesNotMatch(lock, /^  - (?:React-Core-prebuilt|ReactNativeDependencies)(?:[ /(:]|$)/m,
        `${label} must not retain precompiled React Native`)
    }
  }
  const references = Object.values(objects).filter(object => object?.isa === 'PBXFileReference')
  assert.ok(!references.some(reference => /(?:^|\/)(?:React|ReactNativeDependencies)\.xcframework(?:\/|$)/.test(reference.path ?? '')),
    'Pods still references a precompiled React Native framework')
}

// The old overload remains available for native consumers. The new overload is
// only present in our compiled backport; finding it in a linked binary prevents
// a correct source checkout from masking an obsolete prebuilt application.
export function validateTextInputSymbols({ defined, undefined: unresolved }) {
  const symbol = /_Z36RCTIsAttributedStringEffectivelySame[^\s]*RKN8facebook5react14TextAttributesE(?:b|c)?/g
  const definitions = new Set((defined.match(symbol) ?? []).map(value => value.replace(/^_+/, '')))
  const references = new Set((unresolved.match(symbol) ?? []).map(value => value.replace(/^_+/, '')))
  assert.ok([...definitions].some(value => /E[bc]$/.test(value)), 'Packaged app is missing the compiled five-argument TextInput backport')
  for (const value of references) assert.ok(definitions.has(value), `Packaged TextInput helper has an unresolved native ABI: ${value}`)
  return { compiledBackport: true, legacyOverloadPresent: [...definitions].some(value => /AttributesE$/.test(value)) }
}

export function validateMatchingUUIDs(binaryOutput, symbolsOutput) {
  const parse = output => [...output.matchAll(/^UUID: ([A-Fa-f0-9-]{36}) \(([^)]+)\)/gm)]
    .map(match => `${match[2]}:${match[1].toUpperCase()}`).sort()
  const binary = parse(binaryOutput), symbols = parse(symbolsOutput)
  assert.ok(binary.length > 0, 'Binary has no Mach-O UUID')
  assert.deepEqual(symbols, binary, 'Native debug symbols belong to another build')
}

export function verifyPackagedTextInputPatch(appPath) {
  const info = readPlist(path.join(appPath, 'Info.plist'))
  const binaries = [path.join(appPath, info.CFBundleExecutable)]
  const frameworks = path.join(appPath, 'Frameworks')
  if (fs.existsSync(frameworks)) for (const entry of fs.readdirSync(frameworks)) {
    if (!entry.endsWith('.framework')) continue
    const directory = path.join(frameworks, entry)
    const frameworkInfo = readPlist(path.join(directory, 'Info.plist'))
    binaries.push(path.join(directory, frameworkInfo.CFBundleExecutable))
  }
  let defined = '', unresolved = ''
  for (const binary of binaries) {
    for (const [flag, field] of [['-Uj', 'defined'], ['-uj', 'undefined']]) {
      const symbols = execFileSync('/usr/bin/nm', [flag, binary], {
        encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
      })
      if (field === 'defined') defined += symbols
      else unresolved += symbols
    }
  }
  // Archive stripping may remove private C++ names from the installed binary.
  // Only accept its UUID-matched archive dSYM, never a nearby unrelated build.
  const archive = path.resolve(appPath, '../../..')
  if (archive.endsWith('.xcarchive')) for (const binary of binaries) {
    const bundle = path.basename(path.dirname(binary))
    const symbols = path.join(archive, 'dSYMs', `${bundle}.dSYM/Contents/Resources/DWARF`, path.basename(binary))
    if (!fs.existsSync(symbols)) continue
    const uuid = file => execFileSync('/usr/bin/dwarfdump', ['--uuid', file], { encoding: 'utf8', timeout: 30_000 })
    validateMatchingUUIDs(uuid(binary), uuid(symbols))
    defined += execFileSync('/usr/bin/nm', ['-Uj', symbols], {
      encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
    })
  }
  return validateTextInputSymbols({ defined, undefined: unresolved })
}

export function verifyIosTextInputPatch(root = process.cwd()) {
  const installed = verifyInstalledTextInputPatch(root)
  const ios = path.join(root, 'ios')
  const require = createRequire(path.join(root, 'package.json'))
  const rn = path.dirname(require.resolve('react-native/package.json'))
  const podspecs = Object.fromEntries(Object.keys(sourceFiles).map(name => [name,
    readJson(path.join(ios, 'Pods/Local Podspecs', `${name}.podspec.json`))]))
  validateReactNativeSourceBuild({
    properties: readJson(path.join(ios, 'Podfile.properties.json')),
    locks: Object.fromEntries(['Podfile.lock', 'Pods/Manifest.lock'].map(file => [file, fs.readFileSync(path.join(ios, file), 'utf8')])),
    podsProject: readPlist(path.join(ios, 'Pods/Pods.xcodeproj/project.pbxproj')),
    podspecs, environment: process.env, projectDirectory: path.join(ios, 'Pods'),
    expectedSources: Object.fromEntries(Object.entries(sourcePaths).map(([name, file]) => [name, path.join(rn, file)])),
  })
  return installed
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--app'), 'Usage: verify-ios-text-input-patch.mjs [--app APP_PATH]')
  const result = verifyIosTextInputPatch()
  if (args.length) result.packaged = verifyPackagedTextInputPatch(path.resolve(args[1]))
  console.log(JSON.stringify({ status: 'passed', ...result }))
}
