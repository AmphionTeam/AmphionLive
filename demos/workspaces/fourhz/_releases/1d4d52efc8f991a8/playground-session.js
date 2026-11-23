import {proxy,realtimeURL,getSelectedKey,connectPlayground,selectKey} from './portal-api.js';
let enrollment=null, enrollmentKey='';
export function clearPlaygroundIdentity(){enrollment=null;enrollmentKey='';}
export async function playgroundSession(path,body,method='POST'){
 if(path==='session'){
  const {user,key}=await connectPlayground();
  if(!key)throw new Error('Create an API Key in Console first / 请先到控制台创建 API Key');
  selectKey(key);const guest=user.is_guest;
  if(enrollmentKey!==key){enrollment=null;enrollmentKey=key;}
  return {is_guest:user.is_guest,remaining:guest?user.remaining:undefined,user:{...user,name:user.nickname},max_seconds:300,flush_seconds:60,enrolled:Boolean(enrollment),enrollment_expires_at:null,mock:false};
 }
 if(path==='enrollments'){
  body.set('name','Playground voice');body.set('scope','api_key');
  const result=await proxy('/v1/speaker-enrollments',{body});
  enrollment=result.enrollment_id||result.id;enrollmentKey=getSelectedKey();
  if(!enrollment)throw new Error('Enrollment response is missing an ID');return result;
 }
 if(path==='enrollments/current'&&method==='DELETE'){
  if(enrollment)await proxy('/v1/speaker-enrollments/'+encodeURIComponent(enrollment),{method:'DELETE'});
  enrollment=null;return {};
 }
 if(path==='realtime-ticket')return {url:await realtimeURL(body.mode,enrollment),max_seconds:300,flush_seconds:60};
 throw new Error('Unsupported Playground operation');
}
