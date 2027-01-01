import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { installVoiceActivity } = require('../plugins/withVoiceActivity.cjs')
const { loadExpoPlist } = require('../plugins/withIosNoAnalyticsPrivacy.cjs')
const xcode = require(require.resolve('xcode', { paths: [require.resolve('expo/config-plugins')] }))
const config = require('../app.json').expo

test('Expo embeds one voice-only extension and preserves host identity on repeated prebuild', t => {
  assert.ok(config.plugins.includes('./plugins/withVoiceActivity.cjs'))
  assert.ok(config.ios.infoPlist.UIBackgroundModes.includes('audio'))
  const root = fs.mkdtempSync(path.resolve('.voice-prebuild-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const pbxproj = path.join(root, 'project.pbxproj')
  fs.writeFileSync(pbxproj, execFileSync('tar', [
    '-xOzf', path.join(path.dirname(require.resolve('expo/package.json')), 'template.tgz'),
    'package/ios/HelloWorld.xcodeproj/project.pbxproj',
  ]))
  const project = () => xcode.project(pbxproj).parseSync()
  const before = project().pbxXCBuildConfigurationSection()
  for (const variant of [config, {
    ...config, scheme: 'agentsdock-dev',
    ios: { ...config.ios, buildNumber: '999', bundleIdentifier: config.ios.bundleIdentifier + '.dev' },
  }]) {
    const current = project()
    installVoiceActivity(current, root, variant)
    fs.writeFileSync(pbxproj, current.writeSync())
    const parsed = project()
    const objects = parsed.hash.project.objects
    for (const [key, value] of Object.entries(before)) {
      assert.deepEqual(objects.XCBuildConfiguration[key], value)
    }
    const host = parsed.getFirstTarget().firstTarget
    assert.equal(host.dependencies.length, 1)
    const target = objects.PBXNativeTarget[objects.PBXTargetDependency[host.dependencies[0].value].target]
    assert.equal(target.name, '"AgentsDockVoiceActivity"')
    const embed = host.buildPhases.map(p => objects.PBXCopyFilesBuildPhase[p.value]).filter(Boolean)
    assert.equal(embed.length, 1)
    assert.equal(Number(embed[0].dstSubfolderSpec), 13)
    assert.equal(objects.PBXBuildFile[embed[0].files[0].value].fileRef, target.productReference)
    const sources = target.buildPhases.map(p => objects.PBXSourcesBuildPhase[p.value]).find(Boolean)
    assert.deepEqual(sources.files.map(p => p.comment), [
      'AgentsDockVoiceAttributes.swift in Sources', 'AgentsDockVoiceActivity.swift in Sources',
    ])
    for (const { value } of objects.XCConfigurationList[target.buildConfigurationList].buildConfigurations) {
      const settings = objects.XCBuildConfiguration[value].buildSettings
      assert.equal(settings.PRODUCT_BUNDLE_IDENTIFIER, '"' + variant.ios.bundleIdentifier + '.VoiceActivity"')
      assert.equal(settings.VOICE_RETURN_SCHEME, '"' + variant.scheme + '"')
      assert.equal(settings.APPLICATION_EXTENSION_API_ONLY, 'YES')
      assert.equal(settings.SKIP_INSTALL, 'YES')
    }
    const info = loadExpoPlist().parse(fs.readFileSync(path.join(root, 'AgentsDockVoiceActivity', 'Info.plist'), 'utf8'))
    assert.equal(info.NSExtension.NSExtensionPointIdentifier, 'com.apple.widgetkit-extension')
    assert.equal(info.CFBundleShortVersionString, variant.version)
    assert.equal(info.CFBundleVersion, variant.ios.buildNumber)
  }
})
