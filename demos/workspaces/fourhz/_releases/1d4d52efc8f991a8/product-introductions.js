import {products,productId,productHref,productFromHash} from './product-catalog.js';

// Public product order; detection uses the deepfake capability in Playground.
export const productIntroductions=[
 {id:'detect',title:['AI 生成语音检测','Audio Deepfake Detection'],description:['检测一段语音是否存在 AI 生成的迹象。','Check a recording for signs of AI-generated speech.'],icon:'shield',href:'#/detect',comingSoon:false},
 ...['target','standard','emotion'].map(id=>{const product=products.find(p=>p.id===id);return {...product,href:productHref(product),comingSoon:false};}),
];

export const introductionFor=id=>productIntroductions.find(product=>product.id===productId(id))||null;

export function neighboringIntroduction(id,direction){
 const index=productIntroductions.findIndex(product=>product.id===id);
 return index<0?null:productIntroductions[(index+direction+productIntroductions.length)%productIntroductions.length];
}
const navigationDirections=new WeakMap();
export function rememberProductDirection(doc,fromId,toId,direction){navigationDirections.set(doc,{fromId,toId,direction,at:Date.now()});}
export function consumeProductDirection(doc,fromId,toId){
 const entry=navigationDirections.get(doc);navigationDirections.delete(doc);
 return entry&&entry.fromId===fromId&&entry.toId===toId&&Date.now()-entry.at<1000?entry.direction:null;
}

export function introductionFromHash(hash){
 const path=String(hash||'').replace(/^#\/?/,'').split('?')[0];
 if(path==='detect')return introductionFor('detect');
 const product=productFromHash(hash);
 return product?introductionFor(product.id):null;
}
