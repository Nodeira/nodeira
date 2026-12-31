import {glyph,mountCanvas} from "./ui.js";
import {webLink} from "./clipboard.js";

function node(tag,cls,text) {
  const n=document.createElement(tag);
  if (cls) n.className=cls;
  if (text) n.textContent=text;
  return n;
}
function tool(label,icon,run) {
  const b=node("button");
  b.type="button";
  b.title=label;
  b.setAttribute("aria-label",label);
  b.append(glyph(icon));
  b.onmousedown=e=>e.preventDefault();
  b.onclick=run;
  return b;
}
const groups=[
  [["paragraph","Paragraph"],["h1","Heading 1"],["h2","Heading 2"],["h3","Heading 3"]],
  [["bold","Bold"],["italic","Italic"],["strike","Strikethrough"],["inline","Inline code"],["link","Link"],["highlight","Highlight"],["color","Text color"],["clear","Clear formatting"]],
  [["bullet","Bullet list"],["ordered","Numbered list"],["task","Checklist"],["outdent","Outdent"],["indent","Indent"]],
  [["quote","Blockquote"],["codeBlock","Code block"],["callout","Callout"],["divider","Divider"],["toggle","Collapsible section"]],
  [["table","Insert table"],["pdf","Embed PDF"],["canvas","Insert canvas"],["more","Block commands"]],
  [["undo","Undo"],["redo","Redo"]]
];

export function formatBars(root,run,standalone,compact=false) {
  const bar=node("div","formatBar"), floating=node("div","formatBar floating");
  bar.setAttribute("role","group");
  bar.setAttribute("aria-label",standalone?"Canvas tools":"Note formatting");
  floating.hidden=true;
  const simple=compact?[
    [groups[0][0],...groups[2].slice(0,3)],
    groups[1].slice(0,3),groups.at(-1)
  ]:null;
  const controls=compact?[[bar,simple]]:standalone?[[bar,[groups.at(-1)]]]:[[bar,groups],[floating,[groups[1]]]];
  for (const [target,sections] of controls) {
    for (const group of sections) {
      const g=node("div","formatGroup");
      for (const [icon,label] of group) {
        const b=tool(label,icon,()=>run(icon));
        b.dataset.action=icon;
        g.append(b);
      }
      target.append(g);
    }
  }
  const language=node("select");
  language.setAttribute("aria-label","Code language");
  const languages=["plaintext","bash","c","cpp","csharp","css","go","html","java","javascript","json","kotlin","markdown","python","rust","sql","typescript","yaml"];
  for(const lang of languages) language.add(new Option(lang,lang));
  language.onchange=()=>run("language",language.value);
  language.hidden=true;
  if(!standalone&&!compact) bar.querySelector('[data-action="codeBlock"]').after(language);
  if(compact)root.firstElementChild.after(bar);
  else if(!standalone) root.before(bar);
  if(!standalone&&!compact) root.append(floating);
  const hide=()=>{floating.hidden=true;};
  const paper=root.closest("#paper");
  paper?.addEventListener("scroll",hide);
  function update(b,range,undo,redo,offset) {
    const active=new Set();
    if (b) {
      const style={"core.heading":"h"+b.props.level,"core.check":"task","core.code":"codeBlock",
        "core.paragraph":b.props.decoration||"paragraph","core.bullet":b.props.number?"ordered":"bullet"};
      active.add(style[b.kind]);
      for (const run of b.content) {
        offset-=(run.text||"").length;
        if(offset>0) continue;
        if(run.link) active.add("link");
        for(const mark of run.marks||[]) {
          if(["mint","blue","rose","amber"].includes(mark)) active.add("color");
          else active.add(mark==="code"?"inline":mark==="highlight-yellow"?"highlight":mark);
        }
        break;
      }
    }
    for(const target of [bar,floating]) for(const btn of target.querySelectorAll("button[data-action]")) {
      const key=btn.dataset.action;
      if(!["undo","redo","indent","outdent","clear","more","divider","toggle","table","canvas","pdf"].includes(key))
        btn.setAttribute("aria-pressed",String(active.has(key)));
    }
    bar.querySelector('[data-action="undo"]').disabled=!undo;
    bar.querySelector('[data-action="redo"]').disabled=!redo;
    language.hidden=b?.kind!=="core.code";
    if(!language.hidden) {
      const name=b.props.language||"plaintext";
      if (![...language.options].some(o=>o.value===name)) language.add(new Option(name,name));
      language.value=name;
    }
    hide();
    if(compact||!range||range.collapsed||!range.toString().trim()) return;
    const rect=range.getBoundingClientRect();
    floating.hidden=false;
    floating.style.left=Math.max(6,Math.min(innerWidth-floating.offsetWidth-6,rect.left))+"px";
    floating.style.top=(rect.top>floating.offsetHeight+8?rect.top-floating.offsetHeight-6:rect.bottom+6)+"px";
  }
  return {update,hide,history:standalone?bar:undefined,dispose(){bar.remove();floating.remove();paper?.removeEventListener("scroll",hide);}};
}

export function promptFormat(action,initial,pdfs,apply) {
  const dialog=node("dialog","formatDialog");
  const form=node("form");
  const label=node("label",null,{link:"Web address",color:"Text color",pdf:"Embed PDF",canvas:"Insert canvas"}[action]);
  const input=node(action==="link"?"input":"select");
  const error=node("div");
  error.setAttribute("role","alert");
  label.append(input);
  form.append(label);
  if(action==="link") {
    input.value=initial||"";
    input.placeholder="https://";
    if(webLink(initial)) {
      const open=node("a",null,"Open link");
      open.href=webLink(initial);
      open.target="_blank";
      open.rel="noopener noreferrer";
      form.append(open);
    }
    form.append(node("p",null,"Leave blank to remove the link."));
  } else if(action==="color") {
    for(const color of ["Mint","Amber","Rose","Blue"]) input.add(new Option(color,color.toLowerCase()));
  } else {
    if(action==="canvas") {
      input.add(new Option("New canvas in this note",""));
      for(const c of pdfs.canvases()) input.add(new Option(c.name,c.pageId+"/"+c.block.id));
    } else for(const pdf of pdfs.list()) input.add(new Option(pdf.name,pdf.id));
    if(!input.length) input.add(new Option("Choose a PDF below",""));
  }
  const upload=node("input");
  if(action==="pdf") {
    upload.type="file";
    upload.accept=".pdf";
    upload.setAttribute("aria-label","Upload PDF");
    form.append(upload);
  }
  const actions=node("div","row");
  const ok=node("button","primary","Apply");
  const cancel=node("button","secondary","Cancel");
  cancel.type="button";
  cancel.onclick=()=>dialog.close();
  actions.append(cancel,ok);
  form.append(error,actions);
  form.onsubmit=async event=>{
    event.preventDefault();
    ok.disabled=true;
    try {
      let value=input.value.trim();
      if(action==="link" && value) {
        value=webLink(value);
        if(!value) throw Error("Enter a valid HTTP or HTTPS address.");
      }
      if(action==="pdf" && upload.files.length) value=await pdfs.add(upload.files[0]);
      if(action==="pdf" && !value) throw Error("Choose a PDF first.");
      if(!dialog.open) return;
      dialog.close();
      apply(value);
    } catch(e) {error.textContent=e.message;ok.disabled=false;}
  };
  dialog.onclose=()=>dialog.remove();
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}

export function figure(kind,pageId) {
  if(kind==="canvas" && pageId) {
    const [source,canvasId]=pageId.split("/");
    return {id:crypto.randomUUID(),kind:"nodeira.canvas-ref",version:1,props:{pageId:source,canvasId},content:[],children:[]};
  }
  const props={
    table:{rows:Array.from({length:3},()=>["","",""])},
    canvas:{cards:[]},pdf:{pageId},toggle:{summary:"Details",body:""},divider:{}
  }[kind];
  return {id:crypto.randomUUID(),kind:"nodeira."+kind,version:1,props,content:[],children:[]};
}

export function renderFigure(line,b,pdfs,change,remove,history) {
  if(b.version!==1 || b.content.length || b.children.length) return;
  const p=b.props, kind=b.kind.slice(8);
  if(b.kind==="nodeira.canvas-ref"){
    const c=pdfs.canvases().find(c=>c.pageId===p.pageId && c.block.id===p.canvasId);
    const view=node("div");
    view.inert=true;
    line.className="richFigure";
    const caption=c?node("button",null,"Open "+c.name):node("span",null,"Canvas unavailable");
    if(c)caption.onclick=()=>pdfs.open(c.pageId);
    line.replaceChildren(caption,tool("Remove canvas reference","trash",remove),view);
    if(c)return renderFigure(view,c.block,pdfs,()=>{},()=>{});
    return;
  }
  if(!b.kind.startsWith("nodeira.")||!["table","divider","canvas","toggle","pdf"].includes(kind))return;
  line.replaceChildren();
  line.className="richFigure "+kind;
  line.removeAttribute("title");
  const tools=node("div","figureTools");
  const del=tool("Remove "+kind,"trash",remove);
  if(kind==="divider") line.append(node("hr"));
  if(kind==="toggle") {
    const details=node("details");
    details.open=true;
    const summary=node("summary");
    const title=node("input"), body=node("textarea");
    title.setAttribute("aria-label","Section title");
    body.setAttribute("aria-label","Section body");
    title.value=p.summary??"";
    body.value=p.body??"";
    body.placeholder="Write inside this section…";
    for(const [key,input] of [["summary",title],["body",body]]) input.oninput=()=>change({[key]:input.value},input);
    summary.append(title);
    details.append(summary,body);
    line.append(details);
  }
  if(kind==="table") {
    const rows=structuredClone(p.rows);
    if(!Array.isArray(rows)||!rows.length||!rows[0]?.length||!rows.every(r=>Array.isArray(r)&&r.length===rows[0].length&&r.every(v=>typeof v==="string"))) {
      line.textContent="Unsupported table";return;
    }
    const scroll=node("div","tableScroll"), table=node("table");
    table.style.minWidth=rows[0].length*110+"px";
    let row=0,col=0;
    for(const [i,r] of rows.entries()) {
      const tr=node("tr");
      for(const [j,value] of r.entries()) {
        const cell=node(i?"td":"th"), input=node("textarea");
        input.rows=1;
        input.value=value;
        input.placeholder=i?"":"Heading";
        input.setAttribute("aria-label","Row "+(i+1)+" column "+(j+1));
        input.onfocus=()=>{row=i;col=j;};
        input.oninput=()=>{
          const next=rows.map(r=>r.slice());
          next[i][j]=input.value;
          if(change({rows:next},input))rows[i][j]=input.value;
        };
        cell.append(input);
        tr.append(cell);
      }
      table.append(tr);
    }
    scroll.append(table);
    line.append(scroll);
    for(const [name,axis,add] of [["Add row below",0,true],["Delete row",0,false],["Add column right",1,true],["Delete column",1,false]]) {
      const btn=node("button",null,name);
      btn.disabled=!add && (axis?rows[0]:rows).length===1;
      btn.onclick=()=>{
        const next=rows.map(r=>r.slice());
        if(axis) for(const r of next) r.splice(col+Number(add),add?0:1,...(add?[""]:[]));
        else next.splice(row+Number(add),add?0:1,...(add?[Array(rows[0].length).fill("")]:[]));
        change({rows:next});
      };
      tools.append(btn);
    }
  }
  let release;
  if(kind==="canvas") {
    const host=node("div","boardHost");
    line.append(host);
    if(history)line.classList.add("standalone");
    const cards=Array.isArray(p.cards)?p.cards:[];
    const connections=Array.isArray(p.connections)?p.connections:[];
    if(!cards.every(c=>c&&typeof c.id==="string"&&typeof c.label==="string"&&Number.isFinite(c.x)&&Number.isFinite(c.y)) ||
       !connections.every(w=>w&&typeof w.source==="string"&&typeof w.target==="string")) {
      host.textContent="Unsupported canvas";
      return;
    }
    release=mountCanvas(host,{board:{cards,connections},assets:{...pdfs,safe:webLink},readonly:line.inert,
      history,save:patch=>change(patch,{})});
  }
  if(kind==="pdf") {
    const pdf=pdfs.list().find(pdf=>pdf.id===p.pageId);
    const caption=node("strong",null,pdf?.name??"PDF unavailable");
    line.append(caption);
    if(pdf) {
      tools.append(tool("Open PDF","file",()=>pdfs.open(pdf.id)));
      const frame=node("iframe");
      frame.title=pdf.name;
      line.append(frame);
      let url;
      release=()=>{if(url) URL.revokeObjectURL(url);};
      pdfs.bytes(pdf.id).then(async blob=>{
        if((await blob.slice(0,5).text())!=="%PDF-")throw Error();
        if(frame.isConnected)frame.src=url=URL.createObjectURL(blob.slice(0,blob.size,"application/pdf"));
      }).catch(()=>{frame.remove();caption.textContent+=" · Preview unavailable";});
    }
  }
  if(!history){tools.append(del);line.append(tools);}
  return release;
}
