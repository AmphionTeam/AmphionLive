const MODES: readonly DelegationMode[] = ['new', 'steer', 'interrupt', 'control'];

/** The delegate tool of the cloud realtime frontends. FlexiSLM's server renders the one it trained on. */
  name: 'delegate',
    "Hand the user's request to the background coding agent. text is the LiveCode " +
    "delegation body: the user's own words, an 'interrupt:' correction, or exactly " +
    'one control word (cancel, approve, deny). Typed or pasted text is written as ' +
    '[paste #n], never copied. mode is new when no task is running, ' +
    "steer for a follow-up to the running task, interrupt for an 'interrupt:' " +
    'correction, and control for a control word.',
    required: ['text', 'mode'],
      text: {type: 'string', minLength: 1},
      mode: {type: 'string', enum: [...MODES]},
    if (!args || typeof args.text !== 'string' || !args.text.trim()) return undefined;
    if (!MODES.includes(args.mode as DelegationMode)) return undefined;
    return {text: args.text, mode: args.mode as DelegationMode};
