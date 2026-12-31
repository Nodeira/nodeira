import {useLayoutEffect, useRef, useState} from 'react'
import {IconCommand, IconSearch, IconCornerDownLeft} from '@tabler/icons-react'
import {Glyph} from './icons'
import {store, type Action} from './state'

type Item = {label:string, icon:string, section?:string, shortcut?:string, body?:string, run:Action}
type Request = {items:Item[], commandsOnly:boolean}
const requests = store<Request|null>(null)

export function palette(items:Item[], commandsOnly:boolean) {
  requests.set({items, commandsOnly})
}

export function Palette() {
  const request = requests.useValue()
  return request && <Picker {...request}/>
}

function Picker({items, commandsOnly}:Request) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<HTMLDivElement>(null)
  const [input,setInput] = useState('')
  const [index,setIndex] = useState(0)
  const commands = commandsOnly || input.trimStart().startsWith('>')
  const query = input.trim().replace(/^>\s*/, '').toLowerCase()
  const title = commands ? 'Commands' : 'Find a page'
  const sections = new Map<string,Item[]>()
  for (const item of items) {
    if (!!item.section !== commands) continue
    const group = item.section ?? 'Pages'
    const haystack = [item.label,item.body].join(' ').toLowerCase()
    if (!haystack.includes(query)) continue
    if (!sections.has(group)) sections.set(group,[])
    const matches = sections.get(group)!
    matches.push(item)
    if (!commands && matches.length===60) break
  }
  const options = Array.from(sections.values()).flat()
  const selected = options[index]

  useLayoutEffect(()=>{
    const panel=dialog.current!
    panel.showModal()
    return ()=>panel.close()
  },[])
  useLayoutEffect(()=>{
    if (index===0) document.getElementById('results')!.scrollTop=0
    else active.current?.scrollIntoView({block:'nearest'})
  },[input,index])

  function choose(item:Item) {
    dialog.current!.close()
    requests.set(null)
    item.run()
  }

  return <dialog ref={dialog} id="palette" aria-label={title}
    onCancel={()=>requests.set(null)}
    onClick={event=>{if(event.target===event.currentTarget)requests.set(null)}}>
    <div className="paletteSearch">
      {commands?<IconCommand/>:<IconSearch/>}
      <input id="filter" role="combobox" aria-label={title} aria-autocomplete="list"
        aria-expanded="true" aria-controls="results" autoComplete="off"
        aria-activedescendant={selected?'result-'+index:undefined}
        placeholder={commands?'Search commands…':'Find a page or type > for commands'}
        value={input} onChange={e=>{setInput(e.target.value);setIndex(0)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing || !options.length) return
          if(e.key==='Enter' && selected) choose(selected)
          else if(e.key==='ArrowDown') setIndex((index+1)%options.length)
          else if(e.key==='ArrowUp') setIndex((index+options.length-1)%options.length)
          else return
          e.preventDefault()
        }}/>
      <button aria-label="Close" onClick={()=>requests.set(null)}>Esc</button>
    </div>
    <div id="results" role="listbox" aria-label={title}>
      {Array.from(sections,([name,rows])=>
        <div role="group" aria-label={name} key={name}>
          <div className="paletteSection" aria-hidden="true">{name}</div>
          {rows.map(item=>
            <div key={options.indexOf(item)} id={'result-'+options.indexOf(item)}
              role="option" aria-selected={item===selected} aria-label={item.label}
              ref={item===selected?active:null}
              onMouseDown={event=>event.preventDefault()} onClick={()=>choose(item)}>
              <Glyph name={item.icon}/><span>{item.label}</span>
              {item.shortcut&&<kbd>{item.shortcut}</kbd>}
            </div>)}
        </div>)}
      {!options.length&&<div className="paletteEmpty" role="option" aria-disabled="true">No matches</div>}
    </div>
    <div className="paletteFooter"><span>↑ ↓</span> Navigate <IconCornerDownLeft/> {commands?'Run':'Open'} <kbd>Esc</kbd> Close</div>
  </dialog>
}
