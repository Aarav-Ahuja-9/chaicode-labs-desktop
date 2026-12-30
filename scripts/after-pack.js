'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * Ad-hoc signs unsigned macOS .app bundles with project entitlements so
 * Apple Silicon (M1–M4) and Intel Macs run JIT/WASM/Monaco editors cleanly
 * once quarantine attributes are cleared (`xattr -cr`).
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  // Skip ad-hoc signing when a real Apple Developer certificate is configured
  if (process.env.CSC_LINK) {
    return;
  }

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const entitlementsPath = path.join(context.packager.projectDir, 'build', 'entitlements.mac.plist');

  const args = ['--force', '--deep', '--sign', '-'];
  if (fs.existsSync(entitlementsPath)) {
    args.push('--entitlements', entitlementsPath);
  }
  args.push(appPath);

  console.log(`[afterPack] Ad-hoc signing macOS bundle: ${appPath}`);
  execFileSync('codesign', args, { stdio: 'inherit' });
};
