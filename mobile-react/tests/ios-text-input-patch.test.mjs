import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyInstalledTextInputPatch, validateReactNativeSourceBuild, validateTextInputSymbols,
  validateMatchingUUIDs } from '../scripts/verify-ios-text-input-patch.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function nativeInputs() {
  return {
    properties: { 'ios.buildReactNativeFromSource': 'true' },
    locks: { 'Podfile.lock': '  - React-RCTFabric (0.86.0):\n  - React-FabricComponents (0.86.0):',
      'Manifest.lock': '  - React-RCTFabric (0.86.0):\n  - React-FabricComponents (0.86.0):' },
    podspecs: { 'React-RCTFabric': { version: '0.86.0' }, 'React-FabricComponents': { version: '0.86.0' } },
    projectDirectory: '/fixture/ios/Pods', canonicalize: value => value,
    expectedSources: { 'React-RCTFabric': '/fixture/node_modules/react-native/RCTTextInputComponentView.mm',
      'React-FabricComponents': '/fixture/node_modules/react-native/RCTAttributedTextUtils.mm' },
    podsProject: { rootObject: 'root', objects: {
      root: { isa: 'PBXProject', targets: ['fabric', 'components'], mainGroup: 'group' },
      group: { isa: 'PBXGroup', sourceTree: '<group>', path: '../../node_modules/react-native', children: ['input', 'utils'] },
      fabric: { isa: 'PBXNativeTarget', name: 'React-RCTFabric', buildPhases: ['fabricSources'] },
      components: { isa: 'PBXNativeTarget', name: 'React-FabricComponents', buildPhases: ['componentSources'] },
      fabricSources: { isa: 'PBXSourcesBuildPhase', files: ['inputBuild'] },
      componentSources: { isa: 'PBXSourcesBuildPhase', files: ['utilsBuild'] },
      inputBuild: { isa: 'PBXBuildFile', fileRef: 'input' }, utilsBuild: { isa: 'PBXBuildFile', fileRef: 'utils' },
      input: { isa: 'PBXFileReference', sourceTree: '<group>', path: 'RCTTextInputComponentView.mm' },
      utils: { isa: 'PBXFileReference', sourceTree: '<group>', path: 'RCTAttributedTextUtils.mm' },
    } },
  }
}
const legacy = '__Z36RCTIsAttributedStringEffectivelySameP18NSAttributedStringS0_P12NSDictionaryRKN8facebook5react14TextAttributesE'
const patched = `${legacy}b`

test('installed RN package contains the reviewed production and native test backport', () => {
  assert.equal(verifyInstalledTextInputPatch(root).version, '0.86.0')
})
test('both actual native targets compile the backported provider and caller', () => {
  validateReactNativeSourceBuild(nativeInputs())
})
test('config-only source intent does not accept missing generated source phases', () => {
  const input = nativeInputs()
  input.podsProject.objects.componentSources.files = []
  assert.throws(() => validateReactNativeSourceBuild(input), /must compile RCTAttributedTextUtils/)
})
test('a filename in a resources phase cannot masquerade as compiled source', () => {
  const input = nativeInputs()
  input.podsProject.objects.fabricSources.isa = 'PBXResourcesBuildPhase'
  assert.throws(() => validateReactNativeSourceBuild(input), /must compile RCTTextInputComponentView/)
})
test('a same-named stale copy in the correct target cannot satisfy installed-source provenance', () => {
  const input = nativeInputs()
  input.podsProject.objects.utils.path = '../stale-copy/RCTAttributedTextUtils.mm'
  assert.throws(() => validateReactNativeSourceBuild(input), /exact hashed installed/)
})
test('SOURCE_ROOT and absolute groups resolve the same canonical installed sources', () => {
  const input = nativeInputs()
  input.podsProject.objects.group.sourceTree = 'SOURCE_ROOT'
  validateReactNativeSourceBuild(input)
  input.podsProject.objects.group.sourceTree = '<absolute>'
  input.podsProject.objects.group.path = '/fixture/node_modules/react-native'
  validateReactNativeSourceBuild(input)
})
test('generated prebuilt settings and ambient native-core overrides are rejected', () => {
  const input = nativeInputs()
  input.properties['ios.buildReactNativeFromSource'] = 'false'
  assert.throws(() => validateReactNativeSourceBuild(input), /Generated Podfile/)
  for (const key of ['RCT_USE_PREBUILT_RNCORE', 'RCT_USE_RN_DEP']) {
    assert.throws(() => validateReactNativeSourceBuild({ ...nativeInputs(), environment: { [key]: '1' } }), /must not override/)
  }
})
test('a stale precompiled lock or local pod version cannot pass', () => {
  const input = nativeInputs()
  input.locks['Manifest.lock'] += '\n  - React-Core-prebuilt (0.86.0):'
  assert.throws(() => validateReactNativeSourceBuild(input), /precompiled/)
  input.locks = nativeInputs().locks
  input.podspecs['React-RCTFabric'].version = '0.86.1'
  assert.throws(() => validateReactNativeSourceBuild(input), /local podspec/)
})
test('the linked five-argument implementation is required, not just an undefined caller', () => {
  assert.throws(() => validateTextInputSymbols({ defined: legacy, undefined: patched }), /missing the compiled/)
  assert.deepEqual(validateTextInputSymbols({ defined: patched, undefined: '' }),
    { compiledBackport: true, legacyOverloadPresent: false })
})
test('old four-argument ABI can be dead-stripped only when no bundled consumer needs it', () => {
  assert.throws(() => validateTextInputSymbols({ defined: patched, undefined: legacy }), /unresolved native ABI/)
  assert.equal(validateTextInputSymbols({ defined: `${legacy}\n${patched}`, undefined: `${legacy}\n${patched}` }).legacyOverloadPresent, true)
})
test('archive symbols must match the executable UUID and architecture', () => {
  const uuid = '11111111-2222-3333-4444-555555555555'
  validateMatchingUUIDs(`UUID: ${uuid} (arm64) app`, `UUID: ${uuid} (arm64) symbols`)
  assert.throws(() => validateMatchingUUIDs(`UUID: ${uuid} (arm64) app`, `UUID: ${uuid} (x86_64) symbols`), /another build/)
  assert.throws(() => validateMatchingUUIDs(`UUID: ${uuid} (arm64) app`, 'UUID: AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE (arm64) symbols'), /another build/)
  assert.throws(() => validateMatchingUUIDs('', ''), /no Mach-O UUID/)
})
