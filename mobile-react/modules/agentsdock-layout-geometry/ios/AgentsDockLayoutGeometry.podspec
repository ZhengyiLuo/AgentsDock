require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name             = 'AgentsDockLayoutGeometry'
  s.version          = package['version']
  s.summary          = 'View-local system layout regions for AgentsDock.'
  s.description      = 'Observes UIKit reserved division and occlusion regions without reading device identity or content.'
  s.license          = package['license']
  s.author           = 'AgentsDock'
  s.homepage         = 'https://github.com/ZhengyiLuo/AgentsDock'
  s.platforms        = { :ios => '16.4' }
  s.swift_version    = '5.9'
  s.source           = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit'
  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
