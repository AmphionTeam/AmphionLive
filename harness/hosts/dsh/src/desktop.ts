import {spawn, type ChildProcess} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFileSync, existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {uiLanguage} from '@amphionlive/provider-realtime/config';
import {DesktopVoiceBridge, type DesktopVoiceOwner} from './desktop-bridge.js';
import {desktopDataDir} from './dsh-home.js';

/** Owns the separate Electron surface and tears it down with the host plugin. */
export class DesktopVoicePet {
  private readonly bridge: DesktopVoiceBridge;
  private child: ChildProcess | undefined;
  private closing: Promise<void> | undefined;
  /** Ends a first-start runtime download when the plugin unloads. */
  private readonly abort = new AbortController();

  constructor(
    owner: DesktopVoiceOwner,
    private readonly onExit: () => void = () => {}
  ) {
    this.bridge = new DesktopVoiceBridge(owner);
  }

  async start(): Promise<void> {
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve('electron/package.json'));
    // Never let require('electron') synchronously download a runtime in the host event loop.
    const executable = await electronRuntime(root, this.abort.signal);
    if (this.abort.signal.aborted) throw new Error('Desktop pet start cancelled');
    const address = await this.bridge.listen();
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(
      executable,
      [fileURLToPath(new URL('../desktop/main.cjs', import.meta.url))],
      {
        env: {
          ...env,
          AMPHIONLIVE_DESKTOP_ORIGIN: address.origin,
          AMPHIONLIVE_DESKTOP_TOKEN: address.token,
          // The pet shows the interface language every host resolves, fixed for this helper's life.
          AMPHIONLIVE_LANGUAGE: uiLanguage(),
          // Under this DSH's home, so two apps on DSH (each its own DSH_HOME) keep separate pets.
          AMPHIONLIVE_DESKTOP_DATA_DIR: desktopDataDir(),
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      }
    );
    this.child = child;
    child.once('exit', () => {
      this.onExit();
      void this.dispose();
    });
    await new Promise<void>((resolve, reject) => {
      const lines = createInterface({input: child.stdout!});
      const finish = (error?: Error) => {
        clearTimeout(timeout);
        lines.close();
        child.removeListener('error', failed);
        child.removeListener('exit', exited);
        if (error) reject(error);
        else resolve();
      };
      const failed = (error: Error) => finish(error);
      const exited = () => finish(new Error('Desktop pet exited before becoming ready'));
      const timeout = setTimeout(() => finish(new Error('Desktop pet readiness timed out')), 15000);
      lines.on('line', line => {
        if (line === 'amphionlive-desktop-ready') finish();
      });
      child.once('error', failed);
      child.once('exit', exited);
    });
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.abort.abort();
    this.closing = this.close();
    return this.closing;
  }

  private async close(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill();
      });
    }
    await this.bridge.dispose();
  }
}

/** A stalled download gives up instead of holding the pet back forever. */
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** The Electron executable, when its runtime has been downloaded. */
function installedRuntime(root: string): string | undefined {
  const pathFile = join(root, 'path.txt');
  if (!existsSync(pathFile)) return undefined;
  const executable = join(root, 'dist', readFileSync(pathFile, 'utf8').trim());
  return existsSync(executable) ? executable : undefined;
}

/**
 * Electron no longer downloads its runtime when it is installed, and package managers
 * skip install scripts by default; so the first start downloads it, in a child process.
 */
async function electronRuntime(root: string, signal: AbortSignal): Promise<string> {
  const ready = installedRuntime(root);
  if (ready) return ready;
  const installer = join(root, 'install.js');
  const code = await new Promise<number | null>(resolve => {
    const child = spawn(process.execPath, [installer], {
      cwd: root,
      stdio: 'ignore',
      signal,
      timeout: INSTALL_TIMEOUT_MS,
    });
    child.once('error', () => resolve(null));
    child.once('exit', resolve);
  });
  const installed = installedRuntime(root);
  if (installed) return installed;
  throw new Error(
    `Electron runtime missing and its download failed (${code ?? 'not started'}); run: node ${installer}`
  );
}
