import {MAX_TEXT, normalText} from "./exam.mjs";
import {buildVisualLines, readingBlocksFromLines} from "./vendor/vibe-layout.mjs";

const MAX_FILE = 30 * 1024 * 1024;
const MAX_XML = 16 * 1024 * 1024;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_W = "http://purl.oclc.org/ooxml/wordprocessingml/main";

async function readCapped(stream, cap) {
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > cap) throw new Error("Word 正文解压后过大，请把卷子分成两份。");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function wordXml(bytes) {
  // Read one named member; no extraction to disk and no external relationships.
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = off => v.getUint16(off, true), u32 = off => v.getUint32(off, true);
  const end = bytes.length - 22;
  let tail = end;
  for (; tail >= Math.max(0, end - 65535); tail--) {
    if (u32(tail) === 0x06054b50 && tail + 22 + u16(tail + 20) === bytes.length) break;
  }
  if (tail < Math.max(0, end - 65535) || u16(tail+4) || u16(tail+6)) throw new Error("未读到标准 DOCX 文件目录。");
  const count = u16(tail + 10);
  let pos = u32(tail + 16);
  for (let i = 0; i < count; i++) {
    if (pos + 46 > tail || u32(pos) !== 0x02014b50) break;
    const length = u16(pos + 28), name = new TextDecoder().decode(bytes.subarray(pos+46, pos+46+length));
    if (name === "word/document.xml") {
      const len = u32(pos+20), expected = u32(pos+24), offset = u32(pos+42), method = u16(pos+10);
      if ((u16(pos+8) & 1) || expected > MAX_XML || offset+30 > pos || u32(offset) !== 0x04034b50) throw new Error("Word 文件加密、过大或已损坏。");
      const first = offset + 30 + u16(offset+26) + u16(offset+28);
      if (first+len > pos || ![0,8].includes(method)) throw new Error("这个 Word 文件的压缩格式无法读取。");
      const data = bytes.subarray(first,first+len);
      const decoded = method === 0 ? data : await readCapped(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")),MAX_XML);
      if (decoded.length !== expected || decoded.length > MAX_XML) throw new Error("Word 正文长度校验失败。");
      return new TextDecoder().decode(decoded);
    }
    pos += 46 + length + u16(pos+30) + u16(pos+32);
  }
  throw new Error("没有找到 Word 正文，请导入 DOCX 或粘贴文字。");
}

async function docxText(bytes) {
  const xml = await wordXml(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("这个 Word 正文声明了额外的 XML 实体，请转存为纯文本。");
  const doc = new DOMParser().parseFromString(xml,"application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Word 正文损坏。");
  const ns = doc.documentElement.namespaceURI;
  if (![W, STRICT_W].includes(ns)) throw new Error("无法识别这个 Word 文件的正文格式。");
  const paragraphs = [...doc.getElementsByTagNameNS(ns,"p")].map(p => {
    const parts = [];
    for (const e of p.getElementsByTagNameNS(ns,"*")) {
      if (e.localName === "t") parts.push(e.textContent);
      if (e.localName === "tab") parts.push(" ");
      if (e.localName === "br" || e.localName === "cr") parts.push("\n");
    }
    return parts.join("");
  });
  return {text: paragraphs.join("\n\n"), note: "已提取 Word 正文。请核对自动编号、题号和选项，并补充图表中的信息。"};
}

function pageText(items) {
  const textItems = items.filter(it => it.str?.trim() && it.transform);
  if (!textItems.length) return "";
  if (textItems.length > 40000) throw new Error("单页文字块过多，请拆分后再试。");
  const normal = textItems.filter(it => Math.abs(it.transform[1]) < 2 && Math.abs(it.transform[2]) < 2);
  if (!normal.length) return textItems.map(it => it.str + (it.hasEOL ? "\n" : " ")).join("");
  const blocks = readingBlocksFromLines(buildVisualLines(normal));
  const result = blocks.map(lines => lines.map((line,i) => {
    const prev = lines[i-1];
    return (prev && (prev.y - line.y > Math.max(prev.fontH,line.fontH)*1.65 || line.startX - prev.startX > line.fontH * 1.25) ? "\n" : "") + line.text;
  }).join("\n")).join("\n\n");
  const rotated = textItems.filter(it => Math.abs(it.transform[1]) >= 2 || Math.abs(it.transform[2]) >= 2);
  return rotated.length ? result + "\n\n" + rotated.map(it => it.str).join(" ") : result;
}

async function recognize(image, language) {
  const {OCRClient} = await import("./vendor/ocr/lib.js");
  const workerURL = new URL("./vendor/ocr/tesseract-worker.js",import.meta.url).href;
  const client = new OCRClient({workerURL});
  try {
    await client.loadModel(new URL("./vendor/ocr/"+(language === "chi_sim" ? "chi_sim" : "eng")+".traineddata",import.meta.url).href);
    await client.loadImage(image);
    return (await client.getText()).trim();
  } finally { await client.destroy(); }
}

async function pdfText(bytes, onProgress, language) {
  await import("./map-compat.mjs");
  const pdf = await import("./vendor/pdfjs/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc = new URL("./pdf-worker.mjs", import.meta.url).href;
  const task = pdf.getDocument({
    data: bytes, useWasm: false, useWorkerFetch: false, disableFontFace: true, useSystemFonts: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableXfa: false,
    cMapUrl: new URL("./vendor/pdfjs/cmaps/",import.meta.url).href, cMapPacked: true
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 350) throw new Error("超过 350 页，请按套卷拆分后导入。");
    const pages = [], missing = [], recognized = [];
    let size = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress("正在本机读取第 " + n + " / " + doc.numPages + " 页…");
      const page = await doc.getPage(n);
      const {items} = await page.getTextContent();
      let text = pageText(items);
      if (text.trim().length < 18) {
        onProgress("正在本机识别第 "+n+" / "+doc.numPages+" 页…");
        const original = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:Math.min(3,2400/Math.max(original.width,original.height))});
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        await page.render({canvas,viewport}).promise;
        const bitmap = await createImageBitmap(canvas);
        try { const found = await recognize(bitmap,language); if (found) { text = found; recognized.push(n); } }
        finally { bitmap.close(); canvas.width = canvas.height = 1; }
      }
      if (!text.trim()) missing.push(n);
      pages.push(text || "〔第 " + n + " 页没有文字层，请补充该页文字〕");
      size += pages.at(-1).length;
      page.cleanup();
      if (size > MAX_TEXT) throw new Error("整卷超过 50 万字，请按套卷拆分。");
    }
    if (missing.length === doc.numPages) throw new Error("这份 PDF 没有可提取的文字层。请先做 OCR，再导入可搜索的 PDF，或把识别文字粘贴到下方。");
    const warn = missing.length ? "第 " + missing.join("、") + " 页没有文字层，请在下方补上这些页。" : "请核对分栏、题号和选项顺序，图表需补充文字。";
    return {text: pages.join("\n\n"), note: "已读取 " + doc.numPages + " 页。" + (recognized.length ? "本机 OCR 已识别第 "+recognized.join("、")+" 页。" : "") + warn};
  } catch (e) {
    if (e.name === "PasswordException") throw new Error("PDF 已加密，请先用你有权使用的密码解锁，再导入。");
    throw e;
  } finally {
    await task.destroy();
  }
}

export async function readPaperFile(file,onProgress = () => {}, language = "eng") {
  if (!file || file.size > MAX_FILE) throw new Error("每个文件最大 30 MB，可选择 PDF、DOCX、TXT 或试卷照片。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = file.name.split(".").at(-1).toLowerCase();
  let result;
  if (ext === "pdf") result = await pdfText(bytes,onProgress,language);
  else if (["png","jpg","jpeg","webp"].includes(ext)) {
    onProgress("正在本机识别图片文字…");
    const bitmap = await createImageBitmap(file);
    try {
      const ratio = Math.min(1,2800/Math.max(bitmap.width,bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*ratio)),Math.max(1,Math.round(bitmap.height*ratio)));
      canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
      const image = canvas.transferToImageBitmap();
      try { result = {text:await recognize(image,language),note:"本机 OCR 已完成，请核对题号和易混字母。"}; }
      finally { image.close(); }
    } finally { bitmap.close(); }
  }
  else if (ext === "docx") result = await docxText(bytes);
  else if (ext === "txt") {
    let decoder = "utf-8";
    if (bytes[0] === 0xff && bytes[1] === 0xfe) decoder = "utf-16le";
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) decoder = "utf-16be";
    else {
      try { new TextDecoder("utf-8",{fatal:true}).decode(bytes); } catch { decoder = "gb18030"; }
    }
    result = {text: new TextDecoder(decoder).decode(bytes), note: "已读取 TXT，请核对题目与选项。"};
  } else throw new Error("支持 PDF、DOCX、TXT、PNG、JPEG、WebP，也可以直接粘贴试卷文字。");
  result.text = normalText(result.text);
  if (!result.text) throw new Error("没有读到文字，请粘贴 OCR 结果或原文。");
  if (result.text.length > MAX_TEXT) throw new Error("整卷超过 50 万字，请分开导入。");
  return result;
}
