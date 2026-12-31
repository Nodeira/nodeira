import {editable,text} from "./block-model.js";

export const widgets = [
  {id:"tasks",name:"Checklist summary",kind:"core.task-summary"},
  {id:"stats",name:"Page insights",kind:"nodeira.insights"}
];
const labels = ["Paragraph","Heading 1","Heading 2","Heading 3","Heading 4","Heading 5","Heading 6","Checklist","Bullet list","Code block"];
const aliases = ["text p","h1 title","h2","h3","h4","h5","h6","check todo task","list","code"];

export function slash(root,blocks,disabled,typed,accept,cancel) {
  const menu = document.createElement("dialog");
  menu.className = "slash";
  menu.setAttribute("aria-label","Block commands");
  const query = document.createElement("input");
  query.placeholder = "Choose a block or widget";
  query.setAttribute("aria-label","Filter block commands");
  const list = document.createElement("div");
  const choices = labels.map((name,digit)=>({name,digit,alias:aliases[digit]}));
  for (const [action,name] of Object.entries({ordered:"Numbered list",quote:"Blockquote",callout:"Callout",toggle:"Collapsible section",table:"Table",divider:"Divider",pdf:"Embed PDF",canvas:"Canvas",indent:"Indent",outdent:"Outdent"}))
    choices.push({name,action,alias:action});
  for (const w of widgets) if (!disabled.includes(w.id) && !blocks.some(b=>b.kind===w.kind && b.version===1)) choices.push(w);
  if (typed) choices.push({name:"Type a slash",literal:"/"});
  let index = 0, matches;
  function finish(item) {
    menu.close();
    menu.remove();
    if (!root.isConnected) return;
    if (item) accept(item); else cancel();
  }
  function highlight() {
    Array.from(list.children).forEach((node,i)=>node.setAttribute("aria-pressed",i===index));
    list.children[index]?.scrollIntoView({block:"nearest"});
  }
  function draw() {
    const q = query.value.toLowerCase();
    matches = choices.filter(c=>c.literal ? !q : (c.name+" "+(c.alias??"")).toLowerCase()
      .split(" ").some(word=>word.startsWith(q)));
    if (!matches.length && typed) return finish({literal:q==="/" ? "/" : "/"+query.value});
    list.replaceChildren();
    index = 0;
    for (const item of matches) {
      const button = document.createElement("button");
      button.textContent = item.name;
      const hint = document.createElement("small");
      hint.textContent = item.action?"Block":item.kind?"Widget":item.literal??"Ctrl Alt "+item.digit;
      button.append(hint);
      button.onclick = ()=>finish(item);
      list.append(button);
    }
    if (!matches.length) list.textContent = "No matching commands";
    highlight();
  }
  query.oninput = draw;
  query.onkeydown = e=>{
    if (e.isComposing) return;
    if (e.key==="Enter" || e.key==="Tab" && matches.length) {
      e.preventDefault();
      if (matches.length) finish(matches[index]);
    } else if (e.key==="Backspace" && !query.value) {
      e.preventDefault();
      finish();
    } else if (["ArrowUp","ArrowDown"].includes(e.key) && matches.length) {
      e.preventDefault();
      index = (index+(e.key==="ArrowUp"?-1:1)+matches.length)%matches.length;
      highlight();
    }
  };
  menu.oncancel = e=>{e.preventDefault();finish();};
  menu.append(query,list);
  root.append(menu);
  menu.showModal();
  draw();
}

export function widget(line,w,blocks,remove) {
  const label = document.createElement("strong");
  label.textContent = w.name;
  const info = document.createElement("span");
  const button = document.createElement("button");
  button.textContent = "Remove";
  button.setAttribute("aria-label","Remove "+w.name);
  button.onclick = remove;
  line.className = "inlineWidget row";
  line.replaceChildren(label,info,button);
  summary(info,w,blocks);
}

export function summary(info,w,blocks) {
  if (w.id==="stats") {
    const words = blocks.reduce((n,b)=>n+(editable(b)?text(b).match(/\S+/g)?.length??0:0),0);
    info.textContent = words+" words · "+blocks.length+" blocks";
  } else {
    let done = 0, total = 0;
    function count(list) {
      for (const b of list) {
        if (b.version!==1) continue;
        if (b.kind==="core.callout") count(b.children);
        if (b.kind==="core.check") { total++; if (b.props.checked) done++; }
      }
    }
    count(blocks);
    info.textContent = total ? done+" of "+total+" complete" : "No checklist items on this page";
    if (total) {
      const meter = document.createElement("progress");
      meter.setAttribute("aria-label","Completed checklist items");
      meter.max = total;
      meter.value = done;
      info.append(meter);
    }
  }
}
