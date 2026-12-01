// Electron main process: one window running renderer/index.html, audio-input permission,
// and the settings file the control board saves to.
const { app, BrowserWindow, ipcMain, session, systemPreferences, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

ipcMain.on('settings:load', e => {
  try { e.returnValue = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); }
  catch { e.returnValue = null; }                       // first run / unreadable → defaults
});
ipcMain.on('settings:save', (e, json) => {
  try {
    JSON.parse(json);                                    // only write valid JSON
    const tmp = settingsFile() + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, settingsFile());                  // atomic replace so a crash can't corrupt it
  } catch (err) { console.error('settings not saved:', err); }
});
ipcMain.on('settings:path', e => { e.returnValue = settingsFile(); });
ipcMain.on('settings:reveal', () => shell.showItemInFolder(settingsFile()));

const facesDir = () => path.join(__dirname, 'renderer', 'assets', 'faces');
ipcMain.on('faces:list', e => {
  try {
    const dir = facesDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const exts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
    e.returnValue = fs.readdirSync(dir)
      .filter(f => !f.startsWith('.') && exts.has(path.extname(f).toLowerCase()))
      .sort()
      .map(f => 'assets/faces/' + encodeURIComponent(f));
  } catch { e.returnValue = []; }
});

const { createPartyScraper } = require('./email-scraper');
let partyScraper = null;
function ensurePartyScraper() {
  if (!partyScraper) {
    partyScraper = createPartyScraper({
      inboxDir: path.join(__dirname, 'renderer', 'assets', 'party-inbox'),
      stateFile: path.join(app.getPath('userData'), 'party-state.json'),
      configFile: path.join(app.getPath('userData'), 'party-imap.json'),
    });
  }
  return partyScraper;
}
ipcMain.handle('party:state', () => ensurePartyScraper().getState());
ipcMain.handle('party:config', (_, cfg) => ensurePartyScraper().saveConfig(cfg || {}));
ipcMain.handle('party:pop', () => ensurePartyScraper().popLast());
ipcMain.handle('party:wipe', () => ensurePartyScraper().wipeAll());

// VIZ_SELFTEST=1 npm start → runs hidden with the demo beat, prints a report and quits (for checking a setup)
const SELFTEST = !!process.env.VIZ_SELFTEST;

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, backgroundColor: '#000000', title: 'Pumpkin Visualizer', show: !SELFTEST,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
                      backgroundThrottling: false },
  });
  win.removeMenu?.();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (SELFTEST) win.webContents.once('did-finish-load', () => runSelfTest(win));
}

async function runSelfTest(win) {
  const js = `(async () => {
    const out = {};
    await startDemo(); hideUI();
    await new Promise(r => setTimeout(r, 12000));
    out.bpm = CLK.bpm && +CLK.bpm.toFixed(1); out.synced = F.synced; out.beats = F.beatCount;
    try { await initHeadbang(); out.three = HB.ready && !HB.failed; } catch (e) { out.three = String(e); }
    try { await initMilkdrop(); out.milkdrop = MD.names.length; } catch (e) { out.milkdrop = String(e); }
    BEATP.gap = 0.21; saveSettings(); await new Promise(r => setTimeout(r, 500));
    out.saved = (window.vizApp.loadSettings() || {}).beat?.gap === 0.21;
    out.settingsPath = window.vizApp.settingsPath();
    return out;
  })()`;
  try { console.log('SELFTEST', JSON.stringify(await win.webContents.executeJavaScript(js))); }
  catch (e) { console.log('SELFTEST FAILED', e); }
  try { fs.unlinkSync(settingsFile()); } catch {}         // leave no test settings behind
  app.quit();
}

app.whenReady().then(async () => {
  // audio input (BlackHole, interfaces, mics) is the only permission this app needs
  const allow = p => p === 'media' || p === 'audioCapture';
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(allow(permission)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => allow(permission));
  if (process.platform === 'darwin' && !SELFTEST) {
    try { await systemPreferences.askForMediaAccess('microphone'); } catch {}
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
