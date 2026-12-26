'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {indexParagraphs,matchesInParagraphs,nextMatch}=require('./web/reader-core.js')

test('chapter and full-text search use the original paragraph across punctuation',()=>{
 const paragraphs=[...indexParagraphs(['风起。雨落！','风起。雨停！'])]
 assert.deepEqual(paragraphs.map(p=>p.parts),[['风起。','雨落！'],['风起。','雨停！']])
 const hits=[...matchesInParagraphs(paragraphs,'。雨')]
 assert.deepEqual(hits.map(h=>h.i),[0,2])
 assert.ok(hits.every(h=>h.text.slice(h.index,h.index+2)==='。雨'))
 assert.equal(nextMatch(paragraphs,'。雨',0),2)
 assert.equal(nextMatch(paragraphs,'。雨',2),0)
 assert.equal(nextMatch(paragraphs,'雨落',0),1)
 assert.equal(nextMatch(paragraphs,'不在书里',0),-1)
})

test('search finds phrases spanning the 200-code-point speech split',()=>{
 const text='😀'.repeat(199)+'山海。月明。'
 const paragraphs=[...indexParagraphs([text])]
 assert.equal(paragraphs[0].parts.join(''),text)
 assert.equal(paragraphs[0].parts[0].endsWith('山'),true)
 assert.equal(paragraphs[0].ends[0],399)
 const [hit]=[...matchesInParagraphs(paragraphs,'山海')]
 assert.equal(hit.i,0)
 assert.equal(hit.text.slice(hit.index,hit.index+2),'山海')
 assert.equal(nextMatch(paragraphs,'山海',2),0)
})

test('paragraph boundaries, repeated matches and unicode line separators',()=>{
 const paragraphs=[...indexParagraphs(['甲。','乙。','甲甲。甲。','甲\u2028乙。'])]
 assert.equal(nextMatch(paragraphs,'。乙',0),-1)
 assert.equal(nextMatch(paragraphs,'',0),-1)
 assert.deepEqual([...matchesInParagraphs(paragraphs,'甲')].map(h=>h.i),[0,2,2,3,4])
 assert.equal(paragraphs[3].parts.join(''),'甲\u2028乙。')
})
