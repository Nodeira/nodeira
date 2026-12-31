import {AvatarSettings} from "./Avatar"
import {Apps,Notifications} from './Integrations'
import {Administration} from './Administration'
import {useEffect} from 'react'
import {settingsPage} from './state'
import {IconBell,IconBrandOpenai,IconUser,IconShield,IconArrowLeft,IconDownload} from '@tabler/icons-react'
import {Palette} from './Palette'
import {sessions,type WorkspaceActions} from './state'
import {IconDeviceLaptop,IconDeviceMobile,IconWorld} from '@tabler/icons-react'

function Devices(){
 return <div id="devices">{sessions.useValue().map(device=>
  <div key={device.id} className="row">
   {device.name==="Android"?<IconDeviceMobile/>:device.name==="Desktop"?<IconDeviceLaptop/>:<IconWorld/>}
   <span>{device.name}{device.current?" · This browser":device.seen?" · "+new Date(device.seen).toLocaleString():" · Not used"}</span>
   {!device.current&&<button onClick={device.revoke}>Revoke</button>}
  </div>)}</div>
}
export function Welcome({actions}:{actions:WorkspaceActions}){
 return (<main id="welcome">
<section id="login">
<img width="52" height="52" alt="" src="/logo.svg"/>
<h1 id="loginHeading">Open your vaults</h1>
<form id="accountLogin" hidden>
<p id="accountIntro">Sign in to sync your notes. This browser keeps a local copy for offline edits.</p>
<label id="setupTokenRow" hidden>Setup token<input id="setupToken" type="password" disabled autoComplete="off" maxLength={256}/></label>
<label>Username<input id="username" autoComplete="username" required maxLength={128} autoCapitalize="none"/></label>
<label>Password<input id="password" type="password" autoComplete="current-password" required maxLength={1024}/></label>
<label id="confirmPasswordRow" hidden>Confirm password<input id="confirmPassword" type="password" disabled autoComplete="new-password" maxLength={1024}/></label>
<label className="row"><input type="checkbox" id="remember"/>Stay signed in on this device</label>
<button className="primary">Sign in</button>
<a id="sso" href="/v3/auth/oidc" hidden>Sign in with SSO</a>
</form>
<form id="deviceLogin">
<label className="primary" htmlFor="device">Choose device file<input id="device" type="file" accept="application/json,.json"/></label>
<details><summary>Use a device token</summary>
<label htmlFor="token">Device token</label>
<input type="password" required minLength={32} id="token" autoComplete="off"/>
<button className="primary">Connect</button></details>
</form>
<details><summary>Offline vault recovery</summary>
<p>Restore a portable vault or reopen a local copy. This workspace stays in this browser profile and never syncs. Anyone with access to the profile can open it.</p>
<button type="button" id="local" onClick={actions.openLocal}>Open local workspace</button></details>
<button type="button" id="standalone" onClick={actions.standalone}>Open local Markdown</button>
<p id="availability">Preparing offline access…</p>
<p id="problem" role="alert"></p>
</section>
</main>
)
}
export function Settings(){
 const section=settingsPage.useValue()
 const current=sessions.useValue().find(d=>d.current)
 const profile=()=>settingsPage.set('profile')
 useEffect(()=>{
  if(!section)return
  const close=(e:KeyboardEvent)=>{
   if(e.key==='Escape'&&!document.querySelector('dialog[open]')){
    e.preventDefault()
    settingsPage.set(section==='profile'?'':'profile')
   }
  }
  window.addEventListener('keydown',close)
  return ()=>window.removeEventListener('keydown',close)
 },[section])
 return <section id="sessions" hidden={!section} aria-label="Settings">
  <nav aria-label="Settings sections">
   <button className="backToNotes" aria-label="Back to notes" onClick={()=>settingsPage.set('')}><IconArrowLeft/>Back to notes</button>
   <h2>Settings</h2>
   <button aria-pressed={section==='profile'} onClick={profile}><IconUser/>Account</button>
   <button id="notificationSettings" aria-pressed={section==='notifications'} onClick={()=>settingsPage.set('notifications')}><IconBell/>Notifications</button>
   <button aria-pressed={section==='apps'} onClick={()=>settingsPage.set('apps')}><IconBrandOpenai/><span>Connected apps</span></button>
   {current?.admin&&<button aria-pressed={section==='admin'} onClick={()=>settingsPage.set('admin')}><IconShield/>Administration</button>}
  </nav>
  <div className="settingsContent">
   <div hidden={section!=='profile'}>
    <h2>Account settings</h2>
    <p id="signedInAs"></p>
    <AvatarSettings/>
    <div className="row sessionActions">
     <button id="switchAccount" type="button">Switch account</button>
     <button id="lock" hidden>Lock</button>
    </div>
    <section id="localSettings" hidden>
     <p>Notes and reminders stay in this browser. Sign in on a Nodeira server for sync, ntfy notifications and MCP access.</p>
     <button id="localCopy">Vault backup and recovery</button>
    </section>
    <div id="serverSettings">
     <section><h3>Sessions</h3><Devices/></section>
     <section><h3>Export everything</h3>
      <p>Download your synced vaults, pages, plugin data, attachments and history in a private ZIP. Sync pending edits first.</p>
      <button id="exportAccount" type="button"><IconDownload/>Export everything</button>
     </section>
    </div>
    <p id="accountMessage" role="status"></p>
   </div>
   {section==='admin'&&current?.admin&&<Administration/>}
   {section==='notifications'&&<Notifications inline back={profile}/>}
   {section==='apps'&&<Apps inline/>}
  </div>
 </section>
}
export function Dialogs(){
 return <>
<dialog id="direct" aria-labelledby="mdHeading">
<div className="row"><h2 id="mdHeading">Local Markdown</h2><button id="mdClose">Back to vaults</button></div>
<p>Open a .md or .markdown file up to 4 MiB. Drafts stay in this browser profile. Only importing a page adds text to your vault.</p>
<div className="row"><button className="primary" id="mdOpen">Open original</button><button id="mdBrowse">Open a copy</button>
<input type="file" accept=".md,.markdown" id="mdFile" hidden/></div>
<p id="mdNotice" role="alert"></p>
<section id="mdDocument" className="file" hidden>
<div className="row"><strong id="mdName"></strong><small id="mdFormat"></small></div>
<div className="row"><button id="mdToggle">Preview</button><button id="mdSave">Save original</button>
<button id="mdCopy">Download copy</button><button id="mdCheck">Check original</button>
<button id="mdImport">Import as page</button><button id="mdDiscard">Discard draft</button></div>
<p id="mdStatus" role="status"></p>
<div id="mdReview" hidden><span id="mdSummary"></span><button id="mdConfirm" className="primary" aria-describedby="mdSummary">Create page</button></div>
<div id="mdBuffers">
<textarea id="mdText" aria-describedby="mdName mdFormat" aria-label="Local Markdown editor" spellCheck={false}></textarea>
<article id="mdPreview" aria-label="Markdown preview" hidden></article>
<section id="mdCompare" hidden><div className="row"><strong role="alert">Original changed on disk</strong><button id="mdReload">Reload from disk</button></div><pre id="mdDisk"></pre></section>
</div></section>
</dialog>
<dialog id="snapshot" aria-labelledby="snapshotHeading">
<h2 id="snapshotHeading">Portable vault</h2>
<div id="pack">
<p></p>
<button className="primary" id="exportVault">Download vault</button>
</div>
<p id="restoreHint">To restore, lock this workspace and choose Offline vault recovery. Restores stay separate from synced vaults.</p>
<div id="unpack">
<p>Open a browser vault archive or the folder exported from desktop. A restore adds a separate vault here and never replaces an existing copy.</p>
<div className="row"><button id="readTar">Choose archive</button><button id="readFolder">Choose folder</button></div>
<input id="tar" type="file" accept=".tar" hidden/>
<input id="directory" type="file" {...{webkitdirectory:""}} multiple hidden/>
</div>
<p role="status"></p>
<footer className="row">
<button id="closeSnapshot">Close</button>
<button className="primary" id="restoreVault" hidden>Restore locally</button>
</footer>
</dialog>
<dialog id="importFiles" aria-label="Add files">
<form>
<label htmlFor="uploads">Add files</label>
<p>Keep a managed copy in this vault. Files can be up to 64 MiB. Markdown documents can be up to 4 MiB.</p>
<input id="uploads" type="file" multiple required/>
<label htmlFor="fileFolder">Destination</label>
<select id="fileFolder"></select>
<p role="alert"></p>
<div className="row dialogActions"><button className="secondary" type="button" id="cancelFiles">Cancel</button><button type="submit" className="primary">Import</button></div>
<hr/>
<strong>Import a folder as notes</strong>
<div className="row"><button type="button" data-kind="Markdown">Markdown</button><button type="button" data-kind="Google Keep">Google Keep</button></div>
</form>
</dialog>
<Palette/>
<dialog id="capture" aria-label="Quick capture">
<form>
<label htmlFor="thought">Quick capture</label>
<p id="destination"></p>
<textarea id="thought" placeholder="Write a note…" required></textarea>
<div className="row dialogActions"><button className="secondary" type="button" id="cancelCapture">Cancel</button><button className="primary">Save note</button></div>
</form>
</dialog>
<dialog id="moveDialog" aria-label="Move to">
<form method="dialog"><label htmlFor="target">Move to</label><select id="target"></select>
<div className="row dialogActions"><button className="secondary" value="cancel">Cancel</button><button value="ok" className="primary">Move</button></div></form>
</dialog>
</>
}
