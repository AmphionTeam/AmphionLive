          Array.isArray(item.initialItems) &&
          (item.savedMemories === undefined ||
            (Array.isArray(item.savedMemories) &&
              item.savedMemories.every(memory => typeof memory === 'string')))
      if (item.kind === 'memory') {
        return (item.op === 'add' || item.op === 'remove') && typeof item.text === 'string'
