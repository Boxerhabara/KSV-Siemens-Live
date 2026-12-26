"use strict";

(() => {
  const P=globalThis.KSVPlanung;
  const settings=globalThis.KSVAnmeldungProjekt;
  const id=new URL(location.href).searchParams.get("id");
  const preview=new URLSearchParams(location.hash.slice(1)).get("vorschau");
  const el=id=>document.getElementById(id);
  const form=el("buchung"), people=el("personen");
  let event,done=false,busy=false,request=0,group,signature;

  function slotText(slot) {
    return P.dateText(slot.datum)+" · "+slot.zeit+" Uhr";
  }

  function options(select,opts,label) {
    const previous=select.value;
    select.replaceChildren(new Option(label,""),...opts.map(({value,text,disabled})=>{
      const option=new Option(text,value);
      option.disabled=!!disabled;
      return option;
    }));
    if(opts.some(o=>o.value===previous))select.value=previous;
  }

  function updateStarts() {
    for (const field of people.children) {
      const starts=[...field.querySelectorAll(".start")];
      const selected=starts.map(line=>line.querySelector('[name="slot"]').value);
      field.querySelector(".startNeu").disabled=starts.length>=5;
      starts.forEach((line,i)=>{
        line.querySelector(".startEntfernen").hidden=starts.length===1;
        const time=line.querySelector('[name="slot"]');
        options(time,event.slots.map(slot=>({value:slot.id,text:slotText(slot)+(slot.frei?" · "+slot.frei+" frei":" · ausgebucht"),
          disabled:(!slot.frei||selected.some((value,j)=>j!==i&&value===slot.id))&&time.value!==slot.id})), "Startzeit wählen");
        const kal=line.querySelector('[name="kal"]');
        options(kal,event.kaliber.map(value=>({value,text:value})), "Kaliber wählen");
        kal.required=event.kaliber.length>1;
        kal.closest("label").hidden=event.kaliber.length<=1;
        if(event.kaliber.length===1)kal.value=event.kaliber[0];
      });
    }
  }

  function addStart(field) {
    const row=el("startVorlage").content.firstElementChild.cloneNode(true);
    field.querySelector(".starts").append(row);
    row.querySelector('[name="slot"]').addEventListener("change",updateStarts);
    row.querySelector(".startEntfernen").addEventListener("click",()=>{row.remove();updateStarts()});
    updateStarts();
  }

  function labelPeople() {
    [...people.children].forEach((field,i,all)=>{
      field.querySelector("legend").textContent="Person "+(i+1);
      field.querySelector(".personEntfernen").hidden=all.length===1;
    });
  }

  function addPerson() {
    const field=el("personVorlage").content.firstElementChild.cloneNode(true);
    people.append(field);
    field.querySelector(".startNeu").addEventListener("click",()=>addStart(field));
    field.querySelector(".personEntfernen").addEventListener("click",()=>{field.remove();labelPeople()});
    addStart(field);
    labelPeople();
  }

  async function refresh() {
    if(done)return;
    const seq=++request;
    try {
      const data=preview?JSON.parse(preview):await P.publicRpc(settings,"lesen",{p_id:id});
      if(seq!==request||done)return;
      event=data;
      el("titel").textContent=data?.name||"Bewerbsanmeldung";
      if(data){
        const range=P.dateText(data.start)+(data.ende!==data.start?" – "+P.dateText(data.ende):"");
        const price=data.nenngeld&&Number(data.nenngeld)>0?new Intl.NumberFormat("de-AT",{style:"currency",currency:"EUR"}).format(Number(data.nenngeld)/100)+" pro Start · ":"";
        el("eckdaten").textContent=[range,data.ort,price+"Zahlung vor Ort"].filter(Boolean).join(" · ");
        el("kontakt").textContent=data.kontakt?"Für Änderungen wende dich bitte an "+data.kontakt+".":"Für Änderungen wende dich direkt an den Verein.";
      }
      el("eckdaten").hidden=!data;
      el("status").textContent=preview?"Vorschau für den Verein. Meldeschluss am "+P.dateText(data.frist)+" um 23:59 Uhr.":
        !data?"Der Anmeldelink ist derzeit nicht freigegeben.":
        !data.offen?"Die Anmeldung ist geschlossen.":"Meldeschluss am "+P.dateText(data.frist)+" um 23:59 Uhr.";
      el("termine").hidden=!data?.slots.length||!data?.offen;
      form.hidden=!data?.offen||!data.slots.some(slot=>slot.frei);
      el("startzeiten").replaceChildren(...(data?.slots||[]).map(slot=>{
        const li=document.createElement("li");
        li.textContent=slotText(slot)+(slot.frei?" · "+slot.frei+" frei":" · ausgebucht");
        if(!slot.frei)li.className="voll";
        return li;
      }));
      if(data&&!form.hidden){
        if(!people.children.length)addPerson();
        else updateStarts();
      }
    }catch(error){
      if(seq!==request||done)return;
      form.hidden=true;
      el("status").textContent="Die Startzeiten konnten nicht geladen werden. Versuche es in Kürze erneut.";
    }
  }

  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(!event||busy||preview)return;
    busy=true;
    const submit=el("absenden");
    submit.disabled=true;
    el("fehler").textContent="";
    try {
      const starts=[...people.children].flatMap(field=>{
        const person=P.contact(Object.fromEntries([...field.querySelectorAll("input")].map(input=>[input.name,input.value])));
        return [...field.querySelectorAll(".start")].map(line=>({...person,slot:line.querySelector('[name="slot"]').value,kal:line.querySelector('[name="kal"]').value}));
      });
      const p_von=form.elements.von.value;
      const fingerprint=JSON.stringify([p_von,starts]);
      if(signature!==fingerprint){signature=fingerprint;group=P.id()}
      const saved=await P.publicRpc(settings,"buchen",{p_id:id,p_gruppe:group,p_von,p_starts:starts});
      if(!saved?.reserviert)throw new Error("Die Buchung konnte nicht bestätigt werden. Bitte versuche es erneut.");
      done=true;
      form.hidden=true;
      el("termine").hidden=true;
      el("status").textContent="";
      for (const start of starts) {
        const slot=event.slots.find(item=>item.id===start.slot);
        const li=document.createElement("li");
        li.textContent=P.personName(start)+" · "+(slot?slotText(slot):"Startzeit gespeichert")+(start.kal?" · "+start.kal:"");
        el("gebucht").append(li);
      }
      el("erfolg").hidden=false;
    }catch(error){
      await refresh();
      (form.hidden?el("status"):el("fehler")).textContent=error.message;
    }finally{
      busy=false;submit.disabled=false;
    }
  });
  if(!preview&&(!id||!/^[a-f0-9-]{36}$/i.test(id))){
    el("status").textContent="Dieser Anmeldelink ist ungültig.";
    return;
  }
  el("personNeu").addEventListener("click",addPerson);
  if(preview){
    el("absenden").disabled=true;
    el("absenden").textContent="Anmeldung absenden · Vorschau";
  }else{
    addEventListener("focus",()=>{if(!busy)void refresh()});
    setInterval(()=>{if(!busy&&document.visibilityState==="visible")void refresh()},20000);
  }
  void refresh();
})();
