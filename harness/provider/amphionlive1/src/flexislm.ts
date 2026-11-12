import {DELEGATE_KINDS, MEMORY_OPS, type DelegateKind, type MemoryOp} from './flexislm-contract.js';
import {FlexiSlmRuntime, INPUT_SAMPLE_RATE} from './flexislm-runtime.js';
import type {
  FrontendMetadata,
  FrontendSetup,
  RealtimeApiOptions,
  RealtimeFrontend,
 * Delegation: the trained delegation prompt, tools, saved memories and event wording.
    summary: 'FlexiSLM duplex (80 ms frames) that hands coding work to the agent',
 * speech patch by patch with the reply's text, yields and tool calls. In delegation mode
 * {@link FlexiSlmRuntime} words notices in the trained event format and decides when they may go.
  private readonly runtime: FlexiSlmRuntime;
  private lastMemoryCall: {key: string; at: number} | undefined;
    this.runtime = new FlexiSlmRuntime({log: this.log});
      // Repeated on the next frames like a delegation: a second remove would report a miss.
      const now = Date.now();
      const key = `${args.op} ${text.toLowerCase()}`;
      if (this.lastMemoryCall?.key === key && now - this.lastMemoryCall.at < REPEAT_DELEGATION_MS) {
        this.log(`frame ${frame.frame}: dropped a repeated memory ${args.op} of "${text}"`);
        return;
      }
      this.lastMemoryCall = {key, at: now};
