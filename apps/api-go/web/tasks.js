import {taskList,editTask,glyph} from "./ui.js";
import {block,text,editable,pageBytes,pageLimit} from "./block-model.js";
import {treeModel} from "./explorer.js";

export const standaloneTask=entry=>entry?.editor.properties.pageType==="task"&&
  entry.editor.blocks.length===1&&entry.editor.blocks[0].kind==="core.check"&&!!entry.editor.blocks[0].props.nodeiraTask;

const stale="The source changed. Reopen the task and try again.";
function checkSize(page){
  if(pageBytes(page)>pageLimit)throw Error("Shorten this page to save task details.");
}
function changeMeta(b,meta){
  const props={...b.props};
  if(meta)props.nodeiraTask=meta;
  else delete props.nodeiraTask;
  return {...b,props};
}

// The flag has no text nodes, keeping editor selection offsets in the runs.
export function flagItem(line,b,page,apply){
  const flag=document.createElement("button");
  flag.type="button";
  flag.contentEditable="false";
  flag.className="checkFlag";
  const meta=b.props.nodeiraTask;
  flag.setAttribute("aria-label",meta?"Edit task":"Promote to task");
  flag.title=meta?["Edit task",meta.priority,meta.date].filter(Boolean).join(" · "):"Promote to task";
  flag.setAttribute("aria-pressed",String(!!meta));
  flag.append(glyph("flag"));
  flag.onmousedown=e=>e.preventDefault();
  flag.onclick=()=>editTask({meta,label:text(b),source:page.title||"Checklist",vault:"",
    save:next=>apply(changeMeta(b,next)),remove:meta?()=>apply(changeMeta(b,null)):undefined});
  line.append(flag);
}

// A non-check block ends a list. Existing tasks and empty rows stay untouched.
export function checklistGroups(blocks){
  const groups=new Map();
  let start,items;
  blocks.forEach((b,i)=>{
    if(b.kind!=="core.check"||!editable(b)){items=null;return;}
    if(!items){start=i;items=[];}
    if(!b.props.nodeiraTask&&text(b).trim())items.push(i);
    if(items.length===2)groups.set(start,items);
  });
  return groups;
}

export function groupButton(line,items,promote){
  let button=line.querySelector(".promoteGroup");
  if(!items){button?.remove();return;}
  if(!button){
    button=document.createElement("button");
    button.type="button";
    button.contentEditable="false";
    button.className="promoteGroup";
    button.onmousedown=e=>e.preventDefault();
    line.append(button);
  }
  // Generated text keeps the editor's selection and clipboard offsets intact.
  button.dataset.label="Promote all ("+items.length+")";
  button.title="Promote "+items.length+" checklist items to tasks";
  button.setAttribute("aria-label",button.title);
  button.onclick=()=>promote(items);
}

export function promoteItems(blocks,items,meta){
  const next=blocks.slice();
  for(const i of items)next[i]=changeMeta(blocks[i],{...meta});
  return next;
}

const dateString=d=>d.toISOString().slice(0,10);
function wallTime(d,zone){
  const fmt=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  return new Date(fmt.format(d).replace(" ","T")+"Z");
}

// Calendar arithmetic uses UTC day numbers. Convert only the alert clock to
// its saved zone, keeping 9am reminders at 9am across daylight-saving changes.
export function checkedItem(b,checked,now=new Date()){
  const meta=b.props.nodeiraTask;
  if(!checked||!meta?.date||!meta.frequency||meta.frequency==="once")
    return {...b,props:{...b.props,checked}};
  const today=dateString(wallTime(now,meta.zone));
  const next=new Date(today>meta.date?today:meta.date);
  const anchor=new Date(meta.anchor||meta.date);
  if(meta.frequency==="weekly"){
    next.setUTCDate(next.getUTCDate()+((anchor.getUTCDay()-next.getUTCDay()+7)%7||7));
  }else if(meta.frequency==="monthly"||meta.frequency==="yearly"){
    const base=+next;
    const yearly=meta.frequency==="yearly";
    for(let i=0;i<2;i++){
      const year=new Date(base).getUTCFullYear()+(yearly?i:0);
      const month=yearly?anchor.getUTCMonth():new Date(base).getUTCMonth()+i;
      const last=new Date(Date.UTC(year,month+1,0)).getUTCDate();
      next.setTime(Date.UTC(year,month,Math.min(last,anchor.getUTCDate())));
      if(+next>base)break;
    }
  }else{
    do{next.setUTCDate(next.getUTCDate()+1);}
    while(meta.frequency==="weekdays"&&[0,6].includes(next.getUTCDay()));
  }
  const updated={...meta,date:dateString(next)};
  if(meta.remindAt){
    const original=new Date(meta.remindAt);
    const shift=+next-Date.parse(meta.date);
    const target=+wallTime(original,meta.zone)+shift;
    let at=+original+shift;
    at+=target-wallTime(new Date(at),meta.zone);
    updated.remindAt=new Date(at).toISOString();
  }
  return changeMeta({...b,props:{...b.props,checked:false}},updated);
}

export function publishTasks(book,rows,title,refresh,open){
  const folders=new Map(rows.filter(r=>!r.data.entry).map(r=>[r.id,treeModel(r.data.folders)]));
  const items=[];
  for(const row of rows){
    const {vault,entry}=row.data;
    if(!entry||entry.file||entry.trashed||row.conflict||!folders.has(vault)||folders.get(vault).hidden(entry.folder))continue;
    const page=entry.editor,standalone=standaloneTask(entry);
    page.blocks.forEach((b,index)=>{
      const meta=b.props.nodeiraTask;
      if(b.kind!=="core.check"||b.version!==1||!meta||typeof meta!=="object")return;
      function write(next,trash=false){
        if(book.rows.get(row.id)!==row||row.conflict||page.blocks[index]!==b||entry.trashed)throw Error(stale);
        const blocks=page.blocks.slice();
        blocks[index]=next;
        checkSize({...page,blocks});
        page.blocks=blocks;
        if(trash)entry.trashed=true;
        book.edit(row.data);
        refresh(new Set([row.id]));
      }
      items.push({key:row.id+"/"+b.id,label:text(b),checked:b.props.checked,meta,vault,standalone,
        source:standalone?undefined:title(page),
        open:standalone?undefined:()=>open(row,b.id),
        toggle:()=>write(checkedItem(b,!b.props.checked)),
        save:(next,label)=>write(changeMeta(standalone?{...b,content:block(label).content}:b,next)),
        remove:()=>standalone?write(b,true):write(changeMeta(b,null))});
    });
  }
  taskList.set({items,create:vault=>editTask({label:"",vault,standalone:true,
    save(meta,label,owner){
      if(!book.rows.has(owner))throw Error(stale);
      const item={...block(label),kind:"core.check",props:{checked:false,nodeiraTask:meta}};
      const editor={id:crypto.randomUUID(),title:"",schemaVersion:1,properties:{pageType:"task"},blocks:[item]};
      book.edit({vault:owner,entry:{folder:null,file:null,editor}});
      refresh(new Set([editor.id]));
    }
  })});
}
