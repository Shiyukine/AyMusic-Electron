const { app, components, BrowserWindow, session, protocol, net, webFrameMain, webContents, dialog, crashReporter, webFrame, safeStorage, Menu, } = require('electron');
const path = require("path");
const url = require('url');
var fs = require('fs');
var { callBoundObject, codeInjecter, clientToken, overrideResponses, iframeStatus } = require("./boundobject.js")
var { initLogs, addLogs } = require("./logger.js")
const { shell } = require('electron/common')
var { configUpdate, repairSandbox } = require("./update.js");
const isPackaged = app.isPackaged;
// The Linux updater starts the app like this to set up a new chrome-sandbox: no window then
const repairingSandbox = process.platform == "linux" && process.argv.includes("--repair-sandbox")
var { adblockList, isBadUrl } = require("./adblock.js")

app.setPath('userData', app.getPath("appData") + "/AyMusic" + (isPackaged ? "" : "-dev") + "/Cache/WebCache/");
app.setPath('crashDumps', app.getPath("appData") + "/AyMusic" + (isPackaged ? "" : "-dev") + "/CrashDumps/");
let currentUA = app.userAgentFallback;
currentUA = currentUA.replace(/aymusic\/[0-9\.\s]*/, '');
currentUA = currentUA.replace(/Electron\/[0-9\.\s]*/, '');
console.log(currentUA);
app.userAgentFallback = currentUA;
crashReporter.start({ uploadToServer: false })
require('dotenv').config({ path: require('path').join(__dirname, '.env') });

var maximize = false
try {
    let settings = fs.readFileSync(app.getPath('appData') + "/AyMusic/UserSettings.json", "utf-8")
    settings = JSON.parse(settings)
    if (settings["other_hwacc"] === false) app.disableHardwareAcceleration();
    if (settings["other_maximize"] === true && process.platform !== "darwin") maximize = true
}
catch { }

dialog.showErrorBox = function (title, content) {
    console.error(`UNCAUGHT ERROR\n${title}\n${content}`);
};

function mkdirp(dir) {
    if (fs.existsSync(dir)) { return true }
    const dirname = path.dirname(dir)
    mkdirp(dirname);
    fs.mkdirSync(dir);
}

mkdirp(app.getPath("appData") + "/AyMusic/Cache/Adblock/")

const filter = {
    urls: ['*://*/*']
}

const COOKIE_STORE_PATH = path.join(app.getPath('userData'), 'session');

function saveCookiesSecurely(cookies) {
    if (!safeStorage.isEncryptionAvailable()) {
        console.warn('safeStorage unavailable, skipping cookie persistence');
        return;
    }
    const json = JSON.stringify(cookies);
    const encrypted = safeStorage.encryptString(json);
    fs.writeFileSync(COOKIE_STORE_PATH, encrypted);
}

function loadCookiesSecurely() {
    if (!safeStorage.isEncryptionAvailable()) return [];
    if (!fs.existsSync(COOKIE_STORE_PATH)) return [];
    try {
        const encrypted = fs.readFileSync(COOKIE_STORE_PATH);
        const json = safeStorage.decryptString(encrypted);
        return JSON.parse(json);
    } catch (err) {
        console.error('Failed to decrypt cookie store:', err);
        return [];
    }
}

function cookieToUrl(cookie) {
    const protocol = cookie.secure ? 'https' : 'http';
    const domain = cookie.domain.startsWith('.')
        ? cookie.domain.slice(1)
        : cookie.domain;
    return `${protocol}://${domain}${cookie.path || '/'}`;
}

async function createWindow() {
    initLogs()
    const mainWindow = new BrowserWindow({
        width: 1280,
        height: 720,
        titleBarStyle: process.platform == "linux" ? "default" : (process.platform == "darwin" ? "hiddenInset" : "hidden"),
        trafficLightPosition: { x: 10, y: 12 },
        //frame: process.platform != "win32",
        ...(process.platform === 'win32' ? {
            titleBarOverlay: {
                color: '#00000000',
                symbolColor: '#ffffff',
                height: 35
            }
        } : {}),
        useContentSize: true,
        webPreferences: {
            contextIsolation: true,
            ...(process.platform === 'darwin' ? {
                scrollBounce: true,
            } : {}),
            //nodeIntegration: true, //WARNING SECURITY RISKS !!!
            sandbox: false, //security risks ??
            preload: path.join(__dirname, "preload.js"),
        },
        icon: __dirname + "/res/favicon.ico",
        //titleBarOverlay: true
    });
    if (maximize) mainWindow.maximize()
    mainWindow.on("maximize", (event, isAlwaysOnTop) => {
        mainWindow.webContents.executeJavaScript("window.app.receiveEventClient('maximize')")
    })
    mainWindow.on("unmaximize", (event) => {
        mainWindow.webContents.executeJavaScript("window.app.receiveEventClient('unmaximize')")
    })
    mainWindow.on("enter-full-screen", (event) => {
        mainWindow.webContents.executeJavaScript("window.app.receiveEventClient('enter-fullscreen')")
    })
    mainWindow.on("leave-full-screen", (event) => {
        mainWindow.webContents.executeJavaScript("window.app.receiveEventClient('leave-fullscreen')")
    })
    mainWindow.setMenuBarVisibility(false)
    protocol.handle('app', async (request) => {
        if (request.url.includes("app://root")) {
            const filePath = request.url.slice('app://root/'.length)
            return net.fetch(url.pathToFileURL(path.join(__dirname, "res", filePath)).toString())
        }
        if (request.url.includes("app://localfiles")) {
            let settings = fs.readFileSync(app.getPath('appData') + "/AyMusic/AllowPaths.json", "utf-8")
            settings = JSON.parse(settings)
            const filePath = request.url.slice('app://localfiles/'.length)
            //return net.fetch("file://" + filePath)
            var file = await net.fetch("file://" + settings[filePath], {
                headers: request.headers
            })
            var fileContent = await file.arrayBuffer()
            file.headers.append("Accept-Ranges", "bytes")
            file.headers.append("Content-Length", fileContent.byteLength)
            return new Response(fileContent, {
                headers: file.headers
            })
        }
        if (request.url.includes("app://cache")) {
            const relativePath = request.url.slice('app://cache/'.length)
            const isSafe = relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)
            if (!isSafe) {
                return new Response('bad', {
                    status: 400,
                    headers: { 'content-type': 'text/html' }
                })
            }
            const filePath = app.getPath("appData") + "/AyMusic/Cache/" + request.url.slice('app://cache/'.length)
            //return net.fetch("file://" + filePath)
            var file = await net.fetch("file://" + filePath, {
                headers: request.headers
            })
            var fileContent = await file.arrayBuffer()
            file.headers.append("Accept-Ranges", "bytes")
            file.headers.append("Content-Length", fileContent.byteLength)
            return new Response(fileContent, {
                headers: file.headers
            })
        }
        if (request.url.includes("app://data")) {
            const relativePath = request.url.slice('app://data/'.length)
            const isSafe = relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)
            if (!isSafe) {
                return new Response('bad', {
                    status: 400,
                    headers: { 'content-type': 'text/html' }
                })
            }
            const filePath = app.getPath("appData") + "/AyMusic/Data/" + request.url.slice('app://data/'.length)
            //return net.fetch("file://" + filePath)
            var file = await net.fetch("file://" + filePath, {
                headers: request.headers
            })
            var fileContent = await file.arrayBuffer()
            file.headers.append("Accept-Ranges", "bytes")
            file.headers.append("Content-Length", fileContent.byteLength)
            return new Response(fileContent, {
                headers: file.headers
            })
        }
    })
    //mainWindow.webContents.userAgent = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.185 Safari/537.36"
    mainWindow.loadURL("app://root/index.html"/*, { userAgent: "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.185 Safari/537.36" }*/);
    mainWindow.webContents.on(
        'did-frame-navigate',
        (event, url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId, frameRoutingId) => {
            const frame = webFrameMain.fromId(frameProcessId, frameRoutingId)
            if (frame) {
                //webContents.fromFrame(frame).userAgent = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.185 Safari/537.36"
                for (let i in codeInjecter) {
                    if (encodeURI(decodeURIComponent(frame.url)).includes(encodeURI(decodeURIComponent(codeInjecter[i]["url"])))) {
                        const code = "//injected script by AyMusic app\n" + codeInjecter[i]["code"] + "; console.log('script injected for URL = " + codeInjecter[i]["url"].split("'").join("\\'") + " \\nactual url: ' + window.location.href)"
                        frame.executeJavaScript(code)
                    }
                }
            }
        }
    )
    mainWindow.webContents.on('dom-ready', async (e) => {
        var platform = process.platform
        if (platform == "darwin") platform = "MacOS"
        if (platform == "win32") platform = "Windows"
        if (platform == "linux") platform = "Linux"
        configUpdate.isRelease = isPackaged
        //for testing only
        //platform = "Android"
        //custom env is not allowed for packaged apps
        let jsonEnv = !isPackaged ? JSON.stringify(process.env) : "{}";
        mainWindow.webContents.executeJavaScript(`
        var intev = setInterval(async () => {
            if(!loaded) {
                console.log('Attempt registerClient')
                if(typeof app != 'undefined' && app) {
                    if(await app.registerClient('` + platform + `', '` + "v" + configUpdate.versionName + "', " + configUpdate.versionCode + `, window.boundobject,` + isPackaged + `, ` + jsonEnv + `)) {
                        clearInterval(intev)
                    }
                }
            }
            else {
                clearInterval(intev)
            }
        }, 100)
        app.registerClient('` + platform + `', '` + "v" + configUpdate.versionName + "', " + configUpdate.versionCode + `, window.boundobject,` + isPackaged + `, ` + jsonEnv + `)`)
        process.argv.forEach((val, index) => {
            if (val == "--no-sandbox") {
                mainWindow.webContents.executeJavaScript("window.forceRestart = true")
            }
        });
        if (!safeStorage.isEncryptionAvailable()) {
            mainWindow.webContents.executeJavaScript("newError('Cookie won\\'t be persisted', 'You\\'ll be disconnected from some platforms when you close the app. Please click on \"Always allow\" in order to avoid asking for permission every time.')")
        }
        let sigPath = "";
        if (process.platform == "darwin") {
            sigPath = app.getPath("exe");
            sigPath = sigPath.split("MacOS/aymusic").join("Frameworks/Electron Framework.framework/Versions/A/Resources/Electron Framework.sig")
            sigPath = sigPath.split("MacOS/Electron").join("Frameworks/Electron Framework.framework/Versions/A/Resources/Electron Framework.sig")
        }
        else if (process.platform == "win32") {
            sigPath = app.getPath("exe");
            sigPath = sigPath.split("AyMusic.exe").join("aymusic.exe.sig")
            sigPath = sigPath.split("electron.exe").join("electron.exe.sig")
        }
        if (sigPath !== "" && !fs.existsSync(sigPath)) {
            mainWindow.webContents.executeJavaScript("window.noDRM = true; newError('Signature file not found', 'DRM is not properly configured; some platforms may not work. Please sign the app using castlab\\'s EVS.')")
        }
    });
    mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
        //console.log('renderer console.%s: %s', ['debug', 'info', 'warn', 'error'][level], message);
        addLogs(level, message, line, sourceId)
    });
    let dontClose = true
    mainWindow.on("close", async (e) => {
        if (dontClose && !configUpdate.closing) {
            e.preventDefault()
            dontClose = false
            console.log(await mainWindow.webContents.executeJavaScript("window.listeners.player.disconnect()"))
            const cookies = await session.defaultSession.cookies.get({ session: true });
            saveCookiesSecurely(cookies);
            await session.defaultSession.cookies.flushStore();
            mainWindow.close();
        }
    })
    mainWindow.on("session-end", async (e) => {
        console.log(await mainWindow.webContents.executeJavaScript("window.listeners.player.disconnect()"))
    })

    // https://www.electronjs.org/docs/latest/tutorial/application-menu
    const isMac = process.platform === 'darwin'
    const template = [
        // { role: 'appMenu' }
        ...(isMac
            ? [
                {
                    label: app.name,
                    submenu: [
                        { role: 'about' },
                        { type: 'separator' },
                        { role: 'services' },
                        { type: 'separator' },
                        {
                            label: 'Settings',
                            click: async () => {
                                mainWindow.webContents.executeJavaScript('document.getElementById("menu_win").changeWindow(4, "Settings")')
                            },
                            accelerator: 'CommandOrControl+,'
                        },
                        { type: 'separator' },
                        { role: 'hide' },
                        { role: 'hideOthers' },
                        { role: 'unhide' },
                        { type: 'separator' },
                        { role: 'quit' }
                    ]
                }
            ]
            : []),
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
        {
            role: 'help',
            submenu: [
                {
                    label: 'Aketsuky website',
                    click: async () => {
                        if (configUpdate.servUrl) await shell.openExternal(configUpdate.servUrl);
                    }
                }
            ]
        }
    ]

    const menu = Menu.buildFromTemplate(template)
    Menu.setApplicationMenu(menu)

    let modifySession = session.fromPartition("persist:modify")
    const cookies = loadCookiesSecurely();

    for (const cookie of cookies) {
        try {
            await modifySession.cookies.set({
                url: cookieToUrl(cookie),
                name: cookie.name,
                value: cookie.value,
                domain: cookie.domain,
                path: cookie.path,
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                sameSite: cookie.sameSite,
                // intentionally no expirationDate → keeps them as session cookies
            });

            await session.defaultSession.cookies.set({
                url: cookieToUrl(cookie),
                name: cookie.name,
                value: cookie.value,
                domain: cookie.domain,
                path: cookie.path,
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                sameSite: cookie.sameSite,
                // intentionally no expirationDate → keeps them as session cookies
            });
        } catch (err) {
            console.warn(`Failed to restore cookie "${cookie.name}" for ${cookie.domain}:`, err);
        }
    }
    modifySession.cookies.on("changed", (e, cookie, cause, removed) => {
        let cookieUrl = cookieToUrl(cookie)
        //console.log("Cookie changed", removed, cause, cookieUrl, cookie)
        if (removed) {
            session.defaultSession.cookies.remove(cookieUrl, cookie.name).catch((e) => {
                console.error("Unable to remove cookie", cookie.name, cookieUrl, cookie.secure, cookie.path, e)
            })
        }
        else {
            session.defaultSession.cookies.set({
                url: cookieUrl,
                name: cookie.name,
                value: cookie.value,
                ...(cookie.name.startsWith("__Host-") ? {} : { domain: cookie.domain }),
                httpOnly: cookie.httpOnly,
                secure: cookie.secure,
                expirationDate: cookie.expirationDate,
                sameSite: cookie.sameSite,
                hostOnly: cookie.hostOnly,
                session: cookie.session,
                path: cookie.path,
            }).catch((e) => {
                console.error("Unable to set cookie", cookie.name, cookieUrl, cookie.secure, cookie.path, e)
            })
        }
        session.defaultSession.cookies.flushStore()
    })
    const onHeadersReceivedListener = (details, callback) => {
        const CSP_HEADER_NAME = 'content-security-policy';
        const policies = [];
        const responseHeaders = details.responseHeaders || {};
        if (!responseHeaders["Access-Control-Allow-Credentials".toLowerCase()]) {
            for (let i in responseHeaders) {
                if (i.toLowerCase() == "access-control-allow-origin") delete responseHeaders[i]
            }
            responseHeaders["access-control-allow-origin"] = "*"
        }
        delete responseHeaders['x-frame-options']
        delete responseHeaders['content-security-policy-report-only']
        delete responseHeaders['content-security-policy']
        if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame' || (details.url.includes("deezer.com") && details.resourceType === 'xhr')) {
            const rawCSP = this.getCSPDirectives(fromElectronDetails(details));
            if (details.url.includes("spotify.com") || details.url.includes("google.com") || details.url.includes("youtube.com") || details.url.includes("deezer.com") || details.url.includes("soundcloud.com") || details.url.includes("sndcdn.com") || details.url.includes("bandcamp.com") || details.url.includes("geo.captcha-delivery.com")) {
                for (let i in responseHeaders["set-cookie"]) {
                    if (responseHeaders["set-cookie"][i].includes("SameSite=Lax")) {
                        responseHeaders["set-cookie"][i] = responseHeaders["set-cookie"][i].split("SameSite=Lax").join("SameSite=None; Secure; Partitioned")
                    }
                    else {
                        responseHeaders["set-cookie"][i] += "; SameSite=None; Partitioned"
                    }
                }
            }
            if (details.url.includes("youtube.com")) {
                const frame = details.frame
                if (frame) {
                    for (let i in codeInjecter) {
                        if (encodeURI(decodeURI(frame.url)).includes(codeInjecter[i]["url"])) {
                            const code = "if(typeof intytb == 'undefined') { let intytb = setInterval(() => { if(typeof scriptLoad == 'undefined') { try { document.getElementsByTagName('video')[0].pause(); } catch(e) {  } } else { clearInterval(intytb); } }, 1) }"
                            frame.executeJavaScript(code)
                        }
                    }
                }
            }
            //
            if (rawCSP !== undefined) {
                policies.push(...rawCSP.split(';').map((csp) => csp.trim()));
                // Collect existing CSP headers from response
                for (const [name, values] of Object.entries(responseHeaders)) {
                    if (name.toLowerCase() === CSP_HEADER_NAME) {
                        policies.push(...values);
                        delete responseHeaders[name];
                    }
                }
                responseHeaders[CSP_HEADER_NAME] = [policies.join(';')];
                callback({ responseHeaders });
                return;
            }
        }
        callback({ responseHeaders });
    }
    session.defaultSession.webRequest.onHeadersReceived(filter, onHeadersReceivedListener);
    modifySession.webRequest.onHeadersReceived(filter, onHeadersReceivedListener);
    protocol.handle('https', async (req) => {
        return new Promise(async (callback, reject) => {
            if (isBadUrl(req.url)) {
                callback(new Response(Buffer.from("blocked."), {
                    status: 200,
                    statusText: "OK",
                    headers: {
                        "Content-Type": "text/plain",
                    }
                }))
                return
            }
            iframeStatus[req.url] = 0 // 0 - not loaded, 1 - loaded, 2 - error
            const request = net.request({
                method: req.method,
                url: req.url,
                session: modifySession,
                redirect: 'manual',
                useSessionCookies: true,
                referrerPolicy: req.referrerPolicy,
                cache: !isPackaged ? "no-cache" : "default",
                credentials: 'include',
                host: new URL(req.url).host,
            });

            req.headers.forEach((value, key, parent) => {
                if (key.toLowerCase() == "authorization") {
                    if (req.url.includes("spotify.com")) {
                        clientToken["Spotify"] = value.split("Bearer ")[1]
                    }
                }
                if (req.url.includes("https://api-auth.soundcloud.com/oauth")) {
                    let uri = new URL(req.url)
                    clientToken["Soundcloud"] = uri.searchParams.get("client_id")
                }
                if (key.toLowerCase() == "User-Agent".toLowerCase()) {
                    // 20/12/2026: youtube.com requires attestion according to UA. Default Chromium UA (currentUA) is rejected with ump.spsrejectfailure. Using another UA like "Chrome" or "bleh" works
                    if ((!req.url.includes("accounts.google.com") && !req.url.includes("youtube.com")) || req.referrer == "https://account.deezer.com/")
                        value = currentUA
                    else {
                        value = "Chrome"
                    }
                }
                request.setHeader(key, value)
            })

            request.on('error', (error) => {
                iframeStatus[req.url] = 2 // error
                if (!error.message.includes("net::ERR_BLOCKED_BY_CLIENT")) console.error('request error:', error);
                reject(error);
            });

            request.on('redirect', (statusCode, method, redirectUrl, responseHeaders) => {
                console.log('redirecting to:', redirectUrl);
                //request.followRedirect();
                callback(new Response(null, {
                    status: statusCode,
                    headers: responseHeaders,
                }));
                request.abort();
            });

            request.on('response', (response) => {
                const chunks = [];

                response.on('data', (chunk) => chunks.push(chunk));
                response.on('end', () => {
                    iframeStatus[req.url] = 1 // loaded
                    try {
                        let modifiedResponse = null;
                        overrideResponses.forEach(x => {
                            if (x.method.toLowerCase() == req.method.toLowerCase()) {
                                if (x.headers != []) {
                                    x.headers.forEach(y => {
                                        if (((x.url.url.includes && req.url.includes(x.url.url)) || x.url.url == req.url) && response.headers[y.name.toLowerCase()] && ((y.includes && response.headers[y.name.toLowerCase()].toLowerCase().includes(y.value.toLowerCase())) || response.headers[y.name].toLowerCase() == y.value.toLowerCase())) {
                                            x.overrides.forEach(element => {
                                                if (!modifiedResponse) modifiedResponse = Buffer.concat(chunks).toString()
                                                modifiedResponse = modifiedResponse.split(element.search).join(element.replace)
                                            });
                                            return
                                        }
                                    });
                                }
                                else {
                                    if (((x.url.url.includes && req.url.includes(x.url.url)) || x.url.url == req.url)) {
                                        x.overrides.forEach(element => {
                                            if (!modifiedResponse) modifiedResponse = Buffer.concat(chunks).toString()
                                            modifiedResponse = modifiedResponse.split(element.search).join(element.replace)
                                        });
                                    }
                                }
                            }
                        });
                        if (modifiedResponse) {
                            callback(new Response(modifiedResponse, {
                                status: response.statusCode == 204 ? 200 : response.statusCode,
                                statusText: response.statusMessage,
                                headers: response.headers,
                            }));
                            return
                        }
                    }
                    catch (e) {
                        console.error("Malformed override response settings!", e)
                    }
                    callback(new Response(Buffer.concat(chunks), {
                        status: response.statusCode == 204 ? 200 : response.statusCode,
                        statusText: response.statusMessage,
                        headers: response.headers,
                    }));
                });
            });
            let cookies = await session.defaultSession.cookies.get({ url: req.url })
            // remove all 304 http code generators
            request.removeHeader("If-Modified-Since")
            request.removeHeader("If-None-Match")
            request.setHeader('Cookie', cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; '));
            if (req.body) {
                await request.write(Buffer.from(await new Response(req.body).arrayBuffer()));
            }
            request.end();
        });
    })
}

protocol.registerSchemesAsPrivileged([
    {
        scheme: 'app', privileges: {
            bypassCSP: true,
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            allowServiceWorkers: true,
            corsEnabled: true,
        }
    }
])

app.whenReady().then(async () => {
    if (repairingSandbox) {
        await repairSandbox().catch(console.error)
        return app.exit()
    }
    await components.whenReady();
    console.log('components ready:', components.status());
    createWindow();
});

if (!repairingSandbox) callBoundObject()