// Keep request correlation without leaking untranslated service messages into UI copy.
export function withErrorDetail(label,error,{locale,detail:translatedDetail}={}){
 const detail=translatedDetail ?? error?.message ?? error?.error?.message ?? '';
 const wrongLanguage=locale==='en'?/[\u3400-\u9fff]/u.test(detail):locale==='zh-CN'&&/[a-z]{3}/i.test(detail)&&!/[\u3400-\u9fff]/u.test(detail);
 const message=detail&&detail!==label&&!wrongLanguage?`${label} ${detail}`:label;
 const code=wrongLanguage&&error?.code?` [${error.code}]`:'';
 return error?.requestId?`${message}${code} (${locale==='zh-CN'?'请求编号':'Request ID'}: ${error.requestId})`:`${message}${code}`;
}
