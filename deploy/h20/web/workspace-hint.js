export function workspaceHint(name) {
  return 'The selected project is /workspace/amphion-demo-workspaces/' + name
    + '. Start every delegated task with that full folder path. Read and edit files there. To show a page, write '
    + 'a JSON object with page (relative URL) and seq (current timestamp) to .navigate.json in that project.';
}
