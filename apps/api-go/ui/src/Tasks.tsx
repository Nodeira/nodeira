import {useEffect,useRef,useState} from 'react'
import {IconBell,IconCalendar,IconChecklist,IconChevronRight,IconFlag,IconPlus,IconRepeat,IconSearch,IconTrash,IconX} from '@tabler/icons-react'
import {navigation,store} from './state'

type Schedule={date?:string,priority:string,remindAt?:string,frequency?:string,zone:string,anchor?:string}
type Draft={
 label:string,items?:string[],meta?:Schedule,source?:string,vault:string,standalone?:boolean,
 save:(meta:Schedule,title:string,vault:string)=>void,remove?:()=>void
}
type Task=Draft & {key:string,meta:Schedule,checked:boolean,open?:()=>void,toggle:()=>void}
export const taskList=store<{items:Task[],create:(vault:string)=>void}>({items:[],create:()=>{}})
const editing=store<Draft|null>(null)
export function editTask(draft:Draft){editing.set(draft)}
const priorities=['urgent','high','normal','low']
const repeat=['once','daily','weekdays','weekly','monthly','yearly']
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone
let localWorkspace=true
export function configureTasks(localOnly:boolean){localWorkspace=localOnly}
const local=(d:Date)=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)
const day=(d:Date)=>local(d).slice(0,10)
const dayLabel=(date:string)=>new Date(date+'T12:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})
const clock=(at:string)=>new Date(at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
const capital=(value:string)=>value.charAt(0).toUpperCase()+value.slice(1)
const close=()=>editing.set(null)

function Form({draft:d}:{draft:Draft}){
 const dialog=useRef<HTMLDialogElement>(null)
 const {vaults}=navigation.useValue()
 const [vault,setVault]=useState(d.vault)
 const [title,setTitle]=useState(d.label)
 const [date,setDate]=useState(d.meta?.date||'')
 const [priority,setPriority]=useState(d.meta?.priority||'normal')
 const [frequency,setFrequency]=useState(d.meta?.frequency||'once')
 const existing=d.meta?.remindAt?local(new Date(d.meta.remindAt)):''
 const [alarm,setAlarm]=useState(existing)
 const [error,message]=useState('')
 const heading=d.items?'Promote '+d.items.length+' items to tasks':d.meta?'Edit task':d.standalone?'New task':'Promote to task'
 useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close()},[])
 function apply(fn:()=>void){
  try{fn();close()}catch(e){message(e instanceof Error?e.message:'Unable to update this task.')}
 }
 return <dialog className="integration taskForm" ref={dialog} aria-label={heading} onCancel={close}>
  <div className="row dialogTitle"><IconChecklist/><h2>{heading}</h2><button aria-label="Close" onClick={close}><IconX/></button></div>
  <form onSubmit={e=>{
    e.preventDefault()
    apply(()=>{
      if(alarm&&local(new Date(alarm))!==alarm)throw Error('Choose a valid local reminder time.')
      const unchanged=alarm===existing&&d.meta
      const meta={...d.meta,date,priority,frequency,anchor:date===d.meta?.date?d.meta.anchor||date:date,
        zone:unchanged?d.meta!.zone:zone(),remindAt:unchanged?d.meta!.remindAt||'':alarm?new Date(alarm).toISOString():''}
      d.save(meta,title.trim(),vault)
    })
  }}>
   {d.items?<div className="taskSource"><p>Apply these settings to each item. Existing tasks keep their settings.</p>
    <ul className="taskBatch">{d.items.map((label,i)=><li key={i}>{label}</li>)}</ul></div>:d.standalone?<label>Task<input required autoFocus maxLength={240} placeholder="What needs doing?" value={title} onChange={e=>setTitle(e.target.value)}/></label>:
    <div className="taskSource"><strong>{d.label||'Untitled item'}</strong><p>{d.source} · Edit the text in the original note.</p></div>}
   {d.standalone&&!d.meta&&<label>Vault<select value={vault} onChange={e=>setVault(e.target.value)}>{vaults.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
   <div className="taskPair">
    <label>Due date<input type="date" max="9900-12-31" value={date} required={frequency!=='once'} onChange={e=>setDate(e.target.value)}/></label>
    <label>Priority<select value={priority} onChange={e=>setPriority(e.target.value)}>{priorities.map(p=><option key={p} value={p}>{capital(p)}</option>)}</select></label>
   </div>
   <label>Repeat<select value={frequency} onChange={e=>setFrequency(e.target.value)}>
    {repeat.map(p=><option key={p} value={p}>{p==='once'?'Never':capital(p)}</option>)}</select></label>
   {frequency!=='once'&&<p>Completing this task moves it to the next due date.</p>}
   <label>Reminder<input type="datetime-local" min="2000-01-01T00:00" max="9900-12-31T23:59" value={alarm} onChange={e=>setAlarm(e.target.value)}/></label>
   <p>{localWorkspace?'Local workspace · notifications are off.':'Shown in '+zone()+'. Delivery requires ntfy in Account → Notifications.'}</p>
   {error&&<p role="alert">{error}</p>}
   {d.remove&&<button type="button" className="removeTask" onClick={()=>{if(!d.standalone||confirm('Move this task to Trash?'))apply(d.remove!)}}>
    {d.standalone?<><IconTrash/>Move to Trash</>:'Return to checklist'}</button>}
   <div className="row dialogActions"><button type="button" onClick={close}>Cancel</button>
    <button className="primary" disabled={(d.standalone&&!vault)||(!title.trim()&&!d.meta&&!d.items)}>{d.items?'Promote all':'Save'}</button></div>
  </form>
 </dialog>
}

export function TaskDialog(){
 const draft=editing.useValue()
 return draft?<Form draft={draft}/>:null
}

export function Tasks(){
 const {view,active,vaults}=navigation.useValue()
 const {items,create}=taskList.useValue()
 const [query,search]=useState(''),[vault,filter]=useState(''),[completed,toggle]=useState(false),[by,groupBy]=useState('Due date')
 const [notice,setNotice]=useState('')
 const [today,setToday]=useState(()=>day(new Date()))
 useEffect(()=>{
  if(view!=='Tasks')return
  setToday(day(new Date()))
  const interval=setInterval(()=>setToday(day(new Date())),60000)
  return ()=>clearInterval(interval)
 },[view])
 if(view!=='Tasks')return null
 const names=new Map(vaults.map(v=>[v.id,v.name]))
 const matches=items.filter(t=>(!vault||t.vault===vault)&&[t.label,t.source,names.get(t.vault)].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
 const filtered=matches.filter(t=>t.checked===completed)
 const groups=new Map<string,{name:string,rows:Task[]}>()
 const dates=['Overdue','Today','Upcoming','No due date']
 for(const t of filtered){
  const {date,priority}=t.meta
  const bucket=!date?3:date<today?0:date===today?1:2
  const [key,name]=by==='Due date'?[String(bucket),dates[bucket]!]:
    by==='Priority'?[String(priorities.indexOf(priority)),capital(priority)]:
    by==='Vault'?[t.vault,names.get(t.vault)!]:
    [t.standalone?'standalone':t.key.split('/')[0]!,t.standalone?'Standalone tasks':t.source!]
  if(!groups.has(key))groups.set(key,{name,rows:[]})
  groups.get(key)!.rows.push(t)
 }
 const sorted=[...groups.entries()].sort(([a,x],[b,y])=>['Priority','Due date'].includes(by)?a.localeCompare(b):x.name.localeCompare(y.name))
 return <main id="tasksView">
  <div className="quickHeading"><h1>Tasks</h1><button className="primary" onClick={()=>create(vault||active!)}><IconPlus/>New task</button></div>
  <div className="taskFilters">
   <div role="group" aria-label="Task status">{[false,true].map(done=><button key={String(done)} aria-pressed={completed===done} onClick={()=>toggle(done)}>
    {done?'Completed':'Open'} <small>{matches.filter(t=>t.checked===done).length}</small></button>)}</div>
   <label className="searchBox"><IconSearch/><input id="taskSearch" type="search" placeholder="Search tasks" aria-label="Search tasks" value={query} onChange={e=>search(e.target.value)}/></label>
   <select aria-label="Filter tasks by vault" value={vault} onChange={e=>filter(e.target.value)}><option value="">All vaults</option>
    {vaults.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>
   <label>Group by<select aria-label="Group tasks by" value={by} onChange={e=>groupBy(e.target.value)}>{['Due date','Priority','Source note','Vault'].map(g=><option key={g}>{g}</option>)}</select></label>
  </div>
  {notice&&<p role="alert">{notice}</p>}
  {!filtered.length&&<div className="quickEmpty"><IconChecklist/><strong>{query?'No matching tasks':completed?'No completed tasks':'No open tasks'}</strong>
   {!completed&&!query&&<p>Create a task or use the flag beside a checklist item to promote it.</p>}</div>}
  {sorted.map(([key,group])=><section key={key}>
   <h2>{group.name} <small>{group.rows.length}</small></h2>
   {group.rows.sort((a,b)=>(a.meta.date||'z').localeCompare(b.meta.date||'z')||priorities.indexOf(a.meta.priority)-priorities.indexOf(b.meta.priority)||a.label.localeCompare(b.label)).map(t=>
    <div key={t.key} className="taskLine" data-key={t.key} data-priority={t.meta.priority}>
     <input type="checkbox" checked={t.checked} aria-label={(completed?'Reopen ':'Complete ')+t.label} onChange={()=>{
       try{t.toggle();setNotice('')}catch(e){setNotice(String(e))}
     }}/>
     <div className="taskText"><button className="taskName" onClick={()=>editTask(t)}>{t.label||'Untitled task'}</button>
      <div>{names.get(t.vault)}{t.open&&<> / <button className="taskOrigin" onClick={t.open}>{t.source}</button></>}</div>
     </div>
     <button className="taskDetails" aria-label={'Edit '+t.label} onClick={()=>editTask(t)}>
      {t.meta.remindAt&&<span><IconBell/>{clock(t.meta.remindAt)}</span>}
      {t.meta.frequency&&t.meta.frequency!=='once'&&<IconRepeat/>}
      {t.meta.date&&<span className={!completed&&t.meta.date<today?'late':''}><IconCalendar/>{dayLabel(t.meta.date)}</span>}
      <span className="taskPriority"><IconFlag/>{capital(t.meta.priority)}</span><IconChevronRight/>
     </button>
    </div>)}
  </section>)}
 </main>
}
