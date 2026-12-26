"use strict";

globalThis.KSVPlanung = (() => {
  const normalize = value => String(value ?? "").trim().replace(/\s+/g, " ");
  const personName = person => [normalize(person.vorname),normalize(person.nachname)].join(" ");
  const nameKey = person => personName(person).toLowerCase();
  const personKey = person => JSON.stringify([nameKey(person),normalize(person.email).toLowerCase()]);
  const active = plan => Object.values(plan.meldungen || {}).filter(item => !item.abgemeldet);
  const slots = plan => Object.values(plan.slots || {}).sort((a,b) => (a.datum+a.zeit).localeCompare(b.datum+b.zeit));
  const sameTime = (a,b) => a && b && a.datum === b.datum && a.zeit === b.zeit;
  const timetable = (plan,slot,state) => (state.bewerbe[plan.bewerbId]?.plan || []).filter(item => sameTime(item,slot));
  const bookings = (plan,slot) => active(plan).filter(item => item.slot === slot.id);
  const dateText = value => String(value || "").split("-").reverse().join(".");
  const id = () => crypto.randomUUID();

  function deadline(start) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return "";
    const noon = new Date(start + "T12:00:00Z");
    const untilWednesday = (noon.getUTCDay()+4)%7 || 7;
    noon.setUTCDate(noon.getUTCDate()-untilWednesday-1);
    return noon.toISOString().slice(0,10);
  }

  function availability(plan,slot,state) {
    const term = timetable(plan,slot,state);
    const stands = term.flatMap(item => item.staende || []).filter(stand => stand.sid);
    const existing = new Set(stands.map(stand => stand.anmeldungId).filter(Boolean));
    const registrations = bookings(plan,slot);
    const taken = stands.length + registrations.filter(item => !existing.has(item.id)).length;
    return {
      taken,
      started:term.some(item => item.dg),
      free:Math.max(0,Math.min(slot.staende.length-taken,slot.online-registrations.filter(item => item.online).length))
    };
  }

  function contact(input) {
    const details = {
      vorname:normalize(input.vorname),nachname:normalize(input.nachname),email:normalize(input.email).toLowerCase(),
      telefon:normalize(input.telefon),verein:normalize(input.verein)
    };
    if (!details.vorname || !details.nachname || details.vorname.length>100 || details.nachname.length>100 ||
        details.email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email) ||
        details.telefon.length>80 || details.verein.length>160) {
      throw new Error("Bitte Vorname, Nachname und eine gültige E-Mail-Adresse angeben.");
    }
    return details;
  }

  function duplicateName(plan,booking) {
    return active(plan).some(item => item.id!==booking.id && nameKey(item)===nameKey(booking) &&
      personKey(item)!==personKey(booking) && !(item.personId && item.personId===booking.personId));
  }

  function validateBooking(plan,booking,state) {
    const slot = plan.slots[booking.slot];
    if (!slot || availability(plan,slot,state).started) throw new Error("Diese Startzeit ist nicht mehr verfügbar.");
    if (plan.kaliber.length && !plan.kaliber.includes(booking.kal)) throw new Error("Bitte ein angebotenes Kaliber auswählen.");
    const same = active(plan).filter(item => item.id!==booking.id &&
      (personKey(item)===personKey(booking) || booking.personId && booking.personId===item.personId));
    if (same.some(item => sameTime(plan.slots[item.slot],slot))) throw new Error("Diese Person ist zu dieser Uhrzeit bereits angemeldet.");
    if (same.length>=5) throw new Error("Für diese Person sind bereits fünf Starts gebucht.");
    const copy = {...plan,meldungen:{...plan.meldungen,[booking.id]:booking}};
    if (availability(copy,slot,state).taken>slot.staende.length) throw new Error("Diese Startzeit ist ausgebucht.");
  }

  function assignable(plan,booking,slot,state) {
    const occupied = timetable(plan,slot,state).flatMap(term => term.staende || [])
      .filter(stand => stand.sid && stand.anmeldungId!==booking.id).map(stand => String(stand.stand));
    const reserved = bookings(plan,slot).filter(item => item.id!==booking.id && item.stand).map(item => item.stand);
    return slot.staende.filter(stand => !occupied.includes(stand) && !reserved.includes(stand));
  }

  function manualText(plan,booking) {
    const starts = active(plan).filter(item => personKey(item)===personKey(booking))
      .sort((a,b) => {
        const x=plan.slots[a.slot], y=plan.slots[b.slot];
        return (x.datum+x.zeit).localeCompare(y.datum+y.zeit);
      });
    const dates = starts.map(item => {
      const slot = plan.slots[item.slot];
      return "- "+dateText(slot.datum)+" um "+slot.zeit+" Uhr"+(item.kal?" · "+item.kal:"");
    });
    return [
      "Betreff: Bestätigung deiner Anmeldung – "+plan.name,"","Servus "+booking.vorname+",","",
      "vielen Dank für deine Anmeldung! Wir haben folgende Startzeit(en) für dich eingeplant:","",...dates,"",
      "Das Nenngeld zahlst du vor Ort.",
      plan.kontakt ? "Für Änderungen melde dich bitte unter "+plan.kontakt+"." : "Für Änderungen melde dich bitte direkt beim Verein.",
      "","Sportliche Grüße","KSV Siemens"
    ].join("\n");
  }

  async function publicRpc(settings,action,body) {
    const result = await fetch(settings.url+"/rest/v1/rpc/ksv_planung_"+action,{
      method:"POST",headers:{apikey:settings.key,"Content-Type":"application/json"},
      credentials:"omit",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000),body:JSON.stringify(body)
    });
    const data = await result.json();
    if (!result.ok) {
      throw new Error(data.code==="22023" || data.code==="PT409" ? data.message :
        "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es erneut.");
    }
    return data;
  }

  return {normalize,personName,personKey,active,slots,sameTime,timetable,bookings,dateText,id,deadline,
    availability,contact,duplicateName,validateBooking,assignable,manualText,publicRpc};
})();
