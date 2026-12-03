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
  const empty = () => Object.fromEntries(dataCollections.map(key => [key, {}]));
  const boxed = value => value === undefined ? { vorhanden: false } : { vorhanden: true, wert: value };
  const unbox = value => value.vorhanden ? value.wert : undefined;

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

  function merge(base, local, remote, joining = false) {
    const output = empty();
    const newConflicts = {};
    function conflict(collection, record, path, a, b) {
      const id = newId();
      newConflicts[id] = { id, collection, record, path, lokal: boxed(a), gemeinsam: boxed(b) };
    }
    function combine(old, a, b, path, addConflict) {
      if (equal(a, b) || equal(b, old)) return a;
      if (equal(a, old)) return b;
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
      if ((old === undefined || isObject(old)) && isObject(a) && isObject(b)) {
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
    for (const collection of dataCollections) {
      for (const id of keys(remote[collection], local[collection])) {
        const old = get(base[collection], id), a = get(local[collection], id), b = get(remote[collection], id);
        let value;
        if (collection === "konflikte") {
          value = equal(a, old) ? b : a;
        } else if (collection === "geloescht") {
          value = equal(a, old) ? b : equal(b, old) ? a : (a?.zeit || "") > (b?.zeit || "") ? a : b;
        } else {
          const add = (path, left, right) => conflict(collection, id, path, left, right);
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
              value = ergebnis(combine(vorher, links, rechts, [], add));
            } else {
              value = combine(old, a, b, [], add);
            }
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
    Object.assign(output.konflikte, newConflicts);
    return output;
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
    const next = replaceAt(source, item.path, replacement);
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
      if (["nachname", "vorname", "verein", "geschlecht", "notiz"].some(key => item[key] != null && typeof item[key] !== "string") ||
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
      const { teilnehmer, ...fields } = item;
      let next = { ...current, ...fields, id };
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
      if (current && existingResults.has(id) && current.serien?.length !== item.serien.length) {
        protectedPrograms.add(id);
        next = { ...next, serien: current.serien, programm: current.programm, zehntel: current.zehntel };
      }
      const select = current ? choose("Bewerb · " + item.name, current, { ...next, erstellt: current.erstellt ?? item.erstellt }) : () => next;
      queue("bewerbe", current, choices => ({ ...select(choices), teilnehmer: [...participantChoices.values()].map(resolve => resolve(choices)) }));
    }

    for (const item of rows.ergebnisse) {
      if (!validId(item.bewerbId) || (item.sid && !validId(item.sid)) || (item.dg && !validId(item.dg)) || !Array.isArray(item.serien)) {
        throw new Error("Ungültige Ergebnisdaten in der Backup-Datei.");
      }
      const current = get(state.ergebnisse, item.id);
      const bewerbId = findEvent(item.bewerbId), sid = item.sid ? findPerson(item.sid) : "";
      if (!bewerbId || (item.sid && !sid) || (!current && get(state.geloescht, "ergebnisse~" + item.id)) ||
          (protectedPrograms.has(bewerbId) && item.serien.length !== state.bewerbe[bewerbId].serien?.length)) {
        skipped++;
        continue;
      }
      const next = { ...current, ...item, bewerbId, sid };
      const event = get(state.bewerbe, bewerbId) ?? ownEvents.get(bewerbId);
      const title = ["Ergebnis", event.name, sid && personTitle(sid), item.datum, item.stand && "Stand " + item.stand].filter(Boolean).join(" · ");
      queue("ergebnisse", current, current ? choose(title, current, { ...next, erstellt: current.erstellt ?? item.erstellt }) : () => next);
    }

    return {
      additions, conflicts, skipped, protectedPrograms: protectedPrograms.size,
      changes(choices) {
        if (conflicts.some((_, i) => choices[i] !== "aktuell" && choices[i] !== "backup")) {
          throw new Error("Bitte zuerst alle unterschiedlichen Einträge prüfen.");
        }
        return updates.flatMap(({ kind, current, resolve }) => {
          const record = resolve(choices);
          return equal(current, record) ? [] : [{ kind, record }];
        });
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
        const result = await response.json();
        if (!response.ok) {
          const error = new Error("Anfrage fehlgeschlagen");
          error.status = response.status;
          error.code = result.code || result.error_code;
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
      if (shared.version !== 1 || typeof shared.workspace !== "string" || (this.data && this.data.workspace !== shared.workspace)) {
        throw new Error("Die gemeinsame Datenbank konnte nicht bestätigt werden.");
      }
      const previous = this.data;
      this.data = previous ? { ...previous, settings, session }
        : { settings, session, workspace: shared.workspace, revision: -1, base: empty(), flight: null };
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
      if (!this.data) return;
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
    }

    run() {
      if (!this.data) return Promise.resolve(false);
      if (this.accountBusy) return Promise.resolve(false);
      if (!this.running) {
        this.running = this.sync().catch(error => {
          if (error.status === 401 || error.status === 403 || error.code === "refresh_token_not_found" || error.code === "refresh_token_already_used") {
            if (this.data.session) this.data.session.expiry = 0;
            this.say("Anmeldung nötig");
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
          const ack = await this.rpc(data.settings, data.session, "commit", {
            expected_revision: data.revision, target_workspace: data.workspace,
            change_id: flight.id, next_state: flight.state
          });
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
        const current = this.app.snapshot();
        if (equal(current, data.base)) {
          if (data.pending) {
            data.pending = false;
            await this.app.persist();
            if (!equal(this.app.snapshot(), data.base)) continue;
          }
          this.say("Abgeglichen");
          return true;
        }
        data.flight = { id: newId(), state: current };
      }
      this.say("Abgleich wartet");
      this.kick(1500);
      return false;
    }
  }

  return { version: "team-v23", collections, empty, equal, merge, config, TeamSync, viewConflict, resolveConflict, planBackup };
})();
