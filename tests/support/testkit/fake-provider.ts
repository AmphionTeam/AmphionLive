import type {
  AudioEngine,
  Channel,
  Delivery,
  Disposable,
  DelegationMode,
  FrontendNotice,
  FrontendProtocol,
  RealtimeEvent,
  RealtimeProvider,
  SessionOptions,
} from '@amphionlive/core';
import {deliverCloudNotice} from '@amphionlive/core/cloud-notices';

/**
 * Stands in for a realtime voice model; tests emit what the model would say or
 * delegate. It words notices as a cloud model is told them, and also keeps the
 * notices themselves.
 */
export class FakeProvider implements RealtimeProvider {
  public protocol: FrontendProtocol | undefined;
  public session: SessionOptions | null = null;
  public notices: FrontendNotice[] = [];
  public audio: AudioEngine | null = null;
  public delegationContexts: Array<{delegationId: string; channel: Channel; text: string}> = [];
  public sessionContexts: Array<{channel: Channel; text: string}> = [];
  public inputPaused: boolean[] = [];
  public closed = false;
  public connectError: Error | undefined;
  private listeners: Array<(event: RealtimeEvent) => void> = [];

  async connect(session: SessionOptions, audio: AudioEngine): Promise<void> {
    if (this.connectError) throw this.connectError;
    this.session = session;
    this.audio = audio;
    this.emit({type: 'session.started'});
  }

  onEvent(listener: (event: RealtimeEvent) => void): Disposable {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter(candidate => candidate !== listener);
      },
    };
  }

  deliver(notice: FrontendNotice): Delivery {
    this.notices.push(notice);
    return deliverCloudNotice(notice, this);
  }

  appendDelegationContext(delegationId: string, channel: Channel, text: string): void {
    this.delegationContexts.push({delegationId, channel, text});
  }

  appendSessionContext(channel: Channel, text: string): void {
    this.sessionContexts.push({channel, text});
  }

  setInputPaused(paused: boolean): void {
    this.inputPaused.push(paused);
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  delegate(delegationId: string, text: string, mode?: DelegationMode): void {
    this.emit({
      type: 'delegation.created',
      delegationId,
      text,
      ...(mode ? {mode} : {}),
    });
  }
}
