# 4Hz Pricing

4Hz charges against account balance based on server-measured usage. Effective unit rates, minimum charges, units and dates depend on the account's applicable quote and eligible coupons; they may vary by service, model, processing mode, region and currency. This document does not assert a universal price.

## Published reference rates

These are full USD service rates from the public [price list](https://portal.fourhz.ai/api/pricing). The [pricing page](/#/billing) shows target-speaker and diarization add-on differences above base transcription. These are not account-specific quotes.

| Capability | USD reference rate |
| --- | --- |
| 4Hz Spectrum (`fourhz-spectrum`) | $0.20 / hour |
| Target Speech Recognition (`target_asr`) | $0.30 / hour |
| Speaker diarization (`speaker_diarization`) | $0.28 / hour |
| Sentiment labels (`emotion_labels`) | $0.03 / hour |
| Sentiment descriptions (`tone_description`) | $0.30 / hour |
| Audio deepfake detection | $0.03 / detection |

## Billing basis

Cost = max(service minimum, measured usage × effective unit price). Charges use the account's settlement currency. Browser recording time, waiting time and local task counts are not the server's billing record. USD and CNY are not added together or converted at an assumed rate.

| Service | Model or mode | Billing basis |
| --- | --- | --- |
| Speech-to-Text API | `fourhz-spectrum` | Measured audio duration; realtime, pre-recorded and synchronous requests use their applicable rates. |
| Diarization and identification | `fourhz-focus` | Measured usage for the selected service; do not assume the standard ASR rate. |
| Target-speaker transcription | `fourhz-focus` | Use recorded processing usage; do not infer charges from output text length. |
| Sentiment Analysis | SEC / SER / E2V | Measured audio usage at the applicable service rate. |
| Voiceprint enrollment and management | Speaker enrollment | Check the applicable quote for the operation. |

## Coupons and usage

An eligible coupon's model price takes precedence. If it does not apply, the enabled model default or service standard rate applies. Audio already received or processed may still be billed after a realtime disconnect. Resubmission can create a new task and additional charges.

After signing in, review usage, orders, balance and top-up status in the console. Consult the current account and [billing page](/#/billing) for applicable quotes, trial terms and details.
