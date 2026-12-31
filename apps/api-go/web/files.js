import {pageBytes,pageLimit} from "./block-model.js";
import {block,text} from "./editor.js";
import {button} from "./explorer.js";

export async function prepare(file,vault,folder) {
  if (file.size > 64*1024*1024) throw Error("Files must be 64 MiB or smaller.");
  const name = file.name;
  const kind = /\.pdf$/i.test(name) ? "Pdf" : /\.(png|jpe?g|bmp|gif|webp)$/i.test(name) ? "Image" :
    /\.(md|markdown)$/i.test(name) ? "Markdown" : "Other";
  if (kind === "Markdown" && file.size > pageLimit) throw Error("Markdown exceeds 4 MiB.");
  // Copy the bytes now. A File handle can become invalid after a disk change.
  const bytes = await file.arrayBuffer();
  let source = "";
  if (kind === "Markdown") {
    try { source = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes); }
    catch { throw Error("Choose a UTF-8 Markdown file."); }
  }
  const editor = {schemaVersion:1,id:crypto.randomUUID(),title:name,properties:{},
    blocks:[block(source.replaceAll("\r\n","\n"))]};
  if (pageBytes(editor)>pageLimit) throw Error("Markdown exceeds the document size limit.");
  const entry = {editor,folder,file:{name,kind,crlf:source.includes("\r\n")}};
  return {data:{vault,entry},blob:new Blob([bytes],{type:"application/octet-stream"})};
}

export function download(blob,name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name.replace(/[\\/]/g,"_");
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}

// Recognize simple inline spans. Leave unsupported source visible and never
// interpret user HTML, fetch external images or execute embedded links.
function inline(line) {
  const runs = [];
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|(?<!!)\[([^\]]{1,512})\]\((https?:\/\/[^\s)]{1,2048})\)/g;
  let start = 0;
  for (const m of line.matchAll(pattern)) {
    if (runs.length > 10000) throw Error("Too many inline spans to convert.");
    if (m.index > start) runs.push({type:"text",text:line.slice(start,m.index)});
    const run = {type:"text",text:m[1]||m[2]||m[3]||m[4]};
    if (m[5]) {
      if (/^https?:\/\/[^/\s?#]+([/?#][^\s]*)?$/.test(m[5])) run.link = m[5];
      else run.text = m[0];
    } else run.marks = [m[1] ? "bold" : m[2] ? "italic" : "code"];
    runs.push(run);
    start = m.index + m[0].length;
  }
  if (start < line.length) runs.push({type:"text",text:line.slice(start)});
  return runs;
}

export function convert(source,report) {
  const blocks = [], lines = source.split("\n");
  for (let i=0;i<lines.length;i++) {
    let line = lines[i];
    if (!line.trim()) continue;
    if (blocks.length >= 10000) throw Error("Too many blocks to convert.");
    const item = block();
    const fence = line.match(/^```(.*)$/);
    if (fence) {
      const start = i;
      while (++i < lines.length && !/^```\s*$/.test(lines[i])) {}
      const closed = i < lines.length;
      if (!closed && report) report.fallback++;
      const code = block(lines.slice(start+Number(closed),i).join("\n"));
      code.kind = "core.code";
      code.props.language = closed ? fence[1].trim() : "markdown";
      blocks.push(code);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+/);
    const list = line.match(/^([-*+]|(\d{1,9})\.)\s+(?:\[([ xX])\]\s+)?/);
    if (heading) {
      item.kind = "core.heading";
      item.props.level = heading[1].length;
      line = line.slice(heading[0].length);
    } else if (list) {
      item.kind = list[3] ? "core.check" : "core.bullet";
      if (list[2]) item.props.number = Number(list[2]);
      if (list[3]) item.props.checked = list[3] !== " ";
      line = line.slice(list[0].length);
    } else if (/^(\s+|>|<|\||!\[)|~~/.test(line)) {
      if (report) report.fallback++;
      blocks.push({...block(line),kind:"core.code",props:{language:"markdown"}});
      continue;
    }
    item.content = inline(line);
    blocks.push(item);
  }
  if (pageBytes(blocks)>pageLimit-1024) throw Error("Converted note exceeds 4 MiB.");
  return blocks.length ? blocks : [block()];
}

export function preview(container,blocks) {
  container.replaceChildren();
  for (const b of blocks) {
    const line = document.createElement(b.kind === "core.heading" ? "h"+b.props.level :
      b.kind === "core.code" ? "pre" : "div");
    if (b.kind === "core.check") line.append(b.props.checked ? "☑ " : "☐ ");
    if (b.kind === "core.bullet") line.append(b.props.number ? b.props.number+". " : "• ");
    for (const run of b.content) {
      const tag = run.link ? "u" : ({bold:"strong",italic:"em",code:"code"})[run.marks?.[0]] ?? "span";
      const node = document.createElement(tag);
      node.textContent = run.text;
      if (run.link) node.title = run.link;
      line.append(node);
    }
    container.append(line);
  }
}

function markdown(root,actions,entry,save,create,problem) {
  const page = entry.editor, b = page.blocks[0];
  if (page.blocks.length !== 1 || b.kind !== "core.paragraph" || b.version !== 1 || b.children.length ||
      b.content.some(r => r.type !== "text" || Object.keys(r).some(k => !["type","text"].includes(k)))) {
    problem.textContent = "Unrecognized Markdown structure. Download the original to inspect it.";
    return;
  }
  const source = document.createElement("textarea"), render = document.createElement("article");
  source.setAttribute("aria-label","Markdown source");
  source.value = text(b);
  source.rows = 14;
  source.readOnly = !!entry.trashed;
  render.hidden = true;
  source.oninput = () => {
    const old = b.content;
    b.content = block(source.value).content;
    if (pageBytes(page)>pageLimit) {
      b.content = old;
      source.value = text(b);
      problem.textContent = "Edit exceeds 4 MiB. The previous version was retained.";
      return;
    }
    problem.textContent = "";
    save();
  };
  const toggle = button("Preview",() => {
    if (!source.hidden) {
      try { preview(render,convert(source.value)); }
      catch (error) { problem.textContent = error.message; return; }
    }
    render.hidden = !render.hidden;
    source.hidden = !source.hidden;
    toggle.textContent = source.hidden ? "Source" : "Preview";
    if (!source.hidden) source.focus();
  });
  const copy = button("Convert to note",() => {
    try { create(convert(source.value)); }
    catch (error) { problem.textContent = error.message; }
  });
  copy.disabled = !!entry.trashed;
  actions.append(toggle,copy,button("Download Markdown",() =>
    download(new Blob([entry.file.crlf ? source.value.replaceAll("\n","\r\n") : source.value]),entry.file.name)));
  root.append(source,render);
}

export function fileView(root,book,row,save,create) {
  const entry = row.data.entry, file = entry.file;
  const panel = document.createElement("div");
  panel.className = "file";
  panel.innerHTML = '<h1></h1><div class="row"></div><p role="status"></p><div role="alert"></div>';
  root.append(panel);
  panel.querySelector("h1").textContent = entry.editor.title || file.name;
  const actions = panel.querySelector(".row"), detail = panel.querySelector("p");
  const problem = panel.querySelector("[role=alert]");
  const original = button("Download original",() => download(bytes,file.name));
  original.disabled = true;
  actions.append(original);
  if (file.kind === "Markdown") markdown(panel,actions,entry,save,create,problem);
  let bytes, url;
  async function load() {
    detail.replaceChildren("Opening original…");
    try {
      bytes = await book.original(row.id);
    } catch {
      if (panel.isConnected) detail.replaceChildren("Original unavailable. ",button("Retry",load));
      return;
    }
    if (!panel.isConnected) return;
    original.disabled = false;
    detail.textContent = file.name+" · "+bytes.size.toLocaleString()+" bytes · Available offline";
    if (file.kind === "Image") {
      const frame = document.createElement("div"), img = document.createElement("img");
      const zoom = document.createElement("input");
      zoom.type = "range";
      zoom.min = 25; zoom.max = 300; zoom.value = 100;
      zoom.setAttribute("aria-label","Zoom");
      zoom.oninput = () => { img.style.width = zoom.value+"%"; };
      actions.append(zoom);
      frame.className = "picture";
      img.alt = file.name;
      img.onerror = () => { problem.textContent = "Image preview unavailable."; };
      img.src = url = URL.createObjectURL(bytes.slice(0,bytes.size,"application/octet-stream"));
      frame.append(img);
      panel.append(frame);
    } else if (file.kind === "Pdf") {
      const header = await bytes.slice(0,5).text();
      if (!panel.isConnected) return;
      if (header !== "%PDF-" || !navigator.pdfViewerEnabled) {
        problem.textContent = "PDF preview unavailable. Download the original to open it.";
        return;
      }
      const frame = document.createElement("iframe");
      frame.title = file.name;
      frame.src = url = URL.createObjectURL(bytes.slice(0,bytes.size,"application/pdf"));
      panel.append(frame);
    }
  }
  load();
  return () => { if (url) URL.revokeObjectURL(url); };
}
