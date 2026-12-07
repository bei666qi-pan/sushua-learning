import type { DraftQuestion, QType } from "./types";

/**
 * 规则切题管线:纯正则,零 AI 成本。
 * 识别:题号、选项 A-F、答案(字母/对错/文本)、解析、章节题型提示。
 * 规则解析不出或可疑的段落进入 leftovers,由上层决定是否调 AI 兜底。
 * 设计原则:宁可降置信度走 AI 兜底,绝不静默丢题。
 */

export interface ParseOutput {
  questions: DraftQuestion[];
  leftovers: string[];
  blocks: ParsedBlock[];
}

export interface ParsedBlock {
  id: string;
  number?: number;
  rawText: string;
  question: DraftQuestion | null;
  confidence: "high" | "low";
  warnings: string[];
  contextText?: string;
  sourceStem?: string;
  contextMissing?:boolean;
  contextAnchor?:string;
  section?:string;
  listening?:boolean;
}

const FULL_TO_HALF: Record<string, string> = {
  "Ａ": "A", "Ｂ": "B", "Ｃ": "C", "Ｄ": "D", "Ｅ": "E", "Ｆ": "F",
  "０": "0", "１": "1", "２": "2", "３": "3", "４": "4",
  "５": "5", "６": "6", "７": "7", "８": "8", "９": "9",
  "．": ".", "：": ":", "（": "(", "）": ")", "　": " ",
};

// ---------- 行级正则 ----------

/** 题号:1. / 1、 / 1) / (1) / 第1题 / 0-1.。小数「33.6亿元」「3.5*」在已有题目中不当新题号,但「1.1KB等于…」仍是第1题。 */
const Q_START =
  /^\s*(?:第\s*(\d{1,3})\s*题\s*[.、).:]?|[(]\s*(\d{1,3})\s*[)]\s*[.、.:]?|\d{1,3}\s*-\s*(\d{1,3})\s*[.、).:]|(\d{1,3})\s*[.、).])\s*/;
const OPTION_RE = /^\s*\(?([A-F])(?:\s*[).、:;]\s*|\s+)(.+?)\s*$/;
const EXERCISE_START = /^\s*(?:【\s*(?:例题|例|练习题|习题)\s*(\d{1,3})?\s*】|(?:例题|练习题|习题|例(?=\s*\d))\s*(\d{1,3})?\s*[：:]|(?:Example|Exercise|Question|Problem)\s*(\d{1,3})(?!\d)\s*[:.)]?)\s*/i;
/** 答案行:答案/参考答案/正确答案/标准答案/【答案】/答:(裸"答"必须带冒号) */
const ANSWER_RE = /^[\s ]*(?:【\s*(?:参考|正确|标准)?答案\s*】|(?:参考|正确|标准)?答案|答(?=\s*[::])|(?:Answer|Solution)(?=\s*:))\s*[::]?\s*(.*)$/i;
const EXPLAIN_RE = /^[\s ]*(?:【\s*解析\s*】|解析|【\s*注释\s*】)\s*[::]?\s*(.*)$/;
/** 题干行内 "( 答案:B )" 形式(normalize 阶段改写成标准答案行) */
const PAREN_LABELED_ANSWER = /[((]\s*答案\s*[::]?\s*([A-F]{1,6}|对|错|√|×|正确|错误|T|F)\s*[))]/g;
/** 题干括号内嵌答案:"同(C)相结合"、"(ABD)"、"( √ )"。只认大写字母,防止"如图(a)"图标号误判 */
const PAREN_ANSWER = /[((]\s*([A-F](?:[\s,,、]*[A-F]){0,5}|对|错|√|×|正确|错误)\s*[))]/g;
/** 答案 token(字母/判断类) */
const ANS_TOKEN = "(?:[A-F]{1,6}|对|错|√|×|正确|错误)";

// ---------- normalize:把各种粘连排版整理成规整的行 ----------

/**
 * 行内粘连选项拆行:"题干A.xxB.yyC.zzD.ww" → 题干与各选项独立成行。
 * 只有当行内出现字母严格连续递增(A→B→C…)的 ≥2 个选项标记,
 * 且每个选项段都有实际内容时才拆,避免误拆 "USB." "A.B.C.D.类地址" 等普通文本。
 */
function maskMath(text:string){return text.replace(/(\${1,2})([\s\S]*?)\1/g,value=>' '.repeat(value.length));}

function splitInlineOptions(line: string): string[] {
  if (ANSWER_RE.test(line)) return [line];
  // 公式里的 "A B C" / "\\triangle A B C" 不是选项；误拆会把后续题号吞进第一题。
  const scan=maskMath(line);
  if(/\(\(?[A-F]\)?\s*[/+*−-]\s*\(?[A-F]\)?\)/.test(line)||/\d\s*\/\s*\([A-F]\)/.test(line)||/[A-F]\s*:\s*[A-F]\s*=/.test(line))return [line];
  if(/(?:A[、,]\s*B|B[、,]\s*A)(?:两地|两点|两端|之间)/.test(line))return [line];
  if(/[\p{Script=Han}][A-F][、,]。*?[\p{Script=Han}][A-F]/u.test(line))return [line];
  const re = /([A-F])(?:\s*[).、:;]|\s+)/g;
  const marks: Array<{ letter: string; index: number; punctuated: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(scan))) {
    if (/^[A-Z]\.[A-Z]\./.test(line.slice(m.index))) continue;
    if(m[0].includes(':')&&/[0-9a-f:]/i.test(line[m.index-1]??''))continue;
    marks.push({ letter: m[1], index: m.index, punctuated: /^\s*[).,、:;]/.test(m[0].slice(1)) });
  }
  if (marks.length < 2) return [line];

  // Once a physical line already starts with an explicit option label, its
  // remaining A-F tokens belong to that option unless the line itself starts
  // an A/B/... chain whose following labels are also punctuated. English
  // answers such as `B. Both A and B lie` must stay one option.
  const leadingOption = line.match(/^\s*([A-F])\s*[).、:;]/);
  if (leadingOption && marks.slice(1).some(mark => !mark.punctuated)) return [line];

  // Bare capital letters inside English prose identify people, classes, or
  // variables. Without option punctuation the boundary is ambiguous, so keep
  // the source line intact instead of silently manufacturing options.
  if (marks.every(mark => !mark.punctuated) && /[a-z]{2,}/.test(line)) return [line];

  // A wrapped options row may begin with C/D; only allow that fallback at
  // the start of the row so letters embedded in an option remain its text.
  const aIndex = marks.findIndex((k) => k.letter === "A");
  const startIdx = aIndex >= 0 ? aIndex
    : marks.findIndex((k) => line.slice(0, k.index).trim() === "");
  if (startIdx < 0) return [line];
  const chain: Array<{ letter: string; index: number; punctuated: boolean }> = [];
  let expected = marks[startIdx].letter.charCodeAt(0);
  for (let i = startIdx; i < marks.length; i++) {
    if (aIndex < 0 && i > startIdx && !/\s/.test(line[marks[i].index - 1] ?? "")) continue;
    if (marks[i].letter.charCodeAt(0) === expected) {
      chain.push(marks[i]);
      expected++;
    }
  }
  if (chain.length < 2) return [line];
  // A normally formatted option such as `A. 长征5号B、...` already owns
  // the whole line. With only one later marker and no whitespace before it,
  // that marker is part of the option text (a model/acronym), not an inline B.
  if (chain.length === 2 && line.slice(0, chain[0].index).trim() === ""
    && /^A\s*[).,、:;]\s+/.test(line)
    && !/\s/.test(line[chain[1].index - 1] ?? "")) return [line];
  // Two inline options are only distinguishable from scientific notation such
  // as "B 细胞" or "维生素 D 佝偻病" when the second label carries
  // an actual option delimiter. Longer A/B/C chains remain unambiguous.
  if (chain.length === 2 && chain[0].punctuated && !chain[1].punctuated) return [line];

  const segments = chain.map((c, i) =>
    line.slice(c.index, i + 1 < chain.length ? chain[i + 1].index : undefined)
  );
  if (!segments.every((s, i) => s.replace(/^[A-F]\s*[).、:;]/, "").trim()
    || (i === segments.length - 1 && /^[A-F]\s*[).、:;]\s*$/.test(s)))) return [line];

  const head = line.slice(0, chain[0].index).trim();
  return head ? [head, ...segments] : segments;
}

function normalize(raw: string): string {
  let s = raw.normalize("NFKC").replace(/\r\n?/g, "\n");
  s = s.replace(/[ＡＢＣＤＥＦ０-９．：（）　]/g, (c) => FULL_TO_HALF[c] ?? c);
  // Office/OCR imports can join a heading to the previous paragraph or to
  // its imperative stem. Insert layout only; source evidence keeps its text.
  const englishHeadings=[...maskMath(s).matchAll(/(?<![A-Za-z])(?:Question|Problem|Exercise)\s*\d{1,3}(?!\d)\s*[:.)]?\s*/gi)]
    .filter(match=>hasEnglishQuestionIntent(s.slice((match.index??0)+match[0].length).split('\n',1)[0]))
    .map(match=>match.index??0).filter(index=>index>0&&s[index-1]!=='\n');
  for(const index of englishHeadings.reverse())s=s.slice(0,index)+'\n'+s.slice(index);
  s=s.replace(/(?<=[.!?])(?=(?:Answer|Solution)\s*:)/g,'\n');
  // OCR paragraph joins may omit only the layout breaks before explicit
  // exercise/section markers. Math contents never participate in detection.
  const boundary=/[一二三四五六七八九十]+[、.](?=(?:[（(]本题\s*\d+分|选择题|填空题|求|计算|证明|讨论))|\d{1,3}[.、]\s*(?=(?:设|当|若|已知|求|计算|证明|以下|下列|曲线|定积分|不定积分|积分|极限|函数|矩阵|数列))|\d{1,3}\.\s+(?=(?:The|A|An|Let|For|Given|Consider|Suppose|Find|Calculate|Determine|Solve)\b)/g;
  const offsets=[...maskMath(s).matchAll(boundary)].map(match=>match.index??0).filter(index=>index>0&&s[index-1]!=='\n'&&(!/[<>=+*/−-]\s*$/.test(s.slice(Math.max(0,index-25),index))||/<\/(?:table|p|div)>\s*$/i.test(s.slice(Math.max(0,index-25),index))));
  for(const index of offsets.reverse())s=s.slice(0,index)+'\n'+s.slice(index);
  // Restore detached PDF labels only when nearby rows establish a consecutive
  // option sequence. Wrapped text may occur between those rows.
  const rows=s.split('\n');
  const detached=rows.flatMap((line,index)=>/^[.、:]/.test(line.trim())&&/^[A-F]$/.test(rows[index+1]?.trim()??'')
    ?[{index,label:rows[index+1].trim()}]:[]);
  for(const [n,row] of detached.entries()){
    const connected=(other:typeof row|undefined)=>other&&Math.abs(other.index-row.index)<12
      &&Math.abs(other.label.charCodeAt(0)-row.label.charCodeAt(0))===1
      &&!rows.slice(Math.min(row.index,other.index),Math.max(row.index,other.index)).some(line=>EXERCISE_START.test(line)||ANSWER_RE.test(line));
    if(connected(detached[n-1])||connected(detached[n+1])){rows[row.index]=row.label+rows[row.index].trimStart();rows[row.index+1]='';}
  }
  s=rows.join('\n');
  // Leading labels are joined only to a following delimited choice.
  s = s.replace(/^([A-F])[ \t]*\n[ \t]*([.、:;)][^\n]+)$/gm, '$1$2');
  // Two complete A/B and C/D rows establish an option list even without
  // punctuation. Single bare-letter prose rows remain untouched.
  s = s.replace(/^([ \t]*)A[ \t]+([^\n]+?)[ \t]+B[ \t]+([^\n]+)\n[ \t]*C[ \t]+([^\n]+?)[ \t]+D[ \t]+([^\n]+)$/gm,
    (_row,indent:string,a:string,b:string,c:string,d:string)=>[a,b,c,d].every(value=>/^[a-z][a-z0-9_+.-]*$/i.test(value.trim()))
      ?`${indent}A. ${a}\nB. ${b}\nC. ${c}\nD. ${d}`:_row);
  const normalized: string[] = [];
  const deferredLabeledAnswers: string[] = [];
  for (const line of s.split("\n")) {
      // Inline labelled answers often appear in the stem before a separately
      // wrapped option row. Keep them until the next question boundary so the
      // options remain parseable, then close the current block with the answer.
      if (deferredLabeledAnswers.length && Q_START.test(line)) {
        normalized.push(...deferredLabeledAnswers.splice(0));
      }
      let labeledAnswer: string | null = null;
      if (/^\s*【\s*第\s*\d+\s*页\s*】\s*$/.test(line)) continue;
      let l = line
        // First remove an inline labelled answer. Append its canonical answer
        // after this source line has been split so following choices stay in
        // the question area instead of being swallowed as answer text.
        .replace(PAREN_LABELED_ANSWER, (_match, answer: string) => {
          labeledAnswer ??= answer;
          return "(    )";
        })
        // 粘连的 "答案:" / "解析:" 前断行(不在括号后断;"回答:/解答:"等词不断)
        .replace(/(?<=[^\s((的])(?=【?\s*(?:参考|正确|标准)?答案\s*[::])/g, "\n")
        // `乙答：“…”` is dialogue, not an inline answer field.
        .replace(/(?<=[^\s((回解作问应对])(?=答\s*[::](?!\s*[“"'「『]))/g, "\n")
        .replace(/(?<=[^\s((])(?=【?\s*解析\s*[::])/g, "\n");
      // 答案值与下一题号粘连:"答案:C2.下一题…" / "答案:B。 2、…" → 在答案值后断行
      l = l.replace(
        new RegExp(
          `((?:(?:【\\s*(?:参考|正确|标准)?答案\\s*】|(?:参考|正确|标准)?答案)\\s*[::]?\\s*|答\\s*[::]\\s*)${ANS_TOKEN})\\s*[。..]?\\s*(?=(?:第\\s*\\d{1,3}\\s*题|[(]\\s*\\d{1,3}\\s*[)]|\\d{1,3}\\s*[..、、)])\\S)`,
          "g"
        ),
        "$1\n"
      );
      if (deferredLabeledAnswers.length && l.split("\n").some(value => ANSWER_RE.test(value))) {
        deferredLabeledAnswers.length = 0;
      }
      normalized.push(...l.split("\n").flatMap(splitInlineOptions));
      if (labeledAnswer) deferredLabeledAnswers.push(`答案:${labeledAnswer}`);
  }
  normalized.push(...deferredLabeledAnswers);
  return normalized.join("\n");
}

// ---------- 章节标题(如"第一章 绪论") ----------

/** 只认"第X章/节/部分/篇/讲"、"导论/绪论"类开篇标题,或"Chapter N"/"Unit N"这类明确的章节标题写法 */
/** \b 在汉字后不生效(汉字非 \w),中文分支不加 \b;英文分支保留避免误匹配 "Chapters"/"Units" */
const CHAPTER_RE = /^\s*(?:第\s*[一二三四五六七八九十百千0-9]+\s*[章节部分篇讲]|导论|绪论|导言|引言|总论|Chapter\s*\d+\b|Unit\s*\d+\b)/i;

function chapterHint(line: string): string | null {
  const t = line.trim();
  if (!t || t.length > 60 || t.length < 2) return null;
  if (!CHAPTER_RE.test(t)) return null;
  // 排除 "第3题""第12题" 这类题号写法(章节标题不会跟"题"字)
  if (/^第\s*[一二三四五六七八九十百千0-9]+\s*题/.test(t)) return null;
  return t.replace(/[::]\s*$/, "");
}

/** 章节标题紧跟的说明行,如"(本章单选题20道,多选题10道,合计30道)",纯元信息,直接丢弃,不并入任何题目 */
function isChapterMeta(line: string): boolean {
  const t = line.trim();
  return /^[(（]\s*本[章节部分篇讲][^)）]{0,40}[)）]\s*$/.test(t);
}

/** 题库前言/说明区起始行,如"说明:""使用说明"。区内"1. 2. 3."式编号是说明条目,不是题目 */
function isFrontMatterStart(line: string): boolean {
  const t = line.trim();
  return /^(?:使用)?说明\s*[::]?\s*$/.test(t) || /^(?:编者|编写)?(?:前言|凡例)\s*[::]?\s*$/.test(t);
}

// ---------- 章节标题(题型提示) ----------

/**
 * 只把「标题形态」的行当章节标题:去掉编号后必须以题型关键词起头,
 * 且其后只允许"题"字与分数/数量说明。
 * "一、单选题"“三、简答题(每题5分)"→ 标题;
 * "3.判断链表是否有环…"“1.试论述…"“2、名词解释:机会成本"→ 普通题目,绝不吞。
 */
function sectionHint(line: string): QType | null {
  let t = line.trim();
  if (!t || t.length > 40) return null;
  t = t.replace(/^[一二三四五六七八九十0-9]+\s*[、..::]\s*/, "").replace(/^【\s*|\s*】$/g, "").trim();
  const m = t.match(/^(单项选择|多项选择|不定项选择|单选|多选|不定项|判断|填空|简答|问答|论述|名词解释|编程|程序设计|选择|计算|证明|综合|应用|操作)\s*(题)?/);
  if (!m) return /^WPS(?:文字|表格|演示)$/.test(t)?'short':null;
  const rest = t.slice(m[0].length).trim();
  // 剩余内容只能为空、或括号包起来的说明、或 ":共N题/(每题2分)"式说明
  const restOk =
    rest === "" ||
    /^[((〔\[].{0,30}[))〕\]]?\s*[::]?$/.test(rest) ||
    /^[::]\s*(?:[((〔\[].{0,30}|共.{0,20})?$/.test(rest);
  if (!restOk) return null;
  const k = m[1];
  if (/多项|多选|不定项/.test(k)) return "multiple";
  if (/单项|单选|选择/.test(k)) return "single";
  if (k === "判断") return "judge";
  if (k === "填空") return "fill";
  return "short"; // 简答 | 问答 | 论述 | 名词解释
}

// ---------- 答案 token 解析 ----------

function parseAnswerToken(s: string, hasOptions: boolean): { value: string; kind: "letters" | "judge" | "text" } | null {
  const sourceRaw=s.trim();
  let raw = sourceRaw;
  const annotatedChoice = hasOptions ? raw.split('\n',1)[0].match(/^([A-F](?:[\s,、]*[A-F]){0,5})\s*[（(][^()（）\n]+[）)]\s*[。.]?$/i) : null;
  if (annotatedChoice) raw = annotatedChoice[1];
  raw = raw.replace(/^[是为::\s]+/, ""); // "答案是B" / "答案为对"
  raw = raw.replace(/[\s。..;;,,!!))】]+$/g, ""); // 去尾部标点:"B。" "ABD。"
  const t = raw.replace(/[\s,,、。]/g, "").toUpperCase();
  if (!t) return null;
  // 无选项时单个 F/T 是判断题答案,不是选项字母
  if (!hasOptions && /^(F|FALSE|N|NO)$/.test(t)) return { value: "错", kind: "judge" };
  if (!hasOptions && /^(T|TRUE|Y|YES)$/.test(t)) return { value: "对", kind: "judge" };
  if (/^[A-F]{1,6}$/.test(t)) return { value: [...new Set(t.split(""))].sort().join(""), kind: "letters" };
  if (/^(对|√|正确|T|TRUE|YES)$/.test(t)) return { value: "对", kind: "judge" };
  if (/^(错|×|X|错误|F|FALSE|NO)$/.test(t)) return { value: "错", kind: "judge" };
  if (!hasOptions) return { value: sourceRaw, kind: "text" };
  return null;
}

// ---------- 分块 ----------

interface Block { hint: QType | null; coding: boolean; chapter: string; lines: string[]; number?: number; numberStyle: "paren" | "other"; example?:boolean; context?:string[]; materialGroup?:boolean; contextAnchor?:string; section?:string; sharedOptions?:string[]; choiceRange?:{from:number;to:number};listening?:boolean;contextMissing?:boolean }

function looksLikeQuestion(rest: string): boolean {
  const t = rest.trim();
  if (/^【\s*材料\s*】/.test(t)) return true;
  if (/^[(（]\s*\d+\s*分\s*[)）]/.test(t)) return true; // 高考卷「(4分)题干」即使很短也是新题
  if (hasEnglishQuestionIntent(t)) return true;
  if (t.length < 6) return false;
  return (
    t.length >= 20 ||
    hasEnglishQuestionIntent(t) ||
    /[??]|\(\s*\)|_{2,}|【\s*】|下列|以下|关于|哪|什么|如何|为什么|简述|论述|试述|名词解释|属于|不属于|正确的是|错误的是/.test(t)
  );
}

/** 上一题折行留下的「33.6亿元」「3.5*」,不要当成新题号。 */
function isDecimalResidue(rest: string): boolean {
  return /^\d+(?:\.\d+)*\s*(?:亿|万|元|吨|公斤|千米|%|％|[*×])(?![是多少等于为])/.test(rest.trim());
}

/** 高考政治「1事物的矛盾… / 2在矛盾普遍性…」是题肢,不是题号。NFKC 后①会变成 1。 */
function isChoiceLimbChain(line: string, next: string): boolean {
  return /^[1-6][\p{Script=Han}]/u.test(line.trim()) && /^[1-6][\p{Script=Han}]/u.test(next.trim());
}

function splitBlocks(text: string): { blocks: Block[]; preamble: string[] } {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  const preamble: string[] = [];
  let cur: Block | null = null;
  let hint: QType | null = null;
  let coding = false;
  let chapter = "";
  let lastNum: number | null = null;
  let sectionReset = false;
  let inFrontMatter = false;
  let sharedContext: string[] | undefined;
  let sharedMaterial=false;
  let sharedAnchor:string|undefined;
  let section:string|undefined;
  let listening=false;
  let sharedOptions:string[]|undefined,choiceRange:{from:number;to:number}|undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const range=line.match(/^\s*第\s*(\d{1,3})\s*[-~—–]\s*(\d{1,3})\s*题\s*$/);
    if(range){
      if(cur)blocks.push(cur);
      choiceRange={from:Number(range[1]),to:Number(range[2])};sharedOptions=undefined;sharedContext=undefined;
      sharedAnchor=line.trim();
      cur={hint,coding:false,chapter,lines:[],numberStyle:'other',choiceRange,section};
      continue;
    }
    const example = line.match(EXERCISE_START);
    const materialGroup=/^\s*[（(][一二三四五六七八九十]+[）)]\s*$/.test(line);
    if (example||materialGroup) {
      if (cur) blocks.push(cur);
      const number = example?.[1] ?? example?.[2] ?? example?.[3];
      sharedContext = undefined;sharedOptions=undefined;choiceRange=undefined;
      sharedMaterial=materialGroup;
      sharedAnchor=line.trim();
      cur = {hint:null,coding:false,chapter,lines:[example?line.slice(example[0].length):''],example:true,materialGroup,contextAnchor:sharedAnchor,section,
        ...(number ? {number:Number(number)} : {}),numberStyle:'other'};
      hint = null; coding = false; lastNum = number ? Number(number) : null;
      sectionReset = false; inFrontMatter = false;
      continue;
    }
    const ch = chapterHint(line);
    if (ch) {
      if(cur){blocks.push(cur);cur=null;}
      sharedContext = undefined;
      sharedMaterial=false;
      chapter = ch;
      sectionReset = true;
      inFrontMatter = false;
      continue;
    }
    if (isChapterMeta(line)) continue;
    if (isFrontMatterStart(line)) {
      inFrontMatter = true;
      continue;
    }
    if (inFrontMatter) {
      if (line.trim()) preamble.push(line);
      continue;
    }
    if (cur) {
      let nj = i + 1;
      while (nj < lines.length && !lines[nj].trim()) nj++;
      if (isChoiceLimbChain(line, lines[nj] ?? "")) { cur.lines.push(line); continue; }
    }
    const sectionNumber=line.match(/^\s*([一二三四五六七八九十]+)\s*[、.]\s*/)?.[1];
    if(sectionNumber){section=sectionNumber;listening=/听\s*力|Listening/i.test(line);}
    const chineseQuestion=line.match(/^\s*([一二三四五六七八九十]+)[、.]\s*(?=[（(]本题\s*\d+分|求|计算|证明|讨论)/);
    const h = chineseQuestion?null:sectionHint(line);
    if (h) {
      sharedContext = undefined;
      sharedMaterial=false;
      hint = h;
      coding = /编程|程序设计/.test(line);
      sectionReset = true;
      continue;
    }
    const bareNumber = line.match(/^\s*(\d{1,3})(?:\s+(?=\S)|(?=[\p{Script=Han}]))/u);
    const isolated=line.match(/^\s*(\d{1,3})\s*$/);
    const isolatedTail=lines.slice(i+1,i+40);
    const firstFollowing=isolatedTail.find(value=>value.trim())??'';
    const diagramNumber=isolatedTail.slice(0,25).filter(value=>/^\s*[A-Z0-9−–-]+\s*$/.test(value)).length>=4;
    const isolatedQuestion=isolated&&lastNum!==null&&Number(isolated[1])===lastNum+1
      &&hasEnglishQuestionIntent(isolatedTail.join('\n'))&&(hasEnglishQuestionIntent(firstFollowing)||diagramNumber);
    const followingIntent=bareNumber&&hasQuestionIntent([line.slice(bareNumber[0].length),...lines.slice(i+1,i+8).filter((value,index,array)=>!array.slice(0,index).some(v=>/^\s*\d{1,3}[.、)]|^\s*\d{1,3}\s+[A-Za-z]/.test(v)))].join('\n'));
    const chineseNumber=chineseQuestion?chineseQuestion[1].split('十').reduce((total,part,index,array)=>array.length===1?'一二三四五六七八九'.indexOf(part)+1:index===0?(part?'一二三四五六七八九'.indexOf(part)+1:1)*10:total+(part?'一二三四五六七八九'.indexOf(part)+1:0),0):null;
    if(chineseQuestion){hint='short';sectionReset=true;}
    const m: Array<string | undefined> | null = (chineseQuestion?[chineseQuestion[0],undefined,undefined,undefined,String(chineseNumber)]:null) ?? line.match(Q_START) ?? (isolatedQuestion?[line,undefined,undefined,undefined,isolated![1]]:bareNumber && !/^\s*[A-Z][A-Z\d_-]+\s*:/.test(line.slice(bareNumber[0].length)) && (lastNum!==null?Number(bareNumber[1])===lastNum+1:followingIntent) && looksLikeQuestion(line.slice(bareNumber[0].length)) ? [bareNumber[0],undefined,undefined,undefined,bareNumber[1]] : null);
    if (m) {
      const num: number = Number(m[1] ?? m[2] ?? m[3] ?? m[4]);
      const rest = line.slice(m[0]!.length);
      let immediateNextIndex=i+1;while(immediateNextIndex<lines.length&&!lines[immediateNextIndex].trim())immediateNextIndex++;
      const immediateNext=lines[immediateNextIndex]??"";
      const parenthesized=m[2]!==undefined;
      if(cur&&/^\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(rest)){cur.lines.push(line);continue;}
      if(cur&&num===0&&/^\d/.test(rest)){cur.lines.push(line);continue;}
      if(cur&&/^\d(?:[.\d\s−-]*\d)?\s*$/.test(rest)){cur.lines.push(line);continue;}
      if(cur&&!sectionReset&&!chineseQuestion&&hint==='short'&&lastNum!==null&&num<=lastNum&&!hasQuestionIntent(rest)){cur.lines.push(line);continue;}
      if(cur&&parenthesized&&cur.numberStyle!=="paren"){
        const hasStructure=cur.lines.some(value=>OPTION_RE.test(value)||ANSWER_RE.test(value)||EXPLAIN_RE.test(value));
        let nextIndex=i+1;while(nextIndex<lines.length&&!lines[nextIndex].trim())nextIndex++;
        const nextNumber=lines[nextIndex]?.match(/^\s*\(\s*(\d{1,3})\s*\)/)?.[1];
        const alreadyHasLimb=cur.lines.some(value=>/^\s*\(\s*\d{1,3}\s*\)/.test(value));
        if(!hasStructure&&!(OPTION_RE.test(immediateNext)&&hasQuestionIntent(rest))&&(alreadyHasLimb||Number(nextNumber)===num+1)){cur.lines.push(line);continue;}
      }
      if (cur && isDecimalResidue(rest) && !(num === (lastNum ?? 0) + 1 && (hasQuestionIntent(rest) || ANSWER_RE.test(immediateNext) || /^\s*A[).、:]\s*/.test(immediateNext)))) { cur.lines.push(line); continue; }
      // Printed source-code line numbers are not exercise numbers.
      if (cur && !ANSWER_RE.test(immediateNext) && !sectionReset && hint !== "fill" && cur.lines.filter(l => OPTION_RE.test(l)).length < 3 && !/[?？]|下列|以下|哪|的值|表达式|题目|输出结果/.test(rest) && (/^(?:public|private|protected|static|class|interface|import|package|return|throw|try|catch|else|if|for|while|switch|case|break|continue|System\.|String\s|int\s|boolean\s|double\s|float\s|char\s|long\s|void\s)\b/.test(rest)
        || /^[A-Z][\w.<>,\[\]]*\s+[A-Za-z_$][\w$]*\s*(?:=|;)/.test(rest)
        || /^[A-Za-z_$][\w.$]*(?:\s*=|\s*\([^？?]*[;{]\s*$)/.test(rest)
        || /^[{}]/.test(rest) || /^[A-Z][A-Za-z]*\s*\{/.test(rest))) {
        cur.lines.push(line); continue;
      }
      if (cur && hint === "short" && /^\s*\(/.test(line)) { cur.lines.push(line); continue; }
      // 下一非空行是答案/选项行 → 这一定是题干,不是答案要点
      let ni = i + 1;
      while (ni < lines.length && !lines[ni].trim()) ni++;
      const next = lines[ni] ?? "";
      const nextIsStructure = ANSWER_RE.test(next) || OPTION_RE.test(next);
      let futureHasAnswer=false;
      for(let look=ni;look<lines.length;look++){
        if(look>i+1&&Q_START.test(lines[look]))break;
        if(ANSWER_RE.test(lines[look])){futureHasAnswer=true;break;}
      }
      // 当前块已进入答案/解析区后,编号行更可能是"答案要点 1. 2. 3.":
      // 需要编号连续且有题干特征才开新块;常规区则宽松(连续 或 像题干)
      const inAnswerZone = cur !== null && cur.lines.some((l) => ANSWER_RE.test(l) || EXPLAIN_RE.test(l));
      const seqOk =
        lastNum === null || num === lastNum + 1 || (sectionReset && num <= 1) || /^\s*第\s*\d/.test(line);
      const materialHead=/^【\s*材料\s*】/.test(rest.trim());
      const accept =
        cur === null ||
        sectionReset || // 刚遇到章节标题,紧随的编号行必是新题
        materialHead || // 阅读材料题头必须开新题,即使上一题答案区出现了「35．」这类残留题号
        (inAnswerZone
          ? (seqOk && (looksLikeQuestion(rest) || nextIsStructure || (lastNum!==null&&num===lastNum+1&&futureHasAnswer)))
            || (nextIsStructure && lastNum !== null && num > lastNum && looksLikeQuestion(rest))
          : seqOk || looksLikeQuestion(rest) || nextIsStructure);
      if (accept) {
        if(cur?.choiceRange&&cur.number===undefined){
          const sample:number=cur.lines.findIndex(value=>/^\s*(?:例如|例句|Example)\s*[:：]/i.test(value));
          const optionLines:string[]=[...cur.lines];
          sharedOptions=optionLines.slice(0,sample<0?optionLines.length:sample).filter(line=>line.trim());
        } else if (cur?.example&&!cur.lines.some(value=>OPTION_RE.test(value)||ANSWER_RE.test(value)||EXPLAIN_RE.test(value))) {
          sharedContext = cur.lines.filter(value=>value.trim());
        } else if (cur) blocks.push(cur);
        let previous=i-1;while(previous>=0&&!lines[previous].trim())previous--;
        const phonetic=lines[previous]?.trim();
        const prefixed=!!phonetic&&/^[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+$/u.test(phonetic)&&/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/u.test(phonetic)&&/\(\s*\)/.test(rest);
        if(prefixed&&blocks.at(-1)){const last=blocks.at(-1)!;let at=last.lines.length-1;while(at>=0&&!last.lines[at].trim())at--;if(last.lines[at]?.trim()===phonetic)last.lines.splice(at,1);}
        cur = { hint, coding, chapter, lines: prefixed?[phonetic!,rest]:[rest], number: num, numberStyle: parenthesized ? "paren" : "other",section,listening,contextMissing:/\btable\b/i.test(rest)&&/<table\b|^\s*\|[ |:-]+\|\s*$/im.test([...preamble,...((cur as Block|null)?.lines??[])].join('\n')),context:sharedContext,materialGroup:sharedMaterial,contextAnchor:sharedAnchor,...(choiceRange&&num>=choiceRange.from&&num<=choiceRange.to?{sharedOptions,choiceRange}:{}) };
        lastNum = Number.isFinite(num) ? num : lastNum;
        sectionReset = false;
        continue;
      }
    }
    // An explicit exercise stem followed by consecutive labelled choices is
    // still an original when the printed source has no question number.
    if (!m && (!cur || cur.lines.some(value => ANSWER_RE.test(value) || EXPLAIN_RE.test(value)) || cur.lines.filter(value => OPTION_RE.test(value)).length >= 2)
      && !OPTION_RE.test(line) && !ANSWER_RE.test(line) && !EXPLAIN_RE.test(line) && hasQuestionIntent(line)) {
      let next = i + 1; while (next < lines.length && !lines[next].trim()) next++;
      let choices = 0;
      if (lines[next]?.match(OPTION_RE)?.[1] === "A") {
        for (let look = next; look < lines.length; look++) {
          const value = lines[look];
          if (!value.trim()) continue;
          const option = value.match(OPTION_RE);
          if (option) {
            if (option[1].charCodeAt(0) !== 65 + choices) break;
            choices++;
          } else if (ANSWER_RE.test(value) || EXPLAIN_RE.test(value) || Q_START.test(value) || hasQuestionIntent(value)) break;
        }
      }
      if (choices >= 2) {
        if (cur) blocks.push(cur);
        cur = { hint, coding, chapter, lines: [line], numberStyle: "other",section };
        sectionReset = false;
        continue;
      }
    }
    if (cur) cur.lines.push(line);
    else if (line.trim()) preamble.push(line);
  }
  if (cur) blocks.push(cur);
  return { blocks, preamble };
}

// ---------- 单块解析 ----------

/** Numbering and length alone are not evidence that prose is an exercise. */
function hasEnglishQuestionIntent(stem:string){return /(?:^|[\n.!?:,;]\s*|\([a-z]\)\s*)(?:find|calculate|determine|explain|write|show|state|complete|give|evaluate|prove|sketch|draw|shade|mark|factorise|simplify|solve|what|which|how|why|select|choose|estimate|approximate|work out|rearrange|describe|list|construct|measure|convert|insert|label|express|round)\b/i.test(stem);}

export function hasQuestionIntent(stem: string): boolean {
  const trimmed = stem.trim();
  // API manuals commonly number imperative-looking procedure steps such as
  // "计算签名：签名 = HMAC(...)". A labelled assignment is a definition/example,
  // not a question merely because its first verb is "计算".
  if (!/[?？]|_{2,}|＿{2,}|[（(]\s*[）)]|【\s*】/.test(trimmed)
    && /^[^:：\n]{1,30}[:：]\s*[^=\n]{0,40}=\s*\S/.test(trimmed)) return false;
  // Describing a training/research topic does not ask the reader to answer it.
  if (!/[?？]|_{2,}|＿{2,}|[（(]\s*[）)]|【\s*】/.test(trimmed)
    && /^(?:如何|为什么|什么).+是[^。！？?\n]*(?:主题|方向|课题|议题)[。.]?$/.test(trimmed)) return false;
  return /[?？]|_{2,}|＿{2,}|[（(]\s*[）)]|【\s*】/.test(stem)
    || hasEnglishQuestionIntent(trimmed)
    || /^(?:\s*\d+[.、)）]\s*)?(?:请(?:解释|说明|简述|论述|分析|比较|计算|回答|判断|填写|选择|证明|写出|列出)|试(?:述|论|分析|计算|证明)|从所给|从下列|简述|论述|名词解释|计算|求(?:出|解|证)|证明|判断|下列|以下|什么|为什么|如何|哪)/.test(trimmed);
}

/** Numbered exercises often put their task after several lines of conditions.
 * Require an explicit request line; a supplied proof or descriptive prose is
 * not a request merely because it mentions calculation or proof. */
function hasFollowingQuestionTask(stem:string){
  return /(?:\n|[。；;，,:：])\s*(?:\(\d{1,2}\)\s*)?(?:求(?:证|解|出)|请(?:解释|说明|简述|论述|分析|比较|计算|回答|判断|填写|选择|证明|写出|列出)|试(?:述|论|分析|计算|证明))/.test(stem);
}

function parseBlock(block: Block): { q: DraftQuestion | null; confident: boolean; warnings: string[] } {
  const stemLines: string[] = [];
  const options: string[] = [];
  const optionLetters: string[] = [];
  let answerRaw: string | null = null;
  let explanation = "";
  let suspicious = false; // 块内出现了"不该出现"的结构(第二个答案行/解析区里冒出选项),疑似吞了下一题
  let mode: "stem" | "options" | "answer" | "explain" = "stem";

  // A/B may name classes in the stem; the final A-led option sequence is the answer list.
  const answerBoundary = block.lines.findIndex(line => ANSWER_RE.test(line) || EXPLAIN_RE.test(line));
  const questionLines = answerBoundary < 0 ? block.lines : block.lines.slice(0, answerBoundary);
  const optionStart = block.sharedOptions?.length ? -1 : questionLines.findIndex((line, i) => line.match(OPTION_RE)?.[1] === "A"
    && questionLines.slice(i + 1).some(next => next.match(OPTION_RE)?.[1] === "B"));
  for (const [lineIndex, originalLine] of block.lines.entries()) {
    let line = originalLine;
    if (!line.trim()) continue;
    // Decorated page numbers are layout, including PDFs that place the number
    // on either side of a separate dash row. Bare numerical answers stay intact.
    if (/^\s*[-－—–]\s*(?:\d+\s*)?[-－—–]?\s*$/.test(line)
      || /^\s*\d+\s*$/.test(line) && [block.lines[lineIndex-1],block.lines[lineIndex+1]]
        .some(neighbor=>neighbor!==undefined&&/^\s*[-－—–](?:\s*[-－—–])*\s*$/.test(neighbor))) continue;
    // 题干开头紧跟无空格括号答案,如"(C)是科技发展的灵魂…":与选项行"(A)内容"同形,
    // 但仍处于未见任何选项的题干阶段,大概率是嵌入式答案而非选项。补内部空格,
    // 避开 OPTION_RE 误吞,后续走既有的题干内答案提取(PAREN_ANSWER)
    if (mode === "stem" && optionLetters.length === 0) {
      const glued = line.match(/^\s*[(（]([A-F]{1,6}|对|错|√|×|正确|错误)[)）](?=\S)/);
      if (glued) line = line.replace(glued[0], `( ${glued[1]} )`);
    }
    const ans = line.match(ANSWER_RE);
    const exp = line.match(EXPLAIN_RE);
    const wrappedMarker = mode === "options" && optionLetters.length >= 2
      && line.trim()[0] === String.fromCharCode(optionLetters.at(-1)!.charCodeAt(0) + 1)
      ? line.match(/^\s*([A-F])\s*[).、:;]\s*()$/) : null;
    const opt = block.hint === "short" || block.hint === "fill" || optionStart < 0 || lineIndex < optionStart ? null : line.match(OPTION_RE) ?? wrappedMarker;
    if (exp) {
      if (explanation) suspicious = true;
      explanation = explanation ? explanation + "\n" + exp[1] : exp[1];
      mode = "explain";
    } else if (ans && mode === "explain") {
      explanation += "\n" + line.trim();
    } else if (ans && answerRaw === null) {
      answerRaw = ans[1];
      mode = "answer";
    } else if (ans && answerRaw !== null) {
      suspicious = true; // 一个块里第二个答案行:大概率吞了下一题
      mode = "answer";
    } else if (opt && mode !== "explain") {
      options.push(opt[2]);
      optionLetters.push(opt[1]);
      mode = "options";
    } else if (opt && mode === "explain") {
      suspicious = true; // 解析区里出现选项行:大概率吞了下一题
      explanation += "\n" + line.trim();
    } else if (mode === "stem") {
      stemLines.push(line.trimEnd());
    } else if (mode === "options" && options.length) {
      options[options.length - 1] = [options[options.length - 1], line.trim()].filter(Boolean).join(" ");
    } else if (mode === "answer" && answerRaw !== null) {
      if (parseAnswerToken(answerRaw, options.length >= 2)?.kind !== 'text' && parseAnswerToken(answerRaw, options.length >= 2)
        && !/^\s*[A-F](?:[\s,、]*[A-F])*\s*$/.test(line)) {
        explanation += (explanation ? '\n' : '') + line.trim();
        mode = 'explain';
      } else answerRaw += "\n" + line;
    } else if (mode === "explain") {
      explanation += "\n" + line.trim();
    }
  }

  let stem = stemLines.join("\n").trim();
  // A complete implementation supplied with a programming exercise is a source
  // reference. Code-reading and incomplete-code exercises retain code in the stem.
  if (block.coding && answerRaw === null) {
    const lines = stem.split("\n");
    const split = lines.findIndex(line => /^\s*(?:程序分析\s*:|\/\/|\/\*|import\s|package\s|(?:public\s+)?class\s)/.test(line));
    const prompt = lines.slice(0, split).join("\n");
    const supplied = lines.slice(split).join("\n");
    if (split > 0 && /\bclass\s+\w+|public\s+static\s+void\s+main\s*\(/.test(supplied)
      && !/(?:以下|下列)(?:的)?(?:程序|代码)|阅读|分析.*(?:程序|代码)|(?:程序|代码).*分析|补全|填空/.test(prompt)
      && !/_{2,}|TODO|FIXME/.test(supplied)) {
      stem = prompt.trim();
      answerRaw = supplied;
    }
  }
  // 题干尾部页码标注,如"【P2】""【P17-19】""【P3、4】",对刷题无意义,去除
  stem = stem.replace(/\s*【\s*P\.?\s*\d+[\d\-—–、,，\s]*】\s*$/, "").trim();
  if(!stem&&block.choiceRange&&block.number!==undefined)stem=`第${block.number}题`;
  // 过短的"题干"(如文末答案表被切出的 "A")不是题,整块退给 AI
  if (!stem || stem.replace(/[\s..、、::()()]/g, "").length <= 2) {
    return { q: null, confident: false, warnings: ["unrecognized_block"] };
  }

  // 题干括号内嵌答案:"同(C)相结合" / "(ABD)" / "(√)",提取后回填空位
  const parenMatches = [...stem.matchAll(PAREN_ANSWER)].filter(match => {
    const before=stem.slice(Math.max(0,(match.index??0)-12),match.index);
    const after=stem.slice((match.index??0)+match[0].length,(match.index??0)+match[0].length+12);
    if(/基因\s*$/.test(before)&&/^对.*基因\s*\([a-z]\)/.test(after))return false;
    const letters = match[1].replace(/[\s,、]/g, "");
    if (!/^[A-F]+$/.test(letters)) return true;
    // An implicit answer must name distinct options that actually exist.
    // Repeated letters in acronyms (for example FCFF) are source text.
    return letters.length === 1 || (new Set(letters).size === letters.length
      && options.length > 0 && [...letters].every(letter => letter.charCodeAt(0) - 65 < options.length));
  });
  if (answerRaw === null && parenMatches.length === 1) {
    answerRaw = parenMatches[0][1];
    stem = stem.replace(parenMatches[0][0], "(    )").trim();
  } else if (answerRaw !== null && parenMatches.length === 1) {
    // 答案行已给出,但题干里还留着 "(C)" 明文答案 → 挖空防剧透
    const inParen = parseAnswerToken(parenMatches[0][1], options.length > 0);
    const fromLine = parseAnswerToken(answerRaw, options.length > 0);
    if (inParen && fromLine && inParen.value === fromLine.value) {
      stem = stem.replace(parenMatches[0][0], "(    )").trim();
    }
  }

  const parsed = answerRaw !== null ? parseAnswerToken(answerRaw, options.length > 0) : null;
  // Keep ambiguous numbered prose available to AI, but never publish it as an original.
  if (!block.hint && !block.choiceRange && options.length < 2 && !parsed && !hasQuestionIntent(stem.split('\n')[0])&&!(/^[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+$/u.test(stem.split('\n')[0])&&hasQuestionIntent(stem.split('\n')[1]??''))&&!hasEnglishQuestionIntent(stem)&&!(block.number!==undefined&&hasFollowingQuestionTask(stem))&&!(block.example&&hasQuestionIntent(stem))) {
    return { q: null, confident: false, warnings: ["no_question_evidence"] };
  }


  // 题型推断:章节提示优先,其次由结构推断
  let type: QType;
  const blank = /_{2,}|＿{2,}|【\s*】|\(\s*\)/.test(stem) && options.length === 0&&!/^\s*\([a-z]\)\s+\S/m.test(stem);
  if (options.length >= 2) {
    if (block.hint === "multiple" || (parsed?.kind === "letters" && parsed.value.length > 1)) type = "multiple";
    else type = "single";
  } else if (block.hint === "judge" || parsed?.kind === "judge") {
    type = "judge";
  } else if (block.hint === "short") {
    type = "short";
  } else if (block.hint === "fill" || (blank && (parsed === null || parsed.kind === "text"))) {
    type = "fill";
  } else if (parsed?.kind === "text") {
    type = parsed.value.length > 40 ? "short" : "fill";
  } else {
    type = options.length ? "single" : "short";
  }

  let answer = "";
  if (parsed) {
    if (type === "single" || type === "multiple") {
      if (parsed.kind === "letters") answer = parsed.value;
    } else if (type === "judge") {
      answer = parsed.kind === "judge" ? parsed.value : "";
    } else {
      answer = parsed.kind === "text" ? parsed.value : answerRaw?.trim() ?? "";
    }
  }

  const q: DraftQuestion = {
    type,
    stem,
    options,
    answer,
    explanation: explanation.trim() || undefined,
    chapter: block.chapter || undefined,
  };

  // 置信度:结构完整 + 答案匹配题型;不确定的进 AI 兜底,绝不静默吞
  const warnings: string[] = [];
  let confident = !suspicious;
  if (suspicious) warnings.push("mixed_question_structure");
  if (type === "single" && answer.length > 1) {
    confident = false;
    warnings.push("multiple_answers_for_single_choice");
  }
  if (options.length === 1) {
    confident = false;
    warnings.push("insufficient_options");
  }
  // 明明标注了答案却没解析出来(如 "答案:C2.下一题…" 粘连污染)→ AI 重解
  if (answerRaw !== null && answerRaw.trim() && !parsed) {
    confident = false;
    warnings.push("unrecognized_answer");
  }
  // 答案字母超出实际选项范围(如 4 个选项答 F)
  if ((type === "single" || type === "multiple") && answer && optionLetters.length) {
    if (![...answer].every((c) => optionLetters.includes(c))) {
      confident = false;
      warnings.push("answer_out_of_range");
    }
  }
  // 选项字母出现重复(A,B,C,D,A,B…):吞了下一题的选项
  if (new Set(optionLetters).size !== optionLetters.length) {
    confident = false;
    warnings.push("duplicate_option_labels");
  }
  if(optionLetters.some((letter,i)=>letter!==String.fromCharCode(65+i))){
    confident=false;warnings.push('nonconsecutive_option_labels');
  }
  // 括号里挖出了字母答案却没有任何选项 → 结构不完整
  if (parsed?.kind === "letters" && options.length === 0) {
    confident = false;
    warnings.push("answer_without_options");
  }
  if (/下图|如图|图中|图所示/.test(stem) || /\b(?:diagram|graph|grid|scale drawing)\b/i.test(stem) || /(?:下面的?\s*[^。\n]{0,12}图形|(?:以下|下[图表]|所给的?)[^。\n]{0,20}(?:图形|柱状图)|横轴位置|填入问号处[^。\n]{0,20}规律)/.test(stem)) {
    confident=false;
    warnings.push('visual_context_required');
  }
  return { q, confident, warnings };
}

function decodeBase64UrlJson(value:string):unknown{
  try{
    const base64=value.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(value.length/4)*4,"=");
    const binary=atob(base64),bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }catch{return null;}
}

function parseStructuredOriginals(raw:string):ParseOutput|null{
  const marker=/^\s*(\d{1,3})\.\s*<!--\s*sushua-original-v1:([A-Za-z0-9_-]+)\s*-->\s*/gm;
  const matches=[...raw.matchAll(marker)];
  if(!matches.length||raw.slice(0,matches[0].index).trim())return null;
  const questions:DraftQuestion[]=[],blocks:ParsedBlock[]=[];
  for(let index=0;index<matches.length;index++){
    const match=matches[index],payload=decodeBase64UrlJson(match[2]);
    if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
    const value=payload as Record<string,unknown>,stem=typeof value.stem==="string"?value.stem.trim():"";
    const options=Array.isArray(value.options)&&value.options.every(option=>typeof option==="string")?value.options as string[]:null;
    let answer=typeof value.answer==="string"?value.answer:"";
    if(!stem||!options||typeof value.answer!=="string")return null;
    const objectiveAnswer=answer.replace(/[\s,、]/g,"").toUpperCase();
    if(options.length>=2&&/^[A-F]+[。.]?$/.test(objectiveAnswer))answer=objectiveAnswer.replace(/[。.]$/,'');
    const letters=answer.replace(/[\s,、。]/g,"").toUpperCase();
    const type:QType=options.length>=2?(/^[A-F]{2,6}$/.test(letters)?"multiple":"single"):
      /^(对|错|√|×|正确|错误|T|F|TRUE|FALSE)$/i.test(answer.trim())?"judge":answer?(answer.length>40?"short":"fill"):"short";
    const q:DraftQuestion={type,stem,options,answer,
      ...(typeof value.explanation==="string"&&value.explanation?{explanation:value.explanation}:{}),
      ...(typeof value.chapter==="string"&&value.chapter?{chapter:value.chapter}:{})};
    const visibleStart=(match.index??0)+match[0].length;
    const visibleEnd=index+1<matches.length?(matches[index+1].index??raw.length):raw.length;
    const rawText=raw.slice(visibleStart,visibleEnd).trim();
    questions.push(q);blocks.push({id:`block-${index+1}`,number:Number(match[1]),rawText,question:q,confidence:"high",warnings:[]});
  }
  return {questions,leftovers:[],blocks};
}

export function parseText(raw: string): ParseOutput {
  const structured=parseStructuredOriginals(raw);
  if(structured)return structured;
  const text = normalize(raw);
  const { blocks, preamble } = splitBlocks(text);
  const questions: DraftQuestion[] = [];
  const leftovers: string[] = [];
  const parsedBlocks: ParsedBlock[] = [];

  for (const [index, b] of blocks.entries()) {
    const { q, confident, warnings } = parseBlock(b);
    const sourceStem=q?.stem;
    if(q&&b.sharedOptions?.length&&!q.options.length){
      const pool=parseBlock({...b,hint:'single',lines:['请选择对应的选项。',...b.sharedOptions],sharedOptions:undefined});
      if(pool.q&&pool.q.options.length>=2){q.options=pool.q.options;q.type=pool.q.type;}
    }
    const contextText=[...(b.context??[]),...(b.sharedOptions??[])].join('\n').trim();
    if(q&&b.context?.length){
      const context=parseBlock({...b,lines:[...b.context,...b.lines],context:undefined});
      if(context.q)q.stem=context.q.stem;
    }
    const rawText = b.lines.join("\n");
    parsedBlocks.push({
      id: `block-${index + 1}`,
      number: b.number,
      rawText,
      question: q,
      confidence: confident ? "high" : "low",
      warnings,
      ...(contextText?{contextText}:{}),
      ...(sourceStem?{sourceStem}:{}),
      ...(b.section?{section:b.section}:{}),
      ...(b.listening?{listening:true}:{}),
      ...(b.contextAnchor?{contextAnchor:b.contextAnchor}:{}),
      ...(b.contextMissing||b.materialGroup&&!contextText?{contextMissing:true}:{}),
    });
    if (q && confident) questions.push(q);
    else if (q) {
      // 低置信度题目仍保留(确认页可修),同时段落也进 leftovers 供 AI 重解
      leftovers.push(b.lines.join("\n"));
      questions.push(q);
    } else {
      leftovers.push(b.lines.join("\n"));
    }
  }
  // 完全没切出题时,整篇文本作为 leftover 交给 AI
  if (questions.length === 0 && preamble.length) {
    const rawText = preamble.join("\n");
    leftovers.push(rawText);
    parsedBlocks.push({
      id: "block-preamble",
      rawText,
      question: null,
      confidence: "low",
      warnings: ["unrecognized_block"],
    });
  }
  return {
    questions,
    leftovers: leftovers.filter((s) => s.trim().length > 10),
    blocks: parsedBlocks.filter((block) => block.number !== undefined || block.rawText.trim().length > 10),
  };
}

/** 把 leftover 段落聚合成 ≤maxChars 的块(约等于 DeepSeek 3000 tokens) */
export function chunkTexts(texts: string[], maxChars = 2800): string[] {
  const chunks: string[] = [];
  let cur = "";
  for (const t of texts) {
    const piece = t.slice(0, maxChars);
    if (cur.length + piece.length > maxChars && cur) {
      chunks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + piece;
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}
