/** Styles for the DSH composer voice entry. */
const CSS = `
.livecode-mic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.livecode-mic:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.livecode-mic:disabled { opacity: 0.5; cursor: default; }
.livecode-mic-on { color: var(--dsw-alias-state-success-primary); }
.livecode-mic-push { color: var(--dsw-alias-state-warn-primary); }
.livecode-mic-error { color: var(--dsw-alias-state-error-primary); }
.livecode-mic-elsewhere { color: var(--dsw-alias-link); }
.livecode-mic-busy { color: var(--dsw-alias-label-secondary); }
.livecode-mic:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
`;

/** Installs the stylesheet once per document; the returned disposer removes it. */
export function installVoiceStyles(doc: Pick<Document, 'head' | 'createElement'>): () => void {
  const element = doc.createElement('style');
  element.setAttribute('data-amphionlive-voice', 'true');
  element.textContent = CSS;
  doc.head.appendChild(element);
  return () => element.remove();
}
