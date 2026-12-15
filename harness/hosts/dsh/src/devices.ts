/** Pickers routed through dsh's user-questions seam. */
import {AMPHIONLIVE_VOICES, type AudioDevice, type DeviceSelection} from '@amphionlive/core';
import type {DshAgent, DshUserQuestions} from './dsh-types.js';

/**
 * Asks the user to pick a microphone and speaker through the host's question
 * surface (the web client renders the option list). Returns undefined when no
 * question service exists or the user declined.
 */
export async function selectDevices(
  userQuestions: DshUserQuestions | undefined,
  agent: DshAgent,
  inputs: readonly AudioDevice[],
  outputs: readonly AudioDevice[]
): Promise<DeviceSelection | undefined> {
  if (!userQuestions) return undefined;
  const inputDeviceId = await selectOne(userQuestions, agent, 'input', 'Select microphone', inputs);
  if (inputDeviceId === null) return undefined;
  const outputDeviceId = await selectOne(userQuestions, agent, 'output', 'Select speaker', outputs);
  if (outputDeviceId === null) return undefined;
  return {
    ...(inputDeviceId ? {inputDeviceId} : {}),
    ...(outputDeviceId ? {outputDeviceId} : {}),
  };
}

/**
 * Asks the user to pick a voice timbre for the next session through the host's
 * question surface. Returns the voice name, undefined when no question service
 * exists, or null when the user declined or the answer was not a known voice.
 */
export async function selectVoice(
  userQuestions: DshUserQuestions | undefined,
  agent: DshAgent,
  voices: readonly string[] = AMPHIONLIVE_VOICES,
  currentVoice?: string
): Promise<string | undefined | null> {
  if (!userQuestions) return undefined;
  const labelFor = (voice: string) =>
    currentVoice && voice.toLowerCase() === currentVoice.toLowerCase()
      ? `${voice} (current)`
      : voice;
  const answer = await userQuestions.ask({
    agent,
    questions: [
      {
        id: 'voice',
        question: 'Select voice',
        options: voices.map(voice => ({label: labelFor(voice)})),
      },
    ],
  });
  const selected = answer.answers.find(item => item.id === 'voice')?.selected[0];
  if (selected === undefined) return null;
  const matched = voices.find(voice => voice === selected || labelFor(voice) === selected);
  return matched ?? null;
}

/** Returns the picked device id, undefined for "system default", or null on decline. */
async function selectOne(
  userQuestions: DshUserQuestions,
  agent: DshAgent,
  id: string,
  question: string,
  devices: readonly AudioDevice[]
): Promise<string | undefined | null> {
  const labels = deviceLabels(devices);
  const options = [{label: 'System default'}, ...labels.map(label => ({label}))];
  const answer = await userQuestions.ask({
    agent,
    questions: [{id, question, options}],
  });
  const label = answer.answers.find(item => item.id === id)?.selected[0];
  if (typeof label !== 'string') return null;
  const index = labels.indexOf(label);
  return index >= 0 ? devices[index].id : undefined;
}

/** Device names, numbered where two devices share one, so each option picks its own device. */
export function deviceLabels(devices: readonly AudioDevice[]): string[] {
  const seen = new Map<string, number>();
  return devices.map(device => {
    const count = (seen.get(device.name) ?? 0) + 1;
    seen.set(device.name, count);
    return count === 1 ? device.name : `${device.name} (${count})`;
  });
}
