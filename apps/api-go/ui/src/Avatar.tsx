import {useRef,useState} from 'react'
import {IconUpload,IconUser,IconTrash} from '@tabler/icons-react'
import {sessions,store} from './state'

type Save=(encoded:string)=>Promise<void>
const profile=store<{url?:string,save?:Save}>({})
let currentURL:string|undefined
export function configureAvatar(encoded:string|null,save:Save){
 const old=currentURL
 currentURL=encoded?URL.createObjectURL(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/jpeg'})):undefined
 profile.set({url:currentURL,save})
 if(old)URL.revokeObjectURL(old)
}
export function localAvatar(){
 const key='nodeira-local-avatar'
 const save:Save=async value=>{
  if(value)localStorage.setItem(key,value)
  else localStorage.removeItem(key)
  configureAvatar(value,save)
 }
 try{configureAvatar(localStorage.getItem(key),save)}catch{configureAvatar(null,save)}
}

export function Avatar(){
 const {url}=profile.useValue()
 const name=sessions.useValue().find(device=>device.current)?.username
 return <span className="avatar" aria-hidden="true">{url?<img src={url} alt=""/>:name?name.charAt(0).toUpperCase():<IconUser/>}</span>
}

async function thumbnail(file:File){
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>10*1024*1024)
  throw Error('Choose a PNG, JPEG or WebP image up to 10 MB.')
 const image=await createImageBitmap(file).catch(()=>{throw Error('Unable to read this image.')})
 try{
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=256
  const ctx=canvas.getContext('2d')!
  const side=Math.min(image.width,image.height)
  ctx.fillStyle='#20272e'
  ctx.fillRect(0,0,256,256)
  ctx.drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,256,256)
  return canvas.toDataURL('image/jpeg',0.9).split(',')[1]!
 }finally{image.close()}
}

export function AvatarSettings(){
 const {url,save}=profile.useValue()
 const input=useRef<HTMLInputElement>(null)
 const [busy,setBusy]=useState(false)
 const [error,message]=useState('')
 if(!save)return null
 async function update(file?:File){
  if(!save||busy)return
  setBusy(true)
  message('')
  try{await save(file?await thumbnail(file):'')}
  catch(e){message(e instanceof Error?e.message:'Unable to update avatar.')}
  finally{setBusy(false)}
 }
 return <section className="avatarSettings" onDragOver={e=>e.preventDefault()} onDrop={e=>{
  e.preventDefault()
  if(e.dataTransfer.files[0])update(e.dataTransfer.files[0])
 }}>
  <div className="row"><Avatar/>
   <input hidden type="file" ref={input} aria-label="Avatar image" accept="image/jpeg,image/png,image/webp" onChange={e=>{
    const file=e.target.files?.[0]
    e.target.value=''
    if(file)update(file)
   }}/>
   <button disabled={busy} onClick={()=>input.current?.click()}><IconUpload/>{busy?'Saving…':url?'Replace avatar':'Upload avatar'}</button>
   {url&&<button disabled={busy} onClick={()=>update()}><IconTrash/>Remove</button>}
  </div>
  <p>Drop an image here or choose a file. Images are center-cropped.</p>
  {error&&<p role="alert">{error}</p>}
 </section>
}
