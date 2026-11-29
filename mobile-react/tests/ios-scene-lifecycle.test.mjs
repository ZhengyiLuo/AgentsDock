import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  resolveGeneratedInputs, validateAppDelegate, validateSceneManifest,
  verifyInstalledSceneRuntime, verifyIosSceneLifecycle,
} from '../scripts/verify-ios-scene-lifecycle.mjs'

const sceneInfo = () => ({ UIApplicationSceneManifest: {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [{
    UISceneConfigurationName: 'Default Configuration',
    UISceneDelegateClassName: 'EXExpoAppSceneDelegate',
  }] },
} })

// A minimal generated launch contract, intentionally independent of the entire
// Expo template. Native launch/links/background acceptance is performed in app.
const delegate = `@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?
  var reactNativeFactory: RCTReactNativeFactory?
  override func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    let sceneFactory = ExpoReactNativeFactory(delegate: ReactNativeDelegate())
    reactNativeFactory = sceneFactory
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}`

function project() {
  return { rootObject: 'project', objects: {
    project: { isa: 'PBXProject', targets: ['app'], mainGroup: 'group' },
    group: { isa: 'PBXGroup', sourceTree: '<group>', children: ['appGroup'] },
    appGroup: { isa: 'PBXGroup', sourceTree: '<group>', path: 'Example', children: ['delegate'] },
    app: { isa: 'PBXNativeTarget', productType: 'com.apple.product-type.application', name: 'Example', buildConfigurationList: 'configs', buildPhases: ['sources'] },
    configs: { buildConfigurations: ['debug', 'release'] },
    debug: { name: 'Debug', buildSettings: { INFOPLIST_FILE: 'Example/Info.plist' } },
    release: { name: 'Release', buildSettings: { INFOPLIST_FILE: 'Example/Info.plist' } },
    sources: { isa: 'PBXSourcesBuildPhase', files: ['delegateBuild'] },
    delegateBuild: { isa: 'PBXBuildFile', fileRef: 'delegate' },
    delegate: { isa: 'PBXFileReference', sourceTree: '<group>', path: 'AppDelegate.swift' },
  } }
}

function fixture(t) {
  const parent = path.resolve('build')
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'scene-guard-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, value) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  write('package.json', { dependencies: { expo: '57.0.23', 'expo-modules-core': '57.0.18' } })
  write('node_modules/expo/package.json', { name: 'expo', version: '57.0.23', dependencies: { 'expo-modules-core': '~57.0.18' } })
  write('node_modules/expo-modules-core/package.json', { name: 'expo-modules-core', version: '57.0.18' })
  for (const name of ['ExpoAppSceneDelegate', 'ExpoReactNativeFactoryProvider', 'SceneEventForwarder']) {
    write(`node_modules/expo/ios/AppDelegates/${name}.swift`, '// Runtime existence fixture')
  }
  write('ios/Example.xcodeproj/project.pbxproj', project())
  write('ios/Example/AppDelegate.swift', delegate)
  write('ios/Example/Info.plist', sceneInfo())
  write('ios/Podfile.lock', 'PODS:\n  - Expo (57.0.23):\n  - ExpoModulesCore (57.0.18):\n')
  write('ios/Pods/Manifest.lock', 'PODS:\n  - Expo (57.0.23):\n  - ExpoModulesCore (57.0.18):\n')
  write('ios/Pods/Local Podspecs/Expo.podspec.json', { version: '57.0.23' })
  write('ios/Pods/Local Podspecs/ExpoModulesCore.podspec.json', { version: '57.0.18' })
  write('ios/Pods/Pods.xcodeproj/project.pbxproj', ['ExpoAppSceneDelegate', 'ExpoReactNativeFactoryProvider', 'SceneEventForwarder'].map(name => `${name}.swift in Sources`).join('\n'))
  write('Example.app/Info.plist', sceneInfo())
  return { root, write, loadPlist: file => JSON.parse(fs.readFileSync(file, 'utf8')) }
}

test('the supported single-scene manifest and generated bootstrap pass', () => {
  assert.doesNotThrow(() => validateSceneManifest(sceneInfo()))
  assert.doesNotThrow(() => validateAppDelegate(delegate))
})

test('missing, stale and multi-window manifests fail', () => {
  assert.throws(() => validateSceneManifest({}), /missing UIApplicationSceneManifest/)
  const wrong = sceneInfo()
  wrong.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0].UISceneDelegateClassName = 'OldDelegate'
  assert.throws(() => validateSceneManifest(wrong), /wrong scene delegate/)
  const multiple = sceneInfo()
  multiple.UIApplicationSceneManifest.UIApplicationSupportsMultipleScenes = true
  assert.throws(() => validateSceneManifest(multiple), /multiple scenes/)
  const extra = sceneInfo()
  extra.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication.push({})
  assert.throws(() => validateSceneManifest(extra), /exactly one/)
})

test('legacy bootstrap cannot pass merely by adding the scene protocol', () => {
  const legacy = delegate.replace('reactNativeFactory = sceneFactory', 'reactNativeFactory = sceneFactory\n window = UIWindow(frame: UIScreen.main.bounds)\n sceneFactory.startReactNative(in: window)')
  assert.throws(() => validateAppDelegate(legacy), /Legacy AppDelegate/)
})

test('missing provider, unassigned factory and lost subscriber initialization fail', () => {
  assert.throws(() => validateAppDelegate(delegate.replace(', ExpoReactNativeFactoryProvider', '')), /provide the factory/)
  assert.throws(() => validateAppDelegate(delegate.replace('reactNativeFactory = sceneFactory', 'let ignored = sceneFactory')), /assign its factory/)
  assert.throws(() => validateAppDelegate(delegate.replace('return super.application(application, didFinishLaunchingWithOptions: launchOptions)', 'return true')), /subscriber initialization/)
})

test('commented or conditional scene migration cannot satisfy generated checks', () => {
  const commented = delegate.replace('reactNativeFactory = sceneFactory', '// reactNativeFactory = sceneFactory')
  assert.throws(() => validateAppDelegate(commented), /assign its factory/)
  assert.throws(() => validateAppDelegate(delegate.replace('var window', '#if DEBUG\n var window')), /Conditional AppDelegate/)
})

test('the actual target source phase and every configuration determine inputs', () => {
  const inputs = resolveGeneratedInputs(project(), '/fixture/ios')
  assert.deepEqual(inputs, { appDelegate: '/fixture/ios/Example/AppDelegate.swift', plists: ['/fixture/ios/Example/Info.plist'], target: 'Example' })
  const unlinked = project()
  unlinked.objects.sources.files = []
  assert.throws(() => resolveGeneratedInputs(unlinked, '/fixture/ios'), /compile exactly one/)
  const alternate = project()
  alternate.objects.release.buildSettings.INFOPLIST_FILE = 'Example/Release.plist'
  assert.equal(resolveGeneratedInputs(alternate, '/fixture/ios').plists.length, 2)
})

test('ambiguous targets and overriding generated build settings fail closed', () => {
  const ambiguous = project()
  ambiguous.objects.project.targets.push('app')
  assert.throws(() => resolveGeneratedInputs(ambiguous, '/fixture/ios'), /exactly one generated application/)
  const overrides = project()
  overrides.objects.release.buildSettings.INFOPLIST_KEY_UIApplicationSceneManifest = 'other'
  assert.throws(() => resolveGeneratedInputs(overrides, '/fixture/ios'), /Scene build-setting overrides/)
  const escaping = project()
  escaping.objects.release.buildSettings.INFOPLIST_FILE = '../../other/Info.plist'
  assert.throws(() => resolveGeneratedInputs(escaping, '/fixture/ios'), /escapes ios directory/)
})

test('the complete guard checks generated, installed, pods and processed package inputs', t => {
  const f = fixture(t)
  const result = verifyIosSceneLifecycle({ projectRoot: f.root, app: path.join(f.root, 'Example.app'), loadPlist: f.loadPlist })
  assert.equal(result.generated, 'verified')
  assert.equal(result.packagedManifest, 'verified')
  assert.equal(result.nativeLaunchAcceptance, 'pending')
})

test('stale Expo runtime and missing scene implementation fail before native checks', t => {
  const f = fixture(t)
  f.write('node_modules/expo/package.json', { version: '57.0.4' })
  assert.throws(() => verifyInstalledSceneRuntime(f.root), /outside the reviewed/)
})

test('two core installations fail even when their package versions are identical', t => {
  const f = fixture(t)
  f.write('node_modules/expo/node_modules/expo-modules-core/package.json', { name: 'expo-modules-core', version: '57.0.18' })
  assert.throws(() => verifyInstalledSceneRuntime(f.root), /second installed ExpoModulesCore/)
})

test('generated migration does not hide a stale CocoaPods install', t => {
  const f = fixture(t)
  f.write('ios/Pods/Local Podspecs/ExpoModulesCore.podspec.json', { version: '57.0.4' })
  assert.throws(() => verifyIosSceneLifecycle({ projectRoot: f.root, loadPlist: f.loadPlist }), /pod is stale/)
})

test('a runtime present in node_modules must also be compiled by Pods', t => {
  const f = fixture(t)
  f.write('ios/Pods/Pods.xcodeproj/project.pbxproj', 'ExpoAppSceneDelegate.swift in Sources')
  assert.throws(() => verifyIosSceneLifecycle({ projectRoot: f.root, loadPlist: f.loadPlist }), /Pods must compile/)
})

test('an old packaged app fails even when the generated project is migrated', t => {
  const f = fixture(t)
  f.write('Example.app/Info.plist', {})
  assert.throws(() => verifyIosSceneLifecycle({ projectRoot: f.root, app: path.join(f.root, 'Example.app'), loadPlist: f.loadPlist }), /Packaged app: missing/)
})

test('package scene configuration must match the generated target exactly', t => {
  const f = fixture(t)
  const info = sceneInfo()
  info.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0].UISceneConfigurationName = 'Other Configuration'
  f.write('Example.app/Info.plist', info)
  assert.throws(() => verifyIosSceneLifecycle({ projectRoot: f.root, app: path.join(f.root, 'Example.app'), loadPlist: f.loadPlist }), /differs from the generated/)
})
