const test=require('node:test')
const assert=require('node:assert/strict')
const {validate,ref}=require('../sale_quotes')
const {calculate,render}=require('../sale_pdf')
const q={state:'draft',date:'2026-12-20',until:'2026-12-31',customer:'Khách hàng thử',tax:'',address:'',contact:'',email:'',payment:'',delivery:'',note:'',currency:'VND',
  items:[{description:'Thước đo',qty:2,unit:'cái',price:150000,vat:8,images:[],delivery:'Có sẵn'}]}
test('sale numbering, manual price, per-line VAT and cents',()=>{
  assert.equal(ref(1),'LAB-SQ00001')
  assert.equal(ref(100000),'LAB-SQ100000')
  const item=q.items[0]
  const result=calculate(validate({...q,items:[item,{...item,price:100000,vat:10}]}))
  assert.equal(result.total,'544,000')
  assert.equal(result.words,'Five hundred forty-four thousand dong.')
  assert.equal(calculate(validate({...q,currency:'USD',items:[{...item,price:10.25}]})).total,'22.14')
})
test('invalid quote input is rejected before save',()=>{
  for(const patch of [{price:-1},{price:1.5},{qty:0},{vat:101},{images:['file:///tmp/pic']},{description:''}]){
    assert.throws(()=>validate({...q,items:[{...q.items[0],...patch}]}))
  }
  assert.throws(()=>validate({...q,until:'2026-12-01'}))
})
test('long descriptions paginate, repeat headings and embed all images',async()=>{
  const img=require('fs').readFileSync('public/img/logo_240.png')
  const pdf=await render({...q,ref:ref(1),items:[{...q.items[0],images:['a','b'],description:'Đo độ dài\n'.repeat(120)}]},{a:img,b:img})
  const s=pdf.toString('latin1')
  assert.ok((s.match(/\/Type \/Page\b/g)||[]).length>=3)
  assert.ok((s.match(/\/Subtype \/Image/g)||[]).length>=5)
  assert.ok(!s.includes('/Subtype/Stamp'))
  assert.throws(()=>render({...q,ref:ref(1),items:[{...q.items[0],images:['missing']}]},{}),/Missing/)
})
