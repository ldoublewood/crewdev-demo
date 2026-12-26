// 独立验收测试：README.md 中的“常见问题”章节（AC-1 ~ AC-5）
// 使用 Node 内置测试运行器：node --test faq.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const README = 'README.md';
const raw = existsSync(README) ? readFileSync(README, 'utf8') : '';
const lines = raw.split(/\r?\n/);

const PLACEHOLDER = /(待补充|待完善|待添加|待定|敬请期待|暂无内容|暂缺|TBD|TODO|coming\s*soon|占位)/i;
const CJK = /[\u4e00-\u9fff]/g;

const cjkCount = (s) => (s.match(CJK) || []).length;
const normalize = (s) => s.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();

// 定位常见问题章节的标题行
function findFaqHeading() {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (m && normalize(m[2]) === '常见问题') {
      return { index: i, level: m[1].length, title: m[2] };
    }
  }
  return null;
}

// 章节正文范围：[start, end)
function faqSectionRange() {
  const h = findFaqHeading();
  if (!h) return null;
  let end = lines.length;
  for (let i = h.index + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= h.level) {
      end = i;
      break;
    }
  }
  return { headingIndex: h.index, start: h.index + 1, end, level: h.level };
}

// 判断一行是否为“问题行”（去掉加粗/编号后以问号结尾，或本身就是标题）
function questionInfo(line) {
  const t = line.trim();
  if (!t) return null;
  const isBold = /^(\*\*|__)(.+)\1$/.test(t);
  const isHeading = /^#{1,6}\s+/.test(t);
  if (!isBold && !isHeading) return null;
  const inner = normalize(t.replace(/^#{1,6}\s+/, ''));
  if (!/[？?]$/.test(inner)) return null;
  return { line: t, kind: isHeading ? 'heading' : 'bold', text: inner };
}

// 解析章节内的问答条目：问题行 + 紧随其后的回答块
function parseEntries() {
  const range = faqSectionRange();
  assert.ok(range, 'README.md 中未找到“常见问题”章节标题');
  const body = lines.slice(range.start, range.end);
  const entries = [];
  let current = null;
  for (const line of body) {
    const q = questionInfo(line);
    if (q) {
      current = { question: q, answerLines: [] };
      entries.push(current);
      continue;
    }
    if (current && line.trim()) current.answerLines.push(line.trim());
  }
  return entries.map((e) => ({
    question: e.question,
    answerText: e.answerLines.join(' ').trim(),
    answerLines: e.answerLines,
  }));
}

test('AC-1 仓库根目录存在 README.md，且含独立的“常见问题”章节', () => {
  assert.ok(existsSync(README), '根目录缺少 README.md');
  const h = findFaqHeading();
  assert.ok(h, 'README.md 中没有以“常见问题”命名的 Markdown 标题');
  assert.ok(h.level <= 3, `标题层级过深（${h.level} 级），不易识别为独立章节`);
  const range = faqSectionRange();
  const body = lines.slice(range.start, range.end).join('\n').trim();
  assert.ok(body.length > 0, '“常见问题”章节没有正文');
  // 该章节标题应在文件中唯一，避免出现多个同名 FAQ 章节
  const dup = lines.filter((l) => {
    const m = l.match(/^#{1,6}\s+(.*)$/);
    return m && normalize(m[1]) === '常见问题';
  });
  assert.equal(dup.length, 1, '存在多个“常见问题”标题');
});

test('AC-2 常见问题章节下恰好有两个问答条目，且每个条目都有问题与回答', () => {
  const entries = parseEntries();
  assert.equal(entries.length, 2, `问答条目数量应为 2，实际为 ${entries.length}`);
  for (const [i, e] of entries.entries()) {
    assert.ok(e.question.text.length > 0, `第 ${i + 1} 个条目的问题为空`);
    assert.ok(e.answerLines.length > 0, `第 ${i + 1} 个条目缺少回答`);
    assert.ok(e.answerText.length > 0, `第 ${i + 1} 个条目的回答为空`);
  }
  // 章节内不应残留游离段落（不属于任何条目的正文）
  const range = faqSectionRange();
  const body = lines.slice(range.start, range.end);
  const orphan = [];
  let seenQuestion = false;
  for (const line of body) {
    if (!line.trim()) continue;
    if (questionInfo(line)) {
      seenQuestion = true;
      continue;
    }
    if (!seenQuestion) orphan.push(line.trim());
  }
  assert.deepEqual(orphan, [], `章节开头存在不属于任何问答条目的段落：${JSON.stringify(orphan)}`);
});

test('AC-3 两个条目编排方式一致，问题与回答在视觉上可区分', () => {
  const entries = parseEntries();
  assert.equal(entries.length, 2, '条目数量不为 2，无法比较编排一致性');
  const [a, b] = entries;
  // 问题行必须是加粗行或小标题（可被视觉区分）
  for (const [i, e] of entries.entries()) {
    assert.ok(
      e.question.kind === 'bold' || e.question.kind === 'heading',
      `第 ${i + 1} 个条目的问题既非小标题也非加粗行：${e.question.line}`,
    );
  }
  // 两个条目的问题标记方式一致
  assert.equal(a.question.kind, b.question.kind, '两个问题的呈现方式不一致');
  const headingLevelA = /^(#{1,6})\s/.exec(a.question.line)?.[1].length;
  const headingLevelB = /^(#{1,6})\s/.exec(b.question.line)?.[1].length;
  assert.equal(headingLevelA, headingLevelB, '两个问题的小标题层级不一致');
  // 回答为紧随其后的普通段落，而不是与问题同格式的标记行
  for (const [i, e] of entries.entries()) {
    const firstAnswer = e.answerLines[0];
    assert.ok(firstAnswer, `第 ${i + 1} 个条目缺少回答`);
    assert.ok(
      !/^(\*\*|__).+\1$/.test(firstAnswer) && !/^#{1,6}\s/.test(firstAnswer),
      `第 ${i + 1} 个条目的回答使用了与问题相同的强调/标题格式，难以区分：${firstAnswer}`,
    );
  }
  // 两条回答的块结构一致（段数相同），体现统一编排
  assert.equal(a.answerLines.length, b.answerLines.length, '两条回答的段落数量不一致，编排方式不统一');
});

test('AC-4 两个问答均为中文且回答有实质内容', () => {
  const entries = parseEntries();
  assert.equal(entries.length, 2, '条目数量不为 2');
  for (const [i, e] of entries.entries()) {
    assert.ok(cjkCount(e.question.text) >= 4, `第 ${i + 1} 个问题中文内容过少：${e.question.text}`);
    assert.ok(cjkCount(e.answerText) >= 10, `第 ${i + 1} 个回答中文内容过少：${e.answerText}`);
    assert.ok(e.answerText.replace(/\s/g, '').length >= 15, `第 ${i + 1} 个回答过短，不构成实质说明`);
    assert.ok(!PLACEHOLDER.test(e.answerText), `第 ${i + 1} 个回答包含占位文字：${e.answerText}`);
    assert.ok(!PLACEHOLDER.test(e.question.text), `第 ${i + 1} 个问题包含占位文字`);
    // 回答不应只是重复问题本身
    assert.notEqual(normalize(e.answerText), normalize(e.question.text), `第 ${i + 1} 个回答仅重复问题`);
  }
});

test('AC-5 两个问答主题不同，README 中除常见问题章节外无无关新增内容', () => {
  const entries = parseEntries();
  assert.equal(entries.length, 2, '条目数量不为 2');
  const strip = (s) =>
    s
      .replace(/^Q\s*\d+\s*[：:]\s*/i, '')
      .replace(/[^\u4e00-\u9fffa-zA-Z0-9]/g, '')
      .toLowerCase();
  const bigrams = (s) => {
    const t = strip(s);
    const out = new Set();
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    return out;
  };
  const qa = bigrams(entries[0].question.text);
  const qb = bigrams(entries[1].question.text);
  const inter = [...qa].filter((x) => qb.has(x)).length;
  const union = new Set([...qa, ...qb]).size || 1;
  const jaccard = inter / union;
  assert.ok(
    jaccard < 0.5,
    `两个问答主题过于相似（字符二元组 Jaccard=${jaccard.toFixed(2)}）：${entries[0].question.text} / ${entries[1].question.text}`,
  );
  assert.notEqual(
    normalize(entries[0].answerText),
    normalize(entries[1].answerText),
    '两条回答内容完全相同',
  );

  // 与改动前的 README 基线对比：除常见问题章节外不应有其它变化
  let baseline;
  try {
    const revs = execFileSync('git', ['log', '--format=%H', '--', README], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    for (const rev of revs) {
      const content = execFileSync('git', ['show', `${rev}:${README}`], { encoding: 'utf8' });
      if (!/常见问题/.test(content)) {
        baseline = content;
        break;
      }
    }
  } catch {
    baseline = undefined;
  }
  if (baseline !== undefined) {
    const range = faqSectionRange();
    const withoutFaq = [...lines.slice(0, range.headingIndex), ...lines.slice(range.end)]
      .join('\n')
      .replace(/\s+$/, '');
    assert.equal(
      withoutFaq,
      baseline.replace(/\s+$/, ''),
      'README.md 除“常见问题”章节外与基线不一致（可能新增了无关内容或删改了原有内容）',
    );
  }

  // 常见问题章节内不应包含代码块或命令行示例
  const range = faqSectionRange();
  const section = lines.slice(range.start, range.end).join('\n');
  assert.ok(!/```/.test(section), '常见问题章节包含代码块（超出需求范围）');
  assert.ok(!/^\s{4}\S/m.test(section), '常见问题章节包含缩进代码/命令行示例（超出需求范围）');
  // 仓库中除 README.md 与本测试文件外不应新增其它文件
  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.deepEqual(
    tracked.filter((f) => !['README.md', 'faq.test.mjs'].includes(f)),
    [],
    `仓库中出现了额外文件：${JSON.stringify(tracked)}`,
  );
  assert.deepEqual(
    readdirSync('.').filter((f) => f !== '.git').sort(),
    ['README.md', 'faq.test.mjs'].sort(),
    '工作区根部存在除 README.md 与本测试文件以外的文件',
  );
});
