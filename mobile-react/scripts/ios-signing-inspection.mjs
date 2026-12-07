import assert from 'node:assert/strict'
import { get } from './ios-testflight-metadata.mjs'

const apps = await get('/v1/apps', {
  'filter[bundleId]': 'com.zhengyiluo.ZenithDock', 'fields[apps]': 'bundleId', limit: '2',
})
assert.equal(apps.data.length, 1, 'Production iOS app is not accessible')
const appId = apps.data[0].id
const builds = await get('/v1/builds', {
  'filter[app]': appId, 'filter[preReleaseVersion.platform]': 'IOS',
  include: 'preReleaseVersion', sort: '-uploadedDate', limit: '5',
  'fields[builds]': 'version,uploadedDate,processingState,preReleaseVersion',
  'fields[preReleaseVersions]': 'version,platform',
})
const versions = new Map((builds.included ?? []).map(row => [row.id, row.attributes.version]))
console.log(JSON.stringify({
  appId,
  recentBuilds: builds.data.map(row => ({
    version: versions.get(row.relationships?.preReleaseVersion?.data?.id),
    build: row.attributes.version, state: row.attributes.processingState,
    uploadedDate: row.attributes.uploadedDate,
  })), mutations: false,
}, null, 2))

// Return only certificate types and counts, never certificate material or names.
try {
  const certificates = await get('/v1/certificates', {
    'fields[certificates]': 'certificateType,expirationDate', limit: '200',
  })
  const counts = {}
  for (const row of certificates.data) {
    const type = row.attributes.certificateType
    const bucket = counts[type] ??= { active: 0, expired: 0 }
    bucket[Date.parse(row.attributes.expirationDate) > Date.now() ? 'active' : 'expired'] += 1
  }
  console.log(JSON.stringify({ certificateReadAccess: true, counts, morePages: Boolean(certificates.links?.next) }))
} catch (error) {
  if (!/^Apple metadata HTTP (401|403)$/.test(error.message)) throw error
  console.log(JSON.stringify({ certificateReadAccess: false, status: error.message }))
}

try {
  const bundles = await get('/v1/bundleIds', {
    'filter[identifier]': 'com.zhengyiluo.ZenithDock', 'fields[bundleIds]': 'identifier', limit: '2',
  })
  assert.equal(bundles.data.length, 1, 'Expected one production bundle identifier')
  const capabilities = await get(`/v1/bundleIds/${encodeURIComponent(bundles.data[0].id)}/bundleIdCapabilities`, {
    'fields[bundleIdCapabilities]': 'capabilityType', limit: '200',
  })
  console.log(JSON.stringify({
    bundleReadAccess: true,
    pushCapability: capabilities.data.some(row => row.attributes.capabilityType === 'PUSH_NOTIFICATIONS'),
    morePages: Boolean(capabilities.links?.next),
  }))
} catch (error) {
  if (!/^Apple metadata HTTP (401|403)$/.test(error.message)) throw error
  console.log(JSON.stringify({ bundleReadAccess: false, status: error.message }))
}
