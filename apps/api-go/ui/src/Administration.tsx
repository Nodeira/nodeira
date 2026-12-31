import {useEffect,useState,useRef} from 'react'
import {IconDatabase,IconDownload,IconShield,IconUserPlus,IconUsers,IconServer,IconKey,IconSettings} from '@tabler/icons-react'
import {authorized} from './Integrations'

type Policy={origin:string,mcp:boolean,nativeLogin:boolean}
type User={username:string,admin:boolean,owner:boolean,current:boolean}
type Overview={demo?:boolean,users:User[],owner:boolean,policy:Policy,bytes:number,schema:number,version:string,desktop:string,android:string,oidc:boolean,tokenStorage:boolean}
type Action='backup'|'settings'|'create'|'reset'|'promote'|'demote'
const labels={backup:'Download database backup',settings:'Save server settings',create:'Create user',reset:'Reset password',promote:'Grant administrator access',demote:'Remove administrator access'}

export function Administration(){
 const [data,update]=useState<Overview>(),[settings,edit]=useState<Policy>()
 const [pending,setPending]=useState<{action:Action,user?:User}>()
 const [busy,setBusy]=useState(false),[feedback,message]=useState('')
 const confirm=useRef<HTMLFormElement>(null)
 async function load(){
  const res=await authorized('admin')
  if(!res.ok)throw Error('Unable to load server settings. Check your access and connection.')
  const info:Overview=await res.json()
  update(info);edit(info.policy)
 }
 useEffect(()=>{load().catch(e=>message(e.message))},[])
 useEffect(()=>{if(pending)confirm.current?.querySelector('input')?.focus()},[pending])
 function start(action:Action,user?:User){message('');setPending({action,user})}
 async function submit(form:HTMLFormElement){
  if(!pending||busy)return
  const {action,user}=pending
  const body={...Object.fromEntries(new FormData(form)),action,username:user?.username||new FormData(form).get('username')||'',policy:action==='settings'?settings:undefined}
  setBusy(true);message('')
  try{
   const res=await authorized(action==='backup'?'backup':'admin',body)
   if(data?.demo&&action==='backup'&&res.status===501){
    message('Confirmation accepted. No database is attached to this preview.')
    setPending(undefined)
    return
   }
   if(!res.ok)throw Error(res.status===429?'Too many attempts or another backup is running. Try again later.':res.status===403?'Check your current password and administrator access.':res.status===409?'That username or role is unavailable. Refresh and try again.':res.status===400?'Check the username, password length or HTTPS server address.':'Request failed. Check the server and try again.')
   if(action==='backup'){
    if(res.headers.get('Content-Type')!=='application/x-tar')throw Error('Invalid archive response.')
    const archive=await res.blob()
    if(!archive.size||archive.size!==Number(res.headers.get('Content-Length')))throw Error('Incomplete backup. Please retry.')
    const link=document.createElement('a')
    link.href=URL.createObjectURL(archive)
    link.download='nodeira-backup.tar'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    message('Backup download started. Store the archive privately.')
   }else{
    await load()
    message('Changes saved.')
   }
   setPending(undefined)
  }catch(e){message(e instanceof Error?e.message:'Request failed.')}
  finally{setBusy(false);form.querySelectorAll<HTMLInputElement>('input[type=password]').forEach(input=>{input.value=''})}
 }
 const action=pending?.action
 const confirmation=(section:'users'|'backup'|'settings')=>pending&&action&&(action==='backup'||action==='settings'?action:'users')===section&&
  <form ref={confirm} key={action+pending.user?.username} className="confirmAdmin" onSubmit={e=>{e.preventDefault();submit(e.currentTarget)}}>
   <h3>{labels[action]} {pending.user&&' · '+pending.user.username}</h3>
   {action==='create'&&<label>Username<input name="username" autoCapitalize="none" maxLength={128} required/></label>}
   {(action==='create'||action==='reset')&&<label>New user password<input type="password" name="newPassword" required minLength={15} autoComplete="new-password" placeholder="At least 15 characters"/></label>}
   {pending.user&&<p>This signs the user out on all devices and revokes connected apps.</p>}
   {action==='promote'&&<p>Administrators can download every account’s data.</p>}
   <label>Your current password<input name="password" required type="password" autoComplete="current-password"/></label>
   <div className="row dialogActions"><button type="button" disabled={busy} onClick={()=>{setPending(undefined);message('')}}>Cancel</button>
   <button className="primary" disabled={busy}>{busy?'Working…':labels[action]}</button></div>
  </form>
 return <>
  <h2><IconShield/> Administration</h2>
  {data?.demo&&<p>Local preview · Sample data resets on refresh. Use <strong>demo</strong> for password confirmation. Never enter real credentials.</p>}
  <p role="status" className="adminFeedback">{feedback||(!data?'Loading server details…':'')}</p>
  {data&&settings&&<>
   <section><h3><IconServer/> Server health</h3>
   <dl className="healthGrid">{Object.entries({'Go service':'Online · '+data.version,'PostgreSQL':'Connected · schema '+data.schema,'Database size':(data.bytes/1048576).toFixed(1)+' MiB','Desktop release':data.desktop||'Unannounced','Android build':data.android||'Unannounced','Sign-in':data.oidc?'Password and SSO':'Password'}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
   <section><h3><IconUsers/> Users</h3>
   {data.users.map(u=><div className="adminUser" key={u.username}>
    <strong>{u.username}{u.current?' (you)':''}</strong><span>{u.owner?'Owner':u.admin?'Administrator':'Member'}</span>
    {!u.owner&&(data.owner||!u.admin)&&<div className="row">
     <button disabled={busy} onClick={()=>start('reset',u)}><IconKey/>Reset password</button>
     {data.owner&&<button disabled={busy} onClick={()=>start(u.admin?'demote':'promote',u)}>{u.admin?'Make member':'Make admin'}</button>}
    </div>}
   </div>)}
   <button disabled={busy} onClick={()=>start('create')}><IconUserPlus/>Add user</button>
   {!data.owner&&<p>Only the owner can change roles and server settings.</p>}
   {confirmation('users')}</section>
   <section><h3><IconSettings/> Server settings</h3>
    <fieldset disabled={!data.owner||busy}>
     <label>ntfy server<input type="url" placeholder="https://ntfy.example.org" value={settings.origin} onChange={e=>edit({...settings,origin:e.target.value})}/></label>
     <p>Leave blank to disable delivery. Changing the host requires users to configure their topics again. Token storage is {data.tokenStorage?'enabled':'unavailable'}.</p>
     <label><input type="checkbox" checked={settings.mcp} onChange={e=>edit({...settings,mcp:e.target.checked})}/> Allow MCP access through OAuth</label>
     <label><input type="checkbox" checked={settings.nativeLogin} onChange={e=>edit({...settings,nativeLogin:e.target.checked})}/> Allow new password sign-ins on desktop and Android</label>
     {data.owner&&action!=='settings'&&<div className="row dialogActions"><button onClick={()=>edit(data.policy)}>Cancel</button><button className="primary" onClick={()=>start('settings')}>Save changes</button></div>}
    </fieldset>
    {confirmation('settings')}
   </section>
   <section><h3><IconDatabase/> Database backup</h3>
    <p>Contains all accounts, notes, attachments, history and credential verifiers. The archive is unencrypted.</p>
    {action!=='backup'&&<button disabled={busy} onClick={()=>start('backup')}><IconDownload/>Download database backup</button>}
    {confirmation('backup')}
   </section>
  </>}
 </>
}
