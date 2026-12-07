import {$,button,element,report,toast} from "./ui.mjs";

// Offsets are relative to one plain-text source. Stable keys survive a re-render of the questions.
export function createExcerpts() {
  let saved = [], current = [], readingFocus = false;
  const sources = () => [...document.querySelectorAll(".paper [data-excerpt]")];
  const entries = () => {
    const result = [];
    const grouped = new Map();
    for (const part of [...saved,...current]) {
      if (!grouped.has(part.key)) grouped.set(part.key,[]);
      grouped.get(part.key).push(part);
    }
    for (const node of sources()) {
      const intervals = grouped.get(node.dataset.excerpt);
      if (!intervals) continue;
      intervals.sort((a,b) => a.from-b.from);
      for (const part of intervals) {
        const prev = result.at(-1);
        if (prev?.node === node && prev.to >= part.from) prev.to = Math.max(prev.to,part.to);
        else result.push({...part,node});
      }
    }
    return result;
  };
  const plain = ({key,from,to}) => ({key,from,to});
  const quote = row => row.node.textContent.slice(row.from,row.to);
  const format = rows => rows.map(row => row.node.dataset.label+"\n"+quote(row)).join("\n\n");
  function refresh() {
    const rows = entries();
    if (globalThis.Highlight && CSS.highlights) {
      const marks = new Highlight();
      for (const {node,from,to} of rows) {
        const r = new Range();
        r.setStart(node.firstChild,from); r.setEnd(node.firstChild,to); marks.add(r);
      }
      if (marks.size) CSS.highlights.set("reading-excerpts",marks);
      else CSS.highlights.delete("reading-excerpts");
    }
    $("excerptCount").textContent = String(rows.length);
    $("chatExcerpts").disabled = !rows.length;
    $("copyPrompt").textContent = rows.length ? "复制选中摘录到桌面端 ↗" : "复制到 ChatGPT 桌面端 ↗";
    if ($("excerptDialog").open) renderDialog(rows);
  }
  function commit() {
    if (!current.length) return;
    saved = entries().map(plain); current = [];
  }
  function capture(range) {
    const article = document.querySelector(".paper");
    if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) return;
    current = [];
    for (const node of sources()) {
      const t = node.firstChild;
      if (!t?.length || !range.intersectsNode(t)) continue;
      const from = range.startContainer === t ? range.startOffset : 0;
      const to = range.endContainer === t ? range.endOffset : t.length;
      if (from < to && t.data.slice(from,to).trim()) current.push({key:node.dataset.excerpt,from,to});
    }
    if (current.length) CSS.highlights?.delete("passage-evidence");
    refresh();
  }
  function clear() {
    saved = []; current = [];
    CSS.highlights?.delete("passage-evidence");
    refresh();
  }
  function discardNative() {
    getSelection()?.removeAllRanges();
    CSS.highlights?.delete("passage-evidence");
  }
  function renderDialog(rows) {
    const list = $("excerptChoices");
    // Build once per opening so that toggling a checkbox keeps its focus and scroll position.
    if (!list.childElementCount) {
      const group = (heading,sets) => {
        if (!sets.length) return;
        list.append(element("h3",heading));
        for (const {nodes,label} of sets) {
          const first = nodes[0], wrapper = element("label"), box = element("input");
          box.type = "checkbox"; box.dataset.keys = nodes.map(n => n.dataset.excerpt).join(" ");
          const sample = first.textContent.trim();
          wrapper.append(box,element("span",label+" · "+sample.slice(0,82)+(sample.length>82 ? "…" : "")));
          box.onchange = () => {
            commit(); discardNative();
            const keys = new Set(box.dataset.keys.split(" "));
            saved = saved.filter(i => !keys.has(i.key));
            if (box.checked) for (const n of nodes) if (n.textContent.length) saved.push({key:n.dataset.excerpt,from:0,to:n.textContent.length});
            refresh();
          };
          list.append(wrapper);
        }
      };
      group("段落",[...$("passage").children].map(p => ({nodes:[p],label:p.dataset.label})));
      group("题目",[...document.querySelectorAll(".question")].map(q => ({
        nodes:[...q.querySelectorAll("[data-excerpt]")],label:q.dataset.label+"（含选项）"
      })));
    }
    const full = new Set(rows.filter(r => r.from === 0 && r.to === r.node.textContent.length).map(r => r.key));
    const present = new Set(rows.map(r => r.key));
    for (const box of list.querySelectorAll("input")) {
      const keys = box.dataset.keys.split(" ");
      box.checked = keys.every(k => full.has(k)); box.indeterminate = !box.checked && keys.some(k => present.has(k));
    }
    $("excerptSummary").textContent = "查看已选文字（"+rows.length+" 处）";
    $("clearExcerpts").disabled = !rows.length;
    $("excerptItems").replaceChildren(...rows.map(row => {
      const line = element("div");
      line.append(element("span",row.node.dataset.label+" · "+quote(row)),button("移除","quiet",() => {
        saved = entries().filter(r => !(r.key===row.key && r.from===row.from && r.to===row.to)).map(plain);
        current = []; discardNative(); refresh();
        $("excerptSummary").focus();
      }));
      return line;
    }));
  }
  $("pickExcerpts").onclick = () => {
    commit(); $("excerptChoices").replaceChildren(); $("excerptDialog").showModal(); refresh();
  };
  $("clearExcerpts").onclick = () => { discardNative(); clear(); };
  $("excerptDialog").addEventListener("close",() => { readingFocus = true; });
  document.addEventListener("pointerdown",e => {
    if (e.button !== 0) return;
    if (!e.shiftKey) commit();
    readingFocus = Boolean(e.target.closest(".paper") || e.target === document.body || e.target === $("desk") || e.target.closest(".split") === e.target);
  },true);
  document.addEventListener("focusin",e => {
    if (e.target !== document.body) readingFocus = Boolean(e.target.closest(".paper"));
  });
  document.addEventListener("keydown",e => {
    if (!e.shiftKey && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(e.key)) commit();
  });
  function shouldCopy() {
    if ($("desk").hidden || document.querySelector("dialog[open]") ||
        document.activeElement?.closest("input,textarea,select,[contenteditable=true]")) return false;
    const selection = getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) {
      const r = selection.getRangeAt(0), article = document.querySelector(".paper");
      if (!article.contains(r.startContainer) || !article.contains(r.endContainer) ||
          !sources().some(n => r.intersectsNode(n))) return false;
      capture(r);
    } else if (!readingFocus) return false;
    return entries().length > 0;
  }
  document.addEventListener("copy",e => {
    if (!e.clipboardData || !shouldCopy()) return;
    e.clipboardData.setData("text/plain",format(entries())); e.preventDefault();
  });
  document.addEventListener("keydown",e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase()!=="c" || !shouldCopy()) return;
    e.preventDefault();
    if (!document.execCommand("copy")) navigator.clipboard.writeText(format(entries())).catch(report);
    else toast("已复制选中的摘录");
  });
  return {capture,clear,refresh,text:() => format(entries())};
}
