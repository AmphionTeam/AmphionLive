/** DSH renders an empty editor's hint as a sibling and keeps its native copy in data-placeholder. */
export function showComposerPlaceholder(
  button: HTMLButtonElement,
  text: string
): (() => void) | undefined {
  const editor = button
    .closest('[data-composer-card]')
    ?.querySelector<HTMLElement>('[data-composer-input]');
  if (!editor?.parentElement || !editor.hasAttribute('data-placeholder')) return;
  const parent = editor.parentElement;
  const placeholder = () =>
    parent.querySelector<HTMLElement>(':scope > [data-composer-placeholder]');

  const show = () => {
    const hint = placeholder();
    if (hint && hint.textContent !== text) hint.textContent = text;
    if (editor.getAttribute('aria-label') !== text) editor.setAttribute('aria-label', text);
  };
  show();
  const observer = new MutationObserver(show);
  // DSH remounts the hint after the user clears a draft and changes its copy with the locale.
  observer.observe(parent, {childList: true});
  observer.observe(editor, {attributes: true, attributeFilter: ['data-placeholder']});

  return () => {
    observer.disconnect();
    const nativeText = editor.getAttribute('data-placeholder') ?? '';
    const hint = placeholder();
    if (hint?.textContent === text) hint.textContent = nativeText;
    if (editor.getAttribute('aria-label') === text) editor.setAttribute('aria-label', nativeText);
  };
}
