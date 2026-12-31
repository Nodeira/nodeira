import {glyph} from "./ui.js";
import {button} from "./explorer.js";
import {get,label,normalized,object} from "./plugin-model.js";

export function element(tag,content,css) {
  const node = document.createElement(tag);
  if (content!==undefined) node.textContent = content;
  if (css) node.className = css;
  return node;
}

export function modal(name) {
  const opener = document.activeElement;
  const rail = opener.closest("#pluginRail");
  const dialog = element("dialog",undefined,"pluginDialog");
  dialog.setAttribute("aria-label",name);
  const heading = element("div",undefined,"row");
  heading.append(element("h2",name),button("×",()=>dialog.close(),"Close "+name));
  dialog.append(heading);
  dialog.onclose = () => {
    dialog.remove();
    if (opener.isConnected || document.activeElement!==document.body) return;
    const current = rail && Array.from(rail.children).find(item=>item.title===opener.title);
    (current??document.querySelector(".pluginForm button:last-child")??
      document.querySelector("#content .writing")??document.getElementById("commands")).focus();
  };
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function settings(plugin,owner,publish) {
  const dialog = modal(plugin.name+" settings");
  const original = get(owner.data.pluginSettings,plugin.id)??{};
  const draft = structuredClone(plugin.rows);
  const labels = {moods:"Mood",fields:"Field",checkboxes:"Habit"};
  const body = element("div"), problem = element("p");
  problem.setAttribute("role","alert");
  dialog.append(element("p","Changes apply to this vault. Removing an item keeps its values on earlier pages."),body,problem);
  function draw() {
    body.replaceChildren();
    for (const [group,items] of Object.entries(draft)) {
      const section = element("section");
      const title = labels[group];
      section.append(element("strong",title+"s"));
      for (const [index,item] of items.entries()) {
        const row = element("div",undefined,"row setting");
        const input = element("input");
        input.setAttribute("aria-label",title+" "+(index+1));
        input.placeholder = title+" name";
        input.value = item.label;
        input.disabled = !!item.removed;
        input.oninput = () => { item.label = input.value; };
        row.append(input);
        if (group==="fields") {
          const type = element("select");
          type.setAttribute("aria-label","Field type "+(index+1));
          for (const t of ["text","checkbox","choice"]) type.add(new Option(t,t));
          type.value = item.type;
          type.disabled = !item.fresh || !!item.removed;
          type.onchange = () => {
            item.type = type.value;
            draw();
            body.querySelector('[aria-label="Field type '+(index+1)+'"]').focus();
          };
          row.append(type);
        }
        row.append(button(item.removed?"Restore":"Remove",()=>{
          if (item.fresh) items.splice(index,1);
          else item.removed = !item.removed;
          draw();
          const next = body.querySelector('[aria-label="'+title+' '+(index+1)+'"]');
          (next?.closest(".setting").querySelector("button")??body.querySelector('[data-add="'+group+'"]')).focus();
        },(item.removed?"Restore ":"Remove ")+title.toLowerCase()+" "+(index+1)));
        section.append(row);
        if (item.type==="choice") {
          const options = element("textarea");
          options.setAttribute("aria-label","Choices "+(index+1));
          options.placeholder = "One choice per line";
          options.value = (item.options??[]).join("\n");
          options.disabled = !!item.removed;
          options.oninput = () => { item.options = options.value.split("\n"); };
          section.append(options);
        }
      }
      const add = button("Add "+title.toLowerCase(),()=>{
        const next = {key:"custom_"+crypto.randomUUID(),label:"",removed:false,fresh:true,
          position:Math.max(-1,...items.map(f=>Number.isSafeInteger(f.position)?f.position:0))+1};
        if (group==="fields") next.type = "text";
        items.push(next);
        draw();
        body.querySelector('[aria-label="'+title+" "+items.length+'"]').focus();
      });
      add.dataset.add = group;
      section.append(add);
      body.append(section);
    }
  }
  function save() {
    try {
      const result = {...original};
      for (const [group,items] of Object.entries(draft)) {
        const overrides = {...get(original,group)};
        const reserved = group==="fields" ? ownerManifestFields() : [];
        const names = new Set(reserved.map(f=>normalized(f.label)));
        const limit = group==="moods" ? 32 : 12;
        for (const item of items) {
          const name = item.label.trim();
          if (!label(name)) throw Error("Each name must be 1–80 UTF-8 bytes without control characters.");
          if (!item.removed) {
            if (names.has(normalized(name))) throw Error("Duplicate name · "+name);
            names.add(normalized(name));
          }
          const prior = get(overrides,item.key);
          const base = plugin.rows[group].find(f=>f.key===item.key);
          if (base && name===base.label && !!base.removed===!!item.removed &&
              JSON.stringify(base.options)===JSON.stringify(item.options)) continue;
          const record = {...prior,label:name,position:item.position??0,removed:!!item.removed};
          if (group==="fields") {
            record.type = item.type;
            if (item.type==="choice") {
              const options = (item.options??[]).map(s=>s.trim()).filter(Boolean);
              if (!options.length || options.length>32 || !options.every(label) || options.some(s=>s.includes(",")) ||
                  new Set(options.map(normalized)).size!==options.length)
                throw Error("Enter 1–32 distinct choices without commas, one per line.");
              record.options = options;
            }
          }
          Object.defineProperty(overrides,item.key,{value:record,enumerable:true,configurable:true});
        }
        if (names.size>limit) throw Error("At most "+limit+" active "+(group==="moods"?"moods":"fields")+" are supported.");
        if (group==="moods" && !names.size) throw Error("Keep at least one mood.");
        if (Object.keys(overrides).length) result[group] = overrides;
      }
      const current = get(owner.data.pluginSettings,plugin.id)??{};
      if (JSON.stringify(current)!==JSON.stringify(original)) throw Error("Settings changed. Reopen settings to continue.");
      publish({...owner.data,pluginSettings:{...owner.data.pluginSettings,[plugin.id]:result}});
      dialog.close();
    } catch (error) { problem.textContent = error.message; }
  }
  function ownerManifestFields() { return plugin.manifest.fields??[]; }
  draw();
  const submit = button("Save settings",save);
  submit.className = "primary";
  const actions=element("div",undefined,"row dialogActions");
  const cancel=button("Cancel",()=>dialog.close());
  cancel.className="secondary";
  actions.append(cancel,submit);
  dialog.append(actions);
}

export function manager(owner,bundles,catalog,valid,publish,settingsFor) {
  const dialog = modal("Plugins");
  dialog.classList.add("pluginManager");
  const problem = element("p");
  problem.setAttribute("role","alert");
  dialog.append(element("p","Manage page plugins in "+owner.data.name+". Only declarative JSON manifests are accepted."));
  const disabled = new Set(owner.data.disabledPlugins??[]);
  function update(data) {
    try { publish(data); dialog.close(); }
    catch (error) { problem.textContent = error.message; }
  }
  function install(manifest) {
    if (!valid(manifest)) throw Error("Unsupported plugin or invalid fields and reports.");
    if (Object.hasOwn(catalog,manifest.id)) throw Error("This plugin ID is already installed.");
    update({...owner.data,pagePlugins:{...catalog,[manifest.id]:manifest}});
  }
  for (const [id,m] of Object.entries(catalog)) {
    const line = element("div",undefined,"row setting");
    const known = object(m) && id===m.id && valid(m);
    line.append(element("strong",known?m.name:id+" · unsupported"));
    if (known) {
      const settings = settingsFor(id);
      if (settings) line.append(button("Settings",()=>{dialog.close();settings();},"Settings for "+m.name));
      line.append(button(disabled.has(id)?"Enable":"Disable",()=>{
        if (disabled.has(id)) disabled.delete(id); else disabled.add(id);
        update({...owner.data,pagePlugins:catalog,disabledPlugins:[...disabled].sort()});
      },(disabled.has(id)?"Enable ":"Disable ")+m.name));
    }
    dialog.append(line);
  }
  for (const bundle of bundles) if (!Object.hasOwn(catalog,bundle.id))
    dialog.append(button("Install "+bundle.name,()=>install(bundle)));
  const picker = element("input");
  picker.type = "file";
  picker.accept = ".json,application/json";
  picker.setAttribute("aria-label","Plugin manifest");
  picker.hidden=true;
  const zone=button("",()=>picker.click(),"Choose plugin manifest");
  zone.className="manifestDrop";
  const description=element("strong","Drop a JSON manifest here or ");
  description.append(element("span","browse"));
  zone.append(glyph("upload"),description,element("small","One .json file · Up to 64 KiB"));
  async function readManifest(files) {
    if(zone.disabled||!files.length)return;
    problem.textContent="";
    zone.disabled=true;
    try {
      if(files.length!==1)throw Error("Choose one plugin manifest at a time.");
      const file=files[0];
      if(!/\.json$/i.test(file.name))throw Error("Choose a .json plugin manifest.");
      if (file.size>65536) throw Error("Manifest exceeds 64 KiB.");
      const manifest = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()));
      if (dialog.open) install(manifest);
    } catch (error) { problem.textContent = error.message; }
    finally {zone.disabled=false;}
  }
  picker.onchange=()=>{
    readManifest(Array.from(picker.files));
    picker.value="";
  };
  dialog.ondragover=event=>{
    event.preventDefault();
    if(event.dataTransfer.types.includes("Files")){
      event.dataTransfer.dropEffect="copy";
      zone.classList.add("dragging");
    }
  };
  dialog.ondragleave=event=>{
    if(!dialog.contains(event.relatedTarget))zone.classList.remove("dragging");
  };
  dialog.ondrop=event=>{
    event.preventDefault();
    event.stopPropagation();
    zone.classList.remove("dragging");
    readManifest(event.dataTransfer.files);
  };
  dialog.append(element("h3","Install from JSON"),picker,zone,problem);
}
