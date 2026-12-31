import {editTask} from "./ui.js";
import {flagItem,checkedItem,checklistGroups,groupButton,promoteItems} from "./tasks.js";
import {formatBars,figure,renderFigure,promptFormat} from "./format.js";
import {decorate,isCanvasPage,listNumbers} from "./block-model.js";
import {webLink} from "./clipboard.js";
import {slash,widget,widgets} from "./block-tools.js";
import {clipboardHTML,clipboardRuns} from "./clipboard.js";
import {block,boundary,caret,editable,mark,ordered,pageBytes,pageLimit,replace,selected,style,text} from "./block-model.js";
export {block,text} from "./block-model.js";

// A native selection spans each contiguous group of editable leaves. DOM
// offsets are translated back to the model before allowing a mutation.
function position(host,node,offset) {
  if (!node || !host.contains(node)) return;
  if (node===host) {
    const child = host.children[offset];
    const line = child??host.lastElementChild;
    return [+line.dataset.index,child?0:line.textContent.length];
  }
  const line = (node.nodeType===3?node.parentElement:node).closest(".block");
  if (!line) return;
  const r = document.createRange();
  r.selectNodeContents(line);
  r.setEnd(node,offset);
  return [+line.dataset.index,r.toString().length];
}
function selection(host,blocks,target) {
  const s = document.getSelection();
  const a = target ? position(host,target.startContainer,target.startOffset) : position(host,s.anchorNode,s.anchorOffset);
  const b = target ? position(host,target.endContainer,target.endOffset) : position(host,s.focusNode,s.focusOffset);
  if (!a || !b || !blocks[a[0]] || !blocks[b[0]]) return;
  const [start,end] = ordered({a,b});
  const collapsed = a[0]===b[0] && a[1]===b[1];
  start[1] = boundary(text(blocks[start[0]]),start[1],false);
  end[1] = collapsed?start[1]:boundary(text(blocks[end[0]]),end[1],true);
  return {a,b};
}
function point(line,n) {
  const runs = line.querySelector(".runs");
  const walk = document.createTreeWalker(runs,NodeFilter.SHOW_TEXT);
  for (let node=walk.nextNode();node;node=walk.nextNode()) {
    if (n<=node.length) return [node,n];
    n -= node.length;
  }
  return [runs,runs.childNodes.length];
}

function render(line,b,toggle) {
  line.replaceChildren();
  line.className = "block "+b.kind.slice(5);
  if (b.kind==="core.paragraph" && ["callout","quote"].includes(b.props.decoration)) line.classList.add(b.props.decoration);
  if (b.kind==="core.bullet" || b.kind==="core.check") line.style.marginLeft=(Math.max(0,Math.min(6,Number(b.props.indent)||0))*22)+"px";
  else line.style.marginLeft="";
  if (b.kind==="core.heading") line.classList.add("h"+b.props.level);
  if (b.kind==="core.check") {
    const check = document.createElement("input");
    check.type = "checkbox";
    check.contentEditable = "false";
    check.setAttribute("aria-label","Completed");
    check.checked = b.props.checked;
    check.onchange = ()=>toggle(check.checked);
    line.append(check);
  }
  const runs = document.createElement("span");
  runs.className = "runs";
  for (const run of b.content) {
    if (!run.text) continue;
    const span = document.createElement("span");
    span.textContent = run.text;
    for (const name of run.marks??[]) span.classList.add(name);
    if (run.link) { span.classList.add("link"); span.title = run.link;
      span.onclick=event=>{if((event.ctrlKey||event.metaKey)&&webLink(run.link))window.open(webLink(run.link),"_blank","noopener,noreferrer");}; }
    runs.append(span);
  }
  if (!runs.childElementCount) runs.append(document.createElement("br"));
  line.append(runs);
}

export function editor(root,page,save,disabled=()=>[],pdfs,{compact=false}={}) {
  const title = document.createElement("input");
  title.id = compact?"quickTitle":"title";
  const standalone=isCanvasPage(page);
  if(compact)title.onkeydown=e=>{
    if(e.key==="Enter"&&!e.isComposing){e.preventDefault();focus();}
  };
  title.placeholder = compact?"Add a title":standalone?"Untitled canvas":"Untitled";
  title.setAttribute("aria-label","Title");
  title.value = page.title;
  const error = document.createElement("div");
  error.setAttribute("role","alert");
  function fits(next) {
    error.textContent = "";
    const size = pageBytes(next);
    if (size<=pageLimit) return true;
    if (size<pageBytes(page)) {
      error.textContent = "Keep shortening this draft to sync it · 4 MiB limit.";
      return true;
    }
    error.textContent = "This edit would exceed the 4 MiB page limit.";
    return false;
  }
  title.oninput = () => {
    if (!fits({...page,title:title.value})) {
      title.value = page.title;
      return;
    }
    page.title = title.value;
    save();
  };
  const body = document.createElement("div");
  if(!standalone) root.append(title);
  root.append(error,body);
  const undo = [], redo = [];
  function countNested(list) {
    return list.reduce((n,b)=>n+b.children.length+countNested(b.children),0);
  }
  // Nested blocks are protected, so their count does not change during editing.
  const nested = countNested(page.blocks);
  let lines = [], composing, typing, dragged, lastRange;
  const releases=new Map();
  const references=new Map();
  const collapsed=new Set();
  function refreshReferences(changed) {
    for (const [line,ref] of references) {
      if(!changed.has(ref.pageId))continue;
      releases.get(line)?.();
      releases.set(line,ref.render());
    }
  }
  const bars=formatBars(root,(key,value)=>perform(key,value),standalone,compact);
  function rangeNow() {
    const host=document.activeElement;
    return host?.matches(".writing") && body.contains(host)?selection(host,page.blocks):undefined;
  }
  function syncBars() {
    const range=rangeNow();
    if(range) lastRange=range;
    const sel=document.getSelection();
    bars.update(page.blocks[lastRange?.b[0]??0],range&&sel.rangeCount?sel.getRangeAt(0):null,undo.length,redo.length,lastRange?.b[1]??0);
  }
  document.addEventListener("selectionchange",syncBars);
  function release() {for(const fn of releases.values())fn?.();releases.clear();references.clear();}
  function dispose() {document.removeEventListener("selectionchange",syncBars);bars.dispose();release();}
  function perform(key,value,range=rangeNow()??lastRange??caret(Math.max(0,page.blocks.findIndex(editable)))) {
    if(composing || !body.isConnected)return;
    const [[i],[j]]=ordered(range);
    const digits={paragraph:0,h1:1,h2:2,h3:3,task:7,bullet:8,codeBlock:9};
    act(()=>{
      if(key==="undo")return history(undo,redo);
      if(key==="redo")return history(redo,undo);
      if(standalone)return;
      if(key==="more")return commands(range,false);
      if(!page.blocks[i]||!page.blocks[j])return;
      if(key in digits)return commit(range,style(page.blocks,range,digits[key]));
      if(["quote","callout","ordered","indent","outdent","language"].includes(key))
        return commit(range,decorate(page.blocks,range,key,value));
      if(value===undefined && (["pdf","link","color"].includes(key)||key==="canvas"&&pdfs.canvases().length)) {
        if(["link","color"].includes(key) && !selected(page.blocks,range).value)throw Error("Select text to format.");
        const link=selected(page.blocks,range).lines[0][0]?.link;
        bars.hide();
        promptFormat(key,link,pdfs,v=>perform(key,v,range));
        return;
      }
      if(["divider","table","toggle","pdf","canvas"].includes(key)) {
        const blocks=page.blocks.slice();
        const at=j+(editable(blocks[j]) && !text(blocks[j])?0:1);
        blocks.splice(at,0,figure(key,value));
        if(!blocks[at+1] || !editable(blocks[at+1]))blocks.splice(at+1,0,block());
        return commit(range,{blocks,range:caret(at+1)});
      }
      if(!selected(page.blocks,range).value)throw Error("Select text to format.");
      commit(range,mark(page.blocks,range,key==="inline"?"code":key==="highlight"?"highlight-yellow":key==="color"?value:key,value));
    });
  }
  function restore({a,b}) {
    lastRange = {a,b};
    if (!lines[b[0]] || !lines[a[0]] || !lines[b[0]].parentElement.matches(".writing") ||
        lines[a[0]].parentElement!==lines[b[0]].parentElement) return;
    const host = lines[b[0]].parentElement;
    host.focus({preventScroll:true});
    const s = document.getSelection();
    s.setBaseAndExtent(...point(lines[a[0]],a[1]),...point(lines[b[0]],b[1]));
    const r = s.getRangeAt(0).cloneRange();
    r.collapse(a[0]>b[0] || a[0]===b[0] && a[1]>b[1]);
    const rect = r.getBoundingClientRect(), paper = root.closest("#paper");
    if (paper && rect.height) {
      const bounds = paper.getBoundingClientRect();
      if (rect.bottom>bounds.bottom-16) paper.scrollTop += rect.bottom-bounds.bottom+16;
      else {
        const top=bounds.top+(paper.querySelector(".formatBar")?.offsetHeight||0)+12;
        if(rect.top<top) paper.scrollTop+=rect.top-top;
      }
    }
  }
  function draw(previous) {
    const rebuild = !previous || previous.length!==page.blocks.length ||
      page.blocks.some((b,i)=>previous[i]!==b && (!editable(b) || !editable(previous[i])));
    if (rebuild) { release();body.replaceChildren(); lines = []; }
    let host;
    page.blocks.forEach((b,i)=>{
      if (rebuild) {
        const line = document.createElement("div");
        lines.push(line);
        line.dataset.index = i;
        if (!editable(b)) {
          host = undefined;
          line.className = "protected";
          line.textContent = text(b)||b.kind;
          line.title = "Protected block · "+b.kind;
          body.append(line);
          if(compact){
            line.title="Open the full note to edit this block";
            return;
          }
          const render=()=>renderFigure(line,b,pdfs,(patch,input)=>{
            const updated=page.blocks.slice();
            updated[i]={...updated[i],props:{...updated[i].props,...patch}};
            const following=updated.findIndex((item,k)=>k>i&&editable(item));
            const range=caret(following>=0?following:Math.max(0,updated.findLastIndex(editable)));
            lastRange=range;
            if(input) {
              if(!fits({...page,blocks:updated})) {draw();return false;}
              if(typing?.field!==input) {
                undo.push({blocks:page.blocks,range,after:range});
                if(undo.length>100)undo.shift();
              }
              typing={field:input};
              redo.length=0;
              page.blocks=updated;
              save();
              syncBars();
              return true;
            }
            const scroll=root.closest("#paper").scrollTop;
            act(()=>commit(range,{blocks:updated,range}));
            root.closest("#paper").scrollTop=scroll;
          },()=>{
            const blocks=page.blocks.filter((_,k)=>k!==i);
            if(!blocks.length)blocks.push(block());
            act(()=>commit(caret(i),{blocks,range:caret(Math.max(0,blocks.findIndex(editable)))}));
          },bars.history);
          const releaseFigure=render();
          if(releaseFigure)releases.set(line,releaseFigure);
          if(b.kind==="nodeira.canvas-ref"||b.kind==="nodeira.pdf")
            references.set(line,{pageId:b.props.pageId,render});
          const details=line.querySelector("details");
          if(details) {
            details.open=!collapsed.has(b.id);
            details.ontoggle=()=>{if(details.open)collapsed.delete(b.id);else collapsed.add(b.id);};
          }
          return;
        }
        if (!host) {
          host = document.createElement("div");
          host.className = "writing";
          host.contentEditable = "true";
          host.setAttribute("role","textbox");
          host.setAttribute("aria-multiline","true");
          host.setAttribute("aria-label",i?"Note body from block "+(i+1):"Note body");
          listen(host);
          body.append(host);
        }
        line.ondragover = e=>{
          e.preventDefault();
          if (dragged!=null && dragged!==i) line.classList.add("drop");
        };
        line.ondragleave = ()=>line.classList.remove("drop");
        line.ondrop = e=>{
          e.preventDefault();
          line.classList.remove("drop");
          if (dragged==null || dragged===i) return;
          const blocks = page.blocks.slice();
          blocks.splice(i,0,blocks.splice(dragged,1)[0]);
          const from = dragged;
          dragged = null;
          act(()=>commit(caret(from),{blocks,range:caret(i)}));
        };
        host.append(line);
      } else if (previous[i]===b) return;
      render(lines[i],b,checked=>{
        const blocks = page.blocks.slice();
        blocks[i] = checkedItem(b,checked);
        act(()=>commit(caret(i),{blocks,range:caret(i)}));
      });
      if(b.kind==="core.check")flagItem(lines[i],b,page,next=>{
        if(!body.isConnected||page.blocks[i]!==b)throw Error("The item changed. Reopen it and try again.");
        const blocks=page.blocks.slice();
        blocks[i]=next;
        if(!fits({...page,blocks}))throw Error(error.textContent);
        commit(caret(i),{blocks,range:caret(i)});
      });
      if(compact)return;
      const grip = document.createElement("span");
      grip.className = "grip";
      grip.contentEditable = "false";
      grip.draggable = true;
      grip.title = "Drag block · Alt Shift ↑ / ↓";
      grip.ondragstart = e=>{
        dragged = i;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-nodeira-block",b.id);
        e.stopPropagation();
      };
      grip.ondragend = ()=>{dragged = null;};
      lines[i].prepend(grip);
    });
    const groups=checklistGroups(page.blocks);
    const numbers=listNumbers(page.blocks);
    lines.forEach((line,i)=>{
      if(page.blocks[i].kind==="core.check"&&editable(page.blocks[i])){
        groupButton(line,groups.get(i),items=>{
          const source=page.blocks;
          editTask({label:"",vault:"",items:items.map(index=>text(source[index])),save(meta){
            if(!body.isConnected||page.blocks!==source)throw Error("The list changed. Reopen it and try again.");
            const blocks=promoteItems(source,items,meta);
            if(!fits({...page,blocks}))throw Error(error.textContent);
            const range=caret(i);
            commit(range,{blocks,range});
          }});
        });
      }
      if(numbers[i]) line.dataset.number=numbers[i]+".";
      else delete line.dataset.number;
    });
    if (!standalone && rebuild && !body.querySelector(".writing")) {
      const append = document.createElement("button");
      append.textContent = "＋ Add paragraph";
      append.onclick = ()=>act(()=>commit(caret(0),{blocks:[...page.blocks,block()],range:caret(page.blocks.length)}));
      body.append(append);
    }
    if(compact)return;
    page.blocks.forEach((b,i)=>{
      const w = b.version===1 && widgets.find(w=>w.kind===b.kind && !disabled().includes(w.id));
      if (w) widget(lines[i],w,page.blocks,()=>{
        const focus = Math.max(0,page.blocks.findIndex(editable));
        const blocks = page.blocks.filter((_,k)=>k!==i);
        if (!blocks.length) blocks.push(block());
        act(()=>commit(caret(focus),{blocks,range:caret(focus>i?focus-1:focus)}));
      });
    });
  }
  function apply(next) {
    const previous = page.blocks;
    page.blocks = next.blocks;
    // Preserve the Flow viewport and fullscreen element across a board undo/redo.
    const index=page.blocks.findIndex((b,i)=>b!==previous[i]);
    const board=page.blocks[index];
    const renderer=releases.get(lines[index]);
    if(renderer?.restore && board?.kind==="nodeira.canvas" && previous[index]?.id===board.id &&
       previous.length===page.blocks.length && previous.every((b,i)=>i===index||b===page.blocks[i])){
      renderer.restore({...board.props,cards:board.props.cards??[]});
    } else {
      draw(previous);
      restore(next.range);
    }
    syncBars();
    save();
  }
  function commit(before,next,group=false) {
    error.textContent = "";
    if (next.blocks.length+nested>10000) throw Error("A page can have up to 10,000 blocks.");
    if (!fits({...page,blocks:next.blocks})) return;
    const now = performance.now();
    if (!group || !typing || now-typing.time>750 || JSON.stringify(before)!==typing.at) {
      undo.push({blocks:page.blocks,range:before,after:next.range});
      if (undo.length>100) undo.shift();
    }
    undo.at(-1).after = next.range;
    typing = group ? {time:now,at:JSON.stringify(next.range)} : null;
    redo.length = 0;
    apply(next);
  }
  function history(from,to) {
    typing = null;
    // A title or plugin change may have used space since this snapshot.
    if (!from.length || !fits({...page,blocks:from.at(-1).blocks})) return;
    const next = from.pop();
    to.push({blocks:page.blocks,range:next.after,after:next.range});
    apply(next);
  }
  function act(fn) {
    try { fn(); } catch (e) { error.textContent = e.message; }
  }
  function insert(range,value,group=false) {
    if (!range) return;
    const current=page.blocks[range.a[0]];
    if(compact && value==="\n" && range.a[0]===range.b[0] && !text(current) &&
        ["core.check","core.bullet"].includes(current.kind))return perform("paragraph",undefined,range);
    act(()=>commit(range,replace(page.blocks,range,value),group));
  }
  function erase(range,forward) {
    if (!range) return;
    const {a:[i,n],b:[j,m]} = range;
    if (i!==j || n!==m) return insert(range,"");
    const value = text(page.blocks[i]);
    const other = forward?i+1:i-1;
    let b;
    if (forward ? n<value.length : n>0) b = [i,boundary(value,n+(forward?1:-1),forward)];
    else if (page.blocks[other] && editable(page.blocks[other])) b = [other,forward?0:text(page.blocks[other]).length];
    if (b) act(()=>commit(range,replace(page.blocks,{a:[i,n],b},"")));
  }
  function commands(range,typed) {
    const [[i]] = ordered(range);
    slash(root,page.blocks,disabled(),typed,item=>{
      restore(range);
      if (item.action) return perform(item.action,undefined,range);
      if (item.literal) return insert(range,item.literal);
      if (!item.kind) return act(()=>commit(range,style(page.blocks,range,item.digit)));
      const blocks = page.blocks.slice();
      blocks.splice(i,0,{...block(),kind:item.kind});
      act(()=>commit(range,{blocks,range:shiftRange(range,1)}));
    },()=>restore(range));
  }
  function shiftRange({a,b},n) {
    return {a:[a[0]+n,a[1]],b:[b[0]+n,b[1]]};
  }
  function move(range,delta,reorder) {
    const [[i],[j]] = ordered(range);
    const blocks = page.blocks.slice();
    let other = delta>0 ? j+1 : i-1;
    if (!blocks[other]) return;
    if (!reorder) {
      while (blocks[other] && !editable(blocks[other])) other += delta;
      if (blocks[other]) restore(caret(other));
      return;
    }
    blocks.splice(delta>0?i:j,0,blocks.splice(other,1)[0]);
    act(()=>commit(range,{blocks,range:shiftRange(range,delta)}));
  }
  function listen(host) {
    const read = target=>selection(host,page.blocks,target);
    let leftForDialog = false;
    host.onblur = ()=>{
      if (host.isConnected && !composing) lastRange = read()??lastRange;
      leftForDialog = !!document.querySelector("dialog[open]");
    };
    host.onfocus = ()=>{
      // Chromium restores focus to the editing host when a dialog closes,
      // but can collapse the selection to the beginning of the note.
      const returning = leftForDialog && !document.querySelector("dialog[open]");
      leftForDialog = false;
      if (returning && lastRange && lines[lastRange.b[0]]?.parentElement===host)
        restore(lastRange);
    };
    host.ondragover = e=>e.preventDefault();
    host.ondrop = e=>e.preventDefault();
    host.ondragstart = e=>e.preventDefault();
    host.oncopy = host.oncut = e=>{
      const range = read();
      if (!range) return;
      e.preventDefault();
      const {lines,value} = selected(page.blocks,range);
      e.clipboardData.setData("text/plain",value);
      if (value) e.clipboardData.setData("text/html",clipboardHTML(lines));
      if (e.type==="cut" && value) insert(range,"");
    };
    host.onpaste = e=>{
      e.preventDefault();
      const value = e.clipboardData.getData("text/plain");
      const range = read();
      if (range && value) {
        const lines = clipboardRuns(e.clipboardData.getData("text/html"));
        act(()=>commit(range,replace(page.blocks,range,value,{lines})));
      }
    };
    host.onkeydown = e=>{
      if (e.isComposing || composing || e.target!==host) return;
      const key = e.key.toLowerCase(), command = e.ctrlKey || e.metaKey;
      const range = read();
      if (command && (key==="z" || key==="y")) {
        e.preventDefault();
        return key==="y" || e.shiftKey ? history(redo,undo) : history(undo,redo);
      }
      if (!range) return;
      if (e.altKey && ["arrowup","arrowdown"].includes(key)) {
        e.preventDefault();
        move(range,key==="arrowup"?-1:1,e.shiftKey);
      } else if (!compact && command && key==="/") {
        e.preventDefault();
        commands(range,false);
      } else if (command && key==="enter") {
        e.preventDefault();
        const index = ordered(range)[1][0]+1;
        const blocks = page.blocks.slice();
        blocks.splice(index,0,block());
        act(()=>commit(range,{blocks,range:caret(index)}));
      } else if (command && key==="a") {
        e.preventDefault();
        const j = +host.lastElementChild.dataset.index;
        restore({a:[+host.firstElementChild.dataset.index,0],b:[j,text(page.blocks[j]).length]});
      } else if (command && e.altKey && (compact?/^[078]$/:/^[0-9]$/).test(key)) {
        e.preventDefault();
        act(()=>commit(range,style(page.blocks,range,+key)));
      } else if (command && !e.altKey && ["b","i","e"].includes(key)) {
        e.preventDefault();
        act(()=>commit(range,mark(page.blocks,range,{b:"bold",i:"italic",e:"code"}[key])));
      } else if (key==="enter") {
        e.preventDefault();
        insert(range,"\n");
      } else if (!command && !e.altKey && ["delete","backspace"].includes(key)) {
        e.preventDefault();
        erase(range,key==="delete");
      }
    };
    // Let the IME own its temporary DOM until it commits a candidate.
    host.addEventListener("compositionstart",()=>{ composing = read(); });
    host.addEventListener("compositionend",e=>{
      const range = composing;
      composing = null;
      draw();
      if (range) {
        restore(range);
        if (e.data) insert(range,e.data);
      }
    });
    host.onbeforeinput = e=>{
      if (e.isComposing || composing || !e.cancelable) return;
      e.preventDefault();
      const type = e.inputType;
      const range = read(e.getTargetRanges()[0])??read();
      if (type==="historyUndo") return history(undo,redo);
      if (type==="historyRedo") return history(redo,undo);
      if (!range) return;
      if (type==="insertParagraph" || type==="insertLineBreak") insert(range,"\n");
      else if (type==="insertText" || type==="insertReplacementText") {
        const value = e.data??e.dataTransfer?.getData("text/plain");
        const current = page.blocks[range.a[0]];
        if (!compact && type==="insertText" && value==="/" && !current.content.length && current.kind!=="core.code" &&
            range.a[0]===range.b[0]) return commands(range,true);
        if (value!=null) insert(range,value,type==="insertText" && !value.includes("\n"));
      } else if (type.startsWith("delete")) erase(range,type.endsWith("Forward"));
      else if (type==="formatBold" || type==="formatItalic")
        act(()=>commit(range,mark(page.blocks,range,type==="formatBold"?"bold":"italic")));
    };
    host.oninput = e=>{
      if (composing || e.isComposing) return;
      // Restore the canonical DOM after an unsupported non-cancellable edit.
      draw();
      error.textContent = "Unsupported browser edit. Use plain text paste.";
    };
  }
  draw();
  function focus() {
    if (standalone) return body.querySelector(".flowHost")?.focus();
    if (lastRange && page.blocks[lastRange.b[0]] && editable(page.blocks[lastRange.b[0]])) restore(lastRange);
    else (body.querySelector(".writing")??title).focus();
  }
  function toggleWidget(w) {
    if(standalone)return;
    const blocks = page.blocks.slice();
    const index = blocks.findIndex(b=>b.kind===w.kind && b.version===1);
    const before = lastRange??caret(Math.max(0,blocks.findIndex(editable)));
    if (index<0) blocks.push({...block(),kind:w.kind});
    else blocks.splice(index,1);
    if (!blocks.length) blocks.push(block());
    const range = index>=0 && before.b[0]>index ? shiftRange(before,-1) : before;
    act(()=>commit(before,{blocks,range}));
  }
  syncBars();
  return {dispose,focus,refreshReferences,toggleWidget,redraw:()=>draw()};
}
