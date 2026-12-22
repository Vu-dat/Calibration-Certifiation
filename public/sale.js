'use strict'
const $=id=>document.getElementById(id)
const form=$('editor'), items=$('items'), base='/api/sale-quotes'
const field=k=>form.elements.namedItem(k)
const states={draft:'Nháp',sent:'Đã gửi',confirmed:'Đã xác nhận'}
let current={},dirty=false,pending=0,busy=false,drag=null,records=[],timer
function toggleMobileMenu(open=!$('mobile-menu').classList.contains('open')){
  const button=document.querySelector('.hamburger-btn')
  $('mobile-menu').classList.toggle('open',open)
  $('mobile-backdrop').classList.toggle('open',open)
  button.classList.toggle('active',open)
  button.setAttribute('aria-expanded',String(open))
  document.body.style.overflow=open?'hidden':''
}
function closeMobileMenu(){toggleMobileMenu(false)}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')closeMobileMenu()
})
async function handleLogout(){
  if(busy||pending)return
  if(dirty&&!confirm('Bỏ thay đổi chưa lưu và đăng xuất?'))return
  dirty=false
  try{await fetch('/api/auth/logout',{method:'POST'})}
  finally{
    localStorage.removeItem('labmaster_user')
    location.replace('/login.html')
  }
}
function initHeader(){
  let user
  try{user=JSON.parse(localStorage.getItem('labmaster_user'))}catch{return}
  if(!user?.username)return
  const name=user.fullName||user.username
  $('user-avatar-initial').textContent=name.charAt(0).toUpperCase()
  $('navbar-username').textContent='👤 '+name
  const avatar=$('user-avatar-initial').cloneNode(true)
  avatar.removeAttribute('id')
  $('mobile-username').replaceChildren(avatar,' '+name)
  for(const id of ['user-badge-container','btn-logout'])$(id).style.display='inline-flex'
  for(const id of ['mobile-username','mobile-btn-logout'])$(id).style.display='flex'
  if(user.role==='admin'){
    $('nav-users').style.display='inline-flex'
    $('mobile-nav-users').style.display='flex'
  }
}
initHeader()
function fail(e){alert(e.message)}
async function api(path='',body){
  const res=await fetch(path.startsWith('/api/')?path:base+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  const data=await res.json()
  if(!res.ok)throw Error(data.error||data.message||'Lỗi tải dữ liệu')
  return data
}
function button(title,fn){
  const b=document.createElement('button')
  b.type='button'
  b.textContent=title
  b.onclick=fn
  return b
}
function listing(){
  $('records').replaceChildren()
  for(const r of records){
    if(![r.customer,r.ref,r.author].join(' ').toLowerCase().includes($('filter').value.trim().toLowerCase()))continue
    const tr=$('records').insertRow()
    for(const v of [r.ref,r.date.split('-').reverse().join('/'),r.customer,r.author,states[r.state]])tr.insertCell().textContent=v
    tr.insertCell().append(button('Mở',()=>openQuote(r.id,r.revision).catch(fail)))
  }
  if(!$('records').rows.length){
    const cell=$('records').insertRow().insertCell()
    cell.colSpan=6
    cell.textContent='Chưa có báo giá phù hợp.'
  }
}
async function home(){
  if(busy||pending||dirty&&!confirm('Bỏ thay đổi chưa lưu?'))return
  records=await api()
  dirty=false
  listing()
  form.hidden=true
  $('list').hidden=false
}
function lock(){
  for(const id of ['pdf','back','copy','versions','save'])$(id).disabled=busy||pending>0
  $('status').textContent=pending?'Đang tải ảnh…':busy?'Đang lưu…':dirty?'Chưa lưu':''
}
function changed(){dirty=true;totals();lock()}
function totals(){
  const usd=field('currency').value==='USD', scale=usd?100:1
  const money=v=>(v/scale).toLocaleString('vi-VN',{minimumFractionDigits:usd?2:0})
  let sub=0,vat=0
  Array.from(items.children).forEach((el,i)=>{
    el.querySelector('.handle').textContent='⋮⋮  Sản phẩm '+(i+1)
    const r=el.row
    el.querySelector('[data-k=price]').step=usd?'0.01':'1'
    const value=Math.round(Math.round(r.price*scale)*r.qty)
    sub+=value
    vat+=Math.round(value*r.vat/100)
    el.querySelector('output').textContent=money(value)
  })
  $('total').textContent='Trước thuế '+money(sub)+' · VAT '+money(vat)+' · '
  const b=document.createElement('strong')
  b.textContent='Tổng '+money(sub+vat)+' '+field('currency').value
  $('total').append(b)
}
async function jpeg(file){
  if(!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>12*1024*1024)throw Error('Chọn ảnh JPG, PNG hoặc WebP tối đa 12 MB.')
  const bitmap=await createImageBitmap(file)
  try{
    if(file.type==='image/jpeg'&&file.size<1024*1024&&Math.max(bitmap.width,bitmap.height)<=1200){
      return await new Promise((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(reader.result.split(',')[1])
        reader.onerror=reject
        reader.readAsDataURL(file)
      })
    }
    const c=document.createElement('canvas')
    const ratio=Math.min(1,1100/Math.max(bitmap.width,bitmap.height))
    c.width=Math.max(1,Math.round(bitmap.width*ratio))
    c.height=Math.max(1,Math.round(bitmap.height*ratio))
    const ctx=c.getContext('2d')
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,c.width,c.height)
    ctx.drawImage(bitmap,0,0,c.width,c.height)
    return c.toDataURL('image/jpeg',.88).split(',')[1]
  }finally{bitmap.close()}
}
function product(r={description:'',qty:1,unit:'',price:'',vat:8,delivery:'',images:[]}){
  const el=$('product').content.firstElementChild.cloneNode(true)
  el.row=r
  const get=s=>el.querySelector(s)
  for(const input of el.querySelectorAll('[data-k]')){
    const k=input.dataset.k
    input.value=r[k]
    input.oninput=()=>{r[k]=input.type==='number'?Number(input.value):input.value}
  }
  get('.remove').onclick=()=>{
    if(items.children.length===1)return alert('Cần ít nhất một sản phẩm.')
    if(confirm('Xóa sản phẩm này?')){el.remove();changed()}
  }
  get('.up').onclick=()=>{if(el.previousElementSibling){items.insertBefore(el,el.previousElementSibling);changed()}}
  get('.down').onclick=()=>{if(el.nextElementSibling){el.nextElementSibling.after(el);changed()}}
  get('.handle').ondragstart=e=>{
    if($('fields').disabled)return e.preventDefault()
    drag=el
    e.dataTransfer.setData('text/plain','product')
  }
  get('.handle').ondragend=()=>{drag=null}
  el.ondragover=e=>{e.preventDefault();el.classList.add('over')}
  el.ondragleave=()=>el.classList.remove('over')
  el.ondrop=e=>{
    e.preventDefault()
    el.classList.remove('over')
    if(e.dataTransfer.files.length)return upload([...e.dataTransfer.files])
    if(drag&&drag!==el){
      if(drag.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)el.after(drag)
      else el.before(drag)
      drag=null
      changed()
    }
  }
  function preview(){
    const pics=get('.pics')
    pics.replaceChildren()
    r.images.forEach((id,i)=>{
      const img=new Image()
      img.alt='Ảnh '+(i+1)
      img.src=base+'/images/'+id
      img.onclick=()=>{$('zoom').querySelector('img').src=img.src;$('zoom').showModal()}
      const wrap=document.createElement('span')
      wrap.append(img,button('×',()=>{r.images.splice(i,1);preview();changed()}))
      pics.append(wrap)
    })
  }
  async function upload(files){
    if(busy||$('fields').disabled)return
    pending++
    lock()
    try{
      for(const file of files){
        if(r.images.length>=8)throw Error('Mỗi sản phẩm tối đa 8 ảnh.')
        const {id}=await api('/images',{jpeg:await jpeg(file)})
        r.images.push(id)
        preview()
        changed()
      }
    }catch(e){fail(e)}finally{pending--;lock()}
  }
  get('input[type=file]').onchange=e=>{upload([...e.target.files]);e.target.value=''}
  el.onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();upload([...e.clipboardData.files])}}
  preview()
  items.append(el)
}
function dates(){
  const d=new Date()
  const local=()=>new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)
  const date=local()
  d.setDate(d.getDate()+15)
  return {date,until:local()}
}
function show(q,history=[]){
  current=q
  form.reset()
  $('results').replaceChildren()
  $('list').hidden=true
  form.hidden=false
  for(const [k,v] of Object.entries(q))if(field(k))field(k).value=v
  items.replaceChildren()
  if(q.items)q.items.forEach(product)
  else product()
  $('title').textContent=q.ref||'Báo giá mới'
  $('versions').replaceChildren(...history.map(h=>new Option('V'+h.revision+' · '+h.author+' · '+new Date(h.created_at).toLocaleString('vi-VN'),h.revision,false,h.revision===q.revision)))
  $('versions').hidden=$('copy').hidden=!q.id
  $('fields').disabled=$('save').hidden=!!history.length&&history[0].revision!==q.revision
  dirty=false
  totals()
  lock()
  window.scrollTo(0,0)
}
async function openQuote(id,rev){
  const [q,history]=await Promise.all([api('/'+id+'/'+rev),api('/'+id)])
  show(q,history)
}
function payload(){
  return {...Object.fromEntries(new FormData(form)),items:Array.from(items.children,e=>e.row),id:current.id,revision:current.revision}
}
$('copy').onclick=()=>{
  const q=$('fields').disabled?current:payload()
  show({...structuredClone(q),...dates(),id:null,revision:null,ref:null,state:'draft'})
  changed()
}
$('versions').onchange=async()=>{
  const v=$('versions').value
  $('versions').value=current.revision
  if(!dirty||confirm('Bỏ thay đổi chưa lưu?'))await openQuote(current.id,v).catch(fail)
}
$('create').onclick=()=>show({...dates(),currency:'VND',state:'draft'})
$('back').onclick=()=>home().catch(fail)
$('filter').oninput=listing
$('add').onclick=()=>{product();changed();items.lastElementChild.querySelector('textarea').focus()}
$('zoom').querySelector('button').onclick=()=>$('zoom').close()
form.oninput=e=>{if(!['lookup','versions'].includes(e.target.id))changed()}
$('lookup').oninput=e=>{
  clearTimeout(timer)
  const query=e.target.value
  $('results').replaceChildren()
  if(!query.trim())return
  timer=setTimeout(async()=>{
    try{
      const customers=await api('/api/customers/search?q='+encodeURIComponent(query))
      if(query!==$('lookup').value)return
      $('results').replaceChildren(...customers.slice(0,10).map(c=>button((c.COMPANY||c.NAME)+' · '+(c.TAX||''),()=>{
        for(const [k,v] of Object.entries({customer:c.COMPANY||c.NAME,address:c.BILLING_ADDRESS||c.ADDRESS,tax:c.TAX,contact:c.CONTACT||c.PHONE,email:c.EMAIL}))field(k).value=v||''
        $('lookup').value=''
        $('results').replaceChildren()
        changed()
      })))
    }catch(e){fail(e)}
  },300)
}
form.onsubmit=async e=>{
  e.preventDefault()
  if(busy||pending)return
  const exportPDF=e.submitter===$('pdf')
  const readonly=$('fields').disabled
  const data=payload()
  busy=true
  form.inert=true
  lock()
  try{
    if(!readonly&&(dirty||!current.id)){
      const saved=await api('',data)
      current={...data,...saved}
      dirty=false
      show(current,await api('/'+saved.id))
    }
    if(exportPDF){
      $('status').textContent='Đang xuất PDF…'
      const res=await fetch(base+'/'+current.id+'/'+current.revision+'/pdf')
      if(!res.ok)throw Error((await res.json()).error||'Không xuất được PDF.')
      const a=document.createElement('a')
      a.href=URL.createObjectURL(await res.blob())
      a.download=current.ref+'-v'+current.revision+'.pdf'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),60000)
    }
  }catch(e){fail(e)}finally{busy=false;form.inert=false;lock()}
}
window.onbeforeunload=e=>{if(dirty||pending){e.preventDefault();e.returnValue=true}}
home().catch(fail)
