// Private questionnaire.
//
// The questions are not in this repository in readable form: data.json holds them encrypted
// (AES-GCM, 256-bit key). The key travels only in the link's fragment (#k=...), which the
// browser never sends to the server, so neither the public repository nor the server logs
// can reveal the content.
//
// Answers are saved automatically: a few seconds after each change, the whole answer set is
// encrypted on the phone to AIR's public key (ECDH P-256 + AES-GCM) and posted to "guardar"
// next to this page. nginx passes that one path to a small receiver on the server's internal
// network, which appends it to a file. Only the private key, which is not on the server or in
// this repository, can read the answers. The receiver accepts only senders that opened the
// page with the QR key (kid, a hash of that key). A copy stays on the phone as a draft.
(function () {
  "use strict";

  var ENDPOINT = "guardar";
  var ANSWER_KEY = { kty: "EC", crv: "P-256", x: "R68ONlZmMnww_HyTphJ_yV_TQOTcVmOfxHXPREFEFbI", y: "mRfVIKMnryeGEq07ic3XaxVMm9iTc6Dy_BQJqhQCwNw" };
  var KEY_SLOT = "cuestionario-k";
  var DRAFT_SLOT = "cuestionario-borrador-v2";
  var RID_SLOT = "cuestionario-rid";
  var SAVE_DELAY_MS = 2500;

  var stateEl = document.getElementById("state");
  var app = document.getElementById("app");

  function fail(main, detail) {
    stateEl.textContent = main;
    if (detail) {
      var s = document.createElement("small");
      s.textContent = detail;
      stateEl.appendChild(s);
    }
  }

  function fromB64url(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function toB64url(buf) {
    var bytes = new Uint8Array(buf), bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function randomId() {
    return toB64url(crypto.getRandomValues(new Uint8Array(12)));
  }

  // Take the key from the fragment, keep it for reloads in this tab only, and remove it
  // from the address bar so it is not left on screen or in a screenshot.
  function readKey() {
    var m = /(?:^|[#&])k=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (m) {
      try { sessionStorage.setItem(KEY_SLOT, m[1]); } catch (e) {}
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
      return m[1];
    }
    try { return sessionStorage.getItem(KEY_SLOT); } catch (e) { return null; }
  }

  function open() {
    var k = readKey();
    if (!k) {
      fail("Este cuestionario se abre desde su código QR.", "Escanead el código del documento con la cámara del móvil.");
      return;
    }
    if (!window.crypto || !crypto.subtle) {
      fail("Este navegador no puede abrir el cuestionario.", "Probad con el navegador habitual del móvil (Chrome o Safari).");
      return;
    }
    var keyBytes;
    try { keyBytes = fromB64url(k); } catch (e) { keyBytes = null; }
    if (!keyBytes || keyBytes.length !== 32) {
      fail("El enlace no está completo.", "Escanead de nuevo el código QR.");
      return;
    }
    Promise.all([
      crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]),
      fetch("data.json", { cache: "no-store" }).then(function (r) {
        if (!r.ok) throw new Error("http " + r.status);
        return r.json();
      }),
      crypto.subtle.digest("SHA-256", keyBytes)
    ]).then(function (res) {
      var data = res[1];
      var kid = toB64url(res[2]).slice(0, 22);
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(data.iv) }, res[0], fromB64url(data.ct))
        .then(function (plain) { return { plain: plain, kid: kid }; });
    }).then(function (r) {
      // The decrypted HTML is our own content (it only decrypts with our key), not user input.
      app.innerHTML = new TextDecoder().decode(r.plain);
      stateEl.hidden = true;
      start(r.kid);
    }).catch(function () {
      fail("No se ha podido abrir el cuestionario.", "Escanead de nuevo el código QR. Si sigue sin abrirse, escribid a air@airconsulting.es.");
    });
  }

  // Encrypts the answer set to AIR's public key: a fresh key pair per save, ECDH with
  // AIR's key, and AES-GCM with the derived key.
  function seal(obj) {
    var pub, eph;
    return crypto.subtle.importKey("jwk", ANSWER_KEY, { name: "ECDH", namedCurve: "P-256" }, false, [])
      .then(function (k) { pub = k; return crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]); })
      .then(function (pair) {
        eph = pair;
        return crypto.subtle.deriveKey({ name: "ECDH", public: pub }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
      })
      .then(function (aes) {
        var iv = crypto.getRandomValues(new Uint8Array(12));
        var plain = new TextEncoder().encode(JSON.stringify(obj));
        return Promise.all([
          crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, aes, plain),
          crypto.subtle.exportKey("raw", eph.publicKey)
        ]).then(function (r) { return { iv: toB64url(iv), ct: toB64url(r[0]), epk: toB64url(r[1]) }; });
      });
  }

  function start(kid) {
    var form = document.getElementById("form");
    var who = document.getElementById("who");
    var statusEl = document.getElementById("status");
    var progressText = document.getElementById("progress-text");
    var dock = document.getElementById("dock");
    var dockText = document.getElementById("dock-text");
    var dockFill = document.getElementById("dock-fill");
    var savedEl = document.getElementById("saved");
    var finishBtn = document.getElementById("finish");
    var clearBtn = document.getElementById("clear");
    var questions = Array.prototype.slice.call(document.querySelectorAll("fieldset.q"));
    var clearArmed = false;
    var timer = null, saving = false, again = false, finished = false;

    var rid = null;
    try { rid = localStorage.getItem(RID_SLOT); } catch (e) {}
    if (!rid) { rid = randomId(); try { localStorage.setItem(RID_SLOT, rid); } catch (e) {} }

    // Answer buttons from data-opts; listings (4a-4f) also get a "how often" field.
    questions.forEach(function (fs) {
      var q = fs.getAttribute("data-q");
      var holder = fs.querySelector(".opts");
      if (holder) {
        holder.getAttribute("data-opts").split("|").forEach(function (text, i) {
          var id = "q" + q + "-" + i;
          var label = document.createElement("label");
          label.setAttribute("for", id);
          var input = document.createElement("input");
          input.type = "radio"; input.name = "q" + q; input.id = id; input.value = text;
          var box = document.createElement("span"); box.className = "box";
          var t = document.createElement("span"); t.textContent = text;
          label.appendChild(input); label.appendChild(box); label.appendChild(t);
          holder.appendChild(label);
        });
      }
      if (fs.getAttribute("data-kind") === "often") {
        var often = document.createElement("input");
        often.type = "text"; often.id = "often-" + q; often.className = "often";
        often.placeholder = "Si se imprime: cada cuánto (por ejemplo, cada mes)";
        often.setAttribute("aria-label", "Cada cuánto se imprime, " + q);
        fs.appendChild(often);
      }
    });

    function answerOf(fs) {
      var parts = [];
      var picked = fs.querySelector("input[type=radio]:checked");
      if (picked) parts.push(picked.value);
      var often = fs.querySelector(".often");
      if (often && often.value.trim()) parts.push("cada " + often.value.trim().replace(/^cada\s+/i, ""));
      fs.querySelectorAll("[data-sub]").forEach(function (el) {
        if (el.value.trim()) parts.push(el.getAttribute("data-sub") + ": " + el.value.trim());
      });
      var ta = fs.querySelector("textarea");
      if (ta && ta.value.trim()) parts.push(ta.value.trim());
      return parts.join("; ");
    }

    function collect() {
      var answers = {};
      questions.forEach(function (fs) {
        answers[fs.getAttribute("data-q")] = { pregunta: fs.querySelector("legend").textContent.trim(), respuesta: answerOf(fs) };
      });
      return { nombre: who.value.trim(), respuestas: answers, guardado: new Date().toISOString(), terminado: finished };
    }

    function hasContent() {
      return who.value.trim() !== "" || questions.some(function (fs) { return answerOf(fs) !== ""; });
    }

    function showSaved(kind, text) {
      savedEl.className = "saved" + (kind ? " " + kind : "");
      savedEl.textContent = text;
    }

    function render() {
      var done = questions.filter(function (fs) { return answerOf(fs) !== ""; }).length;
      var total = questions.length;
      progressText.textContent = done + " de " + total + " preguntas contestadas.";
      dockText.textContent = "";
      var b = document.createElement("b"); b.textContent = String(done);
      dockText.appendChild(b);
      dockText.appendChild(document.createTextNode(" de " + total + " contestadas"));
      dockFill.style.width = Math.round(100 * done / total) + "%";
      document.querySelectorAll(".opts label").forEach(function (l) {
        l.classList.toggle("on", l.querySelector("input").checked);
      });
    }

    function saveDraft() {
      var data = { who: who.value, finished: finished, fields: {} };
      form.querySelectorAll("input, textarea").forEach(function (el) {
        if (el.type === "radio") { if (el.checked) data.fields[el.name] = el.value; }
        else if (el.id) data.fields[el.id] = el.value;
      });
      try { localStorage.setItem(DRAFT_SLOT, JSON.stringify(data)); } catch (e) {}
    }

    function restoreDraft() {
      var raw = null, data = null;
      try { raw = localStorage.getItem(DRAFT_SLOT); } catch (e) {}
      if (!raw) return;
      try { data = JSON.parse(raw); } catch (e) { return; }
      who.value = data.who || "";
      finished = data.finished === true;
      Object.keys(data.fields || {}).forEach(function (k) {
        var radios = form.querySelectorAll('input[type=radio][name="' + CSS.escape(k) + '"]');
        if (radios.length) {
          radios.forEach(function (r) { r.checked = r.value === data.fields[k]; });
        } else {
          var el = document.getElementById(k);
          if (el && el.closest("#form")) el.value = data.fields[k];
        }
      });
    }

    // One save at a time; changes made while saving trigger one more save afterwards.
    function sendNow(keepalive) {
      if (!hasContent()) return Promise.resolve(true);
      if (saving) { again = true; return Promise.resolve(false); }
      saving = true;
      showSaved("", "Guardando…");
      return seal(collect()).then(function (sealed) {
        return fetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kid: kid, rid: rid, fin: finished, iv: sealed.iv, ct: sealed.ct, epk: sealed.epk }),
          keepalive: !!keepalive,
          cache: "no-store"
        });
      }).then(function (r) {
        return r.ok ? r.json() : { ok: false };
      }).then(function (res) {
        if (!res || res.ok !== true) throw new Error("not saved");
        showSaved("ok", "Respuestas guardadas");
        return true;
      }).catch(function () {
        showSaved("err", "Sin conexión: se guardará al volver la conexión");
        return false;
      }).then(function (ok) {
        saving = false;
        if (again) { again = false; schedule(); }
        return ok;
      });
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(function () { sendNow(false); }, SAVE_DELAY_MS);
    }

    function changed() {
      clearArmed = false;
      clearBtn.textContent = "Empezar de nuevo, para otra persona";
      saveDraft(); render(); schedule();
    }
    form.addEventListener("input", changed);
    form.addEventListener("change", changed);
    who.addEventListener("input", changed);

    // Save straight away when the page is hidden (phone locked, app switched) or back online.
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden" && timer) { clearTimeout(timer); timer = null; sendNow(true); }
    });
    window.addEventListener("online", function () { sendNow(false); });

    finishBtn.addEventListener("click", function () {
      finished = true;
      saveDraft();
      clearTimeout(timer);
      statusEl.textContent = "Guardando…";
      sendNow(false).then(function (ok) {
        if (ok) {
          statusEl.textContent = "";
          var p = document.createElement("p");
          p.className = "done-msg";
          p.textContent = "Gracias. Vuestras respuestas están guardadas.";
          statusEl.appendChild(p);
          // Once saved, go to AIR's home page, so the questionnaire is closed for this person.
          setTimeout(function () { location.replace("https://airconsulting.es/"); }, 2500);
        } else {
          statusEl.textContent = "No se ha podido guardar ahora. Lo intentará solo al volver la conexión; podéis cerrar cuando aparezca «Respuestas guardadas».";
        }
      });
    });

    // Two taps, so one slip does not lose the answers. Starts a new person (new rid);
    // what the previous person saved stays saved.
    clearBtn.addEventListener("click", function () {
      if (!clearArmed) { clearArmed = true; clearBtn.textContent = "Pulsad otra vez: se empieza en blanco"; return; }
      clearTimeout(timer);
      form.reset(); who.value = ""; finished = false;
      rid = randomId();
      try { localStorage.setItem(RID_SLOT, rid); localStorage.removeItem(DRAFT_SLOT); } catch (e) {}
      clearArmed = false; clearBtn.textContent = "Empezar de nuevo, para otra persona";
      statusEl.textContent = "Cuestionario en blanco para otra persona.";
      showSaved("", "");
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    document.getElementById("dock-send").addEventListener("click", function (e) {
      e.preventDefault();
      document.getElementById("send").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    restoreDraft();
    render();
    dock.hidden = false;
    if (hasContent()) sendNow(false);
  }

  open();
})();
