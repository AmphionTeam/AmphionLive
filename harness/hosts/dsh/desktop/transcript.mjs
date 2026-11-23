const APPROVAL_SETTLED = {
  cancelled: '确认已取消',
  'allowed-once': '已语音批准',
  rejected: '已语音拒绝',
  'handed-off': '语音未及时确认，请在 DSH 窗口里处理',
};

/** Session-scoped presentation of confirmed exchanges and unfinished live captions. */
export class Transcript {
  sessionId;
  records = new Map();
  live = [];
  captionKey;
  beforeSeq;
  complete = true;
  select(sessionId) {
    if (sessionId === this.sessionId) return;
    this.sessionId = sessionId;
    this.records.clear();
    this.live = [];
    this.captionKey = undefined;
    this.beforeSeq = undefined;
    this.complete = true;
  }
  caption(caption) {
    if (!caption?.text) { this.captionKey = undefined; return; }
    const key = JSON.stringify(caption);
    if (key === this.captionKey) return;
    this.captionKey = key;
    const line = {role: caption.role, text: caption.text, ...(caption.truncated ? {truncated:true} : {})};
    if (this.live.at(-1)?.role === line.role) this.live[this.live.length - 1] = line;
    else this.live.push(line);
  }
  merge({sessionId, page, older}) {
    if (sessionId !== this.sessionId) return false;
    for (const record of page.records) {
      if (!older && !this.records.has(record.seq) && record.note?.kind === 'exchange') {
        for (const line of record.note.data.lines) {
          const index = this.live.findIndex(x => x.role === line.role && (x.text.trim() === line.text.trim() || (x.truncated && line.text.endsWith(x.text.slice(1)))));
          if (index !== -1) this.live.splice(index, 1);
        }
      }
      this.records.set(record.seq, record);
    }
    if (older || this.beforeSeq === undefined || page.beforeSeq < this.beforeSeq) {
      this.beforeSeq = page.beforeSeq;
      this.complete = page.complete;
    }
    return true;
  }
  rows() {
    return [...this.records.values()].sort((a,b) => a.seq-b.seq).flatMap(record => {
      if (record.warning) return [{role:'notice', text:`记录无法显示：${record.warning}`}];
      const {kind, data} = record.note;
      if (kind === 'exchange') return data.lines;
      if (kind === 'notice' && data.level !== 'info') return [{role:'notice',text:data.message}];
      if (kind === 'approval') return [{role:'notice',text:data.kind === 'pending' ? `等待确认：${data.title}` : APPROVAL_SETTLED[data.kind] ?? '确认已结束'}];
      return [];
    });
  }
}
