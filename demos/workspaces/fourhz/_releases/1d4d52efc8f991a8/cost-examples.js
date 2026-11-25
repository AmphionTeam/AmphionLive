// Prices for target_asr already include base transcription. Never add the base twice.
const micros=value=>/^\d+(?:\.\d{1,6})?$/.test(String(value??''))?BigInt(String(value).split('.')[0])*1000000n+BigInt((String(value).split('.')[1]||'').padEnd(6,'0')):null;
const decimal=value=>`${value/1000000n}.${String(value%1000000n).padStart(6,'0')}`.replace(/\.?0+$/,'');
export function publicCostExamples(prices,currency){
 return [{id:'standard',service:'live_asr',seconds:3600,count:1},{id:'target',service:'target_asr',seconds:3600,count:1},{id:'detect',service:'audio_detection',count:100}].map(example=>{
  const row=prices.find(price=>price.service===example.service&&price.currency===currency),p=row?.price;
  const rate=micros(p?.unit_price),minimum=p?.minimum_cost==null?0n:micros(p.minimum_cost);
  if(rate===null||minimum===null||!['second','hour','request'].includes(p?.unit)||example.seconds&&p.unit==='request'||!example.seconds&&p?.unit!=='request')return {...example,currency,amount:null};
  const perCall=p.unit==='second'?rate*BigInt(example.seconds):rate;
  return {...example,currency,amount:decimal((perCall>minimum?perCall:minimum)*BigInt(example.count))};
 });
}
