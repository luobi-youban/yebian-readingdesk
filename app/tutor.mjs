import {$,button,choices,element,highlight,toggle} from "./ui.mjs";
import {buildPrompt} from "./exam.mjs";
import {PROVIDERS, cloudTutor} from "./services.mjs";
import {config} from "./dialogs.mjs";

export function createTutor(state, answerFor, showPanel, jump, excerpts) {
  let questionIndex = 0, mode = "hint", running;
  function stop() {
    running?.abort();
    running = null;
    $("stopTutor").hidden = true;
    $("sendPrompt").disabled = false;
  }
  function prompt() {
    return buildPrompt(state.paper, state.si, questionIndex, $("scope").value, mode, (si, qi) => answerFor(si,qi)?.value);
  }
  function target(si, p, quote) {
    jump(si);
    const node = $("passage").children[p];
    if (node) { node.scrollIntoView({block:"center",behavior:"smooth"}); highlight(node,quote); }
  }
  function render() {
    stop();
    $("aiResult").hidden = true;
    $("aiResult").replaceChildren();
    const sec = state.paper.sections[state.si], qs = sec.questions;
    $("scope").querySelector('[value="question"]').disabled = !qs.length;
    if (!qs.length && $("scope").value === "question") $("scope").value = "section";
    if (questionIndex >= qs.length) questionIndex = 0;
    choices($("questionPick"), qs.map((q,i) => [i, "第 " + q.number + " 题"]),questionIndex);
    $("questionPickLabel").hidden = $("scope").value !== "question";
    toggle($("hintMode"), mode === "hint","selected");
    toggle($("explainMode"), mode === "explain","selected");
    const q = $("scope").value === "question" && qs[questionIndex];
    const content = q && (mode === "hint" ? q.hint : q.explanation);
    $("localTutor").replaceChildren();
    $("localTutor").hidden = !content;
    if (content) {
      $("localTutor").append(element("h3",mode === "hint" ? "示例卷提示" : "示例卷参考解析"),element("p",content));
      if (mode === "explain" && q.evidence) {
        const {p,quote} = q.evidence;
        $("localTutor").append(button("定位第 " + (p+1) + " 段证据 ↗","quiet",() => target(state.si,p,quote)));
      }
    }
    const service = config.hasKey && PROVIDERS[config.provider];
    $("sendPrompt").textContent = service ? "发送到 " + service.name : "配置 AI 讲解";
    $("tutorIntro").textContent = service
      ? "点击发送后，所选范围的原文、题目和作答将交给 " + service.name + " 讲解。"
      : "可把原文、题目和自己的作答一起复制给 ChatGPT。配置 API 后也能在这里看讲解。";
    if ($("promptDetails").open) fillPreview();
    else $("promptPreview").value = "";
  }
  function fillPreview() {
    const p = prompt();
    $("promptPreview").value = p.system + "\n\n" + p.material;
  }
  $("promptDetails").ontoggle = () => { if ($("promptDetails").open && state.paper) fillPreview(); };
  $("scope").onchange = render;
  $("questionPick").onchange = () => { questionIndex = Number($("questionPick").value); render(); };
  $("hintMode").onclick = () => { mode = "hint"; render(); };
  $("explainMode").onclick = () => { mode = "explain"; render(); };
  async function openChat() {
    if ($("chatStatus").getAttribute("aria-busy") === "true") return;
    const status = $("chatStatus");
    status.hidden = false; status.textContent = "正在打开 ChatGPT 桌面端…"; status.setAttribute("aria-busy","true");
    const clips = excerpts.text();
    let text;
    if (clips) {
      const hint = !$("tutorPanel").hidden && mode === "hint";
      text = (hint ? "请根据以下摘录用中文给我阅读提示，引导我找到原文证据，先保留答案。"
        : "请用中文帮我读懂以下英语摘录。结合所选段落讲解题目和依据，说明关键句的含义。")+
        "如果材料不足，请告诉我还需要哪一段。\n\n"+clips;
    } else {
      const p = prompt(); text = p.system+"\n\n"+p.material;
    }
    try {
      const result = await fetch("/chat/draft",{method:"POST",headers:{"X-ReadingDesk":"chat-draft-v1","Content-Type":"text/plain;charset=UTF-8"},body:text});
      if (!result.ok) throw new Error(await result.text() || "打开 ChatGPT 失败");
      status.textContent = await result.text();
    } catch(e) {
      try { await navigator.clipboard.writeText(text); status.textContent = "提问已复制。打开 ChatGPT 桌面端后按 Ctrl+V 粘贴。"; }
      catch { status.textContent = e.message+"，请回到阅读区按 Ctrl+C 复制摘录。"; }
    } finally { status.removeAttribute("aria-busy"); }
  }
  $("copyPrompt").onclick = $("chatExcerpts").onclick = openChat;
  $("stopTutor").onclick = () => {
    stop();
    $("aiResult").textContent = "已停止等待本次回复。";
  };
  $("sendPrompt").onclick = async () => {
    if (!config.hasKey) { $("settingsBtn").click(); return; }
    if (running) return;
    const token = new AbortController();
    running = token;
    const scope = $("scope").value;
    $("aiResult").hidden = false;
    $("aiResult").textContent = "正在等待 " + PROVIDERS[config.provider].name + " 讲解…";
    $("sendPrompt").disabled = true; $("stopTutor").hidden = false;
    try {
      const result = await cloudTutor(config.provider,config.model,prompt(),scope,token.signal);
      if (running !== token) return;
      $("aiResult").replaceChildren(element("h3",PROVIDERS[config.provider].name+" · AI "+(mode === "hint" ? "提示" : "讲解")),element("p",result));
      const sections = scope === "paper" ? state.paper.sections.map((s,si) => [s,si]) : [[state.paper.sections[state.si], state.si]];
      const standard = s => s.toLowerCase().replace(/\s+/g," ").replace(/[’‘]/g,"'").trim();
      const output = standard(result);
      for (const [section,si] of sections) {
        section.paragraphs.forEach((text,p) => {
          const sentence = [...new Intl.Segmenter("en",{granularity:"sentence"}).segment(text)].map(t => t.segment.trim()).find(s => s.length >= 20 && output.includes(standard(s)));
          if (sentence) $("aiResult").append(button("定位 · 第 "+(si+1)+" 篇第 "+(p+1)+" 段","quiet",() => target(si,p,sentence)));
        });
      }
    } catch(e) {
      if (running === token) $("aiResult").textContent = e.name === "TimeoutError" ? "服务响应超时，请重试或缩小讲解范围。" : e.message || "请求未完成，请检查网络。";
    } finally { if (running === token) stop(); }
  };
  return {
    render, stop,
    refreshAnswerPreview() { if ($("promptDetails").open) fillPreview(); },
    open(qi, nextMode) {
      questionIndex = qi;
      mode = nextMode;
      $("scope").value = "question";
      showPanel("tutor"); render();
      if (innerWidth <= 650) $("tutorPanel").scrollIntoView({block:"center"});
    },
    reset() { questionIndex = 0; mode = "hint"; $("scope").value = "question"; render(); }
  };
}
