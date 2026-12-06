module.exports = ({ config }) => {
  // Firebase's client config is supplied by the build environment, never a
  // publisher service-account key. Dev and production use different packages.
  const googleServicesFile = process.env.AGENTSDOCK_GOOGLE_SERVICES_FILE
  if (googleServicesFile) config = { ...config, android: { ...config.android, googleServicesFile } }
  const variant = process.env.AGENTSDOCK_APP_VARIANT
  if (!variant || variant === 'production') return config
  if (variant !== 'development') throw new Error(`Unknown AgentsDock app variant: ${variant}`)

  return {
    ...config,
    name: 'AgentsDock Dev',
    scheme: 'agentsdock-dev',
    ios: {
      ...config.ios,
      bundleIdentifier: `${config.ios.bundleIdentifier}.dev`,
    },
    android: {
      ...config.android,
      package: `${config.android.package}.dev`,
    },
  }
}
