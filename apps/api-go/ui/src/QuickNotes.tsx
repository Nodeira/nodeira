import {ReminderButton} from './Integrations'
import {useLayoutEffect,useRef,useState} from 'react'
import {IconExternalLink,IconCheck,IconLayoutGrid,IconTable,IconPin,IconPinnedOff,IconPlus,IconSearch,IconNotes,IconTrash} from '@tabler/icons-react'
import {quickNotes,type QuickItem,type WorkspaceActions} from './state'

function InlineEditor({item,done}:{item:QuickItem,done:()=>void}){
  const root=useRef<HTMLDivElement>(null)
  // Acknowledged edits keep the page identity. Remount only when sync replaces it.
  useLayoutEffect(()=>item.edit(root.current!),[item.document])
  return <article className="quickItem expanded" onKeyDown={event=>{
    if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();done()}
  }}>
    <div className="quickEditor" ref={root}/>
    <div className="quickFooter">
      <button onClick={()=>{done();item.open()}}><IconExternalLink/>Open full note</button>
      <button className="primary" onClick={done}><IconCheck/>Done</button>
    </div>
  </article>
}

function Card({item,expand}:{item:QuickItem,expand:()=>void}){
  const pin=(item.pinned?'Unpin ':'Pin ')+item.title
  return <article className="quickItem">
    <a href={item.url} onClick={event=>{
      if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.button!==0)return
      event.preventDefault()
      expand()
    }}>
      <strong>{item.title}</strong>
      <span>{item.body}</span>
    </a>
    <div className="quickActions">
      <ReminderButton id={item.id}/>
      <button aria-label={pin} title={pin} disabled={item.conflict} aria-pressed={item.pinned} onClick={item.pin}>
        {item.pinned?<IconPinnedOff/>:<IconPin/>}
      </button>
      <button title="Move to Trash" aria-label={'Move '+item.title+' to Trash'} disabled={item.conflict} onClick={item.trash}><IconTrash/></button>
    </div>
  </article>
}

export function QuickNotes({actions}:{actions:WorkspaceActions}){
  const {items,visible}=quickNotes.useValue()
  const [query,setQuery]=useState('')
  const [table,setTable]=useState(false)
  const [expanded,setExpanded]=useState<string>()
  function expand(item:QuickItem){
    if(item.conflict)item.open()
    else setExpanded(item.id)
  }
  if(!visible)return null
  const terms=query.toLowerCase().trim().split(/\s+/)
  const filtered=items.filter(item=>expanded===item.id||terms.every(term=>item.search.includes(term)))
  return <main id="quickNotes" className={table?'quickTable':'quickGrid'}>
    <div className="quickHeading">
      <h1>Quick Notes</h1>
      <button className="primary" onClick={actions.quick}><IconPlus/>New quick note</button>
    </div>
    <div className="quickFilters">
      <label className="searchBox"><IconSearch/>
        <input type="search" id="quickSearch" value={query} onChange={e=>{setExpanded(undefined);setQuery(e.target.value)}}
          aria-label="Search quick notes" placeholder="Search quick notes" onKeyDown={e=>{
            if(e.key==='Enter'&&!e.nativeEvent.isComposing&&filtered[0])expand(filtered[0])
            if(e.key==='Escape')setQuery('')
          }}/>
      </label>
      <div role="group" aria-label="Quick note layout">
        <button title="Grid view" aria-label="Grid view" aria-pressed={!table} onClick={()=>setTable(false)}><IconLayoutGrid/></button>
        <button title="Table view" aria-label="Table view" aria-pressed={table} onClick={()=>setTable(true)}><IconTable/></button>
      </div>
    </div>
    {[true,false].map(pinned=>{
      const group=filtered.filter(item=>item.pinned===pinned)
      return group.length>0&&<section key={String(pinned)} aria-label={pinned?'Pinned quick notes':'Other quick notes'}>
        <h2>{pinned?'Pinned':filtered.some(n=>n.pinned)?'Other notes':'Notes'} <span>{group.length}</span></h2>
        <div className="quickItems">{group.map(item=>expanded===item.id&&!item.conflict?
          <InlineEditor key={item.id} item={item} done={()=>setExpanded(undefined)}/>:
          <Card key={item.id} item={item} expand={()=>expand(item)}/>)}</div>
      </section>
    })}
    {!filtered.length&&<div className="quickEmpty" role="status">
      <IconNotes/>
      <strong>{items.length?'No matching quick notes':'No quick notes yet'}</strong>
      {items.length?<button className="secondary" onClick={()=>setQuery('')}>Clear search</button>:
        <p>Use New quick note or press Ctrl+Alt+N to capture a thought.</p>}
    </div>}
  </main>
}
