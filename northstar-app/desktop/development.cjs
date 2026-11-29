const { app, BrowserWindow, ipcMain } = require('electron');
const {readFile} = require('node:fs/promises');
const {promisify} = require('node:util');
const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const page = join(__dirname, 'development.html');
let panel;
let running = false;
let activeProcess;

function openDevelopment() {
  if (panel) return panel.focus();
  panel = new BrowserWindow({width: 860, height: 700, title: 'Develop NorthStar',
    webPreferences: {preload: join(__dirname, 'development-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false}});
  panel.webContents.on('will-navigate', event => event.preventDefault());
  panel.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  panel.on('close', () => activeProcess?.kill());
  panel.on('closed', () => { panel = null; });
  panel.loadFile(page);
}

async function codexExecutable() {
  if (process.platform !== 'win32') return 'codex';
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const {stdout} = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'], {windowsHide:true});
    if (stdout.trim()) return join(stdout.trim(), 'app', 'resources', 'codex.exe');
  } catch {}
  return 'codex.exe';
}
function verifyPanel(event) {
  if (!panel || event.sender !== panel.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href) throw new Error('Open the local development panel.');
}
ipcMain.handle('northstar:development-models', async event => {
  verifyPanel(event);
  const dir = process.env.CODEX_HOME || join(app.getPath('home'), '.codex');
  try {
    const catalog = JSON.parse(await readFile(join(dir, 'models_cache.json'), 'utf8'));
    return catalog.models.filter(model => model.visibility === 'list').map(model => model.slug);
  } catch { return []; }
});
ipcMain.handle('northstar:develop', async (event, request) => {
  verifyPanel(event);
  if (running) throw new Error('A task is already running.');
  const { prompt, model, access, web, effort } = request;
  if (typeof prompt !== 'string' || !prompt.trim() || !['read-only', 'workspace-write'].includes(access) ||
      typeof model !== 'string' || (model && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,120}$/.test(model))) throw new Error('Check the development settings.');
  const cwd = process.env.NORTHSTAR_DEVELOPMENT_ROOT || join(app.getPath('documents'), 'GitHub', 'NorthStar Dashboard');
  const args = ['exec', '--json', '--sandbox', access, '-c', 'web_search=' + JSON.stringify(web ? 'live' : 'disabled')];
  if (!['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)) throw new Error('Unknown reasoning effort.');
  if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
  if (model) args.push('--model', model);
  let thread = request.thread || '';
  if (thread && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread)) throw new Error('Invalid chat session.');
  if (thread) args.push('resume', thread);
  args.push('-');
  running = true;
  try {
    const executable = await codexExecutable();
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, { cwd, windowsHide: true, shell: false });
      activeProcess = child;
      const emit = text => { if (!event.sender.isDestroyed()) event.sender.send('northstar:development-output', text); };
      child.once('error', reject);
      let diagnostics = '';
      child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-3000); });
      createInterface({input: child.stdout}).on('line', line => {
        let entry;
        try { entry = JSON.parse(line); } catch { return; }
        if (entry.type === 'thread.started') thread = entry.thread_id;
        if (entry.type === 'item.completed') {
          const item = entry.item || {};
          emit(item.text || item.command || item.changes?.map(change => change.path).join('\n') || item.type);
        }
        if (entry.error?.message || entry.message) emit(entry.error?.message || entry.message);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(diagnostics || 'Codex exited with code ' + code)));
    });
    return thread;
  } finally { running = false; activeProcess = null; }
});
module.exports = {openDevelopment};
