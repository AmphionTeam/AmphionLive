/** The /live human command: voice session control with no model turn. */
import type {DshCommandDefinition} from './dsh-types.js';
import type {AmphionLiveController} from './controller.js';
import {decodeAmphionLiveNote, encodeAmphionLiveNote, LIVE_NOTE_COMMAND} from './notes.js';

export function liveCommand(controller: AmphionLiveController): DshCommandDefinition {
  return {
    name: 'live',
    description: 'Control AmphionLive voice, record sessions, or export model conversations',
    input: {
      hint: 'start | stop | toggle | model [preset] | config [field value] | mute | unmute | mode [pet|plain] | text [on|off] | record [on|off] | export [current|all|session-id] | ptt [on|off] | remember [on|off] | devices | voice | login | logout | surface [external|builtin]',
    },
    handler: async invocation => {
      const input = invocation.rawInput.trim();
      const action = input.toLowerCase().replace(/\s+/g, ' ') || 'toggle';
      try {
        const gesture =
          /^ptt (down|up|tap|cancel) ([a-zA-Z0-9-]{1,128}) ([a-zA-Z0-9-]{1,128}) (0|[1-9][0-9]*)$/.exec(
            input
          );
        if (gesture) {
          const generation = Number(gesture[4]);
          if (!Number.isSafeInteger(generation)) throw new Error('Invalid PTT generation.');
          return {
            kind: 'success',
            text: await controller.pushToTalk(
              invocation.agent,
              gesture[1] as 'down' | 'up' | 'tap' | 'cancel',
              gesture[2],
              gesture[3],
              generation
            ),
          };
        }
        const match = /^export(?:\s+(.*))?$/i.exec(input);
        if (match)
          return await controller.exportSession(
            invocation.agent,
            match[1]?.trim() ?? '',
            invocation.signal
          );
        const configMatch = /^config(?:\s+(.*))?$/i.exec(input);
        if (configMatch) {
          return {
            kind: 'success',
            text: await controller.configure(invocation.agent, configMatch[1]?.trim() ?? ''),
          };
        }
        const modelMatch = /^model(?:\s+(.*))?$/i.exec(input);
        if (modelMatch) {
          return {
            kind: 'success',
            text: await controller.selectModel(invocation.agent, modelMatch[1]?.trim() ?? ''),
          };
        }
        switch (action) {
          case 'surface external':
          case 'surface builtin':
            return {
              kind: 'success',
              text: controller.setExternalSurface(action === 'surface external'),
            };
          case 'start-owned':
            return {kind: 'success', text: await controller.startOwned(invocation.agent)};
          case 'stop-owned':
            return {kind: 'success', text: await controller.stopOwned(invocation.agent)};
          case 'start':
            return {kind: 'success', text: await controller.start(invocation.agent)};
          case 'stop':
            return {kind: 'success', text: await controller.stop()};
          case 'toggle':
            return {kind: 'success', text: await controller.toggle(invocation.agent)};
          case 'mode pet':
          case 'mode plain':
            return {
              kind: 'success',
              text: await controller.setMode(
                invocation.agent,
                action === 'mode pet' ? 'pet' : 'plain'
              ),
            };
          case 'mode':
            return {kind: 'success', text: await controller.reportMode(invocation.agent)};
          case 'text':
          case 'text on':
          case 'text off':
            return {
              kind: 'success',
              text: await controller.textSetting(
                invocation.agent,
                action === 'text' ? undefined : action === 'text on'
              ),
            };
          case 'record on':
          case 'record off':
            return {
              kind: 'success',
              text: await controller.setRecording(invocation.agent, action === 'record on'),
            };
          case 'record':
            return {kind: 'success', text: await controller.reportRecording(invocation.agent)};
          case 'ptt':
            return {kind: 'success', text: await controller.reportTalkMode(invocation.agent)};
          case 'ptt on':
          case 'ptt off':
            return {
              kind: 'success',
              text: await controller.setTalkMode(
                invocation.agent,
                action === 'ptt on' ? 'push' : 'open'
              ),
            };
          case 'mute':
          case 'unmute':
            return {
              kind: 'success',
              text: await controller.setMuted(invocation.agent, action === 'mute'),
            };
          case 'remember':
            return {kind: 'success', text: await controller.reportRemember(invocation.agent)};
          case 'remember on':
          case 'remember off':
            return {
              kind: 'success',
              text: await controller.setRemember(invocation.agent, action === 'remember on'),
            };
          case 'devices':
            return {kind: 'success', text: await controller.selectDevices(invocation.agent)};
          case 'voice':
            return {kind: 'success', text: await controller.selectVoice(invocation.agent)};
          case 'login':
            return {kind: 'success', text: await controller.login(invocation.agent)};
          case 'logout':
            return {kind: 'success', text: await controller.logout(invocation.agent)};
          default:
            return {
              kind: 'error',
              text: `Unknown /live action "${action}". Use start, stop, toggle, model [preset], config [field value], mute, unmute, mode [pet|plain], text [on|off], record [on|off], export [current|all|session-id], ptt [on|off], remember [on|off], devices, voice, login, logout, or surface [external|builtin].`,
            };
        }
      } catch (error) {
        return {
          kind: 'error',
          text: `AmphionLive failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };
}

/**
 * The internal publish command. AmphionLive runs it programmatically to place
 * voice rows and state into the session log as command results; the client
 * renders them through the commandview slot. `recordInput: false` keeps the
 * note out of `command/run` args — the result text is the single copy.
 */
export function liveNoteCommand(): DshCommandDefinition {
  return {
    name: LIVE_NOTE_COMMAND,
    description: 'AmphionLive voice rows (published automatically by /live)',
    recordInput: false,
    handler: invocation => {
      const note = decodeAmphionLiveNote(invocation.rawInput);
      if (!note) {
        return {kind: 'error', text: '/live-note carries a AmphionLive note payload'};
      }
      return {kind: 'success', text: encodeAmphionLiveNote(note)};
    },
  };
}
