'use strict'

// Paragraph indexes retain the original text and UTF-16 sentence offsets.
// This keeps reading, chapter search and global search on the same boundaries.
const ReaderCore=(()=>{
 function sentences(line){
  const phrases=line.match(/[^。！？…；!?;]+[。！？…；!?;]*[”’」』）】》"']*|[。！？…；!?;]+[”’」』）】》"']*/gu)||[line]
  return phrases.flatMap(phrase=>phrase.match(/.{1,200}/gsu)||[])
 }
 function* indexParagraphs(lines){
  let offset=0
  for(const text of lines){
   const parts=sentences(text),ends=[]
   let end=0
   for(const part of parts){end+=part.length;ends.push(end)}
   yield {text,parts,ends,offset}
   offset+=parts.length
  }
 }
 function* matchesInParagraphs(paragraphs,q){
  if(!q)return
  for(const {text,ends,offset} of paragraphs){
   let at=text.indexOf(q),j=0
   while(at>=0){
    while(j<ends.length&&at>=ends[j])j++
    if(j===ends.length)break
    const start=Math.max(0,at-28)
    yield {i:offset+j,text:text.slice(start,at+q.length+45),index:at-start}
    at=text.indexOf(q,at+q.length)
   }
  }
 }
 function nextMatch(paragraphs,q,after){
  let first=-1
  for(const hit of matchesInParagraphs(paragraphs,q)){
   if(first<0)first=hit.i
   if(hit.i>after)return hit.i
  }
  return first
 }
 return {indexParagraphs,matchesInParagraphs,nextMatch}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=ReaderCore
