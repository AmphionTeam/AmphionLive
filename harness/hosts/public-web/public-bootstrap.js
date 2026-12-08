// Cacheable public HTML never carries a visitor identity. Obtain it separately before any app requests.
let pending;
export function ensurePublicVisitor({hostname = location.hostname, fetchImpl = fetch} = {}) {
  if (hostname !== 'live.fourhz.ai') return Promise.resolve();
  if (!pending) pending = fetchImpl('/user/bootstrap', {method: 'POST', credentials: 'same-origin',
    cache: 'no-store', signal: AbortSignal.timeout(15000)}).then(response => {
      if (!response.ok) throw new Error('Could not connect. Please reload and try again.');
    }).catch(error => {pending = undefined; throw error;});
  return pending;
}
