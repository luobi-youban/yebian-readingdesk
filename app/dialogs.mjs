import {$, toast, report} from "./ui.mjs";
import {parsePaper} from "./exam.mjs";
import {readPaperFile} from "./import.mjs";
import {availableLocally, enableLocal, PROVIDERS, vault} from "./services.mjs";
import * as db from "./store.mjs";

export const config = {online:false, provider:"", model:"", hasKey:false};
export async function restoreConfig() {
  const saved = await db.get("settings","services");
  if (saved) {
    config.online = saved.online === true;
    config.provider = Object.hasOwn(PROVIDERS, saved.provider) ? saved.provider : "";
    config.model = saved.model || "";
    config.hasKey = config.provider ? (await vault(config.provider,"state"))!=="none" : false;
  }
}

export function wireDialogs(onImport, onConfig) {
  for (const close of document.querySelectorAll("[data-close]")) close.onclick = () => $(close.dataset.close).close();
  const dialog = $("importDialog");
  let revision = 0, parsing = false, committing = false, timer;
  function setBusy() {
    $("commitImport").disabled = parsing || committing;
    $("file").disabled = committing;
  }
  function describe() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!$("importText").value.trim()) { $("parseInfo").textContent = ""; return; }
      try {
        const paper = parsePaper($("importText").value,$("importName").value,$("importKeys").value);
        const questions = paper.sections.flatMap(s => s.questions);
        $("parseInfo").textContent = "识别到 " + paper.sections.length + " 篇、" + questions.length + " 题，已匹配 " + questions.filter(q => q.answer).length + " 个参考答案。" +
          (questions.length ? "" : "可以作为文章阅读，也可在上方补充题号。");
      } catch (e) { $("parseInfo").textContent = e.message; }
    },200);
  }
  $("importBtn").onclick = () => { dialog.showModal(); describe(); };
  dialog.addEventListener("close", () => { revision++; parsing = false; setBusy(); });
  $("importText").oninput = describe;
  $("importKeys").oninput = describe;
  $("file").onchange = async () => {
    const files = [...$("file").files].sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
    const file = files[0];
    if (!file) return;
    const version = ++revision;
    parsing = true; setBusy();
    $("importText").value = ""; $("importKeys").value = ""; $("parseInfo").textContent = "";
    $("importName").value = file.name.replace(/\.[^.]+$/,"").slice(0,140);
    $("importMessage").textContent = "正在本机读取文件…";
    try {
      const texts = [], notes = [];
      for (const part of files) {
        if (version !== revision) return;
        const partResult = await readPaperFile(part,message => { if (version === revision) $("importMessage").textContent=part.name+" · "+message; },$("ocrLang").value);
        texts.push(partResult.text); notes.push((files.length>1 ? part.name+" · " : "")+partResult.note);
      }
      const result = {text:texts.join("\n\n"),note:notes.join(" ")};
      if (version !== revision) return;
      $("importText").value = result.text;
      $("importMessage").textContent = result.note;
      describe();
    } catch(e) {
      if (version === revision) $("importMessage").textContent = e.message || "文件读取失败，仍可粘贴试卷原文。";
    } finally {
      if (version === revision) { parsing = false; setBusy(); $("file").value = ""; }
    }
  };
  $("commitImport").onclick = async () => {
    if (committing || parsing) return;
    committing = true; setBusy();
    try {
      const paper = parsePaper($("importText").value,$("importName").value,$("importKeys").value);
      Object.assign(paper,{id:crypto.randomUUID(),source:"我的试卷",createdAt:Date.now()});
      await db.put("papers",paper);
      await onImport(paper);
      for (const id of ["importName","importText","importKeys","file"]) $(id).value = "";
      $("importMessage").textContent = "";
      dialog.close(); toast("试卷已保存到本机。");
    } catch(e) { $("importMessage").textContent = e.message; }
    finally { committing = false; setBusy(); }
  };

  async function displayKey(id,state) {
    if ($("provider").value!==id) return;
    $("vaultState").textContent=({none:"未配置",saved:"已加密保存，每次发送时用独立口令解锁",session:"仅本次打开有效"})[state];
    $("vaultForget").disabled=state==="none"; $("vaultSession").disabled=state==="saved";
    if(config.provider===id) {config.hasKey=state!=="none";}
  }
  for(const [button,cmd] of [["vaultSave","save"],["vaultSession","session"],["vaultForget","forget"]]) {
    $(button).onclick=async()=>{
      const id=$("provider").value;
      try {await displayKey(id,await vault(id,cmd));if(config.provider===id)onConfig();}
      catch(e){$("settingsStatus").textContent=e.message;}
    };
  }
  async function fields() {
    const id = $("provider").value, service = PROVIDERS[id];
    $("keyFields").hidden = !service;
    $("vaultState").textContent = "";
    $("model").value = service ? (id === config.provider && config.model || service.model) : "";
    $("providerInfo").textContent = service ? "点击发送时，讲解资料会直达 " + service.host.slice(8) + "。服务商按账户计费。长期密钥由 Windows 加密保存；解锁口令只在本机使用。" : "";
    if(service) await displayKey(id,await vault(id,"state"));
  }
  $("provider").onchange = ()=>fields().catch(report);
  async function showSettings() {
    $("settingsStatus").textContent = "";
    $("allowOnline").checked = config.online;
    $("provider").value = config.provider;
    await fields();
    $("settings").showModal();
    $("localState").textContent = "正在检查本机支持…";
    const availability = await availableLocally(true);
    const labels = {available:"本机语言包可用",downloadable:"可下载英中语言包",downloading:"正在下载语言包",unavailable:"当前系统组件未提供本机英中翻译"};
    $("localState").textContent = labels[availability] || labels.unavailable;
    $("enableLocal").disabled = availability === "unavailable";
  }
  $("settingsBtn").onclick = () => showSettings().catch(report);
  $("translationHelp").onclick = $("settingsBtn").onclick;

  $("enableLocal").onclick = async () => {
    $("enableLocal").disabled = true;
    $("localState").textContent = "正在准备本机语言包…";
    try {
      await enableLocal(percent => { $("localState").textContent = "语言包下载 " + percent + "%"; });
      $("localState").textContent = "本机英中翻译已就绪。";
      onConfig();
    } catch(e) { $("localState").textContent = e.message || "语言包未就绪。"; }
    finally { $("enableLocal").disabled = false; }
  };
  $("saveSettings").onclick = async () => {
    const online = $("allowOnline").checked, provider = $("provider").value, service = PROVIDERS[provider];
    const model=$("model").value.trim();
    $("saveSettings").disabled = true;
    try {
      const hasKey=service ? (await vault(provider,"state"))!=="none" : false;
      if(service && (!hasKey || !model)) { $("settingsStatus").textContent="请先配置密钥并填写模型。"; return; }
      await db.put("settings",{id:"services",online,provider,model:service ? model : ""});
      Object.assign(config,{online,provider,model:service ? model : "",hasKey});
      $("settings").close(); onConfig(); toast("设置已保存。");
    } catch(e) { $("settingsStatus").textContent = e.message; }
    finally { $("saveSettings").disabled = false; }
  };
}
