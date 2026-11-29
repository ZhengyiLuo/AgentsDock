import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(projectRoot, 'scripts/verify-ios-native-dependencies.mjs')
const app = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
const modules = [
  ['expo-video', 'ExpoVideo', 'VideoPlayer.swift'],
  ['expo-camera', 'ExpoCamera', 'CameraViewModule.swift'],
  ['expo-image', 'ExpoImage', 'ImageModule.swift'],
  ['@expo/ui', 'ExpoUI', 'RNHostView.swift'],
  ['expo-media-library', 'ExpoMediaLibrary', 'MediaLibraryNextModule.swift'],
].map(([name, pod, source]) => ({ name, pod, source,
  version: JSON.parse(fs.readFileSync(path.join(projectRoot, 'node_modules', name, 'package.json'), 'utf8')).version,
}))

function fixture(t) {
  const parent = path.join(projectRoot, 'build')
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'image-parity-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, value) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const config = structuredClone(app)
  config.expo.autolinking.ios.buildFromSource = modules.map(module => module.name)
  write('package.json', config)
  // Use the actual installed source packages; only generated CocoaPods inputs
  // are fixtures. Execute the complete production guard as a child process.
  fs.symlinkSync(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
  fs.symlinkSync(path.join(projectRoot, 'modules'), path.join(root, 'modules'), 'dir')
  for (const module of modules) write(`ios/Pods/Local Podspecs/${module.pod}.podspec.json`, { version: module.version })
  const lock = [...modules.map(module => `  - ${module.pod} (${module.version}):`), '  - AgentsDockNativeVideo (1.0.0):'].join('\n')
  write('ios/Podfile.lock', lock)
  write('ios/Pods/Manifest.lock', lock)
  const sources = [...modules.map(module => `${module.source} in Sources`), 'AgentsDockNativeVideoView.swift in Sources'].join('\n')
  write('ios/Pods/Pods.xcodeproj/project.pbxproj', sources)
  write('ios/Example.xcworkspace/contents.xcworkspacedata', '<FileRef location = "group:Pods/Pods.xcodeproj"/>')
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', timeout: 30_000 })
  return { root, write, config, lock, sources, run }
}

test('installed ExpoImage source passes the complete native dependency guard', t => {
  const result = fixture(t).run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /ExpoImage \d+\.\d+\.\d+/)
})

const failures = [
  ['missing source-build opt-in', f => {
    f.config.expo.autolinking.ios.buildFromSource = f.config.expo.autolinking.ios.buildFromSource.filter(name => name !== 'expo-image')
    f.write('package.json', f.config)
  }, /ExpoImage must build against/],
  ['stale image podspec', f => f.write('ios/Pods/Local Podspecs/ExpoImage.podspec.json', { version: '0.0.0' }), /ExpoImage local podspec/],
  ['stale Podfile lock', f => f.write('ios/Podfile.lock', f.lock.replace(/ExpoImage \([^)]+\)/, 'ExpoImage (0.0.0)')), /Podfile.lock does not match expo-image/],
  ['stale installed manifest', f => f.write('ios/Pods/Manifest.lock', f.lock.replace(/ExpoImage \([^)]+\)/, 'ExpoImage (0.0.0)')), /Pods\/Manifest.lock does not match expo-image/],
  ['image source missing from build', f => f.write('ios/Pods/Pods.xcodeproj/project.pbxproj', f.sources.replace('ImageModule.swift in Sources', '')), /ExpoImage is not compiled/],
  ['precompiled image framework retained', f => f.write('ios/Pods/Pods.xcodeproj/project.pbxproj', `${f.sources}\nExpoImage.xcframework`), /ExpoImage must not use an ABI-incompatible/],
]
for (const [name, mutate, expected] of failures) {
  test(`native parity rejects ${name}`, t => {
    const f = fixture(t)
    mutate(f)
    const result = f.run()
    assert.equal(result.status, 1)
    assert.match(result.stderr, expected)
  })
}
