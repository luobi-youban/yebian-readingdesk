import {button,element,report} from "./ui.mjs";
import {put} from "./store.mjs";
import {actions,paperField,selectField} from "./practice-ui.mjs";
import {collectWords,exampleFor,findAlternate,practiceGroups,scheduled,wordPattern} from "./word-cards.mjs";

export function createWordPractice(state) {
  const root=element("section","","practice-area"), finished=new Set(), records=new Map(), pending=new Map();
  const modeNames=[["meaning","看句认义"],["recall","挖空回忆"]];
  let paperId, readerId, mode="meaning", session;

  function restore(rows) {
    for (const row of rows) {
      if (row.kind==="finished") finished.add(row.paperId);
      if (row.kind==="word") records.set(row.id,row);
    }
  }
  function finishPaper(paper) {
    if (finished.has(paper.id)) return Promise.resolve();
    if (!pending.has(paper.id)) {
      const saved=put("settings",{id:"practice/finished/"+paper.id,kind:"finished",paperId:paper.id})
        .then(()=>{finished.add(paper.id);if(root.isConnected && !session) overview();})
        .finally(()=>pending.delete(paper.id));
      pending.set(paper.id,saved);
    }
    return pending.get(paper.id);
  }
  function detectCompletion(paper) {
    if (finished.has(paper.id) || pending.has(paper.id)) return;
    let count=0;
    const done=paper.sections.every((s,si)=>s.questions.every((q,qi)=>{
      count++;
      return Boolean(state.answers.get([paper.id,si,qi].join(":"))?.value?.trim());
    }));
    if (count && done) finishPaper(paper).catch(report);
  }
  function show(list) {
    if (readerId!==state.paper.id) {readerId=state.paper.id;paperId=readerId;}
    list.append(root);
    state.papers.forEach(detectCompletion);
    draw();
  }
  function overview() {
    const paper=state.papers.find(p=>p.id===paperId);
    const pool=collectWords(state,finished,records);
    const groups=practiceGroups(pool,records,mode,paper.id);
    const picker=paperField(state.papers,paper.id,id=>{paperId=id;overview();});
    const format=selectField("练法",modeNames,mode,id=>{mode=id;overview();});
    const fields=element("div","","practice-fields"); fields.append(picker,format);
    root.replaceChildren(element("h2","整套后的生词练习"),fields);
    const first=element("section","","practice-block"), mixed=element("section","","practice-block");
    first.append(element("h3","本卷新词"));
    if (!finished.has(paper.id)) {
      first.append(element("p","整卷题目都有作答后，收藏的生词就能在这里练。已在线下做完或跳过了部分题目，也可以手动确认。","subtle"),
        actions(button("我已做完整套","soft",()=>finishPaper(paper))));
    } else {
      const hasWords=pool.some(c=>c.paperId===paper.id);
      const start=button("练本卷新词 · "+groups.fresh.length+" 张","primary",()=>begin(groups.fresh));
      start.disabled=!groups.fresh.length;
      first.append(element("p",groups.fresh.length ? "从这套卷子最近收藏的生词开始，每组最多 3 张。" :
        hasWords ? "本卷的词都已用这个练法练过，可以到下一组复习到期的词。" : "本卷还没有带原句的生词。阅读时选中单词或短语，点「收藏词句」即可。","subtle"),actions(start));
    }
    const mix=button("开始混合练习 · "+groups.mixed.length+" 张","soft",()=>begin(groups.mixed));
    mix.disabled=!groups.mixed.length;
    mixed.append(element("h3","到期混练"),element("p","已做完的试卷里有 "+groups.dueCount+" 张到期。每组最多 5 张，先练到期词，余下位置补新词。","subtle"),actions(mix));
    root.append(first,mixed);
  }
  function begin(items) {
    if (!items.length) return;
    session={queue:items.map(card=>({card})),index:0,completed:new Set(),missed:new Set()};
    draw(true);
  }
  function leave() {session=null;overview();}
  function draw(focus=false) {
    if (!session) {overview();return;}
    const {queue,index}=session;
    if (index===queue.length) {
      const end=button("返回生词练习","primary",leave);
      root.replaceChildren(element("h2","本组练完了"),element("p","练过 "+session.completed.size+" 张卡，其中 "+session.missed.size+" 张将在明天再见。","subtle"),actions(end));
      if (focus) end.focus();
      return;
    }
    const turn=queue[index], c=turn.card, paper=state.papers.find(p=>p.id===c.paperId);
    const activeMode=turn.mode||mode, record=records.get(c.id), example=exampleFor(c), gap=activeMode==="recall";
    const heading=element("div","","practice-top");
    heading.append(element("span",(gap ? "挖空回忆" : "看句认义")+" · "+(index+1)+" / "+queue.length+(turn.retry ? " · 再试一次" : ""),"source"),
      button("结束本组","quiet",leave));
    const source=element("p",paper.title+" · "+paper.sections[c.si].title+(c.paragraph ? " · 第 "+c.paragraph+" 段" : ""),"source");
    const quote=element("blockquote","","word-context");quote.lang="en";
    for (const [i,part] of c.context.split(wordPattern(c.term)).entries()) {
      if (i%2) quote.append(element("mark",gap && !turn.shown ? "_____" : part));
      else quote.append(document.createTextNode(part));
    }
    root.replaceChildren(heading,source,quote);
    if (!turn.shown) {
      const prompt=element("p",gap ? "原文用的是哪个词？可以心答，也可以写下来。" : "这里的 "+c.term+" 是什么意思？");
      prompt.tabIndex=-1;root.append(prompt);
      const entry=element("input");entry.type="text";entry.maxLength=80;entry.autocomplete="off";entry.spellcheck=false;entry.lang="en";
      entry.value=turn.typed||"";entry.setAttribute("aria-label","我回想的原词");entry.className="practice-input";
      entry.oninput=()=>{turn.typed=entry.value;};
      if (gap) root.append(entry);
      const reveal=button(gap ? "对照原词" : "揭晓释义","primary",()=>{turn.typed=entry.value;turn.shown=true;draw(true);});
      entry.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();reveal.click();}};
      const cue=element("p","","practice-cue");
      if (gap) cue.textContent="以 "+c.term[0]+" 开头，共 "+c.term.replace(/[^a-z]/gi,"").length+" 个字母。";
      else if (example) cue.textContent=example[3];
      else {
        const parts=c.context.split(wordPattern(c.term));
        const left=parts[0].trim().split(/\s+/).slice(-3).join(" "), right=(parts[2]||"").trim().split(/\s+/).slice(0,4).join(" ");
        cue.textContent="先结合附近的搭配推断词义："+[left,"___",right].filter(Boolean).join(" ");
      }
      cue.hidden=!turn.hint;
      const hint=button(turn.hint ? "收起提示" : "给我一点提示","quiet",()=>{
        turn.hint=!turn.hint;cue.hidden=!turn.hint;hint.textContent=turn.hint ? "收起提示" : "给我一点提示";hint.setAttribute("aria-expanded",String(turn.hint));
      });
      hint.setAttribute("aria-expanded",String(Boolean(turn.hint)));
      root.append(actions(reveal,hint),cue);
      if (focus) (gap ? entry : prompt).focus();
      return;
    }
    const note=record?.note || example?.[2];
    const answer=element("h3",c.term+(note ? " · "+note : ""));
    answer.tabIndex=-1;root.append(answer);
    if (gap && turn.typed?.trim()) root.append(element("p","你填的是 "+turn.typed.trim()+"，原文用 "+c.term+"。","subtle"));
    if (!note && c.meaning) root.append(element("p","收藏释义参考　"+c.meaning,"dictionary-note"));
    let personal;
    if (!turn.rated) {
      const edit=element("details");edit.append(element("summary",note ? "编辑我的本句义" : "记下这个词在本句里的意思"));
      const label=element("label","我的本句义（随本次自评保存）");personal=element("input");
      personal.type="text";personal.maxLength=140;personal.value=record?.note||"";personal.placeholder=example?.[2] || "用自己的话写下这个词在原句里的意思";
      label.append(personal);edit.append(label);root.append(edit);
      const bar=actions();
      const rate=async grade=>{
        if (turn.saving || turn.rated) return;
        turn.saving=true;bar.querySelectorAll("button").forEach(b=>{b.disabled=true;});
        try {
          const progress=scheduled(record?.progress?.[activeMode],grade,turn.retry);
          const updated={...c,...record,kind:"word",note:personal.value.trim(),progress:{...record?.progress,[activeMode]:progress}};
          await put("settings",updated); records.set(c.id,updated);
          turn.rated=true;
          if (session?.queue===queue) session.completed.add(c.id);
          if (grade==="miss" && !turn.retry && session?.queue===queue) {
            session.missed.add(c.id);queue.splice(Math.min(index+3,queue.length),0,{card:c,mode:activeMode,retry:true});
          }
          if (session?.queue===queue && session.index===index) draw(true);
        } finally {
          turn.saving=false;bar.querySelectorAll("button").forEach(b=>{b.disabled=false;});
        }
      };
      for (const [key,text] of [["miss","没想起"],["slow","有些犹豫"],["easy","直接想起"]]) bar.append(button(text,"quiet",()=>rate(key)));
      root.append(bar);
    } else {
      const next=button(index+1<queue.length ? "下一张" : "完成本组","primary",()=>{session.index++;draw(true);});
      const progress=record.progress[activeMode];
      root.append(element("p","下次复习　"+progress.due+(progress.grade==="miss" && !turn.retry ? " · 本轮还会再练一次" : ""),"practice-cue"));
      const bar=actions(next);
      const seen=new Set(queue.slice(0,index+1).map(t=>t.card.id));
      const alt=findAlternate(c,state.papers,finished,seen,records);
      if (alt) bar.append(button("换篇辨义","soft",()=>{
        const later=queue.findIndex((t,i)=>i>index && t.card.id===alt.id && !t.retry);
        const extra=later<0 ? {card:alt} : queue.splice(later,1)[0];
        extra.mode="meaning";queue.splice(index+1,0,extra);session.index++;draw(true);
      }));
      root.append(bar);
      if (focus) next.focus();
      return;
    }
    if (focus) answer.focus();
  }
  return {restore,show,detectCompletion};
}
