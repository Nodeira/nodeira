// Shared v1/v2 semantics. Manifests describe data and never supply code or HTML.
export const journal = "nodeira-journal";
export const object = value => value!==null && typeof value==="object" && !Array.isArray(value);
export const get = (obj,key) => obj && Object.hasOwn(obj,key) ? obj[key] : undefined;
export const bytes = value => new TextEncoder().encode(value).length;
export const label = value => typeof value==="string" && value.trim().length>0 &&
  !/[\x00-\x1f\x7f-\x9f]/.test(value) && bytes(value)<=80;
const key = value => typeof value==="string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const only = (obj,keys) => object(obj) && Object.keys(obj).every(k=>keys.includes(k));
const icons = ["folder","home","flag","code","calendar","star","image","layers","list","pin","success","file"];

export function valid(m) {
  if (!only(m,["apiVersion","id","name","folder","schedule","icon","fields","template","views"]) ||
      ![1,2].includes(m.apiVersion) || !key(m.id) || ["tasks","stats"].includes(m.id) ||
      !label(m.name) || !label(m.folder) || !icons.includes(m.icon) || !["daily","note"].includes(m.schedule) ||
      bytes(JSON.stringify(m))>65536) return false;
  const {template="",fields=[],views=[]} = m;
  if (typeof template!=="string" || template.split("\n").length>10000 ||
      !Array.isArray(fields) || fields.length>12 || !Array.isArray(views) || views.length>4 ||
      (m.apiVersion===1 && "views" in m) || (views.length && m.schedule!=="daily")) return false;
  const keys = new Map();
  for (const f of fields) {
    if (!only(f,["key","label","type","options"]) || !key(f.key) || f.key==="date" ||
        keys.has(f.key) || !label(f.label) || ("type" in f && (m.apiVersion!==2 || f.type!=="checkbox")) ||
        ("options" in f && (!Array.isArray(f.options) || f.options.length>(f.type ? 0 : 32) ||
          !f.options.every(label)))) return false;
    keys.set(f.key,f);
  }
  return views.every(v=>only(v,["type","title","days","fields"]) && label(v.title) &&
    ["chart","table"].includes(v.type) && Number.isInteger(v.days) && v.days>=1 && v.days<=31 &&
    Array.isArray(v.fields) && v.fields.length>0 && new Set(v.fields).size===v.fields.length &&
    v.fields.every(k=>keys.has(k) && (v.type!=="chart" || keys.get(k).type==="checkbox")));
}

export function today(date = new Date()) {
  return [String(date.getFullYear()).padStart(4,"0"),String(date.getMonth()+1).padStart(2,"0"),
    String(date.getDate()).padStart(2,"0")].join("-");
}
export function validDate(value) {
  if (typeof value!=="string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value+"T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0,10)===value;
}
export function shift(day,days,months=0) {
  const date = new Date(day+"T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth()+months);
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}
export const normalized = value => value.trim().toLowerCase();
const options = values => (values??[]).map(label=>({label,key:label.toLowerCase()}));
export function groups(m,settings) {
  const fields = m.fields??[];
  const groups = {};
  if (m.id===journal && fields.some(f=>f.key==="mood" && f.options?.length)) {
    groups.moods = options(fields.find(f=>f.key==="mood").options);
    groups.fields = [];
  } else if (m.apiVersion===2 && fields.length && fields.every(f=>f.type==="checkbox")) {
    groups.checkboxes = fields.map(({key,label})=>({key,label,type:"checkbox"}));
  }
  for (const [group,defaults] of Object.entries(groups)) {
    const overrides = get(settings,group)??{};
    const keys = new Set(defaults.map(f=>f.key));
    const items = defaults.map((f,position)=>{
      const prior = get(overrides,f.key);
      return {...f,position,label:label(prior?.label)?prior.label:f.label,removed:prior?.removed===true,builtin:true};
    });
    const custom = [];
    if (object(overrides)) for (const [k,v] of Object.entries(overrides)) {
      if (!k.startsWith("custom_") || keys.has(k) || !key(k) || !object(v) || !label(v.label)) continue;
      const item = {key:k,label:v.label,removed:v.removed===true,builtin:false,
        position:Number.isSafeInteger(v.position) && v.position>=0 ? v.position : 0};
      if (group==="fields") {
        if (!["text","checkbox","choice"].includes(v.type)) continue;
        item.type = v.type;
        if (item.type==="choice") {
          if (!Array.isArray(v.options) || !v.options.every(label)) continue;
          item.options = v.options;
        }
      }
      custom.push(item);
    }
    custom.sort((a,b)=>a.position-b.position || (a.key<b.key?-1:1));
    groups[group] = [...items,...custom];
  }
  return groups;
}

export function configured(m,settings) {
  const base = m.fields??[], rows = groups(m,settings);
  let review = false;
  function active(list,limit,reserved=[]) {
    const names = new Set(reserved.map(f=>normalized(f.label)));
    return list.filter(f=>{
      if (f.removed) return false;
      const name = normalized(f.label);
      if (names.has(name) || names.size>=limit) { review = true; return false; }
      names.add(name);
      return true;
    });
  }
  let fields = base.map(f=>({...f,choices:options(f.options)}));
  let views = m.views??[];
  if (rows.moods) {
    const mood = fields.find(f=>f.key==="mood");
    mood.choices = active(rows.moods,32);
    mood.retired = rows.moods;
    mood.type = "choice";
    if (!mood.choices.length) review = true;
    const builtin = new Set(base.map(f=>f.key));
    const extra = active(rows.fields,12,base).filter(f=>!builtin.has(f.key) && f.key!=="date");
    fields.push(...extra.map(f=>({...f,choices:options(f.options)})));
  } else if (rows.checkboxes) {
    fields = active(rows.checkboxes,12).map(f=>({...f,type:"checkbox",choices:[]}));
    views = views.map(v=>({...v,fields:[...v.fields.filter(k=>fields.some(f=>f.key===k)),
      ...fields.filter(f=>!f.builtin).map(f=>f.key)]})).filter(v=>v.fields.length);
  }
  return {...m,fields,views,review,rows};
}

export function valueLabel(field,value) {
  if (field.type==="checkbox") return value===true ? "Yes" : value===false ? "No" : "";
  if (typeof value!=="string" || !value.trim()) return "";
  if (field.type!=="choice" && !field.choices.length) return value.trim();
  return field.choices.find(o=>o.key===value)?.label ??
    (field.retired?.find(o=>o.key===value)?.label??value)+" (removed)";
}

export function daysByDate(entries,selected) {
  const result = new Map();
  for (const row of entries) {
    const date = row.data.entry.editor.properties.kindMeta?.date;
    if (validDate(date) && (!result.has(date) || selected===row.id)) result.set(date,row);
  }
  return result;
}
export function distribution(days,month,field) {
  const stats = new Map();
  for (const [date,row] of days) {
    if (date.slice(0,7)!==month) continue;
    const value = valueLabel(field,get(row.data.entry.editor.properties.kindMeta,field.key));
    if (!value) continue;
    if (!stats.has(value)) stats.set(value,[]);
    stats.get(value).push(date);
  }
  return [...stats].sort((a,b)=>b[1].length-a[1].length || a[0].localeCompare(b[0]));
}
