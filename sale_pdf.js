const fs=require('fs'), z=require('zlib'), path=require('path')
const PDF=require('pdfkit')
const layout=JSON.parse(z.gunzipSync(fs.readFileSync(path.join(__dirname,'templates/sale.gz'))))
const date=v=>v.split('-').reverse().join('/')
function spell(n){
  const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
  if(n<20)return small[n]
  if(n<100)return 'x x twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')[Math.floor(n/10)]+(n%10?'-'+small[n%10]:'')
  for(const [base,name] of [[1e12,'trillion'],[1e9,'billion'],[1e6,'million'],[1000,'thousand'],[100,'hundred']]){
    if(n>=base)return spell(Math.floor(n/base))+' '+name+(n%base?(base===100?' ':', ')+spell(n%base):'')
  }
}
function calculate(q){
  const scale=q.currency==='USD'?100:1
  const fmt=n=>(n/scale).toLocaleString('en-US',{minimumFractionDigits:scale===100?2:0})
  let subtotal=0,vat=0
  const rows=q.items.map((r,i)=>{
    const price=Math.round(r.price*scale), amount=Math.round(price*r.qty)
    subtotal+=amount
    vat+=Math.round(amount*r.vat/100)
    return {...r,no:String(i+1),qty:String(r.qty),vat:r.vat.toFixed(1),price:fmt(price),amount:fmt(amount)}
  })
  const total=subtotal+vat
  if(!Number.isSafeInteger(total)||total<0)throw Error('Invalid total')
  const words=spell(Math.floor(total/scale))+(scale===1?' dong':' US dollars'+(total%100?' and '+spell(total%100)+' cents':''))+'.'
  return {...q,date:date(q.date),until:date(q.until),rows,subtotal:fmt(subtotal),vat:fmt(vat),total:fmt(total),words:words[0].toUpperCase()+words.slice(1)}
}
function writePDF(objects){
  let out='%PDF-1.7\n%âãÏÓ\n'
  const offsets=[0]
  for(const [id,raw] of Object.entries(objects)){
    offsets[id]=out.length
    out+=id+' 0 obj\n'+raw+'\nendobj\n'
  }
  const start=out.length
  out+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'
  for(let i=1;i<offsets.length;i++)out+=offsets[i]?String(offsets[i]).padStart(10,'0')+' 00000 n \n':'0000000000 00000 f \n'
  return Buffer.from(out+'trailer\n<< /Root 1 0 R /Size '+offsets.length+' >>\nstartxref\n'+start+'\n%%EOF\n','latin1')
}
function binary(head,b){
  return head.replace(/\/Length \d+/,'/Length '+b.length)+'stream\n'+b.toString('latin1')+'\nendstream'
}
// Preserve the master’s typesetting where all fields fit its fixed slots.
function fixed(q,images){
  if(q.rows.length!==4||q.contact||q.email||q.note||q.currency!=='VND'||q.total.length>10)return
  const objects={...layout.objects}, fields={...q}
  const customer=q.customer.split('\n')
  if(customer.length>2||customer.some(line=>line.length>54)||q.address.length>65||q.payment.length>60||q.delivery.length>65||q.tax.length>20||q.ref.length>15)return
  ;[fields.customer0,fields.customer1='']=customer
  const transforms=new Map()
  for(const [i,r] of q.rows.entries()){
    const pic=[24,null,28,29][i]
    if(r.images.length!==Number(!!pic))return
    if(pic){
      const b=images[r.images[0]],head=layout.pictures[pic]
      const img=PDF.prototype.openImage.call({_imageRegistry:{}},b)
      if(img.colorSpace!=='DeviceRGB'||b[0]!==255||b[1]!==216)return
      const oldW=+head.match(/Width (\d+)/)[1],oldH=+head.match(/Height (\d+)/)[1]
      if(img.width!==oldW||img.height!==oldH){
        const scale=Math.min(140/img.width,100/img.height)
        transforms.set(head.match(/\/Name (\S+)/)[1],{width:img.width*scale,height:img.height*scale})
      }
      objects[pic]=binary(head.replace('/Width '+oldW,'/Width '+img.width).replace('/Height '+oldH,'/Height '+img.height),b)
    }
    const lines=r.description.split('\n')
    if(lines.length>[7,2,26,6][i]||lines.some(l=>l.length>35)||r.unit.length>6||r.delivery.length>9||r.price.length>9||r.amount.length>10||r.qty.length>2)return
    lines.forEach((v,j)=>{fields['r'+i+'_d'+j]=v})
    for(const k of ['no','unit','qty','price','amount','vat','delivery'])fields['r'+i+'_'+k]=r[k]
  }
  let valid=true
  for(const [id,{body,head}] of Object.entries(layout.pages)){
    const content=body.replace(/([\d.]+) 0\.000000 0\.000000 ([\d.]+) ([\d.]+) ([\d.]+)  cm\s+(\/\S+) Do/g,(match,w,h,x,y,name)=>{
      const img=transforms.get(name)
      if(!img)return match
      return [img.width,0,0,img.height,+x+(w-img.width)/2,+y+(h-img.height)/2].join(' ')+' cm\n'+name+' Do'
    }).replace(/@(\d+):(\w+)@/g,(_,font,k)=>{
      const value=fields[k]??''
      delete fields[k]
      return '<'+Array.from(value,c=>{
        const hex=layout.fonts[font][c]
        if(!hex)valid=false
        return hex
      }).join('')+'>'
    })
    objects[id]=binary(head,z.deflateSync(Buffer.from(content,'latin1')))
  }
  if(valid&&!Object.keys(fields).some(k=>/^r\d+_d/.test(k)&&fields[k]))return objects
}
function render(data,images){
  const q=calculate(data),objects=fixed(q,images)
  return objects?writePDF(objects):flow(q,images)
}
module.exports={render,calculate,writePDF,fixed}

// Variable-length quotations use the same page and column dimensions in points.
function flow(q,images){
  const doc=new PDF({size:[595,842],margin:0,bufferPages:true,autoFirstPage:false})
  const chunks=[]
  const done=new Promise((resolve,reject)=>{
    doc.on('data',b=>chunks.push(b)).on('end',()=>resolve(Buffer.concat(chunks))).on('error',reject)
  })
  for(const f of ['times','timesi','arialbd'])doc.registerFont(f,path.join(__dirname,'fonts',f+'.ttf'))
  const logo=Buffer.from(layout.objects[25].split('stream\r\n')[1].slice(0,8021),'latin1')
  const edges=[27,49,147,311,350,375,421,472,515,568]
  let y
  function print(value,x,top,width,size=11,align='left',font='times'){
    const boldUnicode=font==='Times-Bold'&&/[^\x20-\x7e]/.test(value)
    doc.font(boldUnicode?'times':font).fontSize(size)
    const actual=doc.widthOfString(value)
    if(actual>width)doc.fontSize(size*width/actual)
    if(boldUnicode)doc.save().lineWidth(.32)
    doc.text(value,x,top,{width,align,lineBreak:false,fill:true,stroke:boldUnicode})
    if(boldUnicode)doc.restore()
  }
  function wrap(text,width,size=11,font='times'){
    doc.font(font).fontSize(size)
    const lines=[]
    for(const paragraph of text.split('\n')){
      let line=''
      for(const word of paragraph.split(/\s+/)){
        if(line&&doc.widthOfString(line+' '+word)>width){lines.push(line);line=''}
        if(line)line+=' '
        if(doc.widthOfString(word)>width){
          for(const c of word){
            if(doc.widthOfString(line+c)>width){lines.push(line);line=''}
            line+=c
          }
        }else line+=word
      }
      lines.push(line)
    }
    return lines
  }
  function page(){
    doc.addPage().lineWidth(.6)
    doc.image(logo,27,15,{width:169})
    ;['LABMASTER ST CO., LTD','374A/40/2H Nguyễn Xí, Phường Bình Lợi Trung, Thành phố Hồ Chí','Minh, Việt Nam.','Tax code: 0317913619','Tel: 0938 088 239 /0902 526 388','Email: sale2@labmaster.vn','Website: www.labmaster.vn'].forEach((v,i)=>print(v,210,15+i*12,358,10,'left',i<3?'arialbd':i<5?'Helvetica':'Helvetica-Oblique'))
    y=103
  }
  function grid(h){
    doc.rect(27,y,541,h).stroke()
    for(const x of edges.slice(1,-1))doc.moveTo(x,y).lineTo(x,y+h).stroke()
  }
  function header(){
    grid(43)
    ;['No.',"Product's image",'Description','Unit','Qty','Unit\nprice','Total','% VAT','Delivery'].forEach((v,i)=>{
      const lines=v.split('\n')
      lines.forEach((line,j)=>print(line,edges[i]+2,y+21-6*lines.length+j*12,edges[i+1]-edges[i]-4,10,'center','Times-Bold'))
    })
    y+=43
  }
  page()
  print('SALE QUOTATION',27,116,541,14.6,'center','Times-Bold')
  ;[['No.:',q.ref,25],['Day:',q.date,27],['Effect to:',q.until,51],['Currency:',q.currency,55]].forEach(([label,v,w],i)=>{
    print(label,27+135*i,142,w,12,'left','Times-Bold')
    print(v,27+135*i+w,142,134-w,12)
  })
  y=159
  for(const [label,value,h] of [['Payment Term: ',q.payment,17],['Delivery term:','',17],['',q.delivery,17],["Customer's name: ",q.customer,30],['Tax code: ',q.tax,26],['Address: ',q.address,33],['Contact: ',q.contact,17],['Email: ',q.email,29],['Note: ',q.note,28]]){
    const font=/^(Customer|Tax|Address|Contact|Email)/.test(label)?'Times-Bold':'times'
    const w=doc.font(font).fontSize(12).widthOfString(label)
    const lines=wrap(value,540-w,12)
    const height=Math.max(h,lines.length*16)
    if(y+height>795)page()
    if(label==='Note: ')doc.fillColor('#ad1620')
    print(label,27,y,w+1,12,'left',font)
    for(const line of lines){
      if(y+16>795)page()
      print(line,27+w,y,541-w,12,'left',font)
      y+=16
    }
    doc.fillColor('black')
    y+=height-lines.length*16
  }
  if(y>700)page()
  else y=Math.max(379,y)
  header()
  for(const r of q.rows){
    const desc=wrap(r.description,163),pics=r.images.slice()
    const cells=[r.no,'','',r.unit,r.qty,r.price,r.amount,r.vat,r.delivery].map((s,i)=>[3,8].includes(i)?wrap(s,edges[i+1]-edges[i]-5,10):[s])
    let first=true
    do{
      const min=Math.max(32,...cells.map(lines=>lines.length*12+6))
      const need=Math.max(min,desc.length*13.3+6,pics.length*72+6)
      if(y+need>796&&y>147){page();header()}
      const lines=desc.splice(0,48), photos=pics.splice(0,8)
      const height=Math.max(min,lines.length*13.3+6,photos.length*72+6)
      grid(height)
      lines.forEach((v,j)=>print(v,150,y+(height-lines.length*13.3)/2+j*13.3,163))
      photos.forEach((id,j)=>{
        if(!images[id])throw Error('Missing product image')
        doc.image(images[id],54,y+(height-photos.length*72)/2+72*j+2,{fit:[90,68],align:'center',valign:'center'})
      })
      cells.forEach((values,i)=>{
        if(!first&&i!==0)return
        values.forEach((v,j)=>print(v,edges[i]+2,y+(height-values.length*12)/2+j*12,edges[i+1]-edges[i]-4,10,i>=5?'right':'center'))
      })
      y+=height
      first=false
    }while(desc.length||pics.length)
  }
  if(y+172>798)page()
  doc.rect(27,y,541,68).stroke()
  doc.rect(27,y,157,51).stroke()
  print('Sum',27,y+20,157,11,'center','Times-Bold')
  ;[['Sub-total',q.subtotal],['VAT: ',q.vat],['Total payment amount: ',q.total]].forEach(([label,value],i)=>{
    doc.moveTo(184,y+17*i+17).lineTo(568,y+17*i+17).stroke()
    print(label,186,y+17*i+2,220,11,'left','Times-Bold')
    print(value,407,y+17*i+2,158,11,'right','Times-Bold')
  })
  print('Total amount in words: '+q.words,29,y+53,536,11,'left','timesi')
  ;['Prepared by Labmaster','Confirmed by customer'].forEach((v,i)=>{
    print(v,27+270*i,y+91,270,11,'center','Times-Bold')
    print(i?'(Signed, full name)':'(Signed, Full name)',27+270*i,y+105,270,11,'center','timesi')
  })
  const {count}=doc.bufferedPageRange()
  for(let i=0;i<count;i++){
    doc.switchToPage(i)
    print('AMIS ACCOUNTING',38,816,100,5)
    print((i+1)+'/'+count,500,816,60,9,'right')
  }
  doc.end()
  return done
}

