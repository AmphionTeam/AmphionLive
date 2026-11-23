import {describe, expect, it} from 'vitest';
import {siteAnswerAlreadySpoken} from '../harness/hosts/web/workspace-preview.js';

describe('a site-only delegate after a spoken answer', () => {
  const question = '她的职业是什么？';
  const spoken = '她是海湾大学的天文学副教授。';
  const page = '陈教授现为海湾大学的天文学副教授，研究行星。';

  it('skips a matching lookup after the answer when the page confirms it', () => {
    expect(siteAnswerAlreadySpoken(question, '她的职业是什么', spoken, page)).toBe(true);
    expect(siteAnswerAlreadySpoken('Where does she work?', 'Where does she work?',
      'She leads the coastal research institute.', 'The coastal research institute is in Galway.')).toBe(true);
  });

  it('still delivers the result for an acknowledgment or a promised lookup', () => {
    for (const reply of ['我查一下。', '我来查海湾大学的天文学副教授。', '', '她是海湾大学的天文学']) {
      expect(siteAnswerAlreadySpoken(question, question, reply, page)).toBe(false);
    }
  });

  it('still delivers results for a different request, missing transcript or unconfirmed answer', () => {
    expect(siteAnswerAlreadySpoken(question, '介绍她的学生', spoken, page)).toBe(false);
    expect(siteAnswerAlreadySpoken('', question, spoken, page)).toBe(false);
    expect(siteAnswerAlreadySpoken(question, question, spoken, '页面只列出了姓名。')).toBe(false);
  });
});
