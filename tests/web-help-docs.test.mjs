import {afterEach, describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {buildIndex, docsPanel, docsTool, spokenMatch, macCommand, refineDocsQuery, docsCaption, docsReadback} from '../harness/hosts/web/help-docs.js';
import {HELP_TOPICS, helpEntry} from '../harness/hosts/web/app-tools.js';

const docs=JSON.parse(readFileSync(new URL('../harness/hosts/web/info-assets/amphionlive-docs.json', import.meta.url),'utf8'));
const search=Object.fromEntries(['zh','en'].map(lang=>[lang,buildIndex(docs,HELP_TOPICS.map(t=>{
  const {title,text,say}=helpEntry(t,lang);
  return [t,0,title,text,say];
}))]));
const checks = [["en","How much memory do I need to run nine B on my Mac?","ram"],["zh","在苹果电脑上跑九 B 的话需要多大内存？","ram"],["en","What version of macOS do I need?","os"],["zh","苹果系统最低要哪个版本？","os"],["en","How much disk space for nine B on Mac?","disk"],["zh","九 B 模型在 Mac 上占多少硬盘空间？","disk"],["en","Which command installs nine B on a Mac?","install"],["zh","苹果电脑安装九 B 的命令是什么？","install"],["en","Which speech synthesizer does the Mac version use by default?","macvoice"],["zh","苹果电脑上默认用什么语音合成模型？","macvoice"],["en","Which flag sets the reference voice on the native server?","server"],["zh","原生服务用哪个参数指定参考音色文件？","server"],["en","Can you explain the AmphionLive harness?","harness"],["zh","说说这个语音编排框架。","harness"],["en","What training data has AmphionLive released?","data"],["zh","你们开源的训练数据叫什么名字？","data"],["en","What happens to my recordings?","privacy"],["zh","我的通话录音会怎么处理？","privacy"]];

describe('About and public docs',()=>{
  const patterns={ram:/32 GB/,os:/macOS 14/,disk:/11 GB/,install:/SIZE=9B bash mac\/install\.sh/,macvoice:/Kokoro/,server:/--voice-ref/};
  const keys={privacy:'privacy',data:'dataset',harness:'harness'};
  it.each(checks)('%s %s', (l,q,id)=>{
    const [r]=search[l](q);
    if (keys[id]) {
      expect(r.url).toBe('#help-'+keys[id]);
      expect(r.text).toBe(helpEntry(keys[id],l).say);
      return;
    }
    expect(r.url).toMatch(/^https:\/\/github\.com\/AmphionTeam\/AmphionLive\/blob\/[a-f0-9]{40}\/.+#L\d+$/);
    expect(r.text).toMatch(patterns[id]);
  });
  it.each([
    ['en','Does the web demo save my call audio?'],
    ['en','Does FourHz use my recordings to train the model?'],
    ['zh','这个演示会把我的录音拿去训练吗？'],
    ['zh','用户的音频会保存吗？'],
  ])('keeps deployment privacy separate from research and CLI docs (%s %s)',(l,q)=>{
    const found=search[l](q);
    expect(found.map(r=>r.url)).toEqual(['#help-privacy']);
    expect(found[0].text).toBe(helpEntry('privacy',l).say);
  });
  it.each(['macOS 默认语音合成模型','macOS default voice model','Mac speech synthesis default'])('returns the speech engine for %s',q=>{
    const [m]=search.zh(q);
    expect(m.text).toMatch(/Kokoro/);
    expect(spokenMatch(m,true).text).toContain('AmphionLive 1.0 MLX');
    expect(spokenMatch(m,false).text).toContain('AmphionLive 1.0 MLX');
  });
  it.each(['en','zh'])('keeps privacy speech specific to the deployment in %s',lang=>{
    const zh=lang==='zh';
    const [r]=search[lang](zh?'我的通话会录音吗？':'Do you record my calls?');
    const speak=(hosted,query='')=>spokenMatch(r,zh,{hosted,query}).text;
    expect(speak(true)).toMatch(zh?/暂存/:/briefly stores/);
    expect(speak(true)).not.toMatch(zh?/自己部署/:/own server/);
    expect(speak(false)).toMatch(zh?/自己部署/:/own server/);
    expect(speak(true,zh?'自行部署':'self-hosting')).toBe(speak(false));
    expect(speak(false,zh?'网页演示':'web demo')).toBe(speak(true));
    expect(speak(true,zh?'自己部署和网页演示':'self-hosting and the demo')).toBe(r.text);
  });
  it('answers an install command without suggesting activation first',()=>{
    for (const [lang,q] of [['en','Install 9B on Mac'],['zh','苹果电脑安装九 B 的命令是什么？']]) {
      const [r]=search[lang](q);
      expect(r.text).toContain('source mac/.venv/bin/activate');
      const {text}=spokenMatch(r,lang==='zh');
      expect(text).toContain('SIZE=9B bash mac/install.sh');
      expect(text).toContain(lang==='zh'?'项目根目录':'repository root');
      expect(text).not.toContain('activate');
    }
  });
  it('keeps the name of the speaker distinct from the synthesizer',()=>{
    expect(search.en('what is the default voice on macOS?')[0].text).toMatch(/ryan/i);
  });
  it('retains the help topic for a normal voice request',()=>{
    const [r]=search.en('Can you clone my voice?');
    expect(r.url).not.toBe('#help-privacy');
  });
  it.each([
    ['en', 'Mac 4B RAM recommendation', /24 GB/, /32 GB/],
    ['zh', '苹果电脑上 4B 模型建议多少内存', /24 GB/, /32 GB/],
    ['en', 'Mac RAM recommendation for 9B', /32 GB/, /24 GB/],
    ['zh', '九 B 在 Mac 上建议买多少内存', /32 GB/, /24 GB/],
    ['en', 'How much RAM was tested with 9B on an M4 Mac?', /24 GB M4/, /16 GB/],
    ['zh', 'Mac 9B 在 M4 上实测用了多少内存', /24 GB M4/, /16 GB/],
    ['en', 'Mac 9B disk space', /11 GB/, /32 GB/],
    ['zh', '在 Mac 上运行 9B 需要多少磁盘空间', /11 GB/, /32 GB/],
  ])('keeps memory, disk and version distinct for %s %s', (lang, query, yes, no) => {
    const result = spokenMatch(search[lang](query)[0], lang==='zh', {hosted:true, query});
    expect(result.text).toMatch(yes);
    expect(result.text).not.toMatch(no);
    expect(result.text).toContain('1.0');
  });
  it.each([
    ['zh', '录音上传 隐私 录音文件', '我自己在本机部署的录音也会上传吗？', /自己部署/, /暂存/],
    ['en', 'audio file to change voice', 'Do you upload recordings if I run my own server?', /own server/, /briefly/],
    ['en', 'self-hosted recordings', 'Do you keep my recordings on the web demo?', /briefly/, /own server/],
  ])('uses deployment scope only from the current recording question (%s)', (lang, draft, words, yes, no) => {
    const q = refineDocsQuery(draft, words + ' Alice 1234');
    expect(q).not.toMatch(/Alice|1234/);
    const [r] = search[lang](q);
    expect(r.url).toBe('#help-privacy');
    const answer = spokenMatch(r, lang === 'zh', {hosted: true, query: q});
    expect(answer.text).toMatch(yes);
    expect(answer.text).not.toMatch(no);
  });
  it('keeps the live lookup tied to the current voice turn and clears old or typed context', () => {
    const c = {session:{}, lastSpokeAt:1};
    expect(docsCaption(c, {delta:'four'}, 500)).toBe('four');
    expect(docsCaption(c, {delta:' B'}, 600)).toBe('four B');
    expect(docsCaption(c, {text:'four B', final:true}, 700)).toBe('four B');
    expect(docsCaption(c, {text:'on a Mac', final:true}, 800)).toBe('four B on a Mac');
    expect(docsCaption(c, undefined, 10799)).toBe('four B on a Mac');
    expect(docsCaption(c, undefined, 10800)).toBeUndefined();
    docsCaption(c, {delta:'Mac'});
    c.lastSpokeAt = 2;
    expect(docsCaption(c)).toBeUndefined();
    docsCaption(c, {delta:'Mac'});
    c.session = {};
    expect(docsCaption(c)).toBeUndefined();
    c.pasteTurn = 2;
    expect(docsCaption(c, {delta:'9B'})).toBeUndefined();
  });
  it.each([
    ['zh', '4-bit 量化', '四 B 版本建议配多少内存', /4B.*24 GB/, /32 GB/],
    ['en', 'model weights', 'Is the recommendation for four B thirty two gigs as well?', /4B.*24 GB/, /32 GB/],
    ['en', 'training data', 'Can nine B run on a Mac with twenty four gigs?', /24 GB M4.*32 GB/, /16 GB/],
    ['zh', '模型数据', '想在苹果电脑上跑九 B，需要多少内存', /9B.*32 GB/, /24 GB/],
  ])('keeps the RAM scope of the current question (%s)', (lang, draft, words, yes, no) => {
    const q = refineDocsQuery(draft, words + ' Alice 1234');
    expect(q).not.toMatch(/Alice|1234/);
    const [match] = search[lang](q);
    const answer = spokenMatch(match, lang === 'zh', {hosted:true, query:q});
    expect(answer.text).toMatch(yes);
    expect(answer.text).not.toMatch(no);
  });
  it('keeps GPU, platform, multi-model and storage questions distinct', () => {
    expect(refineDocsQuery('GPU', 'How much GPU RAM for four B?')).not.toMatch(/Mac/);
    expect(refineDocsQuery('VRAM', 'On Linux, recommend RAM for 4B')).not.toMatch(/Mac/);
    expect(refineDocsQuery('4B and 9B', '4B and 9B RAM on Mac')).toMatch(/4B and 9B/);
    expect(refineDocsQuery('1.7B', '1.7B RAM on my Mac')).toMatch(/1\.7B/);
    expect(refineDocsQuery('安装', '装在 24 GB 的 Mac 上，安装命令是什么')).toContain('安装');
  });
  it('keeps a tested machine distinct from a recommendation', () => {
    const q = refineDocsQuery('Mac 9B RAM', 'Can it run on my twenty-four gig Mac?');
    const [r] = search.en(q);
    const answer = spokenMatch(r, false, {query: q});
    expect(answer.text).toMatch(/tested.*24 GB M4.*recommends 32 GB/);
    expect(refineDocsQuery('Mac disk space', '24 GB of disk space on Mac')).not.toMatch(/tested/);
    expect(refineDocsQuery('voice cloning', 'Can I upload a WAV to clone my voice?')).toBe('voice cloning');
  });
  it('narrows only with relevant technical terms from this spoken request', () => {
    expect(refineDocsQuery('How much memory?', 'On my four B Mac, my name is Bob.')).toBe('Mac 4B How much memory?');
    expect(refineDocsQuery('安装', '请查苹果电脑跑九 B 的命令，电话 1234')).toBe('Mac 9B 安装');
    for (const q of ['', '  ', 'x'.repeat(161), {}, undefined]) expect(refineDocsQuery(q, '4B Mac')).toBe(q);
    expect(refineDocsQuery('GPU memory', 'I use a Mac')).toBe('GPU memory');
  });
  it('keeps explicit new tool topics separate within one request', () => {
    const caption = 'For a Mac with 24 GB do you recommend thirty two gigs for four B?';
    for (const query of ['Download version 1.1 weights', '1.1 权重下载', '演示里会保存录音吗？', 'Do you store my recordings?']) {
      expect(refineDocsQuery(query, caption)).toBe(query);
    }
    expect(refineDocsQuery('Mac 9B disk space', '四 B 占多少硬盘')).toBe('Mac 9B disk space');
  });
  it('keeps the caller’s Mac memory request when a search adds a different platform', () => {
    const q = refineDocsQuery('9B GPU RAM requirements', 'Can I run nine B on a Mac with twenty four gigs?');
    expect(q).toBe('Mac RAM 9B tested');
    expect(refineDocsQuery('4B weights storage', 'Do you recommend thirty two gigs for four B?')).toBe('Mac RAM 4B');
    expect(refineDocsQuery('GPU memory', 'I need RAM on a Mac with an external GPU')).toBe('RAM GPU memory');
    expect(refineDocsQuery('Linux', 'Should I run it on a Mac or Linux with 24 GB?')).toContain('Linux');
  });
  it('quotes a short installer recommendation only on an enabled preview', () => {
    const query = 'Mac RAM 9B tested';
    const [hit] = search.en(query);
    const exact = spokenMatch(hit, false, {query});
    expect(docsReadback(hit, exact, true)).toMatch(/24 GB.*32 GB/);
    expect(docsReadback(hit, exact, false)).toBe('');
    expect(docsReadback(hit, {...exact,text:'<|im_start|>'}, true)).toBe('');
    expect(docsReadback(hit, {...exact,text:'x'.repeat(241)}, true)).toBe('');
    expect(docsReadback(hit, {...exact,source:'other'}, true)).toBe('');
    const [command] = search.en('install 9B on Mac');
    expect(docsReadback(command, spokenMatch(command, false, {query:'install 9B on Mac'}), true)).toBe('');
  });
  it('quotes only the relevant part of the hosted privacy disclosure', () => {
    const hit = {source:'About / Privacy',url:'#help-privacy',text:'The demo keeps audio briefly. Local calls stay local.'};
    const answer = spokenMatch(hit, false, {query:'web demo privacy',hosted:true});
    expect(docsReadback(hit, answer, true)).toBe('The demo keeps audio briefly.');
    expect(docsReadback(hit, {...answer,text:'No recording is stored.'}, true)).toBe('');
  });
  it('does not offer the released 1.0 weights as a download for the 1.1 preview', () => {
    const hit = {source:'About / Models',url:'#help-models',text:'This is the 1.1-9B preview. The published models are 1.0.'};
    const answer = spokenMatch(hit, false, {query:'Download 1.1-9B weights'});
    expect(docsReadback(hit, answer, true)).toMatch(/not yet available/);
    expect(spokenMatch(hit, true, {query:'1.1 权重下载'}).text).toContain('还没有开放下载');
    expect(spokenMatch(hit, true, {query:'1.0 权重下载'}).text).toBe(hit.text);
    const release = {...hit,text:'The 1.1 weights are now available.'};
    expect(spokenMatch(release, false, {query:'Download 1.1 weights'}).text).toBe(release.text);
  });
  it('takes clipboard text only from recognized literal commands on the Mac page', () => {
    const lines=docs.records.filter(r=>r[0]==='mac/README.md').map(([path,n,,text])=>({source:path+'#L'+n,text}));
    const install=lines.find(m=>m.text.startsWith('SIZE=9B '));
    expect(macCommand(install, false)).toBe('SIZE=9B bash mac/install.sh');
    for (const bad of ['echo test',install.text.split('\n')[0]+' && echo test']) {
      expect(macCommand({...install, text:bad}, true)).toBe('');
    }
    expect(macCommand({...install, source:'About / install'}, false)).toBe('');
    const mic=lines.find(m=>m.text.startsWith('# Live mic +'));
    expect(macCommand(mic, true)).toContain('--lang zh');
    expect(macCommand(mic, false)).toMatch(/--pair-listening$/);
    expect(macCommand({...mic,text:mic.text.replaceAll('mac/live.py','something.py')}, false)).toBe('');
  });
  it('treats queries as literal data and limits the source to the pinned corpus',()=>{
    expect(docsTool(true).parameters.properties.query.maxLength).toBe(160);
    for(const q of [null,{},'','  ','[.*]','_.+(){}','a'.repeat(161)])expect(search.zh(q)).toEqual([]);
    const fake=buildIndex({revision:docs.revision,records:[
      ['https://example.com',3,'evil','trickword'],['../keys.txt',7,'evil','trickword'],
      ['evil.md',-1,'evil','trickword']]});
    expect(fake('trickword')).toEqual([]);
    expect(()=>buildIndex({revision:'HEAD',records:[]})).toThrow();
  });
});

describe('About search without the documentation index', () => {
  afterEach(() => vi.unstubAllGlobals());

  function panel(lang, {hosted = true, includeSource = true} = {}) {
    const fetch = vi.fn().mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('document', {createElement: () => ({
      append() {}, addEventListener() {}, setAttribute() {},
    })});
    const {title, text, say} = helpEntry('open_source', lang);
    const topics = includeSource ? [['open_source', 0, title, text, say]] : [];
    const {search} = docsPanel({mount: {prepend() {}}, zh: lang === 'zh', topics, hosted, quoteFacts: true});
    return {search, fetch};
  }

  it.each(['zh', 'en'])('resolves the bundled %s repository link before fetching docs', async lang => {
    const {search, fetch} = panel(lang);
    const query = lang === 'zh' ? 'git repository 仓库链接' : 'Where is your codebase?';
    const result = await search(query, {show: false});
    expect(result.ok).toBe(true);
    expect(result.matches[0].url).toBe('https://github.com/AmphionTeam/AmphionLive');
    expect(result.spoken).toMatch(/AmphionTeam.*AmphionLive/);
    expect(fetch).not.toHaveBeenCalled();

    const proxy = await search('GitHub', {show: false, caption: 'GitHub 镜像怎么配置？'});
    expect(proxy.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await search(query, {show: false})).toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('leaves the reply to the model on self-hosted deployments', async () => {
    const {search, fetch} = panel('en', {hosted: false});
    const result = await search('GitHub repo', {show: false});
    expect(result.ok).toBe(true);
    expect(result.spoken).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires the About topic to supply the repository link', async () => {
    const {search, fetch} = panel('en', {includeSource: false});
    expect((await search('GitHub repo', {show: false})).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('Official project link', () => {
  const url = 'https://github.com/AmphionTeam/AmphionLive';
  for (const lang of ['zh', 'en']) {
    it.each(['git repository 仓库链接', 'GitHub 仓库', '源代码在哪里', 'Where is the source code?', 'AmphionLive repo URL',
      '发一下你们的 Git 地址', '能给我发个仓库链接吗', 'I want to see your GitHub repository', 'Open your GitHub page',
      'public git repository', 'Where can I find your public Git repository?', 'Which GitHub repository is the project in?',
      'Where can I browse the code for this project?', '开源项目 下载 源码 地址',
      '我想读源码，去哪里找？', '代码放在 GitHub 的哪个仓库？', 'AmphionLive source code download link',
      'AmphionLive 代码库', '你们的代码托管在哪', '你们这个 git 仓库叫什么名字',
      '在哪里看你们这个项目的源代码', '源码从哪个地址下载', '给一个官方的 GitHub repo',
      'Can you point me to the public repo?', 'What is the name of the repo on GitHub?', 'Where can I check out the source code?',
      'Can I have the URL of the source repository?',
      '你们的代码仓库地址是多少', '你们源代码存放位置', '网页上怎么找到仓库',
      '从哪里获取仓库链接', '全部代码放在哪个仓库', 'GitHub repo code',
      'Where is your codebase?', 'How do I access your source code?', 'Can I see the code base?',
      'Help me find your repo', 'AmphionLive GitHub web address', 'The source of this project?'])(
      lang + ' returns the repository itself for %s', query => {
        const [hit] = search[lang](query);
        expect(hit).toMatchObject({url, text: url});
        const answer = spokenMatch(hit, lang === 'zh', {hosted: true, query});
        expect(answer.text).toMatch(/AmphionTeam.*AmphionLive/);
        expect(docsReadback(hit, answer, true)).toBe(answer.text);
        expect(docsReadback(hit, answer, false)).toBe('');
        expect(docsReadback({...hit, text: 'other'}, answer, true)).toBe('');
        expect(docsReadback(hit, {...answer, text: 'other'}, true)).toBe('');
        expect(search[lang](query, 0)).toEqual([]);
      });
    it('retains '+lang+' technical searches and other projects', () => {
      for (const q of ['MLX GitHub repository', 'GitHub 代理', 'repository license', 'git clone command', '其他项目的仓库', '1.1 权重地址',
        '我的代码仓库在哪', 'Is your repository open source?', 'What is GitHub?', '不要给我 GitHub 地址',
        'public GitHub proxy', 'download Git', 'Is the repository public?', 'Which repo is open source?', 'which GitHub repository has the training scripts?',
        'MLX source code download link', '开源项目下载权重地址', '训练源码下载地址',
        '怎么下载数据集', '我的公开仓库链接', '不要下载源码', '公开仓库的许可证',
        '给我 Amphion 的仓库', '别给我发代码库地址', '我已经打开 GitHub 了',
        '我的仓库叫什么名字', 'I have the GitHub link', 'Where can I find my project on GitHub?',
        'What is a repository?',
        '直接告诉我你们的源码使用许可证', '训练数据的网址是多少',
        '给我开源项目 PyTorch 的代码地址', 'How do I access my codebase?',
        'How can I access GitHub through a proxy?', 'Can I see your GitHub license?',
        'Which repository contains the source code for MiMo?', 'Which GitHub repo holds the training scripts?',
        'Can I see your build on GitHub?']) {
        expect(search[lang](q)[0]?.url).not.toBe(url);
      }
      expect(search[lang]('GitHub proxy')[0].source).toContain('mirrors.md');
      expect(refineDocsQuery('GitHub repo', 'GitHub 镜像怎么配置？')).toBe('GitHub proxy');
      expect(refineDocsQuery('git repo', 'Where is your git mirror hosted?')).toBe('GitHub proxy');
      expect(refineDocsQuery('GitHub', '开源协议在哪里？')).toBe('license');
      expect(refineDocsQuery('GitHub', '我想看安装方法')).toBe('installation');
      expect(refineDocsQuery('GitHub', 'Show me my repository.')).toBe('');
      expect(refineDocsQuery('GitHub', 'Where is the MLX repo?')).toBe('MLX');
      expect(refineDocsQuery('GitHub', 'Are you uploading my call recordings?')).toBe('privacy');
      expect(refineDocsQuery('git repository', 'EmiliaDuplex 数据集在哪里？')).toBe('dataset');
      expect(refineDocsQuery('GitHub proxy', 'Git 仓库链接')).toBe('GitHub repo');
      expect(refineDocsQuery('GitHub', '公司 GitHub 代理怎么配置？')).toBe('GitHub proxy');
      expect(refineDocsQuery('GitHub proxy', '我想了解授权协议')).toBe('GitHub proxy');
    });
  }
});
