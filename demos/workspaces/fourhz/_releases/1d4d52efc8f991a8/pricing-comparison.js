import {getLocale} from './i18n.js';
import {siteCurrency} from './site-currency.js';

const L = (zh, en) => getLocale() === 'zh-CN' ? zh : en;

const pricing = {
  asr: [
    {
      name: ['4Hz Spectrum', '4Hz Spectrum'],
      description: ['将语音转换为文字，支持实时、预录音和同步调用。', "Speech-to-text for realtime, pre-recorded and synchronous requests."],
      service: 'live_asr',
      unit: [' / 小时', ' / hour']
    }
  ],
  detection: [
    {
      name: ['AI 生成语音检测', 'Audio Deepfake Detection'],
      description: ['检测音频中的 AI 生成语音迹象。', 'Check audio for signs of AI-generated speech.'],
      service: 'audio_detection',
      unit: [' / 次', ' / detection']
    }
  ],
  addons: [
    {
      name: ['指定说话人语音识别', 'Target Speech Recognition'],
      description: ['聚焦指定说话人的语音转写。', 'Focus transcription on one designated speaker.'],
      service: 'target_asr',
      unit: [' / 小时', ' / hour']
    },
    {
      name: ['说话人分离', 'Speaker diarization'],
      description: ['区分多人发言并标记说话人。', 'Separate speakers and label their speech.'],
      service: 'speaker_diarization',
      unit: [' / 小时', ' / hour']
    },
    {
      name: ['情绪标签', 'Emotion labels'],
      description: ['识别语音中的情绪倾向。', 'Identify emotional tone in speech.'],
      service: 'emotion_labels',
      unit: [' / 小时', ' / hour']
    },
    {
      name: ['情绪描述', 'Emotion descriptions'],
      description: ['以自然语言描述声音中的情绪。', 'Describe emotion in audio with natural language.'],
      service: 'tone_description',
      unit: [' / 小时', ' / hour']
    }
  ]
};

function rateRow(row) {
  return `<tr><th scope="row" class="billing-rate-name"><strong>${L(...row.name)}</strong><span>${L(...row.description)}</span></th><td class="billing-rate-value" data-label="${L('单价', 'Rate')}"><span data-public-rate="${row.service}">${L('正在获取价格…','Loading rates…')}</span></td></tr>`;
}

function pricingBlock(id, title, description, label, rows) {
  return `<section class="billing-pricing-block billing-pricing-block-${id}" aria-labelledby="billing-pricing-${id}"><div class="billing-pricing-block-head"><h2 id="billing-pricing-${id}">${L(...title)}</h2><p>${L(...description)}</p></div><table class="billing-rate-table"><thead><tr><th scope="col">${L(...label)}</th><th scope="col">${L('单价', 'Rate')}</th></tr></thead><tbody>${rows.map(rateRow).join('')}</tbody></table></section>`;
}

function costExamples(){
 const examples=[['standard',['60 分钟普通转写','60 minutes of transcription'],['一次预录音任务','One pre-recorded task']],['target',['60 分钟指定说话人转写','60 minutes of target-speaker transcription'],['含基础转写，一次预录音任务','Includes base transcription; one pre-recorded task']],['detect',['100 次语音检测','100 speech detections'],['每次为符合接口限制的音频','Each clip meets the API input limits']]];
 const market=globalThis.FOURHZ_CONFIG?.region==='cn'?L('国内站','China site'):L('海外站','Global site');
 return `<section class="billing-cost-examples" aria-labelledby="billing-examples-title"><h2 id="billing-examples-title">${L('常见用量，大概花多少？','What could typical usage cost?')}</h2><p class="billing-example-market">${market} · ${siteCurrency()} · ${L('与上方定价同步','Uses the rates above')}</p><div class="billing-example-grid">${examples.map(([id,title,note])=>`<article><h3>${L(...title)}</h3><strong data-cost-example="${id}">${L('正在计算…','Calculating…')}</strong><p data-cost-rate="${id}">${L('正在获取计价依据…','Loading the applicable rate…')}</p><p>${L(...note)}</p></article>`).join('')}</div><p class="billing-example-note">${L('以本站当前公开报价计算，含公开最低消费。币种由站点决定，不随语言切换或进行汇率换算。最终费用以账户报价、优惠和实际用量为准。','Uses this site’s current public rates and minimum charges. Language does not change the settlement currency, and no currency conversion is applied. Account quotes, discounts and actual usage determine your final bill.')}</p></section>`;
}

export function pricingComparison() {
  return `<section class="billing-pricing" id="billing-pricing" aria-labelledby="billing-pricing-title"><div class="billing-pricing-head"><p class="fh-kicker">${L('定价', 'Pricing')}</p><h1 id="billing-pricing-title">${L('免费开始，按需扩展。', '<span class="billing-pricing-title-line">Free to start.</span> <span class="billing-pricing-title-line">Pricing built to grow.</span>')}</h1><p>${L('先免费体验，之后按实际用量付费。', 'Try it free, then pay for what you use.')}</p><div class="billing-pricing-actions"><a class="fh-button blue" href="#/console/keys">${L('免费体验 API', 'Try our API for free')}</a><a class="fh-button billing-contact-sales" href="mailto:contact@fourhz.ai">${L('联系销售', 'Contact sales')}</a></div></div><div class="billing-pricing-details"><p class="fh-kicker billing-pricing-kicker">${L('当前参考价格', 'Current reference rates')}</p>${pricingBlock('asr', ['语音转文字 API', 'Speech-to-Text API'], ['使用 4Hz Spectrum 将录音转写为文字，按实际处理的音频时长计费。', 'Transcribe recorded audio with 4Hz Spectrum, billed by processed audio duration.'], ['模型', 'Model'], pricing.asr)}${pricingBlock('addons', ['附加能力', 'Add-ons'], ['指定说话人语音识别与说话人分离的价格为基础转写之上的附加价格；其他能力按各自单价计费。', 'Target Speech Recognition and Speaker Diarization are priced as add-ons on top of base transcription. Other capabilities use their own rates.'], ['附加能力', 'Add-on'], pricing.addons)}${pricingBlock('detection', ['AI 生成语音检测', 'Audio Deepfake Detection'], ['独立的 AI 生成音频检测接口，按检测次数计费。', 'Standalone AI-generated audio detection, billed per detection.'], ['接口', 'API'], pricing.detection)}${/* 费用示例暂不展示，保留实现：costExamples() */ ''}<p class="billing-pricing-disclaimer">${L('以上均为参考单价。实际结算价格、最低消费和适用范围以账户报价及有效优惠券为准。', 'These are reference rates. Your account quote and eligible coupons determine effective prices, minimum charges and availability.')}</p></div></section>`;
}
