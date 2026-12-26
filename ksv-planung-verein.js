"use strict";

globalThis.KSVPlanungVerein = (() => {
  const P=globalThis.KSVPlanung;
  let selected="";
  const current=()=>S.planungen?.[selected];
  const fmt=slot=>P.dateText(slot.datum)+" · "+slot.zeit+" Uhr";
  const e=value=>esc(value);
  const geld=new Intl.NumberFormat("de-AT",{style:"currency",currency:"EUR"});
  const geldText=cent=>geld.format(Number(cent||0)/100);
  const confirmed=plan=>TEAM.data?.base?.planungen?.[plan.id];
  const writeable=()=>!TEAM.data?.session || navigator.onLine!==false;
  function url(plan,vorschau=false) {
    const link=new URL("anmeldung.html",location.href);
    if(vorschau){
      const {name,ort,start,ende,frist,nenngeld,kontakt,kaliber}=plan;
      const slots=P.slots(plan).filter(s=>s.online>0).map(s=>({
        id:s.id,datum:s.datum,zeit:s.zeit,frei:P.availability(plan,s,S).free
      }));
      link.hash=new URLSearchParams({vorschau:JSON.stringify({name,ort,start,ende,frist,nenngeld,kontakt,kaliber,slots,offen:true})}).toString();
      return link.href;
    }
    link.searchParams.set("id",plan.id);
    return link.href;
  }
  function feld(name,label,value="",type="text",extra="") {
    return `<label>${label}<input name="${name}" type="${type}" value="${e(value)}" ${extra}></label>`;
  }

  function view() {
    const list=Object.values(S.planungen||{}).sort((a,b)=>a.start.localeCompare(b.start)||a.name.localeCompare(b.name));
    const plan=current();
    return `<div class="flex bp-kopf"><h2 class="sp">Bewerb-Planung</h2><button class="b" id="bpNeu">+ Planung anlegen</button></div>
      ${list.length?`<label class="bp-liste">Veranstaltung<select id="bpAuswahl"><option value="">Planung auswählen</option>
        ${list.map(p=>`<option value="${e(p.id)}" ${p===plan?"selected":""}>${e(p.name)} · ${e(P.dateText(p.start))}</option>`).join("")}</select></label>`:
        '<div class="card info">Lege eine Planung an und verknüpfe sie mit einem bestehenden Bewerb oder bereite einen neuen vor.</div>'}
      ${plan?detail(plan):""}`;
  }

  function detail(plan) {
    const published=!!confirmed(plan)?.publiziert;
    const slots=P.slots(plan);
    const linked=S.bewerbe[plan.bewerbId];
    const status=published?(plan.frist<today()||linked?.status==="abgeschlossen"?"Anmeldung geschlossen":"Anmeldung freigegeben"):
      plan.publiziert?"Freigabe wartet auf Abgleich":"Entwurf";
    return `<div class="card">
      <div class="flex"><h3 class="sp">${e(plan.name)}</h3><span class="pill">${status}</span>
      <button class="b g" id="bpEckdaten">Eckdaten bearbeiten</button></div>
      <p class="small muted">${e(P.dateText(plan.start))}${plan.ende!==plan.start?" – "+e(P.dateText(plan.ende)):""}${plan.ort?" · "+e(plan.ort):""} · ${e(geldText(plan.nenngeld))} vor Ort</p>
      <p class="small">Meldeschluss ${e(P.dateText(plan.frist))} · 23:59 Uhr</p>
      <div class="flex">
        ${plan.publiziert?'<button class="b g" id="bpPublizieren">Anmeldung schließen</button>':'<button class="b" id="bpPublizieren">Anmeldung veröffentlichen</button>'}
        <a class="b g" href="${e(url(plan,!published))}" target="_blank" rel="noopener">${published?"Anmeldeseite ansehen":"Anmeldeseite in Vorschau"}</a>
        ${published?'<button class="b g" id="bpLink">Link kopieren</button>':""}
        ${TEAM.data?.session?'<button class="b g" id="bpAbgleich">Anmeldungen abgleichen</button>':""}
      </div>
    </div>
    <div class="bp-layout">
      <div class="card">
        <h3 class="sp">Bewerb zuordnen</h3>
        <p>${linked?e(linked.name):"Neuen Bewerb bei Übernahme anlegen"}</p>
        ${linked?'<button class="b g" id="bpAufstellung">Aufstellung öffnen</button>':""}
        ${linked?'<button class="b g" id="bpZeitenImport">Startzeiten aus Aufstellung einlesen</button>':""}
        <h3>Startzeiten</h3>
        <button class="b g" id="bpNeueZeit">+ Startzeit hinzufügen</button>
        ${slots.map(slot=>`<div class="bp-zeit"><strong>${e(fmt(slot))}</strong><br>
         <span class="small muted">${slot.staende.length} Stände · ${slot.online} online</span>
         <button class="b g sm" data-bp-zeit="${e(slot.id)}">Bearbeiten</button></div>`).join("")}
      </div>
      <div class="card">
        <div class="flex"><h3 class="sp">Anmeldungen nach Startzeit</h3><button class="b g" id="bpManuell" ${slots.length?"":"disabled"}>+ Manuell anmelden</button></div>
        ${slots.map(slot=>zeitgruppe(plan,slot)).join("")}
        ${!slots.length?'<p class="small muted">Lege zuerst eine Startzeit mit Standnummern an.</p>':""}
        <div class="right"><button class="b" id="bpTransfer" ${P.active(plan).some(m=>m.stand&&!m.sid)?"":"disabled"}>In Aufstellung übernehmen</button></div>
      </div>
    </div>`;
  }

  function zeitgruppe(plan,slot) {
    const info=P.availability(plan,slot,S);
    const meldungen=P.bookings(plan,slot).sort((a,b)=>P.personName(a).localeCompare(P.personName(b),"de-AT"));
    return `<details class="bp-gruppe" open><summary><strong>${e(fmt(slot))}</strong> <span class="pill">${info.taken} von ${slot.staende.length} belegt · ${info.free} online frei</span></summary>
    ${meldungen.length?`<div class="tw"><table><thead><tr><th>Name</th><th>Stand</th><th>Kaliber</th><th>Angemeldet von</th><th>Aktionen</th></tr></thead>
      <tbody>${meldungen.map(m=>`<tr><td><strong>${e(P.personName(m))}</strong>${P.duplicateName(plan,m)?'<br><span class="bp-warn">Gleicher Name · prüfen</span>':""}
      ${m.sid?'<br><span class="small muted">Übernommen</span>':""}${m.verein?"<br>"+e(m.verein):""}</td>
      <td>${e(m.stand||"Offen")}</td><td>${m.kal?`<span class="pill bp-kal">${e(m.kal)}</span>`:"–"}</td><td>${e(m.von)}</td>
      <td><div class="flex"><button class="b g sm" data-bp-meldung="${e(m.id)}" ${info.started?"disabled":""}>Bearbeiten</button>
      <button class="b g sm" data-bp-mail="${e(m.id)}">Bestätigung kopieren</button></div></td></tr>`).join("")}</tbody></table></div>`:
      '<p class="small muted">Noch keine Anmeldungen.</p>'}
    </details>`;
  }

  function speichern(plan,changes) {
    const vorher=batch;
    batch=true;
    try {
      if (!S.planungen)S.planungen={};
      for (const p of changes?.person||[])put("schuetzen",p);
      if(changes?.bewerb)put("bewerbe",changes.bewerb);
      put("planungen",plan);
    } finally { batch=vorher }
    const gespeichert=saveLocal();
    render(true);
    return gespeichert;
  }

  function termImport(plan,b) {
    for (const p of b?.plan||[]) {
      if (!datumLesen(p.datum)||!zeitLesen(p.zeit)||p.datum<plan.start||p.datum>plan.ende||
          p.dg||Object.values(plan.slots).some(s=>P.sameTime(s,p)))continue;
      const staende=(p.staende||[]).map(s=>String(s.stand)).filter(s=>/^[0-9]{1,5}$/.test(s));
      if(!staende.length)continue;
      const id=P.id();
      plan.slots[id]={id,datum:p.datum,zeit:p.zeit,staende:[...new Set(staende)],online:0};
    }
  }

  function eckdaten(plan) {
    const links=Object.values(S.bewerbe).filter(b=>b.status!=="abgeschlossen"||b.id===plan?.bewerbId);
    const aktuell=plan||{start:today(),ende:today(),frist:"",kaliber:["GK","KK"]};
    const fixLink=!!plan&&P.active(plan).some(m=>m.sid);
    modal(`<h3>${plan?"Eckdaten bearbeiten":"Bewerb-Planung anlegen"}</h3>
      <form id="bpForm" class="grid">
      <label>Bewerbszuordnung<select name="bewerb" ${fixLink?"disabled":""}>
      <option value="">Neuen Bewerb vorbereiten</option>${links.map(b=>`<option value="${e(b.id)}" ${b.id===plan?.bewerbId?"selected":""}>${e(b.name)} · ${e(fmtD(b.start))}</option>`).join("")}</select></label>
      ${feld("name","Bewerbsname",plan?.name,"text","required maxlength=120")}
      ${feld("ort","Veranstaltungsort",plan?.ort,"text","maxlength=160")}
      ${feld("start","Beginn",aktuell.start,"date","required")}
      ${feld("ende","Ende",aktuell.ende,"date","required")}
      ${feld("frist","Meldeschluss um 23:59 Uhr",aktuell.frist||P.deadline(aktuell.start),"date","required")}
      ${feld("geld","Nenngeld in Euro pro Start",((plan?.nenngeld||0)/100).toFixed(2),"number","required min=0 step=0.01")}
      ${feld("kontakt","Vereins-E-Mail für Änderungen (optional)",plan?.kontakt,"email","maxlength=254")}
      <label>Serienprogramm<select name="programm">${Object.entries(PROGRAMME).filter(([key])=>key!=="frei"||aktuell.programm==="frei")
      .map(([key,p])=>`<option value="${e(key)}" ${key===(aktuell.programm||"3030halb")?"selected":""}>${e(p.name)}</option>`).join("")}</select></label>
      <fieldset><legend>Angebotene Kaliber</legend>${["GK","KK"].map(k=>`<label><input type="checkbox" name="kaliber" value="${k}" ${aktuell.kaliber.includes(k)?"checked":""}> ${k}</label>`).join("")}</fieldset>
      <div class="right"><button type="submit" class="b">Speichern</button></div></form>`,()=>{
      const f=$("#bpForm"), fields=f.elements;
      fields.start.onchange=()=>{
        fields.frist.value=P.deadline(fields.start.value);
        if(fields.ende.value<fields.start.value)fields.ende.value=fields.start.value;
      };
      fields.bewerb.onchange=()=>{
        const b=S.bewerbe[fields.bewerb.value];
        if(!b)return;
        fields.name.value=b.name;
        if(b.start)fields.start.value=b.start;
        fields.ende.value=b.ende||fields.start.value;
        fields.frist.value=P.deadline(fields.start.value);
        fields.geld.value=((startgeldCent(b)||0)/100).toFixed(2);
        if(PROGRAMME[b.programm])fields.programm.value=b.programm;
        for(const box of f.querySelectorAll("[name=kaliber]"))box.checked=kaliberErlaubt(b).includes(box.value);
      };
      f.onsubmit=event=>{
        event.preventDefault();
        const data=new FormData(f);
        const bId=fixLink?plan.bewerbId:data.get("bewerb");
        const b=S.bewerbe[bId];
        const base=plan?S.planungen[plan.id]:null;
        if(bId&&Object.values(S.planungen||{}).some(p=>p.id!==plan?.id&&p.bewerbId===bId)){
          toast("Für diesen Bewerb gibt es bereits eine Planung.");return;
        }
        const start=data.get("start"),ende=data.get("ende"),frist=data.get("frist");
        const kaliber=data.getAll("kaliber");
        if(ende<start||frist>=start){toast("Bitte Bewerbszeitraum und Meldeschluss prüfen.");return}
        if(!kaliber.length||b&&kaliber.some(k=>!kaliberErlaubt(b).includes(k))){
          toast("Bitte mindestens ein Kaliber aus dem verknüpften Bewerb auswählen.");return;
        }
        const draft={...base,id:base?.id||P.id(),bewerbId:bId||"",name:P.normalize(data.get("name")),
          ort:P.normalize(data.get("ort")),kontakt:P.normalize(data.get("kontakt")),start,ende,frist,kaliber,
          nenngeld:Math.round(Number(data.get("geld"))*100),programm:b?.programm||data.get("programm"),
          publiziert:!!base?.publiziert,slots:{...base?.slots},meldungen:{...base?.meldungen}};
        if(!draft.name||P.slots(draft).some(s=>s.datum<start||s.datum>ende)){
          toast("Bitte Bewerbsname und Zeitraum der vorhandenen Startzeiten prüfen.");return;
        }
        if(!base||base.bewerbId!==bId)termImport(draft,b);
        selected=draft.id;closeModal();void speichern(draft);
      };
    });
  }

  function zeitDialog(plan,slot) {
    const alt=slot||{datum:plan.start,zeit:"",staende:STANDARD_STAENDE,online:0};
    const buchungen=slot?P.bookings(plan,slot):[];
    modal(`<h3>${slot?"Startzeit bearbeiten":"Startzeit hinzufügen"}</h3><form id="bpZeitForm" class="grid">
      ${feld("datum","Datum",alt.datum,"date","required")}
      ${feld("zeit","Uhrzeit",alt.zeit,"time","required")}
      ${feld("staende","Standnummern, z. B. 16–20",alt.staende.join(", "),"text","required")}
      ${feld("online","Online buchbare Plätze",alt.online,"number","required min=0 max=60 step=1")}
      <div class="flex"><button class="b" type="submit">Speichern</button>
      ${slot&&!buchungen.length?'<button class="b d" type="button" id="bpZeitLoeschen">Startzeit entfernen</button>':""}</div></form>`,()=>{
      on("bpZeitLoeschen","click",()=>{
        const live=S.planungen[plan.id];
        if(P.bookings(live,slot).length){toast("Für diese Uhrzeit gibt es bereits Anmeldungen.");return}
        const slots={...live.slots};
        delete slots[slot.id];closeModal();void speichern({...live,slots});
      });
      $("#bpZeitForm").onsubmit=ev=>{
        ev.preventDefault();
        const live=S.planungen[plan.id],form=new FormData(ev.currentTarget);
        const id=slot?.id||P.id();
        const staende=parseStaende(String(form.get("staende")).replace(/[–—]/g,"-"));
        const neu={id,datum:form.get("datum"),zeit:form.get("zeit"),staende,online:Number(form.get("online"))};
        const aktuell=P.bookings(live,neu);
        if(neu.datum<live.start||neu.datum>live.ende||!staende.length||neu.online>staende.length||
           P.slots(live).some(s=>s.id!==id&&P.sameTime(s,neu))){
          toast("Bitte Datum, Uhrzeit und Anzahl der Plätze prüfen.");return;
        }
        if(aktuell.length&&(!P.sameTime(slot,neu)||aktuell.some(m=>m.stand&&!staende.includes(m.stand)))||
           P.availability(live,neu,S).taken>staende.length){
          toast("Bitte zuerst die betroffenen Anmeldungen verschieben.");return;
        }
        closeModal();void speichern({...live,slots:{...live.slots,[id]:neu}});
      };
    });
  }

  function meldungsDialog(plan,old) {
    const b=old||{};
    const angebot=P.slots(plan).filter(s=>!P.availability(plan,s,S).started);
    const kandidaten=Object.values(S.schuetzen).filter(s=>P.personKey(s)===P.personKey(b)||
      (P.personKey({...s,email:b.email})===P.personKey(b)&&b.vorname));
    modal(`<h3>${old?"Anmeldung bearbeiten":"Anmeldung eintragen"}</h3><form id="bpMeldungForm" class="grid">
      ${feld("vorname","Vorname",b.vorname,"text","required maxlength=100")}
      ${feld("nachname","Nachname",b.nachname,"text","required maxlength=100")}
      ${feld("email","E-Mail",b.email,"email","required maxlength=254")}
      ${feld("telefon","Telefonnummer (optional)",b.telefon,"tel","maxlength=80")}
      ${feld("verein","Verein (optional)",b.verein,"text","maxlength=160")}
      ${feld("von","Angemeldet von",b.von,"text","maxlength=200")}
      <label>Startzeit<select name="slot" required>${angebot.map(s=>`<option value="${e(s.id)}" ${s.id===b.slot?"selected":""}>${e(fmt(s))}</option>`).join("")}</select></label>
      <label>Kaliber<select name="kal" required>${plan.kaliber.map(k=>`<option ${k===b.kal?"selected":""}>${e(k)}</option>`).join("")}</select></label>
      <label>Stand<select name="stand" ${b.sid?"required":""}></select></label>
      <label>Schützenstamm<select name="person" ${b.sid?"disabled":""}><option value="">Bei der Übernahme zuordnen</option>
      <option value="__neu" ${b.personId==="__neu"?"selected":""}>Neue Person anlegen</option>
      ${kandidaten.map(p=>`<option value="${e(p.id)}" ${(b.sid||b.personId)===p.id?"selected":""}>${e(P.personName(p))}${p.email?" · "+e(p.email):""}</option>`).join("")}</select></label>
      <div class="flex"><button type="submit" class="b">Speichern</button>
      ${old?'<button type="button" class="b d" id="bpAbmelden">Abmelden</button>':""}</div></form>`,()=>{
      const f=$("#bpMeldungForm"),fields=f.elements;
      const standOptionen=()=>{
        const slot=plan.slots[fields.slot.value],auswahl=fields.stand.value||b.stand;
        fields.stand.replaceChildren(new Option("Stand offen",""),...(slot?P.assignable(plan,b,slot,S):[]).map(stand=>new Option("Stand "+stand,stand)));
        fields.stand.value=[...fields.stand.options].some(o=>o.value===auswahl)?auswahl:"";
      };
      fields.slot.onchange=standOptionen;standOptionen();
      on("bpAbmelden","click",()=>{
        closeModal();
        bestaetigen(`${e(P.personName(old))} für diese Startzeit abmelden?`,()=>editMeldung(plan,old,null),"Abmelden");
      });
      f.onsubmit=ev=>{ev.preventDefault();editMeldung(plan,old,Object.fromEntries(new FormData(f)))};
    });
  }

  function editMeldung(plan,old,input) {
    try{
      const live=S.planungen[plan.id],b=S.bewerbe[live.bewerbId];
      const prev=old?live.meldungen[old.id]:null;
      if(old&&(!prev||prev.abgemeldet||P.availability(live,live.slots[prev.slot],S).started))throw new Error("Diese Anmeldung ist nicht mehr bearbeitbar.");
      const neu=input?{...prev,...P.contact(input),id:prev?.id||P.id(),online:!!prev?.online,
        von:P.normalize(input.von)||P.personName(input),slot:input.slot,kal:input.kal,stand:input.stand,
        personId:prev?.sid||input.person||"",erstellt:prev?.erstellt||new Date().toISOString()}:
        {...prev,abgemeldet:new Date().toISOString()};
      const editStand=prev?.sid?planVerschieben(b,live,neu):null;
      const angepasst=editStand?{...S,bewerbe:{...S.bewerbe,[b.id]:editStand}}:S;
      if(input){
        const slot=live.slots[neu.slot];
        if(slot&&neu.stand&&!P.assignable(live,neu,slot,S).includes(neu.stand))throw new Error("Dieser Stand ist bereits vergeben.");
        // Die frühere Belegung zählt beim Umbuchen nur am bisherigen Termin.
        P.validateBooking(live,neu,angepasst);
      }
      closeModal();
      void speichern({...live,meldungen:{...live.meldungen,[neu.id]:neu}},editStand?{bewerb:editStand}:null);
    }catch(error){toast(error.message)}
  }

  function planVerschieben(b,plan,m) {
    if(!b)throw new Error("Der verknüpfte Bewerb fehlt.");
    const pa=structuredClone(b.plan||[]);
    for(const p of pa){
      for(const row of p.staende||[]){
        if(row.anmeldungId!==m.id)continue;
        if(p.dg)throw new Error("Dieser Durchgang wurde bereits gestartet.");
        delete row.anmeldungId;row.sid="";delete row.kal;
      }
    }
    if(m.abgemeldet)return {...b,plan:pa};
    const slot=plan.slots[m.slot];
    if(!slot||!m.stand)throw new Error("Bitte eine Standnummer auswählen.");
    let zeit=pa.find(p=>P.sameTime(p,slot));
    if(!zeit){zeit={id:P.id(),datum:slot.datum,zeit:slot.zeit,staende:[]};pa.push(zeit)}
    if(zeit.dg)throw new Error("Dieser Durchgang wurde bereits gestartet.");
    for(const stand of slot.staende){
      if(!zeit.staende.some(s=>String(s.stand)===stand))zeit.staende.push({stand,sid:""});
    }
    const row=zeit.staende.find(s=>String(s.stand)===m.stand);
    if(!row||row.sid||zeit.staende.some(s=>s.sid===m.sid))throw new Error("Stand oder Person ist in dieser Startzeit bereits eingeteilt.");
    Object.assign(row,{sid:m.sid,kal:m.kal,anmeldungId:m.id});
    return {...b,plan:pa};
  }

  function vorbereiten(plan,state) {
    let b=state.bewerbe[plan.bewerbId];
    if(plan.bewerbId&&!b)throw new Error("Der verknüpfte Bewerb ist nicht mehr vorhanden.");
    if(!b){
      const programm=PROGRAMME[plan.programm];
      if(!programm?.serien?.length)throw new Error("Bitte ein Serienprogramm für den Bewerb auswählen.");
      b={id:P.id(),name:plan.name,start:plan.start,ende:plan.ende,programm:plan.programm,
        serien:structuredClone(programm.serien),kaliber:plan.kaliber,startgeldCent:plan.nenngeld,status:"offen",teilnehmer:[]};
    }
    b={...b,teilnehmer:[...(b.teilnehmer||[])]};
    const meldungen={...plan.meldungen},personen={...state.schuetzen},neu=[];
    const assigned=new Map(P.active(plan).filter(m=>m.sid).map(m=>[P.personKey(m),m.sid]));
    for(const m of P.active(plan).filter(m=>m.stand&&!m.sid)){
      const key=P.personKey(m);
      const gleiche=Object.values(personen).filter(s=>P.personKey({...s,email:m.email})===key);
      const genau=gleiche.filter(s=>P.personKey(s)===key);
      let sid=assigned.get(key)||(personen[m.personId]?.id);
      if(!sid&&m.personId!=="__neu"&&genau.length===1)sid=genau[0].id;
      if(!sid&&m.personId!=="__neu"&&gleiche.length){
        throw new Error("Bitte die Zuordnung für "+P.personName(m)+" in der Anmeldung auswählen.");
      }
      if(!sid){sid=P.id();const person={...P.contact(m),id:sid};personen[sid]=person;neu.push(person)}
      if(!kaliberErlaubt(b).includes(m.kal))throw new Error("Das Kaliber ist im verknüpften Bewerb nicht zugelassen.");
      assigned.set(key,sid);
      const eintrag={...m,sid,personId:sid};
      P.validateBooking({...plan,meldungen},eintrag,{...state,bewerbe:{...state.bewerbe,[b.id]:b}});
      b=planVerschieben(b,plan,eintrag);
      if(!b.teilnehmer.some(t=>t.sid===sid))b.teilnehmer.push(teilnehmerMeldung(b,sid));
      meldungen[m.id]=eintrag;
    }
    return {plan:{...plan,bewerbId:b.id,meldungen},bewerb:b,person:neu};
  }

  async function veroeffentlichen(plan) {
    if(!TEAM.data?.session||!writeable()){toast("Bitte zuerst online bei der gemeinsamen Datenbank anmelden.");return}
    if(TEAM.data.settings.url!==TEAM_PROJEKT.url){toast("Die öffentliche Anmeldeseite muss für dieses Supabase-Projekt eingerichtet werden.");return}
    if(!plan.publiziert&&(!P.slots(plan).some(s=>s.online>0)||plan.frist<today())){
      toast("Bitte Online-Plätze und einen gültigen Meldeschluss festlegen.");return;
    }
    const knopf=$("#bpPublizieren");if(knopf)knopf.disabled=true;
    try {
      await P.publicRpc(TEAM.data.settings,"lesen",{p_id:plan.id});
      if(!await speichern({...S.planungen[plan.id],publiziert:!plan.publiziert}))return;
      if(!await TEAM.run())toast(TEAM.lastError?.detail||"Die Änderung wartet auf den Abgleich.");
      else render(true);
    }catch(error){toast(error.message)}
    finally{if(knopf)knopf.disabled=false}
  }

  function bind() {
    on("bpNeu","click",()=>eckdaten());
    on("bpAuswahl","change",e=>{selected=e.target.value;render()});
    const plan=current();
    if(!plan)return;
    on("bpEckdaten","click",()=>eckdaten(plan));
    on("bpPublizieren","click",()=>veroeffentlichen(plan));
    on("bpLink","click",()=>kopieren(url(plan),"Anmeldelink kopiert."));
    on("bpAbgleich","click",async()=>{if(await TEAM.run())render(true);else toast(TEAM.lastError?.detail||TEAM.message)});
    on("bpAufstellung","click",()=>{
      UI.view="bewerbe";UI.bewerbId=plan.bewerbId;UI.tab="teilnehmer";UI.tnSub="aufstellung";location.hash="bewerbe";render();
    });
    on("bpZeitenImport","click",()=>{
      const kopie=structuredClone(plan);
      termImport(kopie,S.bewerbe[plan.bewerbId]);void speichern(kopie);
    });
    on("bpNeueZeit","click",()=>zeitDialog(plan));
    on("bpManuell","click",()=>meldungsDialog(plan));
    onAll("[data-bp-zeit]","click",el=>zeitDialog(plan,plan.slots[el.dataset.bpZeit]));
    onAll("[data-bp-meldung]","click",el=>meldungsDialog(plan,plan.meldungen[el.dataset.bpMeldung]));
    onAll("[data-bp-mail]","click",el=>kopieren(P.manualText(plan,plan.meldungen[el.dataset.bpMail]),"Bestätigungstext kopiert."));
    on("bpTransfer","click",()=>{
      try{
        const neu=vorbereiten(S.planungen[plan.id],S);
        void speichern(neu.plan,neu);
        toast("Eingeteilte Anmeldungen in die Aufstellung übernommen.");
      }catch(error){toast(error.message)}
    });
  }

  return {view,bind,vorbereiten};
})();
