import {useEffect,useState,useRef,type ReactNode} from 'react'
import {IconBell,IconCheck,IconClockPlus,IconPencil,IconPlus,IconTrash,IconX,IconBrandOpenai} from '@tabler/icons-react'
import {taskList,editTask,configureTasks} from './Tasks'
import {navigation,store} from './state'

type Reminder={id:string,vault:string,page:string,label:string,due:string,zone:string,frequency:string,version:number,completed:boolean,delivered?:string,attempts:number}
type Settings={origin:string,topic:string,enabled:boolean,priority:number,title:boolean,preview:boolean,hasToken:boolean,token?:string,clear?:boolean}
type Connection={id:string,client:string,vaults:string[],write:boolean,created:string,last?:string,recent?:{tool:string,at:string}[]}
type Panel='list'|'settings'|'apps'|'consent'
type Access={demo?:(path:string,body?:unknown)=>Promise<Response>,loadTasks:()=>void,token:string|null,preview:boolean,open:(id:string)=>void,title:(id:string)=>string|undefined,active:()=>string}
let access:Access
const panel=store<{mode:Panel,page?:string,query?:string}|null>(null)
const alerts=store<Reminder[]>([])
let currentRows:Reminder[]=[]
function publish(rows:Reminder[]){
 currentRows=rows
 alerts.set(rows)
 updateReminderBadge()
}
export function updateReminderBadge(){
 const button=document.querySelector<HTMLButtonElement>('#tools [data-reminders]')
 if(!button)return
 const items=currentRows.filter(r=>!r.completed&&r.page===button.dataset.reminders)
 const first=items[0]
 button.classList.toggle('scheduled',!!first)
 button.querySelector('span')?.remove()
 button.title=first?dateLabel(first.due):'Remind me'
 if(first){
  const badge=document.createElement('span')
  badge.textContent=button.title+(items.length>1?' +'+(items.length-1):'')
  button.append(badge)
 }
}
const initialHash=globalThis.location?.hash??''
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone
const dateLabel=(value:string)=>new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
const localTime=(d:Date)=>new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)
const later=(minutes:number)=>new Date(Date.now()+minutes*60000).toISOString()
function previewItems():Reminder[]{return JSON.parse(localStorage.getItem('nodeira-preview-reminders')||'[]')}
export function authorized(path:string,body?:unknown){
 if(access.demo)return access.demo(path,body)
 if(!access.token?.startsWith('web_'))throw Error('Sign in to manage the server.')
 return fetch('/v3/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+access.token,'Content-Type':'application/json'},
  body:body?JSON.stringify(body):undefined,redirect:'error',cache:'no-store'})
}
async function request<T>(path:string,body?:unknown):Promise<T>{
 if(access.demo&&path==='notifications')return (await access.demo(path,body)).json()
 if(!access.token)throw Error('Sign in to the Go server to use this feature.')
 const res=await fetch('/v3/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+access.token,'Content-Type':'application/json'},
  body:body?JSON.stringify(body):undefined,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)})
 if(!res.ok)throw Error(res.status===409?'Changed on another device. Reopen and try again.':res.status===502?'Delivery failed. Check the ntfy topic and token.':
  res.status===400?'Check the fields and make sure the note and vault have synced.':'Server unavailable. Check your connection and sign-in.')
 return await res.json()
}
let generation=0
async function reload(){
 const current=++generation
 const rows=await (access.preview?previewItems():request<Reminder[]>('reminders'))
 if(current===generation)publish(rows)
 return rows
}
async function change(action:string,item:Reminder){
 ++generation
 let rows:Reminder[]
 if(access.preview){
  rows=previewItems().filter(r=>r.id!==item.id)
  if(action!=='remove')rows.push({...item,id:item.id||crypto.randomUUID(),version:item.version+1,completed:action==='complete'})
  localStorage.setItem('nodeira-preview-reminders',JSON.stringify(rows))
 }else rows=await request<Reminder[]>('reminders',{action,reminder:item})
 ++generation
 publish(rows)
}
export function configureIntegrations(options:Access){
 access=options
 configureTasks(options.preview||!options.token)
 if(options.token||options.preview){
  const refresh=()=>{if(!document.hidden)reload().catch(()=>{})}
  refresh()
  window.addEventListener('focus',refresh)
  setInterval(refresh,60000)
 }
 if(initialHash.startsWith('#oauth?')&&options.token?.startsWith('web_'))panel.set({mode:'consent',query:initialHash.slice(7)})
 else if(initialHash==='#/reminders')showReminders()
}
export function showReminders(page?:string){access.loadTasks();panel.set({mode:'list',page})}
export function ReminderButton({id}:{id?:string}){
 const rows=alerts.useValue().filter(r=>!r.completed&&(!id||id===r.page))
 const title=id?'Remind me':'Reminders'
 return <button type="button" id={id?undefined:'reminderDestination'} aria-label={title} title={id&&rows[0]?dateLabel(rows[0].due):title}
   onClick={()=>showReminders(id)}><IconBell/>{!id&&'Alerts'}{rows.length>0&&<small>{rows.length>99?'99+':rows.length}</small>}</button>
}
function Modal({heading,children,wide=false,close,inline}:{inline?:boolean,heading:string,children:ReactNode,wide?:boolean,close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const d=ref.current;if(!d)return;d.showModal();return ()=>d.close()},[inline])
 if(inline)return <div className="integration inlineSettings"><h2>{heading}</h2>{children}</div>
 return <dialog ref={ref} className={'integration'+(wide?' wide':'')} aria-label={heading} onCancel={e=>{e.preventDefault();close()}}>
  <div className="row dialogTitle">{heading.startsWith('Connect ')||heading==='Connected apps'?<IconBrandOpenai/>:<IconBell/>}<h2>{heading}</h2><button aria-label="Close" onClick={close}><IconX/></button></div>
  {children}
 </dialog>
}
function Toggle({label,value,update}:{label:string,value:boolean,update:(v:boolean)=>void}){
 return <label className="row"><input type="checkbox" checked={value} onChange={e=>update(e.target.checked)}/>{label}</label>
}
const close=()=>panel.set(null)
function useTask(){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false)
 async function run(task:()=>Promise<void>){
  setError('');setBusy(true)
  try{await task()}catch(e){setError(e instanceof Error?e.message:'Unable to connect.')}finally{setBusy(false)}
 }
 return {run,busy,message:error&&<p role="alert">{error}</p>}
}
function Editor({item,back,done}:{item:Reminder,back:()=>void,done:()=>void}){
 const [r,set]=useState(item),{run,busy,message}=useTask()
 const [due,setDue]=useState(localTime(new Date(item.due)))
 const {vaults}=navigation.useValue()
 function tomorrow(days:number){const d=new Date();d.setDate(d.getDate()+days);d.setHours(9,0,0,0);setDue(localTime(d))}
 return <Modal heading={r.id?'Edit reminder':'New reminder'} close={back}>
  {access.preview&&<p>Design preview · reminders stay in this browser. Notifications are off.</p>}
  <form onSubmit={e=>{e.preventDefault();run(async()=>{
   const d=new Date(due)
   if(!Number.isFinite(+d)||localTime(d)!==due)throw Error('Choose a valid local time.')
   await change('save',{...r,zone:zone(),due:d.toISOString()});done()
  })}}>
   {r.page?<p>Linked to {access.title(r.page)}</p>:<label>Vault<select disabled={!!r.id} value={r.vault} onChange={e=>set({...r,vault:e.target.value})}>
    {vaults.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
   <label>Reminder<input required autoFocus maxLength={128} value={r.label} onChange={e=>set({...r,label:e.target.value})}/></label>
   <div className="row presets"><button type="button" onClick={()=>setDue(localTime(new Date(later(60))))}>In an hour</button>
    <button type="button" onClick={()=>tomorrow(1)}>Tomorrow</button><button type="button" onClick={()=>tomorrow(7)}>In a week</button></div>
   <label>Date and time<input required type="datetime-local" value={due} onChange={e=>setDue(e.target.value)}/></label>
   <p>{zone()}{r.zone!==zone()?' · Saving changes the schedule to this time zone.':''}</p>
   <label>Repeat<select value={r.frequency} onChange={e=>set({...r,frequency:e.target.value})}>
    {['once','daily','weekdays','weekly','monthly','yearly'].map(s=><option key={s} value={s}>{s==='once'?'Never':s[0]!.toUpperCase()+s.slice(1)}</option>)}</select></label>
   {message}
   <div className="row dialogActions"><button disabled={busy} type="button" onClick={back}>Cancel</button><button disabled={busy||!r.vault||!r.label.trim()} className="primary">Save</button></div>
  </form>
 </Modal>
}

function Reminders({page}:{page?:string}){
 const {vaults}=navigation.useValue()
 const [vault,filter]=useState(''),[completed,toggle]=useState(false),[edit,setEdit]=useState<Reminder>()
 const [ready,setReady]=useState(false),[settings,setSettings]=useState(false),[enabled,setEnabled]=useState(false)
 const {run,busy,message}=useTask()
 const items=alerts.useValue().filter(r=>(!page||r.page===page)&&(!vault||vault===r.vault)&&r.completed===completed)
  .sort((a,b)=>Date.parse(a.due)-Date.parse(b.due))
 const taskAlerts=taskList.useValue().items.filter(t=>t.meta.remindAt&&t.checked===completed&&
   (!page||t.key.startsWith(page+'/'))&&(!vault||vault===t.vault)).sort((a,b)=>Date.parse(a.meta.remindAt!)-Date.parse(b.meta.remindAt!))
 const fresh=():Reminder=>({id:'',vault:vault||access.active(),page:page||'',label:page?(access.title(page)||'').slice(0,128):'',due:later(60),frequency:'once',zone:zone(),version:0,completed:false,attempts:0})
 useEffect(()=>{run(async()=>{
  const rows=await reload()
  if(page&&!taskAlerts.length&&!rows.some(r=>r.page===page&&!r.completed))setEdit(fresh())
  setReady(true)
  if(access.token)setEnabled((await request<{settings:Settings}>('notifications')).settings.enabled)
 })},[page])
 if(settings)return <Notifications back={()=>{setSettings(false);run(async()=>setEnabled((await request<{settings:Settings}>('notifications')).settings.enabled))}}/>
 if(edit)return <Editor item={edit} back={()=>{if(page&&!edit.id&&!items.length)close();else setEdit(undefined)}} done={()=>{setEdit(undefined);toggle(false)}}/>
 const date=new Date(),end=new Date(date);end.setHours(24,0,0,0)
 const groups=completed?['Completed']:['Overdue','Today','Upcoming']
 return <Modal heading={page?'Note reminders':'Reminders'} close={close} wide>
  {page&&<p>{access.title(page)}</p>}
  {access.preview?<p>Design preview · saved in this browser only. Notifications are off.</p>:
    access.token&&<div className="row notifyState"><span>{enabled?'ntfy enabled':'Notifications off'}</span><button onClick={()=>setSettings(true)}>Notification settings</button></div>}
  <div className="row filters">
   <button aria-pressed={!completed} onClick={()=>toggle(false)}>Upcoming</button>
   <button aria-pressed={completed} onClick={()=>toggle(true)}>Completed</button>
   {!page&&<select aria-label="Filter vault" value={vault} onChange={e=>filter(e.target.value)}><option value="">All vaults</option>
    {vaults.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>}
   <button className="primary" disabled={!ready||busy||!vaults.length} onClick={()=>setEdit(fresh())}><IconPlus/>New reminder</button>
  </div>
  {message}
  {ready&&!items.length&&!taskAlerts.length&&<p className="nothing">No {completed?'completed':'upcoming'} reminders.</p>}
  {taskAlerts.length>0&&<section><h3>Task reminders</h3>{taskAlerts.map(t=>
   <div key={t.key} className="reminderLine">
    <div><strong>{t.label}</strong><p>{dateLabel(t.meta.remindAt!)} · {vaults.find(v=>v.id===t.vault)?.name}</p></div>
    <div className="row">
     {!completed&&<button title="Snooze task 15 minutes" onClick={()=>run(async()=>{
       t.save({...t.meta,remindAt:later(15)},t.label,t.vault)
       access.loadTasks()
     })}><IconClockPlus/></button>}
     <button onClick={()=>{close();editTask(t)}}>Edit task</button>
    </div>
   </div>)}</section>}
  {groups.map(group=>{
   const rows=items.filter(r=>completed||group===(new Date(r.due)<date?'Overdue':new Date(r.due)<end?'Today':'Upcoming'))
   return rows.length>0&&<section key={group}><h3>{group}</h3>{rows.map(r=>{
    const missing=r.page&&!access.title(r.page)
    const apply=(action:string)=>run(async()=>change(action,action==='snooze'?{...r,due:later(15)}:r))
    return <div key={r.id} className="reminderLine">
     <div>{r.page&&!missing?<button className="noteLink" onClick={()=>{close();access.open(r.page)}}>{r.label}</button>:<strong>{r.label}</strong>}
      <p>{dateLabel(r.due)} · {vaults.find(v=>v.id===r.vault)?.name}{r.frequency!=='once'&&' · '+r.frequency}
       {missing?' · Note unavailable':r.delivered?' · Sent':r.attempts>0?' · Retrying delivery':''}</p></div>
     <div className="row">
     {!completed&&!missing&&<>
      <button disabled={busy} title="Done" onClick={()=>apply('complete')}><IconCheck/></button>
      <button disabled={busy} title="Snooze 15 minutes" onClick={()=>apply('snooze')}><IconClockPlus/></button>
     </>}
     {!missing&&<button title="Edit reminder" onClick={()=>setEdit(r)}><IconPencil/></button>}
     <button disabled={busy} title="Remove reminder" onClick={()=>{if(confirm('Remove this reminder?'))apply('remove')}}><IconTrash/></button>
     </div>
    </div>
   })}</section>
  })}
 </Modal>
}

export function Notifications({back,inline}:{inline?:boolean,back:()=>void}){
 const [n,set]=useState<Settings>(),[support,setSupport]=useState(false),[sent,setSent]=useState(false)
 const {run,busy,message}=useTask()
 useEffect(()=>{run(async()=>{const data=await request<{settings:Settings,tokenSupported:boolean}>('notifications');set(data.settings);setSupport(data.tokenSupported)})},[])
 return <Modal inline={inline} heading="Notifications" close={back}>
  {n&&!n.origin&&<p>The server administrator needs to configure an ntfy server before delivery can be enabled.</p>}
  {n?.origin&&<form onSubmit={e=>{e.preventDefault();run(async()=>{await request('notifications',n);back()})}}>
   <p>Publish reminders to {n.origin}. Use a private topic.</p>
   <Toggle label="Enable ntfy" value={n.enabled} update={enabled=>set({...n,enabled})}/>
   <label>Topic<input required pattern="[A-Za-z0-9_\-]+" maxLength={64} value={n.topic} onChange={e=>set({...n,topic:e.target.value})}/></label>
   {access.preview?<p>Design preview · no notifications will be sent.</p>:support?<label>Access token<input type="password" autoComplete="new-password" placeholder={n.hasToken?'Saved · leave blank to keep':'Optional'} value={n.token||''} onChange={e=>set({...n,token:e.target.value})}/></label>:<p>Set NODEIRA_NTFY_KEY on the server to store a token.</p>}
   {n.hasToken&&<Toggle label="Clear saved token" value={!!n.clear} update={clear=>set({...n,clear})}/>}
   <label>Priority<select value={n.priority} onChange={e=>set({...n,priority:Number(e.target.value)})}>{['Minimum','Low','Normal','High','Urgent'].map((v,i)=><option key={v} value={i+1}>{v}</option>)}</select></label>
   <Toggle label="Include reminder title" value={n.title} update={title=>set({...n,title})}/>
   <Toggle label="Include note preview" value={n.preview} update={preview=>set({...n,preview})}/>
   <button type="button" disabled={access.preview||busy||!n.topic} onClick={()=>run(async()=>{setSent(false);await request('notifications',{...n,test:true});setSent(true)})}>Send test notification</button>
   {sent&&<p>Test sent.</p>}
   <div className="row dialogActions"><button type="button" onClick={back}>Cancel</button><button className="primary" disabled={busy}>Save</button></div>
  </form>}
  {message}
 </Modal>
}

function MCPSetup({online}:{online:boolean}){
 const [copied,status]=useState('')
 const url=online?location.origin+'/mcp':'https://YOUR_NODEIRA_HOST/mcp'
 const command='codex mcp add nodeira --url '+url+' --oauth-client-id nodeira-codex'
 async function copy(text:string,label:string){
  try{await navigator.clipboard.writeText(text);status(label+' copied')}
  catch{status('Select and copy the text manually.')}
 }
 return <section className="mcpSetup">
  <p>MCP access starts when you approve a connection. Each app gets only the vaults you choose. Editing is optional.</p>
  {!online&&<p className="setupHint">Setup example only. Open Account settings on your signed-in Nodeira server to get its address.</p>}
  <h3>Connect Codex</h3>
  <p>Run this in a terminal on the computer where you use Codex.</p>
  <code>{command}</code>
  {online&&<button onClick={()=>copy(command,'Command')}>Copy command</button>}
  <p>If the browser doesn’t open, run <strong>codex mcp login nodeira</strong>. Sign in, choose vaults and approve. Start a new Codex chat and ask it to list your Nodeira vaults.</p>
  <details><summary>Connect ChatGPT</summary>
    <p>Use this MCP endpoint and OAuth in ChatGPT’s connector setup, then approve the requested access in Nodeira.</p>
    <code>{url}</code>
    {online&&<button onClick={()=>copy(url,'Address')}>Copy address</button>}
  </details>
  <span role="status">{copied}</span>
 </section>
}

export function Apps({query,inline}:{query?:string,inline?:boolean}){
 const {vaults}=navigation.useValue()
 const [ids,set]=useState<string[]>([]),[write,edit]=useState(false),[apps,update]=useState<Connection[]>([])
 const {run,busy,message}=useTask()
 const [account,identify]=useState('')
 const online=!!access.token?.startsWith('web_')
 const codex=new URLSearchParams(query).get('client_id')==='nodeira-codex'
 const client=codex?'Codex':'ChatGPT'
 useEffect(()=>{run(async()=>{
  if(!online)return
  if(!query)update(await request('connectors'))
  else{
   const sessions=await request<{username:string,current:boolean}[]>('auth/sessions',{})
   identify(sessions.find(s=>s.current)?.username||'')
  }
 })},[query])
 function respond(action:string){run(async()=>{
  const result=await request<{redirect:string}>('connectors',{action,query,vaults:ids,write})
  location.assign(result.redirect)
 })}
 return <Modal inline={inline} heading={query?'Connect '+client:'Connected apps'} close={close}>
  {query?<><strong>{account&&'Signed in as '+account}</strong><p>{client} can read notes, tasks, files, journal entries and reminders in the vaults you select. Only approve a connection you started in {client}. {codex&&'The browser will return to a local app on this computer.'}</p>
   <section>{vaults.map(v=><Toggle key={v.id} label={v.name} value={ids.includes(v.id)} update={on=>set(on?[...ids,v.id]:ids.filter(id=>id!==v.id))}/>)}</section>
   <Toggle label="Allow creating and editing notes, tasks, plugin entries and reminders" value={write} update={edit}/>
   <div className="row dialogActions"><button disabled={busy} onClick={()=>respond('deny')}>Deny</button><button disabled={busy||!ids.length||!account} className="primary" onClick={()=>respond('approve')}>Allow access</button></div></>:
   <>{online&&<h3>Active MCP connections</h3>}
    {online&&!apps.length&&!busy&&!message&&<p>No active connections.</p>}
    {apps.map(app=><section key={app.id}><h3 className="row"><IconBrandOpenai/>{app.client==='nodeira-codex'?'Codex':'ChatGPT'}</h3>
     <p>{app.write?'Read and edit':'Read only'} · {app.vaults.map(id=>vaults.find(v=>v.id===id)?.name||id).join(', ')}</p>
     <p>Connected {dateLabel(app.created)}</p>
     {app.recent&&<details><summary>Recent access</summary>{app.recent.map((event,i)=><p key={i}>{event.tool} · {dateLabel(event.at)}</p>)}</details>}
     <div className="row dialogActions"><button disabled={busy} onClick={()=>run(async()=>{await request('connectors',{action:'revoke',id:app.id});update(apps.filter(x=>x.id!==app.id))})}>Revoke access</button></div>
    </section>)}<MCPSetup online={online}/></>}
  {message}
 </Modal>
}

export function Integrations(){
 const p=panel.useValue()
 if(!p)return null
 if(p.mode==='settings')return <Notifications back={close}/>
 if(p.mode==='list')return <Reminders page={p.page}/>
 return <Apps query={p.query}/>
}
