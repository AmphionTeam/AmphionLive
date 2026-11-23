// Memory only; callers clear this cache whenever identity or server state changes.
export function createRequestCache({now=()=>Date.now(),limit=48}={}){
 const entries=new Map();
 return {
  clear(){entries.clear();},
  get(key,load,ttl){
   const cached=entries.get(key);
   if(cached&&(cached.pending||cached.expires>now()))return cached.promise;
   entries.delete(key);
   const entry={pending:true,expires:0,promise:null};
   entry.promise=new Promise((resolve,reject)=>{try{resolve(load());}catch(error){reject(error);}}).then(value=>{
    entry.pending=false;entry.expires=now()+ttl;return value;
   },error=>{if(entries.get(key)===entry)entries.delete(key);throw error;});
   entries.set(key,entry);
   if(entries.size>limit)entries.delete(entries.keys().next().value);
   return entry.promise;
  }
 };
}
// A page leaving cancels its wait, not another page's shared network request.
export function waitForRequest(promise,signal){
 if(!signal)return promise;
 if(signal.aborted)return Promise.reject(signal.reason);
 return new Promise((resolve,reject)=>{
  const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
  signal.addEventListener('abort',abort,{once:true});
  promise.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
 });
}
