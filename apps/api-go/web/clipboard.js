// Only transfer visible text and supported inline formatting. IDs, properties
// and extension fields stay in the vault.
export function webLink(raw) {
  if (!raw || !/^https?:\/\/[^/\s?#]+([/?#][^\s]*)?$/.test(raw) || /[\\\x00-\x1f]|%(?![0-9a-f]{2})/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url.href;
  } catch { /* Leave invalid links as text. */ }
}

export function clipboardHTML(lines) {
  const root = document.createElement("div");
  for (const runs of lines) {
    const row = document.createElement("div");
    root.append(row);
    for (const run of runs) {
      let node = document.createTextNode(run.text);
      for (const [mark,tag] of [["bold","strong"],["italic","em"],["code","code"],["strike","s"],["highlight-yellow","mark"]]) {
        if (!run.marks?.includes(mark)) continue;
        const parent = document.createElement(tag);
        parent.append(node);
        node = parent;
      }
      const color=run.marks?.find(m=>["mint","amber","rose","blue"].includes(m));
      if(color) {
        const parent=document.createElement("span");
        parent.dataset.nodeiraColor=color;
        parent.append(node);
        node=parent;
      }
      const link = webLink(run.link);
      if (link) {
        const parent = document.createElement("a");
        parent.href = link;
        parent.append(node);
        node = parent;
      }
      row.append(node);
    }
    if (!runs.length) row.append(document.createElement("br"));
  }
  return root.innerHTML;
}

// Parse in an inert template. Never mount, clone or use the supplied markup
// for rendering. replace() compares every line with the plain clipboard.
export function clipboardRuns(html) {
  if (!html || html.length>4*1024*1024) return;
  const template = document.createElement("template");
  template.innerHTML = html;
  const lines = [[]];
  let formatted = false, nodes = 0, endRow = false;
  function newline() {
    lines.push([]);
    endRow = false;
  }
  function visit(node,depth,bold=false,italic=false,code=false,link,extra=[]) {
    if (++nodes>50000 || depth>64 || lines.length>10000) return false;
    if (node.nodeType===Node.COMMENT_NODE) return true;
    if (node.nodeType===Node.TEXT_NODE) {
      if (endRow) newline();
      const parts = node.data.split("\n");
      if (lines.length+parts.length>10001) return false;
      for (const [i,text] of parts.entries()) {
        if (i) newline();
        if (!text) continue;
        const run = {type:"text",text};
        if (link) run.link = link;
        if (code) run.marks = ["code"];
        else if (bold || italic) run.marks = bold ? (italic ? ["bold","italic"] : ["bold"]) : ["italic"];
        if (!code && extra.length) run.marks=[...new Set([...(run.marks??[]),...extra])].sort();
        if (link || run.marks) formatted = true;
        lines.at(-1).push(run);
      }
      return true;
    }
    const tag = node.nodeName;
    const row = ["P","DIV","LI","PRE","H1","H2","H3","H4","H5","H6"].includes(tag);
    if (tag==="BR") {
      if (!lines.at(-1).length && node.parentNode.childNodes.length===1) return true;
      newline();
      return true;
    }
    if (!row && !["#document-fragment","SPAN","STRONG","B","I","EM","CODE","A","UL","OL","S","DEL","STRIKE","MARK"].includes(tag)) return false;
    if (row && (endRow || lines.at(-1).length)) newline();
    if (tag==="A") link = webLink(node.getAttribute("href"));
    const weight = node.style?.fontWeight;
    bold ||= tag==="B" || tag==="STRONG" || weight==="bold" || Number(weight)>=600;
    italic ||= tag==="I" || tag==="EM" || node.style?.fontStyle==="italic";
    code ||= tag==="CODE";
    if (["S","DEL","STRIKE"].includes(tag)) extra=[...extra,"strike"];
    if (tag==="MARK") extra=[...extra,"highlight-yellow"];
    const color=node.dataset?.nodeiraColor;
    if (["mint","amber","rose","blue"].includes(color)) extra=[...extra,color];
    for (const child of node.childNodes) {
      if (!visit(child,depth+1,bold,italic,code,link,extra)) return false;
    }
    if (row) endRow = true;
    return true;
  }
  if (visit(template.content,0) && formatted) return lines;
}
