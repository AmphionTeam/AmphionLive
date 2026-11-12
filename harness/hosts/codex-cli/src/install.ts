// The published package is the plugin itself; a checkout keeps it in plugin/.
const plugin = existsSync(join(root, '.codex-plugin', 'plugin.json')) ? root : join(root, 'plugin');
