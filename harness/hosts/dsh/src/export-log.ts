    for (const cleanup of this.cleanups.splice(0)) cleanup();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
