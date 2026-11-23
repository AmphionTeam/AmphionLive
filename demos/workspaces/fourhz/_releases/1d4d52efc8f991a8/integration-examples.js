import { validateOwnerRequest } from './domain.js';
const fail=code=>Object.assign(new Error(code),{code});
export function integrationRequest(cap,{resourceId='',language='auto',text='Hello FourHz.',speed=1}={}) {
  if(cap==='owner')return {url:'https://api.fourhz.ai/v1/asr/sync',key:'FOURHZ_API_KEY',header:'Authorization',prefix:'',
    files:[['audio','meeting.wav']],fields:{config:JSON.stringify(validateOwnerRequest({enrollmentId:resourceId.trim()||'REPLACE_WITH_ENROLLMENT_ID',language}))},response:'json'};
  if(cap==='transcribe'){if(!['auto','zh','en'].includes(language))throw fail('integration_language');return {url:'https://api.fourhz.ai/v1/asr/sync',key:'FOURHZ_API_KEY',header:'Authorization',prefix:'',files:[['audio','recording.wav']],fields:{config:JSON.stringify({model:'fourhz-spectrum',...(language==='auto'?{}:{language_codes:[language]})})},response:'json'};}
  if(cap==='enroll')return {url:'https://api.fourhz.ai/v1/speaker-enrollments',key:'FOURHZ_API_KEY',header:'Authorization',prefix:'',
    files:[['audio','speaker-1.wav'],['audio','speaker-2.wav'],['audio','speaker-3.wav']],fields:{name:'Meeting host',scope:'user'},response:'json'};
  if(cap==='detect')return {url:'https://api.fourhz.ai/v1/detect/sync',key:'FOURHZ_API_KEY',header:'Authorization',prefix:'',
    files:[['audio','recording.wav']],fields:{},response:'json'};
  if(cap!=='tts')throw fail('integration_capability');
  const voice=resourceId.trim()||'REPLACE_WITH_VOICE_ID';
  if(voice.length>128||!text.trim()||[...text].length>2000||!Number.isFinite(Number(speed))||Number(speed)<.5||Number(speed)>2)throw fail('integration_parameters');
  return {url:'https://api.fourhz.ai/tts/v1/audio/speech',key:'FOURHZ_API_KEY',header:'Authorization',prefix:'',
    json:{input:text,voice,speed:Number(speed),response_format:'wav'},response:'audio'};
}
const shell=value=>"'"+String(value).replaceAll("'","'\\''")+"'";
const literal=value=>JSON.stringify(value);
export function integrationSnippet(cap,syntax='curl',options={}) {
  const r=integrationRequest(cap,options), url=r.urlVariable?`os.environ[${literal(r.urlVariable)}]`:literal(r.url);
  if(syntax==='curl'){
    const lines=[`curl ${r.urlVariable?'"$'+r.urlVariable+'"':shell(r.url)}`];
    lines.push(r.optionalKey?`  -H "\${${r.key}:+${r.header}: ${r.prefix}$${r.key}}"`:`  -H "${r.header}: ${r.prefix}$${r.key}"`);
    if(r.json){lines.push('  -H "Content-Type: application/json"',`  --data ${shell(JSON.stringify(r.json))}`);}else{
      for(const [key,path] of r.files)lines.push(`  -F ${shell(key+'=@'+path)}`);
      for(const [key,value] of Object.entries(r.fields))lines.push(`  -F ${shell(key+'='+value+(key==='config'?';type=application/json':''))}`);
    }
    if(r.response==='audio')lines.push('  --output speech.wav');
    return lines.join(' \\\n');
  }
  if(syntax==='python'){
    const header=r.optionalKey?`{${literal(r.header)}: ${literal(r.prefix)} + os.environ[${literal(r.key)}]} if os.getenv(${literal(r.key)}) else {}`:
      `{${literal(r.header)}: ${literal(r.prefix)} + os.environ[${literal(r.key)}]}`;
    const imports='import json\nimport os\nimport requests\n'+(r.files?'from contextlib import ExitStack\n':'');
    let code=imports+`\nurl = ${url}\nheaders = ${header}\n`;
    if(r.files)code+=`data = json.loads(${literal(JSON.stringify(r.fields))})\nwith ExitStack() as stack:\n    files = [\n`+
      r.files.map(([key,path])=>`        (${literal(key)}, (${literal(path)}, stack.enter_context(open(${literal(path)}, "rb")), "audio/wav")),`).join('\n')+
      '\n    ]\n    response = requests.post(url, headers=headers, files=files, data=data, timeout=(10, 180))\n';
    else code+=`payload = json.loads(${literal(JSON.stringify(r.json))})\nresponse = requests.post(url, headers=headers, json=payload, timeout=(10, 180))\n`;
    return code+'response.raise_for_status()\n'+(r.response==='audio'?'with open("speech.wav", "wb") as output:\n    output.write(response.content)':'print(response.json())');
  }
  if(syntax!=='javascript')throw fail('integration_syntax');
  const nodeUrl=r.urlVariable?'process.env.'+r.urlVariable:literal(r.url);
  const headers=`{ ${literal(r.header)}: ${literal(r.prefix)} + process.env.${r.key} }`;
  let code=`import { ${r.files?'readFile':'writeFile'} } from "node:fs/promises";\n\nconst url = ${nodeUrl};\nconst headers = ${r.optionalKey?`process.env.${r.key} ? ${headers} : {}`:headers};\n`;
  if(r.files){code+='const body = new FormData();\n'+r.files.map(([key,path])=>`body.append(${literal(key)}, new Blob([await readFile(${literal(path)})], { type: "audio/wav" }), ${literal(path)});`).join('\n')+'\n';
    for(const [key,value] of Object.entries(r.fields))code+=`body.append(${literal(key)}, ${literal(value)});\n`;
  }else code+=`headers["Content-Type"] = "application/json";\nconst body = JSON.stringify(${JSON.stringify(r.json,null,2)});\n`;
  code+='const response = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(180_000) });\nif (!response.ok) throw new Error(`HTTP ${response.status}`);\n';
  return code+(r.response==='audio'?'await writeFile("speech.wav", new Uint8Array(await response.arrayBuffer()));':'console.log(await response.json());');
}
