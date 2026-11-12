  readonly command = '$live';
      const path = await writeLiveCodeExport(this.adapter.sessionLogPath, exportDir());
    const result = await this.elicit(`LiveCode settings · ${hint}`, {

/** Where `export` writes: `LIVECODE_EXPORT_DIR`, or under LiveCode's Codex CLI dir. */
export function exportDir(): string {
  return process.env.LIVECODE_EXPORT_DIR ?? join(dataDir(), 'exports');
}
