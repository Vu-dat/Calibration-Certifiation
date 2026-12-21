'use strict';
const PDFDocument = require('pdfkit');
const path = require('path');

module.exports = function render(q, totals) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({size:'A4',margin:0,info:{Title:q.ref}});
        const chunks = [];
        doc.on('data', b => chunks.push(b)).on('error',reject)
            .on('end',()=>resolve(Buffer.concat(chunks)));
        doc.registerFont('normal',path.join(__dirname,'fonts/arial.ttf'));
        doc.registerFont('bold',path.join(__dirname,'fonts/arialbd.ttf'));
        doc.registerFont('italic',path.join(__dirname,'fonts/ariali.ttf'));
        doc.registerFont('boldItalic',path.join(__dirname,'fonts/arialbi.ttf'));
        const teal = '#217977';
        const money = n => n.toLocaleString('en-US');
        const font = (size,bold) => doc.font(typeof bold==='string'?bold:bold?'bold':'normal').fontSize(size);
        function text(s,x,y,width,size=9,bold=false,align='left',color='#172222') {
            font(size,bold).fillColor(color).text(s,x,y,{width,align});
        }
        let page=0, y;
        function header() {
            if (page++) doc.addPage();
            doc.image(path.join(__dirname,'public/img/logo_240.png'),31,25,{fit:[115,46]});
            text('VILAS 1531',31,72,115,8,true,'center');
            text('Labmaster ST Company Limited',158,25,280,12,'boldItalic','left',teal);
            text('374A/40/2H Nguyen Xi, Binh Loi Trung Ward, Ho Chi Minh City, Vietnam\nEmail: sale@labmaster.vn    |    Phone: 0938 088 239',158,43,255,8);
            text('Thủ tục 6 – Xem xét yêu cầu, đề nghị thầu và hợp đồng\nBM06.01 Báo giá dịch vụ',430,26,135,7,false,'right');
            text('BÁO GIÁ HIỆU CHUẨN',30,94,535,16,true,'center');
            text('CALIBRATION QUOTATION',30,115,535,10,'boldItalic','center',teal);
            text('Issued by Labmaster',30,810,200,8,'italic');
            text(q.ref+'   •   '+page,210,810,175,8,false,'center');
            text('www.labmaster.vn',390,810,175,8,false,'right');
            y=143;
        }
        function bilingual(label,x,top,width,center=false) {
            const [vi,en]=label.split(' / ');
            const first=vi+(en?' / ':'');
            const a=font(9,true).widthOfString(first);
            const b=font(9,'boldItalic').widthOfString(en || '');
            const left=x+(center?(width-a-b)/2:0);
            text(first,left,top,width,9,label==='Email'?'boldItalic':true);
            if(en) text(en,left+a,top,width-a+1,9,'boldItalic');
        }
        function infoRow(vi,en,value,bold=false,right=null) {
            const size=8;
            const valueWidth=right ? 277 : 428;
            const height=Math.max(bold?20:10,
                font(size,bold).heightOfString(value,{width:valueWidth}),
                right ? font(size,false).heightOfString(right[2],{width:82}) : 0);
            if(y+height>786) header();
            function label(x,v,e,stack=false) {
                const prefix=v+(e && !stack?' / ':'');  
                const offset=font(size,stack).widthOfString(prefix)+3;
                text(prefix,x,y,offset,size,stack);
                if(e) text(e,stack?x:x+offset,stack?y+10:y,stack?98:48,size,stack?'boldItalic':'italic');
            }
            label(30,vi,en,bold);
            text(':',129,y,6,size,bold);
            text(value,136,y,valueWidth,size,bold);
            if(right) {
                const isref = right[0]==='Số' || right[0]==='Ref.';
                if(isref){
                    text('Số/',422,y,15,size,true);
                    text('Ref.',437,y,40,size,'boldItalic');
                } else{
                    label(422,right[0],right[1]);
                }
                text(':',476,y,6,size,true);
                text(right[2],483,y,82,size,right[0] === 'Số');
            }
            y+=height;
        }
        const widths=[29,112,94,110,32,77,81];
        const cellStyle=(i,machine)=>machine && (i===1 || i===3)?'italic':false;
        function row(values, head=false, machine=false) {
            const h = Math.max(22,...values.map((v,i)=>font(8.5,head || cellStyle(i,machine)).heightOfString(v,{width:widths[i]-8})+10));
            if (y+h>788) { header(); titles(); }
            let x=30;
            values.forEach((v,i)=>{
                const w=widths[i];
                doc.rect(x,y,w,h).lineWidth(.5).fillAndStroke(head?teal:'white','#506966');
                if(head) {
                    const lines=v.split('\n');
                    lines.forEach((line,n)=>text(line,x+4,y+(h-lines.length*10)/2+n*10,w-8,8.5,n?'boldItalic':true,'center','white'));
                } else {
                    text(v,x+4,y+5,w-8,8.5,cellStyle(i,machine),i===0 || i===4?'center':i>4?'right':'left');
                }
                x+=w;
            });
            y+=h;
        }
        function titles() {
            row(['STT\nNo.','Thiết bị cần hiệu chuẩn\nEquipments','Thông số kỹ thuật\nSpecifications','Điểm hiệu chuẩn\nCalibration points','SL\nQty','Đơn giá\nUnit price\n(VND)','Thành tiền\nSubtotal\n(VND)'],true);
        }
        header();
        infoRow('Khách hàng','Customer',q.customer.toLocaleUpperCase('vi-VN'),true,['Số','Ref.',q.ref]);
        infoRow('Địa chỉ','Address',q.address,false,['Ngày','Date',q.date.split('-').reverse().join('/')]);
        infoRow('Liên hệ','Contact',q.contact,false,['TT','Payment',q.payment]);
        infoRow('Email','',q.email);
        y+=5;
        infoRow('Địa điểm hiệu chuẩn','Place of Service',q.place.toLocaleUpperCase('vi-VN'),true);
        infoRow('Địa chỉ','Address',q.location);
        infoRow('Liên hệ','Contact',q.localContact);
        y+=8;
        if(y>717) header();
        titles();
        q.items.forEach((i,index)=>{
            const cells=[String(index+1),i.name,i.spec || '--',i.points.toLocaleUpperCase('vi-VN'),String(i.qty),money(i.price),money(i.qty*i.price)];
            // Split long multiline descriptions without clipping or repeating prices.
            const parts=cells.map((v,j)=>{
                const list=[];
                while (font(8.5,cellStyle(j,i.kind==='machine')).heightOfString(v,{width:widths[j]-8})>470) {
                    let n=1;
                    while(n<v.length && doc.heightOfString(v.slice(0,n+1),{width:widths[j]-8})<=460) n++;
                    list.push(v.slice(0,n));
                    v=v.slice(n);
                }
                return list.concat(v);
            });
            while(parts.some(p=>p.length)) row(parts.map(p=>p.shift() || ''),false,i.kind==='machine');
        });
        if (y>640) header();
        for (const [label,value] of [['Tổng tiền hàng / Sub-total',totals.subtotal],['VAT '+q.vat+'%',totals.tax],['Tổng tiền thanh toán / Grand Total',totals.total]]) {
            doc.rect(260,y,305,23).stroke('#506966');
            bilingual(label,265,y+6,185,true);
            text(money(value),450,y+6,110,9,true,'right');
            y+=23;
        }
        text('Công ty TNHH Công Nghệ và Dịch Vụ Labmaster',30,y+18,260,9,true,'center');
        text('Xác nhận của khách hàng',315,y+18,250,9,true,'center');
        doc.end();
    });
};
