const fs=require('fs'),s=fs.readFileSync('Sale_Quoatation/'+'15.12.26 LAB-SQ10199 INNOTEX.pdf').toString('latin1'),obj=Object.fromEntries([...s.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)].map(m=>[m[1],m[2]])); function stream(i){let [head,raw]=obj[i].split(/stream\r?\n/),b=Buffer.from(raw,'latin1').subarray(0,+head.match(/Length\s*(\d+)/)[1]);return (head.includes('Flate')?require('zlib').inflateSync(b):b).toString('latin1')} 
function cmap(i){let map={};for(let m of stream(i).matchAll(/<([a-fA-F0-9]{4})><([a-fA-F0-9]{4})><([a-fA-F0-9]{4})>/g))map[parseInt(m[1],16)]=String.fromCharCode(parseInt(m[3],16));return map}
function lines(i){return [...stream(i).matchAll(/BT\s*\/(\S+) ([\d.]+) Tf\s*([^\r\n]+)\s*[\d. ]+rg\s*(?:([-\d.]+) Tc\s*)?\(([\s\S]*?)\)  Tj\s*ET/g)].map(m=>{let [str,font,size,at,tc,data]=m,idx=Object.keys(obj).find(j=>obj[j].includes('/Name /'+font)),map=cmap(+obj[idx].match(/ToUnicode (\d+)/)[1]);let b=Buffer.from(data.replace(/\\([\\()nrtbf])/g,(_,c)=>({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'})[c]||c),'latin1'),v='';for(let k=0;k<b.length-1;k+=2)v+=map[b.readUInt16BE(k)]||'?';let [x,y]=at.trim().split(/\s+/).slice(-3,-1).map(Number);return {str,font:+idx,size:+size,x,y,tc:+tc||0,v}})}

// Compile the supplied HiQPdf layout without customer values, pictures or annotations.
const z=require('zlib')
const template={objects:{},pages:{},fonts:{},pictures:{}}
const q={items:[],contact:'',email:'',note:''}, images={}
for(const [id,raw] of Object.entries(obj)) if(+id<59) template.objects[id]=raw
template.objects[1]='<< /Type /Catalog /Pages 4 0 R >>'
template.objects[6]=obj[6].replace(/\/Annots\[.*?\]/,'')
for(const id of [24,28,29]){
  images[id]=Buffer.from(stream(id),'latin1')
  template.pictures[id]=obj[id].split('stream')[0]
  delete template.objects[id]
}
for(const id of [9,14]){
  const list=lines(id)
  let body=stream(id)
  function field(index,key){
    const {font,str,v}=list[index]
    if(!template.fonts[font]){
      const codes=cmap(+obj[font].match(/ToUnicode (\d+)/)[1])
      template.fonts[font]=Object.fromEntries(Object.entries(codes).map(([k,c])=>[c,(+k).toString(16).padStart(4,'0')]))
    }
    body=body.replace(str,str.replace(/\([\s\S]*\)  Tj/,'@'+font+':'+key+'@ Tj'))
    return v
  }
  if(id===9){
    for(const [i,k] of Object.entries({11:'ref',13:'date',15:'until',17:'currency',19:'payment',21:'delivery',23:'customer0',24:'customer1',26:'tax',28:'address'})) q[k]=field(i,k)
    q.customer=q.customer0+'\n'+q.customer1
    delete q.customer0
    delete q.customer1
    for(const k of ['date','until']) q[k]=q[k].split('/').reverse().join('-')
  }else ['subtotal','vat','total','words'].forEach((k,i)=>field([45,47,49,51][i],k))
  for(const [first,last,pic] of id===9?[[42,49,24],[55,58,null]]:[[0,25,28],[31,37,29]]){
    const prefix='r'+q.items.length+'_'
    const row={images:pic?[String(pic)]:[]}, desc=[]
    field(first,prefix+'no')
    for(let j=first+1;j<last;j++){
      if(j>first+1 && list[j-1].y-list[j].y>20) desc.push('')
      desc.push(field(j,prefix+'d'+desc.length))
    }
    row.description=desc.join('\n')
    ;['unit','qty','price','amount','vat','delivery'].forEach((k,i)=>{
      const v=field(last+i,prefix+k)
      if(k!=='amount')row[k]=['price','qty','vat'].includes(k)?Number(v.replaceAll(',','')):v
    })
    q.items.push(row)
  }
  template.pages[id]={head:obj[id].split('stream')[0],body}
  delete template.objects[id]
}
if(process.argv.includes('--compile')) fs.writeFileSync('templates/sale.gz',z.gzipSync(JSON.stringify(template)))
module.exports={q,images,obj,stream,s}
