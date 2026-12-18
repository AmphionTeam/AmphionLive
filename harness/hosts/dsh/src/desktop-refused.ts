/**
 * A pet command the owner turned down (voice already on in another session, a picker while
 * voice is on). The bridge answers it with 409 and the reason, so the pet shows why instead of
 * taking it for a success. Its own module, so the controller need not load the bridge at startup.
 */
export class DesktopCommandRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesktopCommandRefused';
  }
}
