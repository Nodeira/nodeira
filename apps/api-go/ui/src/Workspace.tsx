import {Avatar} from "./Avatar"
import {Tasks} from "./Tasks"
import {createPortal} from 'react-dom'
import {useLayoutEffect,useRef,useState} from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import * as ToggleGroup from '@radix-ui/react-toggle-group'
import {
 IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand, IconLayoutSidebarRightCollapse,
 IconLayoutSidebarRightExpand, IconPlus, IconFolderPlus, IconPencilPlus, IconUpload,
 IconArrowBarLeft,IconArrowBarRight,IconXboxX, IconFilter, IconFiles, IconPhoto, IconFileTypePdf, IconPaperclip, IconPuzzle, IconSearch, IconMarkdown, IconX, IconChevronDown, IconHistory, IconCheck, IconLayoutBoard, IconFileText
} from '@tabler/icons-react'
import {ReminderButton} from './Integrations'
import {QuickNotes} from './QuickNotes'
import {Glyph,vaultIcons} from './icons'
import {Settings} from "./Dialogs"
import {settingsPage,rail,sessions,pages,navigation,vaultEditor,explorerOpen,inspectorOpen,type WorkspaceActions} from './state'

const destinations = [['Files','folderOpen'],['Pinned','pin'],['Tasks','tasks'],['Trash','trash']] as const

function AccountAvatar(){
 const name=sessions.useValue().find(device=>device.current)?.username
 const label=name?'Account settings · '+name:'Account settings'
 return <button id="account" hidden title={label} aria-label={label} aria-controls="sessions">
   <Avatar/>
 </button>
}

function Rail({actions}:{actions:WorkspaceActions}) {
 const plugins=rail.useValue()
 const {view}=navigation.useValue()
 return <nav onClickCapture={e=>{if(!(e.target as Element).closest("#account"))settingsPage.set("")}} id="views" aria-label="Workspace views">
   <div className="railDestinations">
   <button id="quickDestination" aria-label="Quick Notes" title="Quick Notes" aria-pressed={view==="Quick Notes"}
     onClick={()=>actions.navigate("Quick Notes")}><Glyph name="note"/>Quick</button>
   <ReminderButton/>
   {destinations.map(([label,icon])=><button key={label} aria-label={label} title={label} aria-pressed={view===label}
     onClick={()=>actions.navigate(label)}><Glyph name={icon}/>{label}</button>)}
   <div id="pluginRail">{plugins.map(({name,label,icon,run})=>
    <button key={name} title={name} aria-label={name} onClick={run}><Glyph name={icon}/><small>{label}</small></button>)}</div>
   </div>
   <AccountAvatar/>
 </nav>
}

function VaultForm(){
 const editing=vaultEditor.useValue()
 const {vaults}=navigation.useValue()
 const [filter,setFilter]=useState('')
 const [selected,setSelected]=useState(editing?.owner.icon??'folder')
 const dialog=useRef<HTMLDialogElement>(null)
 useLayoutEffect(()=>{
   const panel=dialog.current!
   panel.showModal()
   panel.querySelector<HTMLInputElement>('input[name="name"]')?.focus()
   return ()=>panel.close()
 },[])
 if (!editing) return null
 const {owner,history,save}=editing
 const choices=Object.keys(vaultIcons).filter(key=>key.includes(filter.trim().toLowerCase()))
 const nameId=history?'vaultName':'name'
 return <dialog id={history?'vaultPanel':'nameDialog'} ref={dialog} aria-labelledby="vaultHeading"
   onCancel={()=>vaultEditor.set(null)}
   onClick={event=>{if(event.target===event.currentTarget)vaultEditor.set(null)}}>
 <form id="custom" onSubmit={event=>{
   event.preventDefault()
   const input=event.currentTarget.elements.namedItem("name") as HTMLInputElement
   const name=input.value.trim()
   if(!name||vaults.some(v=>v.id!==owner.id&&v.name.toLowerCase()===name.toLowerCase())){
     input.setCustomValidity("Enter a unique vault name.")
     input.reportValidity()
     return
   }
   vaultEditor.set(null)
   save(name,selected)
 }}>
  <div className="vaultHeading">
   <span className="vaultBadge"><Glyph name={selected}/></span>
   <h2 id="vaultHeading">{history?"Edit vault":"New vault"}</h2>
   <button type="button" aria-label="Close" onClick={()=>vaultEditor.set(null)}><IconX/></button>
  </div>
  <label htmlFor={nameId}>Vault name</label>
  <input id={nameId} name="name" required maxLength={120} defaultValue={owner.name}
    onInput={event=>event.currentTarget.setCustomValidity('')} autoFocus onFocus={event=>event.currentTarget.select()}/>
  <label htmlFor="iconFilter">Vault icon</label>
  <input id="iconFilter" type="search" placeholder="Find an icon" value={filter} onChange={event=>setFilter(event.target.value)}/>
  <ToggleGroup.Root type="single" id="icons" aria-label="Vault icon" value={selected} onValueChange={next=>{if(next)setSelected(next)}}>
   {choices.map(key=><ToggleGroup.Item key={key} value={key} title={key} aria-label={key}><Glyph name={key}/></ToggleGroup.Item>)}
  </ToggleGroup.Root>
  {!choices.length&&<p role="status">No matching icons</p>}
  <div className="vaultFooter">
   {history&&<button type="button" id="vaultHistory" aria-label="Vault history" title="Vault history"
    onClick={()=>{vaultEditor.set(null);history()}}><IconHistory/>History</button>}
   <button className="secondary" type="button" id="cancelVault" onClick={()=>vaultEditor.set(null)}>Cancel</button>
   <button type="submit" className="primary"><IconCheck/>Save</button>
  </div>
 </form>
 </dialog>
}

function VaultSelector({actions}:{actions:WorkspaceActions}){
 const {vaults,active,conflict}=navigation.useValue()
 const selected=vaults.find(v=>v.id===active)
 const editing=vaultEditor.useValue()
 return <>
  <div className="row vaultRow">
   <button id="customize" title="Edit vault name and icon" aria-label="Edit vault name and icon"
     aria-haspopup="dialog" aria-expanded={!!editing} disabled={!selected||conflict} onClick={()=>editing?vaultEditor.set(null):actions.editVault()}>
     <Glyph name={selected?.icon??'folder'}/>
   </button>
   <Menu.Root modal={false}>
    <Menu.Trigger id="vault" disabled={!vaults.length} aria-label={selected?'Switch vault, '+selected.name:'No vaults'}>
     <span>{selected?.name??'No vaults'}</span><IconChevronDown aria-hidden/>
    </Menu.Trigger>
    <Menu.Portal>
     <Menu.Content className="vaultMenu" aria-label="Switch vault" align="start" alignOffset={-40}
       sideOffset={6} collisionPadding={8} loop>
      <Menu.Label>Vaults</Menu.Label>
      <Menu.RadioGroup value={active??''} onValueChange={id=>{if(id!==active)actions.activate(id)}}>
       {vaults.map(v=><Menu.RadioItem key={v.id} value={v.id} textValue={v.name} className="vaultOption">
        <span className="vaultBadge"><Glyph name={v.icon??'folder'}/></span>
        <span className="vaultLabel" title={v.name}>{v.name}</span>
        <small>{v.notes} {v.notes===1?'note':'notes'}</small>
        <Menu.ItemIndicator><IconCheck/></Menu.ItemIndicator>
       </Menu.RadioItem>)}
      </Menu.RadioGroup>
     </Menu.Content>
    </Menu.Portal>
   </Menu.Root>
   <button id="addVault" title="New vault" aria-label="New vault" onClick={actions.addVault}><IconPlus/></button>
  </div>
  {editing&&createPortal(<VaultForm key={editing.owner.id}/>,document.body)}
 </>
}

const fileTypes=[
 ['','All types',IconFiles],['Note','Notes',IconFileText],['Canvas','Canvases',IconLayoutBoard],
 ['Plugin','Plugin entries',IconPuzzle],['Image','Images',IconPhoto],['Pdf','PDFs',IconFileTypePdf],
 ['Markdown','Markdown',IconMarkdown],['Other','Other attachments',IconPaperclip]
] as const

function FileFilter({actions}:{actions:WorkspaceActions}){
 const {fileType='',active}=navigation.useValue()
 const label=fileTypes.find(([kind])=>kind===fileType)?.[1]
 return <Menu.Root modal={false}>
  <Menu.Trigger id="fileFilter" title={'Filter by type · '+label} aria-label="Filter by file type" disabled={!active} data-active={!!fileType}>
   <IconFilter/>{fileType&&<span>{label}</span>}
  </Menu.Trigger>
  <Menu.Portal>
   <Menu.Content className="vaultMenu fileTypeMenu" aria-label="File type" align="end" sideOffset={5} collisionPadding={8} loop>
    <Menu.Label>File type</Menu.Label>
    <Menu.RadioGroup value={fileType} onValueChange={actions.filterFiles}>
     {fileTypes.map(([kind,name,Icon])=><Menu.RadioItem key={kind} className="vaultOption" value={kind}>
      <Icon/>{name}<Menu.ItemIndicator><IconCheck/></Menu.ItemIndicator>
     </Menu.RadioItem>)}
    </Menu.RadioGroup>
   </Menu.Content>
  </Menu.Portal>
 </Menu.Root>
}

function Explorer({actions}:{actions:WorkspaceActions}){
 return <aside aria-label="Vault explorer" id="explorer">
  <VaultSelector actions={actions}/>
  <label className="searchBox"><IconSearch/><input id="search" aria-keyshortcuts="/" type="search" placeholder="Search notes" aria-label="Search notes" onInput={actions.search}/><kbd>/</kbd></label>
  <div className="row createRow">
    <button className="primary" id="new" onClick={actions.newPage}><IconPlus/>New note</button>
    <button id="newCanvas" aria-label="New canvas" title="New canvas" onClick={actions.newCanvas}><IconLayoutBoard/></button>
    <button id="quick" aria-label="Quick capture" title="Quick capture · Ctrl Alt N" onClick={actions.quick}><IconPencilPlus/></button>
  </div>
  <div className="row" id="filesBar"><button id="root" title="Use vault root">Files</button>
    <FileFilter actions={actions}/>
    <button id="attach" aria-label="Add files" title="Add files" onClick={actions.attach}><IconUpload/></button>
    <button id="newFolder" title="New folder" aria-label="New folder"><IconFolderPlus/></button>
  </div>
  <div id="notice" role="alert" hidden/>
  <nav aria-label="Pages" id="tree"/>
  <button id="markdown" onClick={actions.markdown}><IconMarkdown/>Local Markdown</button>
 </aside>
}

function Tabs(){
 const {tabs,selected,open,move,close}=pages.useValue()
 const dragging=useRef<string|null>(null)
 const [gap,markGap]=useState<number|null>(null)
 function finishDrag(){
  dragging.current=null
  markGap(null)
 }
 function insertionPoint(strip:HTMLElement,x:number){
  for(const [i,tab] of Array.from(strip.children).entries()){
   const rect=tab.getBoundingClientRect()
   if(x<rect.left+rect.width/2)return i
  }
  return strip.children.length
 }
 const [menu,setMenu]=useState<{id:string,x:number,y:number,trigger:HTMLButtonElement}|null>(null)
 const index=tabs.findIndex(tab=>tab.id===menu?.id)
 const choices=[
   ['one','Close',IconX,false],['right','Close to right',IconArrowBarRight,index===tabs.length-1],
   ['left','Close to left',IconArrowBarLeft,index===0],['all','Close all',IconXboxX,false]
 ] as const
 return <><nav id="tabs" aria-label="Open pages"
  onDragOver={event=>{
   if(!dragging.current)return
   event.preventDefault()
   event.dataTransfer.dropEffect='move'
   markGap(insertionPoint(event.currentTarget,event.clientX))
  }}
  onDragLeave={event=>{
   if(!event.currentTarget.contains(event.relatedTarget as Node|null))markGap(null)
  }}
  onDrop={event=>{
   const id=dragging.current
   if(!id)return
   event.preventDefault()
   finishDrag()
   move(id,insertionPoint(event.currentTarget,event.clientX))
  }}>
  {tabs.map(({id,label,canvas},i)=><div key={id} draggable
   data-drop={gap===i?'before':gap===tabs.length&&i===tabs.length-1?'after':undefined}
   onDragStart={event=>{
    dragging.current=id
    event.dataTransfer.effectAllowed='move'
    event.dataTransfer.setData('application/x-nodeira-tab',id)
   }}
   onDragEnd={finishDrag}
   onMouseDown={event=>{if(event.button===1)event.preventDefault()}}
   onAuxClick={event=>{
    if(event.button===1){event.preventDefault();close(id)}
   }}
   onContextMenu={event=>{
   if(event.shiftKey)return
   event.preventDefault()
   const trigger=event.currentTarget.querySelector('button')!
   const rect=trigger.getBoundingClientRect()
   setMenu({id,trigger,x:event.clientX||rect.left,y:event.clientY||rect.bottom})
  }}>
   <button aria-current={selected===id?'page':undefined} onClick={()=>open(id)} title={label}>{canvas?<IconLayoutBoard/>:<IconFileText/>}{label}</button>
   <button title={'Close '+label} aria-label={'Close '+label} onClick={()=>close(id)}><IconX size={15}/></button>
  </div>)}
 </nav>
 {menu&&index>=0&&<Menu.Root key={menu.id} modal={false} open onOpenChange={open=>{if(!open)setMenu(null)}}>
   <Menu.Trigger className="tabAnchor" aria-hidden tabIndex={-1} style={{left:menu.x,top:menu.y}}/>
   <Menu.Portal>
    <Menu.Content className="vaultMenu tabMenu" aria-label="Tab actions" align="start" collisionPadding={8} loop
     onCloseAutoFocus={event=>event.preventDefault()} onEscapeKeyDown={()=>menu.trigger.focus()}>
     <Menu.Label>Tab actions</Menu.Label>
     {choices.map(([scope,label,Icon,disabled])=><Menu.Item key={scope} className="vaultOption" disabled={disabled}
       onSelect={()=>{setMenu(null);close(menu.id,scope)}}><Icon/>{label}</Menu.Item>)}
    </Menu.Content>
   </Menu.Portal>
 </Menu.Root>}</>
}

export function Workspace({actions}:{actions:WorkspaceActions}){
 const left=explorerOpen.useValue()
 const right=inspectorOpen.useValue()
 const {active,view}=navigation.useValue()
 const collection=view==="Quick Notes"||view==="Tasks"
 const leftLabel=left?'Collapse explorer':'Show explorer'
 const rightLabel=right?'Collapse inspector':'Show inspector'
 return <div id="workspace" hidden className={left?'':'collapsed'}>
  <Rail actions={actions}/>
  <Settings/>
  <Explorer actions={actions}/>
  <div className="editorColumn">
    <div className="tabBar">
      <button className="panelToggle" id="toggle" aria-controls="explorer" aria-expanded={left} title={leftLabel}
       aria-label={leftLabel} onClick={actions.toggleExplorer}>
        {left?<IconLayoutSidebarLeftCollapse/>:<IconLayoutSidebarLeftExpand/>}
      </button>
      <Tabs/>
      <button id="toggleInspector" hidden={collection} className="panelToggle" aria-label={rightLabel} disabled={!active}
        title={rightLabel+' · Ctrl Alt L'} aria-expanded={right} aria-controls="inspector" onClick={actions.toggleInspector}>
        <span>Links</span>{right?<IconLayoutSidebarRightCollapse/>:<IconLayoutSidebarRightExpand/>}
      </button>
    </div>
    <QuickNotes key={active} actions={actions}/>
    <Tasks/>
    <main id="paper" hidden={collection}><div className="row" id="tools"/><section id="content"/></main>
  </div>
  <section id="inspector" aria-label="Page inspector" hidden/>
 </div>
}
