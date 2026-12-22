const {render,calculate}=require('./sale_pdf')
const {randomUUID}=require('node:crypto')
const PDF=require('pdfkit')
const ref=id=>'LAB-SQ'+String(id).padStart(5,'0')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
function check(ok,message='Dữ liệu báo giá chưa hợp lệ.',status=400){
  if(!ok)throw Object.assign(Error(message),{status})
}
function validate(data){
  const text=(s,max,required=false)=>{
    check(typeof s==='string'&&s.length<=max&&(!required||s.trim())&&!s.includes('\0'))
    return s.trim().replace(/\r\n?/g,'\n')
  }
  const q={}
  for(const k of ['customer','tax','address','contact','email','payment','delivery','note'])q[k]=text(data[k],k==='note'?1200:400,k==='customer')
  for(const k of ['date','until']){
    const v=data[k]
    check(typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().startsWith(v))
    q[k]=v
  }
  check(q.until>=q.date,'Ngày hết hạn phải từ ngày báo giá trở đi.')
  check(['VND','USD'].includes(data.currency))
  q.currency=data.currency
  check(['draft','sent','confirmed'].includes(data.state))
  q.state=data.state
  check(Array.isArray(data.items)&&data.items.length>0&&data.items.length<=100)
  q.items=data.items.map(r=>{
    const {qty,price,vat,images}=r
    check(Number.isFinite(qty)&&qty>0&&qty<=1e6&&+qty.toFixed(3)===qty,'Kiểm tra số lượng.')
    check(Number.isFinite(price)&&price>=0&&price<=1e12&&+price.toFixed(q.currency==='USD'?2:0)===price,'Kiểm tra đơn giá và loại tiền.')
    check(Number.isFinite(vat)&&vat>=0&&vat<=100&&+vat.toFixed(1)===vat,'Kiểm tra VAT.')
    check(Array.isArray(images)&&images.length<=8&&images.every(id=>typeof id==='string'&&uuid.test(id)),'Mỗi sản phẩm tối đa 8 ảnh.')
    return {qty,price,vat,images,description:text(r.description,6000,true),unit:text(r.unit,24,true),delivery:text(r.delivery,50)}
  })
  check(q.items.flatMap(r=>r.images).length<=40,'Tối đa 40 ảnh mỗi báo giá.')
  check(q.items.reduce((n,r)=>n+r.description.length,0)<=60000,'Tổng mô tả quá dài.')
  check(q.items.every(r=>r.description.split('\n').length<=300),'Mỗi mô tả tối đa 300 dòng.')
  try{calculate(q)}catch{check(false,'Tổng tiền quá lớn.')}
  return q
}
async function schema(sql){
  await sql.begin(async tx=>{
    await tx`SELECT pg_advisory_xact_lock(70420261)`
    await tx`CREATE SEQUENCE IF NOT EXISTS sale_quote_number`
    await tx`CREATE TABLE IF NOT EXISTS sale_quote_versions (
      id integer NOT NULL, revision integer NOT NULL, payload jsonb NOT NULL,
      author text NOT NULL, created_at timestamptz DEFAULT now(), PRIMARY KEY(id,revision))`
    await tx`CREATE TABLE IF NOT EXISTS sale_quote_images (
      id uuid PRIMARY KEY, content bytea NOT NULL, created_at timestamptz DEFAULT now())`
  })
}
async function pictures(sql,q,load){
  const ids=[...new Set(q.items.flatMap(r=>r.images))]
  if(!ids.length)return {}
  const rows=load?await sql`SELECT id,content FROM sale_quote_images WHERE id IN ${sql(ids)}`
                 :await sql`SELECT id FROM sale_quote_images WHERE id IN ${sql(ids)}`
  check(rows.length===ids.length,'Không tìm thấy ảnh sản phẩm. Vui lòng tải lại ảnh.')
  return Object.fromEntries(rows.map(r=>[r.id,r.content]))
}
function register(app,sql){
  const base='/api/sale-quotes'
  let ready
  app.use(base,async(req,res,next)=>{
    if(!req.user?.username)return res.sendStatus(401)
    res.set('Cache-Control','private, no-store')
    try{
      ready??=schema(sql)
      await ready
      next()
    }catch(e){ready=null;next(e)}
  })
  app.post(base+'/images',async(req,res)=>{
    const b=Buffer.from(String(req.body.jpeg||''),'base64')
    check(b.length<=1024*1024&&b[0]===255&&b[1]===216,'Ảnh JPEG phải nhỏ hơn 1 MB.')
    let img
    try{img=PDF.prototype.openImage.call({_imageRegistry:{}},b)}catch{check(false,'Ảnh bị lỗi.')}
    check(img.width*img.height<=4e6&&img.width&&img.height,'Kích thước ảnh không hợp lệ.')
    const id=randomUUID()
    await sql`INSERT INTO sale_quote_images(id,content) VALUES(${id},${b})`
    res.json({id})
  })
  app.get(base+'/images/:key',async(req,res)=>{
    check(uuid.test(req.params.key))
    const [r]=await sql`SELECT content FROM sale_quote_images WHERE id=${req.params.key}`
    check(r,'Ảnh không tồn tại.',404)
    res.type('jpg').send(r.content)
  })
  app.get(base,async(req,res)=>{
    const rows=await sql`SELECT DISTINCT ON (id) id,revision,author,created_at,
      payload->>'customer' AS customer,payload->>'state' AS state,payload->>'date' AS date
      FROM sale_quote_versions ORDER BY id DESC,revision DESC`
    res.json(rows.map(r=>({...r,ref:ref(r.id)})))
  })
  app.post(base,async(req,res)=>{
    const q=validate(req.body)
    const result=await sql.begin(async tx=>{
      let id=req.body.id, revision=1
      if(id!=null){
        check(Number.isSafeInteger(id)&&id>0)
        await tx`SELECT pg_advisory_xact_lock(7042,${id}::integer)`
        const [last]=await tx`SELECT revision FROM sale_quote_versions WHERE id=${id} ORDER BY revision DESC LIMIT 1`
        check(last&&last.revision===req.body.revision,'Đã có phiên bản mới hơn. Hãy mở lại báo giá.',409)
        revision=last.revision+1
      }else{
        const [row]=await tx`SELECT nextval('sale_quote_number')::integer AS id`
        id=row.id
      }
      await pictures(tx,q,false)
      await tx`INSERT INTO sale_quote_versions(id,revision,payload,author) VALUES(${id},${revision},${tx.json(q)},${req.user.username})`
      return {id,revision,ref:ref(id)}
    })
    res.json(result)
  })
  app.get(base+'/:id',async(req,res)=>{
    const rows=await sql`SELECT revision,author,created_at FROM sale_quote_versions WHERE id=${req.params.id} ORDER BY revision DESC`
    res.json(rows)
  })
  app.get([base+'/:id/:rev/pdf',base+'/:id/:rev'],async(req,res)=>{
    const [row]=await sql`SELECT id,revision,payload FROM sale_quote_versions WHERE id=${req.params.id} AND revision=${req.params.rev}`
    check(row,'Không tìm thấy phiên bản.',404)
    const q={...row.payload,id:row.id,ref:ref(row.id),revision:row.revision}
    if(!req.path.endsWith('/pdf'))return res.json(q)
    const pdf=await render(q,await pictures(sql,q,true))
    res.type('pdf').set('Content-Disposition','inline; filename="'+q.ref+'-v'+row.revision+'.pdf"').send(pdf)
  })
  app.use(base,(err,req,res,next)=>{
    if(!err.status)console.error(err)
    res.status(err.status||500).json({error:err.status?err.message:'Không xử lý được báo giá bán hàng.'})
  })
}
module.exports={register,validate,ref}
