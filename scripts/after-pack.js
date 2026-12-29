'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

/**
 * Ad-hoc signs unsigned macOS .app bundles so Apple Silicon (M1–M4)
 * launches cleanly without Gatekeeper/Hardened Runtime crashes once
 * quarantine attributes are cleared (`xattr -cr`).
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

  console.log(`[afterPack] Ad-hoc signing macOS bundle: ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit',
  });
};
