#!/usr/bin/env ruby
require 'xcodeproj'
root = File.expand_path(__dir__)
path = File.join(root, 'DeviceHubDiscoveryQA.xcodeproj')
abort "Refusing to replace existing project: #{path}" if File.exist?(path)
project = Xcodeproj::Project.new(path)
target = project.new_target(:ui_test_bundle, 'DeviceHubDiscoveryTests', :osx, '14.0')
target.add_file_references([project.main_group.new_file('DeviceHubDiscoveryTests.swift')])
project.build_configurations.each do |config|
  config.build_settings.merge!({
    'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
    'MACOSX_DEPLOYMENT_TARGET' => '14.0', 'ENABLE_TESTABILITY' => 'YES',
    'CLANG_MODULE_CACHE_PATH' => '$(PROJECT_DIR)/ModuleCache.noindex',
    'SWIFT_MODULECACHE_PATH' => '$(PROJECT_DIR)/ModuleCache.noindex'
  })
end
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'local.agentsdock.qa.DeviceHubDiscoveryTests',
    'PRODUCT_NAME' => '$(TARGET_NAME)', 'TEST_TARGET_NAME' => '',
    'TEST_HOST' => '', 'BUNDLE_LOADER' => '',
    'CODE_SIGN_IDENTITY' => '-', 'CODE_SIGN_STYLE' => 'Manual',
    'ENABLE_APP_SANDBOX' => 'NO',
    'LD_RUNPATH_SEARCH_PATHS' => ['$(inherited)', '@executable_path/Frameworks', '@loader_path/Frameworks']
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.add_test_target(target)
scheme.test_action.build_configuration = 'Debug'
scheme.save_as(path, 'DeviceHubDiscoveryTests', true)
puts path
