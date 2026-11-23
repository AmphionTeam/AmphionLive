import {createRequestCache,waitForRequest} from './request-cache.js';
const navigationCache=createRequestCache();
export const invalidatePortalReads=()=>navigationCache.clear();
// Portal account APIs and the existing Playground
// proxies use portalBase. Public realtime WebSockets connect to apihubBase.
// The site-relative /api prefix is Portal, not a universal APIHub gateway.
const config = globalThis.FOURHZ_CONFIG || {};
export const portalBase = (config.portalBase || '/api').replace(/\/$/, '');
export const apihubBase = (config.apihubBase || 'https://api.fourhz.ai').replace(/\/$/, '');
const tokenKey = 'fourhz.portal.token';
const loginSeenKey = 'fourhz.portal.login-seen';
let cookieAuthenticated=false;
let guestAdmitted=false;
function rememberLogin(){try{globalThis.localStorage?.setItem(loginSeenKey,'1');}catch{}}
export function hasLoginHistory(){try{return globalThis.localStorage?.getItem(loginSeenKey)==='1';}catch{return false;}}
function loginRequired(){return Object.assign(new Error('登录已过期，请重新登录 / Your session has expired. Please sign in again.'),{status:401,httpStatus:401,code:'login_required'});}
function sessionChanged(){return Object.assign(new Error('Session changed'),{name:'AbortError',code:'session_changed'});}

let token = '';
let identityRevision=0;
export const getIdentityRevision=()=>identityRevision;
try { token = globalThis.sessionStorage?.getItem(tokenKey) || ''; } catch {}
if(token)rememberLogin();
let selectedKey = '';
export function setToken(value) {
 identityRevision++;invalidatePortalReads();token = value || ''; cookieAuthenticated=false; guestAdmitted=false; selectedKey = '';if(token)rememberLogin();
 try { if (token) sessionStorage.setItem(tokenKey, token); else sessionStorage.removeItem(tokenKey); } catch {}
 globalThis.dispatchEvent?.(new Event('portal-identity'));
}
export function hasToken() { return Boolean(token)||cookieAuthenticated; }
export function selectKey(id) { selectedKey = String(id || ''); }
export function getSelectedKey() { return selectedKey; }
export function unwrap(value, path) {
 if (!path.startsWith('/playground/') && value?.code === 'success' && Object.hasOwn(value, 'data')) return value.data;
 return value;
}
function uploadRequest(url,{method,body,headers,signal,binary,onUploadProgress}){
 return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest();let loaded=0,total=null,settled=false;
  const cleanup=()=>signal?.removeEventListener('abort',abort);
  const finish=(callback,value)=>{if(settled)return;settled=true;cleanup();callback(value);};
  const abort=()=>{xhr.abort();finish(reject,signal?.reason||new DOMException('Aborted','AbortError'));};
  if(signal?.aborted){finish(reject,signal.reason||new DOMException('Aborted','AbortError'));return;}
  xhr.open(method,url);xhr.withCredentials=true;if(binary)xhr.responseType='blob';
  for(const [name,value] of Object.entries(headers))xhr.setRequestHeader(name,value);
  xhr.upload.onprogress=event=>{
   if(settled)return;
   loaded=event.loaded;total=event.lengthComputable&&event.total>0?event.total:null;
   onUploadProgress({phase:'uploading',loaded,total,percent:total==null?null:Math.min(100,loaded/total*100)});
  };
  xhr.upload.onload=()=>{if(!settled)onUploadProgress({phase:'processing',loaded:total??loaded,total,percent:total==null?null:100});};
  xhr.onload=()=>finish(resolve,{ok:xhr.status>=200&&xhr.status<300,status:xhr.status,headers:{get:name=>xhr.getResponseHeader(name)},json:async()=>JSON.parse(binary?await xhr.response.text():xhr.responseText),blob:async()=>binary?xhr.response:new Blob([xhr.responseText])});
  xhr.onerror=()=>finish(reject,new TypeError('Upload network failure'));
  xhr.onabort=()=>finish(reject,signal?.reason||new DOMException('Aborted','AbortError'));
  xhr.ontimeout=()=>finish(reject,new DOMException('The request timed out','TimeoutError'));
  signal?.addEventListener('abort',abort,{once:true});
  onUploadProgress({phase:'uploading',loaded:0,total:null,percent:null});
  xhr.send(body);
 });
}
// Only explicitly opted-in, non-secret GETs are reused across navigation.
const reusableRead=path=>path==='/auth/me'||path==='/user/api-keys'||/^\/user\/usage\/(summary|daily)(\?|$)/.test(path)||/^\/user\/(orders|transactions)(\?|$)/.test(path)||path==='/user/api-keys/coupons';
export async function request(path,options={}){
 const {cacheFor=0,signal,...networkOptions}=options;
 const mutation=(options.method||'GET')!=='GET'&&path!=='/playground/guest/session';
 if(mutation)invalidatePortalReads();
 try{
  if(cacheFor>0&&reusableRead(path)&&!options.binary&&!mutation){
   const revision=identityRevision;
   const key=path+':'+(globalThis.document?.documentElement?.lang||'en');
   const value=await waitForRequest(navigationCache.get(key,()=>sendRequest(path,networkOptions),cacheFor),signal);
   if(revision!==identityRevision)throw sessionChanged();
   return value;
  }
  return await sendRequest(path,{...networkOptions,signal});
 }finally{if(mutation)invalidatePortalReads();}
}
async function sendRequest(path, {method = 'GET', body, signal, binary = false,onUploadProgress} = {}) {
 const revision=identityRevision;
 const headers = {'X-Client-Id': 'fourhz-web','Accept-Language':globalThis.document?.documentElement?.lang||'en'};
 if (token) headers.Authorization = `Bearer ${token}`;
 if (body != null && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
 let response;
 try {
  const requestSignal=signal||AbortSignal.timeout(30000);
  response=onUploadProgress&&body instanceof FormData&&typeof XMLHttpRequest!=='undefined'
   ?await uploadRequest(portalBase+path,{method,body,headers,signal:requestSignal,binary,onUploadProgress})
   :await fetch(portalBase + path, {method, body, headers, credentials: 'include', signal:requestSignal});
 }
 catch (cause) { if(signal?.aborted)throw signal.reason||cause;if(cause.name==='AbortError'||cause.name==='TimeoutError')throw cause; throw Object.assign(new Error('Network request failed / 网络请求失败'), {code:'network_error',cause}); }
 if (response.ok && binary) return response.blob();
 const data = response.status === 204 ? {} : await response.json().catch(() => null);
 // An older identity check must not replace or clear a newly installed login.
 if(revision!==identityRevision)throw sessionChanged();
 // An anonymous identity probe is not an expired account session.
 // Only this read can fall through to the existing guest admission endpoint.
 if(response.status===401&&path==='/auth/me'&&!hasToken())return {logged_in:false};
 if (response.status === 401) {if(hasToken()||data?.code==='login_required')rememberLogin();setToken('');if(hasLoginHistory()||data?.code==='login_required')throw loginRequired();}
 if (!response.ok || (data?.code && !['success', '0', 0, 200].includes(data.code))) {
  const message=data?.msg || data?.detail || data?.message || data?.error?.message || (typeof data?.error==='string'?data.error:'') || `Request failed (${response.status})`;
  const code=/origin is not allowed/i.test(message)?'origin_not_allowed':response.status===403&&!data&&path.startsWith('/playground/')?'experience_rejected':data?.code||data?.error_code||data?.error?.code;
  const retryAfterSeconds=Number(response.headers.get('Retry-After'));
  throw Object.assign(new Error(message), {status:response.status, httpStatus:response.status, code, requestId:response.headers.get('X-Request-Id'),retryAfterSeconds:Number.isFinite(retryAfterSeconds)&&retryAfterSeconds>0?retryAfterSeconds:0});
 }
 if (data == null) throw new Error('Invalid server response / 服务响应格式错误');
 const result=unwrap(data,path);if(path==='/auth/me'&&result?.id){rememberLogin();cookieAuthenticated=true;}return result;
}
let restoreLoading=null;
export async function restoreSession(){
 const revision=identityRevision;
 if(!restoreLoading||restoreLoading.revision!==revision){
  const pending={revision,promise:null};restoreLoading=pending;
  pending.promise=(async()=>{
   const authenticated=hasToken(),user=await request('/auth/me',{cacheFor:30000});
   if(revision!==identityRevision)throw sessionChanged();
   if(user?.id)return user;
   cookieAuthenticated=false;
   if(authenticated){setToken('');throw loginRequired();}
   return null;
  })().finally(()=>{if(restoreLoading===pending)restoreLoading=null;});
 }
 return restoreLoading.promise;
}
let guestLoading=null;
async function openGuestSession(){
 try{const value=await request('/playground/guest/session',{method:'POST',body:{}});return value.data||value;}
 catch(error){
  if(error.status!==429)throw error;
  // A different document may still be installing its HttpOnly visitor cookie.
  // Recovery must never allocate another account or grant more trial credit.
  for(const delay of [150,450]){
   await new Promise(resolve=>setTimeout(resolve,delay));
   try{const value=await request('/playground/guest/session?restore_only=true',{method:'POST',body:{}});return value.data||value;}
   catch(recovery){if(recovery.code==='login_required')throw recovery;}
  }
  // No visitor session exists and this network cannot open another one today:
  // the page should invite registration instead of offering a futile retry.
  throw Object.assign(error,{code:'guest_quota_exhausted',serverCode:error.code});
 }
}
function createGuestSession(){
 if(!guestLoading){
  const revision=identityRevision;
  const open=async()=>{const user=await openGuestSession();if(revision!==identityRevision)throw sessionChanged();guestAdmitted=user?.is_guest===true;return user;};
  // Web Locks coordinate separate browser tabs and survive UI remounts.
  const locks=globalThis.navigator?.locks;
  guestLoading=(locks?locks.request('fourhz-guest:'+portalBase,open):open()).finally(()=>{guestLoading=null;});
 }
 return guestLoading;
}
export async function guestSession(){
 if(await restoreSession())throw loginRequired();
 const user=await createGuestSession();invalidatePortalReads();return user;
}
export async function connectPlayground({allowGuestRecovery=true}={}){
 if(!allowGuestRecovery&&!hasToken()&&hasLoginHistory())throw loginRequired();
 let revision=identityRevision;
 const {user,keys}=await navigationCache.get('playground-connection',async()=>{
  let account;
  try{account=await restoreSession();}
  catch(error){
   // Opening the public experience may request guest admission after expiry.
   // Keep cookies intact: the server still decides eligibility and quota.
   // Failed uploads and account requests are never replayed as guest work.
   if(error.code!=='login_required'||hasToken()||!allowGuestRecovery)throw error;
   revision=identityRevision;
  }
  const user=account||await createGuestSession();
  const keys=account?(await request('/user/api-keys',{cacheFor:15000})).keys||[]:[{id:'guest'}];
  if(revision!==identityRevision)throw sessionChanged();
  return {user,keys};
 },15000);
 if(revision!==identityRevision)throw sessionChanged();
 const key=keys.find(k=>String(k.id)===selectedKey)||keys[0];
 return {user,keys,key:String(key?.id||'')};
}
export async function ephemeralToken(resource,{signal,apiKeyId}={}){
 if(!hasToken()&&hasLoginHistory()&&!guestAdmitted)throw loginRequired();
 const path=hasToken()?'/playground/ephemeral-token':'/playground/guest/ephemeral-token';
 return request(path,{method:'POST',body:{api_key_id:apiKeyId,resource},signal});
}
export async function ensureKey() {
 if (!hasToken()&&!await restoreSession()) {await createGuestSession();selectKey('guest');return 'guest';}
 const data = await request('/user/api-keys');
 const key = (data.keys || []).find(k => String(k.id) === selectedKey) || data.keys?.[0];
 if (!key) throw new Error('Create an API Key in Console first / 请先到控制台创建 API Key');
 selectKey(key.id); return selectedKey;
}
export async function proxy(apiPath, {method='POST', body, fields={}, signal, apiKeyId,onUploadProgress}={}) {
 if(!hasToken()&&hasLoginHistory()&&!guestAdmitted)throw loginRequired();
 const key = apiKeyId || await ensureKey();
 const form = body instanceof FormData ? body : new FormData();
 form.set('api_key_id', key); form.set('api_path', apiPath); form.set('method', method);
 for (const [k,v] of Object.entries(fields)) if(v!=null)form.set(k,typeof v==='object'?JSON.stringify(v):String(v));
 return request(hasToken()?'/playground/proxy':'/playground/guest/proxy', {method:'POST', body:form, signal:signal || AbortSignal.timeout(300000),onUploadProgress});
}
export async function asrRealtimeURL(parameters,{signal,apiKeyId}={}) {
 const api_key_id=apiKeyId||await ensureKey();
 const result=await ephemeralToken('asr.clean_stream',{apiKeyId:api_key_id,signal});
 if(!result.access_token)throw new Error('Missing temporary token');
 const url=new URL(apihubBase+'/v1/asr/realtime');url.protocol=url.protocol==='http:'?'ws:':'wss:';
 const sampleRate=Number(parameters?.fourhz_denoise_percent)>0?'48000':'16000';
 url.search=new URLSearchParams({token:result.access_token,sample_rate:sampleRate,encoding:'pcm_s16le',...parameters});return url.href;
}
export async function speakerRealtimeURL({signal,apiKeyId}={}) {
 const api_key_id=apiKeyId||await ensureKey();
 const result=await ephemeralToken('asr.clean_stream',{apiKeyId:api_key_id,signal});
 if(!result.access_token)throw new Error('Missing temporary token');
 const url=new URL(apihubBase+'/v1/speakers/realtime');url.protocol=url.protocol==='http:'?'ws:':'wss:';
 url.search=new URLSearchParams({token:result.access_token,sample_rate:'16000',encoding:'pcm_s16le',speech_model:'fourhz-focus'});return url.href;
}
export async function realtimeURL(mode,enrollmentId){
 const parameters={speech_model:mode==='owner'?'fourhz-focus':'fourhz-spectrum'};
 if(mode==='owner'){if(!enrollmentId)throw new Error('enrollment_required');parameters.fourhz_enrollment_id=enrollmentId;parameters.speaker_vad='true';}
 return asrRealtimeURL(parameters);
}
