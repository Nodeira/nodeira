import {rail} from "./ui.js";
import {pageBytes,pageLimit} from "./block-model.js";
import bundles from "./bundled.js";
import {button,treeModel} from "./explorer.js";
import {block} from "./editor.js";
import {namedId} from "./commands.js";
import {element,modal,settings,manager} from "./plugin-settings.js";
import {configured,daysByDate,distribution,get,journal,object,shift,today,valid,validDate,valueLabel,bytes} from "./plugin-model.js";

const bundledJournal = bundles.find(m=>m.id===journal);
const meta = row => row?.data.entry?.editor.properties.kindMeta;
const pluginId = row => row?.data.entry?.editor.properties.pluginId;
const catalogFor = data => data.pagePlugins??{[journal]:bundledJournal};
const isDisabled = (data,id) => Array.isArray(data.disabledPlugins) && data.disabledPlugins.includes(id);
function definition(owner,id) {
  const m = get(catalogFor(owner.data),id);
  if (m?.id!==id || !valid(m)) return;
  return {...configured(m,get(owner.data.pluginSettings,id)),manifest:m};
}
function records(book,owner,id,includeHidden=false) {
  const tree = treeModel(owner.data.folders);
  return [...book.rows.values()].filter(row=>{
    const e = row.data.entry;
    return row.data.vault===owner.id && e && !e.file && pluginId(row)===id &&
      (includeHidden || (!e.trashed && !tree.hidden(e.folder)));
  });
}
function notified(action) {
  return async () => {
    try { await action(); }
    catch (error) {
      const dialog = modal("Plugin unavailable");
      dialog.append(element("p",error.message));
    }
  };
}

function context(book,owner,refresh,openPage) {
  const version = JSON.stringify([owner.data.pagePlugins,owner.data.disabledPlugins,owner.data.pluginSettings]);
  function check() {
    if (book.rows.get(owner.id)!==owner || owner.conflict ||
        version!==JSON.stringify([owner.data.pagePlugins,owner.data.disabledPlugins,owner.data.pluginSettings]))
      throw Error("Vault changed. Reopen the plugin to continue.");
  }
  function publish(data) {
    check();
    if (bytes(JSON.stringify(data))>6*1024*1024) throw Error("Vault settings exceed 6 MiB.");
    book.edit(data);
    refresh();
  }
  function settingsFor(id) {
    const plugin = definition(owner,id);
    if (plugin && Object.keys(plugin.rows).length) return () => settings(plugin,owner,publish);
  }
  async function open(plugin,date) {
    check();
    const daily = plugin.schedule==="daily";
    if (daily && !validDate(date)) throw Error("Choose a valid date.");
    const vault = owner.id;
    const id = daily ? await namedId(vault,plugin.id+"/"+date) : crypto.randomUUID();
    const folderId = await namedId(vault,plugin.id+"/folder");
    const blocks = (plugin.template??"").split("\n").map(value=>block(value));
    if (daily) {
      for (let i=0;i<blocks.length;i++) blocks[i].id = await namedId(id,i ? "body/"+i : "body");
    }
    check();
    const tree = treeModel(owner.data.folders);
    const existing = daily && records(book,owner,plugin.id,true).find(row=>meta(row)?.date===date);
    if (existing) {
      if (existing.data.entry.trashed || tree.hidden(existing.data.entry.folder))
        throw Error("This day is in Trash. Restore the entry or its folder first.");
      return openPage(existing.id);
    }
    if (book.rows.has(id)) throw Error("The daily page ID is already in use.");
    const folder = owner.data.folders.find(f=>f.id===folderId || (!f.parent && f.name===plugin.folder));
    if (folder && tree.hidden(folder.id)) throw Error("Restore the plugin folder from Trash first.");
    const editor = {id,schemaVersion:1,title:daily?plugin.name+" · "+date:plugin.name,blocks,
      properties:{pluginId:plugin.id,kind:plugin.id===journal?"journal":plugin.id,kindMeta:daily?{date}:{}}};
    if (pageBytes(editor)>pageLimit) throw Error("Template exceeds the page size limit.");
    if (!folder) {
      const folders = [...owner.data.folders,{id:folderId,parent:null,name:plugin.folder}];
      const data = {...owner.data,folders};
      if (bytes(JSON.stringify(data))>6*1024*1024) throw Error("Vault layout exceeds 6 MiB.");
      book.edit(data);
    }
    book.edit({vault,entry:{folder:folder?.id??folderId,file:null,editor}});
    openPage(id);
  }
  const manage = () => manager(owner,bundles,catalogFor(owner.data),valid,publish,settingsFor);
  return {open,settingsFor,manage};
}

function bar(label,count,total,action) {
  const row = action ? button("",action,label+" · "+count) : element("div");
  row.className = "statBar";
  const meter = element("progress");
  meter.max = Math.max(total,1);
  meter.value = count;
  meter.setAttribute("aria-label",label+" count");
  row.append(element("span",label),meter,element("span",action?String(count):count+" / "+total));
  return row;
}

function calendar(book,owner,plugin,selected,actions,stats=false) {
  const dialog = modal(plugin.name);
  dialog.classList.add("calendar");
  const current = book.rows.get(selected);
  const day = pluginId(current)===plugin.id && validDate(meta(current)?.date) ? meta(current).date : today();
  let month = day.slice(0,7)+"-01", cursor = day, filter, field = plugin.fields[0];
  const start = element("div",undefined,"row"), body = element("section");
  function jump(date) {
    dialog.close();
    notified(()=>actions.open(plugin,date))();
  }
  const go = button("Today",()=>jump(today()));
  go.className = "primary";
  start.append(go);
  if (plugin.id===journal && field) {
    const toggle = button("Journal stats",()=>{
      stats = !stats;
      toggle.setAttribute("aria-pressed",stats);
      filter = undefined;
      draw();
    });
    toggle.setAttribute("aria-pressed",stats);
    start.append(toggle);
  }
  const configure = actions.settingsFor(plugin.id);
  if (configure) start.append(button("Settings",()=>{dialog.close();configure();}));
  dialog.append(start,body);
  function navigate(delta) {
    const next = shift(month,0,delta);
    if (validDate(next)) month = next;
    cursor = month.startsWith(day.slice(0,7))?day:month;
    filter = undefined;
    draw();
    body.querySelector(delta<0?".month button:first-child":".month button:last-child").focus();
  }
  function draw() {
    const days = daysByDate(records(book,owner,plugin.id),selected);
    const heading = element("div",undefined,"row month");
    heading.append(button("‹",()=>navigate(-1),"Previous month"),
      element("strong",new Date(month).toLocaleDateString(undefined,{year:"numeric",month:"long",timeZone:"UTC"})),
      button("›",()=>navigate(1),"Next month"));
    body.replaceChildren(heading);
    const grid = element("div",undefined,"monthGrid");
    body.append(grid);
    for (const name of ["Mo","Tu","We","Th","Fr","Sa","Su"]) grid.append(element("span",name));
    const offset = (new Date(month).getUTCDay()+6)%7;
    for (let i=0;i<offset;i++) grid.append(element("span"));
    const counts = stats && field ? distribution(days,month.slice(0,7),field) : [];
    const matching = counts.find(([name])=>name===filter)?.[1];
    const logged = [];
    for (let i=0;i<31;i++) {
      const date = shift(month,i);
      if (!date.startsWith(month.slice(0,7))) break;
      const exists = days.has(date);
      const cell = button(String(i+1),()=>jump(date),(exists?"Open ":"Add ")+date);
      cell.dataset.day = date;
      cell.tabIndex = cursor===date?0:-1;
      cell.onfocus = ()=>{
        grid.querySelector('[tabindex="0"]')?.setAttribute("tabindex","-1");
        cell.tabIndex = 0;
        cursor = date;
      };
      cell.onkeydown = e=>{
        const delta = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];
        if (!delta) return;
        e.preventDefault();
        const next = shift(date,delta);
        if (!validDate(next)) return;
        if (next.slice(0,7)!==month.slice(0,7)) {
          month = next.slice(0,7)+"-01";
          cursor = next;
          filter = undefined;
          draw();
        }
        body.querySelector('[data-day="'+next+'"]').focus();
      };
      if (exists) { cell.classList.add("logged"); logged.push(date); }
      if (date===day) cell.setAttribute("aria-current","date");
      if (matching?.includes(date)) cell.classList.add("match");
      grid.append(cell);
    }
    if (stats && field) {
      const selector = element("select");
      selector.setAttribute("aria-label","Chart field");
      for (const f of plugin.fields) selector.add(new Option(f.label,f.key));
      selector.value = field.key;
      selector.onchange = () => {
        field = plugin.fields.find(f=>f.key===selector.value);
        filter = undefined;
        draw();
        body.querySelector("select").focus();
      };
      body.append(selector);
      for (const [index,[name,dates]] of counts.entries()) {
        const item = bar(name,dates.length,logged.length,()=>{
          filter = filter===name ? undefined : name;
          draw();
          body.querySelectorAll(".statBar")[index]?.focus();
        });
        item.setAttribute("aria-pressed",String(filter===name));
        body.append(item);
      }
      if (!counts.length) body.append(element("p","No values recorded this month."));
    }
    const list = element("div",undefined,"dayList");
    for (const date of [...(matching??logged)].reverse()) {
      const row = days.get(date);
      const value = field && valueLabel(field,get(meta(row),field.key));
      list.append(button(date+(value?" · "+value:""),()=>jump(date)));
    }
    body.append(list);
  }
  draw();
}

export function pluginRail(book,owner,selected,refresh,openPage) {
  const tools=[];
  const commands = [];
  if (!owner) { rail.set([]);return commands; }
  const actions = context(book,owner,refresh,openPage);
  function tool(icon,label,name,run) {
    tools.push({icon,label,name,run});
    commands.push({label:name,run,icon,section:"Plugins"});
  }
  for (const id of Object.keys(catalogFor(owner.data))) {
    const p = definition(owner,id);
    if (!p || isDisabled(owner.data,id)) continue;
    const daily = p.schedule==="daily";
    const create = notified(()=>actions.open(p,today()));
    tool(p.id==="nodeira-habits"?"tasks":p.icon,p.id==="nodeira-habits"?"Habits":p.name,p.name,()=>{
      if (daily) return calendar(book,owner,p,selected,actions);
      const dialog = modal(p.name);
      dialog.append(button("New "+p.name,()=>{dialog.close();create();}));
      const list = element("div",undefined,"dayList");
      for (const row of records(book,owner,id)) list.append(button(row.data.entry.editor.title||p.name,()=>{
        dialog.close();
        openPage(row.id);
      }));
      dialog.append(list);
    });
    commands.push({label:(daily?"Open today · ":"New ")+p.name,run:create,icon:daily?"calendar":"tasks",section:"Plugins"});
    if (p.id===journal && daily && p.fields.length)
      commands.push({label:"Journal stats",run:()=>calendar(book,owner,p,selected,actions,true),icon:"chart",section:"Plugins"});
  }
  tool("settings","Plugins","Plugins",actions.manage);
  rail.set(tools);
  return commands;
}

function reports(panel,book,owner,plugin,row,open) {
  const date = meta(row)?.date;
  panel.replaceChildren();
  if (!plugin.views.length || !validDate(date)) return;
  const days = daysByDate(records(book,owner,plugin.id),row.id);
  for (const view of plugin.views) {
    const fields = view.fields.map(key=>plugin.fields.find(f=>f.key===key));
    const dates = Array.from({length:view.days},(_,i)=>shift(date,-i));
    const section = element("section");
    section.append(element("strong",view.title));
    if (view.type==="chart") {
      for (const f of fields) {
        const count = dates.filter(day=>get(meta(days.get(day)),f.key)===true).length;
        section.append(bar(f.label,count,view.days));
      }
    } else {
      const table = element("table"), head = table.createTHead().insertRow();
      for (const name of ["Date",...fields.map(f=>f.label)]) head.append(element("th",name));
      const body = table.createTBody();
      for (const day of dates) {
        const tr = body.insertRow(), entry = days.get(day);
        tr.insertCell().append(button(day,notified(()=>open(plugin,day))));
        for (const field of fields) {
          const value = get(meta(entry),field.key);
          tr.insertCell().textContent = !entry?"—":field.type==="checkbox"?(value===true?"✓":"○"):valueLabel(field,value)||"—";
        }
      }
      section.append(table);
    }
    panel.append(section);
  }
}

export function pluginForm(root,book,owner,row,refresh,openPage,save) {
  const id = pluginId(row);
  if (!id || row.data.entry.trashed) return;
  const plugin = definition(owner,id);
  const panel = element("section",undefined,"pluginForm");
  root.querySelector("#title").after(panel);
  const data = meta(row);
  if (!plugin || isDisabled(owner.data,id) || !object(data)) {
    panel.textContent = "Plugin fields unavailable · saved metadata retained";
    return;
  }
  const actions = context(book,owner,refresh,openPage);
  const header = element("div",undefined,"row");
  header.append(element("strong",plugin.name));
  if (plugin.schedule==="daily") header.append(button(validDate(data.date)?data.date:"Calendar",
    ()=>calendar(book,owner,plugin,row.id,actions)));
  const configure = actions.settingsFor(id);
  if (configure) header.append(button("Settings",configure));
  panel.append(header);
  if (plugin.review) panel.append(element("p","Review duplicate or hidden fields in Settings."));
  const fields = element("div",undefined,"pluginFields"), output = element("div",undefined,"reports");
  panel.append(fields);
  root.append(output);
  const update = () => reports(output,book,owner,plugin,row,actions.open);
  for (const field of plugin.fields) {
    const value = get(data,field.key);
    const label = element("label");
    const checkbox = field.type==="checkbox";
    const choice = field.type==="choice" || field.choices.length>0;
    const control = element(choice?"select":"input");
    control.setAttribute("aria-label",field.label);
    if (checkbox) {
      control.type = "checkbox";
      control.checked = value===true;
      label.append(control,field.label);
    } else {
      if (choice) {
        control.add(new Option("Choose…",""));
        for (const opt of field.choices) control.add(new Option(opt.label,opt.key));
        if (value && !field.choices.some(opt=>opt.key===value)) {
          const prior = new Option(valueLabel(field,value),value);
          prior.disabled = true;
          control.add(prior);
        }
        control.disabled = !field.choices.length;
      }
      control.value = typeof value==="string" ? value : "";
      label.append(field.label,control);
    }
    if (value!==undefined && typeof value!==(checkbox?"boolean":"string")) control.disabled = true;
    control.oninput = () => {
      if (book.rows.get(row.id)!==row || row.conflict || !panel.isConnected) return;
      const old = get(data,field.key);
      Object.defineProperty(data,field.key,{value:checkbox?control.checked:control.value,enumerable:true,configurable:true,writable:true});
      if (pageBytes(row.data.entry.editor)>pageLimit) {
        if (old===undefined) delete data[field.key]; else data[field.key] = old;
        refresh();
        return;
      }
      save();
      update();
    };
    fields.append(label);
  }
  update();
  return update;
}
