let loading;
let loadedKey;
export function loadPayPalSDK(config){
 const key=[config.client_id,config.currency,config.environment,config.locale].join(':');
 if(loading&&loadedKey===key)return loading;
 loadedKey=key;
 loading=new Promise((resolve,reject)=>{
  const url=new URL('https://www.paypal.com/sdk/js');
  for(const [name,value] of Object.entries({'client-id':config.client_id,currency:config.currency||'USD',intent:'capture',locale:config.locale||'en_US',components:'buttons,funding-eligibility','enable-funding':'card',commit:'true'}))url.searchParams.set(name,value);
  const script=document.createElement('script');script.src=url.href;script.async=true;script.setAttribute('data-namespace','fourhzPayPal');
  const fail=()=>{clearTimeout(timer);script.remove();loading=null;reject(new Error('PayPal checkout could not load.'));};
  const timer=setTimeout(fail,15000);
  script.onerror=fail;script.onload=()=>{clearTimeout(timer);if(!globalThis.fourhzPayPal?.Buttons)return fail();resolve(globalThis.fourhzPayPal);};
  document.head.append(script);
 });
 return loading;
}
export const fundingLabels={card:['信用卡或借记卡','Credit or debit card'],paypal:['PayPal','PayPal']};
export function eligibleFunding(sdk){
 return Object.keys(fundingLabels).filter(source=>sdk.Buttons({fundingSource:source}).isEligible());
}
export function mountPayPalButton(sdk,element,source,callbacks){
 let closed=false;
 const button=sdk.Buttons({fundingSource:source,style:{layout:'vertical',shape:'rect',height:48,label:'pay',tagline:false},
  onClick:(_,actions)=>callbacks.valid()?actions.resolve():actions.reject(),
  createOrder:()=>callbacks.createOrder(),
  onApprove:()=>{if(!closed)return callbacks.approve();},onCancel:()=>{if(!closed)return callbacks.cancel();},onError:error=>{if(!closed)return callbacks.error(error);}});
 Promise.resolve(button.render(element)).catch(error=>{if(!closed)callbacks.error(error);});
 return ()=>{closed=true;Promise.resolve(button.close()).catch(()=>{});};
}
