#!/usr/bin/env ruby
require 'xcodeproj'
root = File.expand_path(__dir__)
path = File.join(root, 'DuoInstalledAppQA.xcodeproj')
abort "Refusing to replace existing project: #{path}" if File.exist?(path)
project = Xcodeproj::Project.new(path)
target = project.new_target(:ui_test_bundle, 'DuoInstalledAppTests', :ios, '18.0')
target.add_file_references([project.main_group.new_file('DuoInstalledAppTests.swift')])
project.build_configurations.each do |config|
  config.build_settings.merge!({
    'CODE_SIGNING_ALLOWED' => 'NO', 'CODE_SIGNING_REQUIRED' => 'NO',
    'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
    'TARGETED_DEVICE_FAMILY' => '1,2', 'IPHONEOS_DEPLOYMENT_TARGET' => '18.0',
    'CLANG_MODULE_CACHE_PATH' => '$(PROJECT_DIR)/ModuleCache.noindex',
    'SWIFT_MODULECACHE_PATH' => '$(PROJECT_DIR)/ModuleCache.noindex',
    'ENABLE_TESTABILITY' => 'YES'
  })
end
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'local.agentsdock.duoqa.DuoInstalledAppTests',
    'PRODUCT_NAME' => '$(TARGET_NAME)', 'TEST_TARGET_NAME' => '',
    'TEST_HOST' => '', 'BUNDLE_LOADER' => '',
    'LD_RUNPATH_SEARCH_PATHS' => ['$(inherited)', '@executable_path/Frameworks', '@loader_path/Frameworks']
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.add_test_target(target)
scheme.test_action.build_configuration = 'Debug'
scheme.save_as(path, 'DuoInstalledAppTests', true)
puts path
