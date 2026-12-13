// Public features page: live search + category chips (no inline script, CSP-safe).
(function () {
  var q = document.getElementById("q"), count = document.getElementById("count"), chips = document.getElementById("chips");
  var secs = [].slice.call(document.querySelectorAll("main section")), cat = "";
  function chip(label, val) {
    var b = document.createElement("button"); b.type = "button"; b.textContent = label; b.dataset.v = val;
    b.onclick = function () { cat = val; [].forEach.call(chips.children, function (c) { c.classList.toggle("on", c === b); }); run(); if (val) document.getElementById("features").scrollIntoView({ behavior: "smooth" }); };
    chips.appendChild(b); return b;
  }
  chip("All", "").classList.add("on");
  secs.forEach(function (s) { chip(s.querySelector(".ic").textContent + " " + s.dataset.cat, s.dataset.cat); });
  function run() {
    var t = q.value.trim().toLowerCase(), n = 0;
    secs.forEach(function (s) {
      var shown = 0, okCat = !cat || s.dataset.cat === cat;
      [].forEach.call(s.querySelectorAll(".card"), function (a) { var ok = okCat && (!t || a.textContent.toLowerCase().indexOf(t) > -1 || s.dataset.cat.toLowerCase().indexOf(t) > -1); a.hidden = !ok; if (ok) shown++; });
      s.hidden = !shown; s.querySelector(".n").textContent = shown; n += shown;
    });
    count.textContent = n + " features"; document.getElementById("empty").hidden = n > 0;
  }
  q.addEventListener("input", run); run();
})();
