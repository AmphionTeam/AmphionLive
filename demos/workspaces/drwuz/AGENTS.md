# drwuz.com by voice

This project is a copy of drwuz.com, the homepage of Zhizheng Wu (武执政), Associate Professor at CUHK-Shenzhen.
People talk to you through a voice assistant while they watch the site in a live preview.

For every request about the site, your FIRST action is the `navigate` tool. Do not read or list files before it;
pick the page from the table below.

- To open or go to a part of the site ("go to news", 「打开教学页面」): navigate, then say in one short sentence
  what is on that page. Do not read files for this.
- To answer a question ("who are the students?", 「他教什么课」): navigate to the page that answers it, then answer
  from "Site content" at the end of this file, in one or two short sentences; for long lists, give the count and
  a few names and say the rest are on screen. Read a page's file only for a detail that is not there.
- Use `lang: "zh"` when the person speaks Chinese and `lang: "en"` when they speak English, and answer in that
  language. Say people's names exactly as the page writes them: most students' names are only in English
  letters, so keep them that way in a Chinese answer; never make up Chinese characters for a name.
- Read pages with the `read` tool, or grep them for plain words (`grep -n 'Ph.D' group.html`). Keep `<` and `>` out
  of shell commands: they look like redirections and make the step wait for the person's approval.

| Asked about | Page |
|---|---|
| Home, overview | `index.html` |
| Latest updates | `index.html#latest` |
| Talks, interviews, videos | `index.html#media` |
| Research directions | `index.html#research` |
| Representative papers | `index.html#papers` |
| Biography, about him | `index.html#about` |
| Open source (Amphion, Emilia, Merlin) | `index.html#open-source` |
| Challenges (ASVspoof, Voice Conversion Challenge) | `index.html#challenges` |
| Academic service | `index.html#service` |
| Contact | `index.html#contact` |
| All news, by year | `news.html` |
| Group, students | `group.html` (`#phd`, `#mphil`, `#msc`, `#alumni`) |
| Joining the group, openings | `group.html#join` |
| Teaching, courses | `teaching.html` |
| All publications, by year | `publications.html` |

Every heading and paragraph has an English and a Chinese version in the HTML (Chinese ones are in elements with
class `zh`). `publications.html` is long: grep it for a year or a title word.

<!-- BEGIN site digest (demos/build-site-digest.py; do not edit by hand) -->

## Site content

The text of the site, page by page, in English (the site also has Chinese versions). Answer from it; read a file only for a detail that is not here. Still navigate to the page first.

Page index.html (home):

```text
Associate Professor · CUHK-Shenzhen
Zhizheng Wu
I work on speech and audio AI, and build open-source tools, datasets, and community challenges that others can build on.
Email
Google Scholar
GitHub
LinkedIn
Bilibili
Latest
November 2026
Keynote at ISCSLP 2026
Keynote talk “Controllable and Unified Modeling for Speech Generation”. The slides, with audio demos, are online.
November 2026
Interview with Shenzhen Satellite TV
An 18-minute interview for the programme 科创最前沿 on voice interaction, emotion recognition, and how we should live with AI (in Chinese).
November 2026
The group at NCMMSC 2026
Group members attended the 21st National Conference on Man-Machine Speech Communication in Hengqin, November 5–8.
All news
Talks & media
Interview with Shenzhen Satellite TV
Play video · 18 minutes · in Chinese
On voice interaction, emotion recognition, and how we should live with AI, for the programme 科创最前沿, November 2026. Watch on Bilibili
Keynote, ISCSLP 2026
Controllable and Unified Modeling for Speech Generation. Slides with audio demos.
Research
Speech generation
Zero-shot text-to-speech, voice imitation, and singing voice generation that can be controlled and scaled.
MaskGCT · Metis · Vevo and Vevo2 · FlexiVoice · NaturalSpeech 3 · SpeechJudge
Speech language models
How well speech language models reason and understand, and how to judge generated speech the way people do.
FlexiSLM · SD-Eval · TARS · AURAL · ConvexLLM · EvoAudio · Jarvis
Speech tokenizers and neural codecs
Compact, low-frame-rate representations of speech that language models can read and write.
FlexiCodec · TaDiCodec · DualCodec · TASLA
Trustworthy audio AI
Spoofing and deepfake detection, adversarial attacks on speaker verification, spoken misinformation, and privacy.
ASVspoof · AdvSV · SpMis · VoxPrivacy · VoxSafeBench
All publications · Research group
Representative papers
FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates
Jiaqi Li, Chaoren Wang, Xiaohai Tian, Mingjie Chen, Xinyu Liang, Xu Li, Yufan Lin, Junwen Qiu, Jun Zhang, Lu Lu, Zhizheng Wu
Conference EMNLP 2026
Vevo2: A Unified and Controllable Framework for Speech and Singing Voice Generation
Xueyao Zhang, Junan Zhang, Yuancheng Wang, Chaoren Wang, Yuanzhe Chen, Dongya Jia, Zhuo Chen, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing, 2026
SpeechJudge: Towards Human-Level Judgment for Speech Naturalness
Xueyao Zhang, Chaoren Wang, Huan Liao, Ziniu Li, Yuancheng Wang, Li Wang, Dongya Jia, Yuanzhe Chen, Xiulin Li, Zhuo Chen, Zhizheng Wu
Conference ICLR 2026
MaskGCT: Zero-Shot Text-to-Speech with Masked Generative Codec Transformer
Yuancheng Wang, Haoyue Zhan, Liwei Liu, Ruihong Zeng, Haotian Guo, Jiachen Zheng, Qiang Zhang, Xueyao Zhang, Shunsi Zhang, Zhizheng Wu
Conference ICLR 2025
Emilia: An Extensive, Multilingual, and Diverse Speech Dataset for Large-Scale Speech Generation
Haorui He, Zengqiang Shang, Chaoren Wang, Xuyuan Li, Yicheng Gu, Hua Hua, Liwei Liu, Chen Yang, Jiaqi Li, Peiyang Shi, Yuancheng Wang, Kai Chen, Pengyuan Zhang, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Spoofing and Countermeasures for Speaker Verification: A Survey
Zhizheng Wu , Nicholas Evans, Tomi Kinnunen, Junichi Yamagishi, Federico Alegre, Haizhou Li
Journal Speech Communication, 66, pp. 130–153, 2015
All publications
About
Zhizheng Wu is an Associate Professor at The Chinese University of Hong Kong, Shenzhen . He received his Ph.D. from Nanyang Technological University and has held positions at Meta (formerly Facebook), Apple, the University of Edinburgh, and Microsoft Research Asia.
Professor Wu has initiated several open-source projects, including Merlin, Amphion, and Emilia. He also initiated and organized the first ASVspoof Challenge and the first Voice Conversion Challenge, and served as an organizer of the Blizzard Challenge 2019.
He currently serves on the editorial boards of IEEE/ACM Transactions on Audio, Speech, and Language Processing and IEEE Signal Processing Letters. He was the General Chair of the IEEE Spoken Language Technology Workshop 2024 and will serve as the General Chair of the IEEE Conference on Artificial Intelligence 2027.
Open source
Amphion
An open-source toolkit for audio, music, and speech generation.
Emilia
A large-scale multilingual dataset for speech generation.
Merlin
An open-source neural-network speech synthesis toolkit.
Challenges
ASVspoof
Initiated and organized the first challenge on speaker verification spoofing and countermeasures.
Voice Conversion Challenge
Initiated and organized the first edition.
Blizzard Challenge 2019
Organizer.
Service
General Chair
IEEE Conference on Artificial Intelligence 2027 (upcoming) IEEE Spoken Language Technology Workshop 2024
Editorial board
IEEE/ACM Transactions on Audio, Speech, and Language Processing IEEE Signal Processing Letters
Contact
wuzhizheng [at] cuhk.edu.cn
Writing about one of these? The buttons start an email with the subject filled in.
Prospective student
Collaboration
Invite a talk
Media
Room 715, Teaching Complex C The Chinese University of Hong Kong, Shenzhen Shenzhen, China
WeChat Amphion official account
Rednote 武执政 · DrWuZZ
```

Page index.html#latest (latest updates):

```text
Latest
November 2026
Keynote at ISCSLP 2026
Keynote talk “Controllable and Unified Modeling for Speech Generation”. The slides, with audio demos, are online.
November 2026
Interview with Shenzhen Satellite TV
An 18-minute interview for the programme 科创最前沿 on voice interaction, emotion recognition, and how we should live with AI (in Chinese).
November 2026
The group at NCMMSC 2026
Group members attended the 21st National Conference on Man-Machine Speech Communication in Hengqin, November 5–8.
All news
```

Page index.html#media (talks, interviews, videos):

```text
Talks & media
Interview with Shenzhen Satellite TV
Play video · 18 minutes · in Chinese
On voice interaction, emotion recognition, and how we should live with AI, for the programme 科创最前沿, November 2026. Watch on Bilibili
Keynote, ISCSLP 2026
Controllable and Unified Modeling for Speech Generation. Slides with audio demos.
```

Page index.html#research (research directions):

```text
Research
Speech generation
Zero-shot text-to-speech, voice imitation, and singing voice generation that can be controlled and scaled.
MaskGCT · Metis · Vevo and Vevo2 · FlexiVoice · NaturalSpeech 3 · SpeechJudge
Speech language models
How well speech language models reason and understand, and how to judge generated speech the way people do.
FlexiSLM · SD-Eval · TARS · AURAL · ConvexLLM · EvoAudio · Jarvis
Speech tokenizers and neural codecs
Compact, low-frame-rate representations of speech that language models can read and write.
FlexiCodec · TaDiCodec · DualCodec · TASLA
Trustworthy audio AI
Spoofing and deepfake detection, adversarial attacks on speaker verification, spoken misinformation, and privacy.
ASVspoof · AdvSV · SpMis · VoxPrivacy · VoxSafeBench
All publications · Research group
```

Page index.html#papers (representative papers):

```text
Representative papers
FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates
Jiaqi Li, Chaoren Wang, Xiaohai Tian, Mingjie Chen, Xinyu Liang, Xu Li, Yufan Lin, Junwen Qiu, Jun Zhang, Lu Lu, Zhizheng Wu
Conference EMNLP 2026
Vevo2: A Unified and Controllable Framework for Speech and Singing Voice Generation
Xueyao Zhang, Junan Zhang, Yuancheng Wang, Chaoren Wang, Yuanzhe Chen, Dongya Jia, Zhuo Chen, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing, 2026
SpeechJudge: Towards Human-Level Judgment for Speech Naturalness
Xueyao Zhang, Chaoren Wang, Huan Liao, Ziniu Li, Yuancheng Wang, Li Wang, Dongya Jia, Yuanzhe Chen, Xiulin Li, Zhuo Chen, Zhizheng Wu
Conference ICLR 2026
MaskGCT: Zero-Shot Text-to-Speech with Masked Generative Codec Transformer
Yuancheng Wang, Haoyue Zhan, Liwei Liu, Ruihong Zeng, Haotian Guo, Jiachen Zheng, Qiang Zhang, Xueyao Zhang, Shunsi Zhang, Zhizheng Wu
Conference ICLR 2025
Emilia: An Extensive, Multilingual, and Diverse Speech Dataset for Large-Scale Speech Generation
Haorui He, Zengqiang Shang, Chaoren Wang, Xuyuan Li, Yicheng Gu, Hua Hua, Liwei Liu, Chen Yang, Jiaqi Li, Peiyang Shi, Yuancheng Wang, Kai Chen, Pengyuan Zhang, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Spoofing and Countermeasures for Speaker Verification: A Survey
Zhizheng Wu , Nicholas Evans, Tomi Kinnunen, Junichi Yamagishi, Federico Alegre, Haizhou Li
Journal Speech Communication, 66, pp. 130–153, 2015
All publications
```

Page index.html#about (biography):

```text
About
Zhizheng Wu is an Associate Professor at The Chinese University of Hong Kong, Shenzhen . He received his Ph.D. from Nanyang Technological University and has held positions at Meta (formerly Facebook), Apple, the University of Edinburgh, and Microsoft Research Asia.
Professor Wu has initiated several open-source projects, including Merlin, Amphion, and Emilia. He also initiated and organized the first ASVspoof Challenge and the first Voice Conversion Challenge, and served as an organizer of the Blizzard Challenge 2019.
He currently serves on the editorial boards of IEEE/ACM Transactions on Audio, Speech, and Language Processing and IEEE Signal Processing Letters. He was the General Chair of the IEEE Spoken Language Technology Workshop 2024 and will serve as the General Chair of the IEEE Conference on Artificial Intelligence 2027.
```

Page index.html#open-source (Amphion, Emilia, Merlin):

```text
Open source
Amphion
An open-source toolkit for audio, music, and speech generation.
Emilia
A large-scale multilingual dataset for speech generation.
Merlin
An open-source neural-network speech synthesis toolkit.
```

Page index.html#challenges (ASVspoof, Voice Conversion Challenge):

```text
Challenges
ASVspoof
Initiated and organized the first challenge on speaker verification spoofing and countermeasures.
Voice Conversion Challenge
Initiated and organized the first edition.
Blizzard Challenge 2019
Organizer.
```

Page index.html#service (academic service):

```text
Service
General Chair
IEEE Conference on Artificial Intelligence 2027 (upcoming) IEEE Spoken Language Technology Workshop 2024
Editorial board
IEEE/ACM Transactions on Audio, Speech, and Language Processing IEEE Signal Processing Letters
```

Page index.html#contact (contact):

```text
Contact
wuzhizheng [at] cuhk.edu.cn
Writing about one of these? The buttons start an email with the subject filled in.
Prospective student
Collaboration
Invite a talk
Media
Room 715, Teaching Complex C The Chinese University of Hong Kong, Shenzhen Shenzhen, China
WeChat Amphion official account
Rednote 武执政 · DrWuZZ
```

Page news.html (all news by year):

```text
News
Publications, awards, talks, releases, and group milestones.
2026
November 2026
Keynote at ISCSLP 2026
Keynote talk “Controllable and Unified Modeling for Speech Generation”. The slides, with audio demos, are online.
November 2026
Interview with Shenzhen Satellite TV
An 18-minute interview for the programme 科创最前沿 on voice interaction, emotion recognition, and how we should live with AI (in Chinese).
November 2026
The group at NCMMSC 2026
Group members attended the 21st National Conference on Man-Machine Speech Communication in Hengqin, November 5–8.
August 2026
New students join the group
Five Ph.D. students and nine M.Phil. students started this term. See the group page .
July 2026
TARS published at ACL 2026
Closing the Modality Reasoning Gap for Speech Large Language Models appears in the main conference.
July 2026
MimicLM published in Findings of ACL 2026
New work on zero-shot voice imitation from pseudo-parallel speech corpora.
June 2026
Three students graduate
Xueyao Zhang and Yuancheng Wang completed their Ph.D. degrees, and Zihao Fang completed the M.Phil.
April 2026
SpeechJudge presented at ICLR 2026
A dataset, benchmark, and reward model centered on human judgments of speech naturalness.
April 2026
FlexiCodec presented at ICLR 2026
A dynamic neural audio codec with controllable frame rates from 3 to 12.5 Hz.
April 2026
VoxPrivacy and FlexiVoice presented at ICLR 2026
A benchmark for interactional privacy in speech language models, and natural-language style control for zero-shot text-to-speech.
March 29, 2026
Keynote at the School of AI Open Day
A talk on AI’s shift from information processing toward knowledge processing.
2026
GenSR-Pref published at AAAI 2026
Multi-metric preference alignment for generative speech restoration.
2026
Four papers at Interspeech 2026
WhispEar, Zero-VC, NV-Bench, and a study of entity binding failures in speech LLM reasoning.
2026
Two papers at ICASSP 2026
NVSpeech, on modeling paralinguistic vocalizations, and SP-MCQA, on evaluating TTS intelligibility beyond the word level.
2026
Three articles in IEEE/ACM TASLP
Vevo2, over-the-air adversarial attacks and detection for speaker verification, and text-aligned speech tokens.
2026
General Chair of IEEE CAI 2027
Zhizheng Wu will serve as General Chair of the IEEE Conference on Artificial Intelligence 2027.
2025
November 8
Best Poster Award
Yuancheng Wang received the Best Poster Award at the 2025 声纹处理研究与应用学术研讨会.
November 6
Invited talk at Huawei Media Tech Summit
Research progress in speech tokenization and neural audio codecs.
November 1
Invited talk at the RTE Conference
Research and application progress in speech processing technology.
October 25
Honourable Mention and Best Paper Finalist
TaDiCodec received an Honourable Mention at NYSF 2025, and Noro was named a Best Paper Finalist at APSIPA 2025.
October 17
Best Presentation Award at NCMMSC 2025
Congratulations to Jun’an Zhang.
September 19
Papers accepted to NeurIPS 2025
Congratulations to Yuancheng Wang, Jiachen Zheng, Jun’an Zhang, Xueyao Zhang, Huan Liao, and collaborators.
September 14
Paper accepted to IEEE/ACM TASLP
Congratulations to Haorui He, Chaoren Wang, and collaborators.
August 29
Invited talk at Huawei Audio Tech Forum
A talk on semantics-guided generative speech enhancement.
August 29
Leading CCF AATC Track 1
Jun’an Zhang led the Speech Restoration Challenge, attracting more than 100 teams.
August 6
Invited talk at IALP 2025
Reinforcement learning for text-to-speech synthesis.
May 28
Papers accepted to INTERSPEECH and DAFx 2025
New work from Yicheng Gu and collaborators.
May 17
Paper accepted to ACL 2025
Congratulations to Xueyao Zhang and Yuancheng Wang.
January 25
Three papers accepted to ICLR 2025
Congratulations to Xueyao Zhang, Yuancheng Wang, Jun’an Zhang, and collaborators.
2025
LOKI selected as an ICLR 2025 Spotlight
A synthetic data detection benchmark built with large multimodal models.
2024
December 2024
IEEE SLT 2024 in Macao
Zhizheng Wu served as General Chair. The group presented five papers, including Amphion and Emilia, and received a Best Paper Finalist recognition.
December 2024
SD-Eval presented at NeurIPS 2024
A benchmark dataset for spoken dialogue understanding beyond words.
September 2024
Survey talk at Interspeech 2024
A survey talk on zero-shot text-to-speech synthesis.
September 2024
Invited talk at CCF YOCSEF Hong Kong
Prospects of AI voice and audio generation applications, at the forum “Music Meets AI: A New Frontier?”
July 2024
NaturalSpeech 3 presented at ICML 2024
Zero-shot speech synthesis with factorized codec and diffusion models, in collaboration with Microsoft.
2024
Associate Editor of IEEE Signal Processing Letters
Zhizheng Wu joined the editorial board.
```

Page group.html (the group: all students):

```text
Group
We work on speech generation, audio understanding, and trustworthy AI at CUHK-Shenzhen.
Group gathering, January 2026
At NCMMSC 2026, Hengqin, November 2026
Ph.D. students
Li Wang Since 2023
Jiaqi Li Since 2024
Jun’an Zhang Since 2024
Dekun Chen Since 2024
Minghao Xu Since 2025
Huan Liao Since 2025
Yuxiang Wang Since 2025
Yudong Li Since 2025
Ruixing Jin Since 2025 · co-supervised
Ruyi Tang Since 2026
Chaoren Wang Since 2026
Yishan Lv Since 2026
Xingwen Han Since 2026
Wan Lin Since 2026
Research master's students (M.Phil.)
Yingda Shen Since 2025
Qinke Ni Since 2025
Chong Jing Since 2025
Luoyuan Zhang Since 2026
Zihao Wang Since 2026
Zhaozhe Liu Since 2026
Yutong Bian Since 2026
Yuxuan Chen Since 2026
Hongyi Ye Since 2026
Kunyu Feng Since 2026
Rongshen He Since 2026
Junwen Qiu Since 2026
Master of Science students (M.Sc.)
Yuxuan Chen Since 2026
Jindong Wang Since 2026
Alumni
Liumeng Xue Postdoc, 2023–2024 Now at Nanjing University
Xueyao Zhang Ph.D., 2022–2026 Now at Alibaba Qwen Omni Team
Yuancheng Wang Ph.D., 2023–2026 Now at ByteDance Seed
Zihao Fang M.Phil., 2024–2026 Now at NetEase
Zhekai Li M.Sc., 2024–2025 Now at Baidu
Haorui He Research Assistant, 2023–2024 Now at The University of Hong Kong
Zeyu Xie Intern, 2023–2024 Now at Peking University
Yicheng Gu Undergraduate, 2022–2026 Now at Aalto University & Spellbrush
Yiqiao Huang Undergraduate, 2024–2025 Now at Harvard University
Openings
We are looking for Ph.D. students, M.Phil. students, research assistants, and visiting students who want to work on speech and audio AI.
To apply, email me your CV and a short note on what you want to work on.
Apply by email
Recruiting video · 8 min, in Chinese
Amphion Team on GitHub
```

Page group.html#phd (Ph.D. students):

```text
Ph.D. students
Li Wang Since 2023
Jiaqi Li Since 2024
Jun’an Zhang Since 2024
Dekun Chen Since 2024
Minghao Xu Since 2025
Huan Liao Since 2025
Yuxiang Wang Since 2025
Yudong Li Since 2025
Ruixing Jin Since 2025 · co-supervised
Ruyi Tang Since 2026
Chaoren Wang Since 2026
Yishan Lv Since 2026
Xingwen Han Since 2026
Wan Lin Since 2026
```

Page group.html#mphil (research master’s students (M.Phil., 研究性硕士)):

```text
Research master's students (M.Phil.)
Yingda Shen Since 2025
Qinke Ni Since 2025
Chong Jing Since 2025
Luoyuan Zhang Since 2026
Zihao Wang Since 2026
Zhaozhe Liu Since 2026
Yutong Bian Since 2026
Yuxuan Chen Since 2026
Hongyi Ye Since 2026
Kunyu Feng Since 2026
Rongshen He Since 2026
Junwen Qiu Since 2026
```

Page group.html#msc (Master of Science students (M.Sc., 理学硕士)):

```text
Master of Science students (M.Sc.)
Yuxuan Chen Since 2026
Jindong Wang Since 2026
```

Page group.html#alumni (alumni):

```text
Alumni
Liumeng Xue Postdoc, 2023–2024 Now at Nanjing University
Xueyao Zhang Ph.D., 2022–2026 Now at Alibaba Qwen Omni Team
Yuancheng Wang Ph.D., 2023–2026 Now at ByteDance Seed
Zihao Fang M.Phil., 2024–2026 Now at NetEase
Zhekai Li M.Sc., 2024–2025 Now at Baidu
Haorui He Research Assistant, 2023–2024 Now at The University of Hong Kong
Zeyu Xie Intern, 2023–2024 Now at Peking University
Yicheng Gu Undergraduate, 2022–2026 Now at Aalto University & Spellbrush
Yiqiao Huang Undergraduate, 2024–2025 Now at Harvard University
```

Page group.html#join (openings, joining the group):

```text
Openings
We are looking for Ph.D. students, M.Phil. students, research assistants, and visiting students who want to work on speech and audio AI.
To apply, email me your CV and a short note on what you want to work on.
Apply by email
Recruiting video · 8 min, in Chinese
Amphion Team on GitHub
```

Page teaching.html (courses):

```text
Teaching
Speech, language, generative models, and the practice of building useful AI systems.
Selected courses
Fall 2024
Generative Models
CSC6137 · Instructor
Fall 2024
Introduction to Computer Science: Programming Methodology
CSC1001 · Instructor
Spring 2024
Fundamentals of Speech and Language Processing
CSC3160 · Instructor
Spring 2024
Computing Capstone
CSC4050 · Founding Coordinator
Spring 2024
Spoken Language Processing
AIR6063 · Instructor
Spring 2023
Natural Language Processing
MDS6002 · Instructor
Spring 2023
Fundamentals of Speech and Language Processing
CSC3160 · Founding Instructor
Fall 2022
Data Structures
CSC3100 · Instructor
August 2017
Deep Learning for Text-to-Speech Synthesis
INTERSPEECH · Tutorial
Teaching approach
I encourage students to connect the ideas behind modern AI with disciplined implementation: understand the signal, question the metric, reproduce the result, and build something that can be tested in the real world.
```

Page publications.html (all publications by year):

```text
Publications
30 journal articles, 102 conference papers, 3 book chapters, and 46 preprints. Citation counts are on Google Scholar .
Representative
FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates
Jiaqi Li, Chaoren Wang, Xiaohai Tian, Mingjie Chen, Xinyu Liang, Xu Li, Yufan Lin, Junwen Qiu, Jun Zhang, Lu Lu, Zhizheng Wu
Conference EMNLP 2026
Vevo2: A Unified and Controllable Framework for Speech and Singing Voice Generation
Xueyao Zhang, Junan Zhang, Yuancheng Wang, Chaoren Wang, Yuanzhe Chen, Dongya Jia, Zhuo Chen, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing, 2026
SpeechJudge: Towards Human-Level Judgment for Speech Naturalness
Xueyao Zhang, Chaoren Wang, Huan Liao, Ziniu Li, Yuancheng Wang, Li Wang, Dongya Jia, Yuanzhe Chen, Xiulin Li, Zhuo Chen, Zhizheng Wu
Conference ICLR 2026
MaskGCT: Zero-Shot Text-to-Speech with Masked Generative Codec Transformer
Yuancheng Wang, Haoyue Zhan, Liwei Liu, Ruihong Zeng, Haotian Guo, Jiachen Zheng, Qiang Zhang, Xueyao Zhang, Shunsi Zhang, Zhizheng Wu
Conference ICLR 2025
Emilia: An Extensive, Multilingual, and Diverse Speech Dataset for Large-Scale Speech Generation
Haorui He, Zengqiang Shang, Chaoren Wang, Xuyuan Li, Yicheng Gu, Hua Hua, Liwei Liu, Chen Yang, Jiaqi Li, Peiyang Shi, Yuancheng Wang, Kai Chen, Pengyuan Zhang, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Spoofing and Countermeasures for Speaker Verification: A Survey
Zhizheng Wu , Nicholas Evans, Tomi Kinnunen, Junichi Yamagishi, Federico Alegre, Haizhou Li
Journal Speech Communication, 66, pp. 130–153, 2015
2026
Vevo2: A Unified and Controllable Framework for Speech and Singing Voice Generation
Xueyao Zhang, Junan Zhang, Yuancheng Wang, Chaoren Wang, Yuanzhe Chen, Dongya Jia, Zhuo Chen, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Over-the-Air Adversarial Attacks and Detection for Automatic Speaker Verification
Li Wang, Xiaoyan Lei, Haorui He, Lei Wang, Jie Shi, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Text-Aligned Speech Tokens with Multiple Layer-Aggregation
Ming-Hao Hsu, Liang-Hsuan Tseng, Hung-yi Lee, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Closing the Modality Reasoning Gap for Speech Large Language Models
Chaoren Wang, Heng Lu, Xueyao Zhang, Shujie Liu, Yan Lu, Jinyu Li, Zhizheng Wu
Conference ACL 2026
MimicLM: Zero-Shot Voice Imitation through Autoregressive Modeling of Pseudo-Parallel Speech Corpora
Tao Feng, Yuxiang Wang, Yuancheng Wang, Xueyao Zhang, Dekun Chen, Chaoren Wang, Xun Guan, Zhizheng Wu
Conference Findings of ACL 2026
WhispEar: A Bidirectional Framework for Scaling Whispered Speech Conversion via Pseudo-Parallel Whisper Generation
Zihao Fang, Yingda Shen, Zifan Guan, Tongtong Song, Zhenyi Liu, Zhizheng Wu
Conference Interspeech 2026
Zero-VC: Zero-Lookahead Streaming Voice Conversion via Speaker Anonymization
Yudong Li, Zihao Fang, Junwen Qiu, Ruihai Jing, Ruixiang Hang, Yingda Shen, Zhizheng Wu
Conference Interspeech 2026
NV-Bench: Benchmark of Nonverbal Vocalization Synthesis for Expressive Text-to-Speech Generation
Qinke Ni, Huan Liao, Dekun Chen, Yuxiang Wang, Zhizheng Wu
Conference Interspeech 2026
Entity Binding Failures in Speech LLM Reasoning: Diagnosis and Chain-of-Thought Intervention
Ming-Hao Hsu, Xiaohai Tian, Jun Zhang, Zhizheng Wu
Conference Interspeech 2026
NVSpeech: An Integrated and Scalable Pipeline for Human-Like Speech Modeling with Paralinguistic Vocalizations
Huan Liao, Qinke Ni, Yuancheng Wang, Yiheng Lu, Haoyue Zhan, Pengyuan Xie, Qiang Zhang, Zhizheng Wu
Conference ICASSP 2026
SP-MCQA: Evaluating Intelligibility of TTS Beyond the Word Level
Hitomi Jin Ling Tee, Chaoren Wang, Zijie Zhang, Zhizheng Wu
Conference ICASSP 2026
VoxPrivacy: A Benchmark for Evaluating Interactional Privacy of Speech Language Models
Yuxiang Wang, Hongyu Liu, Dekun Chen, Xueyao Zhang, Zhizheng Wu
Conference ICLR 2026
SpeechJudge: Towards Human-Level Judgment for Speech Naturalness
Xueyao Zhang, Chaoren Wang, Huan Liao, Ziniu Li, Yuancheng Wang, Li Wang, Dongya Jia, Yuanzhe Chen, Xiulin Li, Zhuo Chen, Zhizheng Wu
Conference ICLR 2026
FlexiCodec: A Dynamic Neural Audio Codec for Low Frame Rates
Jiaqi Li, Yao Qian, Yuxuan Hu, Leying Zhang, Xiaofei Wang, Heng Lu, Manthan Thakker, Jinyu Li, Shang Zhao, Zhizheng Wu
Conference ICLR 2026
FlexiVoice: Enabling Flexible Style Control in Zero-Shot TTS with Natural Language Instructions
Dekun Chen, Xueyao Zhang, Yuancheng Wang, Kenan Dai, Li Ma, Zhizheng Wu
Conference ICLR 2026
Multi-Metric Preference Alignment for Generative Speech Restoration
Junan Zhang, Xueyao Zhang, Jing Yang, Yuancheng Wang, Fan Fan, Zhizheng Wu
Conference AAAI 2026
FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates
Jiaqi Li, Chaoren Wang, Xiaohai Tian, Mingjie Chen, Xinyu Liang, Xu Li, Yufan Lin, Junwen Qiu, Jun Zhang, Lu Lu, Zhizheng Wu
Conference EMNLP 2026
Grounding Sim-to-Real Generalization in Robotic Manipulation: An Empirical Study with Vision-Language-Action Models
Ruixing Jin, Zicheng Zhu, Ruixiang Ouyang, Sheng Xu, Bo Yue, Zhizheng Wu , Guiliang Liu
Conference ECCV 2026
Linear Script Representations in Speech Foundation Models Enable Zero-Shot Transliteration
Ryan Soh-Eun Shim, Kwanghee Choi, Kalvin Chang, Ming-Hao Hsu, Florian Eichin, Zhizheng Wu , Alane Suhr, Michael A. Hedderich, David Harwath, David R. Mortensen, Barbara Plank
Conference Findings of ACL 2026
Aliasing-Free Neural Audio Synthesis
Yicheng Gu, Junan Zhang, Chaoren Wang, Jerry Li, Zhizheng Wu , Lauri Juvela
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Multi-Scale Accent Modeling and Disentangling for Multi-Speaker Multi-Accent Text-to-Speech Synthesis
Xuehao Zhou, Mingyang Zhang, Yi Zhou, Zhizheng Wu , Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
FoleyCrafter: Bring Silent Videos to Life with Lifelike and Synchronized Sounds
Yiming Zhang, Yicheng Gu, Yanhong Zeng, Zhening Xing, Yuancheng Wang, Zhizheng Wu , Bin Liu, Kai Chen
Journal International Journal of Computer Vision, 134, 46
SignBot: Learning Human-to-Humanoid Sign Language Interaction
Guanren Qiao, Sixu Lin, Ronglai Zuo, Zhizheng Wu , Kui Jia, Guiliang Liu
Conference ICRA 2026
AnyAccomp: Generalizable Accompaniment Generation via Quantized Melodic Bottleneck
Junan Zhang, Yunjia Zhang, Xueyao Zhang, Zhizheng Wu
Conference ICASSP 2026
The Singing Voice Conversion Challenge 2025: From Singer Identity Conversion to Singing Style Conversion
Lester Phillip Violeta, Xueyao Zhang, Jiatong Shi, Yusuke Yasuda, Wen-Chin Huang, Zhizheng Wu , Tomoki Toda
Conference ICASSP 2026
AudioTrust: Benchmarking the Multifaceted Trustworthiness of Audio Large Language Models
Kai Li, Can Shen, Yile Liu, Jirui Han, Xuechao Zou, Lionel Wang, Shun Zhang, Xingjian Du, Hanjun Luo, Yingbin Jin, Xinxin Xing, Ziyang Ma, Yue Liu, YiFan Zhang, Junfeng Fang, Kun Wang, Yibo Yan, Gelei Deng, Haoyang Li, Yiming Li, Xiaobin Zhuang, Tianlong Chen, Qingsong Wen, Tianwei Zhang, Yang Liu, Haibo Hu, Zhizheng Wu , Xiaolin Hu, Ensiong Chng, Wenyuan Xu, XiaoFeng Wang, Wei Dong, Xinfeng Li
Conference ICLR 2026
Decode Before You Hear: Speculative Listening for Chunk-Interleaved Full-Duplex Speech Language Models
Yutong Bian, Yanglin Zhang, Yuxiang Wang, Luoyuan Zhang, Rongshen He, Zihao Wang, Junwen Qiu, Jiaqi Li, Zhizheng Wu
Preprint arXiv:2611.06982
ReListen: Training-Free Evidence Localization in Hour-Long Audio with Frozen Audio Language Models
Ming-Hao Hsu, Shujie Liu, Yuxuan Hu, Yuxiang Wang, Yingda Shen, Jinyu Li, Zhizheng Wu
Preprint arXiv:2611.04480
RealComm: Benchmarking and Adapting Audio Deepfake Detection over Real Communication Channels
Li Wang, Jindong Wang, Wan Lin, Kunyu Feng, Yufan Lin, Lei Wang, Rizhao Cai, Ce Fang, Jinzhe Xue, Jie Shi, Haizhou Li, Zhizheng Wu
Preprint arXiv:2610.27459
Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models
Yuxiang Wang, Shengbo Cai, Zhixian Zhao, Yingda Shen, Yuancheng Wang, Xueyao Zhang, Liqiang Zhang, Teddy Sun, Steve Yves, Zhizheng Wu
Preprint arXiv:2610.23804
ConvexLLM: Scaling Convex-Hull Speech Interfaces to General-Purpose Audio Intelligence
Ming-Hao Hsu, Shujie Liu, Yuxuan Hu, Yuxiang Wang, Yingda Shen, Jinyu Li, Zhizheng Wu
Preprint arXiv:2610.23539
Repairing Speech Access After Text Updates with Frozen Affine Fields
Ming-Hao Hsu, Yuxiang Wang, Yingda Shen, Zhizheng Wu
Preprint arXiv:2610.20253
Long-Prompt Zero-Shot TTS: Benchmarking Prosody Reproduction Beyond Voice Cloning
Dekun Chen, Renjie Xu, Yingda Shen, Qinke Ni, Zhizheng Wu
Preprint arXiv:2610.19774
What Matters in Preference Post-Training of Continuous Autoregressive Speech Language Models
Yingda Shen, Yao Qian, Dekun Chen, Yufei Liu, Junan Zhang, Chong Jing, Han Wang, Yuxiang Wang, Zhizheng Wu
Preprint arXiv:2610.16276
AnyEdit: A Unified Framework for Speech and Singing Voice Editing with Real-World Environmental Consistency
Yunjia Zhang, Junan Zhang, Jing Yang, Xueyao Zhang, Fan Fan, Zhizheng Wu
Preprint arXiv:2610.15665
DuplexAgent-RSI: Recursive Harness Improvement for Full-Duplex Voice Agent Collaboration
Yingda Shen, Yuxiang Wang, Kunyu Feng, Qinke Ni, Jiaqi Li, Minghao Hsu, Junan Zhang, Dekun Chen, Yutong Bian, Zhizheng Wu
Preprint arXiv:2610.11299
AuraSE: Low-Hallucination Generative Speech Enhancement via Multimodal Flow Matching and Inference Policy Optimization
Yingda Shen, Yao Qian, Yuxuan Hu, Junan Zhang, Yuxiang Wang, Hardik Hansrajbhai Chauhan, Yudong Li, Yufei Xia, Yufei Liu, Zhizheng Wu
Preprint arXiv:2610.06632
AURAL: Adaptive Latent Reasoning with Joint Chunk for Speech Language Models
Yuxiang Wang, Kunyu Feng, Yuancheng Wang, Zihang Liu, Shengbo Cai, Qinke Ni, Wan Lin, Tao Feng, Yingda Shen, Ming-Hao Hsu, Zhixian Zhao, Liqiang Zhang, Teddy Sun, Steve Yves, Zhizheng Wu
Preprint arXiv:2610.01560
Interpreting and Evaluating Dynamic-Rate Speech Codec Boundaries
Han Wang, Jiaqi Li, Yingda Shen, Yuxiang Wang, Zhizheng Wu
Preprint arXiv:2609.36951
EvoAudio: Recursive Self-Improvement for Audio Understanding
Yuxiang Wang, Shengbo Cai, Yingda Shen, Ming-Hao Hsu, Qinke Ni, Liqiang Zhang, Teddy Sun, Steve Yevs, Zhizheng Wu
Preprint arXiv:2609.27389
Spoken Language Models that Think Aloud
Junyi Ao, Kainan Peng, Mingbo Ma, Shun Zhang, Zhenyu Tang, Xutai Ma, Xiang Li, Yinghao Li, Yuancheng Wang, Zhizheng Wu , Haizhou Li, Qing He, Xubo Liu
Preprint arXiv:2609.26488
CycleSpeech: Reciprocal Alignment for Instruction-Controlled Speech Synthesis and Paralinguistic Understanding
Huan Liao, Haonan Han, Xingwen Han, Dekun Chen, Yuancheng Wang, Zhizheng Wu
Preprint arXiv:2609.24771
GenTraceBench: A Benchmark for Tracing Audio Deepfakes Across Pre- and Post-training Stages
Li Wang, Kunyu Feng, Wan Lin, Dekun Chen, Qinke Ni, Xueyao Zhang, Lei Wang, Jie Shi, Haizhou Li, Zhizheng Wu
Preprint arXiv:2609.21738
Multi-Dimensional Prosody Judgment For Live Streaming Speech Synthesis
Zifan Guan, Longyu Lu, Junan Zhang, Zhizheng Wu , Meiguang Jin, Junfeng Ma
Preprint arXiv:2609.20124
CoReLoop: Parameter-Efficient Controlled Recurrent Refinement for Audio Deepfake Detection
Kunyu Feng, Yuxiang Wang, Li Wang, Wan Lin, Zhizheng Wu
Preprint arXiv:2609.19818
CPR: Combining global composing, local performing and full-sequence refining in piano rendering with continuous autoregressive modelling
Chong Jing, Junan Zhang, Zhizheng Wu
Preprint arXiv:2609.18216
RecurTrace: Adaptive Latent Reasoning with Loop-Time Memory
Yuxiang Wang, Kunyu Feng, Yingda Shen, Haoning Xu, Junyu Wang, Zhizheng Wu
Preprint arXiv:2609.03379
P-MUSE: Prompt-MIDI-Optional Model for Unified Instrumental Music Synthesis and Editing
Chong Jing, Junan Zhang, Jing Yang, Yulun Wu, Fan Fan, Zhizheng Wu
Preprint arXiv:2608.01920
Teffic-Audio: Tell Fact from Fiction
Wan Lin, Li Wang, Jindong Wang, Kunyu Feng, Zhizheng Wu
Preprint arXiv:2607.28351
SimulS2ST-Omni: Data-Efficient Streaming Speech-to-Speech Translation via Explicit Trajectory Supervision
Rongshen He, Xinyu Liang, Dekun Chen, Jiaqi Li, Mingjie Chen, Zhizheng Wu
Preprint arXiv:2607.19810
Is One Score Enough? Assessing Singing Quality of Songs with Temporal Score Curves
Yishan Lv, Jing Luo, Xinyu Yang, Zhizheng Wu
Preprint arXiv:2607.16599
AnySynth: Zero-Shot Instrument Cloning via In-Context Learning and Asymmetric Hierarchical Guidance
Chong Jing, Junan Zhang, Jing Yang, Yulun Wu, Fan Fan, Zhizheng Wu
Preprint arXiv:2607.11143
Frequency-Aware Self-Supervised Music Representation Learning
Yicheng Gu, Junan Zhang, Jerry Li, Zhizheng Wu , Lauri Juvela
Preprint arXiv:2606.25713
ParaBridge: Bridging Paralinguistic Perception and Dialogue Behavior in Speech Language Models
Yuxiang Wang, Qinke Ni, Shengbo Cai, Wan Lin, Liqiang Zhang, Zhizheng Wu
Preprint arXiv:2606.10581
Is Text All You Need? Text as a Universal Information Bottleneck for Speech LLMs
Ming-Hao Hsu, Yuxuan Hu, Shujie Liu, Jinyu Li, Yan Lu, Zhizheng Wu
Preprint arXiv:2606.09366
EigeNet: Geometry-Informed Multi-Modal Learning for Few-shot Novel View RIR Prediction
Chong Jing, Zitong Lan, Junan Zhang, Zhizheng Wu
Preprint arXiv:2605.28101
VoxSafeBench: Not Just What Is Said, but Who, How, and Where
Yuxiang Wang, Hongyu Liu, Yijiang Xu, Qinke Ni, Li Wang, Wan Lin, Kunyu Feng, Dekun Chen, Xu Tan, Lei Wang, Jie Shi, Zhizheng Wu
Preprint arXiv:2604.14548
Geometric Alignment without Functional Equivalence: A Layer-wise Analysis of the Speech-Text Modality Gap
Ming-Hao Hsu, Xiaohai Tian, Jun Zhang, Lu Lu, Yuxuan Wang, Zhizheng Wu
Preprint arXiv:2603.01502
2025
AnyEnhance: A Unified Generative Model with Prompt-Guidance and Self-Critic for Voice Enhancement
Junan Zhang, Jing Yang, Zihao Fang, Yuancheng Wang, Zehua Zhang, Zhuo Wang, Fan Fan, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
CoAVT: A Cognition-Inspired Unified Audio-Visual-Text Pre-Training Model for Multimodal Processing
Xianghu Yue, Xiaohai Tian, Lu Lu, Malu Zhang, Zhizheng Wu , Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Emilia: A Large-Scale, Extensive, Multilingual, and Diverse Dataset for Speech Generation
Haorui He, Zengqiang Shang, Chaoren Wang, Xuyuan Li, Yicheng Gu, Hua Hua, Liwei Liu, Chen Yang, Jiaqi Li, Peiyang Shi, Yuancheng Wang, Kai Chen, Pengyuan Zhang, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Metis: A Foundation Speech Generation Model with Masked Generative Pre-training
Yuancheng Wang, Jiachen Zheng, Junan Zhang, Xueyao Zhang, Huan Liao, Zhizheng Wu
Conference NeurIPS 2025
TaDiCodec: Text-aware Diffusion Speech Tokenizer for Speech Language Modeling
Yuancheng Wang, Dekun Chen, Xueyao Zhang, Junan Zhang, Jiaqi Li, Zhizheng Wu
Conference NeurIPS 2025
Advancing Zero-shot Text-to-Speech Intelligibility across Diverse Domains via Preference Alignment
Xueyao Zhang, Yuancheng Wang, Chaoren Wang, Ziniu Li, Zhuo Chen, Zhizheng Wu
Conference ACL 2025
LOKI: A Comprehensive Synthetic Data Detection Benchmark using Large Multimodal Models
Junyan Ye, Baichuan Zhou, Zilong Huang, Junan Zhang, Tianyi Bai, Hengrui Kang, Jun He, Honglin Lin, Zihao Wang, Tong Wu, Zhizheng Wu , Yiping Chen, Dahua Lin, Conghui He, Weijia Li
Conference ICLR 2025
MaskGCT: Zero-Shot Text-to-Speech with Masked Generative Codec Transformer
Yuancheng Wang, Haoyue Zhan, Liwei Liu, Ruihong Zeng, Haotian Guo, Jiachen Zheng, Qiang Zhang, Xueyao Zhang, Shunsi Zhang, Zhizheng Wu
Conference ICLR 2025
Vevo: Controllable Zero-Shot Voice Imitation with Self-Supervised Disentanglement
Xueyao Zhang, Xiaohui Zhang, Kainan Peng, Zhenyu Tang, Vimal Manohar, Yingru Liu, Jeff Hwang, Dangna Li, Yuhao Wang, Julian Chan, Yuan Huang, Zhizheng Wu , Mingbo Ma
Conference ICLR 2025
PicoAudio: Enabling Precise Temporal Controllability in Text-to-Audio Generation
Zeyu Xie, Xuenan Xu, Zhizheng Wu , Mengyue Wu
Conference ICASSP 2025
AudioTime: A Temporally-Aligned Audio-Text Benchmark Dataset
Zeyu Xie, Xuenan Xu, Zhizheng Wu , Mengyue Wu
Conference ICASSP 2025
Solid State Bus-Comp: A Large-Scale and Diverse Dataset for Dynamic Range Compressor Virtual Analog Modeling
Yicheng Gu, Runsong Zhang, Lauri Juvela, Zhizheng Wu
Conference DAFx 2025
Neurodyne: Neural Pitch Manipulation with Representation Learning and Cycle-Consistency GAN
Yicheng Gu, Chaoren Wang, Zhizheng Wu , Lauri Juvela
Conference Interspeech 2025
DualCodec: A Low-Frame-Rate, Semantically-Enhanced Neural Audio Codec for Speech Generation
Jiaqi Li, Xiaolong Lin, Zhekai Li, Shixi Huang, Yuancheng Wang, Chaoren Wang, Zhenpeng Zhan, Zhizheng Wu
Conference Interspeech 2025
Swallowing the Poison Pills: Insights from Vulnerability Disparity Among LLMs
Peng Yifeng, Zhizheng Wu , Chen Chen
Conference IJCNLP-AACL 2025
Noro: Noise-Robust One-Shot Voice Conversion with Hidden Speaker Representation Learning
Haorui He, Yuchen Song, Yuancheng Wang, Haoyang Li, Xueyao Zhang, Li Wang, Gongping Huang, Eng Siong Chng, Zhizheng Wu
Conference APSIPA ASC 2025 (Best Paper Finalist)
Investigating training objective for flow matching-based speech enhancement
Liusha Yang, Ziru Ge, Gui Zhang, Junan Zhang, Zhizheng Wu
Preprint arXiv:2512.10382
DFALLM: Achieving Generalizable Multitask Deepfake Detection by Optimizing Audio LLM Components
Yupei Li, Li Wang, Yuxiang Wang, Lei Wang, Rizhao Cai, Jie Shi, Björn W. Schuller, Zhizheng Wu
Preprint arXiv:2512.08403
SingVERSE: A Diverse, Real-World Benchmark for Singing Voice Enhancement
Shaohan Jiang, Junan Zhang, Yunjia Zhang, Jing Yang, Fan Fan, Zhizheng Wu
Preprint arXiv:2509.20969
An Extensive Analysis of the Singing Voice Conversion Challenge 2025 Evaluation Results
Lester Phillip Violeta, Xueyao Zhang, Jiatong Shi, Yusuke Yasuda, Wen-Chin Huang, Zhizheng Wu , Tomoki Toda
Preprint arXiv:2509.15629
The CCF AATC 2025 Speech Restoration Challenge: A Retrospective
Junan Zhang, Mengyao Zhu, Xin Xu, Hui Bu, Zhenhua Ling, Zhizheng Wu
Preprint arXiv:2509.12974
Audio Deepfake Verification
Li Wang, Junyi Ao, Linyong Gan, Yuancheng Wang, Xueyao Zhang, Zhizheng Wu
Preprint arXiv:2509.08476
Solla: Towards a Speech-Oriented LLM That Hears Acoustic Context
Junyi Ao, Dekun Chen, Xiaohai Tian, Wenjie Feng, Jun Zhang, Lu Lu, Yuxuan Wang, Haizhou Li, Zhizheng Wu
Preprint arXiv:2503.15338
Overview of the Amphion Toolkit (v0.2)
Jiaqi Li, Xueyao Zhang, Yuancheng Wang, Haorui He, Chaoren Wang, Li Wang, Huan Liao, Junyi Ao, Zeyu Xie, Yiqiao Huang, Junan Zhang, Zhizheng Wu
Preprint arXiv:2501.15442
2024
An Investigation of Time-Frequency Representation Discriminators for High-Fidelity Vocoders
Yicheng Gu, Xueyao Zhang, Liumeng Xue, Haizhou Li, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
SingVisio: Visual Analytics of Diffusion Model for Singing Voice Conversion
Liumeng Xue, Chaoren Wang, Mingxuan Wang, Xueyao Zhang, Jun Han, Zhizheng Wu
Journal Computers & Graphics
Accented Text-to-Speech Synthesis with Limited Data
Xuehao Zhou, Mingyang Zhang, Yi Zhou, Zhizheng Wu , Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
SD-Eval: A Benchmark Dataset for Spoken Dialogue Understanding Beyond Words
Junyi Ao*, Yuancheng Wang*, Xiaohai Tian, Dekun Chen, Jun Zhang, Lu Lu, Yuxuan Wang, Haizhou Li, Zhizheng Wu
Conference NeurIPS 2024
Amphion: An Open-Source Audio, Music and Speech Generation Toolkit
Xueyao Zhang, Liumeng Xue, Yicheng Gu, Yuancheng Wang, Jiaqi Li, Haorui He, Chaoren Wang, Ting Song, Xi Chen, Zihao Fang, Haopeng Chen, Junan Zhang, Tze Ying Tang, Lexiao Zou, Mingxuan Wang, Jun Han, Kai Chen, Haizhou Li, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Emilia: An Extensive, Multilingual, and Diverse Speech Dataset for Large-Scale Speech Generation
Haorui He, Zengqiang Shang, Chaoren Wang, Xuyuan Li, Yicheng Gu, Hua Hua, Liwei Liu, Chen Yang, Jiaqi Li, Peiyang Shi, Yuancheng Wang, Kai Chen, Pengyuan Zhang, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
SpMis: An Investigation of Synthetic Spoken Misinformation Detection
Peizhuo Liu, Li Wang, Renqiang He, Haorui He, Lei Wang, Huadi Zheng, Jie Shi, Tong Xiao, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Leveraging Diverse Semantic-based Audio Pretrained Models for Singing Voice Conversion
Xueyao Zhang, Zihao Fang, Yicheng Gu, Haopeng Chen, Lexiao Zou, Junan Zhang, Liumeng Xue, Zhizheng Wu
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
Investigating Neural Audio Codecs for Speech Language Model-Based Speech Generation
Jiaqi Li, Dongmei Wang, Xiaofei Wang, Yao Qian, Long Zhou, Shujie Liu, Midia Yousefi, Canrun Li, Chung-Hsien Tsai, Zhen Xiao, Yanqing Liu, Junkun Chen, Sheng Zhao, Jinyu Li, Zhizheng Wu , Michael Zeng
Conference IEEE Spoken Language Technology Workshop (SLT) 2024
NaturalSpeech 3: Zero-Shot Speech Synthesis with Factorized Codec and Diffusion Models
Zeqian Ju, Yuancheng Wang, Kai Shen, Xu Tan, Detai Xin, Dongchao Yang, Yanqing Liu, Yichong Leng, Kaitao Song, Siliang Tang, Zhizheng Wu , Tao Qin, Xiang-Yang Li, Wei Ye, Shikun Zhang, Jiang Bian, Lei He, Jinyu Li, Sheng Zhao
Conference ICML 2024
Multi-Scale Sub-Band Constant-Q Transform Discriminator for High-Fidelity Vocoder
Yicheng Gu, Xueyao Zhang, Liumeng Xue, Zhizheng Wu
Conference ICASSP 2024
An Initial Investigation of Neural Replay Simulator for Over-the-Air Adversarial Perturbations to Automatic Speaker Verification
Jiaqi Li, Li Wang, Liumeng Xue, Lei Wang, Zhizheng Wu
Conference ICASSP 2024
AdvSV: An Over-the-Air Adversarial Attack Dataset for Speaker Verification
Li Wang, Jiaqi Li, Yuhao Luo, Jiahao Zheng, Lei Wang, Hao Li, Ke Xu, Chengfang Fang, Jie Shi, Zhizheng Wu
Conference ICASSP 2024
Zh-Paral: Benchmark Dataset for Comprehension of Chinese Paralinguistic Speech
Dekun Chen, Zhizheng Wu
Conference ISCSLP 2024
Debatts: Zero-Shot Debating Text-to-Speech Synthesis
Yiqiao Huang, Yuancheng Wang, Jiaqi Li, Haotian Guo, Haorui He, Shunsi Zhang, Zhizheng Wu
Preprint arXiv:2411.06540
HiFi-Glot: High-Fidelity Neural Formant Synthesis with Differentiable Resonant Filters
Yicheng Gu, Pablo Pérez Zarazaga, Chaoren Wang, Zhizheng Wu , Zofia Malisz, Gustav Eje Henter, Lauri Juvela
Preprint arXiv:2409.14823
Foundation Models for Music: A Survey
Yinghao Ma, Anders Øland, Anton Ragni, Bleiz MacSen Del Sette, Charalampos Saitis, Chris Donahue, Chenghua Lin, Christos Plachouras, Emmanouil Benetos, Elona Shatri, Fabio Morreale, Ge Zhang, György Fazekas, Gus Xia, Huan Zhang, Ilaria Manco, Jiawen Huang, Julien Guinot, Liwei Lin, Luca Marinelli, Max W. Y. Lam, Megha Sharma, Qiuqiang Kong, Roger B. Dannenberg, Ruibin Yuan, Shangda Wu, Shih-Lun Wu, Shuqi Dai, Shun Lei, Shiyin Kang, Simon Dixon, Wenhu Chen, Wenhao Huang, Xingjian Du, Xingwei Qu, Xu Tan, Yizhi Li, Zeyue Tian, Zhiyong Wu, Zhizheng Wu , Ziyang Ma, Ziyu Wang
Preprint arXiv:2408.14340
2023
Towards Zero-Shot Multi-Speaker Multi-Accent Text-to-Speech Synthesis
Mingyang Zhang, Xuehao Zhou, Zhizheng Wu , Haizhou Li
Journal IEEE Signal Processing Letters
Optimization of Cross-Lingual Voice Conversion With Linguistics Losses to Reduce Foreign Accents
Yi Zhou, Zhizheng Wu , Xiaohai Tian, Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
TTS-Guided Training for Accent Conversion Without Parallel Data
Yi Zhou, Zhizheng Wu , Mingyang Zhang, Xiaohai Tian, Haizhou Li
Journal IEEE Signal Processing Letters
AUDIT: Audio Editing by Following Instructions with Latent Diffusion Models
Yuancheng Wang, Zeqian Ju, Xu Tan, Lei He, Zhizheng Wu , Jiang Bian, Sheng Zhao
Conference NeurIPS 2023
Zero-Shot Multi-Speaker Accent TTS with Limited Accent Data
Mingyang Zhang, Yi Zhou, Zhizheng Wu , Haizhou Li
Conference APSIPA ASC 2023
Audio compression-assisted feature extraction for voice replay attack detection
Xiangyu Shi, Yuhao Luo, Li Wang, Haorui He, Hao Li, Lei Wang, Zhizheng Wu
Preprint arXiv:2310.05813
PIAVE: A Pose-Invariant Audio-Visual Speaker Extraction Network
Qinghua Liu, Meng Ge, Zhizheng Wu , Haizhou Li
Preprint arXiv:2309.06723
2022
Combating Misinformation/Disinformation in Online Social Media: A Multidisciplinary View
Mauro Barni, Yi Fang, Yuhong Liu, Laura Robinson, Kazutoshi Sasahara, Subramaniam Vincent, Xinchao Wang, Zhizheng Wu
Journal APSIPA Transactions on Signal and Information Processing
Audio Splicing Localization: Can We Accurately Locate the Splicing Tampering?
Zhiping Zeng, Zhizheng Wu
Conference ISCSLP 2022
Inconsistency Ranking-based Noisy Label Detection for High-quality Data
Ruibin Yuan, Hanzhi Yin, Yi Wang, Yifan He, Yushi Ye, Lei Zhang, Zhizheng Wu
Preprint arXiv:2212.00239
2021
Cross-Lingual Voice Conversion with a Cycle Consistency Loss on Linguistic Representation
Yi Zhou, Xiaohai Tian, Zhizheng Wu , Haizhou Li
Conference Interspeech 2021
2019
The Blizzard Challenge 2019
Zhizheng Wu , Zhihang Xie, Simon King
Conference Blizzard Challenge Workshop 2019
Building a Mixed-Lingual Neural TTS System with Only Monolingual Data
Liumeng Xue, Wei Song, Guanghui Xu, Lei Xie, Zhizheng Wu
Conference Interspeech 2019
2017
ASVspoof: The Automatic Speaker Verification Spoofing and Countermeasures Challenge
Zhizheng Wu , Junichi Yamagishi, Tomi Kinnunen, Cemal Hanilci, Md Sahidullah, Aleksandr Sizov, Nicholas Evans, Massimiliano Todisco, Hector Delgado
Journal IEEE Journal of Selected Topics in Signal Processing
An Exemplar-based Approach to Frequency Warping for Voice Conversion
Xiaohai Tian, Siu-Wa Lee, Zhizheng Wu , Eng Siong Chng, Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Deep Feature Engineering for Noise Robust Spoofing Detection
Yanmin Qian, Nanxin Chen, Heinrich Dinkel, Zhizheng Wu
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Siri On-Device Deep Learning-Guided Unit Selection Text-to-Speech System
Tim Capes, Paul Coles, Alistair Conkie, Ladan Golipour, Abie Hadjitarkhani, Qiong Hu, Nancy Huddleston, Melvyn Hunt, Jiangchuan Li, Matthias Neeracher, Kishore Prahallad, Tuomo Raitio, Ramya Rasipuram, Greg Townsend, Becci Williamson, David Winarsky, Zhizheng Wu , Hepeng Zhang
Conference Interspeech 2017
2016
Improving Trajectory Modelling for DNN-based Speech Synthesis by using Stacked Bottleneck Features and Minimum Trajectory Error Training
Zhizheng Wu , Simon King
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing
Synthetic Speech Detection Using Phase Information
Ibon Saratxaga, Jon Sanchez, Zhizheng Wu , Inma Hernaez, Eva Navas
Journal Speech Communication
Anti-Spoofing for Text-Independent Speaker Verification: An Initial Database, Comparison of Countermeasures, and Human Performance
Zhizheng Wu , Phillip L. De Leon, Cenk Demiroglu, Ali Khodabakhsh, Simon King, Zhen-Hua Ling, Daisuke Saito, Bryan Stewart, Tomoki Toda, Mirjam Wester, Junichi Yamagishi
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing, 24(4), pp. 768–783
Merlin: An Open Source Neural Network Speech Synthesis System
Zhizheng Wu , Oliver Watts, Simon King
Conference 9th ISCA Speech Synthesis Workshop (SSW9), 2016
Multidimensional Scaling of Systems in the Voice Conversion Challenge 2016
Mirjam Wester, Zhizheng Wu , Junichi Yamagishi
Conference 9th ISCA Speech Synthesis Workshop (SSW9), 2016
On the Impact of Phoneme Alignment in DNN-based Speech Synthesis
Mei Li, Zhizheng Wu , Lei Xie
Conference 9th ISCA Speech Synthesis Workshop (SSW9), 2016
A Template-based Approach for Speech Synthesis Intonation Generation using LSTMs
Srikanth Ronanki, Gustav Eje Henter, Zhizheng Wu , Simon King
Conference Interspeech 2016
Waveform Generation based on Signal Reshaping for Statistical Parametric Speech Synthesis
Felipe Espic, Cassia Valentini-Botinhao, Zhizheng Wu , Simon King
Conference Interspeech 2016
Analysis of the Voice Conversion Challenge 2016 Evaluation Results
Mirjam Wester, Zhizheng Wu , Junichi Yamagishi
Conference Interspeech 2016
The Voice Conversion Challenge 2016
Tomoki Toda, Ling-Hui Chen, Daisuke Saito, Fernando Villavicencio, Mirjam Wester, Zhizheng Wu , Junichi Yamagishi
Conference Interspeech 2016
An Investigation of Spoofing Speech Detection under Additive Noise and Reverberant Conditions
Xiaohai Tian, Zhizheng Wu , Xiong Xiao, Eng Siong Chng, Haizhou Li
Conference Interspeech 2016
GlottDNN: A Full-Band Glottal Vocoder for Statistical Parametric Speech Synthesis
Manu Airaksinen, Bajibabu Bollepalli, Lauri Juvela, Zhizheng Wu , Simon King, Paavo Alku
Conference Interspeech 2016
Investigating Gated Recurrent Neural Networks for Speech Synthesis
Zhizheng Wu , Simon King
Conference ICASSP 2016
Spoofing Detection from a Feature Representation Perspective
Xiaohai Tian, Zhizheng Wu , Xiong Xiao, Eng Siong Chng, Haizhou Li
Conference ICASSP 2016
Deep Neural Network-Guided Unit Selection Synthesis
Thomas Merritt, Robert A.J. Clark, Zhizheng Wu , Junichi Yamagishi, Simon King
Conference ICASSP 2016
From HMMs to DNNs: Where Do the Improvements Come From?
Oliver Watts, Gustav Eje Henter, Thomas Merritt, Zhizheng Wu , Simon King
Conference ICASSP 2016
Robust TTS Duration Modelling using DNNs
Gustav Eje Henter, Srikanth Ronanki, Oliver Watts, Mirjam Wester, Zhizheng Wu , Simon King
Conference ICASSP 2016
On the Use of I-Vectors and Average Voice Model for Voice Conversion without Parallel Data
Jie Wu, Zhizheng Wu , Lei Xie
Conference APSIPA ASC 2016
Predicting Articulatory Movement from Text using Deep Architecture with Stacked Bottleneck Features
Zhen Wei, Zhizheng Wu , Lei Xie
Conference APSIPA ASC 2016
On the Training of DNN-based Average Voice Model for Speech Synthesis
Shan Yang, Zhizheng Wu , Lei Xie
Conference APSIPA ASC 2016
2015
On the Study of Replay and Voice Conversion Attacks to Text-Dependent Speaker Verification
Zhizheng Wu , Haizhou Li
Journal Multimedia Tools and Applications
Joint Speaker Verification and Anti-Spoofing in the i-Vector Space
Aleksandr Sizov, Elie Khoury, Tomi Kinnunen, Zhizheng Wu , Sebastien Marcel
Journal IEEE Transactions on Information Forensics and Security, 10(4), pp. 821–832
Spoofing and Countermeasures for Speaker Verification: A Survey
Zhizheng Wu , Nicholas Evans, Tomi Kinnunen, Junichi Yamagishi, Federico Alegre, Haizhou Li
Journal Speech Communication, 66, pp. 130–153
Exemplar-based Voice Conversion using Joint Nonnegative Matrix Factorization
Zhizheng Wu , Eng Siong Chng, Haizhou Li
Journal Multimedia Tools and Applications, 74(22), pp. 9943–9958
Minimum Trajectory Error Training for Deep Neural Networks, Combined with Stacked Bottleneck Features
Zhizheng Wu , Simon King
Conference Interspeech 2015
A Study of Speaker Adaptation for DNN-based Speech Synthesis
Zhizheng Wu , Pawel Swietojanski, Christophe Veaux, Steve Renals, Simon King
Conference Interspeech 2015
ASVspoof 2015: The First Automatic Speaker Verification Spoofing and Countermeasures Challenge
Zhizheng Wu , Tomi Kinnunen, Nicholas Evans, Junichi Yamagishi, Cemal Hanilci, Md Sahidullah, Aleksandr Sizov
Conference Interspeech 2015
Fusion of Multiple Parameterisations for DNN-based Sinusoidal Speech Synthesis with Multi-Task Learning
Qiong Hu, Zhizheng Wu , Korin Richmond, Junichi Yamagishi, Yannis Stylianou, Ranniery Maia
Conference Interspeech 2015
Towards Minimum Perceptual Error Training for DNN-based Speech Synthesis
Cassia Valentini-Botinhao, Zhizheng Wu , Simon King
Conference Interspeech 2015
Sentence-Level Control Vectors for Deep Neural Network Speech Synthesis
Oliver Watts, Zhizheng Wu , Simon King
Conference Interspeech 2015
System Fusion for High-Performance Voice Conversion
Xiaohai Tian, Zhizheng Wu , Siu-Wa Lee, Nguyen Quy Hy, Minghui Dong, Eng Siong Chng
Conference Interspeech 2015
Human vs Machine Spoofing Detection on Wideband and Narrowband Data
Mirjam Wester, Zhizheng Wu , Junichi Yamagishi
Conference Interspeech 2015
Deep Neural Network Context Embeddings for Model Selection in Rich-Context HMM Synthesis
Thomas Merritt, Junichi Yamagishi, Zhizheng Wu , Oliver Watts, Simon King
Conference Interspeech 2015
The NST–GlottHMM Entry to the Blizzard Challenge 2015
Oliver Watts, Srikanth Ronanki, Zhizheng Wu , Tuomo Raitio, Antti Suni
Conference Blizzard Challenge Workshop 2015
Deep Neural Network Employing Multi-Task Learning and Stacked Bottleneck Features for Speech Synthesis
Zhizheng Wu , Cassia Valentini-Botinhao, Oliver Watts, Simon King
Conference ICASSP 2015
SAS: A Speaker Verification Spoofing Database Containing Diverse Attacks
Zhizheng Wu , Ali Khodabakhsh, Cenk Demiroglu, Junichi Yamagishi, Daisuke Saito, Tomoki Toda, Simon King
Conference ICASSP 2015
Sparse Representation for Frequency Warping based Voice Conversion
Xiaohai Tian, Zhizheng Wu , Siu Wa Lee, Nguyen Quy Hy, Eng Siong Chng, Minghui Dong
Conference ICASSP 2015
2014
Voice Conversion versus Speaker Verification: An Overview
Zhizheng Wu , Haizhou Li
Journal APSIPA Transactions on Signal and Information Processing, 3, e17
Exemplar-based Sparse Representation with Residual Compensation for Voice Conversion
Zhizheng Wu , Tuomas Virtanen, Eng Siong Chng, Haizhou Li
Journal IEEE/ACM Transactions on Audio, Speech, and Language Processing, 22(10), pp. 1506–1521
Joint Nonnegative Matrix Factorization for Exemplar-based Voice Conversion
Zhizheng Wu , Eng Siong Chng, Haizhou Li
Conference Interspeech 2014
A Comparative Study of Spectral Transformation Techniques for Singing Voice Synthesis
Siu-Wa Lee, Zhizheng Wu , Minghui Dong, Xiaohai Tian, Haizhou Li
Conference Interspeech 2014
Introducing I-Vectors for Joint Anti-spoofing and Speaker Verification
Elie Khoury, Tomi Kinnunen, Aleksandr Sizov, Zhizheng Wu , Sebastien Marcel
Conference Interspeech 2014
A Study on Replay Attack and Anti-Spoofing for Text-Dependent Speaker Verification
Zhizheng Wu , Sheng Gao, Eng Siong Chng, Haizhou Li
Conference APSIPA ASC 2014
Correlation-based Frequency Warping for Voice Conversion
Xiaohai Tian, Zhizheng Wu , Siu-Wa Lee, Eng Siong Chng
Conference ISCSLP 2014
Speaker Recognition Anti-Spoofing
Nicholas Evans, Tomi Kinnunen, Junichi Yamagishi, Zhizheng Wu , Federico Alegre, Phillip De Leon
Book chapter Handbook of Biometric Anti-Spoofing, Springer, pp. 125–146
Anti-Spoofing: Voice Conversion
Nicholas Evans, Federico Alegre, Zhizheng Wu , Tomi Kinnunen
Book chapter Encyclopedia of Biometrics, Springer
Anti-Spoofing: Voice Databases
Federico Alegre, Nicholas Evans, Tomi Kinnunen, Zhizheng Wu , Junichi Yamagishi
Book chapter Encyclopedia of Biometrics, Springer
2013
Voice Conversion and Spoofing Attack on Speaker Verification Systems
Zhizheng Wu , Haizhou Li
Conference APSIPA ASC 2013
Local Partial Least Square Regression for Spectral Mapping in Voice Conversion
Xiaohai Tian, Zhizheng Wu , Eng Siong Chng
Conference APSIPA ASC 2013
Exemplar-based Voice Conversion using Non-negative Spectrogram Deconvolution
Zhizheng Wu , Tuomas Virtanen, Tomi Kinnunen, Eng Siong Chng, Haizhou Li
Conference 8th ISCA Speech Synthesis Workshop (SSW8), 2013
Exemplar-based Unit Selection for Voice Conversion Utilizing Temporal Information
Zhizheng Wu , Tuomas Virtanen, Tomi Kinnunen, Eng Siong Chng, Haizhou Li
Conference Interspeech 2013
Vulnerability Evaluation of Speaker Verification under Voice Conversion Spoofing: The Effect of Text Constraints
Zhizheng Wu , Anthony Larcher, Kong Aik Lee, Eng Siong Chng, Tomi Kinnunen, Haizhou Li
Conference Interspeech 2013
Conditional Restricted Boltzmann Machine for Voice Conversion
Zhizheng Wu , Eng Siong Chng, Haizhou Li
Conference ChinaSIP 2013
Synthetic Speech Detection using Temporal Modulation Feature
Zhizheng Wu , Xiong Xiao, Eng Siong Chng, Haizhou Li
Conference ICASSP 2013
2012
Mixture of Factor Analyzers using Priors from Non-Parallel Speech for Voice Conversion
Zhizheng Wu , Tomi Kinnunen, Eng Siong Chng, Haizhou Li
Journal IEEE Signal Processing Letters, 19(12), pp. 914–917
A Study on Spoofing Attack in State-of-the-Art Speaker Verification: The Telephone Speech Case
Zhizheng Wu , Tomi Kinnunen, Eng Siong Chng, Haizhou Li, Eliathamby Ambikairajah
Conference APSIPA ASC 2012
Detecting Converted Speech and Natural Speech for Anti-Spoofing Attack in Speaker Recognition
Zhizheng Wu , Eng Siong Chng, Haizhou Li
Conference Interspeech 2012
Vulnerability of Speaker Verification Systems Against Voice Conversion Spoofing Attacks: The Case of Telephone Speech
Tomi Kinnunen, Zhizheng Wu , Kong Aik Lee, Filip Sedlak, Eng Siong Chng, Haizhou Li
Conference ICASSP 2012
2011
Improved Prosody Generation by Maximizing Joint Likelihood of State and Longer Units
Yao Qian, Zhizheng Wu , Boyang Gao, Frank K Soong
Journal IEEE Transactions on Audio, Speech, and Language Processing, 19(6), pp. 1702–1710
2010
Text-Independent F0 Transformation with Non-Parallel Data for Voice Conversion
Zhizheng Wu , Tomi Kinnunen, Eng Siong Chng, Haizhou Li
Conference Interspeech 2010
Development of HMM-based Malay Text-to-Speech System
Zhizheng Wu , Eng Siong Chng, Haizhou Li
Conference APSIPA ASC 2010
2009
A Minimum V/U Error Approach to F0 Generation in HMM-Based TTS
Yao Qian, Frank Soong, Miaomiao Wang, Zhizheng Wu
Conference Interspeech 2009
Improved Prosody Generation by Maximizing Joint Likelihood of State and Longer Units
Yao Qian, Zhizheng Wu , Frank K Soong
Conference ICASSP 2009
2008
Modeling and Generating Tone Contour with Phrase Intonation for Mandarin Chinese Speech
Zhizheng Wu , Yao Qian, Frank K Soong, Bo Zhang
Conference ISCSLP 2008
Duration Refinement by Jointly Optimizing State and Longer Units
Boyang Gao, Yao Qian, Zhizheng Wu , Frank K Soong
Conference Interspeech 2008
```

<!-- END site digest -->
