const crypto = require('crypto');
const { app, BrowserWindow, net, shell, remote } = require('electron');
const electronDl = require('electron-dl');
const fs = require('fs');
const path = require('path');
const { resolve } = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { addLogs } = require('./logger.js');
const { readdir } = require('fs').promises;

async function getFiles(dir) {
    const dirents = await readdir(dir, { withFileTypes: true });
    const files = await Promise.all(dirents.map((dirent) => {
        const res = resolve(dir, dirent.name);
        return dirent.isDirectory() ? getFiles(res) : res;
    }));
    return Array.prototype.concat(...files);
}

var configUpdate = {
    servUrl: "",
    versionName: require("./package.json").version,
    versionCode: 15,
    isRelease: false,
    closing: false
}

function getChecksum(path) {
    return new Promise((resolve, reject) => {
        // if absolutely necessary, use md5
        const hash = crypto.createHash('sha256');
        const input = fs.createReadStream(path);
        input.on('error', reject);
        input.on('data', (chunk) => {
            hash.update(chunk);
        });
        input.on('close', () => {
            resolve(hash.digest('hex'));
        });
    });
}

function mkdirp(dir) {
    if (fs.existsSync(dir)) { return true }
    const dirname = path.dirname(dir)
    mkdirp(dirname);
    fs.mkdirSync(dir);
}

// Linux: runs a shell script as root, after asking for the password
function runAsRoot(script, ...args) {
    // ulimit: pkexec can hang with a high open files limit
    return promisify(execFile)("bash", ["-c", 'ulimit -n 128 && exec pkexec sh -c "$@"', "bash", script, "sh", ...args])
}

// Linux: an update replaces chrome-sandbox with a copy that is not owned by root. The updater then
// starts the app with --no-sandbox --repair-sandbox, which only runs this and quits
async function repairSandbox(tryN = 0) {
    try {
        const appPath = path.dirname(app.getPath("exe"))
        const channel = process.arch == "arm64" ? "linux-arm64" : "linux"
        // Read the server address here: the one in configUpdate comes from the interface
        const customServUrl = app.isPackaged ? null : process.env.CUSTOM_SERV_URL
        const servUrl = customServUrl || (await (await net.fetch("https://raw.githubusercontent.com/Shiyukine/Shiyukine/main/serv.txt")).text()).trim()
        const manifest = await (await net.fetch(servUrl + "/dl/AyMusic/update_" + channel + ".json?date=" + Date.now())).json()
        // Root checks and installs its own copy, made in a folder only root can write to:
        // the file in the app folder could be swapped after the check
        const install = [
            'set -e',
            'tmp=$(mktemp -d "$1.XXXXXX")',
            'trap \'rm -rf "$tmp"\' EXIT',
            'cp "$1/chrome-sandbox" "$tmp/chrome-sandbox"',
            'echo "$2  $tmp/chrome-sandbox" | sha256sum --check --status',
            'chmod 4755 "$tmp/chrome-sandbox"',
            'mv -fT "$tmp/chrome-sandbox" "$1/chrome-sandbox"'
        ].join("\n")
        await runAsRoot(install, appPath, manifest["chrome-sandbox"])
    } catch (e) {
        if (tryN < 3) {
            console.warn("Error repairing sandbox:", e)
            await new Promise((resolve) => setTimeout(resolve, 1000))
            await repairSandbox(tryN + 1)
        } else {
            console.error("Could not repair sandbox after 3 attempts:", e)
            throw new Error("Could not repair sandbox after 3 attempts.")
        }
    }
}

// Linux: the install script only lets the user who installed the app write in its folder.
// Other users get access to it with their password before anything is written.
async function ensureWritable(appPath, files = []) {
    const dirs = [appPath, ...files.map((file) => {
        let dir = path.dirname(path.join(appPath, file))
        while (!fs.existsSync(dir)) dir = path.dirname(dir)
        return dir
    })]
    try {
        dirs.forEach((dir) => fs.accessSync(dir, fs.constants.W_OK))
        return
    }
    catch {
        console.log("No write access to " + appPath + ", asking for it")
    }
    // Folders only: the updater can replace their files, and chrome-sandbox must not become writable.
    // Same command as in build/afterInstall.sh, which explains -depth and -maxdepth
    const grant = 'find "$1" -depth -maxdepth 1 -type d -execdir setfacl -P -m "u:$PKEXEC_UID:rwx,d:u:$PKEXEC_UID:rwx" {} +'
    try {
        await runAsRoot(grant, appPath)
    }
    catch (e) {
        throw new Error("Could not get write access to " + appPath + ". " + e.stderr)
    }
}

function dlFile(win, appPath, dlPathServ, platform, file) {
    return new Promise(async (resolve, reject) => {
        try {
            console.log(dlPathServ.split("%platform%").join(platform).split("%file%").join(file))
            mkdirp(appPath + "/DownloadTemp/" + file.split("/").slice(0, -1).join("/") + "/")
            let dl = await electronDl.download(win, dlPathServ.split("%platform%").join(platform).split("%file%").join(file) + "?date=" + Date.now(), {
                directory: appPath + "/DownloadTemp/" + file.split("/").slice(0, -1).join("/") + "/",
                filename: file.split("/").slice(-1)[0],
                onTotalProgress: (e) => {
                    win.webContents.send('update-state-change', {
                        step: 4,
                        file: file,
                        cur: e.transferredBytes,
                        max: e.totalBytes
                    })
                },
                onCompleted: (e) => {
                    resolve()
                },
                overwrite: true
            })
        }
        catch (e) {
            console.error(e, file)
            reject(e)
        }
    })
}

function dlFileNotTemp(win, appPath, dlPathServ, platform, file) {
    return new Promise(async (resolve, reject) => {
        try {
            console.log(dlPathServ.split("%platform%").join(platform).split("%file%").join(file))
            let dl = await electronDl.download(win, dlPathServ.split("%platform%").join(platform).split("%file%").join(file) + "?date=" + Date.now(), {
                directory: appPath + file.split("/").slice(0, -1).join("/") + "/",
                onCompleted: (e) => {
                    resolve()
                },
                overwrite: true
            })
        }
        catch (e) {
            win.webContents.send('update-state-change', {
                step: -2,
                error: e,
                file: null,
                cur: 0,
                max: 1
            })
            console.error(e)
            reject(e)
        }
    })
}

const searchUpdates = async (event) => {
    process.noAsar = true
    var platform = process.platform
    if (platform == "darwin") platform = "macos"
    if (platform == "win32") platform = "windows"
    if (platform == "linux") platform = "linux"
    // Folder and manifest name on the update server: Windows and Linux ARM64 have their own builds
    const channel = platform != "macos" && process.arch == "arm64" ? platform + "-arm64" : platform
    let win = BrowserWindow.fromWebContents(event.sender)
    let appPath = ""
    try {
        win.webContents.send('update-state-change', {
            step: 0,
            file: configUpdate.servUrl + "/dl/AyMusic/update_" + channel + ".json",
            cur: 0,
            max: 100
        })
        let out = await (await net.fetch(configUpdate.servUrl + "/dl/AyMusic/update_" + channel + ".json?date=" + Date.now())).text()
        win.webContents.send('update-state-change', {
            step: 0,
            file: configUpdate.servUrl + "/dl/AyMusic/update_" + channel + ".json",
            cur: 50,
            max: 100
        })
        if (out) out = JSON.parse(out)
        let dlPathServ = (!(url = configUpdate.servUrl).match('^http[s]?:\/\/((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])') ? url.split("https://").join("https://files.") : url) + "dl/AyMusic/Updates/%platform%/%file%"
        let servJsonOut = {}
        for (let f in out) {
            if (f != "***INFOS***") servJsonOut[f] = out[f]
        }
        win.webContents.send('update-state-change', {
            step: 0,
            file: configUpdate.servUrl + "/dl/AyMusic/update_" + channel + ".json",
            cur: 100,
            max: 100
        })
        if (platform == "windows") {
            appPath = path.dirname(app.getPath("exe"))
            if (fs.existsSync(appPath + "/AketsukyUpdaterTEMP.exe")) fs.rmSync(appPath + "/AketsukyUpdaterTEMP.exe")
            if (!fs.existsSync(appPath + "/AketsukyUpdater.exe") && configUpdate.isRelease) {
                await dlFileNotTemp(win, appPath, dlPathServ, channel, "AketsukyUpdater.exe")
                win.webContents.send('update-state-change', {
                    step: -2,
                    error: "Some required files are not available to update the app. Try to deactivate your antivirus and retry.",
                    file: null,
                    cur: 0,
                    max: 1
                })
                return
            }
        }
        if (platform == "linux") {
            appPath = path.dirname(app.getPath("exe"))
            await ensureWritable(appPath)
            if (!fs.existsSync(appPath + "/AketsukyUpdater.sh") && configUpdate.isRelease) {
                //require('child_process').execSync("pkexec setfacl -Rm g:aymusic:rwX /opt/aymusic/");
                await dlFileNotTemp(win, appPath, dlPathServ, channel, "AketsukyUpdater.sh")
                /*win.webContents.send('update-state-change', {
                    step: -2,
                    error: "Some required files are not available to update the app. Please resintall this app.",
                    file: null,
                    cur: 0,
                    max: 1
                })*/
                await searchUpdates(event)
                return
            }
            if (fs.existsSync(appPath + "/AketsukyUpdaterTEMP.sh")) {
                fs.rmSync(appPath + "/AketsukyUpdaterTEMP.sh")
            }
        }
        if (platform == "macos") {
            appPath = path.dirname(path.join(app.getPath("exe"), "../"))
            if (!fs.existsSync(appPath + "/Resources/updater/updater.command") && configUpdate.isRelease) {
                //require('child_process').execSync("pkexec setfacl -Rm g:aymusic:rwX /opt/aymusic/");
                await dlFileNotTemp(win, appPath + "/Resources/updater/", dlPathServ, channel, "updater.command")
                /*win.webContents.send('update-state-change', {
                    step: -2,
                    error: "Some required files are not available to update the app. Please resintall this app.",
                    file: null,
                    cur: 0,
                    max: 1
                })*/
                await searchUpdates(event)
                return
            }
            if (fs.existsSync(appPath + "/Resources/updater/updaterTEMP.command")) {
                fs.rmSync(appPath + "/Resources/updater/updaterTEMP.command")
            }
        }
        let files = await getFiles(appPath)
        if (platform == "macos") {
            // filter symlinks
            files = files.filter(file => !fs.lstatSync(file).isSymbolicLink());
        }
        let clientJsonOut = {}
        for (let i in files) {
            let file = files[i]
            try {
                clientJsonOut[file.split("\\").join("/").split(appPath.split("\\").join("/") + "/").join("")] = await getChecksum(file)
                win.webContents.send('update-state-change', {
                    step: 1,
                    file: file,
                    cur: i,
                    max: files.length - 1
                })
            }
            catch (e) {
                win.webContents.send('update-state-change', {
                    step: -2,
                    error: e,
                    file: null,
                    cur: 0,
                    max: 1
                })
                console.error(e, file)
            }
        }
        console.log(JSON.stringify(clientJsonOut))
        let filesToUpdate = []
        for (let i in servJsonOut) {
            let file = servJsonOut[i]
            let clientFile = null
            if (clientJsonOut[i]) clientFile = clientJsonOut[i]
            if (clientFile != file) filesToUpdate.push(i)
            win.webContents.send('update-state-change', {
                step: 2,
                file: file,
                cur: i,
                max: servJsonOut.length - 1
            })
        }
        if (filesToUpdate.length == 0) {
            win.webContents.send('update-state-change', {
                step: -1,
                file: null,
                cur: 1,
                max: 1
            })
        }
        else {
            if (platform == "linux") await ensureWritable(appPath, filesToUpdate)
            for (let i in filesToUpdate) {
                let file = filesToUpdate[i]
                mkdirp(appPath + "/DownloadTemp/")
                win.webContents.send('update-state-change', {
                    step: 3,
                    file: file,
                    cur: parseInt(i) + 1,
                    max: filesToUpdate.length
                })
                await dlFile(win, appPath, dlPathServ, channel, file)
            }
            win.webContents.send('update-state-change', {
                step: 5,
                file: null,
                cur: 1,
                max: 1
            })
            if (platform == "windows") {
                fs.copyFileSync(appPath + "/AketsukyUpdater.exe", appPath + "/AketsukyUpdaterTEMP.exe")
                let spawn = require("child_process").spawn;
                let bat = spawn(appPath + "/AketsukyUpdaterTEMP.exe", [
                    "--move-files",
                    "--app=AyMusic",
                    "--ver-update=1"
                ], {
                    detached: true
                });
                bat.unref()
                /*bat.stdout.on("data", (data) => {
                    console.log(data.toString())
                });

                bat.stderr.on("data", (err) => {
                    console.log(err.toString())
                });

                bat.on("exit", (code) => {
                    console.log(code)
                    
                });*/
                configUpdate.closing = true
                win.close()
            }
            else if (platform == "linux") {
                fs.copyFileSync(appPath + "/AketsukyUpdater.sh", appPath + "/AketsukyUpdaterTEMP.sh")
                const { execFileSync, exec, execFile, execSync, fork, spawn } = require('node:child_process');
                execSync("chmod +x \"" + appPath + "/AketsukyUpdaterTEMP.sh" + "\"");
                //powershell -command "start-process \"E:\\WorkSpaces\\Visual Studio\\AketsukyUpdater\\AketsukyUpdater\\bin\\Debug\\AketsukyUpdater.exe\" -ArgumentList \"--move-files\", \"--app=AyMusic\" "
                let bat = spawn(appPath + "/AketsukyUpdaterTEMP.sh", [
                    "--move-files",
                    "--app",
                    "aymusic",
                    //    "< /dev/null &> /dev/null & disown"
                ], {
                    detached: true,
                    //stdio: 'ignore',
                    shell: "/bin/bash"
                });
                bat.unref()
                bat.stdout.on("data", (data) => {
                    console.log(data.toString())
                });

                bat.stderr.on("data", (err) => {
                    console.log(err.toString())
                });

                bat.on("exit", (code) => {
                    console.log(code)
                    configUpdate.closing = true
                    win.close()
                    //process.kill(process.pid)
                });
            }
            else if (platform == "macos") {
                fs.copyFileSync(appPath + "/Resources/updater/updater.command", appPath + "/Resources/updater/updaterTEMP.command")
                const { spawn, execSync } = require("child_process");
                execSync("chmod +x \"" + appPath + "/Resources/updater/updaterTEMP.command" + "\"");
                let bat = spawn(appPath + "/Resources/updater/updaterTEMP.command", [
                    "--move-files",
                    "--app",
                    "aymusic",
                ], {
                    detached: true
                });
                bat.unref()
                bat.stdout.on("data", (data) => {
                    console.log(data.toString())
                });

                bat.stderr.on("data", (err) => {
                    console.log(err.toString())
                });

                bat.on("exit", (code) => {
                    console.log(code)
                    configUpdate.closing = true
                    win.close()
                    //process.kill(process.pid)
                });
            }
            //other platforms goes here
            else {
                //we don't have an updater on this platform, so we block the app
                win.webContents.send('update-state-change', {
                    step: -2,
                    error: "Your OS is not compatible with AyMusic. Sorry :(",
                    file: null,
                    cur: 0,
                    max: 1
                })
            }
        }
    }
    catch (e) {
        console.error(e)
        win.webContents.send('update-state-change', {
            step: -2,
            error: e + "\n" + (platform == "linux" ? "If you have problems with permissions, try to log-out and log-in again, or restart your computer." : ""),
            file: null,
            cur: 0,
            max: 1
        })
    }
    process.noAsar = false
}

module.exports.configUpdate = configUpdate;
module.exports.searchUpdates = searchUpdates;
module.exports.repairSandbox = repairSandbox;