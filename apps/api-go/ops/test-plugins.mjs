import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {configured,daysByDate,distribution,shift,valid,validDate,valueLabel} from "../web/plugin-model.js";

const bundle = name=>JSON.parse(readFileSync("../../packages/plugin-spec/bundled/"+name+".json"));
const journal = bundle("journal"), habits = bundle("habits");

test("only supported data and bounded daily reports can be installed",()=>{
  assert.ok(valid(journal) && valid(habits));
  const chart = {type:"chart",title:"Totals",days:7,fields:["walk"]};
  for (const change of [{script:"x"},{schedule:"note"},{apiVersion:1},{id:"tasks"},
    {views:[{...chart,days:32}]},{views:[{...chart,fields:["unknown"]}]},
    {fields:[...habits.fields,habits.fields[0]]},{fields:[{key:"date",label:"Date"}]},
    {fields:[{key:"walk",label:"Walk"}],views:[chart]}]) assert.equal(valid({...habits,...change}),false);
});

test("retired moods and custom fields preserve identities without importing unknown controls",()=>{
  const settings = {moods:{great:{label:"Excellent",removed:true}},fields:{
    other:{label:"Unexpected",type:"text"},custom_bad:{label:"Invalid",type:"choice",options:{}},
    custom_weather:{type:"text",label:"Weather",fresh:true},custom_more:{type:"text",label:" WEATHER " ,position:2}}};
  const {fields,review} = configured(journal,settings);
  assert.ok(review);
  assert.equal(fields.length,3);
  assert.equal(fields[2].key,"custom_weather");
  assert.equal(fields[2].fresh,undefined);
  assert.equal(valueLabel(fields[0],"great"),"Excellent (removed)");
  settings.moods.great.removed = false;
  assert.equal(valueLabel(configured(journal,settings).fields[0],"great"),"Excellent");
});

test("habit views use the visible keys and bound merged offline additions",()=>{
  const checkboxes = {walk:{removed:true}};
  for (let i=0;i<15;i++) checkboxes["custom_"+i] = {label:"Habit "+i,position:i};
  const plugin = configured(habits,{checkboxes});
  assert.ok(plugin.review);
  assert.equal(plugin.fields.length,12);
  for (const view of plugin.views) {
    assert.equal(view.fields.includes("walk"),false);
    assert.equal(view.fields.at(-1),"custom_8");
  }
});

test("statistics count one selected record per civil day within the month",()=>{
  const row = (id,date,mood)=>({id,data:{entry:{editor:{properties:{kindMeta:{date,mood}}}}}});
  assert.equal(validDate("2023-02-29"),false);
  assert.equal(shift("2024-03-01",-1),"2024-02-29");
  const days = daysByDate([row("a","2024-02-29","sad"),row("b","2024-02-29","great"),
    row("c","2024-03-01","great"),row("d","2024-02-30","great")],"b");
  assert.deepEqual(distribution(days,"2024-02",configured(journal).fields[0]),[["Great",["2024-02-29"]]]);
});
