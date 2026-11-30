import {describe, expect, it} from 'vitest';
import {callRoute, callsListPath} from '../harness/hosts/web/my-calls.js';

describe('personal call history', () => {
  it('queries the account endpoint with server-side filters and its opaque cursor', () => {
    const url = new URL(callsListPath({range: '24h', mode: 'delegation', flag: 'any'},
      'next+/= id', 172800000), 'http://localhost');
    expect(url.pathname).toBe('/auth/calls');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      since: '86400', mode: 'delegation', flag: 'any', limit: '50', cursor: 'next+/= id',
    });
    expect(callsListPath({range: 'all', mode: '', flag: ''})).toBe('/auth/calls?limit=50');
  });

  it('accepts call-list and encoded detail links alongside other app hashes', () => {
    expect(callRoute('#/calls')).toBe('');
    expect(callRoute('#/calls/example%20id')).toBe('example id');
    expect(callRoute('#/calls/%E0%A4')).toBeNull();
    expect(callRoute('#control=not-a-call')).toBeNull();
    expect(callRoute('#/admin/calls')).toBeNull();
  });
});
