  AudioEngine,
  CodexCredential,
  DeviceSelection,
  HarnessAdapter,
  OrchestratorOptions,
  RealtimeProvider,
  createAudioEngine?: () => AudioEngine;
  createProvider?: (credential: CodexCredential) => RealtimeProvider;
  /** Frontend settings that win over the LiveCode configuration file. */
  realtime?: Partial<RealtimeApiOptions>;
  /** The LiveCode configuration file; defaults to LIVECODE_CONFIG, ./.livecode.json, then ~/.config/livecode/config.json. */
  configPath?: string;
  createSession?: (
    harness: HarnessAdapter,
    provider: RealtimeProvider,
    audio: AudioEngine,
    options: OrchestratorOptions
  ) => LiveSession;
  private readonly lockToken = Symbol('livecode-microphone-owner');
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;
  private deviceSelection: DeviceSelection | undefined;
    if (this.session || this.startPromise || this.stopPromise) {
      await this.stop();
    this.recordingEnabled = enabled;
    const running = this.session || this.startPromise;
      enabled
        ? `LiveCode recording is on${running ? ' from the next session' : ''}. Every /live session is recorded as a dataset.`
      if (this.startPromise) await this.startPromise.catch(() => undefined);
      const session = this.session;
      if (!session) {
        this.releaseMicrophone();
    if (this.session || this.startPromise || this.stopPromise) {
    let audio: AudioEngine | undefined;
    try {
      audio = await this.createAudioEngine();
      const [inputs, outputs] = await Promise.all([
        audio.listDevices('input'),
        audio.listDevices('output'),
      ]);
    // The started session, until the start is complete; a later failure must stop it.
    let live: LiveSession | undefined;
      // Loaded on the first start, so registering the plugin stays cheap. The lab
      // registers its full-duplex frontends with the registry selectFrontend reads.
      const [{startLiveSession, memoriesBeside}, {selectFrontend, userConfigPath}] =
        await Promise.all([
        ]);
      const talkMode = this.talkMode;
      const started = await startLiveSession({
        harness: adapter,
        owner: this.lockToken,
        createAudioEngine: () => this.createAudioEngine(),
        createFrontend: () =>
          selectFrontend({
            realtime: this.dependencies.realtime,
            configPath: this.dependencies.configPath,
            createFrontendProvider: this.dependencies.createFrontendProvider,
            codex: async () => this.createProvider(await adapter.getCodexCredential()),
          }),
        deviceSelection: this.deviceSelection,
        observe: (audio, provider) => {
          const logged = withVoiceLog(provider, item =>
          if (!record) return {provider: logged};
          this.recorder = new DshLiveRecorder(
            this.ctx,
            agent,
            adapter,
            this.dependencies.recordDir
          );
          this.recorder.attach(audio, logged);
          return {provider: logged, recordDir: this.recorder.rawDir};
        },
        abandon: () => {
          this.recorder?.discard();
          this.recorder = undefined;
        },
        options: {
          talkMode,
          memory: memoriesBeside(this.dependencies.configPath ?? userConfigPath()),
        },
        checkpoint: checkStart,
        isCancellation: error => error instanceof StartCancelled,
        created: session => {
          this.recorder?.observe(session);
        },
        onEnded: session => this.handleSessionEnded(session),
        ...(this.dependencies.createSession
          ? {createSession: this.dependencies.createSession}
          : {}),
      });
      if (started.deviceSelection) this.deviceSelection = started.deviceSelection;
      const session = started.session;
      live = session;
      // The talk mode may have changed while the session started.
      if (talkMode !== this.talkMode) await session.setTalkMode?.(this.talkMode);
      // startLiveSession undoes its own failures; one after it returned is undone here.
      if (live) {
        this.recorder?.discard();
        this.recorder = undefined;
        await live.stop().catch(() => undefined);
      }
      throw error;
    }
  }

  /** The session stopped itself and left its reason in the status bar. */
  private handleSessionEnded(session: LiveSession | undefined): void {
    this.session = undefined;
    this.releaseMicrophone();
  private createAudioEngine(): Promise<AudioEngine> {
    return createAudioEngine(this.dependencies);
  private createProvider(credential: CodexCredential): Promise<RealtimeProvider> {
    return createCodexProvider(this.dependencies, credential);
    microphoneLock.release(this.lockToken);
