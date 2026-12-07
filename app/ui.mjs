export const $ = id => document.getElementById(id);

export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text, className, action) {
  const node = element("button", text, className);
  node.type = "button";
  node.addEventListener("click", event => Promise.resolve().then(() => action(event)).catch(report));
  return node;
}

export function toggle(button, on, className) {
  button.classList.toggle(className, on);
  button.setAttribute("aria-pressed", String(on));
}

export function choices(select, rows, active) {
  select.replaceChildren(...rows.map(([value, label]) => new Option(label, String(value))));
  select.value = String(active);
}

let toastTimer;
export function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3800);
}
export const report = e => toast(e?.message || "操作未完成，请再试一次。");

export function highlight(node, quote) {
  CSS.highlights?.delete("passage-evidence");
  if (!node?.firstChild || !quote || !globalThis.Highlight || !CSS.highlights) return;
  const at = node.firstChild.textContent.indexOf(quote);
  if (at < 0 || node.firstChild.nodeType !== Node.TEXT_NODE) return;
  const range = new Range();
  range.setStart(node.firstChild, at);
  range.setEnd(node.firstChild, at + quote.length);
  CSS.highlights.set("passage-evidence",new Highlight(range));
}
