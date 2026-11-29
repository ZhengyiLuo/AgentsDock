import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

function inlineGuard(workflow, name) {
  const step = workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0]
  assert.ok(step, `Missing ${name}`)
  const source = step.match(/node --input-type=module <<'JS'\n([^]*?)\n          JS(?:\n|$)/)?.[1]
  assert.ok(source, `Missing executable guard in ${name}`)
  return source.split('\n').map(line => line.slice(10)).join('\n').replace(/^import .*;\n/gm, '')
}

for (const [file, platform, prefix] of [
  ['ios-mobile-qa.yml', 'IOSSIMULATOR', 'iphonesimulator'],
  ['ios-testflight.yml', 'IOS', 'iphoneos'],
]) {
  const workflow = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8')
  const selectedGuard = inlineGuard(workflow, 'Require Xcode 27 and iOS 27.1 or newer SDKs')
  const packageGuard = inlineGuard(workflow, 'Require the built app to use the Duo SDK')

  test(`${file}: SDK gates precede credentials, builds and artifact publication`, () => {
    assert.match(workflow, /node --test .*scripts\/tests\/ios_toolchain_guard\.test\.mjs/)
    const selected = workflow.indexOf('name: Require Xcode 27 and iOS 27.1 or newer SDKs')
    const packaged = workflow.indexOf('name: Require the built app to use the Duo SDK')
    assert.ok(selected < workflow.indexOf('pnpm install --frozen-lockfile'))
    assert.ok(selected < workflow.indexOf('xcodebuild -quiet'))
    assert.ok(packaged > workflow.indexOf('xcodebuild -quiet'))
    if (file === 'ios-testflight.yml') {
      assert.ok(selected < workflow.indexOf('name: Check Apple access and build-number availability'))
      assert.ok(packaged < workflow.indexOf('name: Cloud sign and upload'))
    } else {
      assert.ok(packaged < workflow.indexOf('name: Verify and package only the app with its source manifest'))
      assert.ok(packaged < workflow.indexOf('uses: actions/upload-artifact@'))
    }
  })

  test(`${file}: selected toolchain rejects old, missing and malformed SDKs`, () => {
    function check(overrides = {}) {
      const values = { xcode: 'Xcode 27.2\nBuild version 27B52\n', iphoneos: '27.2\n', iphonesimulator: '27.2\n', ...overrides }
      const calls = []
      runInNewContext(selectedGuard, {
        assert,
        console: { log() {} },
        execFileSync(command, args) {
          calls.push([command, ...args])
          if (command === 'xcodebuild') {
            assert.equal(JSON.stringify(args), JSON.stringify(['-version']))
            return values.xcode
          }
          assert.equal(command, 'xcrun')
          assert.equal(JSON.stringify(args), JSON.stringify(['--sdk', args[1], '--show-sdk-version']))
          assert.ok(['iphoneos', 'iphonesimulator'].includes(args[1]))
          return values[args[1]]
        },
      })
      assert.equal(calls.length, 3, 'Both actual SDKs must be inspected')
    }
    check()
    check({ iphoneos: '27.1', iphonesimulator: '27.1' })
    check({ iphoneos: '27.1.1', iphonesimulator: '27.2.1' })
    for (const sdk of ['26.5', '27.0', '', 'unknown', '27.1beta', '27.1\n26.5']) {
      assert.throws(() => check({ iphoneos: sdk }), undefined, `device SDK ${JSON.stringify(sdk)}`)
      assert.throws(() => check({ iphonesimulator: sdk }), undefined, `Simulator SDK ${JSON.stringify(sdk)}`)
    }
    for (const xcode of ['', 'Xcode 26.6\nBuild version 17F113', 'Xcode 27.2 beta\nBuild version 27B52', 'Xcode 27.2']) {
      assert.throws(() => check({ xcode }), undefined, `Xcode ${JSON.stringify(xcode)}`)
    }
  })

  test(`${file}: packaged binary SDK is checked independently of Info.plist claims`, () => {
    function check(overrides = {}) {
      const values = { sdk: '27.2', platform, xcode: '2720', executable: 'AgentsDock', ...overrides }
      const info = {
        CFBundleExecutable: values.executable,
        DTSDKName: values.plistSdk ?? `${prefix}${values.sdk}`,
        DTXcode: values.xcode,
      }
      const app = '/isolated/AgentsDock.app'
      let calls = 0
      runInNewContext(packageGuard, {
        assert, path,
        console: { log() {} },
        process: { env: { IOS_VALIDATION_APP: app, IOS_VALIDATION_PLATFORM: platform, IOS_VALIDATION_SDK_PREFIX: prefix } },
        execFileSync(command, args) {
          calls++
          if (command === '/usr/bin/plutil') {
            assert.equal(JSON.stringify(args), JSON.stringify(['-convert', 'json', '-o', '-', `${app}/Info.plist`]))
            return JSON.stringify(info)
          }
          assert.equal(command, 'xcrun')
          assert.equal(JSON.stringify(args), JSON.stringify(['vtool', '-show-build', `${app}/AgentsDock`]))
          return values.output ?? `${app}/AgentsDock:\nLoad command 11\n      cmd LC_BUILD_VERSION\n platform ${values.platform}\n    minos 16.4\n      sdk ${values.sdk}\n   ntools 1\n`
        },
      })
      assert.equal(calls, 2, 'Inspect the Mach-O build command as well as Info.plist')
    }
    check()
    check({ sdk: '27.1', xcode: '2710' })
    for (const bad of [
      { sdk: '26.5' }, { sdk: '27.0' }, { sdk: '27.0', plistSdk: `${prefix}27.2` },
      { sdk: '' }, { sdk: '27.2beta' }, { sdk: '27.2\n      sdk 26.5' },
      { platform: 'MACOS' }, { platform: `${platform}\n platform ${platform}` },
      { plistSdk: `${prefix}26.5` }, { plistSdk: 'iphoneos27.2garbage' },
      { xcode: '2660' }, { xcode: '' }, { xcode: '27.2' },
      { executable: '../Unexpected' }, { output: 'no Mach-O build command' },
    ]) assert.throws(() => check(bad), undefined, JSON.stringify(bad))
  })
}
