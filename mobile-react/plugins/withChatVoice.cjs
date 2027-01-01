const { withInfoPlist, withAndroidManifest } = require('expo/config-plugins')

// Run after the camera and media picker mods. Neither feature requests
// audio. The chat microphone is the sole owner of the permission.
module.exports = config => {
  const { NSMicrophoneUsageDescription, NSSpeechRecognitionUsageDescription } = config.ios.infoPlist
  withInfoPlist(config, next => {
    Object.assign(next.modResults, { NSMicrophoneUsageDescription, NSSpeechRecognitionUsageDescription })
    return next
  })
  return withAndroidManifest(config, next => {
    const manifest = next.modResults.manifest
    const audio = ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'ACCESS_NETWORK_STATE', 'CHANGE_NETWORK_STATE']
      .map(name => 'android.permission.' + name)
    manifest['uses-permission'] = [
      ...(manifest['uses-permission'] ?? []).filter(item => !audio.includes(item.$['android:name'])),
      ...audio.map(name => ({ $: { 'android:name': name } })),
    ]
    return next
  })
}
