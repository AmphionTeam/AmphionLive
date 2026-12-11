#!/usr/bin/env node
/**
 * The AmphionLive host process for Claude Code. The mod starts it once per
 * session; it announces its socket on stdout and from then on writes only
 * protocol lines there. Everything else goes to stderr, which the mod keeps in
 * Claude Code's debug log.
 */
import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {randomBytes} from 'node:crypto';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AmphionLiveHost, serve} from './server.js';

const PARENT_POLL_MS = 2000;

const writeOut = process.stdout.write.bind(process.stdout);
// Stray console output from a dependency must never corrupt the protocol.
console.log = console.error;
console.info = console.error;

async function main(): Promise<void> {
  const socket =
    amphionLiveEnv('AMPHIONLIVE_CLAUDE_SOCKET') ??
    join(tmpdir(), `amphionlive-claude-${process.pid}-${randomBytes(4).toString('hex')}.sock`);
  const host = new AmphionLiveHost(
    line => {
      writeOut(line);
    },
    {},
    {announceFirst: true}
  );
  const server = await serve(host, socket);
  host.announce(socket);

  let exiting = false;
  const exit = async () => {
    if (exiting) return;
    exiting = true;
    try {
      await host.shutdown();
    } catch {
      // Exiting anyway.
    }
    server.close();
    rmSync(socket, {force: true});
    // A signal ends the host; the open server and timers would keep it alive.
    // eslint-disable-next-line n/no-process-exit
    process.exit(0);
  };
  process.on('SIGTERM', () => void exit());
  process.on('SIGINT', () => void exit());
  // The mod closes our stdin at once, so a parent that died is seen by its pid.
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) void exit();
  }, PARENT_POLL_MS).unref();
  process.on('exit', () => rmSync(socket, {force: true}));
}

main().catch(error => {
  console.error(`amphionlive-claude-host: ${error instanceof Error ? error.stack : String(error)}`);
  // eslint-disable-next-line n/no-process-exit
  process.exit(1);
});
