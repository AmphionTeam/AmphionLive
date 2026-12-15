/** Styles for the DSH composer voice entry. */
const CSS = `
.amphionlive-mic {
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
.amphionlive-mic:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.amphionlive-mic:disabled { opacity: 0.5; cursor: default; }
.amphionlive-mic-on { color: var(--dsw-alias-state-success-primary); }
.amphionlive-mic-push { color: var(--dsw-alias-state-warn-primary); }
.amphionlive-mic-error { color: var(--dsw-alias-state-error-primary); }
.amphionlive-mic-elsewhere { color: var(--dsw-alias-link); }
.amphionlive-mic-busy { color: var(--dsw-alias-label-secondary); }
.amphionlive-mic:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }

.amphionlive-settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0 24px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary, inherit);
}
.amphionlive-settings-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.amphionlive-settings-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
}
.amphionlive-settings-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-tertiary, #888);
}
.amphionlive-settings-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, rgba(128, 128, 128, 0.2));
  border-radius: var(--dsw-radius-xl, 12px);
  background: var(--dsw-alias-settings-card-fill, rgba(128, 128, 128, 0.05));
}
.amphionlive-settings-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.amphionlive-preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}
.amphionlive-preset-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  text-align: left;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.amphionlive-preset-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}
.amphionlive-preset-btn[data-selected='true'] {
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
  background: var(--dsw-alias-interactive-bg-hover, rgba(77, 107, 254, 0.08));
}
.amphionlive-preset-name {
  font-weight: 600;
  font-size: 13px;
}
.amphionlive-preset-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #888);
}
.amphionlive-field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}
.amphionlive-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.amphionlive-field-full {
  grid-column: 1 / -1;
}
.amphionlive-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, inherit);
}
.amphionlive-input,
.amphionlive-select {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-bg-base, transparent);
  color: inherit;
  font: inherit;
}
.amphionlive-input:focus,
.amphionlive-select:focus {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: -1px;
}
.amphionlive-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.amphionlive-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.amphionlive-btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
.amphionlive-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}
.amphionlive-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.amphionlive-btn-primary {
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
  background: var(--dsw-alias-brand-primary, #4d6bfe);
  color: #fff;
}
.amphionlive-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
}
.amphionlive-banner {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
}
.amphionlive-banner-ok {
  border-color: var(--dsw-alias-state-success-primary, #22c55e);
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.amphionlive-banner-warn {
  border-color: var(--dsw-alias-state-warn-primary, #f59e0b);
  color: var(--dsw-alias-state-warn-primary, #d97706);
}
.amphionlive-banner-error {
  border-color: var(--dsw-alias-state-error-primary, #ef4444);
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.amphionlive-muted {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #888);
}
.amphionlive-link {
  color: var(--dsw-alias-link, #4d6bfe);
  text-decoration: none;
  font-size: 12px;
}
.amphionlive-link:hover {
  text-decoration: underline;
}
`;

/** Installs the stylesheet once per document; the returned disposer removes it. */
export function installVoiceStyles(doc: Pick<Document, 'head' | 'createElement'>): () => void {
  const element = doc.createElement('style');
  element.setAttribute('data-amphionlive-voice', 'true');
  element.textContent = CSS;
  doc.head.appendChild(element);
  return () => element.remove();
}
