import type {
  AudioDevice,
  AudioEngine,
  AudioLevels,
  AudioTransportEvent,
  AudioTransportMode,
  DeviceSelection,
  Disposable,
} from '@amphionlive/core';

export class FakeAudioEngine implements AudioEngine {
  public devices: Record<'input' | 'output', AudioDevice[]> = {
    input: [{id: 'input-1', name: 'Fake Microphone'}],
    output: [{id: 'output-1', name: 'Fake Speaker'}],
  };
  public offerSdp = 'fake-offer-sdp';
  public answerSdp: string | null = null;
  public openedDevices: DeviceSelection | undefined;
  public openDevicesCalls = 0;
  public transportModes: AudioTransportMode[] = [];
  public openDevicesError: Error | undefined;
  public levels: AudioLevels = {microphonePeak: 0.5, speakerPeak: 0.3};
  public levelsError: Error | undefined;
  public sentData: unknown[] = [];
  public speakerSuppressed: boolean[] = [];
  public microphoneMuted: boolean[] = [];
  public closed = false;
  private listeners: Array<(event: AudioTransportEvent) => void> = [];

  async listDevices(kind: 'input' | 'output'): Promise<AudioDevice[]> {
    return this.devices[kind];
  }

  async createOffer(): Promise<string> {
    return this.offerSdp;
  }

  async applyAnswer(sdp: string): Promise<void> {
    this.answerSdp = sdp;
  }

  onTransportEvent(listener: (event: AudioTransportEvent) => void): Disposable {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter(candidate => candidate !== listener);
      },
    };
  }

  emitTransport(event: AudioTransportEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  sendData(message: unknown): void {
    this.sentData.push(message);
  }

  setTransportMode(mode: AudioTransportMode): void {
    this.transportModes.push(mode);
  }

  async openDevices(selection?: DeviceSelection): Promise<void> {
    this.openDevicesCalls += 1;
    if (this.openDevicesError) throw this.openDevicesError;
    this.openedDevices = selection;
  }

  async inspectLevels(): Promise<AudioLevels> {
    if (this.levelsError) throw this.levelsError;
    return this.levels;
  }

  async setSpeakerSuppressed(suppressed: boolean): Promise<void> {
    this.speakerSuppressed.push(suppressed);
  }

  async setMicrophoneMuted(muted: boolean): Promise<void> {
    this.microphoneMuted.push(muted);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
