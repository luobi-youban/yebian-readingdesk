import {$,button,choices,element,highlight,report,toast,toggle} from "./ui.mjs";
import * as db from "./store.mjs";
import {config, restoreConfig, wireDialogs} from "./dialogs.mjs";
import {availableLocally,translate} from "./services.mjs";
import {createTutor} from "./tutor.mjs";
import {createExcerpts} from "./excerpts.mjs";
import {createWordPractice} from "./word-practice.mjs";
import {createQuestionPractice} from "./question-practice.mjs";

const state = {papers:[],paper:null,si:0,answers:new Map(),cards:new Map()};
let selected, translationTask, selectionTimer, selectionPointer, handledRange;
let reviewTab = "cards", hideMeanings = false;
const answerId = (si,qi) => [state.paper.id,si,qi].join(":");
const answerFor = (si,qi) => state.answers.get(answerId(si,qi));
const excerpts = createExcerpts();
const words = createWordPractice(state);
const secondPass = createQuestionPractice(state,saveAnswerRow);
const tutor = createTutor(state,answerFor,showPanel,si => { if (si !== state.si) openPaper(state.paper,si); },excerpts);

function showPanel(which) {
  if (which === "tutor") {
    clearTimeout(selectionTimer);
    const selection = getSelection();
    handledRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  }
  $("transPanel").hidden = which !== "trans";
  $("tutorPanel").hidden = which !== "tutor";
  toggle($("tabTrans"),which === "trans","active");
  toggle($("tabTutor"),which === "tutor","active");
}

function cancelTranslation() {
  clearTimeout(selectionTimer);
  translationTask?.abort();
  translationTask = null;
}

function counts() {
  if (!state.paper) return;
  const qs = state.paper.sections[state.si].questions;
  const done = qs.filter((_,qi) => answerFor(state.si,qi)?.value?.trim()).length;
  $("progressText").textContent = qs.length ? "已答 " + done + " / " + qs.length + " 题" : "本篇未识别到编号题";
}

function saveAnswerRow(row) {
  const previous = state.answers.get(row.id);
  state.answers.set(row.id,row);
  return db.put("answers",row).then(() => true).catch(async e => {
    if (state.answers.get(row.id) === row) {
      // Fast successive clicks can leave several optimistic updates waiting for storage.
      const stored = await db.get("answers",row.id).catch(() => previous);
      if (state.answers.get(row.id) === row) {
        if (stored) state.answers.set(row.id,stored); else state.answers.delete(row.id);
        renderQuestions(); counts(); tutor.refreshAnswerPreview();
      }
    }
    report(e);
    return false;
  });
}

function answerOrBlank(qi) {
  const si = state.si;
  return answerFor(si,qi) || {id:answerId(si,qi),paperId:state.paper.id,si,qi,
    value:"",checked:false,everWrong:false};
}

function storeAnswer(qi, value, checked) {
  const si = state.si, q = state.paper.sections[si].questions[qi];
  const previous = answerOrBlank(qi);
  const row = {...previous,value,checked,updatedAt:Date.now(),
    everWrong:Boolean(previous.everWrong || (checked && q.answer && q.answer !== value))};
  if (checked) delete row.review;
  if (row.excluded?.includes(value)) row.excluded = row.excluded.filter(key => key !== value);
  const paper = state.paper;
  saveAnswerRow(row).then(saved => { if (saved && value.trim()) words.detectCompletion(paper); });
  counts();
  if (!$("tutorPanel").hidden) tutor.render();
  return row;
}

function toggleOptionElimination(qi,key) {
  const row = answerOrBlank(qi);
  if (row.value === key) {
    toast(key+" 是当前答案，请先改选其他项再划掉。");
    return row;
  }
  const marks = row.excluded || [];
  const excluded = marks.includes(key) ? marks.filter(k => k !== key) : [...marks,key];
  const next = {...row,excluded};
  saveAnswerRow(next);
  return next;
}

function choiceIds(wholePaper) {
  const ids = [];
  state.paper.sections.forEach((section,si) => {
    if (wholePaper || si === state.si) section.questions.forEach((q,qi) => {
      if (q.options?.length) ids.push(answerId(si,qi));
    });
  });
  return ids;
}

function wireAnswerReset() {
  const dialog = $("resetDialog"), confirm = $("confirmReset");
  const sectionScope = $("resetScopeSection"), paperScope = $("resetScopePaper");
  let saving = false;
  function preview() {
    function summarize(ids,label,title) {
      let answered = 0, exclusions = 0, affected = 0;
      for (const id of ids) {
        const row = state.answers.get(id);
        if (row?.value || row?.checked) answered++;
        exclusions += row?.excluded?.length || 0;
        if (row?.value || row?.checked || row?.excluded?.length) affected++;
      }
      label.textContent = title+" · 已选 "+answered+" 题"+(exclusions ? " · 已划掉 "+exclusions+" 项" : "");
      return affected;
    }
    const sectionCount = summarize(choiceIds(false),$("resetSectionSummary"),state.paper.sections[state.si].title);
    const paperCount = summarize(choiceIds(true),$("resetPaperSummary"),state.paper.title);
    const affected = paperScope.checked ? paperCount : sectionCount;
    confirm.disabled = !affected;
    confirm.textContent = affected ? "清空"+(paperScope.checked ? "整卷" : "本篇")+" "+affected+" 题的选项" : "当前范围没有选项或划线可清空";
  }
  $("resetAnswers").onclick = () => {
    sectionScope.checked = true; $("resetError").textContent = ""; preview();
    dialog.showModal(); sectionScope.focus();
  };
  sectionScope.onchange = paperScope.onchange = preview;
  dialog.addEventListener("cancel",e => { if (saving) e.preventDefault(); });
  confirm.onclick = async () => {
    if (saving || confirm.disabled) return;
    saving = true;
    const wholePaper = paperScope.checked;
    for (const control of dialog.querySelectorAll("button,input")) control.disabled = true;
    $("resetError").textContent = ""; confirm.textContent = "正在清空…";
    try {
      const changes = await db.resetChoiceAnswers(choiceIds(wholePaper));
      for (const [id,row] of changes) {
        if (row) state.answers.set(id,row); else state.answers.delete(id);
      }
      renderQuestions(); counts(); tutor.refreshAnswerPreview();
      dialog.close();
      toast("已清空"+(wholePaper ? "整套试卷" : "当前篇目")+" "+changes.size+" 道题的选项和划线。");
    } catch {
      $("resetError").textContent = "清空未完成，请重试。";
    } finally {
      saving = false;
      for (const control of dialog.querySelectorAll("button,input")) control.disabled = false;
      if (dialog.open) preview();
    }
  };
}

function showChoice(choice,row) {
  const key = choice.dataset.key, excluded = Boolean(row?.excluded?.includes(key));
  const picked = row?.value === key;
  toggle(choice,picked,"picked");
  choice.classList.toggle("excluded",excluded);
  const hint = picked ? "当前答案，请先改选其他项再划掉。" : excluded ? "已划掉，可右击字母或按 Shift+F10 恢复。" : "右击字母或按 Shift+F10 划掉此项。";
  choice.firstElementChild.title = hint;
  choice.setAttribute("aria-description",hint);
}

function renderQuestions() {
  const wrap = $("questionList");
  wrap.replaceChildren();
  const questions = state.paper.sections[state.si].questions;
  if (!questions.length) wrap.append(element("p","可划词阅读，或在右侧选择「本篇所有题目」提问。","subtle"));
  questions.forEach((q,qi) => {
    const saved = answerFor(state.si,qi), box = element("div","","question");
    box.id = "q-" + qi;
    const head = element("div","","q-heading"), stem = element("span",q.stem,"q-text source-text");
    box.dataset.label = "第 "+q.number+" 题";
    stem.dataset.excerpt = "q"+qi; stem.dataset.label = box.dataset.label+" · 题干";
    const flag = button("没把握","quiet unsure-flag",() => {
      const row = answerOrBlank(qi);
      const next = {...row,unsure:!row.unsure};
      toggle(flag,next.unsure,"flagged");
      saveAnswerRow(next);
    });
    flag.setAttribute("aria-label","第 "+q.number+" 题没把握");
    flag.title = "标记后可在复习本定向二刷，再点一次取消";
    toggle(flag,Boolean(saved?.unsure),"flagged");
    head.append(element("span",q.number.padStart(2,"0"),"q-number"),stem,flag); box.append(head);
    const opts = element("div","","choices");
    for (const o of q.options) {
      const choice = button("","choice",event => {
        if (event.detail && !event.target.closest(".choice-key") &&
            getSelection()?.toString().trim() && getSelection()?.containsNode(choice,true)) return;
        const row = storeAnswer(qi,o.key,false);
        for (const n of opts.children) showChoice(n,row);
        grade.textContent = ""; grade.hidden = true; check.disabled = !q.answer;
      });
      choice.dataset.key = o.key;
      const letter = element("span",o.key,"choice-key");
      choice.append(letter,element("span",o.text,"choice-text source-text"));
      choice.lastChild.dataset.excerpt = "q"+qi+"-"+o.key;
      choice.lastChild.dataset.label = box.dataset.label+" · "+o.key;
      const crossOut = event => {
        event.preventDefault();
        const row = toggleOptionElimination(qi,o.key);
        showChoice(choice,row);
      };
      letter.oncontextmenu = crossOut;
      choice.setAttribute("aria-keyshortcuts","Shift+F10");
      choice.onkeydown = event => {
        if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
          if (event.repeat) event.preventDefault(); else crossOut(event);
        }
      };
      showChoice(choice,saved);
      opts.append(choice);
    }
    if (!q.options.length) {
      const input = element("textarea");
      input.setAttribute("aria-label","第 "+q.number+" 题作答"); input.placeholder = "写下你的答案"; input.maxLength = 4000;
      input.value = saved?.value || "";
      input.oninput = () => storeAnswer(qi,input.value,false);
      opts.append(input);
    }
    const actions = element("div","","button-row");
    const grade = element("p","","grade");
    function showGrade(row) {
      grade.hidden = !row?.checked || !q.answer;
      if (grade.hidden) return;
      const match = row.value === q.answer;
      grade.classList.toggle("wrong",!match);
      grade.textContent = match ? "答对了 · 参考答案 " + q.answer : "你的选择 " + row.value + "，参考答案 " + q.answer + "。已计入错题。";
    }
    const check = button("核对答案","quiet",() => {
      const row = answerFor(state.si,qi);
      if (row?.value && q.answer) showGrade(storeAnswer(qi,row.value,true));
    });
    check.disabled = !saved?.value || !q.answer;
    if (q.answer) actions.append(check);
    actions.append(button("先给提示","quiet",() => tutor.open(qi,"hint")),button("讲这题","quiet",() => tutor.open(qi,"explain")));
    if (!q.answer) actions.append(element("span","未提供参考答案","source"));
    showGrade(saved);
    box.append(opts,actions,grade); wrap.append(box);
  });
  excerpts.refresh();
}

function resetSelection() {
  cancelTranslation(); selected = null; handledRange = null;
  excerpts.clear(); getSelection()?.removeAllRanges();
  $("chatStatus").hidden = true;
  $("selectionLabel").textContent = "当前选区";
  $("selection").textContent = "在左侧选中单词或句子";
  $("meaning").textContent = "松开鼠标后，这里会显示译文。";
  $("translationSource").textContent = "";
  $("phonetic").hidden = $("translationHelp").hidden = $("contextBlock").hidden = true;
  $("saveWord").disabled = $("speak").disabled = true;
  $("saveWord").textContent = "＋ 收藏词句";
}

function showWorkspace(reading) {
  $("desk").hidden = !reading; $("review").hidden = reading;
  toggle($("navRead"),reading,"chosen"); toggle($("navReview"),!reading,"chosen");
  if (!reading) renderReview();
}

function openPaper(paper, index = 0) {
  resetSelection(); state.paper = paper;
  state.si = Math.max(0,Math.min(index || 0,paper.sections.length - 1));
  const sec = paper.sections[state.si];
  choices($("paperSelect"),state.papers.map(p => [p.id,p.title]),paper.id);
  choices($("sectionSelect"),paper.sections.map((s,i) => [i,(i+1) + " · " + s.title]),state.si);
  $("paperSource").textContent = paper.source;
  const words = sec.paragraphs.join(" ").match(/[a-z]+(?:['’-][a-z]+)*/gi)?.length || 0;
  $("paperStats").textContent = words.toLocaleString() + " 词 · " + sec.questions.length + " 题";
  $("passageLabel").textContent = "PASSAGE " + String(state.si+1).padStart(2,"0") + " / " + String(paper.sections.length).padStart(2,"0");
  $("passageTitle").textContent = sec.title;
  $("passageTitle").dataset.excerpt = "title"; $("passageTitle").dataset.label = "篇名";
  $("passage").replaceChildren(...sec.paragraphs.map((text,i) => {
    const p = element("p",text,"source-text"); p.dataset.number = String(i+1).padStart(2,"0");
    p.dataset.excerpt = "p"+i; p.dataset.label = "第 "+(i+1)+" 段"; return p;
  }));
  $("prevSection").disabled = state.si === 0; $("nextSection").disabled = state.si === paper.sections.length-1;
  renderQuestions(); counts(); tutor.reset(); showPanel("trans"); showWorkspace(true);
  $("desk").querySelector(".paper").scrollTop = 0;
  window.scrollTo(0,0);
  db.put("settings",{id:"location",paperId:paper.id,si:state.si}).catch(report);
  if (paper.translations && sec.paragraphs.length) {
    const sample = state.si === 0 ? "What else did people need only once in a while?" : "She expected walkers to choose the shortest line.";
    highlight($("passage").firstElementChild,sample);
    startTranslation(sample,sample,"示例选句 · 第 1 段");
  }
}

function saveStatus() {
  const saved = selected && state.cards.has(selected.id);
  $("saveWord").textContent = saved ? "已收藏" : "＋ 收藏词句";
  $("saveWord").disabled = !selected?.result || Boolean(saved);
}

async function startTranslation(text,context,label) {
  cancelTranslation();
  const task = new AbortController();
  translationTask = task;
  const item = {text,context,label,id:JSON.stringify([state.paper.id,text.toLowerCase(),context])};
  selected = item;
  showPanel("trans"); $("selection").textContent = text; $("selectionLabel").textContent = label;
  $("meaning").textContent = "正在查找译文…"; $("translationSource").textContent = "";
  $("phonetic").hidden = $("translationHelp").hidden = true;
  $("context").textContent = context;
  $("contextBlock").hidden = !context || context === text;
  $("speak").disabled = false; saveStatus();
  try {
    const result = await translate(text,{sample:state.paper.translations,online:config.online,signal:AbortSignal.any([task.signal,AbortSignal.timeout(40000)])});
    if (translationTask !== task) return;
    item.result = result;
    $("meaning").textContent = result.meaning; $("translationSource").textContent = result.source;
    $("phonetic").textContent = [result.lemma ? "原形 " + result.lemma : "",result.phonetic ? "/" + result.phonetic + "/" : ""].filter(Boolean).join("   ");
    $("phonetic").hidden = !$("phonetic").textContent; saveStatus();
  } catch(e) {
    if (translationTask !== task) return;
    $("meaning").textContent = e.name === "TimeoutError" ? "翻译超时，请重选文字后重试。" : e.message === "Failed to fetch" ? "翻译服务暂时无法连接，请检查网络后重试。" : e.message;
    $("translationHelp").hidden = false;
  } finally {
    if (translationTask === task) translationTask = null;
  }
}

function captureSelection() {
  if (selectionPointer || $("desk").hidden || document.querySelector("dialog[open]")) return;
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) { handledRange = null; return; }
  const range = selection.getRangeAt(0);
  if (handledRange && range.startContainer === handledRange.startContainer && range.startOffset === handledRange.startOffset &&
      range.endContainer === handledRange.endContainer && range.endOffset === handledRange.endOffset) return;
  const near = n => (n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement)?.closest(".source-text");
  excerpts.capture(range);
  const start = near(range.startContainer), end = near(range.endContainer);
  if (!start || !end || !$("desk").contains(start) || !$("desk").contains(end)) return;
  const text = selection.toString().trim().replace(/\s+/g," ");
  if (!text || !/[a-z]/i.test(text)) return;
  handledRange = range.cloneRange();
  const context = start === end ? [...new Intl.Segmenter("en",{granularity:"sentence"}).segment(start.textContent)].find(s => {
    if (range.startContainer === start.firstChild && range.endContainer === start.firstChild) {
      return s.index <= range.startOffset && s.index+s.segment.length >= range.endOffset;
    }
    return s.segment.includes(text);
  })?.segment.trim() || text : text;
  const label = start.dataset.number ? "原文 · 第 " + Number(start.dataset.number) + " 段" : "题面选区";
  if (selected?.text === text && selected.context === context && (selected.result || translationTask)) {
    selected.label = label; $("selectionLabel").textContent = label; showPanel("trans"); return;
  }
  startTranslation(text,context,label);
}

const controls = "button, a, input, textarea, select, label, summary, [contenteditable=true], [role=button]";
function hitsText(x,y) {
  // A caret near the end of a line can be returned even when the pointer is in its empty margin.
  const caret = document.caretRangeFromPoint(x,y);
  const node = caret?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || !node.length) return false;
  const offset = caret.startOffset, nearby = new Range();
  nearby.setStart(node,Math.max(0,offset-1)); nearby.setEnd(node,Math.min(node.length,offset+1));
  return Array.from(nearby.getClientRects()).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
}
document.addEventListener("pointerdown",event => {
  if (!event.isPrimary || event.button !== 0) return;
  clearTimeout(selectionTimer);
  const source = event.target.closest(".source-text");
  if (!event.target.closest(".paper") || (!source && event.target.closest(controls))) return;
  const fromText = Boolean(source && hitsText(event.clientX,event.clientY));
  selectionPointer = {id:event.pointerId,x:event.clientX,y:event.clientY,fromText};
  if (fromText) {
    handledRange = null;
    // Starting a new reading gesture inside the old selection would otherwise drag its contents.
    const selection = getSelection();
    if (!$("tutorPanel").hidden && !event.shiftKey && selection && !selection.isCollapsed) selection.removeAllRanges();
  }
});
document.addEventListener("mousedown",event => {
  if (event.button !== 0 || event.detail !== 1 || event.shiftKey || !selectionPointer?.fromText) return;
  const s = getSelection();
  if (!s?.rangeCount || s.isCollapsed) return;
  if ([...s.getRangeAt(0).getClientRects()].some(r => event.clientX >= r.left && event.clientX <= r.right &&
      event.clientY >= r.top && event.clientY <= r.bottom)) s.removeAllRanges();
});
document.addEventListener("pointerup",event => {
  if (selectionPointer?.id !== event.pointerId) return;
  const {x,y,fromText} = selectionPointer;
  selectionPointer = null;
  if (fromText || Math.hypot(event.clientX-x,event.clientY-y) > 3) captureSelection();
});
document.addEventListener("pointercancel",event => { if (selectionPointer?.id === event.pointerId) selectionPointer = null; });
window.addEventListener("blur",() => { selectionPointer = null; });
document.addEventListener("selectionchange",() => {
  if (!selectionPointer) { clearTimeout(selectionTimer); selectionTimer = setTimeout(captureSelection,65); }
});
document.addEventListener("dblclick",event => {
  if (event.button !== 0 || $("desk").hidden || document.querySelector("dialog[open]")) return;
  if (!$("desk").contains(event.target) && event.target !== document.body) return;
  if (event.target.closest(controls + ", img, svg, canvas") || hitsText(event.clientX,event.clientY)) return;
  clearTimeout(selectionTimer);
  getSelection()?.removeAllRanges(); handledRange = null;
  excerpts.clear();
});
$("saveWord").onclick = async () => {
  const item = selected;
  if (!item?.result) return;
  const card = {id:item.id,text:item.text,context:item.context,meaning:item.result.meaning,source:item.result.source,
    paperId:state.paper.id,si:state.si,title:state.paper.sections[state.si].title,createdAt:Date.now()};
  try {
    await db.put("cards",card);
    state.cards.set(card.id,card); saveStatus(); toast("已收藏到复习本。");
  } catch(e) { report(e); }
};
$("speak").onclick = () => {
  if (!selected) return;
  const voice = globalThis.speechSynthesis?.getVoices().find(v => v.localService && /^en[-_]/i.test(v.lang));
  if (!voice) { toast("当前没有可用的本地英语语音。可在系统语言设置中添加。"); return; }
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(selected.text);
  utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = .9; speechSynthesis.speak(utterance);
};

function renderReview() {
  const cards = reviewTab === "cards";
  for (const [id,tab] of reviewTabs) toggle($(id),reviewTab === tab,"selected");
  $("hideMeanings").hidden = !cards; $("hideMeanings").textContent = hideMeanings ? "显示全部释义" : "遮住释义";
  const list = $("reviewList"); list.replaceChildren();
  if (reviewTab === "words") { words.show(list); return; }
  if (reviewTab === "redo") { secondPass.show(list); return; }
  const rows = cards ? [...state.cards.values()].sort((a,b) => b.createdAt-a.createdAt) :
    [...state.answers.values()].filter(a => a.everWrong).sort((a,b) => b.updatedAt-a.updatedAt);
  if (!rows.length) list.append(element("p",cards ? "还没有收藏。阅读时选中词句，点击「收藏词句」即可保留原句和释义。" : "核对参考答案时，答错的题会出现在这里。","empty"));
  for (const row of rows) {
    const paper = state.papers.find(p => p.id === row.paperId);
    if (!paper) continue;
    const box = element("div","","review-row"), actions = element("div","","button-row");
    if (cards) {
      const meaning = element("p",row.meaning); meaning.hidden = hideMeanings;
      box.append(element("h3",row.text),element("p",row.context,"context-quote"),meaning,element("p",row.title+" · "+row.source,"source"));
      if (hideMeanings) actions.append(button("看释义","quiet",e => { meaning.hidden = !meaning.hidden; e.currentTarget?.setAttribute("aria-expanded",String(!meaning.hidden)); }));
      actions.append(button("回到原文","quiet",() => {
        openPaper(paper,row.si);
        const p = [...$("passage").children].find(n => n.textContent.includes(row.context)) || [...document.querySelectorAll(".source-text")].find(n => n.textContent.includes(row.text));
        if (p) { highlight(p,row.text); p.scrollIntoView({block:"center"}); }
        startTranslation(row.text,row.context,"已收藏词句");
      }),button("移出复习本","quiet",async () => { await db.remove("cards",row.id); state.cards.delete(row.id); saveStatus(); renderReview(); }));
    } else {
      const q = paper.sections[row.si]?.questions[row.qi];
      if (!q) continue;
      const reviewed = row.review || row;
      box.append(element("h3",q.number+". "+q.stem),element("p",paper.title+" · "+paper.sections[row.si].title,"source"),
        element("p",reviewed.checked && reviewed.value === q.answer ? "已订正" : "待复习"));
      actions.append(button("回题重做","quiet",() => { openPaper(paper,row.si); $("q-"+row.qi).scrollIntoView({block:"center"}); }));
    }
    box.append(actions); list.append(box);
  }
}

const reviewTabs = [["cardTab","cards"],["wordTab","words"],["mistakeTab","mistakes"],["redoTab","redo"]];
async function init() {
  const [sample, papers,answers,cards,loc,practiceRecords] = await Promise.all([
    fetch("data/demo.json").then(r => r.json()),db.list("papers"),db.list("answers"),db.list("cards"),db.get("settings","location"),db.listPractice(),restoreConfig()
  ]);
  state.papers = [sample,...papers.sort((a,b) => b.createdAt-a.createdAt)];
  state.answers = new Map(answers.map(r => [r.id,r])); state.cards = new Map(cards.map(r => [r.id,r]));
  words.restore(practiceRecords);
  function settingsChanged() {
    $("engineMode").textContent = config.online ? "在线补译已开启" : "本地优先";
    const prev = selected, transVisible = !$("transPanel").hidden;
    cancelTranslation(); tutor.render();
    if (transVisible && prev) startTranslation(prev.text,prev.context,prev.label);
  }
  wireDialogs(paper => { state.papers.splice(1,0,paper); openPaper(paper); },settingsChanged);
  wireAnswerReset();
  $("paperSelect").onchange = e => openPaper(state.papers.find(p => p.id === e.target.value));
  $("sectionSelect").onchange = e => openPaper(state.paper,Number(e.target.value));
  $("prevSection").onclick = () => openPaper(state.paper,state.si-1);
  $("nextSection").onclick = () => openPaper(state.paper,state.si+1);
  $("navRead").onclick = $("backRead").onclick = () => {
    for (const [qi,flag] of $("questionList").querySelectorAll(".unsure-flag").entries()) toggle(flag,Boolean(answerFor(state.si,qi)?.unsure),"flagged");
    showWorkspace(true);
  };
  $("navReview").onclick = () => showWorkspace(false);
  for (const [id,tab] of reviewTabs) $(id).onclick = () => { reviewTab = tab; renderReview(); };
  $("hideMeanings").onclick = () => { hideMeanings = !hideMeanings; renderReview(); };
  $("tabTrans").onclick = () => showPanel("trans");
  $("tabTutor").onclick = () => { showPanel("tutor"); };
  $("engineMode").textContent = config.online ? "在线补译已开启" : "本地优先";
  openPaper(state.papers.find(p => p.id === loc?.paperId) || sample,loc?.si);
  // Check capability while the reader opens, before the first unfamiliar clause is selected.
  void availableLocally();
  globalThis.speechSynthesis?.getVoices();
}
init().catch(e => { $("meaning").textContent = "练习页未完成初始化：" + e.message; report(e); });
