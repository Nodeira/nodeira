import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkedItem,checklistGroups,promoteItems} from '../web/tasks.js'
import {block,caret,replace,style} from '../web/block-model.js'

const item=({date='2026-03-07',frequency='daily',remindAt='2026-03-07T14:00:00Z'}={})=>({
 ...block('Check the mailbox'),kind:'core.check',props:{checked:false,nodeiraTask:{
  priority:'normal',date,frequency,anchor:date,remindAt,zone:'America/New_York'
 }}
})
test('repeat preserves local alert clock across DST and skips missed occurrences',()=>{
 const b=item()
 const next=checkedItem(b,true,new Date('2026-03-07T17:00Z'))
 assert.equal(next.props.checked,false)
 assert.equal(next.props.nodeiraTask.date,'2026-03-08')
 assert.equal(next.props.nodeiraTask.remindAt,'2026-03-08T13:00:00.000Z')
 assert.equal(checkedItem(b,true,new Date('2026-03-11T17:00Z')).props.nodeiraTask.date,'2026-03-12')
})
test('short months keep the original day and weekdays skip the weekend',()=>{
 const jan=item({date:'2027-01-31',frequency:'monthly',remindAt:''})
 const now=new Date('2027-01-01T17:00Z')
 const feb=checkedItem(jan,true,now)
 assert.equal(feb.props.nodeiraTask.date,'2027-02-28')
 assert.equal(checkedItem(feb,true,now).props.nodeiraTask.date,'2027-03-31')
 const friday=item({date:'2027-01-08',frequency:'weekdays',remindAt:''})
 assert.equal(checkedItem(friday,true,now).props.nodeiraTask.date,'2027-01-11')
})
test('only the original item stays promoted on Enter and converting to a paragraph removes metadata',()=>{
 const source=item()
 const split=replace([source],caret(0,17),'\n')
 assert.equal(split.blocks[0].props.nodeiraTask.priority,'normal')
 assert.equal(split.blocks[1].kind,'core.check')
 assert.equal(split.blocks[1].props.nodeiraTask,undefined)
 assert.equal(style([source],caret(0),0).blocks[0].props.nodeiraTask,undefined)
 const plain=block('Shopping')
 plain.kind='core.check';plain.props.checked=false
 assert.deepEqual(checkedItem(plain,true).props,{checked:true})
})

test('bulk promotion respects list boundaries, checked state and existing schedules',()=>{
 const check=(label,checked=false)=>({...block(label),kind:'core.check',props:{checked}})
 const blocks=[check('Milk',true),item(),check(' '),check('Bread'),block(''),check('Later')]
 const groups=checklistGroups(blocks)
 assert.deepEqual([...groups],[[0,[0,3]]])
 const next=promoteItems(blocks,groups.get(0),{priority:'high',frequency:'once',date:'2031-01-21',remindAt:'2031-01-20T10:00:00Z',zone:'UTC'})
 assert.equal(next[0].props.checked,true)
 assert.equal(next[0].props.nodeiraTask.priority,'high')
 assert.deepEqual(next[0].props.nodeiraTask,next[3].props.nodeiraTask)
 assert.equal(next[3].props.nodeiraTask.frequency,'once')
 for(const i of [1,2,4,5])assert.equal(next[i],blocks[i])
 assert.equal(blocks[0].props.nodeiraTask,undefined)
})
