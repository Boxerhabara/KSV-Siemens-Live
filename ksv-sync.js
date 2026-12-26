"use strict";

globalThis.KSVTeam = (() => {
  const collections = ["bewerbe", "schuetzen", "ergebnisse", "geloescht"];
  const dataCollections = [...collections, "konflikte"];
  const keyedLists = { teilnehmer: "sid", plan: "id", staende: "stand" };
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const newId = () => globalThis.crypto.randomUUID();
  const keys = (...objects) => [...new Set(objects.flatMap(object => Object.keys(object || {})))];
  const equal = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
    if (!isObject(a) || !isObject(b)) return false;
    const fields = Object.keys(a);
    return fields.length === Object.keys(b).length && fields.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
  };
  const get = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
  const mannschaftsKlassen = ["F", "SW1", "SW2", "SW3", "M", "SM1", "SM2", "SM3"];
  const mannschaftsId = id => typeof id === "string" && /^[\w~-]+$/.test(id) &&
    !["__proto__", "constructor", "prototype"].includes(id);
  function mannschaftsEintraege(mannschaften, personId = id => id) {
    if (mannschaften === undefined) return [];
    if (!isObject(mannschaften)) throw new Error("Ungültige Mannschaftsmeldungen im Backup.");
    return Object.entries(mannschaften).map(([id, team]) => {
      if (!isObject(team) || !mannschaftsId(id) || team.id !== id || (team.klasse !== "SUPER" && !mannschaftsKlassen.includes(team.klasse)) ||
          ["name", "organisation"].some(key => typeof team[key] !== "string" || !team[key].trim()) ||
          (team.gemischt !== undefined && typeof team.gemischt !== "boolean") ||
          !Array.isArray(team.mitglieder) || team.mitglieder.length < (team.klasse === "SUPER" ? 4 : 3) || team.mitglieder.length > 4 ||
          !team.mitglieder.every(mannschaftsId)) throw new Error("Ungültige Mannschaftsmeldung im Backup.");
      if (new Set(team.mitglieder).size !== team.mitglieder.length) {
        throw new Error("Eine Mannschaft im Backup enthält dieselbe Person mehrfach.");
      }
      const mitglieder = team.mitglieder.map(sid => personId(sid) || sid);
      // Bei mehrdeutiger Zuordnung bleibt die ursprüngliche Meldung zur Prüfung erhalten.
      return [id, { ...team, mitglieder: new Set(mitglieder).size === mitglieder.length ? mitglieder : team.mitglieder }];
    });
  }
  const zahlungsKennung = (antritt, sid) => antritt + "~" + sid;
  function zahlungsEintraege(zahlungen, personId = id => id) {
    if (zahlungen === undefined) return [];
    if (!isObject(zahlungen)) throw new Error("Ungültige Zahlungen im Backup.");
    const eintraege = new Map();
    for (const [key, wert] of Object.entries(zahlungen)) {
      if (!isObject(wert) || typeof wert.antritt !== "string" || !/^(?:plan|ergebnis)-[\w~-]+$/.test(wert.antritt) ||
          typeof wert.sid !== "string" || !/^[\w~-]+$/.test(wert.sid) || key !== zahlungsKennung(wert.antritt, wert.sid) ||
          !Number.isSafeInteger(wert.cent) || wert.cent < 0 ||
          (Object.hasOwn(wert, "lucky") && (typeof wert.lucky !== "boolean" || (wert.lucky && wert.cent !== 0))) ||
          ["name", "datum", "zeit", "stand"].some(feld => typeof wert[feld] !== "string")) {
        throw new Error("Ungültige Zahlung im Backup.");
      }
      const sid = personId(wert.sid) || wert.sid;
      const zugeordnet = zahlungsKennung(wert.antritt, sid);
      if (eintraege.has(zugeordnet)) throw new Error("Das Backup enthält doppelte Zahlungen für einen Antritt.");
      eintraege.set(zugeordnet, { ...wert, sid });
    }
    return [...eintraege];
  }
  function zahlungenNachAbmeldung(vorher, nachher) {
    if (!vorher?.teilnehmer?.length || !nachher?.zahlungen) return nachher;
    const angemeldet = new Set((nachher.teilnehmer || []).map(t => t.sid));
    const abgemeldet = new Set(vorher.teilnehmer.map(t => t.sid).filter(sid => !angemeldet.has(sid)));
    if (!abgemeldet.size) return nachher;
    const zahlungen = Object.entries(nachher.zahlungen);
    const verbleibend = zahlungen.filter(([, zahlung]) => !abgemeldet.has(zahlung?.sid));
    return verbleibend.length === zahlungen.length ? nachher : { ...nachher, zahlungen: Object.fromEntries(verbleibend) };
  }
  const empty = () => Object.fromEntries(dataCollections.map(key => [key, {}]));
  const boxed = value => value === undefined ? { vorhanden: false } : { vorhanden: true, wert: value };
  const unbox = value => value.vorhanden ? value.wert : undefined;
  const MAX_ANTRITTE = 10;

  function kaliberErlaubt(bewerb) {
    const kaliber = bewerb?.kaliber;
    return kaliber?.length ? ["GK", "KK"].filter(k => kaliber.includes(k)) : ["GK", "KK"];
  }

  function antrittKaliber(bewerb, kaliber) {
    if (kaliber === "GK" || kaliber === "KK") return kaliber;
    const erlaubt = kaliberErlaubt(bewerb);
    return erlaubt.length === 1 ? erlaubt[0] : "";
  }

  const antritteZusammen = bewerb => kaliberErlaubt(bewerb).length * MAX_ANTRITTE;
  const antrittPerson = r => JSON.stringify([r.bewerbId, r.sid]);
  const antrittsgruppe = (r, stand) => r?.sid
    ? JSON.stringify([r.bewerbId, r.sid, antrittKaliber(get(stand.bewerbe, r.bewerbId), r.kal)]) : "";

  function antrittLimitsPruefen(state, bestaetigt = state) {
    const bisherigeAnzahlen = new Map();
    const quelle = r => get(bestaetigt.bewerbe, r.bewerbId) ? bestaetigt : state;
    for (const stand of new Set([bestaetigt, state])) {
      for (const r of Object.values(stand.ergebnisse)) {
        if (!r.sid || r.antrittStatus || quelle(r) !== stand) continue;
        const key = antrittsgruppe(r, stand);
        bisherigeAnzahlen.set(key, (bisherigeAnzahlen.get(key) || 0) + 1);
      }
    }

    const gruppen = new Map();
    for (const r of Object.values(state.ergebnisse)) {
      if (!r.sid || r.antrittStatus || !get(state.bewerbe, r.bewerbId)) continue;
      const key = antrittsgruppe(r, state);
      if (!gruppen.has(key)) gruppen.set(key, []);
      gruppen.get(key).push(r);
    }
    const wartende = {};
    const aktiveAntritte = new Map();
    const mindestwerte = new Map();
    const warBestaetigt = r => {
      const stand = quelle(r), bisher = get(stand.ergebnisse, r.id);
      return bisher && !bisher.antrittStatus && antrittsgruppe(bisher, stand) === antrittsgruppe(r, state) ? 1 : 0;
    };
    for (const [key, rows] of gruppen) {
      // Bereits gewertete Antritte aus der Zeit vor dem festen Limit bleiben erhalten.
      const erst = rows[0], id = erst.bewerbId, person = antrittPerson(erst);
      const kaliber = antrittKaliber(get(state.bewerbe, id), erst.kal);
      const limit = kaliber ? Math.max(MAX_ANTRITTE, bisherigeAnzahlen.get(key) || 0) : rows.length;
      const aktiv = (aktiveAntritte.get(person) || 0) + Math.min(rows.length, limit);
      aktiveAntritte.set(person, aktiv);
      mindestwerte.set(id, Math.max(mindestwerte.get(id) || 0, aktiv));
      if (rows.length <= limit) continue;
      rows.sort((a, b) => warBestaetigt(b) - warBestaetigt(a) ||
        String(a.erstellt || a.datum || "").localeCompare(String(b.erstellt || b.datum || "")) || a.id.localeCompare(b.id));
      for (const r of rows.slice(limit)) wartende[r.id] = { ...r, antrittStatus: "wartet" };
    }

    // Supabase prüft die Summe je Person. Das gespeicherte Limit berücksichtigt
    // beide Kaliber und bereits gewertete oder noch nicht zugeordnete Antritte.
    const bewerbsAenderungen = [];
    for (const [id, bewerb] of Object.entries(state.bewerbe)) {
      const zusammen = antritteZusammen(bewerb);
      const speicherlimit = Math.max(zusammen, mindestwerte.get(id) || 0);
      if (bewerb.maxAntritte == null && speicherlimit === zusammen) continue;
      if (Number(bewerb.maxAntritte) !== speicherlimit) {
        bewerbsAenderungen.push([id, { ...bewerb, maxAntritte: speicherlimit }]);
      }
    }
    if (!bewerbsAenderungen.length && !Object.keys(wartende).length) return state;
    return {
      ...state,
      bewerbe: { ...state.bewerbe, ...Object.fromEntries(bewerbsAenderungen) },
      ergebnisse: { ...state.ergebnisse, ...wartende }
    };
  }

  function paralleleAntrittsentscheidungenAbgleichen(base, local, remote, output) {
    function entscheidungen(state) {
      return new Set(Object.values(state.ergebnisse).filter(r => {
        const vorher = get(base.ergebnisse, r.id);
        return r.sid && antrittsgruppe(vorher, base) === antrittsgruppe(r, state) && r.antrittStatus !== vorher.antrittStatus &&
          (r.antrittStatus === "ausgeschlossen" || vorher.antrittStatus === "wartet" && !r.antrittStatus);
      }).map(r => antrittsgruppe(r, state)));
    }
    const eigene = entscheidungen(local), gemeinsame = entscheidungen(remote);
    for (const r of Object.values(output.ergebnisse)) {
      const gruppe = antrittsgruppe(r, output), bestaetigt = get(remote.ergebnisse, r.id);
      if (!eigene.has(gruppe) || !gemeinsame.has(gruppe) || antrittsgruppe(bestaetigt, remote) !== gruppe) continue;
      // Bei paralleler Wahl alle Statuswerte der bereits bestätigten Entscheidung gemeinsam übernehmen.
      if (r.antrittStatus === bestaetigt.antrittStatus) continue;
      const { antrittStatus, ...zeile } = r;
      if (bestaetigt.antrittStatus) zeile.antrittStatus = bestaetigt.antrittStatus;
      output.ergebnisse[r.id] = zeile;
    }
  }

  function antrittEntscheiden(state, id, wertung, ersetzen) {
    const r = get(state.ergebnisse, id);
    if (r?.antrittStatus !== "wartet") throw new Error("Der Antritt wartet nicht mehr auf eine Entscheidung.");
    if (!wertung) return [{ ...r, antrittStatus: "ausgeschlossen" }];
    const gruppe = antrittsgruppe(r, state);
    const aktiv = Object.values(state.ergebnisse).filter(x => !x.antrittStatus && antrittsgruppe(x, state) === gruppe);
    const { antrittStatus, ...gewertet } = r;
    if (!antrittKaliber(get(state.bewerbe, r.bewerbId), r.kal) || aktiv.length < MAX_ANTRITTE) return [gewertet];
    const bisher = aktiv.find(x => x.id === ersetzen);
    if (!bisher) throw new Error("Bitte den gewerteten Antritt wählen, der ersetzt werden soll.");
    return [{ ...bisher, antrittStatus: "ausgeschlossen" }, gewertet];
  }

  const programmFelder = ["programm", "serien", "zehntel"];
  const programmGleich = (a, b) => programmFelder.every(key => equal(get(a, key), get(b, key)));
  const dezimalzahl = wert => typeof wert === "number" || (typeof wert === "string" && /^-?\d+(\.\d+)?$/.test(wert));
  const runden = wert => Math.round(wert * 10) / 10;

  function ergebnisSerienfehler(ergebnis, bewerb, kaliber = ergebnis.kal) {
    const gk = antrittKaliber(bewerb, kaliber) === "GK";
    return (bewerb.serien || []).findIndex((definition, index) => {
      const wert = ergebnis.serien?.[index], innenzehner = ergebnis.xs?.[index], schuesse = ergebnis.schuss?.[index];
      if (wert == null || wert === "") return !!schuesse || Number(innenzehner || 0) !== 0;
      const anzahl = Number(definition?.schuss) || 5;
      const trefferwerte = Array.isArray(definition?.trefferwerte) ? definition.trefferwerte : null;
      const minimum = Math.min(0, Number(definition?.minRing) || 0);
      const maximum = Number(definition?.maxRing) || (trefferwerte ? 0 : 10);
      const schnellfeuer = gk && (["3030voll", "3030halb"].includes(bewerb.programm) ||
        (bewerb.programm === "2020" && /^20\s*s(?:\s+\d+)?$/i.test(String(definition?.label || "").trim())));
      const x = Number(innenzehner ?? 0);
      const rest = Number(wert) - x * maximum, restAnzahl = anzahl - x;
      if (!dezimalzahl(wert) || !Number.isFinite(rest) || !Number.isInteger(x) || x < 0 || x > anzahl ||
          (trefferwerte && x > 0) || rest < minimum * restAnzahl || rest > maximum * restAnzahl) return true;
      // Ältere Ergebnisse dürfen nur die Seriensumme enthalten.
      if (schuesse == null || schuesse === "") {
        return schnellfeuer && rest > 0 && rest < Math.ceil(rest / maximum) * 5;
      }
      if (typeof schuesse !== "string") return true;
      const teile = schuesse.split(",").map(token => token.trim().toLowerCase().replace(/−/g, "-"));
      if (teile.length !== anzahl) return true;
      let summe = 0, gezaehlteX = 0;
      for (const token of teile) {
        if (token === "f") continue;
        if (token === "x" && !trefferwerte) { summe += maximum; gezaehlteX++; continue; }
        const zahl = Number(token);
        const gueltig = trefferwerte
          ? /^[+-]?\d+$/.test(token) && (zahl === 0 || trefferwerte.includes(zahl))
          : dezimalzahl(token) && zahl >= minimum && zahl <= maximum && (!schnellfeuer || zahl === 0 || zahl >= 5);
        if (!gueltig) return true;
        summe += zahl;
      }
      return runden(summe) !== Number(wert) || (innenzehner != null && gezaehlteX !== x);
    });
  }

  function ergebnisPasstProgramm(ergebnis, bewerb) {
    if (!Array.isArray(bewerb?.serien) || !Array.isArray(ergebnis.serien) ||
        ["serien", "schuss", "xs"].some(feld => ergebnis[feld] != null &&
          (!Array.isArray(ergebnis[feld]) || ergebnis[feld].length > bewerb.serien.length)) ||
        ergebnisSerienfehler(ergebnis, bewerb) >= 0) return false;
    return ergebnis.total == null || (dezimalzahl(ergebnis.total) &&
      Number(ergebnis.total) === runden(ergebnis.serien.reduce((summe, wert) => summe + (Number(wert) || 0), 0)));
  }
  function mitProgramm(bewerb, quelle) {
    const angepasst = { ...bewerb };
    for (const key of programmFelder) {
      if (Object.hasOwn(quelle, key)) angepasst[key] = quelle[key];
      else delete angepasst[key];
    }
    return angepasst;
  }

  function indexList(list, key) {
    if (!Array.isArray(list)) return null;
    const result = new Map();
    for (const item of list) {
      const field = get(item, key);
      if (!["string", "number"].includes(typeof field) || field === "" || result.has(String(field))) return null;
      result.set(String(field), item);
    }
    return result;
  }

  function resultat(row) {
    if (!row) return row;
    const { serien, xs, schuss, total, ...fields } = row;
    fields.punkte = Object.fromEntries(Array.from({ length: Math.max(serien?.length || 0, xs?.length || 0, schuss?.length || 0) }, (_, i) =>
      [i, [serien?.[i] ?? null, xs?.[i] ?? 0, schuss?.[i] ?? ""]]));
    return fields;
  }

  function ergebnis(row) {
    if (!row) return row;
    const { punkte, ...fields } = row;
    const length = Math.max(-1, ...Object.keys(punkte).map(Number)) + 1;
    const serien = Array.from({ length }, (_, i) => punkte[i]?.[0] ?? null);
    return {
      ...fields, serien,
      xs: Array.from({ length }, (_, i) => punkte[i]?.[1] ?? 0),
      schuss: Array.from({ length }, (_, i) => punkte[i]?.[2] ?? ""),
      total: Math.round(serien.reduce((total, value) => total + (Number(value) || 0), 0) * 10) / 10
    };
  }

  function trefferNeustartKonflikt(alt, links, rechts) {
    if (!links || !rechts || links.trefferNeustart === rechts.trefferNeustart) return false;
    const wertungGeaendert = stand => stand.trefferNeustart !== alt?.trefferNeustart || stand.sid !== alt?.sid || stand.kal !== alt?.kal ||
      !equal(stand.punkte, alt?.punkte) || !equal(stand.wertungsprotokoll, alt?.wertungsprotokoll);
    return wertungGeaendert(links) && wertungGeaendert(rechts);
  }

  function merge(base, local, remote, joining = false) {
    const output = empty();
    const newConflicts = {};
    const entfernteZahlungen = new Map();
    function conflict(collection, record, path, a, b) {
      const id = newId();
      newConflicts[id] = { id, collection, record, path, lokal: boxed(a), gemeinsam: boxed(b) };
    }
    function combine(old, a, b, path, addConflict) {
      if (equal(a, b) || equal(b, old)) return a;
      if (equal(a, old)) return b;
      if (path.length === 2 && path[0] === "rangeOfficerAbgehakt" && typeof a === "boolean" && typeof b === "boolean") return b;
      const key = get(keyedLists, path.at(-1));
      if (key && Array.isArray(a) && Array.isArray(b)) {
        const lists = [old ?? [], a, b].map(list => indexList(list, key));
        if (lists.every(Boolean)) {
          const [original, left, right] = lists;
          const rightOrder = [...right.keys()], leftOrder = [...left.keys()];
          const order = equal(rightOrder, [...original.keys()]) ? [...leftOrder, ...rightOrder] : [...rightOrder, ...leftOrder];
          return [...new Set(order)].map(id => combine(original.get(id), left.get(id), right.get(id), [...path, { key, id }], addConflict))
            .filter(value => value !== undefined);
        }
      }
      const zahlungsartKonflikt = path.length === 2 && path[0] === "zahlungen" && ((a?.lucky === true) !== (b?.lucky === true));
      const mannschaftKonflikt = path.length === 2 && path[0] === "mannschaften";
      if (!zahlungsartKonflikt && !mannschaftKonflikt && (old === undefined || isObject(old)) && isObject(a) && isObject(b)) {
        return Object.fromEntries(keys(b, a).map(key => {
          const value = key === "geaendert" && path.length === 0
            ? [a[key], b[key]].filter(Boolean).sort().at(-1)
            : key === "erstellt" && path.length === 0 && get(old, key) === undefined
              ? [a[key], b[key]].filter(Boolean).sort()[0]
            : combine(get(old, key), get(a, key), get(b, key), [...path, key], addConflict);
          return [key, value];
        }).filter(([, value]) => value !== undefined));
      }
      addConflict(path, a, b);
      // Bei „bearbeitet gegen gelöscht“ bleibt der bearbeitete Eintrag bis zur Entscheidung sichtbar.
      if (old !== undefined && (a === undefined || b === undefined)) return a ?? b;
      return b;
    }
    const optionalePlanung = [base,local,remote].some(state => isObject(state.planungen));
    if (optionalePlanung) output.planungen = {};
    for (const collection of optionalePlanung ? [...dataCollections,"planungen"] : dataCollections) {
      for (const id of keys(remote[collection], local[collection])) {
        const old = get(base[collection], id), a = get(local[collection], id), b = get(remote[collection], id);
        let value;
        if (collection === "konflikte") {
          value = equal(a, old) ? b : a;
        } else if (collection === "geloescht") {
          value = equal(a, old) ? b : equal(b, old) ? a : (a?.zeit || "") > (b?.zeit || "") ? a : b;
        } else {
          const add = (path, left, right) => {
            if (collection !== "ergebnisse" || path[0] !== "antrittStatus") conflict(collection, id, path, left, right);
          };
          const marker = collection + "~" + id;
          if (joining && ((a && !b && get(remote.geloescht, marker)) || (b && !a && get(local.geloescht, marker)))) {
            add([], collection === "ergebnisse" ? resultat(a) : a, collection === "ergebnisse" ? resultat(b) : b);
            value = b;
          } else if (equal(a, b) || equal(b, old)) {
            value = a;
          } else if (equal(a, old)) {
            value = b;
          } else {
            if (collection === "ergebnisse") {
              const links = resultat(a), rechts = resultat(b);
              let vorher = resultat(old);
              if (!vorher && links && rechts && id.startsWith("plan-") && a.dg === b.dg) {
                vorher = { punkte: Object.fromEntries(keys(links.punkte, rechts.punkte).map(index => [index, [null, 0, ""]])) };
              }
              if (trefferNeustartKonflikt(vorher, links, rechts)) {
                // Zuordnung und Treffer aus verschiedenen Belegungen desselben Stands zusammenhalten.
                add([], links, rechts);
                value = ergebnis(rechts);
              } else {
                value = ergebnis(combine(vorher, links, rechts, [], add));
              }
            } else {
              value = combine(old, a, b, [], add);
            }
          }
        }
        if (collection === "bewerbe") {
          const bereinigt = zahlungenNachAbmeldung(old, value);
          if (bereinigt !== value) {
            entfernteZahlungen.set(id, new Set(Object.keys(value.zahlungen).filter(key => !get(bereinigt.zahlungen, key))));
            value = bereinigt;
          }
        }
        if (value !== undefined) Object.defineProperty(output[collection], id, { value, enumerable: true, configurable: true, writable: true });
      }
    }
    for (const result of Object.values(output.ergebnisse)) {
      for (const [collection, id] of [["bewerbe", result.bewerbId], ["schuetzen", result.sid]]) {
        if (!id || get(output[collection], id)) continue;
        const a = get(local[collection], id), b = get(remote[collection], id);
        const existing = b ?? a ?? get(base[collection], id);
        if (existing) {
          Object.defineProperty(output[collection], id, { value: existing, enumerable: true, configurable: true, writable: true });
          if (!Object.values(newConflicts).some(item => item.collection === collection && item.record === id && !item.path.length)) {
            conflict(collection, id, [], a, b);
          }
        }
      }
    }
    // Ein Programm bleibt mit den Ergebnissen verknüpft, die darunter erfasst wurden.
    const belegteBewerbe = new Set(Object.values(output.ergebnisse).map(r => r.bewerbId));
    for (const id of belegteBewerbe) {
      const bewerb = get(output.bewerbe, id), alt = get(base.bewerbe, id);
      const links = get(local.bewerbe, id), rechts = get(remote.bewerbe, id);
      if (!bewerb || !links || !rechts || programmGleich(links, rechts)) continue;
      const erhalten = r => r.bewerbId === id && !!get(output.ergebnisse, r.id);
      const belegteVersionen = [local, remote].filter(state => Object.values(state.ergebnisse).some(erhalten));
      const habenNeueSerien = state => Object.values(state.ergebnisse).some(r => erhalten(r) &&
        !equal(resultat(r).punkte, resultat(get(base.ergebnisse, r.id))?.punkte));
      const neueSerien = belegteVersionen.filter(habenNeueSerien);
      const basisHatErgebnisse = Object.values(base.ergebnisse).some(erhalten);
      const quelle = basisHatErgebnisse && alt ? alt : get((neueSerien[0] ?? belegteVersionen[0])?.bewerbe, id);
      if (!quelle) continue;
      if (neueSerien.some(state => !programmGleich(quelle, get(state.bewerbe, id)))) {
        throw Object.assign(new Error("Auf beiden Geräten wurden Ergebnisse mit unterschiedlichen Serienprogrammen erfasst."), { code: "serienprogramm_konflikt" });
      }
      output.bewerbe[id] = mitProgramm(bewerb, quelle);
      for (const item of Object.values(newConflicts)) {
        if (item.collection === "bewerbe" && item.record === id && programmFelder.includes(item.path[0])) delete newConflicts[item.id];
      }
    }
    Object.assign(output.konflikte, newConflicts);
    for (const [id, item] of Object.entries(output.konflikte)) {
      if (item.collection === "bewerbe" && item.path[0] === "zahlungen" && entfernteZahlungen.get(item.record)?.has(item.path[1])) {
        delete output.konflikte[id];
      }
    }
    paralleleAntrittsentscheidungenAbgleichen(base, local, remote, output);
    return antrittLimitsPruefen(output, remote);
  }

  function atPath(value, path) {
    return path.reduce((current, part) => typeof part === "string"
      ? get(current, part)
      : (Array.isArray(current) ? current.find(item => String(get(item, part.key)) === part.id) : undefined), value);
  }

  function replaceAt(value, [part, ...rest], replacement) {
    if (part === undefined) return replacement;
    if (typeof part === "string") {
      if (!isObject(value)) throw new Error("Der Eintrag hat sich inzwischen geändert.");
      const next = replaceAt(get(value, part), rest, replacement);
      if (next !== undefined) return { ...value, [part]: next };
      return Object.fromEntries(Object.entries(value).filter(([key]) => key !== part));
    }
    if (!Array.isArray(value)) throw new Error("Die Liste hat sich inzwischen geändert.");
    const index = value.findIndex(item => String(get(item, part.key)) === part.id);
    const next = replaceAt(value[index], rest, replacement);
    if (index < 0) return next === undefined ? value : [...value, next];
    return next === undefined ? value.filter((_, n) => n !== index) : value.map((item, n) => n === index ? next : item);
  }

  function viewConflict(state, item) {
    const record = get(state[item.collection], item.record);
    return atPath(item.collection === "ergebnisse" ? resultat(record) : record, item.path);
  }

  function resolveConflict(state, item, choice, shown) {
    if (!equal(viewConflict(state, item), shown)) throw new Error("Der aktuelle Wert wurde geändert. Bitte öffne den Konflikt erneut.");
    if (choice === "aktuell") return state;
    const stored = get(state[item.collection], item.record);
    const source = item.collection === "ergebnisse" ? resultat(stored) : stored;
    const replacement = unbox(item[choice]);
    if (replacement === undefined && !item.path.length) {
      const reference = { bewerbe: "bewerbId", schuetzen: "sid" }[item.collection];
      if (reference && Object.values(state.ergebnisse).some(result => result[reference] === item.record)) {
        throw new Error("Der Eintrag hat Ergebnisse. Entferne oder korrigiere zuerst deren Zuordnung.");
      }
    }
    let next = replaceAt(source, item.path, replacement);
    if (item.collection === "bewerbe") {
      if (item.path[0] === "zahlungen" && item.path[1]) {
        const key = item.path[1], zahlung = get(next?.zahlungen, key);
        if (zahlung && !get(stored?.zahlungen, key) && !stored?.teilnehmer?.some(t => t.sid === zahlung.sid)) {
          throw new Error("Die Person ist nicht mehr für den Bewerb gemeldet.");
        }
      }
      next = zahlungenNachAbmeldung(stored, next);
    }
    if (item.collection === "bewerbe" && stored && next && !programmGleich(stored, next) &&
        Object.values(state.ergebnisse).some(r => r.bewerbId === item.record)) {
      throw new Error("Das Serienprogramm kann bei vorhandenen Ergebnissen nicht überschrieben werden.");
    }
    return { ...state, [item.collection]: next === undefined
      ? Object.fromEntries(Object.entries(state[item.collection]).filter(([id]) => id !== item.record))
      : { ...state[item.collection], [item.record]: item.collection === "ergebnisse" ? ergebnis(next) : next } };
  }

  function planBackup(state, backup) {
    const kinds = ["schuetzen", "bewerbe", "ergebnisse"];
    const validId = id => typeof id === "string" && /^[\w-]+$/.test(id) &&
      !["__proto__", "constructor", "prototype"].includes(id);
    const list = (value, label) => {
      if (value == null) return [];
      if (!Array.isArray(value) || value.some(item => !isObject(item))) throw new Error("Ungültige " + label + " in der Backup-Datei.");
      return value;
    };
    if (!isObject(backup) || (backup.app && backup.app !== "ksv-bewerbe") || !kinds.some(kind => Object.hasOwn(backup, kind))) {
      throw new Error("Das ist keine KSV-Bewerbe-Backup-Datei.");
    }
    const rows = Object.fromEntries(kinds.map(kind => {
      const source = backup[kind] ?? {};
      if (!isObject(source) && !Array.isArray(source)) throw new Error("Ungültige Einträge in der Backup-Datei.");
      const entries = Object.values(source);
      if (entries.some(item => !isObject(item) || !validId(item.id)) || new Set(entries.map(item => item.id)).size !== entries.length) {
        throw new Error("Die Backup-Datei enthält ungültige oder doppelte Eintragsnummern.");
      }
      return [kind, entries];
    }));
    const normalize = value => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    const personName = person => [person?.nachname, person?.vorname].filter(Boolean).join(" ");
    const personKey = person => {
      const name = personName(person);
      return name ? JSON.stringify([normalize(person.nachname), normalize(person.vorname), normalize(person.geburtsjahr)]) : "";
    };
    const eventKey = event => {
      const name = normalize(event.name);
      return name && event.start ? JSON.stringify([name, event.start]) : "";
    };
    let skipped = 0;
    let ungueltigeErgebnisse = 0;
    const additions = { schuetzen: 0, bewerbe: 0, teilnehmer: 0, ergebnisse: 0 };
    const conflicts = [];
    const updates = [];

    function match(kind, identify, aliases = false) {
      const current = state[kind];
      const byIdentity = new Map(), byAlias = new Map();
      const index = (map, key, id) => { if (key) map.set(key, map.has(key) ? null : id); };
      for (const entry of Object.values(current)) {
        index(byIdentity, identify(entry), entry.id);
        if (aliases && Array.isArray(entry.alias)) {
          for (const alias of new Set(entry.alias)) index(byAlias, alias, entry.id);
        }
      }
      const matches = new Map();
      const reserved = new Set(rows[kind].filter(item => get(current, item.id)).map(item => item.id));
      for (const item of rows[kind]) {
        if (get(current, item.id)) {
          matches.set(item.id, item.id);
          continue;
        }
        if (get(state.geloescht, kind + "~" + item.id)) {
          skipped++;
          continue;
        }
        const candidate = byAlias.has(item.id) ? byAlias.get(item.id) : byIdentity.get(identify(item));
        const id = candidate && !reserved.has(candidate) ? candidate : item.id;
        reserved.add(id);
        matches.set(item.id, id);
      }
      return matches;
    }

    function choose(title, current, next) {
      const comparable = record => Object.fromEntries(Object.entries(record).filter(([key]) =>
        !["id", "alias", "geaendert", "erstellt"].includes(key)));
      const before = comparable(current), after = comparable(next);
      const fields = keys(before, after).filter(key => !equal(get(before, key), get(after, key)));
      if (!fields.length) return () => current;
      const position = conflicts.length;
      conflicts.push({ title, before: Object.fromEntries(fields.map(key => [key, get(before, key)])),
        after: Object.fromEntries(fields.map(key => [key, get(after, key)])) });
      return choices => choices[position] === "backup" ? next : current;
    }

    function queue(kind, current, resolve) {
      if (!current) additions[kind]++;
      updates.push({ kind, current, resolve });
    }

    const people = match("schuetzen", personKey, true);
    const events = match("bewerbe", eventKey);
    const findPerson = id => people.get(id) ?? (get(state.schuetzen, id) ? id : undefined);
    const findEvent = id => events.get(id) ?? (get(state.bewerbe, id) ? id : undefined);
    const ownPeople = new Map(rows.schuetzen.map(item => [people.get(item.id), item]));
    const ownEvents = new Map(rows.bewerbe.map(item => [events.get(item.id), item]));
    const existingResults = new Set(Object.values(state.ergebnisse).map(item => item.bewerbId));
    const protectedPrograms = new Set();
    const personTitle = id => personName(get(state.schuetzen, id) ?? ownPeople.get(id)) || id;

    for (const item of rows.schuetzen) {
      const id = people.get(item.id);
      if (!id) continue;
      if (["nachname", "vorname", "verein", "landesverband", "geschlecht", "notiz"].some(key => item[key] != null && typeof item[key] !== "string") ||
          (item.alias != null && (!Array.isArray(item.alias) || !item.alias.every(validId)))) {
        throw new Error("Ungültige Personendaten in der Backup-Datei.");
      }
      const current = get(state.schuetzen, id);
      const next = { ...current, ...item, id };
      if (!current) { queue("schuetzen", current, () => next); continue; }
      const select = choose("Person · " + (personName(current) || id), current, { ...next, erstellt: current.erstellt ?? item.erstellt });
      const aliases = [...new Set([...(current.alias || []), ...(item.alias || []), item.id])].filter(alias => alias !== id);
      queue("schuetzen", current, choices => aliases.length ? { ...select(choices), alias: aliases } : select(choices));
    }

    for (const item of rows.bewerbe) {
      const id = events.get(item.id);
      if (!id) continue;
      if (!Array.isArray(item.serien) || item.serien.some(series => !isObject(series)) ||
          typeof item.name !== "string" || ["start", "ende"].some(key => item[key] != null && typeof item[key] !== "string")) {
        throw new Error("Ungültige Bewerbsdaten in der Backup-Datei.");
      }
      const current = get(state.bewerbe, id);
      const { teilnehmer, zahlungen, mannschaften, ...fields } = item;
      let next = { ...current, ...fields, id };
      const mannschaftsWahlen = new Map(Object.entries(current?.mannschaften || {}).map(([key, team]) => [key, () => team]));
      for (const [key, team] of mannschaftsEintraege(mannschaften, findPerson)) {
        const bisher = get(current?.mannschaften, key);
        if (!bisher) additions.mannschaften = (additions.mannschaften || 0) + 1;
        const titel = ["Mannschaft", team.name, item.name].join(" · ");
        mannschaftsWahlen.set(key, bisher ? choose(titel, bisher, team) : () => team);
      }
      const zahlungsWahlen = new Map(Object.entries(current?.zahlungen || {}).map(([key, wert]) => [key, () => wert]));
      for (const [key, wert] of zahlungsEintraege(zahlungen, findPerson)) {
        const bisher = get(current?.zahlungen, key);
        const details = [wert.datum, wert.zeit, wert.stand ? "Stand " + wert.stand : ""].filter(Boolean).join(" ");
        const titel = ["Zahlung", wert.name || personTitle(wert.sid), details, item.name].filter(Boolean).join(" · ");
        if (!bisher) additions.zahlungen = (additions.zahlungen || 0) + 1;
        zahlungsWahlen.set(key, bisher ? choose(titel, bisher, wert) : () => wert);
      }
      const currentParticipants = new Map((current?.teilnehmer || []).map(entry => [entry.sid, entry]));
      const participantChoices = new Map([...currentParticipants].map(([sid, entry]) => [sid, () => entry]));
      const seenParticipants = new Set();
      for (const entry of list(teilnehmer, "Teilnehmer")) {
        if (!validId(entry.sid)) throw new Error("Ungültige Teilnehmerzuordnung in der Backup-Datei.");
        const sid = findPerson(entry.sid);
        if (!sid) { skipped++; continue; }
        if (seenParticipants.has(sid)) throw new Error("Ein Bewerb enthält eine doppelte Teilnehmerzuordnung.");
        seenParticipants.add(sid);
        const old = currentParticipants.get(sid);
        const candidate = { ...old, ...entry, sid };
        if (!old) additions.teilnehmer++;
        participantChoices.set(sid, old ? choose("Teilnehmer · " + personTitle(sid) + " · " + item.name, old, candidate) : () => candidate);
      }
      if (item.plan !== undefined) {
        const schedule = new Map((current?.plan || []).map(entry => [entry.id, entry]));
        for (const entry of list(item.plan, "Startzeiten")) {
          if (!validId(entry.id)) throw new Error("Ungültige Startzeit in der Backup-Datei.");
          const previous = schedule.get(entry.id);
          const seats = new Map((previous?.staende || []).map(seat => [String(seat.stand), seat]));
          for (const seat of list(entry.staende, "Stände")) {
            const sid = seat.sid ? findPerson(seat.sid) : "";
            if (seat.sid && !sid) { skipped++; continue; }
            const stand = String(seat.stand ?? "");
            if (!stand) throw new Error("Ungültiger Stand in der Backup-Datei.");
            seats.set(stand, { ...seats.get(stand), ...seat, sid });
          }
          schedule.set(entry.id, { ...previous, ...entry, staende: [...seats.values()] });
        }
        next.plan = [...schedule.values()];
      }
      if (current && existingResults.has(id) && !programmGleich(current, next)) {
        protectedPrograms.add(id);
        next = mitProgramm(next, current);
      }
      const select = current ? choose("Bewerb · " + item.name, current, { ...next, erstellt: current.erstellt ?? item.erstellt }) : () => next;
      queue("bewerbe", current, choices => ({
        ...select(choices), teilnehmer: [...participantChoices.values()].map(resolve => resolve(choices)),
        ...(zahlungsWahlen.size ? { zahlungen: Object.fromEntries([...zahlungsWahlen].map(([key, resolve]) => [key, resolve(choices)])) } : {}),
        ...(mannschaftsWahlen.size ? { mannschaften: Object.fromEntries([...mannschaftsWahlen].map(([key, resolve]) => [key, resolve(choices)])) } : {})
      }));
    }

    for (const item of rows.ergebnisse) {
      if (!validId(item.bewerbId) || (item.sid && !validId(item.sid)) || (item.dg && !validId(item.dg)) || !Array.isArray(item.serien)) {
        throw new Error("Ungültige Ergebnisdaten in der Backup-Datei.");
      }
      const current = get(state.ergebnisse, item.id);
      const bewerbId = findEvent(item.bewerbId), sid = item.sid ? findPerson(item.sid) : "";
      if (!bewerbId || (item.sid && !sid) || (!current && get(state.geloescht, "ergebnisse~" + item.id)) ||
          protectedPrograms.has(bewerbId)) {
        skipped++;
        continue;
      }
      const next = { ...current, ...item, bewerbId, sid };
      for (const feld of ["xs", "schuss", "total"]) {
        if (!Object.hasOwn(item, feld)) delete next[feld];
      }
      const event = get(state.bewerbe, bewerbId) ?? ownEvents.get(bewerbId);
      if (event.serien && !ergebnisPasstProgramm(next, ownEvents.get(bewerbId) ?? event)) {
        skipped++; ungueltigeErgebnisse++; continue;
      }
      const title = ["Ergebnis", event.name, sid && personTitle(sid), item.datum, item.stand && "Stand " + item.stand].filter(Boolean).join(" · ");
      queue("ergebnisse", current, current ? choose(title, current, { ...next, erstellt: current.erstellt ?? item.erstellt }) : () => next);
    }

    return {
      additions, conflicts, skipped, ungueltigeErgebnisse, protectedPrograms: protectedPrograms.size,
      changes(choices) {
        if (conflicts.some((_, i) => choices[i] !== "aktuell" && choices[i] !== "backup")) {
          throw new Error("Bitte zuerst alle unterschiedlichen Einträge prüfen.");
        }
        const changes = updates.flatMap(({ kind, current, resolve }) => {
          const record = resolve(choices);
          return equal(current, record) ? [] : [{ kind, record }];
        });
        const geaenderteBewerbe = new Map(changes.filter(entry => entry.kind === "bewerbe").map(entry => [entry.record.id, entry.record]));
        for (const { kind, record } of changes) {
          if (kind !== "ergebnisse") continue;
          const event = geaenderteBewerbe.get(record.bewerbId) ?? get(state.bewerbe, record.bewerbId);
          const backupEvent = ownEvents.get(record.bewerbId);
          if ((event?.serien && !ergebnisPasstProgramm(record, event)) ||
              (backupEvent && !programmGleich(event, { ...event, ...backupEvent }))) {
            throw new Error("Ein Backup-Ergebnis passt nicht zum gewählten Serienprogramm. Bitte die Auswahl für den Bewerb prüfen.");
          }
        }
        return changes;
      }
    };
  }

  function config(url, key, email) {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" || !/^[a-z0-9]+\.supabase\.co$/.test(parsed.hostname)
        || parsed.port || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error("Bitte die HTTPS-Projekt-URL von Supabase eingeben.");
    }
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key.trim())) throw new Error("Bitte den veröffentlichbaren Supabase-Schlüssel eingeben.");
    return { url: parsed.origin, key: key.trim(), email: email.trim() };
  }

  class TeamSync {
    constructor(app) {
      this.app = app;
      this.data = null;
      this.message = "Lokal";
      this.timer = null;
      this.running = null;
    }

    say(message) {
      this.message = message;
      this.app.status();
    }

    kick(delay = 450) {
      if (!this.data) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), delay);
    }

    async request(settings, path, body, session, timeoutMs = 15000) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = { apikey: settings.key, "Content-Type": "application/json" };
        if (session) headers.Authorization = "Bearer " + session.access_token;
        const response = await fetch(settings.url + path, {
          method: "POST", headers, body: JSON.stringify(body), signal: controller.signal,
          cache: "no-store", credentials: "omit", redirect: "error"
        });
        const result = response.status === 204 ? {} : await response.json();
        if (!response.ok) {
          const error = new Error("Anfrage fehlgeschlagen");
          error.status = response.status;
          error.code = result.code || result.error_code;
          error.detail = result.message;
          throw error;
        }
        return result;
      } finally {
        clearTimeout(timeout);
      }
    }

    async auth(settings, grant, credentials) {
      const response = await this.request(settings, "/auth/v1/token?grant_type=" + grant, credentials);
      if (!response.access_token || !response.refresh_token || !response.user?.id || !Number(response.expires_in)) {
        throw new Error("Ungültige Anmeldung.");
      }
      return {
        access_token: response.access_token, refresh_token: response.refresh_token,
        user: response.user.id, expiry: Date.now() + Number(response.expires_in) * 1000
      };
    }

    rpc(settings, session, action, body) {
      return this.request(settings, "/rest/v1/rpc/ksv_team_" + action, body, session);
    }

    async signatureFiles() {
      const sessionError = () => Object.assign(new Error("Anmeldung nötig"), { status: 401 });
      if (!this.data?.session?.access_token) throw sessionError();
      if (!this.app.online()) throw new Error("Keine Internetverbindung");
      if (this.data.session.expiry < Date.now() + 30000) await this.onlineOperation(() => {});

      const { settings, session } = this.data ?? {};
      const current = () => this.data?.settings === settings && this.data?.session?.user === session?.user && !!this.data?.session;
      if (!session?.access_token || !current()) throw sessionError();
      const allowed = await this.request(settings, "/rest/v1/rpc/ksv_signatures_allowed", {}, session);
      if (allowed !== true) throw Object.assign(new Error("Keine Freigabe für Unterschriften"), { status: 403 });

      const bucket = "ksv-unterschriften";
      const names = new Set(), limit = 100;
      for (let offset = 0; ; offset += limit) {
        const files = await this.request(settings, "/storage/v1/object/list/" + bucket,
          { prefix: "", limit, offset, sortBy: { column: "name", order: "asc" } }, session);
        if (!current()) throw sessionError();
        for (const { id, name } of files) {
          if (id && typeof name === "string" && /^[^/\\\u0000-\u001f]+\.(?:png|jpe?g)$/i.test(name)) names.add(name);
        }
        if (files.length < limit) break;
      }

      const download = async name => {
        if (!names.has(name)) throw new Error("Unbekannte Unterschrift");
        if (!current()) throw sessionError();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch(settings.url + "/storage/v1/object/authenticated/" + bucket + "/" + encodeURIComponent(name), {
            headers: { apikey: settings.key, Authorization: "Bearer " + this.data.session.access_token },
            signal: controller.signal, cache: "no-store", credentials: "omit", redirect: "error"
          });
          if (!response.ok) throw Object.assign(new Error("Unterschrift konnte nicht geladen werden"), { status: response.status });
          const picture = await response.blob();
          if (!current()) throw sessionError();
          return picture;
        } finally {
          clearTimeout(timeout);
        }
      };
      return { names: [...names], download, current };
    }

    async sendCertificate(urkunde) {
      const data = this.data;
      if (!data?.session?.access_token || this.accountBusy) {
        throw Object.assign(new Error("Anmeldung nötig"), { code: "forbidden" });
      }
      const response = await this.request(data.settings, "/functions/v1/urkunde-senden", {
        ...urkunde, workspace: data.workspace, revision: data.revision
      }, data.session, 30000);
      if (response.status !== "sent") throw new Error("Unklarer Versandstatus");
    }

    async login(settings, password) {
      if (this.data && this.data.settings.url !== settings.url) throw new Error("Dieses Gerät ist bereits mit einer gemeinsamen Datenbank verbunden.");
      if (this.running) await this.running;
      const session = await this.auth(settings, "password", { email: settings.email, password });
      const shared = await this.rpc(settings, session, "read", { known_revision: -1 });
      if (shared.version !== 1 || typeof shared.workspace !== "string" ||
          (this.data && this.data.workspace !== shared.workspace && !this.isRestored(shared))) {
        throw new Error("Die gemeinsame Datenbank konnte nicht bestätigt werden.");
      }
      const previous = this.data;
      this.data = previous ? { ...previous, settings, session }
        : { settings, session, workspace: shared.workspace, lineage: shared.lineage, revision: -1, base: empty(), flight: null };
      try {
        await this.app.persist();
      } catch (error) {
        this.data = previous;
        throw error;
      }
      this.say("Abgleich wartet");
      this.kick(0);
    }

    async signOut() {
      if (!this.data) return true;
      if (this.running) await this.running;
      const oldSession = this.data.session;
      this.data.session = null;
      try {
        await this.app.persist();
      } catch (error) {
        this.data.session = oldSession;
        throw error;
      }
      this.say("Anmeldung nötig");
      if (!oldSession) return true;
      if (!this.app.online()) return false;
      try {
        const session = oldSession.expiry < Date.now()
          ? await this.auth(this.data.settings, "refresh_token", { refresh_token: oldSession.refresh_token })
          : oldSession;
        await this.request(this.data.settings, "/auth/v1/logout?scope=local", {}, session);
        return true;
      } catch {
        return false;
      }
    }

    isRestored(shared) {
      const { workspace, lineage, revision } = this.data;
      return shared.version === 1 && typeof shared.workspace === "string" && shared.workspace !== workspace &&
        shared.lineage === (lineage ?? workspace) && Number.isSafeInteger(shared.revision) && shared.revision > revision;
    }

    async adoptRestored(shared, savedCopy) {
      if (!this.isRestored(shared) || !isObject(shared.state) || dataCollections.some(key => !isObject(shared.state[key]))) {
        throw new Error("Der neue gemeinsame Stand konnte nicht bestätigt werden.");
      }
      const data = this.data, local = this.app.snapshot();
      if (this.app.draftOpen()) {
        this.say("Neuer gemeinsamer Stand · Bitte offene Eingabe abschließen");
        return false;
      }
      const dirty = data.pending || data.flight || !equal(data.base, local);
      if (dirty && !equal(local, savedCopy)) {
        this.restoreConflict = true;
        this.say("Gemeinsamer Stand ersetzt · Lokale Änderungen sind noch auf diesem Gerät");
        return false;
      }
      const next = { ...data, workspace: shared.workspace, lineage: shared.lineage,
        revision: shared.revision, base: shared.state, flight: null, pending: false };
      await this.app.persist({ data: next, state: shared.state });
      this.data = next;
      this.restoreConflict = false;
      this.app.apply(structuredClone(shared.state));
      this.say("Neuer gemeinsamer Stand übernommen");
      return true;
    }

    async onlineOperation(action) {
      if (this.accountBusy) throw new Error("Die App verarbeitet bereits eine Datenbank-Aktion.");
      this.accountBusy = true;
      try {
        if (this.running) await this.running;
        const data = this.data;
        if (!data?.session || !this.app.online()) throw new Error("Bitte online mit der gemeinsamen Datenbank anmelden.");
        if (data.session.expiry < Date.now() + 30000) {
          data.session = await this.auth(data.settings, "refresh_token", { refresh_token: data.session.refresh_token });
          await this.app.persist();
        }
        return await action(data);
      } finally {
        this.accountBusy = false;
        this.kick(0);
      }
    }

    restore(nextState, target) {
      return this.onlineOperation(async data => {
        if (data.revision < 0 || data.revision !== target.revision || data.workspace !== target.workspace) {
          throw new Error("Der gemeinsame Stand hat sich seit der Vorschau geändert. Bitte öffne die Vorschau erneut.");
        }
        if (data.pending || data.flight || !equal(data.base, this.app.snapshot())) {
          throw new Error("Auf diesem Gerät warten Änderungen auf den Abgleich. Bitte gleiche sie vor dem Austausch ab.");
        }
        if (this.app.draftOpen()) {
          throw new Error("Bitte schließe die offenen Eingaben ab und wähle das Backup erneut.");
        }
        nextState = antrittLimitsPruefen(nextState);
        let response;
        try {
          response = await this.rpc(data.settings, data.session, "restore", {
            expected_revision: target.revision, target_workspace: target.workspace, next_state: nextState
          });
        } catch (error) {
          if (error.status && error.status < 500) throw error;
          throw new Error("Der Server hat den Austausch noch nicht bestätigt. Die App prüft beim nächsten Abgleich den gemeinsamen Stand.");
        }
        if (response.accepted === false) throw new Error("Der gemeinsame Stand wurde inzwischen geändert. Bitte öffne die Vorschau erneut.");
        if (response.accepted !== true || !this.isRestored(response) || response.revision !== target.revision + 1) {
          throw new Error("Der Austausch konnte noch nicht bestätigt werden. Die App prüft den gemeinsamen Stand beim nächsten Abgleich.");
        }
        try {
          return await this.adoptRestored({ ...response, state: nextState });
        } catch (error) {
          throw new Error("Gemeinsamer Stand ersetzt und Sicherung erstellt. Dieses Gerät konnte ihn noch nicht speichern.", { cause: error });
        }
      });
    }

    readRestoreBackup() {
      return this.onlineOperation(data => this.rpc(data.settings, data.session, "restore_backup", {}));
    }

    useRestored(savedCopy) {
      return this.onlineOperation(async data => {
        const shared = await this.rpc(data.settings, data.session, "read", { known_revision: -1 });
        return this.adoptRestored(shared, savedCopy);
      });
    }

    run() {
      if (!this.data) return Promise.resolve(false);
      if (this.accountBusy) return Promise.resolve(false);
      if (!this.running) {
        this.lastError = null;
        this.running = this.sync().catch(error => {
          this.lastError = error;
          if (error.code === "PT403") {
            this.say("Konto mit Lesezugriff · Änderungen sind nur auf diesem Gerät gespeichert");
          } else if (error.status === 401 || error.status === 403 || error.code === "refresh_token_not_found" || error.code === "refresh_token_already_used") {
            if (this.data.session) this.data.session.expiry = 0;
            this.say("Anmeldung nötig");
          } else if (error.code === "serienprogramm_konflikt") {
            this.say("Abgleich angehalten · unterschiedliche Serienprogramme mit Ergebnissen");
          } else if (error.code === "22023") {
            this.say("Abgleich angehalten · der Server hat ungültige Daten abgelehnt");
          } else if (error.status === 413) {
            this.say("Datenstand zu groß für den Server");
          } else {
            this.say(this.app.online() ? "Abgleich fehlgeschlagen" : "Offline");
          }
          return false;
        }).finally(() => { this.running = null; });
      }
      return this.running;
    }

    async sync() {
      const data = this.data;
      if (!data.session) { this.say("Anmeldung nötig"); return false; }
      if (!this.app.online()) { this.say("Offline"); return false; }
      if (this.message !== "Abgeglichen" || data.pending || data.flight) this.say("Abgleich läuft …");
      if (data.session.expiry < Date.now() + 30000) {
        data.session = await this.auth(data.settings, "refresh_token", { refresh_token: data.session.refresh_token });
        await this.app.persist();
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        if (data.flight) {
          const flight = data.flight;
          // Persist before every retry. A response can be lost after the server commits.
          await this.app.persist();
          let ack;
          try {
            ack = await this.rpc(data.settings, data.session, "commit", {
              expected_revision: data.revision, target_workspace: data.workspace,
              change_id: flight.id, next_state: flight.state
            });
          } catch (error) {
            if (error.code === "PT409") {
              const shared = await this.rpc(data.settings, data.session, "read", { known_revision: -1 });
              return this.adoptRestored(shared);
            }
            // Bei einer ausdrücklich abgelehnten Änderung darf der nächste Versuch den korrigierten Stand senden.
            if (error.code === "22023" || error.code === "PT403") {
              data.flight = null;
              try { await this.app.persist(); } catch (writeError) { data.flight = flight; throw writeError; }
            }
            throw error;
          }
          if (ack.workspace !== data.workspace || ack.version !== 1 || typeof ack.accepted !== "boolean") {
            throw new Error("Unerwartete Antwort der gemeinsamen Datenbank.");
          }
          if (ack.accepted) {
            if (ack.revision !== data.revision + 1) throw new Error("Unerwarteter Revisionsstand.");
            data.revision = ack.revision;
            data.base = flight.state;
          }
          data.flight = null;
          await this.app.persist();
        }
        const shared = await this.rpc(data.settings, data.session, "read", { known_revision: data.revision });
        if (this.isRestored(shared)) return this.adoptRestored(shared);
        if (shared.workspace !== data.workspace || shared.version !== 1 || !Number.isSafeInteger(shared.revision)
            || shared.revision < data.revision) throw new Error("Die gemeinsame Datenbank wurde geändert.");
        if (shared.revision !== data.revision) {
          if (!isObject(shared.state) || dataCollections.some(key => !isObject(shared.state[key]))) {
            throw new Error("Ungültiger gemeinsamer Datenstand.");
          }
          const local = this.app.snapshot();
          if (!equal(data.base, shared.state) && this.app.draftOpen()) {
            this.say("Abgleich wartet auf Eingabe");
            return false;
          }
          const merged = merge(data.base, local, shared.state, data.revision < 0);
          data.base = shared.state;
          data.revision = shared.revision;
          if (!equal(local, merged)) this.app.apply(structuredClone(merged));
          await this.app.persist();
        }
        const snapshot = this.app.snapshot();
        const current = antrittLimitsPruefen(snapshot, data.base);
        if (current !== snapshot) {
          if (this.app.draftOpen()) {
            this.say("Abgleich wartet auf Eingabe");
            return false;
          }
          this.app.apply(structuredClone(current));
          await this.app.persist();
          if (!equal(this.app.snapshot(), current)) continue;
        }
        if (equal(current, data.base)) {
          if (data.pending) {
            data.pending = false;
            await this.app.persist();
            if (!equal(this.app.snapshot(), data.base)) continue;
          }
          this.say(shared.can_write === false ? "Abgeglichen · Lesezugriff" : "Abgeglichen");
          return true;
        }
        if (shared.can_write === false) {
          this.say("Konto mit Lesezugriff · Änderungen sind nur auf diesem Gerät gespeichert");
          return false;
        }
        data.flight = { id: newId(), state: current };
      }
      this.say("Abgleich wartet");
      this.kick(1500);
      return false;
    }
  }

  return { version: "team-v223", MAX_ANTRITTE, kaliberErlaubt, antrittKaliber, collections, empty, equal, merge, config, TeamSync, viewConflict, resolveConflict, planBackup, ergebnisPasstProgramm, ergebnisSerienfehler, programmGleich, mitProgramm, antrittEntscheiden, zahlungsEintraege, mannschaftsKlassen, mannschaftsEintraege };
})();
