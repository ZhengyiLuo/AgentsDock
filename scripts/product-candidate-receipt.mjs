#!/usr/bin/env node
// Offline seal for a scoped macOS + server rehearsal. NEVER a release receipt.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { lstat, open, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyServerBundleIdentity } from './product-release.mjs'
import { validateDescriptor } from './stage_coordinated_release.mjs'
import { verifyArchiveBytes } from './verify_npm_publication.mjs'

const HASH = /^[a-f0-9]{64}$/
const SHA = /^[a-f0-9]{40}$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const CANDIDATE_KIND = 'agentsdock-macos-candidate'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Stable support is deliberately scoped to this reviewed release, not an
// authorization to turn arbitrary stable packages into production acceptance.
export function candidateTrack(version) {
  if (version === '1.0.9' || version === '1.0.10' || version === '1.0.11' || version === '1.0.12' || version === '1.0.13' || version === '1.0.14') return 'stable'
  assert(typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.[1-9]\d*$/.test(version),
    'Candidate rehearsal requires a numbered beta or reviewed stable 1.0.9/1.0.10/1.0.11/1.0.12/1.0.13/1.0.14')
  return 'beta'
}

const DESKTOP_106 = Object.freeze({ version: '1.0.6', track: 'stable', repository: 'AgentsDock-Releases',
  checksumSha256: '4bbe9fb4db61234542116f5de518872ebd4f2aa0805b1c06afd2032282eed828',
  zipSha256: '1ca6530cf72818d26e68af571f77d2eb0473e0e7b07923358f696b4a1673b7ee',
  metadataSha256: '88dfc858c4390eb1544603bb37c07cc43f4b1bf4e12ef1efd3567fa58008268e' })
export const STABLE_BASELINES = Object.freeze({
  stable108: Object.freeze({ desktop: DESKTOP_106, subscription: 'stable', server: Object.freeze({ version: '1.0.8', track: 'stable',
    sourceSha: '8a965007408c6ab9672d746366b9fc0bd58feff6',
    manifestSha256: '64881777ab0ebf8ad029ec1f4f1212e1699f9ee7a1d62420ae32e5f3dcfe7198',
    signatureSha256: 'e224f89215b2b0d047a49aa0264ff803ef96c3ea71a6a39985b68eef67b6f18d',
    archiveSha256: 'c9846ca863312478f64979cc579feea521902dc23c15f0f30ca5eebdb544808f', archiveBytes: 3721335 }) }),
  beta1085: Object.freeze({ desktop: Object.freeze({ version: '1.0.8-beta.5', track: 'beta', repository: 'AgentsDock',
    sourceSha: '85327b94a378c441949da5e775e265626743b6c6',
    checksumSha256: '07460d66d1f97713b83a8a0542c8e5f5e481ed8724fc9ef77b2a036690e366ae',
    zipSha256: 'dc481f894ef6fe4607f8d439722b7c526f1e795f8e0ac6ce13e7af070ef29299',
    metadataSha256: '767711f1a1cf8049f73feaa2a095f4d3905e1dc10ee54ff8d70b8d45d8961f6f' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.8-beta.5', track: 'beta', sourceSha: '85327b94a378c441949da5e775e265626743b6c6',
      manifestSha256: '43fc9b2ebbdca7df6040dcc0536adf96a8cdd408a4e88cf9e3e7809e8886d858',
      signatureSha256: '615187db81d9d56e6d3ae962d164087f1905cb95582207ae4e11562433eaf019',
      archiveSha256: '406a69593c78b8fc76d3fccf489c177c69316ef8e48c694f8a7263acc873a87d', archiveBytes: 3722548 }) })
})

export function stableBaselineProfile(name, candidateVersion) {
  assert(candidateVersion === '1.0.9' && Object.hasOwn(STABLE_BASELINES, name), 'Unknown stable 1.0.9 baseline profile')
  return STABLE_BASELINES[name]
}

// Public beta.1 bytes authenticated independently of every candidate receipt.
// Keep historical beta.2 through beta.5 replay and the reviewed beta.6 journey exact;
// this is not a general mutable baseline selector or candidate acceptance.
export const BETA1101_CANDIDATE_VERSIONS = Object.freeze(['1.0.10-beta.2', '1.0.10-beta.3', '1.0.10-beta.4', '1.0.10-beta.5', '1.0.10-beta.6'])
export const BETA1101_BASELINE = Object.freeze({
  desktop: Object.freeze({ version: '1.0.10-beta.1', buildNumber: '1245', track: 'beta', repository: 'AgentsDock',
    sourceSha: '7790690fc91f0d6331b265820ef64234f5213abd',
    checksumSha256: 'bf692d32c2b86d1b117761b1a9bd46e9bbe285b11a3fa57be44f965585d4505c',
    zipSha256: '6ba42d86aa8bfd36f3c6abf8e90b385a16c4f5bf857ef171bb35453054e420d4',
    metadataSha256: 'b923370acefed234af4bdd107a92ebcfbf388b98b75d750813953ef3e751bea8' }),
  subscription: 'beta',
  server: Object.freeze({ version: '1.0.10-beta.1', track: 'beta', sourceSha: '7790690fc91f0d6331b265820ef64234f5213abd',
    manifestSha256: '01286c1d46b6c0673d849b23b258056ebba35068e195ae500e789eb82b21f3fc',
    signatureSha256: '52286edbd8bf9c40bee555ff9defb4e223ba002eec749d1043609d4171281986',
    archiveSha256: '050ddc103670df77b3fe31236cd119c71d7b933e0948b7cf85f92afe2ce2056b', archiveBytes: 3727576 })
})

const BETA11212_BASELINE = Object.freeze({
  desktop: Object.freeze({ version: '1.0.12-beta.12', buildNumber: '1284', track: 'beta', repository: 'AgentsDock',
    sourceSha: 'b330de5ae3ed89a5763c505d6485270197f7181a', checksumSha256: 'c14d3d795d7a95e472ee70cade3ff039c90d2272877e2dfa9a9d6358b7a8e208',
    zipSha256: '980d5997cd33b79fbcdbdf252d3611f668afe6e6e0d5e4b23839df06bcfd30cf', metadataSha256: '7f31958f059ea49dfc38048dc00d7076726ea11ff0dedb49fc927ab635c5c783' }),
  subscription: 'beta',
  server: Object.freeze({ version: '1.0.12-beta.12', track: 'beta', sourceSha: 'b330de5ae3ed89a5763c505d6485270197f7181a',
    manifestSha256: '693e3f31a2f95bc5514f1804e11230805ed1407906d9c9c6f3657c429da78829', signatureSha256: '2364375a04c574519ece67749236ba176fa8e146c362c73664756bb088268f27',
    archiveSha256: '222107e54ec3ed57d66f9d9c7f8f53ac878e3341793c61d48d7858c09e890909', archiveBytes: 3957376 })
})

export function candidateBaselineProfile(name, candidateVersion) {
  if (candidateVersion === '1.0.15-beta.5') {
    assert(Object.hasOwn(BETA1155_BASELINES, name), 'Unknown 1.0.15-beta.5 baseline profile')
    return BETA1155_BASELINES[name]
  }
  if (candidateVersion === '1.0.15-beta.4') {
    assert(Object.hasOwn(BETA1154_BASELINES, name), 'Unknown 1.0.15-beta.4 baseline profile')
    return BETA1154_BASELINES[name]
  }
  if (['1.0.15-beta.2', '1.0.15-beta.3'].includes(candidateVersion)) {
    assert(Object.hasOwn(BETA1152_BASELINES, name), `Unknown ${candidateVersion} baseline profile`)
    return BETA1152_BASELINES[name]
  }
  if (candidateVersion === '1.0.15-beta.1') {
    assert(Object.hasOwn(BETA1151_BASELINES, name), 'Unknown 1.0.15-beta.1 baseline profile')
    return BETA1151_BASELINES[name]
  }
  if (candidateVersion === '1.0.13' || candidateVersion === '1.0.14') {
    assert(Object.hasOwn(STABLE113_BASELINES, name), 'Unknown reviewed stable baseline profile')
    return STABLE113_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.13' && name === 'beta11212') return BETA11212_BASELINE
  if (candidateVersion === '1.0.12') {
    assert(Object.hasOwn(BETA1127_BASELINES, name), 'Unknown stable 1.0.12 baseline profile')
    return BETA1127_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.7' || candidateVersion === '1.0.12-beta.8' || candidateVersion === '1.0.12-beta.9' || candidateVersion === '1.0.12-beta.10' || candidateVersion === '1.0.12-beta.12' || candidateVersion === '1.0.12-beta.13') {
    assert(Object.hasOwn(BETA1127_BASELINES, name), 'Unknown beta 1.0.12-beta.7 baseline profile')
    return BETA1127_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.6') {
    assert(Object.hasOwn(BETA1126_BASELINES, name), 'Unknown beta 1.0.12-beta.6 baseline profile')
    return BETA1126_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.5') {
    assert(Object.hasOwn(BETA1125_BASELINES, name), 'Unknown beta 1.0.12-beta.5 baseline profile')
    return BETA1125_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.3') {
    assert(Object.hasOwn(BETA1123_BASELINES, name), 'Unknown beta 1.0.12-beta.3 baseline profile')
    return BETA1123_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.2') {
    assert(Object.hasOwn(BETA1122_BASELINES, name), 'Unknown beta 1.0.12-beta.2 baseline profile')
    return BETA1122_BASELINES[name]
  }
  if (candidateVersion === '1.0.12-beta.1') {
    assert(Object.hasOwn(BETA1121_BASELINES, name), 'Unknown beta 1.0.12-beta.1 baseline profile')
    return BETA1121_BASELINES[name]
  }
  if (candidateVersion === '1.0.11') {
    assert(Object.hasOwn(STABLE111_BASELINES, name), 'Unknown stable 1.0.11 baseline profile')
    return STABLE111_BASELINES[name]
  }
  if (candidateVersion === '1.0.10') {
    assert(Object.hasOwn(STABLE110_BASELINES, name), 'Unknown stable 1.0.10 baseline profile')
    return STABLE110_BASELINES[name]
  }
  if (name === 'beta1101') {
    assert(BETA1101_CANDIDATE_VERSIONS.includes(candidateVersion), 'Beta.1 baseline requires an exact reviewed beta.2, beta.3, beta.4, beta.5 or beta.6 candidate')
    return BETA1101_BASELINE
  }
  return stableBaselineProfile(name, candidateVersion)
}

// Independently downloaded public 1.0.9 bytes; these are incumbent pins, never
// substituted for candidate identity. The beta.1 promotion reuses its existing
// exact baseline without expanding historical beta candidate admission.
export const STABLE110_BASELINES = Object.freeze({
  stable109: Object.freeze({ desktop: Object.freeze({ version: '1.0.9', buildNumber: '1243', track: 'stable', repository: 'AgentsDock',
    sourceSha: '33c21482170010108830aef8009831d5d1da624c',
    checksumSha256: '8b5c44b5872392f89cd43b9996ba658c2d364c541748b0cb05f2801258f2be5c',
    zipSha256: '4d5125a374a1e20ea15a4aa42d9d5c2eb36a7f8ed46ab694500c0ba5e38eeeb9',
    metadataSha256: 'c9ff3b5239465355138a2f7e21f3ede18ebc2b00d30bf14a332ffa2b408d262e' }), subscription: 'stable',
    server: Object.freeze({ version: '1.0.9', track: 'stable', sourceSha: '33c21482170010108830aef8009831d5d1da624c',
      manifestSha256: '58cffd8372f495f18dcf77d1aff0c8240543548e3b1fa984d35c8993e024df1d',
      signatureSha256: '8c620b91e45687102ef5e67aa239297578dc8110f9576aa1d45ebb0b733e4fc5',
      archiveSha256: '33ca47b105e8d2e8256df6b5c199e0e95972f9228399d8944e32c2e910de8ab8', archiveBytes: 3726608 }) }),
  beta1101: BETA1101_BASELINE,
})

// Independently verified public stable 1.0.10 and beta.12 artifacts.
// Only the exact 1.0.11 promotion admits these baselines.
export const STABLE111_BASELINES = Object.freeze({
  stable110: Object.freeze({ desktop: Object.freeze({ version: '1.0.10', buildNumber: '1251', track: 'stable', repository: 'AgentsDock',
    sourceSha: '4f0a5c25a95574f21b0505320a03edcbfb877765',
    checksumSha256: 'ff944031ebd114fca66d96c70e432d68c94fe1b6576be972ec983a487a286548',
    zipSha256: 'e96564f8365a6f9cd4d608a150490518504d5fc6fe6502f3aa91bc6de83b10da',
    metadataSha256: 'c46d73a134d4cc745f091212ae3f337bf99ddc832e462e22cd9bea3123579578' }), subscription: 'stable',
    server: Object.freeze({ version: '1.0.10', track: 'stable', sourceSha: '4f0a5c25a95574f21b0505320a03edcbfb877765',
      manifestSha256: '51cfecbccde885ea9f7f92ed70cdd228a7ed1faba536d871815d33551b25e0be',
      signatureSha256: 'd0155d06c393001e0ac2a687f24df38fb528f80d9724782780de74ee0a1624d0',
      archiveSha256: 'd599c4ecc6aaa5ddf93ec34d12dfb9848e3298a582bd92be6dc333d723cb2d1c', archiveBytes: 3740373 }) }),
  beta11112: Object.freeze({ desktop: Object.freeze({ version: '1.0.11-beta.12', buildNumber: '1267', track: 'beta', repository: 'AgentsDock',
    sourceSha: 'ab95ad3284f91997c2b249ac413b155f99c09ce6',
    checksumSha256: '61200487717e08fe489970c64ca012c75ee75be9e8e0482ca61501c07ca688c2',
    zipSha256: '567154dbab6e8e111a369f43f9f972aad6ec03ec46d33b99af3494f14c9837c0',
    metadataSha256: 'b5c260d7e7823a9d6d249df5fcd555d4380ef960178bad191b7d1dda5cfc3303' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.11-beta.12', track: 'beta', sourceSha: 'ab95ad3284f91997c2b249ac413b155f99c09ce6',
      manifestSha256: 'e67427cd1a7ee014e0a44e583a16f3a25011370c3b681ff67d496b5a3bb79938',
      signatureSha256: '59759b31c1dc0bd48460ab7f850c1a954424d548eed59513becf3129e0e9bba2',
      archiveSha256: '856ca05ba216582955a639ed276f8735f9468be5fa7527c43305a1e75a8c560f', archiveBytes: 3876556 }) })
})

// Public stable 1.0.11 bytes verified independently of the new candidate.
// Only the exact beta.1 journey may opt this stable installation into Beta.
export const BETA1121_BASELINES = Object.freeze({
  stable111: Object.freeze({ desktop: Object.freeze({ version: '1.0.11', buildNumber: '1268', track: 'stable', repository: 'AgentsDock',
    sourceSha: 'f9823e0da915a82d0a2974c9894e11e4c591444b',
    checksumSha256: 'ca719f6885fdf4a4160cdde5b232e2bdcdc0f3476cb18255aebe5e2cf2327a62',
    zipSha256: 'cd320a9e3b03a71810785f844c41cc799235ba5a68a201dd2b13a392825f15c4',
    metadataSha256: 'b0cdf5569954937a2605d5f1268b68a4de403483b5817131460d832183fd9820' }), subscription: 'stable',
    server: Object.freeze({ version: '1.0.11', track: 'stable', sourceSha: 'f9823e0da915a82d0a2974c9894e11e4c591444b',
      manifestSha256: '034a8579031160b974bff378775b6114c627e64591da03d15e278f7dd7cb0d77',
      signatureSha256: '8f5b471903669c23dda799ff60a88a3fd2dfbce7fd6145cafd834fdc8df8b279',
      archiveSha256: '1aa501646d64e15d9ad20e1621ef51df158b31428858e2841755a48ef81151e8', archiveBytes: 3876555 }) }),
  beta11112: STABLE111_BASELINES.beta11112,
})

// Public beta.1 bytes independently checked before preparing beta.2. Preserve
// the old journeys and admit only this exact new stable/beta upgrade pair.
export const BETA1122_BASELINES = Object.freeze({
  stable111: BETA1121_BASELINES.stable111,
  beta1121: Object.freeze({ desktop: Object.freeze({ version: '1.0.12-beta.1', buildNumber: '1269', track: 'beta', repository: 'AgentsDock',
    sourceSha: 'c52aad2ed807a911000e41ffc0ade24d7edd4778',
    checksumSha256: '8607b21895a52cd4acedb408f86173bf70f24d8d61e22c8d8946ddb294d98a3a',
    zipSha256: '2f4fb729aac233db7b7c4b855701398ead2165e711206aa11f932f7117294742',
    metadataSha256: '095c61b34065ee83c71985ad15732b9b49fcc00dc6082f066454d8c6ed728ca8' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.12-beta.1', track: 'beta', sourceSha: 'c52aad2ed807a911000e41ffc0ade24d7edd4778',
      manifestSha256: 'acd800f9a7b3356d27293b6a98328b66a9e693eee695fedb2a8b54e642f9654d',
      signatureSha256: '4a262de3a11a59acf15d40d077c5a6c842e6bdaa9d9bd4b6d0d09efb2400216d',
      archiveSha256: '19da85e7a0f8a19af52fa3e5b5cf627c6c466a017e7b8d54561bb5751df28cad', archiveBytes: 3897427 }) }),
})

// Independently downloaded beta.2 release and official-registry archive. The
// new journey preserves all historical pins and admits only beta.3.
export const BETA1123_BASELINES = Object.freeze({
  stable111: BETA1121_BASELINES.stable111,
  beta1122: Object.freeze({ desktop: Object.freeze({ version: '1.0.12-beta.2', buildNumber: '1270', track: 'beta', repository: 'AgentsDock',
    sourceSha: '9e816c6b3b73508a47764b4d4ea546e41bcd3857',
    checksumSha256: 'd936c89bba528d97e5345202cbe41d3149272a2fd625c4a9dfcc15092850e15c',
    zipSha256: '34705c4cd52d46bb1c82ace3129814410085238cd6e2c9af0b4e09fb755af124',
    metadataSha256: 'c2e1f393c7e7a5eac994abaa41ec362ece257ca9464e439e3b64d1272d7de473' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.12-beta.2', track: 'beta', sourceSha: '9e816c6b3b73508a47764b4d4ea546e41bcd3857',
      manifestSha256: 'd505fdf9ae3608f58e66519afe6f3a9a46df54cacc6a1ed58173584ee69bc327',
      signatureSha256: '6882ae6e11d314d37acc63a936263433c974287da98b6595cef44f5ecccfbd10',
      archiveSha256: '23def0f21d4e764c479cabcb994ac40159955a536367131c980f96b5998f12c9', archiveBytes: 3926164 }) }),
})

// Independently verified published beta.4 desktop and registry bytes. Admit
// only this beta.5 journey; older candidates and their receipts remain frozen.
export const BETA1125_BASELINES = Object.freeze({
  stable111: BETA1121_BASELINES.stable111,
  beta1124: Object.freeze({ desktop: Object.freeze({ version: '1.0.12-beta.4', buildNumber: '1272', track: 'beta', repository: 'AgentsDock',
    sourceSha: '91123f031bf6bd012203728d1c43ee146b533686',
    checksumSha256: 'd373ca92a41b983e74f424e865f693cf11a10062f1bf28cf65abd19ed1d4a8f8',
    zipSha256: '17e9af86e7947df7207d907bcdae396bffabd41cb4cac0912c8b6d1be0bbde50',
    metadataSha256: 'ff6e62db6f27bdb14683f1eddea6ca00a01e135c5875e500546f6b3c7fd3c8e6' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.12-beta.4', track: 'beta', sourceSha: '91123f031bf6bd012203728d1c43ee146b533686',
      manifestSha256: '9a21a1d21b1ec58b6fcbeb0e956c5512bae715c64e2224292412bbc49d04b7d3',
      signatureSha256: '276450540ed19d78690edd1fe4b7f25ded3a77f1761ab3f5a43a7fd972259b7a',
      archiveSha256: '2f9fa9b5d0dc37199b4b899d0ae913a7ad30f94ab3956060c689eaf4e8947756', archiveBytes: 3939922 }) }),
})

// Beta.6 uses the same independently pinned public incumbents. The beta.5
// candidate and all historical associations remain immutable.
export const BETA1126_BASELINES = Object.freeze({
  stable111: BETA1125_BASELINES.stable111,
  beta1124: BETA1125_BASELINES.beta1124,
})

// Independently downloaded public beta.6 release and official-registry archive.
// Keep historical candidate associations frozen and admit only this beta.7 pair.
export const BETA1127_BASELINES = Object.freeze({
  stable111: BETA1121_BASELINES.stable111,
  beta1126: Object.freeze({ desktop: Object.freeze({ version: '1.0.12-beta.6', buildNumber: '1275', track: 'beta', repository: 'AgentsDock',
    sourceSha: '0e46b3f81e98596da3d91c73137f89efeee05686',
    checksumSha256: '077e92c9fc82d27d183694bfa4e40d5253d5ccd1bf229d88e537fc9557d7dc01',
    zipSha256: '2ce798d1f0720cbd546ce7bc5e2ac6e040396330446f30a06f8408c34d65b1d7',
    metadataSha256: '9c6614ed4489a156be3a3cf671be48cb0bc52c349a8287613ad64d8951656973' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.12-beta.6', track: 'beta', sourceSha: '0e46b3f81e98596da3d91c73137f89efeee05686',
      manifestSha256: '6289ad62804f6c7a64ac41f9a2361d0fed42bb99a1427840e9f42db0892eafd9',
      signatureSha256: 'b2cf9b4eccbc052024822e9524c310c3d03639ffb1bc691d59435b03690c8840',
      archiveSha256: '064f2599a18052f2105b3c0fce83ad926ced974e9fd130a7da2b9fed79c2e90b', archiveBytes: 3940071 }) }),
})

// Independently downloaded public beta.13 desktop and signed npm bytes. Only
// the reviewed 1.0.13 stable candidate admits this newest beta incumbent.
export const STABLE113_BASELINES = Object.freeze({
  stable111: BETA1121_BASELINES.stable111,
  beta1126: BETA1127_BASELINES.beta1126,
  beta11213: Object.freeze({ desktop: Object.freeze({ version: '1.0.12-beta.13', buildNumber: '1285', track: 'beta', repository: 'AgentsDock',
    sourceSha: 'da1e6da5c09e524354cf6ab24ee3c934883f9d52',
    checksumSha256: 'a7d4e22db2013ae6fd4f44559c598868e5dfba91d1f36fbc761da4ce403c5f43',
    zipSha256: 'cfd71f240089cd6deb5bea94be0d738ecda81831e4f47525dbc1fd05efac12e7',
    metadataSha256: '11a66a9729ee367e2f591d918a0bbb6a0314c2425ce9dc2b0e0d64e7fa8adba9' }), subscription: 'beta',
    server: Object.freeze({ version: '1.0.12-beta.13', track: 'beta', sourceSha: 'da1e6da5c09e524354cf6ab24ee3c934883f9d52',
      manifestSha256: '18cec4533951f1732e5a1b053a8921e614f18382bb97263258e6f3995c268623',
      signatureSha256: '0f4b3b807f9e8f6790de51b4ec987feec4f6eeee6d86ebee0167db1939257e18',
      archiveSha256: 'f2f35add7a157e9706a669ea4f519e95bb4cefb9d5577c8353d745a300791bee', archiveBytes: 3965239 }) }),
})

const BETA1151_BASELINES = Object.freeze({
  beta11213: STABLE113_BASELINES.beta11213,
  stable114: Object.freeze({
    desktop: Object.freeze({
      version: '1.0.14', buildNumber: '1287', track: 'stable', repository: 'AgentsDock',
      sourceSha: '6080d78ebc68f37dbfcf7209dea4d52e26fee324',
      checksumSha256: '125d4ea0339542e8f26429970b17c12d6254f6d52dc6802f18eb0797c6ebd727',
      zipSha256: '90b7c23b4b2746cee7711595abe2797e66bfa8fd02d08f71ddbc3b0ee13d8626',
      metadataSha256: '16d5a283d9956a97a21f0a152a6a10f346156ea1093aa9963c7a7edb303951e6',
    }),
    subscription: 'stable',
    server: Object.freeze({
      version: '1.0.14', track: 'stable', sourceSha: '6080d78ebc68f37dbfcf7209dea4d52e26fee324',
      manifestSha256: 'f0a06da7a22cdb55c6b665793a62a739fb4a979266cfb43ee234eb12bb4f697b',
      signatureSha256: '23736a34e28ed20f49e5b7cc5cf8e49ae7966fe2a30af2c2f6a8a3dc4f4e0371',
      archiveSha256: 'c35bbb587d8a4ffa7399e2b589ce266f3c3b7ed723fa65dac1cc8680928941fc', archiveBytes: 3966003,
    }),
  }),
})

const BETA1152_BASELINES = Object.freeze({
  stable114: BETA1151_BASELINES.stable114,
  beta1151: Object.freeze({
    desktop: Object.freeze({
      version: '1.0.15-beta.1', buildNumber: '1288', track: 'beta', repository: 'AgentsDock',
      sourceSha: 'e3380f43c11e54df416402db40bcda3bd4956184',
      checksumSha256: '9942b0238886296722f64147fa13be4e44390396952344b59ab41d9af7c5edb5',
      zipSha256: '7b824b889a35a22fd19465feaadc3c547da34ca2506f77efc151095993a0e482',
      metadataSha256: '209ac08a0c32af26bc51ee67129daeb86b5992726179dc8de1c9c1714febda16',
    }),
    subscription: 'beta',
    server: Object.freeze({
      version: '1.0.15-beta.1', track: 'beta', sourceSha: 'e3380f43c11e54df416402db40bcda3bd4956184',
      manifestSha256: 'af5545c86131e8250bd3ba63011729d8b92fba778ae66fd203ee25df585fecaa',
      signatureSha256: '0f55d71a6438541c05a7b6a2e003d295045e54279c5168c43394bebcf43aaae8',
      archiveSha256: 'b1036f36d29fcf3888823a5b3445866681824c3eee9b9f2a8198e7cc69c34195', archiveBytes: 3967018,
    }),
  }),
})

const BETA1154_BASELINES = Object.freeze({
  stable114: BETA1151_BASELINES.stable114,
  beta1153: Object.freeze({
    desktop: Object.freeze({
      version: '1.0.15-beta.3', buildNumber: '1289', track: 'beta', repository: 'AgentsDock',
      sourceSha: 'f295fe5a7939745549635adb12fa4316c0576f2d',
      checksumSha256: '8a96d5af981f97e3c897e9012f5e8dfe635d0f6c5dd456c6f1f389c0592c8e1b',
      zipSha256: 'e33e9f37d7611be181dda9ae236f4943588ddac7bc06082027a12427f755d0e5',
      metadataSha256: 'e6c9ed191a634de13067f619789d5b1a16d06865245fb813a1ca01cc38a99072',
    }),
    subscription: 'beta',
    server: Object.freeze({
      version: '1.0.15-beta.3', track: 'beta', sourceSha: 'f295fe5a7939745549635adb12fa4316c0576f2d',
      manifestSha256: 'f1814cab2885d6bcdd54b450a4f4f6f948f556ad99be24ab708549c32820e69e',
      signatureSha256: '883fb2cd98fbb9eb9aa7698b25b2055c8b5bf42454825bd8e9ffecd3ee1e84d5',
      archiveSha256: '3b0a3e02dd8ee9d8badfbef8bff021c9324d25cf9b94ce96b406bb6d10462a84', archiveBytes: 4165663,
    }),
  }),
})

const BETA1155_BASELINES = Object.freeze({
  stable114: BETA1151_BASELINES.stable114,
  beta1154: Object.freeze({
    desktop: Object.freeze({
      version: '1.0.15-beta.4', buildNumber: '1290', track: 'beta', repository: 'AgentsDock',
      sourceSha: 'd31b9990bdcace3310a6b4aedae7057631e162be',
      checksumSha256: 'e3012ff3afb2d9c6e6f47411e795e01f4f2c40f0401162c7f624b914ae0ca0c6',
      zipSha256: '94cb318b137862eb95439a59e80ddd26b4c4948a5e36e777c380897f2e6f295f',
      metadataSha256: '7227e7744848804401176e8d5b0c49d906b0d21b9e97c51ef1fd191c7c3a9a19',
    }),
    subscription: 'beta',
    server: Object.freeze({
      version: '1.0.15-beta.4', track: 'beta', sourceSha: 'd31b9990bdcace3310a6b4aedae7057631e162be',
      manifestSha256: '48705ed527167f852dcc17f0f6a05be964417716c0f685ec822319389d892f56',
      signatureSha256: 'c74efde7ac5be85a4fe2eff78423c5352ff8ed4742b7d450534b1adcf2a06042',
      archiveSha256: '644ef6f30cdc60717a047de9ce14139210acd48e9e61b9b3b483bb644e4a3648', archiveBytes: 4179832,
    }),
  }),
})

export async function verifyBaselineServer(name, directory, candidateVersion) {
  const expected = candidateBaselineProfile(name, candidateVersion).server
  const manifest = await regular(join(directory, 'agents-server-npm-manifest.json'), 8192)
  const signature = await regular(join(directory, 'agents-server-npm-manifest.sig'), 64)
  assert.equal(digest(manifest), expected.manifestSha256, 'Baseline descriptor differs from independently pinned bytes')
  assert.equal(digest(signature), expected.signatureSha256, 'Baseline signature differs from independently pinned bytes')
  const descriptor = validateDescriptor(manifest, signature, await regular(join(ROOT, 'server/release-public-key.pem'), 4096), expected.version)
  assert(descriptor.commit === expected.sourceSha && descriptor.track === expected.track
    && descriptor.prerelease === (expected.track === 'beta') && descriptor.archive.sha256 === expected.archiveSha256
    && descriptor.archive.size === expected.archiveBytes, 'Baseline server identity differs')
  verifyArchiveBytes(await regular(join(directory, `server-${expected.version}.tgz`), expected.archiveBytes), descriptor)
  return { ...expected }
}

export async function verifyBaselineDesktop(name, directory, candidateVersion) {
  const expected = candidateBaselineProfile(name, candidateVersion).desktop
  assert.equal(digest(await regular(join(directory, 'SHA256SUMS'), 65536)), expected.checksumSha256,
    'Baseline public checksum manifest differs from independently pinned bytes')
  assert.equal((await fileIdentity(join(directory, `AgentsDock-${expected.version}-mac-universal.zip`))).sha256,
    expected.zipSha256, 'Baseline desktop ZIP differs from independently pinned bytes')
  assert.equal(digest(await regular(join(directory, `${expected.track === 'beta' ? 'beta' : 'latest'}-mac.yml`))),
    expected.metadataSha256, 'Baseline channel metadata differs from independently pinned bytes')
  return { ...expected }
}
// This narrow list is for retrying test infrastructure against unchanged sealed
// artifacts. Runtime sources, build scripts/configuration and production gates
// are deliberately absent. Renames are enumerated as delete+add by the guard.
export const CANDIDATE_HARNESS_PATHS = Object.freeze([
  '.github/workflows/ci.yml',
  '.github/actions/product-candidate-inputs/action.yml',
  'scripts/product-candidate-receipt.mjs',
  'scripts/product-release-replay.mjs',
  'scripts/product_desktop_acceptance.mjs',
  'scripts/product_server_acceptance.py',
  'scripts/product_no_downgrade_server.py',
  'scripts/product_no_downgrade_desktop.mjs',
  'scripts/product_no_downgrade_relay.mjs',
  'scripts/product_acceptance_network.py',
  'scripts/extract_product_candidate.py',
  'scripts/import_product_server.mjs',
  'scripts/verify_electron_migration.mjs',
  'scripts/tests/product-candidate-receipt.test.mjs',
  'scripts/tests/product-release-replay.test.mjs',
  'scripts/tests/product_desktop_acceptance.test.mjs',
  'scripts/tests/verify_electron_migration.test.mjs',
  'scripts/tests/import_product_server.test.mjs',
  'scripts/tests/test_extract_product_candidate.py',
  'scripts/tests/test_product_acceptance_network.py',
  'scripts/tests/test_product_server_acceptance.py',
  'scripts/tests/test_product_no_downgrade_server.py',
  'scripts/tests/product_no_downgrade_desktop.test.mjs',
  'scripts/tests/product_no_downgrade_relay.test.mjs',
  'docs/PRODUCT_ACCEPTANCE.md', 'docs/PRODUCT_RELEASES.md', 'docs/CANDIDATE_REPLAY.md', 'docs/DEV_LOG.md'
])

// Two reviewed prerequisite-test lifecycle fixes for the already sealed 1.0.9
// source. These paths are NOT a general test allowlist. Only the exact original
// and corrected blobs, regular non-executable modes and modified-only deltas
// below may accompany a descendant harness; signed/runtime bytes stay fixed.
export const CANDIDATE_PREREQUISITE_TEST_EXCEPTION = Object.freeze({
  sourceSha: '33c21482170010108830aef8009831d5d1da624c',
  sourceRef: 'release/1.0.9',
  changes: Object.freeze({
    'electron/src/renderer/src/components/ProviderUsageIndicator.test.tsx': Object.freeze({
      before: '69fab9e26f994a1d50c10797887d3dc16f8492bb', after: 'b054eb3ed2b6bf9b08d8d0fec4c12c71dc9e64f7'
    }),
    'electron/src/renderer/src/components/SecurePeerPanel.test.tsx': Object.freeze({
      before: '9bdd50a7ddc761c843fc7eff36eaed23cf83709f', after: '6be941a7eb733169661685aac581096b576e1770'
    })
  })
})

function reviewedPrerequisiteTestChange(identity, harnessSourceSha, path, git) {
  const exception = CANDIDATE_PREREQUISITE_TEST_EXCEPTION
  if (identity.sourceSha !== exception.sourceSha || identity.sourceRef !== exception.sourceRef
      || !Object.hasOwn(exception.changes, path)) return false
  const { before, after } = exception.changes[path]
  const raw = git('diff', '--no-ext-diff', '--no-renames', '--raw', '--full-index', '--abbrev=40', '-z',
    identity.sourceSha, harnessSourceSha, '--', path)
  return raw === `:100644 100644 ${before} ${after} M\0${path}\0`
}

function assertCandidateSource({ sourceSha, sourceRef }) {
  assert(SHA.test(sourceSha ?? ''), 'Candidate source pin must be a full commit SHA')
  assert(typeof sourceRef === 'string' && /^release\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(sourceRef)
    && !sourceRef.includes('..') && !sourceRef.includes('//') && !/[/.]$/.test(sourceRef)
    && !sourceRef.split('/').some(part => part.endsWith('.lock')), 'Candidate requires a reviewed release branch')
}

async function regular(path, limit = 32768) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await fd.stat()
    assert(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Candidate input must be a bounded regular file')
    return await fd.readFile()
  } finally { await fd.close() }
}

async function fileIdentity(path) {
  const stat = await lstat(path)
  assert(stat.isFile() && stat.size > 0 && stat.size < 2 * 1024 ** 3, 'Candidate asset must be a bounded regular file')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return { size: stat.size, sha256: hash.digest('hex') }
}

export function candidateAssets(version, track) {
  return [`AgentsDock-${version}-mac-universal.zip`, `AgentsDock-${version}-mac-universal.zip.blockmap`,
    `AgentsDock-${version}-mac-universal.dmg`, `${track === 'beta' ? 'beta' : 'latest'}-mac.yml`,
    'agents-server-npm-manifest.json', 'agents-server-npm-manifest.sig', 'SHA256SUMS'].sort()
}

export function validateCandidateReceipt(value) {
  assert(value?.schema === 1 && value.kind === CANDIDATE_KIND && value.scope === 'darwin-app-server'
    && value.publicationEligible === false, 'Not an explicitly non-publishing macOS candidate receipt')
  assert(value.track === candidateTrack(value.version), 'Candidate version and track differ')
  assert(SHA.test(value.sourceSha) && SHA.test(value.exportSha), 'Candidate source/export pins must be full commit SHAs')
  assertCandidateSource(value)
  assert(/^[1-9]\d{0,3}$/.test(value.buildNumber), 'Candidate needs its explicit native build reservation')
  for (const name of ['npmManifestSha256', 'legacyManifestSha256', 'serverBundleSha256', 'desktopManifestSha256', 'serverImportSha256']) {
    assert(HASH.test(value[name]), `Missing candidate ${name}`)
  }
  assert(/^[1-9]\d*$/.test(value.signerRunId) && /^[1-9]\d*$/.test(value.signerRunAttempt), 'Missing candidate signing-run provenance')
  assert(/^sha256:[a-f0-9]{64}$/.test(value.signerArtifactDigest), 'Missing original signing artifact ZIP digest')
  assert.deepEqual(Object.keys(value.desktopAssets ?? {}).sort(), candidateAssets(value.version, value.track), 'Candidate desktop inventory is not exact')
  for (const asset of Object.values(value.desktopAssets)) assert(Number.isSafeInteger(asset.size) && asset.size > 0
    && asset.size < 2 * 1024 ** 3 && HASH.test(asset.sha256), 'Invalid candidate desktop asset identity')
  assert(value.desktopAssets.SHA256SUMS.sha256 === value.desktopManifestSha256, 'Candidate checksum manifest is not bound')
  return value
}

function assertCandidateRunnerContext(env, platform, expectedPlatform, expectedOs) {
  assert(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
    && env.GITHUB_REPOSITORY === 'ZhengyiLuo/AgentsDock' && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && /^ZhengyiLuo\/AgentsDock\/\.github\/workflows\/ci\.yml@refs\/heads\/release\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(env.GITHUB_WORKFLOW_REF ?? '')
    && SHA.test(env.GITHUB_SHA ?? '') && /^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '')
    && /^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT ?? '') && platform === expectedPlatform && env.RUNNER_OS === expectedOs,
  `Candidate replay requires an explicit canonical ci.yml dispatch on a disposable ${expectedOs} release-branch runner`)
}

export function assertCandidateRunner(env = process.env, platform = process.platform) {
  assertCandidateRunnerContext(env, platform, 'darwin', 'macOS')
}

// Separate server-only execution scope. The sealed macOS candidate is used as
// exact server provenance, never relabelled as a Linux desktop/production seal.
export function assertCandidateServerRunner(env = process.env, platform = process.platform) {
  assertCandidateRunnerContext(env, platform, 'linux', 'Linux')
  assert(env.GITHUB_JOB === 'candidate-server-rollback-linux', 'Linux replay requires its explicit server-only rollback job')
}

export function assertCandidateCheckout(identity, options = {}) {
  return assertCandidateCheckoutWithRunner(identity, options, assertCandidateRunner)
}

export function assertCandidateServerCheckout(identity, options = {}) {
  return { ...assertCandidateCheckoutWithRunner(identity, options, assertCandidateServerRunner),
    executionScope: 'candidate-server-linux', desktopAcceptance: false }
}

function assertCandidateCheckoutWithRunner(identity, { env = process.env, execute = execFileSync,
  repositoryDirectory = ROOT, platform = process.platform } = {}, runnerGuard) {
  runnerGuard(env, platform)
  assertCandidateSource(identity)
  assert(env.GITHUB_WORKFLOW_REF === `ZhengyiLuo/AgentsDock/.github/workflows/ci.yml@refs/heads/${identity.sourceRef}`,
    'Candidate harness must run on the receipt\'s reviewed release branch')
  return assertCandidateTree(identity, { execute, repositoryDirectory, expectedHarnessSha: env.GITHUB_SHA })
}

// Offline sealing creates a test-only receipt, never installs services or grants
// publication eligibility. A reviewed harness-only descendant may seal unchanged
// packages; the same clean-tree, ancestry and path fences used by native replay
// apply without pretending a developer checkout is a GitHub-hosted runner.
export function assertCandidateSealCheckout(identity, options = {}) {
  return assertCandidateTree(identity, options)
}

function assertCandidateTree(identity, { execute = execFileSync, repositoryDirectory = ROOT, expectedHarnessSha } = {}) {
  assertCandidateSource(identity)
  const directory = resolve(repositoryDirectory)
  // The TLS listener binds as root, then drops privileges. Trust only this
  // explicit checkout for read-only git queries, never global safe.directory=*.
  const git = (...args) => execute('git', ['--no-optional-locks', '-c', `safe.directory=${directory}`, '-C', directory, ...args], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  })
  const harnessSourceSha = git('rev-parse', '--verify', 'HEAD').trim()
  if (expectedHarnessSha !== undefined) assert(harnessSourceSha === expectedHarnessSha,
    'Candidate harness HEAD must equal the truthful workflow GITHUB_SHA')
  assert(git('rev-parse', '--verify', '--end-of-options', `${identity.sourceSha}^{commit}`).trim() === identity.sourceSha,
    'Candidate artifact source commit is not present locally')
  try { git('merge-base', '--is-ancestor', identity.sourceSha, harnessSourceSha) }
  catch { throw new Error('Candidate harness must descend from the sealed artifact source') }
  assert(git('status', '--porcelain', '--untracked-files=all').trim() === '', 'Candidate harness checkout must be clean')
  const changedPaths = git('diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', identity.sourceSha, harnessSourceSha)
    .split('\0').filter(Boolean)
  assert(changedPaths.every(path => CANDIDATE_HARNESS_PATHS.includes(path)
    || reviewedPrerequisiteTestChange(identity, harnessSourceSha, path, git)),
    'Candidate harness retry changed runtime, build payload or another non-allowlisted path')
  return { sourceSha: identity.sourceSha, harnessSourceSha, sourceRef: identity.sourceRef,
    changedPaths, publicationEligible: false }
}

export async function inspectCandidate({ receiptPath, receiptSha256, serverDirectory, desktopDirectory, publicKey }) {
  const bytes = await regular(receiptPath)
  assert(HASH.test(receiptSha256) && digest(bytes) === receiptSha256, 'Candidate receipt differs from independently accepted bytes')
  const receipt = validateCandidateReceipt(JSON.parse(bytes))
  verifyServerBundleIdentity(receipt, serverDirectory, publicKey)
  const importBytes = await regular(join(dirname(serverDirectory), 'server-import.json'))
  assert(digest(importBytes) === receipt.serverImportSha256, 'Server import report changed')
  const imported = JSON.parse(importBytes)
  assert(imported.schema === 1 && imported.kind === 'artifact-only-server-import' && imported.releaseAcceptance === false,
    'Candidate requires the verified artifact-only server import')
  for (const key of ['version', 'track', 'sourceSha', 'sourceRef', 'exportSha', 'signerRunId', 'signerRunAttempt',
    'signerArtifactDigest', 'npmManifestSha256', 'legacyManifestSha256', 'serverBundleSha256']) {
    assert(imported[key] === receipt[key], `Candidate server import ${key} differs`)
  }
  assert(`sha256:${(await fileIdentity(join(dirname(serverDirectory), 'signer-artifact.zip'))).sha256}` === receipt.signerArtifactDigest,
    'Original GitHub signing artifact ZIP changed')
  if (desktopDirectory) {
    assert((await lstat(desktopDirectory)).isDirectory(), 'Candidate desktop directory cannot be a symlink')
    assert.deepEqual((await readdir(desktopDirectory)).sort(), candidateAssets(receipt.version, receipt.track))
    for (const [name, expected] of Object.entries(receipt.desktopAssets)) {
      assert.deepEqual(await fileIdentity(join(desktopDirectory, name)), expected, 'Candidate desktop asset changed')
    }
    const sums = (await regular(join(desktopDirectory, 'SHA256SUMS'))).toString('utf8').trimEnd().split('\n')
    const expected = Object.entries(receipt.desktopAssets).filter(([name]) => name !== 'SHA256SUMS')
      .map(([name, asset]) => `${asset.sha256}  ${name}`).sort()
    assert.deepEqual(sums.sort(), expected, 'Candidate checksum manifest must cover the exact desktop asset set')
    for (const name of ['agents-server-npm-manifest.json', 'agents-server-npm-manifest.sig']) {
      assert((await regular(join(desktopDirectory, name))).equals(await regular(join(serverDirectory, 'npm', name))),
        'Candidate app/server descriptor bytes differ')
    }
  }
  return receipt
}

export async function sealCandidate({ serverDirectory, desktopDirectory, destination, sourceSha, sourceRef,
  version, buildNumber, exportSha, signerRunId, signerRunAttempt }) {
  const desktopAssets = {}
  const track = candidateTrack(version)
  assert.deepEqual((await readdir(desktopDirectory)).sort(), candidateAssets(version, track))
  for (const name of candidateAssets(version, track)) desktopAssets[name] = await fileIdentity(join(desktopDirectory, name))
  const importBytes = await regular(join(dirname(serverDirectory), 'server-import.json'))
  const imported = JSON.parse(importBytes)
  const receipt = { schema: 1, kind: CANDIDATE_KIND, scope: 'darwin-app-server', publicationEligible: false,
    version, track, sourceSha, sourceRef, buildNumber, exportSha, signerRunId, signerRunAttempt,
    serverImportSha256: digest(importBytes), signerArtifactDigest: imported.signerArtifactDigest,
    npmManifestSha256: digest(await regular(join(serverDirectory, 'npm/agents-server-npm-manifest.json'))),
    legacyManifestSha256: digest(await regular(join(serverDirectory, 'legacy/agents-server-manifest.json'))),
    serverBundleSha256: digest(await regular(join(serverDirectory, 'product-server-bundle.json'))),
    desktopManifestSha256: desktopAssets.SHA256SUMS.sha256, desktopAssets }
  validateCandidateReceipt(receipt)
  verifyServerBundleIdentity(receipt, serverDirectory)
  const bytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`)
  await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 })
  await inspectCandidate({ receiptPath: destination, receiptSha256: digest(bytes), serverDirectory, desktopDirectory })
  return { receipt, receiptSha256: digest(bytes) }
}

async function main() {
  const [operation, ...args] = process.argv.slice(2)
  if (operation === 'verify-baseline-server' || operation === 'verify-baseline-desktop') {
    assert(args.length === 3, 'Usage: verify-baseline-{server|desktop} PROFILE DIRECTORY CANDIDATE_VERSION')
    console.log(JSON.stringify(await (operation === 'verify-baseline-server' ? verifyBaselineServer : verifyBaselineDesktop)(...args)))
  } else if (operation === 'validate-runner' || operation === 'validate-server-runner') {
    assert(args.length === 2, 'Usage: product-candidate-receipt.mjs validate-runner RECEIPT SHA256')
    const bytes = await regular(args[0])
    assert(HASH.test(args[1]) && digest(bytes) === args[1], 'Candidate receipt differs from independently accepted bytes')
    const validate = operation === 'validate-server-runner' ? assertCandidateServerCheckout : assertCandidateCheckout
    console.log(JSON.stringify(validate(validateCandidateReceipt(JSON.parse(bytes)))))
  } else if (operation === 'inspect') {
    assert(args.length === 3 || args.length === 4, 'Usage: product-candidate-receipt.mjs inspect RECEIPT SHA256 SERVER_DIR [DESKTOP_DIR]')
    const receipt = await inspectCandidate({ receiptPath: args[0], receiptSha256: args[1], serverDirectory: args[2], desktopDirectory: args[3] })
    console.log(JSON.stringify(receipt))
  } else if (operation === 'seal') {
    assert(args.length === 3, 'Usage: product-candidate-receipt.mjs seal SERVER_DIR DESKTOP_DIR RECEIPT (identity via explicit environment)')
    assertCandidateSealCheckout({ sourceSha: process.env.SOURCE_SHA, sourceRef: process.env.SOURCE_REF })
    const result = await sealCandidate({ serverDirectory: args[0], desktopDirectory: args[1], destination: args[2],
      sourceSha: process.env.SOURCE_SHA, sourceRef: process.env.SOURCE_REF, version: process.env.RELEASE_VERSION,
      buildNumber: process.env.BUILD_NUMBER, exportSha: process.env.EXPORT_SHA,
      signerRunId: process.env.SIGNER_RUN_ID, signerRunAttempt: process.env.SIGNER_RUN_ATTEMPT })
    console.log(JSON.stringify({ candidateReceiptSha256: result.receiptSha256, publicationEligible: false }))
  } else throw new Error('Expected inspect, validate-runner or seal')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
