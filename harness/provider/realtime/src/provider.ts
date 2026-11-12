  DelegationMode,
  Delivery,
  FrontendNotice,
  private readonly calls = new Map<string, DelegationMode>();
  /** Words a notice the way cloud realtime models are told things. */
  deliver(notice: FrontendNotice): Delivery {
    return deliverCloudNotice(notice, this);
  }

  appendDelegationContext(delegationId: string, channel: Channel, text: string): void {
            'Invalid delegation. Supply JSON with text and mode: new, steer, interrupt, or control.',
      this.emit(fatal ? {type: 'closed', reason: message} : {type: 'error', message});
