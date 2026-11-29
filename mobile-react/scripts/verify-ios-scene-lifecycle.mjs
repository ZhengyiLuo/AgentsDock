import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const sceneDelegate = 'EXExpoAppSceneDelegate'
const applicationRole = 'UIWindowSceneSessionRoleApplication'
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const readPlist = file => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], {
  encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
}))

export function validateSceneManifest(info, label = 'Info.plist') {
  const manifest = info.UIApplicationSceneManifest
  assert.ok(manifest && typeof manifest === 'object', `${label}: missing UIApplicationSceneManifest`)
  assert.equal(manifest.UIApplicationSupportsMultipleScenes, false, `${label}: multiple scenes must be explicitly disabled`)
  const configurations = manifest.UISceneConfigurations
  assert.deepEqual(Object.keys(configurations ?? {}), [applicationRole], `${label}: expected only the application scene role`)
  const scenes = configurations[applicationRole]
  assert.ok(Array.isArray(scenes) && scenes.length === 1, `${label}: expected exactly one application scene configuration`)
  assert.equal(scenes[0].UISceneDelegateClassName, sceneDelegate, `${label}: wrong scene delegate class`)
  assert.ok(typeof scenes[0].UISceneConfigurationName === 'string' && scenes[0].UISceneConfigurationName.trim(), `${label}: missing scene configuration name`)
  assert.equal(scenes[0].UISceneStoryboardFile, undefined, `${label}: the Expo scene delegate must create the React Native window`)
  return manifest
}

// These checks target generated Swift, not arbitrary Swift programs. Removing
// comments/string literals prevents an obsolete template from passing on prose.
function swiftCode(source) {
  return source.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    match => match.replace(/[^\n]/g, ' '))
}

function braceBody(code, opening) {
  assert.equal(code[opening], '{', 'Expected a generated Swift declaration body')
  let depth = 1
  for (let index = opening + 1; index < code.length; index++) {
    if (code[index] === '{') depth++
    if (code[index] === '}' && --depth === 0) return code.slice(opening + 1, index)
  }
  assert.fail('Unbalanced generated Swift declaration')
}

export function validateAppDelegate(source) {
  const code = swiftCode(source)
  const declarations = [...code.matchAll(/@main\s+(?:(?:public|internal|final)\s+)*class\s+AppDelegate\s*:\s*([^{}]+)\{/g)]
  assert.equal(declarations.length, 1, 'Expected one @main AppDelegate in the compiled source')
  const declaration = declarations[0]
  const protocols = declaration[1].split(',').map(item => item.trim())
  assert.ok(protocols.includes('ExpoAppDelegate') && protocols.includes('ExpoReactNativeFactoryProvider'), 'AppDelegate must provide the factory to ExpoAppSceneDelegate')
  const body = braceBody(code, declaration.index + declaration[0].length - 1)
  assert.doesNotMatch(body, /#\s*(?:if|elseif|else|endif)\b/, 'Conditional AppDelegate lifecycle needs explicit review for every build configuration')
  assert.match(body, /\bvar\s+window\s*:\s*UIWindow\s*\?/, 'AppDelegate must expose the scene window')
  assert.match(body, /\bvar\s+reactNativeFactory\s*:\s*RCTReactNativeFactory\s*\?/, 'AppDelegate must retain the React Native factory')
  assert.doesNotMatch(body, /\bUIWindow\s*\(|\bstartReactNative\s*\(/, 'Legacy AppDelegate window/startReactNative bootstrap must be removed')
  const launches = [...body.matchAll(/\bfunc\s+application\s*\([^{}]*\bdidFinishLaunchingWithOptions\b[^{}]*\)\s*->\s*Bool\s*\{/g)]
  assert.equal(launches.length, 1, 'Expected one generated didFinishLaunchingWithOptions implementation')
  const launch = launches[0]
  const launchBody = braceBody(body, launch.index + launch[0].length - 1)
  const factory = launchBody.match(/\blet\s+(\w+)\s*=\s*ExpoReactNativeFactory\s*\(/)
  assert.ok(factory, 'Launch must construct the Expo React Native factory')
  assert.match(launchBody, new RegExp(`\\breactNativeFactory\\s*=\\s*${factory[1]}\\b`), 'Launch must assign its factory before the scene connects')
  assert.match(launchBody, /\breturn\s+super\.application\s*\([^)]*\bdidFinishLaunchingWithOptions\s*:/, 'Launch must preserve Expo subscriber initialization')
}

function contained(base, relative) {
  assert.equal(typeof relative, 'string', 'Generated native input has no path')
  assert.doesNotMatch(relative, /\$[({]/, `Unresolved native build path: ${relative}`)
  const resolved = path.resolve(base, relative)
  assert.ok(resolved.startsWith(`${path.resolve(base)}${path.sep}`), `Native input escapes ios directory: ${relative}`)
  return resolved
}

// Resolve the actual application target, its source build phase, and every
// target configuration's Info.plist. Finding an unused file is not sufficient.
export function resolveGeneratedInputs(project, iosDirectory) {
  const objects = project.objects ?? {}
  const root = objects[project.rootObject]
  assert.equal(root?.isa, 'PBXProject', 'Missing generated PBXProject')
  const targets = (root.targets ?? []).map(id => objects[id]).filter(target => target?.productType === 'com.apple.product-type.application')
  assert.equal(targets.length, 1, 'Expected exactly one generated application target')
  const target = targets[0]
  const configurations = objects[target.buildConfigurationList]?.buildConfigurations?.map(id => objects[id]) ?? []
  assert.ok(configurations.some(config => config.name === 'Release'), 'Application target has no Release configuration')
  const plists = configurations.map(config => {
    const settings = config.buildSettings ?? {}
    assert.notEqual(settings.GENERATE_INFOPLIST_FILE, 'YES', 'Generated Info.plist overrides require explicit scene review')
    assert.ok(!Object.keys(settings).some(key => /INFOPLIST_KEY_.*Scene/.test(key)), 'Scene build-setting overrides require explicit review')
    return contained(iosDirectory, settings.INFOPLIST_FILE)
  })
  const filePaths = new Map()
  const visit = (id, directory, ancestors = new Set()) => {
    assert.ok(!ancestors.has(id), 'Cycle in generated Xcode groups')
    const object = objects[id]
    if (!object || !['<group>', 'SOURCE_ROOT'].includes(object.sourceTree)) return
    const base = object.sourceTree === 'SOURCE_ROOT' ? iosDirectory : directory
    const resolved = object.path ? path.resolve(base, object.path) : base
    if (object.isa === 'PBXGroup') {
      for (const child of object.children ?? []) visit(child, resolved, new Set([...ancestors, id]))
    } else if (object.isa === 'PBXFileReference') {
      assert.ok(!filePaths.has(id), 'Ambiguous generated source group')
      filePaths.set(id, resolved)
    }
  }
  visit(root.mainGroup, iosDirectory)
  const sources = (target.buildPhases ?? []).map(id => objects[id])
    .filter(phase => phase?.isa === 'PBXSourcesBuildPhase')
    .flatMap(phase => phase.files ?? []).map(id => filePaths.get(objects[id]?.fileRef))
  const delegates = sources.filter(file => file && path.basename(file) === 'AppDelegate.swift')
  assert.equal(delegates.length, 1, 'Application target must compile exactly one AppDelegate.swift')
  contained(iosDirectory, path.relative(iosDirectory, delegates[0]))
  return { appDelegate: delegates[0], plists: [...new Set(plists)], target: target.name }
}

function supportedPatch(version, minimum, label) {
  const numbers = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number)
  assert.ok(numbers && numbers[0] === 57 && numbers[1] === 0 && numbers[2] >= minimum,
    `${label} ${version} is outside the reviewed Expo 57 scene-support range`)
}

export function verifyInstalledSceneRuntime(projectRoot) {
  const appPath = path.join(projectRoot, 'package.json')
  const app = readJson(appPath)
  const requireApp = createRequire(appPath)
  const expoPath = fs.realpathSync(requireApp.resolve('expo/package.json'))
  const corePath = fs.realpathSync(requireApp.resolve('expo-modules-core/package.json'))
  const expo = readJson(expoPath)
  const core = readJson(corePath)
  supportedPatch(expo.version, 23, 'Expo')
  supportedPatch(core.version, 18, 'ExpoModulesCore')
  const expectedCore = /^~57\.0\.(\d+)$/.exec(expo.dependencies?.['expo-modules-core'])
  assert.ok(expectedCore && Number(core.version.split('.')[2]) >= Number(expectedCore[1]), 'Installed core does not satisfy the Expo runtime dependency')
  const consumers = new Map([['application', appPath], ['expo', expoPath]])
  for (const name of Object.keys(app.dependencies ?? {})) {
    const file = path.join(projectRoot, 'node_modules', name, 'package.json')
    if (fs.existsSync(file)) consumers.set(name, fs.realpathSync(file))
  }
  for (const [name, file] of consumers) {
    // Resolve from each installed dependency's real location, including pnpm
    // peer contexts. Comparing versions alone misses two native core copies.
    let resolved
    try { resolved = createRequire(file).resolve('expo-modules-core/package.json') }
    catch (error) {
      if (error.code === 'MODULE_NOT_FOUND' && name !== 'expo' && name !== 'application') continue
      throw error
    }
    assert.equal(fs.realpathSync(resolved), corePath, `${name} resolves a second installed ExpoModulesCore`)
  }
  const expoDirectory = path.dirname(expoPath)
  for (const name of ['ExpoAppSceneDelegate.swift', 'ExpoReactNativeFactoryProvider.swift', 'SceneEventForwarder.swift']) {
    assert.ok(fs.existsSync(path.join(expoDirectory, 'ios', 'AppDelegates', name)), `Installed Expo lacks ${name}`)
  }
  return { expoVersion: expo.version, coreVersion: core.version, consumersChecked: consumers.size }
}

export function verifyScenePods(iosDirectory, runtime) {
  for (const [name, version] of [['Expo', runtime.expoVersion], ['ExpoModulesCore', runtime.coreVersion]]) {
    const spec = readJson(path.join(iosDirectory, 'Pods', 'Local Podspecs', `${name}.podspec.json`))
    assert.equal(spec.version, version, `${name} pod is stale; install CocoaPods after updating Expo`)
    for (const relative of ['Podfile.lock', 'Pods/Manifest.lock']) {
      const lock = fs.readFileSync(path.join(iosDirectory, relative), 'utf8')
      const escaped = version.replaceAll('.', '\\.')
      assert.match(lock, new RegExp(`^  - ${name} \\(${escaped}\\)(?::)?$`, 'm'), `${relative} does not match installed ${name}`)
    }
  }
  const podsProject = fs.readFileSync(path.join(iosDirectory, 'Pods', 'Pods.xcodeproj', 'project.pbxproj'), 'utf8')
  for (const name of ['ExpoAppSceneDelegate.swift', 'ExpoReactNativeFactoryProvider.swift', 'SceneEventForwarder.swift']) {
    assert.ok(podsProject.includes(`${name} in Sources`), `Pods must compile ${name} from the installed Expo runtime`)
  }
}

export function verifyIosSceneLifecycle({ projectRoot = process.cwd(), app, loadPlist = readPlist } = {}) {
  projectRoot = path.resolve(projectRoot)
  const runtime = verifyInstalledSceneRuntime(projectRoot)
  const iosDirectory = path.join(projectRoot, 'ios')
  const projects = fs.readdirSync(iosDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.xcodeproj'))
  assert.equal(projects.length, 1, 'Expected exactly one generated iOS project; run Expo prebuild first')
  const project = loadPlist(path.join(iosDirectory, projects[0].name, 'project.pbxproj'))
  const inputs = resolveGeneratedInputs(project, iosDirectory)
  validateAppDelegate(fs.readFileSync(inputs.appDelegate, 'utf8'))
  let manifest
  for (const file of inputs.plists) {
    const next = validateSceneManifest(loadPlist(file), path.relative(projectRoot, file))
    if (manifest) assert.deepEqual(next, manifest, 'All application configurations must use the same scene manifest')
    manifest = next
  }
  verifyScenePods(iosDirectory, runtime)
  if (app) {
    const packaged = validateSceneManifest(loadPlist(path.join(path.resolve(app), 'Info.plist')), 'Packaged app')
    assert.deepEqual(packaged, manifest, 'Packaged scene manifest differs from the generated application target')
  }
  return { ...runtime, target: inputs.target, sceneDelegate, generated: 'verified', packagedManifest: app ? 'verified' : 'not requested', nativeLaunchAcceptance: 'pending' }
}

function main() {
  const options = {}
  const arguments_ = process.argv.slice(2)
  while (arguments_.length) {
    const flag = arguments_.shift()
    assert.ok(['--project-root', '--app'].includes(flag), `Unknown scene verification option: ${flag}`)
    const value = arguments_.shift()
    assert.ok(value && !value.startsWith('--'), `Missing value for ${flag}`)
    const key = flag === '--project-root' ? 'projectRoot' : 'app'
    assert.equal(options[key], undefined, `Duplicate option: ${flag}`)
    options[key] = value
  }
  console.log(JSON.stringify(verifyIosSceneLifecycle(options)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main() } catch (error) { console.error(`iOS scene verification failed: ${error.message}`); process.exitCode = 1 }
}
