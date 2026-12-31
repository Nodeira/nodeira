import {useSyncExternalStore} from 'react'
import {flushSync} from 'react-dom'

// The editor owns document transactions. These stores expose only navigation
// and presentation state, keeping text input out of the React render loop.
export function store<T>(initial:T) {
  let value = initial
  const listeners = new Set<()=>void>()
  const subscribe = (notify:()=>void) => {
    listeners.add(notify)
    return ()=>{listeners.delete(notify)}
  }
  return {
    useValue:()=>useSyncExternalStore(subscribe,()=>value),
    set(next:T) {
      value=next
      flushSync(()=>listeners.forEach(notify=>notify()))
    }
  }
}

export type Action = ()=>void
export type WorkspaceActions = {
  commands:Action, editVault:Action, portable:Action, addVault:Action, newPage:Action, newCanvas:Action,
  quick:Action, markdown:Action, attach:Action, toggleExplorer:Action,
  toggleInspector:Action, navigate:(view:string)=>void, activate:(id:string)=>void,
  filterFiles:(kind:string)=>void, search:Action, openLocal:Action, standalone:Action
}
export type Vault = {id:string,name:string,icon:string}
export type Plugin = {name:string,label:string,icon:string,run:Action}
export const rail = store<Plugin[]>([])
export const navigation = store<{vaults:(Vault & {notes:number})[],active?:string,fileType?:string,view:string,conflict:boolean}>({vaults:[],view:'Files',conflict:false})
export const pages = store<{tabs:{id:string,label:string,canvas:boolean}[],selected?:string,open:(id:string)=>void,move:(id:string,gap:number)=>void,close:(id:string,scope?:"one"|"right"|"left"|"all")=>void}>({tabs:[],open:()=>{},move:()=>{},close:()=>{}})
export const vaultEditor = store<{owner:Vault,save:(name:string,icon:string)=>void,history?:Action}|null>(null)
export const explorerOpen = store(true)
export const inspectorOpen = store(false)
export const sessions = store<{id:string,name:string,username?:string,admin?:boolean,seen?:string,current:boolean,revoke:Action}[]>([])

export type QuickItem = {
  id:string, title:string, body:string, search:string, url:string, pinned:boolean, conflict:boolean,
  document:object, edit:(root:HTMLElement)=>()=>void, open:Action, pin:Action, trash:Action
}
export const quickNotes=store<{visible:boolean,items:QuickItem[]}>({visible:false,items:[]})

export const settingsPage=store('')
