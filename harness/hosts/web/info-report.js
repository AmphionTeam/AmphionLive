const MAIN = 'AmphionLive-1.0-9B';

// Figure 1 (teaser_comparison.pdf, AmphionLive Technical Report) supplies the values and † marks.
const BENCHMARKS = [
  {title: 'info.turnLatency', max: 4, digits: 2, entries: [
    [MAIN, 1.00], ['StepAudio 3 Realtime', 1.57], ['Qwen-Audio-3.1-RT Plus', 1.24], ['SeedDuplex', 1.60],
    ['GPT-Live-1', 1.20], ['Fun-Audio-Chat-8B', 2.23], ['Gander', 3.38], ['Realtime-Venus-Audio', 2.58], ['VoiceChat-11B', .85],
  ]},
  {title: 'info.toolPass', max: 80, digits: 0, entries: [
    [MAIN, 52], ['StepAudio 3 Realtime', 62], ['Qwen-Audio-3.1-RT Plus', 49], ['SeedDuplex†', 60],
    ['Fun-Audio-Chat-8B', 57], ['Realtime-Venus-Audio†', 42], ['VoiceChat-11B', 35],
  ]},
  {title: 'info.tau2', max: 80, digits: 1, entries: [
    [MAIN, 52.7], ['Grok Voice 3.0†', 71.6], ['GPT-Live-1 (Sol)†', 59.3], ['Qwen-Audio-3.0-RT Plus†', 54.6],
    ['Eleven Realtime v1 Mini†', 46.8], ['Qwen-Audio-3.0-RT Flash†', 35.9], ['Gemini 3.8 Live†', 30.1], ['VoiceChat-11B', 18.7],
  ]},
  {title: 'info.tauStandalone', max: 30, digits: 1, entries: [
    [MAIN, 23.4], ['StepAudio 3 Realtime', 24.1], ['Fun-Audio-Chat-8B', 19.1], ['Gander', 13.3],
    ['Realtime-Venus-Audio', 8.6], ['VoiceChat-11B', 4.0],
  ]},
];

const CHANNELS = [
  ['user', 'info.user', 'session-user'],
  ['asst', 'info.assistant', 'session-voice'],
  ['backend', 'info.backend', 'session-backend'],
  ['events', 'info.events', 'session-filler'],
];

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderBenchmarks(root, t) {
  for (const {title, max, digits, entries} of BENCHMARKS) {
    const panel = element('section', 'benchmark-panel');
    panel.append(element('h4', '', t(title)));
    const data = element('dl', 'benchmark-data');
    for (const [name, value] of entries) {
      const row = element('div', 'benchmark-row');
      if (name === MAIN) row.dataset.amphion = 'true';
      const measure = element('dd', 'benchmark-measure');
      const bar = element('span', 'benchmark-bar');
      bar.style.setProperty('--benchmark-width', `${value / max * 100}%`);
      bar.setAttribute('aria-hidden', 'true');
      measure.append(bar, element('span', 'benchmark-value', value.toFixed(digits)));
      row.append(element('dt', 'benchmark-name', name), measure);
      data.append(row);
    }
    panel.append(data);
    root.append(panel);
  }
}

/** The source's audio and annotated tracks share a playback clock. */
export async function loadReportSample(root, t) {
  const status = root.querySelector('.sample-status');
  const audio = root.querySelector('audio');
  const rows = root.querySelector('.sample-tracks');
  const detail = root.querySelector('.sample-detail');
  const clock = root.querySelector('.sample-clock');
  const source = 'info-assets/emiliaduplex-s06';
  try {
    const response = await fetch(`${source}.json`);
    if (!response.ok) throw new Error(response.statusText);
    const {segments, events, duration} = await response.json();
    attachSampleTimeline({audio, rows, detail, clock, segments, events, duration, t});
    status.hidden = true;
  } catch {
    status.textContent = t('info.sampleUnavailable');
    return;
  }
  try {
    const response = await fetch(`${source}.m4a`);
    if (!response.ok) throw new Error(response.statusText);
    audio.src = URL.createObjectURL(new Blob([await response.arrayBuffer()], {type: 'audio/mp4'}));
    audio.hidden = false;
  } catch {
    status.textContent = t('info.sampleAudioUnavailable');
    status.hidden = false;
  }
}

function attachSampleTimeline({audio, rows, detail, clock, segments, events, duration, t}) {
  const markers = [];
  const percent = time => `${time / duration * 100}%`;
  const formatted = time => `${time.toFixed(2)} s`;
  let queuedSeek;
  const text = detail.querySelector('.sample-selection');
  const speech = segments.filter(segment => segment.text).sort((a, b) => a.start - b.start);
  const showDetail = value => {
    if (text.textContent !== value) text.textContent = value;
    detail.hidden = false;
  };
  const followPlayback = () => {
    const time = Math.min(audio.currentTime, duration);
    drawClock(time);
    if (audio.paused || !speech.length) return;
    const active = speech.filter(({start, end}) => time >= start && time < end);
    const lines = active.length ? active : [speech.findLast(({start}) => start <= time) ?? speech[0]];
    showDetail(lines.map(({start, text}) => `${formatted(start)} · ${text}`).join('\n'));
  };
  const drawClock = time => {
    rows.style.setProperty('--sample-cursor', percent(time));
    clock.textContent = `${formatted(time)} / ${formatted(duration)}`;
    for (const [button, start, end] of markers) button.classList.toggle('is-current', time >= start && time < end);
  };
  const eventsByTime = new Map();
  for (const event of events) {
    const labels = eventsByTime.get(event.t) ?? [];
    labels.push(event.label);
    eventsByTime.set(event.t, labels);
  }
  for (const [channel, label, palette] of CHANNELS) {
    const track = element('div', `sample-track ${palette}`);
    for (const {start, end, text: transcript, label: eventLabel} of channel === 'events'
      ? [...eventsByTime].map(([time, labels]) => ({start: time, end: time, label: labels.join(' · ')}))
      : segments.filter(segment => segment.ch === channel)) {
      const name = eventLabel ?? transcript;
      const marker = element('button', eventLabel ? 'sample-marker' : 'sample-span', end - start >= 2 ? formatted(start) : '');
      marker.type = 'button';
      marker.style.setProperty('--sample-start', percent(start));
      marker.style.setProperty('--sample-span', percent(end - start));
      marker.setAttribute('aria-label', `${formatted(start)} · ${name}`);
      marker.title = `${formatted(start)} · ${name}`;
      marker.addEventListener('click', () => {
        if (audio.readyState > 0) audio.currentTime = start;
        else queuedSeek = start;
        showDetail(`${formatted(start)} · ${name}`);
        drawClock(start);
      });
      track.append(marker);
      markers.push([marker, start, eventLabel ? start + .25 : end]);
    }
    rows.append(element('span', 'sample-track-label', t(label)), track);
  }
  rows.append(element('span', 'sample-cursor'));
  drawClock(0);
  audio.addEventListener('loadedmetadata', () => {
    if (queuedSeek !== undefined) audio.currentTime = queuedSeek;
  });
  audio.addEventListener('play', followPlayback);
  audio.addEventListener('timeupdate', followPlayback);
  audio.addEventListener('seeking', followPlayback);
}
