const {readFileSync, writeFileSync, mkdirSync, renameSync} = require('node:fs');
const {dirname, join, resolve} = require('node:path');

/**
 * Where the pet keeps its position: the folder the host passes (under its DSH_HOME), else
 * `~/.dsh/amphionlive-desktop`. The files of earlier versions, which always used `~/.dsh`, are
 * only read, while the new file does not exist yet; they are never moved or removed.
 */
function positionFiles(dataDir, home) {
  const defaultDir = join(home, '.dsh', 'amphionlive-desktop');
  const dir = dataDir ? resolve(dataDir) : defaultDir;
  const file = join(dir, 'position.json');
  const fallbacks = [join(defaultDir, 'position.json'), join(home, '.dsh', 'livecode-desktop', 'position.json')]
    .filter(path => path !== file);
  return {dir, file, fallbacks};
}

/** Clamp the complete pet window to the nearest available monitor work area. */
function visiblePosition(position, size, areas) {
  if (!areas.length) throw new Error('No display work area available');
  const candidates = areas.map(area => {
    const x = Math.round(Math.max(area.x, Math.min(position[0], area.x + Math.max(0, area.width - size[0]))));
    const y = Math.round(Math.max(area.y, Math.min(position[1], area.y + Math.max(0, area.height - size[1]))));
    return {position: [x, y], distance: Math.hypot(x - position[0], y - position[1])};
  });
  candidates.sort((a, b) => a.distance - b.distance);
  return candidates[0].position;
}
function loadPosition(path) {
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const position = JSON.parse(text);
  if (!Array.isArray(position) || position.length !== 2 || !position.every(Number.isInteger))
    throw new Error('Invalid saved AmphionLive pet position');
  return position;
}
function savePosition(path, position) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path + '.tmp', JSON.stringify(position), {mode: 0o600});
  renameSync(path + '.tmp', path);
}
module.exports = {visiblePosition, loadPosition, savePosition, positionFiles};
