type Block = {id:string,kind:string,version:number,props:Record<string,unknown>,content:unknown[],children:never[]}
function line(text:string,kind='paragraph',props:Record<string,unknown>={}):Block {
 return {id:crypto.randomUUID(),kind:'core.'+kind,version:1,props,content:[{type:'text',text}],children:[]}
}
const heading=(text:string)=>line(text,'heading',{level:3})
const task=(text:string,checked=false)=>line(text,'check',{checked})
const uuid=()=>crypto.randomUUID()

// Only Vite exposes this module. Fixtures seed an empty preview once.
export async function seed(book:{restore:(batch:unknown)=>Promise<void>},plugins:{id:string}[]){
 const home=uuid(), work=uuid(), projects=uuid(), references=uuid(), ideas=uuid()
 const folders=[{name:'Projects',id:projects,parent:null},{name:'Reference',id:references,parent:null},{name:'Ideas',id:ideas,parent:null}]
 function note(vault:string,folder:string|null,title:string,blocks:Block[],pinned=false){
   const editor={id:uuid(),schemaVersion:1,title,properties:pinned?{pinned}: {},blocks}
   return {vault,entry:{folder,file:null,editor}}
 }
 const plan=note(home,projects,'Studio refresh',[
  line('Make the desk a little quieter. Keep the oak top, move the speakers off the shelves, and leave enough room for a sketchbook.'),
  heading('This weekend'),
  task('Measure the wall behind the desk',true),
  task('Pick up cable clips and a shorter USB cable'),
  task('Test the lamp on the left side'),
  heading('Lighting'),
  line('Morning light comes in from the east window. Try a warmer desk lamp for evenings before painting the wall.'),
  line('Keep the space above the screen clear. The smaller prints could hang beside the door instead.')
 ],true)
 const notes=note(home,references,'Room measurements',[heading('Desk wall'),line('268 cm wide, from the window frame to the corner.'),line('Desk top · 160 × 80 cm'),line('Shelf clearance · 38 cm')])
 const journal=note(home,null,'Weekly review',[heading('What worked'),line('Early walks and keeping afternoons clear for longer projects.'),heading('Next week'),task('Reserve the library meeting room'),task('Plan a day outside')],true)
 const rows=[
  {vault:home,name:'Personal',icon:'home',folders,pagePlugins:Object.fromEntries(plugins.map(p=>[p.id,p]))},
  {vault:work,name:'Work',icon:'work',folders:[]},
  plan,notes,journal,
  note(home,projects,'Garden calendar',[line('Start basil and tomatoes indoors.'),task('Order seeds')]),
  note(home,projects,'Summer trip',[line('Take the train to the coast. Leave Friday afternoon and return on Monday.')]),
  note(home,references,'Reading list',[task('The Left Hand of Darkness'),task('The Dispossessed')]),
  note(home,ideas,'Photo walks',[line('Old station at dusk. The footbridge just after sunrise.')]),
  note(home,null,'Shopping list',[task('Lemons'),task('Coffee')]),
  note(work,null,'Project notes',[heading('Kickoff'),line('Outline the scope and collect open questions before Thursday.')])
 ]
 await book.restore({rows,ids:new Set(),blobs:new Map()})
 localStorage.setItem('local/active',home)
 localStorage.setItem('local/'+home,JSON.stringify({tabs:[plan,notes,journal].map(n=>n.entry.editor.id),selected:plan.entry.editor.id,folded:[ideas]}))
}

// In-memory only. Never send credentials or publish notifications from the design site.
export function demoServer(){
 const users=[
  {username:'Alex',owner:true,admin:true,current:true},
  {username:'Riley',owner:false,admin:true,current:false},
  {username:'Sam',owner:false,admin:false,current:false}
 ]
 let policy={origin:'https://ntfy.example.org',mcp:true,nativeLogin:true}
 let settings={topic:'daily-reminders',enabled:false,priority:3,title:true,preview:false}
 return async (path:string,body?:Record<string,unknown>)=>{
  if(path==='notifications'){
   if(body)settings={topic:String(body.topic),enabled:!!body.enabled,priority:Number(body.priority),title:!!body.title,preview:!!body.preview}
   return Response.json({settings:{...settings,origin:policy.origin},tokenSupported:false})
  }
  if(body&&body.password!=='demo')return new Response(null,{status:403})
  if(path==='backup')return new Response(null,{status:501})
  if(body){
   const user=users.find(u=>u.username===body.username)
   if(body.action==='create'){
    if(user)return new Response(null,{status:409})
    users.push({username:String(body.username),owner:false,admin:false,current:false})
   }
   if(user&&!user.owner&&['promote','demote'].includes(String(body.action)))user.admin=body.action==='promote'
   if(body.action==='settings')policy=body.policy as typeof policy
  }
  return Response.json({users,owner:true,policy,bytes:158223847,schema:8,version:'0.11.1',desktop:'0.11.1',android:'19',oidc:false,tokenStorage:false,demo:true})
 }
}
