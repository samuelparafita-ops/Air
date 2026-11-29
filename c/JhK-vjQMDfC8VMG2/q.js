// Private questionnaire.
//
// The questions are not in this repository in readable form: data.json holds them encrypted
// (AES-GCM, 256-bit key). The key travels only in the link's fragment (#k=...), which the
// browser never sends to the server, so neither the public repository nor the server logs
// can reveal the content. Answers stay on the phone (localStorage) until the person sends
// them by WhatsApp or e-mail; nothing is posted to any server.
(function () {
  "use strict";

  var WHATSAPP = "34634055428";
  var EMAIL = "air@airconsulting.es";
  var KEY_SLOT = "cuestionario-k";
  var DRAFT_SLOT = "cuestionario-borrador-v1";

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
      })
    ]).then(function (res) {
      var data = res[1];
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(data.iv) }, res[0], fromB64url(data.ct));
    }).then(function (plain) {
      // The decrypted HTML is our own content (it only decrypts with our key), not user input.
      app.innerHTML = new TextDecoder().decode(plain);
      stateEl.hidden = true;
      start();
    }).catch(function () {
      fail("No se ha podido abrir el cuestionario.", "Escanead de nuevo el código QR. Si sigue sin abrirse, escribid a " + EMAIL + ".");
    });
  }

  function start() {
    var form = document.getElementById("form");
    var who = document.getElementById("who");
    var summary = document.getElementById("summary");
    var statusEl = document.getElementById("status");
    var progressText = document.getElementById("progress-text");
    var dock = document.getElementById("dock");
    var dockText = document.getElementById("dock-text");
    var dockFill = document.getElementById("dock-fill");
    var wa = document.getElementById("send-wa");
    var mail = document.getElementById("send-mail");
    var share = document.getElementById("send-share");
    var clearBtn = document.getElementById("clear");
    var clearArmed = false;
    var questions = Array.prototype.slice.call(document.querySelectorAll("fieldset.q"));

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

    function text() {
      var lines = ["Cuestionario de pantallas", "Responde: " + (who.value.trim() || "(sin indicar)"), ""];
      questions.forEach(function (fs) {
        var title = fs.querySelector("legend").textContent.trim();
        lines.push(fs.getAttribute("data-q") + ". " + title + ": " + (answerOf(fs) || "—"));
      });
      return lines.join("\n");
    }

    function render() {
      var done = questions.filter(function (fs) { return answerOf(fs) !== ""; }).length;
      var total = questions.length;
      var body = text();
      summary.value = body;
      progressText.textContent = done + " de " + total + " preguntas contestadas.";
      dockText.innerHTML = "";
      var b = document.createElement("b"); b.textContent = String(done);
      dockText.appendChild(b);
      dockText.appendChild(document.createTextNode(" de " + total + " contestadas"));
      dockFill.style.width = Math.round(100 * done / total) + "%";
      wa.href = "https://wa.me/" + WHATSAPP + "?text=" + encodeURIComponent(body);
      mail.href = "mailto:" + EMAIL + "?subject=" + encodeURIComponent("Cuestionario de pantallas") + "&body=" + encodeURIComponent(body);
      document.querySelectorAll(".opts label").forEach(function (l) {
        l.classList.toggle("on", l.querySelector("input").checked);
      });
    }

    function save() {
      var data = { who: who.value, fields: {} };
      form.querySelectorAll("input, textarea").forEach(function (el) {
        if (el.type === "radio") { if (el.checked) data.fields[el.name] = el.value; }
        else if (el.id) data.fields[el.id] = el.value;
      });
      try { localStorage.setItem(DRAFT_SLOT, JSON.stringify(data)); } catch (e) {}
    }

    function restore() {
      var raw = null, data = null;
      try { raw = localStorage.getItem(DRAFT_SLOT); } catch (e) {}
      if (!raw) return;
      try { data = JSON.parse(raw); } catch (e) { return; }
      who.value = data.who || "";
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

    function changed() {
      clearArmed = false;
      clearBtn.textContent = "Borrar todas las respuestas";
      save(); render();
    }
    form.addEventListener("input", changed);
    form.addEventListener("change", changed);
    who.addEventListener("input", changed);

    if (navigator.share) {
      share.hidden = false;
      share.addEventListener("click", function () {
        navigator.share({ title: "Cuestionario de pantallas", text: text() }).catch(function () {});
      });
    }

    document.getElementById("copy").addEventListener("click", function () {
      var body = text();
      var fallback = function () {
        summary.closest("details").open = true;
        summary.focus(); summary.select();
        statusEl.textContent = "Texto seleccionado: copiadlo con el menú del teléfono.";
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(body).then(function () {
          statusEl.textContent = "Texto copiado. Pegadlo en un correo o un WhatsApp.";
        }, fallback);
      } else { fallback(); }
    });

    // Two taps to clear, so one slip does not lose the answers.
    clearBtn.addEventListener("click", function () {
      if (!clearArmed) { clearArmed = true; clearBtn.textContent = "Pulsad otra vez para borrarlo todo"; return; }
      form.reset(); who.value = "";
      try { localStorage.removeItem(DRAFT_SLOT); } catch (e) {}
      clearArmed = false; clearBtn.textContent = "Borrar todas las respuestas";
      statusEl.textContent = "Respuestas borradas.";
      render();
    });

    // The bottom bar scrolls to the send section without touching the address bar.
    document.getElementById("dock-send").addEventListener("click", function (e) {
      e.preventDefault();
      document.getElementById("send").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    restore();
    render();
    dock.hidden = false;
  }

  open();
})();
