import {translateChunked} from "./vendor/vibe-translate.mjs";

export const MEMORY_HOST = "https://api.mymemory.translated.net";
export const PROVIDERS = Object.freeze({
  openai: {name: "OpenAI", host: "https://api.openai.com", path: "/v1/chat/completions", model: "gpt-4.1-mini"},
  deepseek: {name: "DeepSeek", host: "https://api.deepseek.com", path: "/chat/completions", model: "deepseek-flash"}
});
const pair = {sourceLanguage: "en", targetLanguage: "zh"};
let lexicon, localTranslator;
let availabilityCheck, lastAvailability, validUntil = 0;
let previousSample, referenceMap;
const sentenceBreaks = new Intl.Segmenter("en",{granularity:"sentence"});
const recentTranslations = new Map();
const encoder = new TextEncoder();
const localError = "当前没有可用的本机英中语言包。要翻译这段文字，请在「设置」启用语言包，或开启免密钥的 MyMemory 在线补译。";
const norm = s => s.normalize("NFKC").trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
const stripCommas = s => s.trim().replace(/^[,，]+\s*|\s*[,，]+$/gu, "").trim();
const normSentence = s => stripCommas(norm(s)).replace(/[.!?。！？]+$/u,"").trim();

function referenceTranslation(text,sample) {
  if (!sample) return;
  if (previousSample !== sample) {
    previousSample = sample;
    referenceMap = new Map(Object.entries(sample).map(([en,zh]) => [normSentence(en),zh]));
  }
  const direct = referenceMap.get(normSentence(text));
  if (direct) return direct;
  const sentences = Array.from(sentenceBreaks.segment(text),part => referenceMap.get(normSentence(part.segment)));
  if (sentences.length && sentences.every(Boolean)) return sentences.join("");
}

function remember(text,result,signal) {
  signal.throwIfAborted();
  if (!recentTranslations.has(text) && recentTranslations.size >= 128) recentTranslations.delete(recentTranslations.keys().next().value);
  recentTranslations.set(text,result);
  return result;
}

async function dictionary() {
  if (!lexicon) lexicon = fetch(new URL("./data/lexicon.json",import.meta.url)).then(r => {
    if (!r.ok) throw new Error("本地词典读取失败。请重新打开阅读桌。");
    return r.json();
  }).catch(e => { lexicon = null; throw e; });
  return lexicon;
}

export async function availableLocally(refresh = false) {
  if (!globalThis.Translator) return "unavailable";
  if (!refresh && performance.now() < validUntil) return lastAvailability;
  if (availabilityCheck) return availabilityCheck;
  let timer;
  availabilityCheck = Promise.race([Promise.resolve().then(() => Translator.availability(pair)), new Promise(resolve => {
    timer = setTimeout(() => resolve("unavailable"),5000);
  })]).catch(() => "unavailable").then(status => {
    lastAvailability = status;
    validUntil = performance.now() + (status === "downloading" ? 1500 : 60000);
    return status;
  }).finally(() => { clearTimeout(timer); availabilityCheck = null; });
  return availabilityCheck;
}

export function enableLocal(onProgress = () => {}) {
  if (!globalThis.Translator) return Promise.reject(new Error(localError));
  if (!localTranslator) localTranslator = Translator.create({...pair, monitor(m) {
    m.addEventListener("downloadprogress", e => onProgress(Math.round(e.loaded * 100)));
  }}).then(engine => { recentTranslations.clear(); return engine; })
    .catch(e => { localTranslator = null; validUntil = 0; throw e; });
  return localTranslator;
}

function chunksByBytes(text, max = 500) {
  const chunks = [];
  let chunk = "", bytes = 0;
  for (const token of text.match(/\S+\s*|\s+/gu) || []) {
    const count = encoder.encode(token).length;
    if (count > max) throw new Error("选区包含超过 500 字节的连续字符串，请缩短选区。");
    if (bytes + count > max && chunk.trim()) { chunks.push(chunk.trim()); chunk = ""; bytes = 0; }
    chunk += token;
    bytes += count;
  }
  if (chunk.trim()) chunks.push(chunk.trim());
  return chunks;
}

function decodeEntities(value) {
  const names = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " "};
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (match,key) => {
    if (key[0] !== "#") return names[key.toLowerCase()] || match;
    const hex = key[1].toLowerCase() === "x";
    const code = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

const networkOptions = {credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store"};

async function memoryTranslate(text, signal) {
  const output = [];
  for (const chunk of chunksByBytes(text)) {
    const url = new URL("/get",MEMORY_HOST);
    url.search = new URLSearchParams({q:chunk, langpair:"en|zh-CN"}).toString();
    const res = await fetch(url,{...networkOptions, signal});
    if (!res.ok) throw new Error("在线翻译返回 HTTP " + res.status + "，请稍后重试。");
    const data = await res.json();
    if (data.quotaFinished || Number(data.responseStatus) === 429) throw new Error("在线翻译额度已用完，可稍后重试或使用本机英中语言包。");
    if (Number(data.responseStatus) !== 200 || typeof data.responseData?.translatedText !== "string" || !data.responseData.translatedText.trim()) {
      throw new Error("服务没有返回译文，请稍后重试。");
    }
    output.push(decodeEntities(data.responseData.translatedText));
  }
  return output.join("");
}

export async function translate(text, {sample, online, signal}) {
  signal.throwIfAborted();
  if (text.length > 2400) throw new Error("一次最多翻译 2400 个字符，请选一两个句子。");
  const boundedByComma = /^[,，]|[,，]$/u.test(text.trim());
  text = stripCommas(text);
  const reference = referenceTranslation(text,sample);
  if (reference && (boundedByComma || /\s/u.test(text))) return {meaning:reference,source:"示例卷参考译文"};
  const cached = recentTranslations.get(text);
  if (cached && (online || cached.source === "本机语言包")) return cached;
  const entry = norm(text).replace(/^[“"‘(]+|[.,;:!?)”"’]+$/g, "");
  // The bundled dictionary has single words and expressions of up to three words.
  if (entry.length < 65 && entry.split(" ").length <= 3 && /^[a-z][a-z '-]*$/.test(entry)) {
    const {words,forms} = await dictionary();
    const lemma = Object.hasOwn(words,entry) ? entry : Object.hasOwn(forms,entry) ? forms[entry] : "";
    if (lemma) {
      const [phonetic,meaning] = words[lemma];
      return {meaning, phonetic, lemma: lemma === entry ? "" : lemma, source:"本地词典 · ECDICT"};
    }
  }
  if (reference) return {meaning:reference,source:"示例卷参考译文"};
  signal.throwIfAborted();
  if (localTranslator || await availableLocally() === "available") {
    try {
      const t = await enableLocal();
      signal.throwIfAborted();
      const meaning = await translateChunked({t, sourceLang:"en", targetLang:"zh-Hans"},text,signal);
      if (meaning.trim()) return remember(text,{meaning, source:"本机语言包"},signal);
    } catch (e) {
      if (signal.aborted) throw e;
      if (!online) throw new Error("本机翻译未完成。请重选文字，或在设置中启用在线补译。");
    }
  }
  if (!online) throw new Error(localError);
  return remember(text,{meaning: await memoryTranslate(text,signal), source:"MyMemory 在线翻译"},signal);
}

export async function vault(id,action) {
  if (!Object.hasOwn(PROVIDERS,id)) return "none";
  const r = await fetch("/tutor/"+id+"/"+action,{method:"POST",headers:{"X-ReadingDesk":"tutor-v1"},...networkOptions});
  if (!r.ok) throw new Error("密钥操作未完成，请重试。");
  return r.text();
}
export async function cloudTutor(id, model, prompt, scope, signal) {
  const service = PROVIDERS[id];
  if (!service) throw new Error("请先在设置中选择服务并填入自己的 API Key。也可以免费复制提问到对话中。");
  if (prompt.material.length > 120000) throw new Error("这次讲解内容较长，请切换到「本篇」或「本题」后再发送。");
  const messages = [{role:"system",content:prompt.system},{role:"user",content:prompt.material}];
  const limit = scope === "paper" ? 8000 : 2400;
  const body = id === "openai" ? {model,messages,max_completion_tokens:limit,store:false} : {model,messages,max_tokens:limit};
  const requestId=crypto.randomUUID(), local="/tutor/"+id+"/";
  const headers={"Content-Type":"application/json","X-ReadingDesk":"tutor-v1","X-Request-Id":requestId};
  const cancel=()=>{void fetch(local+"cancel",{...networkOptions,method:"POST",headers}).catch(()=>{});};
  signal.throwIfAborted();signal.addEventListener("abort",cancel,{once:true});
  let res;
  try { res = await fetch(local+"send",{
    ...networkOptions, method:"POST", signal, headers, body:JSON.stringify(body)
  }); } finally {signal.removeEventListener("abort",cancel);}
  if (!res.ok) {
    if ([408,409,502].includes(res.status)) throw new Error((await res.text()) || "请求未完成。");
    const issue = {400:"请核对模型名与输入长度",401:"密钥无效",402:"余额不足",403:"账号或地区无访问权限",404:"模型或接口不可用",429:"额度或请求频率受限"};
    throw new Error(service.name + " 返回 HTTP " + res.status + "。" + (issue[res.status] || "请稍后重试") + "。");
  }
  const data = await res.json(), choice = data.choices?.[0];
  const result = choice?.message?.content;
  if (typeof result !== "string" || !result.trim()) throw new Error("服务没有返回讲解正文，请重试或更换模型。");
  return choice.finish_reason === "length" ? result + "\n\n〔本次输出达到服务长度上限，可按题继续讲解。〕" : result;
}
