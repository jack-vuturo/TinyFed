// react-native-background-actions 4.2.0 ships ios/Package.swift (a SwiftPM
// manifest) and its podspec globs ios/*.swift, so CocoaPods compiles the
// manifest as app source and the iOS build fails on `import PackageDescription`.
// This drops that file from the pod target each time pods are installed.
const { withPodfile } = require('expo/config-plugins');

const MARKER = '# [FedTiny] keep the SwiftPM manifest out of react-native-background-actions';
const SNIPPET = `
    ${MARKER}
    installer.pods_project.targets.each do |target|
      next unless target.name == 'react-native-background-actions'
      target.source_build_phase.files.to_a.each do |file|
        target.source_build_phase.remove_build_file(file) if file.display_name == 'Package.swift'
      end
    end
`;

module.exports = function withBackgroundActionsPodFix(config) {
  return withPodfile(config, (mod) => {
    const podfile = mod.modResults.contents;
    if (podfile.includes(MARKER)) return mod;
    const anchor = 'post_install do |installer|\n';
    if (!podfile.includes(anchor)) {
      throw new Error('withBackgroundActionsPodFix: no post_install block found in the Podfile');
    }
    mod.modResults.contents = podfile.replace(anchor, anchor + SNIPPET);
    return mod;
  });
};
