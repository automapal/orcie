#!/usr/bin/env ruby
# Regenerates Orcie.xcodeproj from the folders Orcie/ and OrcieTests/.
# Usage: gem install --user-install xcodeproj && ruby ios/scripts/gen_project.rb
require 'fileutils'
require 'xcodeproj'
root = File.expand_path('..', __dir__)
path = File.join(root, 'Orcie.xcodeproj')
FileUtils.rm_rf(path)
proj = Xcodeproj::Project.new(path)
proj.root_object.attributes['LastUpgradeCheck'] = '2700'

def add_target(proj, name, type, dir, root)
  t = proj.new_target(type, name, :ios, '17.0')
  g = proj.main_group.new_group(name, name)
  Dir.glob(File.join(root, dir, '**/*.swift')).sort.each do |f|
    ref = g.new_file(f.sub(File.join(root, dir) + '/', ''))
    t.add_file_references([ref])
  end
  t
end

app = add_target(proj, 'Orcie', :application, 'Orcie', root)
app.resources_build_phase.add_file_reference(proj.main_group['Orcie'].new_file('Assets.xcassets'))
tests = add_target(proj, 'OrcieTests', :unit_test_bundle, 'OrcieTests', root)

team = ENV['ORCIE_TEAM_ID'] # normally nil: pass DEVELOPMENT_TEAM=<id> on the xcodebuild command line
app.build_configurations.each do |c|
  s = c.build_settings
  s['INFOPLIST_FILE'] = 'Orcie/Info-Debug.plist' if c.name == 'Debug' # ATS localhost exception, Debug only
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.example.orcie'
  s['PRODUCT_NAME'] = 'Orcie'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Orcie'
  s['GENERATE_INFOPLIST_FILE'] = 'YES'
  s['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  s['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
  s['INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone'] = 'UIInterfaceOrientationPortrait'
  s['INFOPLIST_KEY_NSCameraUsageDescription'] = 'Orcie uses the camera only when you choose Camera to attach a photo to a message.'
  s['SWIFT_VERSION'] = '5.0'
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '17.0'
  s['TARGETED_DEVICE_FAMILY'] = '1'
  s['CODE_SIGN_STYLE'] = 'Automatic'
  s['DEVELOPMENT_TEAM'] = team if team
  s['MARKETING_VERSION'] = '0.1.0'
  s['CURRENT_PROJECT_VERSION'] = '1'
  s['ASSETCATALOG_COMPILER_APPICON_NAME'] = '' # no app icon yet; the catalog only holds the color palette
  s['ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME'] = 'AccentColor'
end
tests.build_configurations.each do |c|
  s = c.build_settings
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.example.orcie.tests'
  s['GENERATE_INFOPLIST_FILE'] = 'YES'
  s['SWIFT_VERSION'] = '5.0'
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '17.0'
  s['TEST_HOST'] = '$(BUILT_PRODUCTS_DIR)/Orcie.app/Orcie'
  s['BUNDLE_LOADER'] = '$(TEST_HOST)'
  s['CODE_SIGN_STYLE'] = 'Automatic'
  s['DEVELOPMENT_TEAM'] = team if team
end
tests.add_dependency(app)
proj.save
Xcodeproj::XCScheme.share_scheme(path, 'Orcie') rescue nil
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_test_target(tests)
scheme.set_launch_target(app)
scheme.save_as(path, 'Orcie', true)
puts "generated #{path}"
