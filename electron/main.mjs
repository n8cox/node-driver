import { app, BrowserWindow, ipcMain, net, shell } from 'electron';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { subscriptionOnlyEnv } from './subscription-env.mjs';
import { CLI_MEMBERS, MEMBER_ENV_FLAG, WORK_ARGS } from './members.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = process.env.VITE_DEV_SERVER_URL;

// A separate profile, so the app can be exercised (or demoed) without touching
// the outline you actually work in. Must run before anything reads userData.
if (process.env.NODE_DRIVER_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.NODE_DRIVER_USER_DATA));
}

/** @type {BrowserWindow | null} */
let mainWindow = null;

/**
 * Where the desktop build looks for a model. Overridable so the app is not
 * welded to one machine's setup.
 */
const MODEL_BASE_URL = (process.env.NODE_DRIVER_MODEL_URL ?? 'http://127.0.0.1:11434').replace(
  /\/$/,
  '',
);

/** Only model paths may be relayed — the bridge is not a general web proxy. */
// `show` is how a member reports what it ACTUALLY is; without it the app can
// only echo back the nickname it was configured with.
const ALLOWED_MODEL_PATH = /^\/api\/(chat|tags|generate|show)\b/;

function registerModelBridge() {
  ipcMain.handle('model:base-url', () => MODEL_BASE_URL);

  ipcMain.handle('model:request', async (_event, options) => {
    const { path: reqPath, method = 'GET', body = null } = options ?? {};

    if (typeof reqPath !== 'string' || !ALLOWED_MODEL_PATH.test(reqPath)) {
      return { ok: false, status: 0, body: '', error: `refused path: ${String(reqPath)}` };
    }
    if (method !== 'GET' && method !== 'POST') {
      return { ok: false, status: 0, body: '', error: `refused method: ${String(method)}` };
    }

    const headers = { Accept: 'application/json' };
    if (body != null) headers['Content-Type'] = 'application/json';

    try {
      const response = await net.fetch(`${MODEL_BASE_URL}${reqPath}`, {
        method,
        headers,
        ...(body != null ? { body } : {}),
      });
      return { ok: response.ok, status: response.status, body: await response.text() };
    } catch (cause) {
      return { ok: false, status: 0, body: '', error: cause?.message ?? String(cause) };
    }
  });
}

/**
 * CLI-backed members live in ./members.mjs, shared with scripts/ensemble-build.mjs.
 */

/**
 * Members run in an EMPTY scratch directory, never the user's project.
 *
 * A CLI member is asked to answer a question about a node. It has no business
 * reading the repository it happens to be launched from, so it is not given one
 * — the blast radius of a member behaving badly is an empty folder.
 */
const MEMBER_CWD = path.join(os.tmpdir(), 'node-driver-members');

function runCli(bin, args, timeoutMs, cwd) {
  try {
    fs.mkdirSync(MEMBER_CWD, { recursive: true });
  } catch {
    /* fall through — execFile will report a real problem */
  }
  return new Promise((resolve) => {
    const options = {
      cwd: cwd ?? MEMBER_CWD,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...subscriptionOnlyEnv(), [MEMBER_ENV_FLAG]: '1' },
      // STDIN CLOSED. A member is given its prompt as an argument and has
      // nothing to read from the keyboard, but it inherited an open stdin and
      // waited on it: the Claude CLI pauses three seconds and then warns "no
      // stdin data received in 3s". That warning reached stderr, was read as a
      // failure reason, and marked a working member BLOCKED in the roster —
      // while it was drafting answers perfectly well.
      //
      // Closing it removes the warning and three seconds from every call.
      //
      // NOTE: execFile ignores a `stdio` option — an earlier version set
      // stdio: ['ignore', …] here, the warning kept coming, and Claude kept
      // being marked BLOCKED. Ending the pipe on the child is what closes it.
    };
    const child = execFile(bin, args, options, (err, stdout, stderr) => {
      if (err) {
        // The reason is whichever stream SAYS what went wrong. The Claude CLI
        // prints "Failed to authenticate: OAuth session expired" on stdout; an
        // stderr warning used to win and hid it, so an expired login read as a
        // stdin problem.
        const streams = [String(stderr ?? ''), String(stdout ?? '')].map((t) => t.trim()).filter(Boolean);
        const telling = streams.find((t) => /fail|error|expired|denied|not logged|unauthori|invalid|refused/i.test(t));
        const reason = (telling ?? streams[0] ?? err.message ?? '').trim().split('\n').slice(0, 3).join(' ');
        // A verification that FAILS is a result, not a transport error: its
        // output is exactly what the operator needs to read.
        resolve({ ok: false, out: String(stdout ?? '').trim(), error: reason || 'command failed' });
        return;
      }
      resolve({ ok: true, out: String(stdout).trim(), error: null });
    });
    child.stdin?.end();
  });
}

/**
 * PRESENCE members — observable, not askable.
 *
 * Grok Bot is the Cursor Cloud Agent chat surface: its own docs class it as a
 * motor/bot node whose animator IS the chat window, seated by receipt rather
 * than called by API. It runs a local-exec daemon; it does not answer prompts on
 * a wire. Representing it as a hemisphere you can question would be inventing an
 * interface it does not have — so it is reported as a presence, and asking it is
 * refused with the reason.
 */
const PRESENCE_MEMBERS = {
  'grok-bot': {
    label: 'Grok Bot',
    role: 'Cloud Agent worker',
    // Matches the app's own main binary, not the helper processes.
    match: 'Grok Bot.app/Contents/MacOS/Grok Bot',
    note: 'runs a Cloud Agent worker — executes agent tool calls on this machine',
  },
};


/**
 * WORKSPACES — the only places a member may change code.
 *
 * An explicit allowlist; never a path the renderer chooses. Each carries a FIXED
 * verify command, because a worker that picks the test proving its own work
 * picks one that passes.
 */
const WORKSPACE_CATALOG = {
  'pulse-board': {
    label: 'Pulse Board',
    path: `${os.homedir()}/Developer/pulse-board`,
    verify: ['npm', 'run', 'acceptance'],
  },
  // The fresh Pulse Board that Claude and Grok build together from an empty
  // repository (scripts/ensemble-build.mjs). Kept apart from the original so
  // the two can be compared, and so neither build can overwrite the other.
  'pulse-board-ensemble': {
    label: 'Pulse Board (ensemble)',
    path: `${os.homedir()}/Developer/pulse-board-ensemble`,
    verify: ['npm', 'run', 'verify'],
  },
  // Node Driver can work on itself. The point of a working surface is that you
  // do not have to leave it to improve it.
  'node-driver': {
    label: 'Node Driver',
    path: `${os.homedir()}/Developer/node-driver`,
    verify: ['npm', 'test'],
  },
};

const WORKSPACES = Object.fromEntries(
  (process.env.NODE_DRIVER_WORKSPACES ?? 'node-driver,pulse-board,pulse-board-ensemble')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => WORKSPACE_CATALOG[n])
    .map((n) => [n, WORKSPACE_CATALOG[n]]),
);

/**
 * A clean export of a repository's TRACKED files, for a member to read.
 *
 * Giving a member the working directory gave it everything on disk, including
 * files deliberately kept OUT of version control. Probed rather than assumed: a
 * read-scoped member asked to open `.assay-qa/OVERNIGHT-QA-latest.md` — a
 * gitignored QA folder holding full-desktop screenshots of this machine — read
 * it and quoted the first line back.
 *
 * Those files exist because somebody decided they should not travel, and a
 * member's answer lands in the outline and stays there. Build output, logs and
 * local scratch also answer no question about how the app behaves.
 *
 * So a reader gets `git archive` of HEAD: tracked source, nothing else. Keyed by
 * commit, so it is written once and reused until the repository moves.
 */
function trackedExport(workspace) {
  let head = '';
  try {
    head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {
      cwd: workspace.path,
      encoding: 'utf8',
      timeout: 15_000,
    }).trim();
  } catch {
    return null;
  }
  if (!head) return null;

  const dir = path.join(os.tmpdir(), 'node-driver-read', `${path.basename(workspace.path)}-${head.slice(0, 12)}`);
  if (fs.existsSync(path.join(dir, '.exported'))) return dir;

  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    // -o with a directory is not portable; pipe the archive through tar.
    execFileSync('/bin/sh', ['-c', `git archive --format=tar HEAD | tar -x -C ${JSON.stringify(dir)}`], {
      cwd: workspace.path,
      timeout: 120_000,
      stdio: 'ignore',
    });
    fs.writeFileSync(path.join(dir, '.exported'), head);
    return dir;
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
}

/**
 * The IMAGE member — a local diffusion backend.
 *
 * Draw Things exposes an AUTOMATIC1111-compatible HTTP API on 7860 once its
 * API server is switched on (Settings → Advanced → API Server). It is off by
 * default, which is a fact about the app rather than a fault: the member is
 * reported as blocked WITH the remedy rather than silently missing.
 *
 * Images are written to disk and referenced by path. Carrying half a megabyte
 * of base64 per node would bloat every outline write for something the operator
 * mostly wants to look at once.
 */
const IMAGE_BASE = process.env.NODE_DRIVER_IMAGE_BASE ?? 'http://127.0.0.1:7860';
const IMAGE_DIR = `${os.homedir()}/Pictures/Node Driver`;

async function imageBackendUp() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const r = await net.fetch(`${IMAGE_BASE}/sdapi/v1/options`, { signal: controller.signal });
    clearTimeout(timer);
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Ask the Cursor account what models it actually has.
 *
 * The ensemble had one hardcoded member called "Grok" standing in for an account
 * that offers two dozen models from four vendors. A name I chose is not a fact
 * about the machine; this asks.
 */
/**
 * THE OUTLINE, ON DISK.
 *
 * It lived in memory, so every restart threw away whatever had been written —
 * notes were lost that way once already. Nothing the operator is asking for
 * (returning to a point, interrogating it with the ensemble, several strands
 * progressing at once) survives an outline that forgets.
 *
 * Written atomically: a crash mid-write must not leave a truncated file where
 * the whole outline used to be.
 */
const OUTLINE_FILE = `${app.getPath('userData')}/outline.json`;

function readOutline() {
  try {
    const raw = fs.readFileSync(OUTLINE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.lines)) throw new Error('shape');
    return parsed;
  } catch {
    return null;
  }
}

function writeOutline(snapshot) {
  const tmp = `${OUTLINE_FILE}.tmp`;
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
  fs.renameSync(tmp, OUTLINE_FILE);
}

/**
 * Watch for writes from OUTSIDE the app.
 *
 * Watches the DIRECTORY, not the file. `fs.watch` on a path follows the inode,
 * and every writer here — this app and the CLI both — replaces the outline by
 * atomic rename, so a file watch fires exactly ONCE and then holds a dead inode
 * forever. That is not theoretical: it was found with the file holding 394 lines
 * while the window rendered 351 and the newest work simply never appeared.
 *
 * A directory watch survives replacement, because the directory entry is what
 * changes.
 */
function watchOutline() {
  const dir = app.getPath('userData');
  const name = OUTLINE_FILE.slice(dir.length + 1);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(OUTLINE_FILE)) writeOutline({ rev: 0, lines: [], correlations: [] });
    fs.watch(dir, { persistent: false }, (_event, changed) => {
      // The temp file lands in the same directory; only the real one matters.
      if (changed && changed !== name) return;
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('outline:changed');
      }
    });
  } catch {
    /* a missing watch degrades to manual refresh, it does not break the app */
  }
}

function registerOutlineStore() {
  ipcMain.handle('outline:read', () => readOutline());

  ipcMain.handle('outline:write', (_e, snapshot) => {
    if (!snapshot || !Array.isArray(snapshot.lines)) {
      return { ok: false, error: 'refused a snapshot with no lines' };
    }
    try {
      writeOutline(snapshot);
      return { ok: true, error: null, path: OUTLINE_FILE };
    } catch (cause) {
      return { ok: false, error: cause?.message ?? String(cause) };
    }
  });

  ipcMain.handle('outline:path', () => OUTLINE_FILE);
}

function registerAccountModels() {
  ipcMain.handle('account:models', async () => {
    const r = await runCli(CLI_MEMBERS.grok.bin, ['models'], 60_000);
    if (!r.ok) return { ok: false, models: [], error: r.error };
    const models = r.out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[a-z0-9][\w.\-]* - /i.test(l))
      .map((l) => {
        const [id, ...rest] = l.split(' - ');
        return { id: id.trim(), label: rest.join(' - ').trim() };
      });
    return { ok: true, models, error: null };
  });
}

function registerImageMember() {
  ipcMain.handle('image:status', async () => {
    const up = await imageBackendUp();
    return {
      id: 'draw-things',
      label: 'Draw Things',
      up,
      detail: up
        ? `local diffusion · ${IMAGE_BASE}`
        : 'API server off — enable Draw Things → Settings → Advanced → API Server (port 7860)',
    };
  });

  ipcMain.handle('image:generate', async (_e, options) => {
    const { prompt, steps, width, height } = options ?? {};
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return { ok: false, path: '', error: 'empty prompt' };
    }
    try {
      const r = await net.fetch(`${IMAGE_BASE}/sdapi/v1/txt2img`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          // Tuning that has worked well for this backend.
          steps: steps ?? 4,
          cfg_scale: 1.5,
          width: width ?? 512,
          height: height ?? 512,
        }),
      });
      if (!r.ok) return { ok: false, path: '', error: `backend returned ${r.status}` };

      const body = await r.json();
      const b64 = Array.isArray(body?.images) ? body.images[0] : null;
      if (!b64) return { ok: false, path: '', error: 'backend returned no image' };

      fs.mkdirSync(IMAGE_DIR, { recursive: true });
      const file = `${IMAGE_DIR}/nd-${Date.now()}.png`;
      fs.writeFileSync(file, Buffer.from(String(b64), 'base64'));
      return { ok: true, path: file, error: null };
    } catch (cause) {
      return { ok: false, path: '', error: cause?.message ?? String(cause) };
    }
  });
}

function registerWorkspaces() {
  ipcMain.handle('work:list', () =>
    Object.entries(WORKSPACES).map(([id, w]) => ({
      id,
      label: w.label,
      path: w.path,
      verify: w.verify.join(' '),
      exists: fs.existsSync(w.path),
    })),
  );

  ipcMain.handle('work:run', async (_e, options) => {
    const { memberId, workspaceId, prompt } = options ?? {};
    const workspace = WORKSPACES[workspaceId];
    const member = CLI_MEMBERS[memberId];
    const build = WORK_ARGS[memberId];

    if (!workspace) return { ok: false, out: '', error: `unknown workspace: ${String(workspaceId)}` };
    if (!member || !build) {
      return { ok: false, out: '', error: `${String(memberId)} cannot work in a repository` };
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return { ok: false, out: '', error: 'empty task' };
    }
    return runCli(member.bin, build(prompt), 600000, workspace.path);
  });

  /** What actually changed on disk — the claim's receipt. */
  ipcMain.handle('work:changes', async (_e, workspaceId) => {
    const workspace = WORKSPACES[workspaceId];
    if (!workspace) return { ok: false, out: '', error: 'unknown workspace' };
    const status = await runCli('/usr/bin/git', ['status', '--porcelain'], 30000, workspace.path);
    const stat = await runCli('/usr/bin/git', ['diff', '--stat'], 30000, workspace.path);
    return { ok: true, out: `${status.out}\n${stat.out}`.trim(), error: null };
  });

  /** The FIXED verification for this workspace. The member does not choose it. */
  ipcMain.handle('work:verify', async (_e, workspaceId) => {
    const workspace = WORKSPACES[workspaceId];
    if (!workspace) return { ok: false, out: '', error: 'unknown workspace' };
    const [bin, ...args] = workspace.verify;
    return runCli(bin, args, 600000, workspace.path);
  });
}

function registerPresenceMembers() {
  ipcMain.handle('presence:list', async () => {
    const out = [];
    for (const [id, m] of Object.entries(PRESENCE_MEMBERS)) {
      const running = await new Promise((resolve) => {
        execFile('/usr/bin/pgrep', ['-f', m.match], { timeout: 8_000 }, (err, stdout) => {
          resolve(!err && String(stdout).trim().length > 0);
        });
      });
      out.push({
        id,
        label: m.label,
        role: m.role,
        running,
        note: m.note,
      });
    }
    return out;
  });
}

function registerCliMembers() {
  ipcMain.handle('member:list', () =>
    Object.entries(CLI_MEMBERS).map(([id, m]) => ({ id, label: m.label, centsPerCall: m.centsPerCall })),
  );

  /** Reachability, reported per member. Absence and no-quota are DIFFERENT facts. */
  ipcMain.handle('member:status', async (_e, id) => {
    const member = CLI_MEMBERS[id];
    if (!member) return { id, state: 'unknown', detail: 'not a known member' };
    const r = await runCli(member.bin, member.probe, 20_000);
    if (!r.ok) return { id, state: 'blocked', detail: r.error };
    return { id, state: 'ready', detail: r.out.split('\n')[0].slice(0, 80) };
  });

  ipcMain.handle('member:ask', async (_e, options) => {
    const { id, prompt, readWorkspace } = options ?? {};
    const member = CLI_MEMBERS[id];
    if (!member) return { ok: false, out: '', error: `refused member: ${String(id)}` };
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return { ok: false, out: '', error: 'empty prompt' };
    }

    // READING the repository a question is about — and only reading it.
    //
    // Asked "In Pulse Board, what happens if I click Clear all?", the ensemble
    // answered "It deletes all cards without prompting." That is false: Clear
    // all is confirm-guarded and two acceptance criteria pin it. Nobody hedged,
    // because nobody knew they were guessing — members answer in an empty
    // directory, so they were recalling what apps usually do.
    //
    // The workspace here is chosen from the app's own allowlist, never a path
    // the renderer supplies, and the member is given READ tools only: no Edit,
    // no Write, no Bash. Editing still belongs to the work seam, which runs a
    // fixed verification afterwards. A member that can read can be wrong; a
    // member that can write can be wrong and leave.
    const workspace = readWorkspace ? WORKSPACES[readWorkspace] : null;
    if (readWorkspace && !workspace) {
      return { ok: false, out: '', error: `refused workspace: ${String(readWorkspace)}` };
    }

    // Never the working directory itself — a clean export of tracked files.
    const readDir = workspace ? trackedExport(workspace) : null;
    if (workspace && !readDir) {
      return {
        ok: false,
        out: '',
        error: `could not export ${workspace.label} for reading — refusing to hand over the working directory instead`,
      };
    }

    const args = readDir && member.readArgs ? member.readArgs(prompt) : member.ask(prompt);
    return runCli(member.bin, args, 180_000, readDir ?? undefined);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#0a0a0b',
    title: 'Node Driver',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
    // DevTools on request only: a detached inspector over the app on every
    // launch hid the window it was meant to help debug.
    if (process.env.NODE_DRIVER_DEVTOOLS) mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  registerModelBridge();
  registerCliMembers();
  registerPresenceMembers();
  registerWorkspaces();
  registerImageMember();
  registerAccountModels();
  registerOutlineStore();
  createWindow();
  watchOutline();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
