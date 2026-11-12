    const executable = await electronRuntime(root);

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
async function electronRuntime(root: string): Promise<string> {
  const ready = installedRuntime(root);
  if (ready) return ready;
  const installer = join(root, 'install.js');
  const code = await new Promise<number | null>(resolve => {
    const child = spawn(process.execPath, [installer], {cwd: root, stdio: 'ignore'});
    child.once('error', () => resolve(null));
    child.once('exit', resolve);
  });
  const installed = installedRuntime(root);
  if (installed) return installed;
  throw new Error(
    `Electron runtime missing and its download failed (${code ?? 'not started'}); run: node ${installer}`
  );
}
