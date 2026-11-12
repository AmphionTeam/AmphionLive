    this.pttKey = pttKeyFromEnv(process.env.LIVECODE_PTT_KEY);

/**
 * The talk key: a function key F1–F12, in any case ("f9" as Pi writes it). Anything
 * else keeps F8 with a warning, so a key meant for another host never unloads LiveCode.
 */
export function pttKeyFromEnv(value: string | undefined): string {
  if (value === undefined) return 'F8';
  const key = value.trim().toUpperCase();
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return key;
  console.warn(
    `[livecode] LIVECODE_PTT_KEY=${JSON.stringify(value)} is not a function key F1–F12; using F8.`
  );
  return 'F8';
}
