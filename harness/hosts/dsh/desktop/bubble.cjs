/** Only frontend assistant captions may become the pet's speech. */
class PetSpeech {
  session;
  text = '';
  caption = null;
  until = 0;
  update(view, now) {
    const session = `${view?.selectedSessionId}:${view?.voiceSessionId}`;
    if (session !== this.session || view?.lifecycle !== 'on') {
      this.session = session;
      this.text = '';
      this.caption = null;
      this.until = 0;
    }
    if (view?.lifecycle !== 'on') return '';
    const caption = view.caption?.role === 'assistant' ? view.caption.text.trim() : null;
    if (caption && caption !== this.caption) {
      this.text = caption;
      this.until = now + 12000;
    }
    this.caption = caption;
    if (this.text && view.status?.state === 'speaking') this.until = now + 12000;
    if (now >= this.until) return '';
    // One paragraph: the bubble clamps lines from the top, so line breaks would cut off the newest words.
    const chars = Array.from(this.text.replace(/\s+/g, ' '));
    return chars.length > 90 ? `…${chars.slice(-90).join('')}` : this.text;
  }
}
/** Prefer above the pet; use below near the top edge, without leaving its monitor. */
function bubbleBounds(pet, area) {
  const width = Math.min(320, area.width);
  const height = Math.min(180, area.height);
  const x = Math.round(Math.max(area.x, Math.min(pet.x + pet.width / 2 - width / 2, area.x + area.width - width)));
  const above = pet.y + 100 - height;
  const below = above < area.y;
  const y = Math.round(Math.max(area.y, Math.min(below ? pet.y + pet.height - 70 : above, area.y + area.height - height)));
  return {x, y, width, height, below, tail: Math.max(24, Math.min(width - 24, pet.x + pet.width / 2 - x))};
}
module.exports = {PetSpeech, bubbleBounds};
