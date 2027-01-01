const fs = require('node:fs')
const path = require('node:path')
const { withInfoPlist, withXcodeProject } = require('expo/config-plugins')

const { loadExpoPlist } = require('./withIosNoAnalyticsPrivacy.cjs')

const targetName = 'AgentsDockVoiceActivity'

// The widget is a separate, extension-safe Swift product. Only its small
// ActivityAttributes type is shared with the app's local Expo module.
function installVoiceActivity(project, root, config) {
  const groupPath = path.join(root, targetName)
  fs.mkdirSync(groupPath, { recursive: true })
  const source = path.join(__dirname, 'voice-activity')
  const attributes = 'AgentsDockVoiceAttributes.swift'
  const widget = targetName + '.swift'
  const strings = 'Localizable.xcstrings'
  for (const file of [widget, strings]) {
    fs.copyFileSync(path.join(source, file), path.join(groupPath, file))
  }
  fs.copyFileSync(path.join(__dirname, '..', 'modules', 'agentsdock-dictation', 'ios', attributes),
    path.join(groupPath, attributes))

  // Expo stamps literal host versions. The template's global Xcode settings
  // can retain unrelated defaults, so stamp the extension from the same config.
  const plist = loadExpoPlist()
  const info = plist.parse(fs.readFileSync(path.join(source, 'Info.plist'), 'utf8'))
  info.CFBundleVersion = config.ios.buildNumber
  info.CFBundleShortVersionString = config.version
  fs.writeFileSync(path.join(groupPath, 'Info.plist'), plist.build(info))

  const objects = project.hash.project.objects
  let target = Object.values(objects.PBXNativeTarget).find(t =>
    t.isa === 'PBXNativeTarget' && t.name.replaceAll('"', '') === targetName)
  if (!target) {
    // xcode's addTarget creates the embed phase and host dependency, but only
    // writes the dependency when both (normally empty) sections already exist.
    objects.PBXTargetDependency ??= {}
    objects.PBXContainerItemProxy ??= {}
    const extension = project.addTarget(targetName, 'app_extension', targetName)
    target = extension.pbxNativeTarget
    const group = project.addPbxGroup([], targetName, targetName)
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup)
    project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', extension.uuid)
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', extension.uuid)
    for (const file of [attributes, widget]) {
      project.addSourceFile(file, { target: extension.uuid }, group.uuid)
    }
    project.addResourceFile(strings, { target: extension.uuid, lastKnownFileType: 'text.json.xcstrings' }, group.uuid)
    project.addFile('Info.plist', group.uuid)
  }
  for (const { value } of objects.XCConfigurationList[target.buildConfigurationList].buildConfigurations) {
    Object.assign(objects.XCBuildConfiguration[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      CURRENT_PROJECT_VERSION: config.ios.buildNumber,
      INFOPLIST_FILE: targetName + '/Info.plist',
      IPHONEOS_DEPLOYMENT_TARGET: '16.4',
      MARKETING_VERSION: config.version,
      PRODUCT_BUNDLE_IDENTIFIER: '"' + config.ios.bundleIdentifier + '.VoiceActivity"',
      SKIP_INSTALL: 'YES',
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: '"1,2"',
      VOICE_RETURN_SCHEME: '"' + config.scheme + '"',
    })
  }
}

module.exports = config => {
  withInfoPlist(config, next => {
    next.modResults.NSSupportsLiveActivities = true
    return next
  })
  return withXcodeProject(config, next => {
    installVoiceActivity(next.modResults, next.modRequest.platformProjectRoot, next)
    return next
  })
}
module.exports.installVoiceActivity = installVoiceActivity
