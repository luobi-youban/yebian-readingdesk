import {choices,element} from "./ui.mjs";

export function selectField(caption,options,current,change) {
  const label = element("label",caption);
  const select = element("select");
  choices(select,options,current);
  select.onchange = () => change(select.value);
  label.append(select);
  return label;
}

export function paperField(papers,current,change) {
  return selectField("试卷",papers.map(p => [p.id,p.title]),current,change);
}

export function actions(...controls) {
  const row = element("div","","button-row practice-actions");
  row.append(...controls);
  return row;
}
