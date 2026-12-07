import {button,element,toggle} from "./ui.mjs";
import {actions,paperField,selectField} from "./practice-ui.mjs";

export function createQuestionPractice(state,saveAnswerRow) {
  const root=element("section","","practice-area");
  const filters=[["both","错题和没把握题"],["unsure","只练没把握题"],["wrong","只练错题"]];
  let paperId, readerId, filter="both", session;
  function show(list) {
    if (readerId!==state.paper.id) {readerId=state.paper.id;paperId=readerId;}
    list.append(root);draw();
  }
  function overview() {
    const paper=state.papers.find(p=>p.id===paperId), items=[];
    paper.sections.forEach((section,si)=>section.questions.forEach((q,qi)=>{
      const id=[paper.id,si,qi].join(":"), row=state.answers.get(id);
      if ((filter!=="wrong" && row?.unsure) || (filter!=="unsure" && row?.everWrong)) items.push({id,si,qi});
    }));
    const fields=element("div","","practice-fields");
    fields.append(paperField(state.papers,paper.id,id=>{paperId=id;overview();}),
      selectField("练习范围",filters,filter,value=>{filter=value;overview();}));
    const start=button("开始二刷 · "+items.length+" 题","primary",()=>{
      session={paper,items,index:0,correct:0,graded:0};draw(true);
    });
    start.disabled=!items.length;
    root.replaceChildren(element("h2","定向二刷"),fields,
      element("p",items.length ? "按卷面顺序重做，提交后可以对照上次作答和参考答案。" : "这个范围还没有题。做题时可在题号旁点「没把握」，核对时答错的题也会自动收录。","subtle"),actions(start));
  }
  function leave() {session=null;overview();}
  function draw(focus=false) {
    if (!session) {overview();return;}
    const run=session, {paper,items,index}=run;
    if (index===items.length) {
      const end=button("返回定向二刷","primary",leave);
      root.replaceChildren(element("h2","本轮二刷完成"),element("p","已重做 "+items.length+" 题。"+
        (run.graded ? "有客观答案的 "+run.graded+" 题中，答对 "+run.correct+" 题。" : "本轮题目均已保存作答。"),"subtle"),actions(end));
      if (focus) end.focus();
      return;
    }
    const current=items[index], section=paper.sections[current.si], q=section.questions[current.qi], row=state.answers.get(current.id);
    const top=element("div","","practice-top"), title=element("h2",section.title);
    top.append(element("span","定向二刷 · "+(index+1)+" / "+items.length,"source"),button("结束本轮","quiet",leave));
    title.tabIndex=-1;
    const passage=element("article","","redo-passage");
    passage.setAttribute("aria-label","本题对应原文");passage.lang="en";
    section.paragraphs.forEach((p,i)=>{const para=element("p",p);para.dataset.number=i+1;passage.append(para);});
    const question=element("section","","redo-question"), stem=element("h3",q.number+". "+q.stem);
    stem.tabIndex=-1;
    question.append(stem);
    root.replaceChildren(top,element("p",paper.title,"source"),title);
    const layout=element("div","",section.paragraphs.length ? "redo-layout" : "");
    if (section.paragraphs.length) layout.append(passage);
    layout.append(question);root.append(layout);
    if (!current.result) {
      const choices=element("div","","choices");
      const submit=button("提交本次作答","primary",async()=>{
        const value=current.draft?.trim();
        if (!value || current.saving || current.result) return;
        const before=state.answers.get(current.id);
        if (!before) return;
        current.saving=true;submit.disabled=true;
        for (const input of choices.children) input.disabled=true;
        try {
          const graded=Boolean(q.options.length && q.answer), correct=graded && value===q.answer;
          const previous=before.redo?.value || before.value || before.review?.value || "";
          const updated={...before,redo:{value,at:Date.now()},everWrong:Boolean(before.everWrong || (graded && !correct))};
          if (graded) updated.review={value,checked:true};
          if (await saveAnswerRow(updated)) {
            current.result={value,previous,correct,graded};
            if (graded) {run.graded++;if (correct) run.correct++;}
            if (session===run) draw(true);
          }
        } finally {
          current.saving=false;submit.disabled=false;
          for (const input of choices.children) input.disabled=false;
        }
      });
      submit.disabled=!current.draft?.trim();
      if (q.options.length) {
        for (const o of q.options) {
          const choice=button("","choice",()=>{
            if (current.saving) return;
            current.draft=o.key;submit.disabled=false;
            for (const b of choices.children) toggle(b,b.dataset.key===o.key,"picked");
          });
          choice.dataset.key=o.key;choice.append(element("span",o.key,"choice-key"),element("span",o.text,"choice-text"));
          toggle(choice,current.draft===o.key,"picked");choices.append(choice);
        }
      } else {
        const entry=element("textarea");entry.maxLength=4000;entry.placeholder="写下这一次的答案";entry.value=current.draft || "";
        entry.setAttribute("aria-label","本次二刷作答");
        entry.oninput=()=>{current.draft=entry.value;submit.disabled=!entry.value.trim();};choices.append(entry);
      }
      question.append(choices,actions(submit));
      if (focus) title.focus();
      return;
    }
    const result=current.result;
    const choiceLabel=value=>{
      const option=q.options.find(o=>o.key===value);
      return option ? option.key+" · "+option.text : value;
    };
    const outcome=element("div","","redo-result");
    const headline=element("h3",result.graded ? (result.correct ? "这次答对了" : "这次答错了") : "本次作答已保存");
    headline.tabIndex=-1;
    outcome.append(headline,element("p","本次作答　"+choiceLabel(result.value)),element("p","上次作答　"+(choiceLabel(result.previous) || "尚未作答")));
    if (q.answer) outcome.append(element("p","参考答案　"+choiceLabel(q.answer)));
    else outcome.append(element("p","本题没有参考答案，可对照原文自行判断。","subtle"));
    if (q.explanation) outcome.append(element("p",q.explanation,"redo-explanation"));
    const flag=button(row.unsure ? "已弄懂，移除没把握" : "标记为没把握","quiet",async()=>{
      const latest=state.answers.get(current.id);
      flag.disabled=true;
      try {if(await saveAnswerRow({...latest,unsure:!latest.unsure}) && session===run && run.index===index) draw();}
      finally {flag.disabled=false;}
    });
    flag.setAttribute("aria-pressed",String(Boolean(row.unsure)));
    const next=button(index+1<items.length ? "下一题" : "完成本轮","primary",()=>{run.index++;draw(true);});
    question.append(outcome,actions(next,flag));
    if (focus) headline.focus();
  }
  return {show};
}
