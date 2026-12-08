import {describe, expect, it} from 'vitest';
// @ts-expect-error browser JavaScript module
import {createSpeakingIndicator} from '../harness/hosts/public-web/speaking-indicator.js';
describe('spoken-status pause buffer', () => {
  it('holds short breaths, renews on speech and settles after sustained silence', () => {
    let now=0;
    const state=createSpeakingIndicator({now:()=>now});
    expect(state.active()).toBe(false);
    state.observe({playing:true,rms:.03}); expect(state.active()).toBe(true);
    now=500;state.observe({playing:true,rms:0});expect(state.active()).toBe(true);
    now=600;state.observe({playing:true,rms:.02});
    now=1000;state.observe({playing:false,rms:0});expect(state.active()).toBe(true);
    now=1400;expect(state.active()).toBe(false);
  });
  it('clears immediately on interruption and ignores low-level silence', () => {
    const state=createSpeakingIndicator({now:()=>10});
    state.observe({playing:true,rms:.03});state.interrupt();expect(state.active()).toBe(false);
    state.observe({playing:true,rms:.001});expect(state.active()).toBe(false);
  });
});
