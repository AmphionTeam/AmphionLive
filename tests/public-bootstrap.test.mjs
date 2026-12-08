import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensurePublicVisitor} from '../harness/hosts/public-web/public-bootstrap.js';
test('cached-shell identity bootstrap is regional, retryable, and coalesces requests',async()=>{
 let calls=0;const fetchImpl=async(_url,init)=>{calls++;assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin');assert.equal(init.cache,'no-store');return {ok:calls>1}};
 await ensurePublicVisitor({hostname:'live.fourhz.cn',fetchImpl});assert.equal(calls,0);
 await assert.rejects(ensurePublicVisitor({hostname:'live.fourhz.ai',fetchImpl}));
 await Promise.all([ensurePublicVisitor({hostname:'live.fourhz.ai',fetchImpl}),ensurePublicVisitor({hostname:'live.fourhz.ai',fetchImpl})]);assert.equal(calls,2);
});
