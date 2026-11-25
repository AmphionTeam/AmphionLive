import {getLocale} from './i18n.js';
const languages=[['zh', '中文', 'Chinese'], ['en', '英语', 'English'], ['ja', '日语', 'Japanese'], ['ko', '韩语', 'Korean'], ['es', '西班牙语', 'Spanish'], ['fr', '法语', 'French'], ['de', '德语', 'German'], ['pt', '葡萄牙语', 'Portuguese'], ['it', '意大利语', 'Italian'], ['ru', '俄语', 'Russian'], ['ar', '阿拉伯语', 'Arabic'], ['hi', '印地语', 'Hindi'], ['th', '泰语', 'Thai'], ['vi', '越南语', 'Vietnamese'], ['id', '印度尼西亚语', 'Indonesian']];

export function languageControl(id,value,{enabled=true,customLabel='Custom language code',otherLabel='Other language…'}={}){
 const custom=!languages.some(([code])=>code===value),locale=getLocale()==='zh-CN'?1:2;
 return `<select data-input="${id}-choice" ${enabled?'':'disabled'}>${languages.map(([code,zh,en])=>`<option value="${code}" ${value===code?'selected':''}>${locale===1?zh:en}</option>`).join('')}<option value="custom" ${custom?'selected':''}>${otherLabel}</option></select><input data-input="${id}" aria-label="${customLabel}" maxlength="16" value="${custom?value:''}" placeholder="e.g. pt-br" ${custom?'':'hidden'} ${enabled?'':'disabled'}>`;
}
