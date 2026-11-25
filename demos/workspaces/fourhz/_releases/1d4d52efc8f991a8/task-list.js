const normalize = value => String(value || '').normalize('NFKC').toLocaleLowerCase();
export function recordSource(task) {
  if (task.reviewOnly) return 'local';
  if (task.demo) return 'example';
  return task.phase === 'submitted' ? 'submitted' : 'local';
}
export function recordState(task) {
  if (task.reviewOnly) return 'edited';
  if (['processing','completed','failed','canceled','outcome_unknown'].includes(task.status)) return task.status;
  return task.result ? 'completed' : 'unknown';
}
export function filterTaskRecords(records, {query='',kind='all',status='all',source='all',period='all'}={}, {
  now=new Date(), label=task=>[task.title,task.sourceName,task.kind].join(' '), requestsOnly=false
}={}) {
  const words=normalize(query).trim().split(/\s+/).filter(Boolean);
  return records.filter(task=>{
    if(requestsOnly && task.reviewOnly)return false;
    if(kind!=='all'&&task.kind!==kind)return false;
    if(status!=='all'&&recordState(task)!==status)return false;
    if(source!=='all'&&recordSource(task)!==source)return false;
    if(period!=='all'){
      const date=new Date(task.createdAt),stamp=date.getTime();
      if(!Number.isFinite(stamp)||stamp>now.getTime())return false;
      if(period==='today'){
        if(date.toDateString()!==now.toDateString())return false;
      }else if(stamp<now.getTime()-Number(period)*86400000)return false;
    }
    const haystack=normalize([label(task),task.id,task.result?.requestId,task.error?.requestId,task.error?.code].join(' '));
    return words.every(word=>haystack.includes(word));
  });
}
