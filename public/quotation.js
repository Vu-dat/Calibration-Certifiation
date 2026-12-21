'use strict';
const projectQuote = (() => {
    const dialog = document.getElementById('quote-dialog');
    const $ = selector => dialog.querySelector(selector);
    const labels = {ref:'Số báo giá',date:'Ngày báo giá',payment:'Thanh toán',customer:'Khách hàng',
        address:'Địa chỉ',contact:'Liên hệ',email:'Email',place:'Địa điểm hiệu chuẩn',location:'Địa chỉ hiệu chuẩn',
        localContact:'Liên hệ tại chỗ',vat:'VAT (%)'};
    const states = {draft:'Bản nháp',sent:'Đã gửi',confirmed:'Đã chốt'};
    const money = n => n.toLocaleString('vi-VN');
    const field = k => $('#sq-'+k);
    const value = k => field(k).value.trim();
    let history=[], project, dirty=false;
    const url = () => API_BASE_URL+'/api/projects/'+encodeURIComponent(project.ID)+'/quotation';
    function status(s) { $('#sq-status').textContent=s; }
    async function request(endpoint, body) {
        const response = await fetch(endpoint,{credentials:'include',...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
        if (!response.ok) throw Error((await response.json()).error || 'Không thể tải báo giá.');
        return response;
    }
    function customer(c) {
        if (!c) return;
        field('customer').value = field('place').value = c.NAME || c.COMPANY || '';
        field('address').value = c.BILLING_ADDRESS || c.ADDRESS || '';
        field('location').value = c.ADDRESS || field('address').value;
        field('contact').value = field('localContact').value = [c.CONTACT,c.PHONE].filter(Boolean).join(' • ');
        field('email').value = c.EMAIL || '';
        dirty=true;
    }
    function readRows() {
        return Array.from(dialog.querySelectorAll('tbody tr'),tr=>{
            const read = key => tr.querySelector('.sq-'+key).value.trim();
            return {kind:tr.dataset.kind,name:read('name'),spec:read('spec'),points:read('points'),
                qty:Number(read('qty')),price:Number(read('price').replaceAll('.',''))};
        });
    }
    function total() {
        let sum=0;
        readRows().forEach((r,i)=>{
            sum+=r.qty*r.price;
            $('tbody').rows[i].lastElementChild.textContent=money(r.qty*r.price);
        });
        const tax=Math.round(sum*Number(value('vat'))/100);
        $('#sq-total').textContent='Tạm tính '+money(sum)+'   +   VAT '+money(tax)+'   =   '+money(sum+tax)+' VND';
    }
    function add(kind, item={}) {
        const tr=$('tbody').insertRow();
        tr.dataset.kind=kind;
        const machine=kind==='machine';
        tr.innerHTML='<td><button type="button" class="btn btn-secondary" title="Xóa dòng">×</button></td>'+
            '<td><small>'+(machine?'Thiết bị':'Chi phí khác')+'</small><input required maxlength="120" class="sq-name" '+(machine?'list="sq-catalog"':'')+'></td>'+
            '<td><textarea maxlength="500" class="sq-spec"></textarea></td><td><textarea maxlength="500" class="sq-points"></textarea></td>'+
            '<td><input required type="number" min="1" max="500" class="sq-qty"></td>'+
            '<td><input required inputmode="numeric" maxlength="15" class="sq-price" placeholder="Nhập giá"></td><td></td>';
        const input = k=>tr.querySelector('.sq-'+k);
        for (const k of ['name','points','spec','qty']) input(k).value=item[k] ?? (k==='qty'?1:'');
        input('price').value=item.price==null?'':money(item.price);
        input('price').oninput=e=>{
            const digits=e.target.value.replace(/\D/g,'').slice(0,12);
            e.target.value=digits?money(Number(digits)):'';
        };
        if(machine) input('name').onchange=()=>{
            const key=input('name').value.trim();
            if(Object.hasOwn(MockDatabaseEquipment,key)) {
                const eq=MockDatabaseEquipment[key];
                input('spec').value=eq.specRange || '';
                const points=[...new Set((eq.formPoints || []).map(p=>[p.paramName,p.point].filter(Boolean).join(' ')).filter(Boolean))].join('\n');
                input('points').value=points;
                if(points.length>500 || input('spec').value.length>500) status('Hãy rút gọn thông số và điểm đo còn tối đa 500 ký tự mỗi ô.');
            }
        };
        tr.querySelector('button').onclick=()=>{tr.remove(); dirty=true; total();};
        total();
    }
    function display(index=0) {
        const record=history[index], locked=index!==0 || record?.state==='confirmed';
        const q=record?.payload || {ref:'LAB-SQ'+project.ID.replace(/^PRJ-/,''),date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}),payment:'30 days after delivery',vat:8,items:[]};
        for(const key of Object.keys(labels)) field(key).value=q[key]??'';
        if(!record) customer(window._selectedCustomer);
        $('tbody').replaceChildren();
        q.items.forEach(item=>add(item.kind,item));
        if(!record) add('machine');
        $('fieldset').disabled=locked;
        $('#sq-history').replaceChildren(...history.map((r,i)=>new Option('V'+r.revision+' · '+states[r.state],i)));
        $('#sq-history').hidden=!history.length;
        $('#sq-history').value=String(index);
        dirty=false;
        total();
        status(locked?'Phiên bản chỉ đọc':'');
    }
    async function action(state) {
        if(!dialog.querySelector('form').reportValidity()) return;
        const payload=Object.fromEntries(Object.keys(labels).map(k=>[k,value(k)]));
        payload.vat=Number(payload.vat);
        payload.items=readRows();
        if(!payload.items.length) return status('Hãy thêm dòng báo giá.');
        if(state==='confirmed') {
            if(projectMachineWrites.has(project.ID) || readPendingProjectMachines(project.ID)) return status('Hãy lưu xong danh sách máy trước khi chốt.');
            if(!confirm('Chốt và khóa báo giá? Máy mới sẽ được thêm vào danh sách hiện có.')) return;
        }
        dialog.inert=true;
        status('Đang xử lý…');
        try {
            if(state==='pdf') {
                const blob=await (await request(url()+'/pdf',payload)).blob();
                const link=document.createElement('a');
                link.href=URL.createObjectURL(blob);
                link.download=payload.ref+'.pdf';
                link.click();
                setTimeout(()=>URL.revokeObjectURL(link.href),30000);
                status(dirty?'Đã xuất PDF. Thay đổi chưa lưu.':'Đã xuất PDF.');
                return;
            }
            const result=await (await request(url(),{state,payload,revision:history[0]?.revision || 0})).json();
            history.unshift({...result,state,payload});
            display();
            if(state==='confirmed') {
                dialog.close();
                projectMachineRevisions.set(project.ID,(projectMachineRevisions.get(project.ID)||0)+1);
                await loadProjectMachines(project,true);
            }
            showToast('Đã lưu báo giá • '+states[state]);
        } catch(e) { status(e.message); }
        finally { dialog.inert=false; }
    }
    $('#sq-fields').innerHTML=Object.entries(labels).map(([k,label])=>'<label>'+label+'<input maxlength="300" id="sq-'+k+'" '+
        (k==='date'?'type="date"':k==='vat'?'type="number" min="0" max="100"':'')+
        (['date','vat','customer','ref'].includes(k)?' required':'')+'></label>').join('');
    $('form').onsubmit=e=>e.preventDefault();
    $('fieldset').oninput=()=>{dirty=true;total();};
    const discard=()=>!dirty || confirm('Bỏ các thay đổi chưa lưu?');
    dialog.oncancel=e=>{if(dialog.inert || !discard()) e.preventDefault();};
    $('#sq-close').onclick=()=>{if(discard()) dialog.close();};
    $('#sq-history').onchange=e=>{if(discard()) display(Number(e.target.value)); else e.target.value='0';};
    dialog.querySelectorAll('[data-save]').forEach(b=>b.onclick=()=>action(b.dataset.save));
    dialog.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{add(b.dataset.add);dirty=true;});
    $('#sq-copy').onclick=()=>window._selectedCustomer?customer(window._selectedCustomer):status('Chọn khách hàng trên trang dự án trước.');
    const button=document.getElementById('quote-open');
    button.hidden=false;
    button.onclick=async()=>{
        const target=projectsList.find(p=>p.ID===currentProjectId);
        if(!target) return;
        button.disabled=true;
        project=target;
        try {
            const [records]=await Promise.all([request(url()).then(r=>r.json()),syncEquipmentDBFromAPI(true)]);
            if(currentProjectId!==target.ID) return;
            history=records;
            $('#sq-catalog').replaceChildren(...Object.entries(MockDatabaseEquipment).map(([k,v])=>new Option(v.nameVi || k,k)));
            display();
            dialog.showModal();
        } catch(e) {showToast(e.message,'warning');}
        finally {button.disabled=false;}
    };
})();
