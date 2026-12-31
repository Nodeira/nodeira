import {TaskDialog} from "./Tasks"
export {configureAvatar,localAvatar} from './Avatar'
export {taskList,editTask} from "./Tasks"
import {Integrations} from './Integrations'
export {showReminders,configureIntegrations,updateReminderBadge} from './Integrations'
export {palette} from './Palette'
import {createRoot} from 'react-dom/client'
import {flushSync} from 'react-dom'
import {IconCommand,IconArchive} from '@tabler/icons-react'
import {IconTemplates} from './icons'
import {Welcome,Dialogs} from './Dialogs'
import {Workspace} from './Workspace'
import type {WorkspaceActions} from './state'
import tokens from '../../../../packages/design-spec/tokens.json'
export {glyph} from './icons'
export {quickNotes,pages,rail,sessions,settingsPage,navigation,vaultEditor,inspectorOpen,explorerOpen} from './state'

function TopBar({actions}:{actions:WorkspaceActions}){
 return <>
  <header>
   <div className="brand"><img width="31" height="31" alt="" src="/logo.svg"/><strong>Nodeira</strong></div>
   <button id="commands" aria-keyshortcuts="Control+k Meta+k" hidden onClick={actions.commands}><IconCommand/>Commands<kbd>Ctrl K</kbd></button>
   <span id="status" role="status"/>
   <button id="portable" hidden onClick={actions.portable}><IconArchive/>Vault copy</button>
  </header>
  <div id="update" className="row" hidden><span role="status">Update ready. Refresh this tab after your edits are saved.</span><button type="button">Later</button></div>
 </>
}

export function mount(actions:WorkspaceActions) {
 const style=document.documentElement.style
 for(const [key,color] of Object.entries(tokens.color)) style.setProperty('--'+key,color)
 for(const [key,px] of Object.entries(tokens.size)) style.setProperty('--'+key,px+'px')
 const root=createRoot(document.getElementById('nodeira')!)
 flushSync(()=>root.render(<>
  <IconTemplates/>
  <TopBar actions={actions}/>
  <Welcome actions={actions}/>
  <Workspace actions={actions}/>
  <Dialogs/>
  <Integrations/>
  <TaskDialog/>
 </>))
}
export {mountCanvas} from './Canvas'
