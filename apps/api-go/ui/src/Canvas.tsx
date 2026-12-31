import {createContext,useContext,useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {
  ReactFlow,ReactFlowProvider,Background,Controls,MiniMap,Panel,Handle,Position,NodeResizer,
  ConnectionMode,applyNodeChanges,applyEdgeChanges,useReactFlow,MarkerType,
  type Node,type NodeProps,type Edge,type XYPosition
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {IconSquareRoundedPlus,IconFileText,IconPhoto,IconLink,IconSquareDashed,
  IconPencil,IconTrash,IconArrowUpRight,IconUpload,IconMaximize,IconMinimize} from '@tabler/icons-react'

type Kind='text'|'page'|'image'|'url'|'group'
type Card={id:string,x:number,y:number,label:string,width?:number,height?:number,
  group?:boolean,pageId?:string,href?:string,to?:string,side?:string,end?:string}
type Wire={source:string,target:string,sourceHandle?:string|null,targetHandle?:string|null}
type Board={cards:Card[],connections?:Wire[]}
type Assets={
  targets:()=>{id:string,name:string,kind?:string}[]
  bytes:(id:string)=>Promise<Blob>
  addImage:(file:File)=>Promise<string>
  open:(id:string)=>void
  safe:(url:string)=>string|undefined
}
type Tile=Node<Card,'tile'>
type Actions={assets:Assets,edit:(c:Card)=>void,remove:(id:string)=>void,readonly:boolean}
const Context=createContext<Actions>(null!)
const buttons=[
  ['text','Add card',IconSquareRoundedPlus],['page','Add note',IconFileText],
  ['image','Add image',IconPhoto],['url','Add link',IconLink],['group','Add group',IconSquareDashed]
] as const

function Picture({id,name}:{id:string,name:string}){
  const {assets}=useContext(Context)
  const [url,set]=useState('')
  useEffect(()=>{
    let current=true,src=''
    assets.bytes(id).then(blob=>{
      if(current){src=URL.createObjectURL(blob);set(src)}
    }).catch(()=>{if(current)set('error')})
    return ()=>{current=false;if(src)URL.revokeObjectURL(src)}
  },[assets,id])
  return url==='error'?<>Image unavailable</>:url?<img draggable={false} src={url} alt={name}/>:null
}

function TileView({data:c,selected}:NodeProps<Tile>){
  const {assets,edit,remove,readonly}=useContext(Context)
  const file=c.pageId?assets.targets().find(t=>t.id===c.pageId):undefined
  const href=c.href?assets.safe(c.href):undefined
  return <div className={'boardCard'+(c.group?' group':'')}>
    <NodeResizer isVisible={selected&&!readonly} minWidth={130} minHeight={72} color="var(--teal)"/>
    {Object.values(Position).map(side=>
      <Handle type="source" key={side} id={side} position={side}/>)}
    {file?.kind==='Image'?<Picture key={file.id} id={file.id} name={c.label}/>:
      <div className="tileText nowheel">{file&&<IconFileText size={16}/>}{href&&<IconLink size={16}/>}{c.label}</div>}
    {c.pageId&&!file&&<small>File unavailable</small>}
    {!readonly&&<div className="tileActions nodrag">
      {file&&<button title={'Open '+file.name} onClick={()=>assets.open(file.id)}><IconArrowUpRight/></button>}
      {href&&<a href={href} title="Open link" target="_blank" rel="noopener noreferrer"><IconArrowUpRight/></a>}
      <button title="Edit card" onClick={()=>edit(c)}><IconPencil/></button>
      <button title="Remove card" onClick={()=>remove(c.id)}><IconTrash/></button>
    </div>}
  </div>
}
const nodeTypes={tile:TileView}
function tile(card:Card):Tile{
  return {id:card.id,data:card,type:'tile',position:{x:card.x,y:card.y},
    width:card.width??(card.group?460:230),height:card.height??(card.group?300:130),
    zIndex:card.group?-1:1}
}
function wire(w:Wire):Edge{
  return {...w,id:JSON.stringify([w.source,w.target,w.sourceHandle,w.targetHandle]),
    markerEnd:{type:MarkerType.ArrowClosed,color:'#72dfc5'}}
}
function initialEdges(board:Board){
  const ids=new Set(board.cards.map(c=>c.id))
  return [...board.cards.flatMap(c=>c.to?[{source:c.id,target:c.to,sourceHandle:c.side??'right',targetHandle:c.end??'left'}]:[]),
    ...board.connections??[]].filter(w=>ids.has(w.source)&&ids.has(w.target)).map(wire)
}
// Keep the first outgoing connection in the native card field.
function serialize(nodes:Tile[],edges:Edge[]):Board{
  const cards=nodes.map(n=>({...n.data,x:Math.round(n.position.x),y:Math.round(n.position.y),
    width:Math.round(n.width!),height:Math.round(n.height!),to:'',side:'',end:''}))
  const byId=new Map(cards.map(c=>[c.id,c]))
  const connections:Wire[]=[]
  for(const {source,target,sourceHandle,targetHandle} of edges){
    const c=byId.get(source)
    if(!c||!byId.has(target))continue
    if(c.to)connections.push({source,target,sourceHandle,targetHandle})
    else {c.to=target;c.side=sourceHandle||'right';c.end=targetHandle||'left'}
  }
  return {cards,connections}
}

type Props={board:Board,assets:Assets,readonly:boolean,save:(b:Board)=>void,history?:HTMLElement}
type Draft={kind:Kind,card:Card,file?:File}

function ImagePicker({file,choose}:{file?:File,choose:(files:FileList)=>void}){
  const input=useRef<HTMLInputElement>(null)
  const [preview,setPreview]=useState('')
  useEffect(()=>{
    if(!file)return
    const url=URL.createObjectURL(file)
    setPreview(url)
    return ()=>URL.revokeObjectURL(url)
  },[file])
  return <>
    <input hidden name="upload" type="file" ref={input} accept="image/png,image/jpeg,image/gif,image/webp,image/bmp"
      onChange={event=>{
        const files=event.currentTarget.files
        if(files?.length)choose(files)
        event.currentTarget.value=''
      }}/>
    <button className="imageDrop" type="button" onClick={()=>input.current?.click()}>
      {file?<><img src={preview||undefined} alt="Selected image"/><strong>{file.name}</strong><span>Drop or choose a replacement</span></>:
        <><IconUpload size={24}/><strong>Drop an image here or <span>browse</span></strong><small>PNG, JPG, GIF, WebP or BMP · Up to 64 MiB</small></>}
    </button>
  </>
}

function Flow({board,assets,readonly,save,history}:Props){
  const flow=useReactFlow<Tile>()
  const [nodes,setNodes]=useState(()=>board.cards.map(tile))
  const [edges,setEdges]=useState(()=>initialEdges(board))
  useEffect(()=>{
    setNodes(board.cards.map(tile))
    setEdges(initialEdges(board))
  },[board])
  const [draft,setDraft]=useState<Draft>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const host=useRef<HTMLDivElement>(null)
  const [fullscreen,setFullscreen]=useState(false)
  const toggleLabel=fullscreen?'Exit fullscreen':'Enter fullscreen'
  useEffect(()=>{
    const el=host.current!
    let width=el.clientWidth,height=el.clientHeight
    function changed(){
      const active=document.fullscreenElement===el
      setFullscreen(active)
      const view=flow.getViewport()
      void flow.setViewport({...view,x:view.x+(el.clientWidth-width)/2,y:view.y+(el.clientHeight-height)/2})
      width=el.clientWidth
      height=el.clientHeight
    }
    el.addEventListener('fullscreenchange',changed)
    return ()=>el.removeEventListener('fullscreenchange',changed)
  },[flow])
  async function toggleFullscreen(){
    try{
      if(document.fullscreenElement===host.current)await document.exitFullscreen()
      else await host.current?.requestFullscreen()
    }catch{setError('Fullscreen is unavailable in this browser.')}
  }
  const dialog=useRef<HTMLDialogElement>(null)
  const historySlot=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(history)historySlot.current?.append(history)},[history])
  useEffect(()=>{if(draft)dialog.current?.showModal()},[draft])
  function commit(next:Tile[],links=edges){
    const ids=new Set(next.map(n=>n.id))
    const valid=links.filter(e=>ids.has(e.source)&&ids.has(e.target))
    setNodes(next);setEdges(valid);save(serialize(next,valid))
  }
  function add(kind:Kind,pos?:XYPosition){
    const r=host.current!.getBoundingClientRect()
    const center=pos??flow.screenToFlowPosition({x:r.left+r.width/2,y:r.top+r.height/2})
    const width=kind==='group'?480:kind==='image'?340:240
    const height=kind==='group'?320:kind==='image'?240:130
    let x=Math.round(center.x-width/2),y=Math.round(center.y-height/2)
    while(nodes.some(n=>Math.abs(n.position.x-x)<18&&Math.abs(n.position.y-y)<18)){x+=32;y+=32}
    return {id:crypto.randomUUID(),x,y,width,height,label:'',group:kind==='group'}
  }
  function edit(card:Card){
    const kind=card.group?'group':card.pageId?assets.targets().find(t=>t.id===card.pageId)?.kind==='Image'?'image':'page':card.href?'url':'text'
    setError('');setDraft({kind,card})
  }
  function store(card:Card){
    const found=nodes.some(n=>n.id===card.id)
    commit(found?nodes.map(n=>n.id===card.id?{...n,data:card}:n):[...nodes,tile(card)])
    setDraft(undefined)
  }
  async function upload(file:File,card:Card){
    setBusy(true)
    try{
      const pageId=await assets.addImage(file)
      if(host.current){
        const data={...card,pageId,label:card.label||file.name}
        const current=flow.getNodes()
        commit(current.some(n=>n.id===card.id)?current.map(n=>n.id===card.id?{...n,data}:n):[...current,tile(data)],flow.getEdges())
        setDraft(undefined)
      }
    }catch(e){setError(String(e))}finally{setBusy(false)}
  }
  function remove(id:string){
    commit(nodes.filter(n=>n.id!==id),edges.filter(e=>e.source!==id&&e.target!==id))
  }
  function deleteSelection(){
    commit(nodes.filter(n=>!n.selected),edges.filter(e=>!e.selected))
  }
  const [dragging,setDragging]=useState(false)
  const heading=draft&&(nodes.some(n=>n.id===draft.card.id)?'Edit card':buttons.find(b=>b[0]===draft.kind)?.[1])
  const HeadingIcon=buttons.find(b=>b[0]===draft?.kind)?.[2]??IconPencil
  function dismiss(){
    setError('');setDragging(false);setDraft(undefined)
  }
  function chooseImage(files:FileList){
    if(!draft||draft.kind!=='image'||busy)return
    const file=files[0]
    if(!file||files.length!==1){setError('Choose one image per card.');return}
    if(!/\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)){setError('Choose a PNG, JPG, GIF, WebP or BMP image.');return}
    if(!file.size||file.size>64*1024*1024){setError('Choose a non-empty image up to 64 MiB.');return}
    setError('')
    setDraft({...draft,file})
  }
  const choices=draft?assets.targets().filter(t=>draft.kind==='image'?t.kind==='Image':t.kind!=='Image'):[]
  return <Context.Provider value={{assets,edit,remove,readonly}}>
    <div className="flowHost" ref={host} tabIndex={readonly?-1:0} aria-label="Canvas"
      onPointerDownCapture={e=>{
        if(!readonly&&!draft&&!(e.target as Element).closest('button,input,textarea,select,a'))host.current?.focus({preventScroll:true})
      }}
      onKeyDown={e=>{
        if(readonly||draft||busy)return
        if(e.key==='Escape'&&fullscreen){e.preventDefault();void toggleFullscreen();return}
        if(e.key==='Delete'&&(nodes.some(n=>n.selected)||edges.some(e=>e.selected))){
          e.preventDefault();deleteSelection()
        }
        if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){
          e.preventDefault()
          const bar=history??host.current?.closest('#paper')?.querySelector('.formatBar')
          bar?.querySelector<HTMLButtonElement>(e.shiftKey?'[data-action="redo"]':'[data-action="undo"]')?.click()
        }
      }}
      onPaste={e=>{
        const image=e.clipboardData.files[0]
        if(!image?.type.startsWith('image/')||readonly||draft||busy)return
        e.preventDefault();void upload(image,add('image'))
      }}
      onDragOver={e=>{if(!readonly&&e.dataTransfer.types.includes('Files'))e.preventDefault()}}
      onDrop={e=>{
        const file=e.dataTransfer.files[0]
        if(!file||readonly)return
        e.preventDefault();e.stopPropagation()
        if(!busy)void upload(file,add('image',flow.screenToFlowPosition({x:e.clientX,y:e.clientY})))
      }}>
      <ReactFlow<Tile> nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode="dark"
        zoomOnDoubleClick={false} fitView fitViewOptions={{padding:0.2,maxZoom:1}} minZoom={0.05} maxZoom={4}
        connectionMode={ConnectionMode.Loose} nodesDraggable={!readonly} nodesConnectable={!readonly}
        elementsSelectable={!readonly} elevateNodesOnSelect={false}
        deleteKeyCode={null} onNodesChange={changes=>{
          const next=applyNodeChanges(changes,nodes)
          // A group moves cards enclosed by its frame. Positions stay absolute for native editors.
          const moved=new Set(changes.flatMap(c=>c.type==='position'?[c.id]:[]))
          for(const change of changes){
            if(change.type!=='position'||!change.position||change.dragging===undefined)continue
            const group=nodes.find(n=>n.id===change.id&&n.data.group)
            if(!group)continue
            const {x,y}=group.position
            const dx=change.position.x-x,dy=change.position.y-y
            for(let i=0;i<next.length;i++){
              const n=next[i]!
              if(moved.has(n.id)||n.data.group)continue
              if(n.position.x>=x&&n.position.y>=y&&n.position.x+n.width!<=x+group.width!&&n.position.y+n.height!<=y+group.height!){
                next[i]={...n,position:{x:n.position.x+dx,y:n.position.y+dy}}
                moved.add(n.id)
              }
            }
          }
          if(changes.some(c=>(c.type==='position'&&c.dragging===false)||(c.type==='dimensions'&&c.resizing===false)))commit(next)
          else setNodes(next)
        }}
        onEdgesChange={changes=>setEdges(applyEdgeChanges(changes,edges))}
        onConnect={c=>{
          const edge=wire(c)
          if(c.source!==c.target&&!edges.some(e=>e.id===edge.id))commit(nodes,[...edges,edge])
        }}
        onEdgeDoubleClick={(_,edge)=>!readonly&&commit(nodes,edges.filter(e=>e.id!==edge.id))}
        onNodeDoubleClick={(_,node)=>{if(!readonly)edit(node.data)}}
        >
        <Background gap={24} size={1.3} color="#495360"/>
        {!readonly&&<>
          <Panel position="top-center" className="flowTools">
            {buttons.map(([kind,label,Icon])=><button key={kind} title={label} aria-label={label} disabled={busy}
              onClick={()=>{setError('');setDraft({kind,card:add(kind)})}}><Icon size={19}/></button>)}
            {history&&<div ref={historySlot}/>}
            {(nodes.some(n=>n.selected)||edges.some(e=>e.selected))&&<button title="Delete selection"
              onClick={deleteSelection}><IconTrash/></button>}
            <button aria-label={toggleLabel} title={toggleLabel} onClick={toggleFullscreen}>
              {fullscreen?<IconMinimize/>:<IconMaximize/>}
            </button>
          </Panel>
          <Controls/>
          <MiniMap pannable zoomable nodeColor="#61978f" maskColor="#11161b99" style={{width:154,height:100}}/>
        </>}
      </ReactFlow>
      {error&&!draft&&<div role="alert" className="flowError">{error}</div>}
      {draft&&<dialog ref={dialog} className="formatDialog cardDialog" aria-label={heading}
        onCancel={event=>{if(busy)event.preventDefault();else dismiss()}}
        data-dragging={dragging}
        onDragOver={event=>{
          event.preventDefault();event.stopPropagation()
          if(draft.kind==='image'&&event.dataTransfer.types.includes('Files')){
            event.dataTransfer.dropEffect='copy'
            setDragging(true)
          }
        }}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as globalThis.Node|null))setDragging(false)}}
        onDrop={event=>{
          event.preventDefault();event.stopPropagation();setDragging(false)
          chooseImage(event.dataTransfer.files)
        }}
        onPaste={event=>{
          if(draft.kind==='image'&&event.clipboardData.files.length){
            event.preventDefault();chooseImage(event.clipboardData.files)
          }
        }}>
        <form onSubmit={event=>{
          event.preventDefault()
          if(busy)return
          const data=new FormData(event.currentTarget)
          const card={...draft.card,label:String(data.get('label')||'').trim()}
          if(draft.kind==='url'){
            const href=assets.safe(String(data.get('url')).trim())
            if(!href){setError('Enter an HTTP or HTTPS address.');return}
            card.href=href;card.label||=href
          }
          if(draft.kind==='page'||draft.kind==='image'){
            if(draft.file){void upload(draft.file,card);return}
            const target=choices.find(t=>t.id===data.get('page'))
            if(!target){setError('Choose an existing item or add a file first.');return}
            card.pageId=target.id;card.label||=target.name
          }
          if(card.label)store(card)
        }}>
          <h2><HeadingIcon size={21}/>{heading}</h2>
          {draft.kind==='image'&&<ImagePicker file={draft.file} choose={chooseImage}/>}
          {draft.kind==='url'&&<label>Web address<input name="url" type="url" defaultValue={draft.card.href} required/></label>}
          {draft.kind==='image'&&draft.file&&<div className="pendingImage">
            <p>Saving adds this image to Attachments in this vault.</p>
            <button className="secondary" type="button" disabled={busy} onClick={()=>{
              setError('')
              setDraft({...draft,file:undefined})
              dialog.current?.querySelector<HTMLButtonElement>('.imageDrop')?.focus()
            }}><IconTrash size={16}/>Remove</button>
          </div>}
          {draft.kind==='image'&&!draft.file&&!choices.length&&
            <p className="emptyImages">No images in this vault yet. Save an image here to reuse it on other canvases.</p>}
          {(draft.kind==='page'||(draft.kind==='image'&&!draft.file&&choices.length>0))&&<label>From this vault<select name="page" value={draft.card.pageId||''} onChange={event=>{
            setError('')
            setDraft({...draft,file:undefined,card:{...draft.card,pageId:event.target.value}})
          }}>
            <option value="">Choose…</option>{choices.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
          <label>Card text<textarea name="label" rows={3} maxLength={4000} defaultValue={draft.card.label} required={draft.kind==='text'||draft.kind==='group'}/></label>
          {error&&<p role="alert">{error}</p>}
          <div className="row">
            <button className="secondary" type="button" disabled={busy} onClick={dismiss}>Cancel</button>
            <button className="primary" disabled={busy||(draft.kind==='image'&&!draft.file&&!choices.some(t=>t.id===draft.card.pageId))}>{busy?'Saving…':'Save card'}</button>
          </div>
        </form>
      </dialog>}
    </div>
  </Context.Provider>
}
export function mountCanvas(element:HTMLElement,props:Props){
  const root=createRoot(element)
  const render=(board:Board)=>root.render(<ReactFlowProvider><Flow {...props} board={board}/></ReactFlowProvider>)
  render(props.board)
  return Object.assign(()=>root.unmount(),{restore:render})
}
