exports.default = function (context) {
  const { execSync } = require('child_process')
  var platform = process.platform
  if (platform == "darwin") platform = "mac"
  if (platform == "win32") platform = "win"
  if (platform == "linux") platform = "linux"
  if (process.platform === 'darwin') {
    if (context.arch === 4 /* universal */) {
      // VMP sign via EVS
      console.log('VMP signing start')
      execSync('python3 -m castlabs_evs.vmp sign-pkg ' + context.appOutDir)
      console.log('VMP signing complete')
    }
    else {
      // removing sig file
      console.log('rm -f "' + context.appOutDir + '/aymusic.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Electron Framework.sig"')
      execSync('rm -f "' + context.appOutDir + '/aymusic.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Electron Framework.sig"')
    }
  }
  else if (process.platform === "linux") {
    const target = context.arch === 3 /* arm64 */ ? "linux-arm64" : "linux"
    execSync("cp ./build/updaters/linux/* ./dist/" + target + "-unpacked/")
    // Packaged as setuid root, so that no script has to add that bit in a folder users can write to.
    // afterInstall.sh removes it where the app does not need chrome-sandbox
    require('fs').chmodSync(context.appOutDir + "/chrome-sandbox", 0o4755)
    console.log('Creating output md5')
    execSync('python3 ./build/md5output.py ' + target + ' -B')
    console.log('md5 complete')
  }
}