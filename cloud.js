/* Pulse fora do Claude: login, dados e arquivos no Supabase, com fila offline.
   Expõe window.claude.use('db'|'user'|'assets') no mesmo formato que o app já usa. */
(function(){
  const SB_URL='https://qosveqvjgtxpfiwfjame.supabase.co';
  const SB_KEY='sb_publishable_gva0VmeLmvok5n7Qc86Bag_GhAmhFtU';
  const CLAUDE_URL='https://claude.ai/artifact/W3WjMxo63PG4wETCrdoB8D';
  if(window.claude&&window.claude.use)return; // dentro do Claude, nada a fazer
  window.PULSE_CLOUD=true;
  window.PULSE_CLAUDE_URL=CLAUDE_URL;
  window.PULSE_BLOB={};
  const sb=window.supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:'pulse-auth'}});
  window.PULSE_SB=sb;
  let UID=null;
  const ls={get:k=>{try{return JSON.parse(localStorage.getItem(k)||'null');}catch(e){return null;}},set:(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}};
  const ck=()=>'pulse-cache-'+UID, ok=()=>'pulse-outbox-'+UID, uk=()=>'pulse-urls-'+UID;
  const cache=()=>ls.get(ck())||{}, outbox=()=>ls.get(ok())||{};
  const timeout=(p,ms)=>Promise.race([p,new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),ms))]);
  function emit(){const n=Object.keys(outbox()).length;window.dispatchEvent(new CustomEvent('pulse-sync',{detail:{pending:n,online:navigator.onLine}}));}
  function applyOutbox(docs){const ob=outbox();for(const id in ob){if(ob[id].op==='del')delete docs[id];else docs[id]=ob[id].data;}return docs;}

  /* URLs assinadas para fotos e vídeos (bucket privado) */
  const URLS=Object.assign({},ls.get('pulse-urls-tmp')||{});
  async function signAll(paths){
    const saved=ls.get(uk())||{},now=Date.now(),need=[];
    paths.forEach(p=>{const s=saved[p];if(s&&s.exp>now+864e5)window.PULSE_BLOB[p]=s.url;else need.push(p);});
    if(need.length){
      try{const {data}=await timeout(sb.storage.from('media').createSignedUrls(need,7*86400),10000);
        (data||[]).forEach(x=>{if(x&&x.signedUrl&&x.path){saved[x.path]={url:x.signedUrl,exp:now+7*864e5};window.PULSE_BLOB[x.path]=x.signedUrl;}});
        ls.set(uk(),saved);}catch(e){}
    }
  }
  const assetPaths=docs=>Object.values(docs).map(d=>d&&d.assetId).filter(a=>typeof a==='string'&&a.indexOf('/')>0);

  let flushing=false;
  async function flush(){
    if(flushing||!UID||!navigator.onLine)return;flushing=true;
    try{
      const ob=outbox();
      for(const id of Object.keys(ob)){
        const it=ob[id];
        try{
          if(it.op==='del'){const {error}=await timeout(sb.from('docs').delete().eq('user_id',UID).eq('id',id),10000);if(error)throw error;}
          else{const {error}=await timeout(sb.from('docs').upsert({user_id:UID,id,data:it.data,updated_at:new Date().toISOString()},{onConflict:'user_id,id'}),10000);if(error)throw error;}
          const cur=outbox();if(cur[id]&&cur[id].ts===it.ts){delete cur[id];ls.set(ok(),cur);}
        }catch(e){break;}
      }
    }finally{flushing=false;emit();}
  }
  window.addEventListener('online',flush);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')flush();});
  setInterval(flush,60000);

  const idOf=path=>String(path).split('/').pop();
  const snapOf=docs=>({docs:Object.keys(docs).map(id=>({id,data:()=>docs[id]}))});
  const db={
    collection(){return{async get(){
      try{
        const {data,error}=await timeout(sb.from('docs').select('id,data').eq('user_id',UID),10000);
        if(error)throw error;
        const docs={};(data||[]).forEach(r=>{docs[r.id]=r.data;});
        applyOutbox(docs);ls.set(ck(),docs);
        await signAll(assetPaths(docs));flush();emit();
        return snapOf(docs);
      }catch(e){
        const docs=applyOutbox(cache());
        assetPaths(docs).forEach(p=>{const s=(ls.get(uk())||{})[p];if(s)window.PULSE_BLOB[p]=s.url;});
        emit();return snapOf(docs);
      }
    }};},
    doc(path){const id=idOf(path);return{
      async set(data){
        data=JSON.parse(JSON.stringify(data));
        const c=cache();c[id]=data;ls.set(ck(),c);
        const ob=outbox();ob[id]={op:'set',data,ts:Date.now()};ls.set(ok(),ob);
        flush();emit();
      },
      async delete(){
        const c=cache();delete c[id];ls.set(ck(),c);
        const ob=outbox();ob[id]={op:'del',ts:Date.now()};ls.set(ok(),ob);
        flush();emit();
      }
    };}
  };
  const assets={
    async upload(file){
      if(!navigator.onLine)throw new Error('offline');
      const ext=((file.name||'').match(/\.[a-z0-9]{1,5}$/i)||[''])[0].toLowerCase()||(file.type.indexOf('video')===0?'.mp4':'.jpg');
      const path=UID+'/'+(crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2))+ext;
      const {error}=await sb.storage.from('media').upload(path,file,{contentType:file.type||undefined,upsert:false});
      if(error)throw error;
      await signAll([path]);
      if(!window.PULSE_BLOB[path])window.PULSE_BLOB[path]=URL.createObjectURL(file);
      return {id:path,sizeBytes:file.size};
    },
    async delete(id){if(typeof id==='string'&&id.indexOf('/')>0){await sb.storage.from('media').remove([id]);}}
  };
  const user={async id(){return UID;}};

  /* Inteligência: mesmo formato do sample do Claude, servido por /api/ai (AI Gateway do Netlify) */
  const b64=blob=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=no;r.readAsDataURL(blob);});
  async function ask(input,opts,asJson){
    opts=opts||{};
    if(!navigator.onLine)throw new Error('Sem conexão. O treinador precisa de internet para responder.');
    let messages=typeof input==='string'?[{role:'user',content:input}]:(Array.isArray(input)?input.map(m=>({role:m.role,content:typeof m.content==='string'?m.content:JSON.stringify(m.content)})):[{role:'user',content:String(input)}]);
    const images=[];for(const im of (opts.images||[]).slice(0,4)){try{images.push({type:im.type||'image/jpeg',data:await b64(im)});}catch(e){}}
    const {data}=await sb.auth.getSession();const tk=data&&data.session&&data.session.access_token;
    const r=await fetch('/api/ai',{method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+(tk||'')},body:JSON.stringify({messages,images,tier:opts.modelTier==='complex'?'complex':'default',json:!!asJson})});
    if(!r.ok){let m='O treinador não respondeu agora. Tente de novo em instantes.';try{const j=await r.json();if(j&&j.error)m=j.error;}catch(e){}throw new Error(m);}
    const rd=r.body.getReader(),dec=new TextDecoder();let text='';
    for(;;){const {done,value}=await rd.read();if(done)break;text+=dec.decode(value,{stream:true});
      const i=text.indexOf('\n[[erro]]');if(i<0&&opts.onText)try{opts.onText({text})}catch(e){}}
    const ei=text.indexOf('\n[[erro]]');if(ei>=0){if(ei<5)throw new Error('O treinador não respondeu agora. Tente de novo em instantes.');text=text.slice(0,ei);}
    return text;
  }
  const sample=async(input,opts)=>({text:await ask(input,opts,false)});
  sample.json=async(input,opts)=>{const t=await ask(input,opts,true);
    const s=t.replace(/```(?:json)?/g,'');const a=s.indexOf('{'),b=s.lastIndexOf('}'),c=s.indexOf('['),d=s.lastIndexOf(']');
    const cand=(a>=0&&(c<0||a<c))?s.slice(a,b+1):s.slice(c,d+1);
    try{return JSON.parse(cand);}catch(e){throw new Error('A resposta veio incompleta. Tente de novo.');}};
  window.PULSE_AI=true;
  window.claude={use:async name=>name==='db'?db:name==='user'?user:name==='assets'?assets:name==='sample'?sample:null};

  /* Tela de entrada */
  function gateUI(resolve){
    const css=document.createElement('style');
    css.textContent='#pgate{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:24px;background:radial-gradient(120% 80% at 50% 60%,#2a1d17 0%,#111015 55%,#070609 100%);color:#F2ECE4;font-family:var(--font,system-ui)}'+
      '#pgate form{width:min(360px,100%);display:flex;flex-direction:column;gap:12px}'+
      '#pgate .pm{width:64px;height:64px;margin-bottom:8px}#pgate .pm path{stroke:#F2ECE4}#pgate .pm circle{fill:#FF5A2C}'+
      '#pgate h1{font-weight:200;font-size:2.4rem;letter-spacing:-.03em;margin:0}#pgate p{margin:0 0 6px;color:#8A8794;font-size:.95rem;line-height:1.45}'+
      '#pgate label{display:flex;flex-direction:column;gap:6px;font-size:.85rem;color:#c9c3bb}'+
      '#pgate input{font:inherit;font-size:1rem;padding:14px 16px;border-radius:16px;border:1px solid rgba(242,236,228,.16);background:rgba(242,236,228,.06);color:#F2ECE4;outline:none}'+
      '#pgate input:focus{border-color:#FF5A2C}'+
      '#pgate button{font:inherit;font-weight:600;font-size:1rem;padding:14px;border-radius:999px;border:0;cursor:pointer;min-height:50px}'+
      '#pgate .go{background:#FF5A2C;color:#0E0D11}#pgate .alt{background:transparent;color:#F2ECE4;border:1px solid rgba(242,236,228,.2)}'+
      '#pgate .err{color:#ff8f70;font-size:.9rem;min-height:1.2em}';
    document.head.append(css);
    const g=document.createElement('div');g.id='pgate';
    g.innerHTML='<form novalidate><svg class="pm" viewBox="0 0 120 120" fill="none" aria-hidden="true"><path d="M38 96 V60 A26 26 0 1 1 64 86" stroke-width="12" stroke-linecap="round"/><circle cx="64" cy="60" r="9"/></svg>'+
      '<h1>pulse</h1><p>Entre com a sua conta para sincronizar treinos, fotos e vídeos entre o celular e o computador.</p>'+
      '<label>E-mail<input type="email" name="email" autocomplete="username" inputmode="email" required></label>'+
      '<label>Senha<input type="password" name="pw" autocomplete="current-password" minlength="6" required></label>'+
      '<div class="err" role="alert"></div><button class="go" type="submit">Entrar</button><button class="alt" type="button">Criar minha conta</button></form>';
    document.body.append(g);
    const f=g.querySelector('form'),err=g.querySelector('.err'),bGo=g.querySelector('.go'),bAlt=g.querySelector('.alt');
    const msg=e=>{const m=String(e&&e.message||e||'');
      if(/invalid login/i.test(m))return 'E-mail ou senha incorretos.';
      if(/already registered|already exists/i.test(m))return 'Essa conta já existe. Toque em Entrar.';
      if(/not confirmed/i.test(m))return 'Confirme o e-mail pelo link que o Supabase enviou e tente de novo.';
      if(/signups not allowed|signup is disabled/i.test(m))return 'A criação de contas está desligada neste app.';
      if(/password/i.test(m))return 'A senha precisa ter pelo menos 6 caracteres.';
      if(/fetch|network|timeout/i.test(m))return 'Sem conexão. Para entrar pela primeira vez você precisa de internet.';
      return 'Não foi possível entrar. Tente de novo.';};
    const busy=b=>{bGo.disabled=bAlt.disabled=b;};
    const val=()=>({email:f.email.value.trim(),password:f.pw.value});
    f.addEventListener('submit',async e=>{e.preventDefault();err.textContent='';const v=val();if(!v.email||!v.password){err.textContent='Preencha e-mail e senha.';return;}
      busy(true);try{const {data,error}=await sb.auth.signInWithPassword(v);if(error)throw error;done(data.session);}catch(x){err.textContent=msg(x);}busy(false);});
    bAlt.addEventListener('click',async()=>{err.textContent='';const v=val();if(!v.email||v.password.length<6){err.textContent='Preencha o e-mail e uma senha com pelo menos 6 caracteres.';return;}
      busy(true);try{const {data,error}=await sb.auth.signUp(v);if(error)throw error;
        if(data.session)done(data.session);else err.textContent='Conta criada. Confirme pelo link no seu e-mail e depois toque em Entrar.';}catch(x){err.textContent=msg(x);}busy(false);});
    function done(s){UID=s.user.id;g.remove();resolve();}
  }
  window.pulseAuthGate=async function(){
    let s=null;
    try{const r=await sb.auth.getSession();s=r.data&&r.data.session;}catch(e){}
    if(s&&s.user){UID=s.user.id;return;}
    // offline com sessão antiga salva
    const raw=ls.get('pulse-auth');if(raw&&raw.user&&raw.user.id){UID=raw.user.id;return;}
    await new Promise(r=>gateUI(r));
  };
  window.pulseSignOut=async function(){try{await sb.auth.signOut();}catch(e){}location.reload();};
  window.pulseUserEmail=async function(){try{const r=await sb.auth.getSession();return r.data.session&&r.data.session.user.email||'';}catch(e){return '';}};

  /* Service worker e aviso de versão nova */
  if('serviceWorker' in navigator){
    window.addEventListener('load',()=>{navigator.serviceWorker.register('/sw.js').then(reg=>{
      const ask=()=>{if(window.pulseUpdateReady)window.pulseUpdateReady(()=>{if(reg.waiting)reg.waiting.postMessage('skip');});};
      if(reg.waiting&&navigator.serviceWorker.controller)ask();
      reg.addEventListener('updatefound',()=>{const w=reg.installing;if(!w)return;w.addEventListener('statechange',()=>{if(w.state==='installed'&&navigator.serviceWorker.controller)ask();});});
      setInterval(()=>reg.update().catch(()=>{}),30*60000);
      document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')reg.update().catch(()=>{});});
    }).catch(()=>{});});
    let reloaded=false;
    navigator.serviceWorker.addEventListener('controllerchange',()=>{if(reloaded)return;reloaded=true;location.reload();});
  }
})();
