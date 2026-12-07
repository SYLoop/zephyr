Pod::Spec.new do |s|
  s.name           = 'ZephyrKeystore'
  s.version        = '0.1.0'
  s.summary        = 'The zephyr app passkey: a Secure Enclave P-256 key'
  s.license        = 'MIT'
  s.author         = 'zephyr'
  s.homepage       = 'https://github.com/yansigit/zephyr'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/yansigit/zephyr.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'LocalAuthentication', 'Security'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
  s.source_files   = '**/*.swift'
end
