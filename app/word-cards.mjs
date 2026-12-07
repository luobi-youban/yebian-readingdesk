const segmenter = new Intl.Segmenter("en",{granularity:"sentence"});
const sentenceCache = new WeakMap();
const normalize = text => text.trim().replace(/’/g,"'").replace(/\s+/g," ").toLowerCase();
const lexeme = /^[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*){0,3}$/;

// These notes match the wording of a passage, never the word in isolation.
const examples = [
  ["issue",/crux of the issue/i,"问题，争议所在","crux 表示「症结」。专家正在判断什么才是症结？"],
  ["issue",/article in an issue/i,"（期刊的）一期","把 journals 和 article 放在一起看。"],
  ["branch",/branch of Waterstones|Waterstones branch managers/i,"分店，分支机构","留意书店名称和零售场景。"],
  ["bill",/voted against a bill/i,"提交立法机构表决的法案","哪个机构在投票？它的决定会改变什么？"],
  ["papers",/scientific papers|publish millions of papers/i,"学术论文","留意 publish、research 和 journals。"],
  ["credit limit",/credit limit with Waterstones/i,"信用额度，赊购上限","出版社在限制书店能赊购多少。"],
  ["director",/its director, Lena/i,"（图书馆的）馆长、负责人","Lena 在图书馆里负责什么？"],
  ["drill",/returned the drill|held a drill|the drill had gone out/i,"电钻，打孔工具","想想搭架子要借用什么工具。"],
  ["loans",/counting (?:the )?loans|six loans/i,"借出物品的次数，借用记录","这里统计的是图书馆借出物品的情况。"],
  ["flight",/flight of steps/i,"一段连续的楼梯","留意 steps 和搬行李的动作。"]
];

export const exampleFor = card => examples.find(([word,pattern]) => word===normalize(card.term) && pattern.test(card.context));

export function wordPattern(term) {
  const literal = normalize(term).replace(/[.*+?^${}()|[\]\\]/g,"\\$&").replace(/'/g,"['’]").replace(/ /g,"\\s+");
  return new RegExp("(?<![a-z0-9'’-])("+literal+")(?![a-z0-9'’-])","ig");
}

function sentences(section) {
  if (!sentenceCache.has(section)) {
    const parts = section.paragraphs.flatMap((p,i) => Array.from(segmenter.segment(p),s => ({context:s.segment.trim(),paragraph:i+1})));
    sentenceCache.set(section,parts);
  }
  return sentenceCache.get(section);
}

function identify(term,info,paper,si) {
  return {id:"practice/word/"+JSON.stringify([paper.id,si,normalize(term),normalize(info.context)]),
    term,context:info.context,paragraph:info.paragraph||0,paperId:paper.id,si};
}

export function collectWords(state,finished,records) {
  const pool = new Map(), activeTerms = new Set(), papers = new Map(state.papers.map(p=>[p.id,p]));
  for (const c of state.cards.values()) {
    const paper=papers.get(c.paperId), section=paper?.sections[c.si], term=c.text.trim();
    if (!section || !finished.has(paper.id) || !lexeme.test(normalize(term))) continue;
    const original = (c.context || "").trim(), pattern=wordPattern(term);
    const passages=sentences(section);
    let info;
    if (normalize(original)!==normalize(term) && pattern.test(original)) {
      info={context:original,paragraph:passages.find(p=>p.context===original)?.paragraph};
    } else {
      info=passages.find(p=>wordPattern(term).test(p.context) && normalize(p.context)!==normalize(term));
    }
    if (!info) continue;
    const item={...identify(term,info,paper,c.si),meaning:c.meaning,source:c.source,createdAt:c.createdAt};
    pool.set(item.id,item); activeTerms.add(normalize(term));
  }
  for (const item of records.values()) {
    if (!pool.has(item.id) && finished.has(item.paperId) && papers.get(item.paperId)?.sections[item.si] && activeTerms.has(normalize(item.term))) {
      pool.set(item.id,item);
    }
  }
  return [...pool.values()];
}

export function findAlternate(card,papers,finished,seen,records) {
  const known = exampleFor(card);
  let best, bestScore=-Infinity;
  for (const paper of papers) {
    if (!finished.has(paper.id)) continue;
    paper.sections.forEach((section,si) => {
      if (paper.id===card.paperId && si===card.si) return;
      for (const part of sentences(section)) {
        if (!wordPattern(card.term).test(part.context) || normalize(part.context)===normalize(card.context)) continue;
        const item=identify(card.term,part,paper,si);
        if (seen.has(item.id)) continue;
        const sense=exampleFor(item);
        const score=(sense && known && sense[2]!==known[2] ? 8 : 0) + (!records.has(item.id) ? 4 : 0) + (sense ? 2 : 0) + (paper.id!==card.paperId ? 1 : 0);
        if (score<=bestScore) continue;
        bestScore=score; best={...item,meaning:card.meaning,source:card.source};
      }
    });
  }
  return best;
}

export function dayKey(days=0,now=new Date()) {
  const date=new Date(now.getFullYear(),now.getMonth(),now.getDate()+days);
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}

export function scheduled(previous,grade,repeat,now=new Date()) {
  const streak=grade==="easy" && !repeat ? (previous?.streak || 0)+1 : 0;
  const days=streak ? [3,7,14,30][Math.min(3,streak-1)] : 1;
  return {grade,streak,due:dayKey(days,now)};
}

export function practiceGroups(pool,records,mode,paperId,today=dayKey()) {
  const progress=c=>records.get(c.id)?.progress?.[mode];
  const fresh=pool.filter(c=>!progress(c)).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
  const due=pool.filter(c=>progress(c)?.due<=today).sort((a,b)=>progress(a).due.localeCompare(progress(b).due) ||
    ["miss","slow","easy"].indexOf(progress(a).grade)-["miss","slow","easy"].indexOf(progress(b).grade));
  const mixed=[];
  for (const batch of [due,fresh]) {
    const candidates=[...batch];
    while (mixed.length<5 && candidates.length) {
      const last=mixed.at(-1);
      const index=candidates.findIndex(c=>!last || c.paperId!==last.paperId || c.si!==last.si);
      mixed.push(candidates.splice(Math.max(0,index),1)[0]);
    }
  }
  return {fresh:fresh.filter(c=>c.paperId===paperId).slice(0,3),mixed,dueCount:due.length};
}
