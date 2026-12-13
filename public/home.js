// Public features page: live search + category chips (no inline script, CSP-safe).
(function () {
  var q = document.getElementById("q"), count = document.getElementById("count"), chips = document.getElementById("chips");
  var secs = [].slice.call(document.querySelectorAll("main section")), cat = "";
  secs.forEach(function (s) {
    var b = document.createElement("button"); b.type = "button"; b.textContent = s.querySelector(".ic").textContent + " " + s.dataset.cat;
    b.onclick = function () { cat = cat === s.dataset.cat ? "" : s.dataset.cat; [].forEach.call(chips.children, function (c) { c.classList.toggle("on", c === b && !!cat); }); run(); };
    chips.appendChild(b);
  });
  function run() {
    var t = q.value.trim().toLowerCase(), n = 0;
    secs.forEach(function (s) {
      var shown = 0, okCat = !cat || s.dataset.cat === cat;
      [].forEach.call(s.querySelectorAll("article"), function (a) { var ok = okCat && (!t || a.textContent.toLowerCase().indexOf(t) > -1 || s.dataset.cat.toLowerCase().indexOf(t) > -1); a.hidden = !ok; if (ok) shown++; });
      s.hidden = !shown; n += shown;
    });
    count.textContent = n + " features"; document.getElementById("empty").hidden = n > 0;
  }
  q.addEventListener("input", run); run();
})();
