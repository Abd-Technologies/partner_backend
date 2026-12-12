'use strict';
/**
 * offerPaySheet.js — the "Pay" sheet on a personal offer page (Dec 2026).
 *
 * Shown only on /pay/<token> (a payment ticket = MagicPaymentLink). Two ways
 * to pay, both against the ticket's price (set + checked by the server):
 *   - bank / wallet transfer → upload the slip → AI check (else admin)
 *       POST /magic-links/<token>/redeem   (existing)
 *   - online (DirectPay)                    POST /pay/<token>/online
 * Changing the package re-prices the ticket on the server:
 *       POST /pay/<token>/package
 * After paying: plan active / sign up to start it / being checked.
 *
 * Web only: the Play app never opens this (Google Play payments policy).
 */

const css = `
.paycard{max-width:420px;text-align:left;padding:24px 20px 18px;max-height:92vh;overflow:auto}
.paycard h2{font-size:21px;font-weight:800;line-height:1.2}
.paycard .what{font-size:14px;color:var(--muted);margin-top:4px}
.ptabs{display:flex;gap:6px;margin-top:16px;background:var(--mint);padding:4px;border-radius:14px}
.ptabs button{flex:1;border:0;background:transparent;font:inherit;font-size:13px;font-weight:600;color:var(--muted);padding:9px 8px;border-radius:11px;cursor:pointer}
.ptabs button[aria-pressed="true"]{background:var(--paper);color:var(--forest);box-shadow:0 1px 3px rgba(22,50,32,.15)}
.pstep{font-size:13px;font-weight:700;margin:16px 0 8px;color:var(--forest)}
.acct{border:1px solid var(--mint-line);border-radius:14px;padding:10px 12px;margin-bottom:8px;display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:center}
.acct b{font-size:14px}.acct small{font-size:12.5px;color:var(--muted);grid-column:1}
.acct .num{font-variant-numeric:tabular-nums;font-weight:700;font-size:15px;grid-column:1;word-break:break-all}
.acct .cp{grid-row:1/4;grid-column:2;border:1px solid var(--mint-line);background:var(--paper);border-radius:10px;font:inherit;font-size:12.5px;font-weight:600;padding:8px 10px;cursor:pointer;color:var(--forest);min-height:40px}
.file{display:flex;align-items:center;gap:10px;border:2px dashed var(--mint-line);border-radius:14px;padding:12px;cursor:pointer;font-size:13.5px;color:var(--muted)}
.file input{position:absolute;opacity:0;pointer-events:none;width:1px;height:1px}
.file.has{border-style:solid;border-color:var(--leaf);color:var(--forest)}
.pfield{display:block;margin-top:10px;font-size:12.5px;color:var(--muted)}
.pfield input{display:block;width:100%;margin-top:4px;border:1px solid var(--mint-line);border-radius:12px;padding:11px 12px;font:inherit;font-size:15px;color:var(--forest)}
.pmsg{font-size:13px;margin-top:10px}.pmsg.bad{color:var(--rose)}
.paycard .cta[disabled]{opacity:.55;cursor:wait}
.waq{display:block;text-align:center;margin-top:12px;font-size:13px;color:var(--muted)}
.result{text-align:center}
.stores{display:grid;gap:8px;margin-top:16px}
.stores a{display:block;text-align:center;border:1px solid var(--mint-line);border-radius:14px;padding:12px;font-weight:600;color:var(--forest);text-decoration:none}
`;

/** The sheet's markup (filled in by the script). */
const html = `
<div class="done" id="pay" hidden>
  <div class="card paycard" role="dialog" aria-modal="true" aria-labelledby="payTitle">
    <div id="payMain">
      <h2 id="payTitle">Pay <span id="payAmt"></span></h2>
      <p class="what" id="payWhat"></p>
      <div class="ptabs" role="group" aria-label="How to pay">
        <button type="button" data-pt="bank" aria-pressed="true">Bank / wallet transfer</button>
        <button type="button" data-pt="online" aria-pressed="false" id="ptOnlineBtn">Pay online</button>
      </div>
      <div id="ptBank">
        <p class="pstep">1. Send <span class="amtx"></span> to one of these accounts</p>
        <div id="accts"></div>
        <p class="pstep">2. Upload the payment screenshot</p>
        <label class="file" id="fileBox"><input type="file" id="slip" accept="image/*"><span id="fileTxt">Tap to choose the screenshot</span></label>
        <button type="button" class="cta" id="slipSend">Send screenshot</button>
      </div>
      <div id="ptOnline" hidden>
        <p class="pstep">Card, JazzCash or EasyPaisa. Your plan is set up as soon as it goes through.</p>
        <label class="pfield">Mobile number<input id="olPhone" inputmode="tel" autocomplete="tel" placeholder="03XX XXXXXXX"></label>
        <label class="pfield">Email (for your receipt)<input id="olEmail" type="email" autocomplete="email" placeholder="you@example.com"></label>
        <button type="button" class="cta" id="olGo">Continue to secure payment</button>
      </div>
      <p class="pmsg" id="payMsg" role="status"></p>
      <button class="ghostb" id="payBack" type="button">Choose a different package</button>
      <a class="waq" id="payWa" href="#" target="_blank" rel="noopener">Questions? Chat with us on WhatsApp</a>
    </div>
    <div id="payResult" class="result" hidden>
      <svg class="tick" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="M15 27l8 8 15-16"/></svg>
      <h2 id="resTitle"></h2>
      <p id="resText"></p>
      <div class="stores" id="resStores"></div>
      <a class="waq" id="resWa" href="#" target="_blank" rel="noopener">Questions? Chat with us on WhatsApp</a>
    </div>
  </div>
</div>`;

/** Browser script. Reads D (page data): D.ticket, D.accounts, D.online, D.store, D.wa. */
const script = `
(function(){
  if(!window.__fhD||!window.__fhD.ticket) return;
  var D=window.__fhD, T=D.ticket, $=function(id){return document.getElementById(id);};
  var fmt=function(n,c){return (c||'PKR')+' '+Number(n||0).toLocaleString('en-US');};
  var sheet=$('pay'), cur=null, busy=false;
  var waHref=D.wa?'https://wa.me/'+D.wa+'?text='+encodeURIComponent('Hi Fit Her, I have a question about my payment link ('+T.token+').'):'#';
  $('payWa').href=waHref; $('resWa').href=waHref; if(!D.wa){$('payWa').hidden=true;$('resWa').hidden=true;}
  function msg(t,bad){var m=$('payMsg');m.textContent=t||'';m.className='pmsg'+(bad?' bad':'');}

  // Accounts with copy buttons
  $('accts').innerHTML=(D.accounts||[]).map(function(a,i){
    var num=a.iban&&a.kind==='bank'?a.number+'  ·  IBAN '+a.iban:a.number;
    return '<div class="acct"><b>'+esc(a.provider)+'</b><span class="num">'+esc(a.number)+'</span>'+
      '<small>'+esc(a.title)+(a.iban?' · IBAN '+esc(a.iban):'')+'</small>'+
      '<button type="button" class="cp" data-cp="'+i+'">Copy</button></div>';
  }).join('')||'<p class="what">Message us on WhatsApp for the account details.</p>';
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  Array.prototype.forEach.call(document.querySelectorAll('[data-cp]'),function(b){
    b.addEventListener('click',function(){
      var a=D.accounts[+b.getAttribute('data-cp')];
      var t=a.number;
      var ok=function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy';},1500);};
      if(navigator.clipboard&&navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok,function(){window.prompt('Copy the number:',t);});
      else window.prompt('Copy the number:',t);
    });
  });

  // Tabs
  if(!D.online) $('ptOnlineBtn').hidden=true;
  Array.prototype.forEach.call(document.querySelectorAll('[data-pt]'),function(b){
    b.addEventListener('click',function(){
      var on=b.getAttribute('data-pt');
      Array.prototype.forEach.call(document.querySelectorAll('[data-pt]'),function(o){o.setAttribute('aria-pressed',o===b?'true':'false');});
      $('ptBank').hidden=on!=='bank'; $('ptOnline').hidden=on!=='online'; msg('');
    });
  });

  function setAmount(){
    var c=T.currency||'PKR';
    $('payAmt').textContent=fmt(T.paidAmount,c);
    Array.prototype.forEach.call(document.querySelectorAll('.amtx'),function(e){e.textContent=fmt(T.paidAmount,c);});
    $('payWhat').textContent=(T.planTitle?T.planTitle+', ':'')+(T.label||'')+(T.paidAmount<T.listPrice?' (offer price, was '+fmt(T.listPrice,c)+')':'');
  }
  function open(){ sheet.hidden=false; $('payMain').hidden=false; $('payResult').hidden=true; setAmount(); }
  function close(){ sheet.hidden=true; }
  $('payBack').addEventListener('click',function(){ close(); var p=$('pick'); if(p&&p.scrollIntoView) p.scrollIntoView({block:'center'}); });
  sheet.addEventListener('click',function(e){ if(e.target===sheet && T.state==='open') close(); });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape'&&!sheet.hidden&&T.state==='open') close(); });

  // From the page's Pay button: same package → open; another → re-price on the server first.
  window.fhPay=function(p,sel){
    if(T.state!=='open'){ result(T.state); return; }
    if(!p||!sel) return;
    if(Number(p.id)===Number(T.planId)&&Number(sel.d)===Number(T.priceDurationId)){ open(); return; }
    if(busy) return; busy=true;
    fetch('/pay/'+encodeURIComponent(T.token)+'/package',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({planId:p.id,priceDurationId:sel.d})})
      .then(function(r){return r.json();})
      .then(function(j){
        busy=false;
        if(String(j.status)!=='1'){ alert(j.message||'Could not change the package. Please try again.'); return; }
        var d=j.data||{}; T.planId=d.planId; T.priceDurationId=d.priceDurationId; T.listPrice=d.listPrice; T.paidAmount=d.paidAmount;
        T.label=sel.label; T.planTitle=p.title; open();
      })
      .catch(function(){ busy=false; alert('No connection. Please try again.'); });
  };

  // Slip upload
  $('slip').addEventListener('change',function(){ var f=this.files&&this.files[0]; $('fileTxt').textContent=f?f.name:'Tap to choose the screenshot'; $('fileBox').classList.toggle('has',!!f); });
  $('slipSend').addEventListener('click',function(){
    var f=$('slip').files&&$('slip').files[0];
    if(!f){ msg('Choose the payment screenshot first.',true); return; }
    if(f.size>8*1024*1024){ msg('That image is too big (max 8 MB).',true); return; }
    var b=this; b.disabled=true; b.textContent='Checking your payment…'; msg('');
    var fd=new FormData(); fd.append('slip',f);
    fetch('/magic-links/'+encodeURIComponent(T.token)+'/redeem',{method:'POST',body:fd})
      .then(function(r){return r.json();})
      .then(function(j){
        b.disabled=false; b.textContent='Send screenshot';
        if(String(j.status)!=='1'){ msg(j.message||'Could not send it. Please try again.',true); return; }
        var v=(j.data||{}).verificationStatus;
        T.state=v==='verified'?'active':v==='verified_waiting_signup'?'signup':'review';
        result(T.state);
      })
      .catch(function(){ b.disabled=false; b.textContent='Send screenshot'; msg('No connection. Please try again.',true); });
  });

  // Online
  $('olGo').addEventListener('click',function(){
    var phone=$('olPhone').value.replace(/\\D/g,''), email=$('olEmail').value.trim();
    if(/^92\\d{10}$/.test(phone)) phone='0'+phone.slice(2);
    if(!/^03\\d{9}$/.test(phone)){ msg('Enter your mobile number like 03XX XXXXXXX.',true); return; }
    if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)){ msg('Enter a valid email for your receipt.',true); return; }
    var b=this; b.disabled=true; b.textContent='Opening secure payment…'; msg('');
    fetch('/pay/'+encodeURIComponent(T.token)+'/online',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({msisdn:phone,email:email,name:D.name||''})})
      .then(function(r){return r.json();})
      .then(function(j){
        if(String(j.status)==='1'&&j.data&&j.data.url){ window.location.href=j.data.url; return; }
        b.disabled=false; b.textContent='Continue to secure payment'; msg(j.message||'Online payment is not available right now. Use bank transfer.',true);
      })
      .catch(function(){ b.disabled=false; b.textContent='Continue to secure payment'; msg('No connection. Please try again.',true); });
  });

  // Results
  function stores(show){
    var s=D.store||{}, h='';
    if(show&&s.android) h+='<a href="'+esc(s.android)+'" target="_blank" rel="noopener">Get Fit Her on Google Play</a>';
    if(show&&s.ios) h+='<a href="'+esc(s.ios)+'" target="_blank" rel="noopener">Get Fit Her on the App Store</a>';
    $('resStores').innerHTML=h;
  }
  function result(state){
    var who=T.signupWith||'this number';
    var R={
      active:['Payment received','Your plan is active. Open the Fit Her app and join your first live class.',true],
      signup:['Payment received','Download Fit Her and sign up with '+who+'. Your plan starts by itself.',true],
      review:['Screenshot received','We are checking your payment, usually within an hour. You will get a message when your plan starts.',false],
      online_review:['Payment received','We are confirming your online payment. You will get a message when your plan starts.',false],
      online_failed:['Payment did not go through','No money was taken. Try again or pay by bank transfer.',false],
      expired:['This payment link has expired','Message us on WhatsApp and we will send you a new one.',false],
      cancelled:['This payment link was replaced','Use the newest link we sent you, or message us on WhatsApp.',false]
    }[state]||['Thank you','We will be in touch soon.',false];
    sheet.hidden=false; $('payMain').hidden=true; $('payResult').hidden=false;
    $('resTitle').textContent=R[0]; $('resText').textContent=R[1]; stores(R[2]);
    var tick=document.querySelector('#payResult .tick'); if(tick) tick.style.display=/expired|cancelled|failed/.test(state)?'none':'';
    if(state==='online_failed'){ T.state='open'; var again=document.createElement('button'); again.className='cta'; again.type='button'; again.textContent='Try again'; again.onclick=function(){ again.remove(); open(); }; $('resStores').appendChild(again); }
  }
  if(T.state!=='open') result(T.state);
  else if(/[?&]online=failed/.test(location.search)) result('online_failed');
})();`;

module.exports = { css, html, script };
