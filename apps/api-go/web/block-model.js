// Go's validation encoder escapes line and paragraph separators even when
// HTML escaping is disabled. Count the same UTF-8 bytes before queuing a page.
export const pageLimit = 4*1024*1024;
export function pageBytes(page) {
  const json = JSON.stringify(page);
  return new TextEncoder().encode(json).length + 3*(json.match(/[\u2028\u2029]/g)?.length??0);
}

export const block = (text = "") => ({
  id: crypto.randomUUID(), kind: "core.paragraph", version: 1,
  props: {}, content: text ? [{type:"text",text}] : [], children: []
});

export const text = b => b.content.map(run => run.text ?? "").join("");
export const editable = b => b.version === 1 && !b.children.length &&
  ["core.paragraph","core.check","core.heading","core.bullet","core.code"].includes(b.kind) &&
  b.content.every(run => run.type === "text" && (run.marks??[]).every(m=>["bold","italic","code","strike","highlight-yellow","mint","amber","rose","blue"].includes(m)));

function slice(runs, from, to = Infinity) {
  let offset = 0;
  const out = [];
  for (const run of runs) {
    const part = run.text.slice(Math.max(0, from - offset), Math.max(0, to - offset));
    if (part) out.push({...run, text:part});
    offset += run.text.length;
  }
  return out;
}

// Browser offsets use UTF-16. Never split a grapheme, even across marked runs.
const segmenter = new Intl.Segmenter(undefined,{granularity:"grapheme"});
export function boundary(value,n,forward) {
  if (n<=0 || n>=value.length) return Math.max(0,Math.min(value.length,n));
  const {index,segment} = segmenter.segment(value).containing(n);
  return forward && n!==index ? index+segment.length : index;
}
export const caret = (i,n=0)=>({a:[i,n],b:[i,n]});
export function ordered({a,b}) {
  return a[0]<b[0] || a[0]===b[0] && a[1]<=b[1] ? [a,b] : [b,a];
}
export function selected(blocks,range) {
  const [[i,start],[j,end]] = ordered(range);
  const lines = blocks.slice(i,j+1).map((b,k)=>slice(b.content,k?0:start,i+k===j?end:undefined));
  return {lines,value:lines.map(content=>text({content})).join("\n")};
}

function compact(runs) {
  const out = [];
  const plain = run=>Object.keys(run).every(k=>["type","text","marks","link"].includes(k));
  for (const run of runs) {
    const prev = out.at(-1);
    if (prev && plain(run) && plain(prev) && prev.link===run.link &&
        JSON.stringify(prev.marks)===JSON.stringify(run.marks)) prev.text += run.text;
    else out.push({...run});
  }
  return out;
}

// Follow nodeira_document::ReplaceSpan. Only the changed blocks are copied.
export function replace(blocks,range,value,clipboard) {
  const [[i,start],[j,end]] = ordered(range);
  if (!blocks.slice(i,j+1).every(editable)) throw Error("This selection includes protected content.");
  const left = blocks[i], right = blocks[j];
  const before = slice(left.content,0,start), after = slice(right.content,end);
  value = value.replace(/\r\n?/g,"\n");
  const lines = i===j && left.kind==="core.code" ? [value] : value.split("\n");
  if (lines.length+blocks.length-(j-i+1)>10000) throw Error("A page can have up to 10,000 blocks.");
  const added = [{...left,content:before}];
  let formatted = clipboard?.lines;
  if (formatted && (formatted.length!==lines.length ||
      formatted.some((content,k)=>text({content})!==lines[k]))) formatted = undefined;
  if (formatted && left.kind!=="core.code") {
    for (const run of formatted[0]) before.push(run);
  } else if (lines[0]) {
    const inserted = {type:"text",text:lines[0]};
    // Typing inherits the surrounding style. Pasted text must never inherit
    // a link destination or formatting from the selection it replaced.
    if (!clipboard && i===j && lines.length===1) {
      const removed = slice(left.content,start,end)[0];
      const source = removed??before.at(-1)??after[0];
      if (source?.marks) inserted.marks = source.marks;
      if (source?.link && (removed || before.at(-1)?.link===source.link && after[0]?.link===source.link))
        inserted.link = source.link;
    }
    before.push(inserted);
  }
  for (let k=1;k<lines.length;k++) {
    const next = block(lines[k]);
    if (k===lines.length-1 && i!==j) {
      added.push({...right,content:next.content});
    } else {
      if (left.kind==="core.check") { next.kind = left.kind; next.props.checked = false; }
      if (left.kind==="core.bullet") {
        next.kind = left.kind;
        if (left.props.number) next.props.number=left.props.number+k;
      }
      if (["core.bullet","core.check"].includes(left.kind) && left.props.indent) next.props.indent=left.props.indent;
      added.push(next);
    }
    if (formatted && added[k].kind!=="core.code") added[k].content = compact(formatted[k]);
  }
  const last = added.at(-1);
  if (last.kind==="core.code" && after.some(r=>r.link || r.marks?.length))
    throw Error("Remove formatting before joining text into code.");
  const pos = text(last).length;
  if (formatted && last!==added[0]) added[0].content = compact(before);
  last.content = compact(last.content.concat(after));
  return {blocks:[...blocks.slice(0,i),...added,...blocks.slice(j+1)],
    range:caret(i+added.length-1,boundary(text(last),pos,true))};
}

export function mark(blocks,range,name,link) {
  const colors=["mint","amber","rose","blue"];
  const [[i,start],[j,end]] = ordered(range);
  const result = blocks.map((b,k)=>{
    if (k<i || k>j || b.kind==="core.code" || !editable(b)) return b;
    const from = k===i?start:0, to = k===j?end:text(b).length;
    if (from===to) return b;
    const middle = slice(b.content,from,to);
    const remove = middle.every(r=>r.marks?.includes(name));
    for (const r of middle) {
      if (name==="link") {
        if (link) r.link=link; else delete r.link;
        continue;
      }
      if (name==="clear") {delete r.marks;delete r.link;continue;}
      const marks = new Set(name==="code"?[]:r.marks);
      if (colors.includes(name)) for (const color of colors) marks.delete(color);
      marks.delete("code");
      if (remove) marks.delete(name);
      else marks.add(name);
      if (marks.size) r.marks = [...marks].sort();
      else delete r.marks;
    }
    return {...b,content:compact([...slice(b.content,0,from),...middle,...slice(b.content,to)])};
  });
  return {blocks:result,range};
}

export function style(blocks,range,digit) {
  const [[i],[j]] = ordered(range);
  const kind = "core."+["paragraph","heading","heading","heading","heading","heading","heading","check","bullet","code"][digit];
  const result = blocks.map((b,k)=>{
    if (k<i || k>j || !editable(b)) return b;
    const props = {...b.props};
    delete props.decoration;
    delete props.number;
    if (!["core.bullet","core.check"].includes(kind)) delete props.indent;
    if (kind!==b.kind) {
      if (b.kind==="core.code" && text(b).includes("\n")) throw Error("Keep multiline code in a code block.");
      if (kind==="core.code" && b.content.some(r=>r.link || r.marks?.length))
        throw Error("Remove formatting before converting to code.");
      if (b.kind==="core.check") {delete props.checked;delete props.nodeiraTask;}
      if (b.kind==="core.heading") delete props.level;
      if (kind==="core.check") props.checked = false;
    }
    if (kind==="core.heading") props.level = digit;
    return {...b,kind,props};
  });
  return {blocks:result,range};
}

// Number each contiguous list independently, resuming its parent after a sublist.
export function listNumbers(blocks) {
  const counters=[], result=[];
  for (const [i,b] of blocks.entries()) {
    const depth=Number.isInteger(b.props.indent)?Math.max(0,Math.min(6,b.props.indent)):0;
    if (b.kind!=="core.bullet" && b.kind!=="core.check") {counters.length=0;continue;}
    counters.length=depth+1;
    if (b.kind==="core.bullet" && b.props.number) result[i]=counters[depth]=(counters[depth]??0)+1;
    else counters[depth]=0;
  }
  return result;
}

export function decorate(blocks,range,action,value) {
  const [[start],[end]]=ordered(range);
  if (action==="ordered") blocks=style(blocks,range,8).blocks;
  if (["quote","callout"].includes(action)) blocks=style(blocks,range,0).blocks;
  return {range,blocks:blocks.map((b,i)=>{
    if (i<start || i>end || !editable(b)) return b;
    const props={...b.props};
    if (action==="ordered") props.number=1;
    else if (action==="language" && b.kind==="core.code") props.language=value;
    else if (action==="quote" || action==="callout") props.decoration=action;
    else if (["indent","outdent"].includes(action) && ["core.bullet","core.check"].includes(b.kind))
      props.indent=Math.max(0,Math.min(6,(Number(props.indent)||0)+(action==="indent"?1:-1)));
    else return b;
    return {...b,props};
  })};
}

export function isCanvasPage(page) {
  return page.properties.pageType==="canvas" && page.blocks.length===1 &&
    page.blocks[0].kind==="nodeira.canvas" && page.blocks[0].version===1 &&
    !page.blocks[0].content.length && !page.blocks[0].children.length;
}
