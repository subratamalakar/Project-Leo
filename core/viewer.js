function gid(i) {
  return document.getElementById(i);
}
var _vwKill = null;
var _vwApi = null;

var _vpMeta = document.querySelector('meta[name="viewport"]'),
  _vpOrig = _vpMeta ? _vpMeta.getAttribute("content") : "";
function vwLockZoom(on) {
  if (_vpMeta)
    _vpMeta.setAttribute(
      "content",
      on
        ? "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover,interactive-widget=resizes-visual"
        : _vpOrig,
    );
}
(function () {
  var v = document.getElementById("viewer");
  if (!v) return;
  v.addEventListener("pointerup", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("button") : null;
    if (b && e.pointerType !== "mouse")
      setTimeout(function () {
        try {
          b.blur();
        } catch (x) {}
      }, 60);
  });
  v.addEventListener(
    "touchmove",
    function (e) {
      if (e.touches && e.touches.length > 1 && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
  ["gesturestart", "gesturechange", "gestureend"].forEach(function (g) {
    v.addEventListener(g, function (e) {
      e.preventDefault();
    });
  });
})();

function vwFsEl() {
  return document.fullscreenElement || document.webkitFullscreenElement;
}
function vwDestroy() {
  var k = _vwKill;
  _vwKill = null;
  _vwApi = null;
  if (k) {
    try {
      k();
    } catch (e) {}
  }
  gid("viewer").classList.remove("ovl", "idle", "aud");
  document.body.classList.remove("ap-open");
  gid("vbody").classList.remove("loading");
}
function vwToggleFs(vid) {
  var el = gid("viewer");
  if (vwFsEl()) {
    try {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } catch (e) {}
    return;
  }
  if (el.requestFullscreen) {
    el.requestFullscreen()
      .then(function () {
        try {
          if (
            vid &&
            vid.videoWidth > vid.videoHeight &&
            screen.orientation &&
            screen.orientation.lock
          )
            screen.orientation.lock("landscape").catch(function () {});
        } catch (e) {}
      })
      .catch(function () {});
  } else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  else if (vid && vid.webkitEnterFullscreen) vid.webkitEnterFullscreen();
}
function vwOn(list, target, ev, fn, opt) {
  target.addEventListener(ev, fn, opt);
  list.push([target, ev, fn, opt]);
}
function vwOff(list) {
  list.forEach(function (l) {
    l[0].removeEventListener(l[1], l[2], l[3]);
  });
  list.length = 0;
}
function vwErr(el, title, msg) {
  el.innerHTML =
    '<i class="bi bi-exclamation-triangle"></i><b>' +
    esc(title) +
    "</b><p>" +
    msg +
    "</p>" +
    '<button class="btn pri" onclick="viewerDl()"><i class="bi bi-download"></i> Download</button>';
  el.classList.add("show");
  gid("vbody").classList.remove("loading");
  gid("viewer").classList.remove("idle");
}
function vwSizeClasses(root, cb) {
  var lastW = -1,
    maxH = 0,
    coarse = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  function f() {
    var w = root.clientWidth,
      h = root.clientHeight;
    if (w !== lastW) maxH = 0;
    if (h > maxH) maxH = h;
    var eh = coarse ? maxH : h;
    root.classList.toggle("sm", w < 600);
    root.classList.toggle("xs", w < 400);
    root.classList.toggle("xxs", w < 340);
    var ae = document.activeElement,
      typing =
        lastW === w &&
        ae &&
        ae.tagName === "INPUT" &&
        root.contains(ae) &&
        (ae.type === "search" || ae.type === "text");
    if (!typing) {
      root.classList.toggle("short", eh < 430);
      root.classList.toggle("wide", w >= 820 && eh >= 440);
    }
    lastW = w;
    if (cb) cb(w, h);
  }
  var ro = null;
  if (window.ResizeObserver) {
    ro = new ResizeObserver(f);
    ro.observe(root);
  } else window.addEventListener("resize", f);
  f();
  return function () {
    if (ro) ro.disconnect();
    else window.removeEventListener("resize", f);
  };
}
function vwVolOk(el) {
  try {
    var o = el.volume;
    el.volume = 0.37;
    var ok = Math.abs(el.volume - 0.37) < 0.02;
    el.volume = o;
    return ok;
  } catch (e) {
    return false;
  }
}
function vwVolWire(wrap, on, toggleMute, ok) {
  var btn = wrap.querySelector('[data-a="mute"]'),
    bar = wrap.querySelector(".lp-volpop");
  var t = 0,
    leaveT = 0,
    ptr = "mouse",
    was = false,
    isOpen = false,
    EASE = "cubic-bezier(.22,.8,.24,1)",
    CLIP0 = "inset(0 100% 0 0 round 10px)",
    CLIP1 = "inset(0 0 0 0 round 10px)";
  if (!ok) wrap.classList.add("no-vol");
  function width() {
    var host = wrap.closest("#vbody") || document.body,
      w = host.clientWidth || 360;
    return Math.round(Math.max(76, Math.min(112, w * 0.2)));
  }
  function movers() {
    var out = [btn];
    Array.prototype.forEach.call(wrap.parentElement.children, function (e) {
      if (e !== wrap) out.push(e);
    });
    return out;
  }
  function flip(mutate) {
    var els = movers(),
      pre = els.map(function (e) {
        return e.getBoundingClientRect().left;
      }),
      dBtn = 0;
    mutate();
    els.forEach(function (e, i) {
      var d = pre[i] - e.getBoundingClientRect().left;
      if (i === 0) dBtn = d;
      if (Math.abs(d) > 0.5 && e.animate)
        e.animate(
          [
            { transform: "translate3d(" + d + "px,0,0)" },
            { transform: "none" },
          ],
          { duration: 340, easing: EASE },
        );
    });
    return dBtn;
  }
  function arm() {
    clearTimeout(t);
    if (ptr !== "mouse")
      t = setTimeout(function () {
        close();
      }, 3500);
  }
  function openIt() {
    clearTimeout(leaveT);
    if (isOpen || !ok) return;
    isOpen = true;
    wrap.style.setProperty("--vw", width() + "px");
    wrap.style.setProperty("--bw", btn.offsetWidth + "px");
    var d = flip(function () {
      wrap.classList.add("open");
    });
    if (bar.animate)
      bar.animate(
        [
          {
            opacity: 0,
            clipPath: CLIP0,
            transform: "translate3d(" + d + "px,0,0)",
          },
          { opacity: 1, clipPath: CLIP1, transform: "none" },
        ],
        { duration: 360, easing: EASE },
      );
  }
  function close() {
    clearTimeout(t);
    clearTimeout(leaveT);
    if (!isOpen) return;
    isOpen = false;
    var d = flip(function () {
      wrap.classList.remove("open");
    });
    if (bar.animate) {
      var an = bar.animate(
        [
          {
            opacity: 1,
            visibility: "visible",
            clipPath: CLIP1,
            transform: "translate3d(" + d + "px,0,0)",
          },
          {
            opacity: 0,
            visibility: "visible",
            clipPath: CLIP0,
            transform: "none",
          },
        ],
        { duration: 340, easing: EASE, fill: "forwards" },
      );
      an.onfinish = function () {
        try {
          an.cancel();
        } catch (e) {}
      };
    }
  }
  on(btn, "pointerdown", function (e) {
    ptr = e.pointerType || "mouse";
    was = isOpen;
  });
  on(wrap, "pointerenter", function (e) {
    if (e.pointerType === "mouse") {
      ptr = "mouse";
      openIt();
    }
  });
  on(wrap, "pointerleave", function (e) {
    if (e.pointerType === "mouse") {
      clearTimeout(leaveT);
      leaveT = setTimeout(close, 300);
    }
  });
  on(bar, "pointerdown", function (e) {
    ptr = e.pointerType || ptr;
    if (isOpen) arm();
  });
  on(
    document,
    "pointerdown",
    function (e) {
      if (isOpen && !wrap.contains(e.target)) close();
    },
    true,
  );
  return {
    open: openIt,
    width: width,
    keep: function () {
      if (isOpen) arm();
    },
    press: function () {
      if (ptr !== "mouse" && ok && !was) {
        openIt();
        arm();
      } else {
        toggleMute();
        if (ptr !== "mouse" && ok) arm();
      }
    },
  };
}
function lpFmt(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  var h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    sec = s % 60;
  return (
    (h ? h + ":" + (m < 10 ? "0" : "") + m : m) +
    ":" +
    (sec < 10 ? "0" : "") +
    sec
  );
}
function lpTouch(e) {
  if (e && e.pointerType) return e.pointerType === "touch";
  return window.matchMedia && matchMedia("(pointer:coarse)").matches;
}
function bindSeek(seek, tipEl, getDur, onCommit, onUi) {
  var st = { scrub: false, t: 0 };
  function frac(e) {
    var r = seek.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
  }
  function tip(e) {
    var f = frac(e);
    tipEl.textContent = lpFmt(f * getDur());
    tipEl.style.left = f * 100 + "%";
  }
  seek.addEventListener("pointerdown", function (e) {
    if (!getDur()) return;
    st.scrub = true;
    st.moved = false;
    st.x = e.clientX;
    seek.classList.add("drag");
    try {
      seek.setPointerCapture(e.pointerId);
    } catch (x) {}
    st.t = frac(e) * getDur();
    tip(e);
    onUi();
  });
  seek.addEventListener("pointermove", function (e) {
    if (!getDur()) return;
    tip(e);
    if (st.scrub) {
      if (Math.abs(e.clientX - st.x) > 4) st.moved = true;
      st.t = frac(e) * getDur();
      onUi();
    }
  });
  function end() {
    if (!st.scrub) return;
    st.scrub = false;
    seek.classList.remove("drag");
    onCommit(st.t);
    onUi();
  }
  seek.addEventListener("pointerup", end);
  function cancel() {
    st.scrub = false;
    seek.classList.remove("drag");
    onUi();
  }
  seek.addEventListener("pointercancel", cancel);
  seek.addEventListener("lostpointercapture", end);
  return st;
}

var _vsw = 0,
  _vwY = 0;
function vwJoin(parts, total) {
  var out = new Uint8Array(total),
    at = 0;
  parts.forEach(function (p) {
    out.set(p, at);
    at += p.length;
  });
  return out;
}
function openViewer(nm, dir, popRestoredTrack) {
  var viewer = gid("viewer"),
    body = gid("vbody");
  var wasOpen = viewer.classList.contains("show");
  if (!wasOpen) _vwY = window.pageYOffset || 0;
  if (typeof thHold === "function") thHold(true);
  var mine = ++_vsw;
  var animate = !!(wasOpen && body.firstChild && body.animate);
  if (!animate) {
    body.style.opacity = "";
    body.style.willChange = "";
  }
  if (animate) {
    Array.prototype.forEach.call(
      body.querySelectorAll("video,audio"),
      function (m) {
        try {
          m.pause();
        } catch (e) {}
      },
    );
  } else vwDestroy();
  function build() {
    vPath = cur ? cur + "/" + nm : nm;
    var url = api("/api/view?path=" + encodeURIComponent(vPath) + fvq(vPath));
    gid("vtitle").textContent = nm;
    var ico = isImg(nm)
      ? "bi-image-fill"
      : isVid(nm)
        ? "bi-play-circle-fill"
        : isAud(nm)
          ? "bi-music-note-beamed"
          : isPdf(nm)
            ? "bi-file-earmark-pdf-fill"
            : "bi-file-earmark-text-fill";
    gid("vico").className = "bi " + ico;
    var vcb = gid("vcopy");
    if (vcb) vcb.style.display = isVid(nm) ? "" : "none";
    if (typeof vcReset === "function") vcReset();
    body.innerHTML = "";
    body.classList.add("loading");
    if (isImg(nm)) _vwKill = pvOpen(nm, body);
    else if (isVid(nm)) _vwKill = lpOpen(nm, body);
    else if (isAud(nm)) _vwKill = apOpen(nm, body);
    else if (isPdf(nm)) _vwKill = pdOpen(nm, body, url);
    else if (isTxt(nm)) {
      var pre = document.createElement("pre");
      pre.className = "txv";
      pre.textContent = "Loading...";
      body.appendChild(pre);
      var TXT_MAX = 512 * 1024,
        ctl = window.AbortController ? new AbortController() : null,
        gone = false;
      _vwKill = function () {
        gone = true;
        try {
          if (ctl) ctl.abort();
        } catch (e) {}
      };
      var done = function (msg) {
        if (gone) return;
        pre.textContent = msg;
        body.classList.remove("loading");
      };
      var note = function (icon, title, sub) {
        if (gone) return;
        var box = document.createElement("div");
        box.className = "txv-note";
        box.innerHTML =
          '<i class="bi ' +
          icon +
          '"></i><b>' +
          title +
          "</b><span>" +
          sub +
          "</span>";
        if (pre.parentNode) pre.parentNode.replaceChild(box, pre);
        body.classList.remove("loading");
      };
      fetch(url, {
        headers: { Range: "bytes=0-" + (TXT_MAX - 1) },
        signal: ctl ? ctl.signal : undefined,
      })
        .then(function (r) {
          if (!r.ok && r.status !== 206)
            throw new Error(r.status + " " + r.statusText);
          if (!r.body || !r.body.getReader)
            return r.blob().then(function (b) {
              return {
                bytes: b.slice(0, TXT_MAX).arrayBuffer(),
                cut: b.size > TXT_MAX,
              };
            });
          var rd = r.body.getReader(),
            parts = [],
            got = 0;
          return (function pump() {
            return rd.read().then(function (s) {
              if (s.done)
                return {
                  bytes: Promise.resolve(vwJoin(parts, got)),
                  cut: false,
                };
              parts.push(s.value);
              got += s.value.length;
              if (got >= TXT_MAX) {
                try {
                  rd.cancel();
                } catch (e) {}
                return {
                  bytes: Promise.resolve(vwJoin(parts, got).slice(0, TXT_MAX)),
                  cut: true,
                };
              }
              return pump();
            });
          })();
        })
        .then(function (res) {
          return Promise.resolve(res.bytes).then(function (buf) {
            var u8 = new Uint8Array(buf);
            if (!u8.length) {
              note(
                "bi-file-earmark",
                "This file is empty",
                "It has no content to show.",
              );
              return;
            }
            var enc =
              u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe
                ? "utf-16le"
                : u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff
                  ? "utf-16be"
                  : "utf-8";
            var head = u8.subarray(0, 8192),
              nul = 0;
            if (enc === "utf-8")
              for (var i = 0; i < head.length; i++) if (head[i] === 0) nul++;
            if (
              enc === "utf-8" &&
              u8[0] === 0xef &&
              u8[1] === 0xbb &&
              u8[2] === 0xbf
            )
              u8 = u8.subarray(3);
            var text = new TextDecoder(enc).decode(u8),
              bad = (text.slice(0, 8192).match(/\uFFFD/g) || []).length;
            if (enc === "utf-8" && !nul && bad > 0 && bad <= 80) {
              try {
                text = new TextDecoder("windows-1252").decode(u8);
                bad = 0;
              } catch (e) {}
            }
            if (nul > 0 || bad > 80) {
              note(
                "bi-file-earmark-binary",
                "This isn\u2019t a text file",
                "It can\u2019t be shown here. Use Download to save it.",
              );
              return;
            }
            if (!text.replace(/[\s\uFEFF]/g, "")) {
              note(
                "bi-file-earmark",
                "This file is empty",
                "It only contains blank space.",
              );
              return;
            }
            done(
              text +
                (res.cut
                  ? "\n\n... Only the first 512 KB is shown. Download the file to read the rest."
                  : ""),
            );
          });
        })
        .catch(function (e) {
          if (!gone) done("Error: " + ((e && e.message) || e));
        });
    }
    viewer.classList.add("show");
    if (popRestoredTrack && _vwApi && _vwApi.popCurrentRow)
      _vwApi.popCurrentRow();
    tcSync();
    document.body.style.overflow = "hidden";
    vwLockZoom(true);
  }
  if (animate) {
    dir = dir || 0;
    var o0 = parseFloat(getComputedStyle(body).opacity);
    if (!(o0 >= 0)) o0 = 1;
    body.getAnimations().forEach(function (a) {
      a.cancel();
    });
    var out = body.animate(
      [
        { opacity: o0, transform: "none" },
        { opacity: 0, transform: "translate3d(" + -dir * 28 + "px,0,0)" },
      ],
      { duration: 160, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" },
    );
    body.style.willChange = "opacity, transform";
    out.onfinish = function () {
      if (mine !== _vsw) return;
      vwDestroy();
      body.style.opacity = "0";
      out.cancel();
      build();
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (mine !== _vsw) return;
          body.style.opacity = "";
          var inn = body.animate(
            [
              { opacity: 0, transform: "translate3d(" + dir * 28 + "px,0,0)" },
              { opacity: 1, transform: "none" },
            ],
            {
              duration: 300,
              easing: "cubic-bezier(.22,.8,.24,1)",
              fill: "backwards",
            },
          );
          inn.onfinish = function () {
            body.style.willChange = "";
          };
        });
      });
    };
    return;
  }
  build();
  if (!wasOpen)
    history.pushState(
      { path: cur, leoNav: true, navIndex: _navIndex, viewer: 1 },
      "",
      location.href,
    );
}
function closeViewer(fromPop) {
  var viewer = gid("viewer");
  var wasOpen = viewer.classList.contains("show");
  vwDestroy();
  if (vwFsEl()) {
    try {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } catch (e) {}
  }
  try {
    if (screen.orientation && screen.orientation.unlock)
      screen.orientation.unlock();
  } catch (e) {}
  viewer.classList.remove("show");
  if (typeof thHold === "function") thHold(false);
  gid("vbody").style.opacity = "";
  gid("vbody").style.willChange = "";
  tcSync();
  document.body.style.overflow = "";
  vwLockZoom(false);
  try {
    window.scrollTo(0, _vwY);
  } catch (e) {}
  setTimeout(function () {
    if (!viewer.classList.contains("show")) gid("vbody").innerHTML = "";
  }, 250);
  if (wasOpen && fromPop !== true && history.state && history.state.viewer) {
    _viewerPop = true;
    history.back();
  }
}
document.addEventListener("keydown", function (e) {
  if (
    e.key === "Escape" &&
    gid("viewer").classList.contains("show") &&
    !vwFsEl() &&
    !_propHist
  )
    closeViewer();
});

var LP_SUB_DEF = {
  size: 100,
  color: "#ffffff",
  bg: "dim",
  bgc: "#000000",
  edge: "shadow",
  font: "syne",
  pos: 6,
  delay: 0,
};
var LP_BG_COLORS = ["#000000", "#10223d", "#4a0f0f", "#0f3a22", "#555555"];
var LP_SUB_COLORS = ["#ffffff", "#ffe14d", "#f5a623", "#4dd2ff", "#7dff7d"];
var LP_SUB_FONTS = {
  syne: "'Syne', Arial, sans-serif",
  mono: "'DM Mono', monospace",
  sys: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
};
var LP_SILENT =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
var LP_LANGS = {
  en: "English",
  eng: "English",
  es: "Spanish",
  spa: "Spanish",
  fr: "French",
  fre: "French",
  fra: "French",
  de: "German",
  ger: "German",
  deu: "German",
  it: "Italian",
  ita: "Italian",
  pt: "Portuguese",
  por: "Portuguese",
  ru: "Russian",
  rus: "Russian",
  ja: "Japanese",
  jpn: "Japanese",
  ko: "Korean",
  kor: "Korean",
  zh: "Chinese",
  chi: "Chinese",
  zho: "Chinese",
  hi: "Hindi",
  hin: "Hindi",
  bn: "Bengali",
  ben: "Bengali",
  ar: "Arabic",
  ara: "Arabic",
  tr: "Turkish",
  tur: "Turkish",
  nl: "Dutch",
  dut: "Dutch",
  nld: "Dutch",
  pl: "Polish",
  pol: "Polish",
  sv: "Swedish",
  swe: "Swedish",
  no: "Norwegian",
  nor: "Norwegian",
  da: "Danish",
  dan: "Danish",
  fi: "Finnish",
  fin: "Finnish",
  el: "Greek",
  gre: "Greek",
  ell: "Greek",
  he: "Hebrew",
  heb: "Hebrew",
  th: "Thai",
  tha: "Thai",
  vi: "Vietnamese",
  vie: "Vietnamese",
  id: "Indonesian",
  ind: "Indonesian",
  ms: "Malay",
  may: "Malay",
  msa: "Malay",
  uk: "Ukrainian",
  ukr: "Ukrainian",
  cs: "Czech",
  cze: "Czech",
  ces: "Czech",
  hu: "Hungarian",
  hun: "Hungarian",
  ro: "Romanian",
  rum: "Romanian",
  ron: "Romanian",
  ta: "Tamil",
  tam: "Tamil",
  te: "Telugu",
  tel: "Telugu",
  ur: "Urdu",
  urd: "Urdu",
  mr: "Marathi",
  mar: "Marathi",
  pa: "Punjabi",
  pan: "Punjabi",
  gu: "Gujarati",
  guj: "Gujarati",
  kn: "Kannada",
  kan: "Kannada",
  ml: "Malayalam",
  mal: "Malayalam",
  fa: "Persian",
  per: "Persian",
  fas: "Persian",
};
var LP_FITS = [
  ["fit", "Fit screen", "Whole picture, black bars if needed"],
  ["fill", "Best fit", "Fills the screen, edges are cropped"],
  ["stretch", "Stretch", "Fills the screen, picture is stretched"],
  ["orig", "Original size", "Real pixels, 1 : 1"],
  ["r169", "16 : 9", "Force a 16:9 shape"],
  ["r43", "4 : 3", "Force a 4:3 shape"],
  ["r219", "21 : 9", "Force a 21:9 shape"],
];
var LP_RATIOS = { r169: 16 / 9, r43: 4 / 3, r219: 21 / 9 };
var _lpNames = null;

function lpLangFind(tag) {
  if (!_lpNames) {
    _lpNames = {};
    for (var k in LP_LANGS) _lpNames[LP_LANGS[k].toLowerCase()] = LP_LANGS[k];
  }
  var toks = String(tag || "").split(/[\s._\-()\[\]]+/),
    name = "",
    rest = [];
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i],
      l = t.toLowerCase();
    if (!t) continue;
    if (!name && (LP_LANGS[l] || _lpNames[l]))
      name = LP_LANGS[l] || _lpNames[l];
    else rest.push(t);
  }
  return { name: name, rest: rest.join(" ") };
}
function lpTrackName(t, i, word) {
  var nm = lpLangFind(t.lang).name,
    ti = t.title || "";
  if (ti && nm && ti.toLowerCase().indexOf(nm.toLowerCase()) < 0)
    return nm + " — " + ti;
  return ti || nm || (t.lang ? t.lang : word + " " + (i + 1));
}
var LP_CODEC_LABEL = {
  ac3: "AC3",
  eac3: "E-AC3",
  dts: "DTS",
  aac: "AAC",
  mp3: "MP3",
  opus: "Opus",
  flac: "FLAC",
  vorbis: "Vorbis",
  truehd: "TrueHD",
  alac: "ALAC",
  subrip: "SRT",
  srt: "SRT",
  ass: "ASS",
  ssa: "SSA",
  mov_text: "MOV text",
  webvtt: "WebVTT",
  hdmv_pgs_subtitle: "PGS",
  dvd_subtitle: "DVD",
  dvb_subtitle: "DVB",
};
function lpCodec(c) {
  c = String(c || "").toLowerCase();
  return LP_CODEC_LABEL[c] || c.toUpperCase();
}

function lpCueLines(s) {
  s = s.replace(/\{\\[^}]*\}/g, "");
  s = s.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g, function (m, sl, tag) {
    tag = tag.toLowerCase();
    return tag === "i" || tag === "b" || tag === "u"
      ? "\u0001" + sl + tag + "\u0002"
      : "";
  });
  s = s.replace(/<[^>]*>/g, "");
  s = s.replace(/&(amp|lt|gt|quot|nbsp|lrm|rlm|#39);/g, function (m, c) {
    return {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      nbsp: "\u00a0",
      lrm: "\u200e",
      rlm: "\u200f",
      "#39": "'",
    }[c];
  });
  s = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  var lines = s.split("\n"),
    open = { i: false, b: false, u: false },
    out = [];
  for (var j = 0; j < lines.length; j++) {
    var pre = "",
      suf = "",
      t;
    for (t in open) if (open[t]) pre += "<" + t + ">";
    var ln = lines[j].replace(
      /\u0001(\/?)([ibu])\u0002/g,
      function (m, sl, tg) {
        open[tg] = !sl;
        return "<" + sl + tg + ">";
      },
    );
    for (t in open) if (open[t]) suf += "</" + t + ">";
    if (ln.replace(/<[^>]*>/g, "").replace(/\s+/g, "") === "") continue;
    out.push(pre + ln.replace(/^\s+|\s+$/g, "") + suf);
  }
  return out;
}
function lpSubLoad() {
  var o = {},
    k;
  for (k in LP_SUB_DEF) o[k] = LP_SUB_DEF[k];
  try {
    var s = JSON.parse(localStorage.getItem("leo_sub") || "{}");
    for (k in o)
      if (s[k] !== undefined && typeof s[k] === typeof o[k]) o[k] = s[k];
  } catch (e) {}
  o.delay = 0;
  return o;
}
function lpSubSave(o) {
  var c = {},
    k;
  for (k in o) if (k !== "delay") c[k] = o[k];
  try {
    localStorage.setItem("leo_sub", JSON.stringify(c));
  } catch (e) {}
}
function lpIconOk(cls) {
  var i = document.createElement("i"),
    c = "x";
  i.className = "bi " + cls;
  i.style.cssText = "position:absolute;visibility:hidden";
  document.body.appendChild(i);
  try {
    c = getComputedStyle(i, "::before").content;
  } catch (e) {}
  document.body.removeChild(i);
  return !!c && c !== "none" && c !== "normal";
}

function lpLoader(spin) {
  var shown = 0,
    real = 0,
    t = 0;
  function paint() {
    spin.setAttribute("data-pct", Math.round(shown) + "%");
  }
  function tick() {
    var cap = real > 0 ? Math.min(97, real + 10) : 70;
    if (shown < real) shown += Math.max(1, (real - shown) * 0.35);
    else if (shown < cap) shown += (cap - shown) * 0.03;
    if (shown > 99) shown = 99;
    paint();
  }
  return {
    start: function () {
      if (!t) {
        shown = 0;
        real = 0;
        paint();
        t = setInterval(tick, 100);
      }
    },
    set: function (p) {
      if (p > real) real = Math.min(99, p);
    },
    stop: function () {
      clearInterval(t);
      t = 0;
      shown = 0;
      real = 0;
    },
  };
}
function lpProgSet(root, id, pct, eta) {
  var el = root.querySelector('[data-pg="' + id + '"]');
  if (!el) return false;
  pct = Math.max(0, Math.min(100, Math.round(pct || 0)));
  el.querySelector("i").style.width = pct + "%";
  el.querySelector("b").textContent = pct + "%";
  el.querySelector("span").textContent = eta || "";
  return true;
}
function lpReadBlob(r, cb) {
  var total = parseInt(r.headers.get("Content-Length"), 10) || 0;
  if (!total || !r.body || !r.body.getReader) return r.blob();
  var rd = r.body.getReader(),
    parts = [],
    got = 0,
    type = r.headers.get("Content-Type") || "";
  return (function pump() {
    return rd.read().then(function (x) {
      if (x.done) return new Blob(parts, { type: type });
      parts.push(x.value);
      got += x.value.length;
      cb(Math.min(99, Math.round((got / total) * 100)));
      return pump();
    });
  })();
}

function lpCopy(text) {
  function legacy() {
    try {
      var ta = document.createElement("textarea");
      var host =
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.body;
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText =
        "position:fixed;top:0;left:0;width:2px;height:2px;font-size:16px;opacity:.01;z-index:2147483647";
      host.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand("copy");
      host.removeChild(ta);
      return !!ok;
    } catch (e) {
      return false;
    }
  }
  try {
    if (navigator.clipboard && window.isSecureContext)
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return legacy();
        },
      );
  } catch (e) {}
  return Promise.resolve(legacy());
}
var LP_VNAMES = {
  h264: "H.264",
  hevc: "HEVC (H.265)",
  vp9: "VP9",
  vp8: "VP8",
  av1: "AV1",
  mpeg2video: "MPEG-2",
  mpeg4: "MPEG-4 (DivX/Xvid)",
  vc1: "VC-1",
  wmv3: "WMV",
  msmpeg4v3: "MS-MPEG4",
  theora: "Theora",
  prores: "ProRes",
  h263: "H.263",
};
var LP_CONT = {
  matroska: "MKV",
  mov: "MP4/MOV",
  avi: "AVI",
  asf: "WMV/ASF",
  flv: "FLV",
  mpegts: "TS",
  mpeg: "MPEG",
  ogg: "OGG",
  webm: "WebM",
  rm: "RealMedia",
};
function lpExplain(d, code, vid) {
  var cname = LP_VNAMES[d.vcodec] || (d.vcodec ? d.vcodec.toUpperCase() : "");
  var bits = d.bits >= 10 ? d.bits + "-bit" : "";
  var cont =
    LP_CONT[d.container] || (d.container ? d.container.toUpperCase() : "");
  var detail = [
    cname ? cname + (d.profile ? " " + d.profile : "") : "",
    d.width ? d.width + "×" + d.height : "",
    bits,
    d.hdr ? "HDR" : "",
    d.fps ? Math.round(d.fps * 100) / 100 + " fps" : "",
    d.bitrate ? Math.round(d.bitrate / 100000) / 10 + " Mbps" : "",
    cont,
  ]
    .filter(function (x) {
      return x;
    })
    .join(" · ");
  function R(title, why) {
    return { title: title, why: why, detail: detail };
  }
  var tail =
    " You can download it, or copy the stream link and play it in VLC or other supported players.";
  if (d.broken)
    return Promise.resolve({
      title: "This file looks damaged",
      why:
        (d.brokenWhy ||
          "The file is incomplete or corrupted, so it can't be read.") +
        " Copy or download it again from the source.",
      detail: detail,
      broken: true,
    });
  if (!d.vcodec) {
    if (code === 4)
      return Promise.resolve(
        R(
          "Format not supported",
          "This browser can't open this file's format or codec." + tail,
        ),
      );
    if (code === 3)
      return Promise.resolve(
        R(
          "Video can't be decoded",
          "The file may be damaged, or its quality is too demanding for this device." +
            tail,
        ),
      );
    return Promise.resolve(
      R(
        "Can't play this video",
        "The browser could not start this file." + tail,
      ),
    );
  }
  if (cont && !/^(MKV|MP4\/MOV|WebM|OGG)$/.test(cont))
    return Promise.resolve(
      R(
        "Format not supported",
        "Browsers can't open " + cont + " files." + tail,
      ),
    );
  var ct = "",
    c = d.vcodec,
    hi = d.bits >= 10;
  if (c === "h264") ct = 'video/mp4; codecs="avc1.640033"';
  else if (c === "hevc")
    ct =
      'video/mp4; codecs="' +
      (hi ? "hvc1.2.4.L153.B0" : "hvc1.1.6.L153.B0") +
      '"';
  else if (c === "vp9")
    ct =
      'video/webm; codecs="' + (hi ? "vp09.02.10.10" : "vp09.00.10.08") + '"';
  else if (c === "av1")
    ct = 'video/mp4; codecs="' + (hi ? "av01.0.08M.10" : "av01.0.08M.08") + '"';
  else if (c === "vp8") ct = 'video/webm; codecs="vp8"';
  var can = false;
  try {
    can = !!ct && vid.canPlayType(ct) !== "";
  } catch (e) {}
  var nm = cname + (bits ? " " + bits : "");
  if (!can) {
    var more =
      c === "hevc"
        ? " Safari, and Edge with the HEVC extension, can often play it."
        : "";
    return Promise.resolve(
      R(
        "Video format not supported",
        "This browser or device can't decode " + nm + "." + more + tail,
      ),
    );
  }
  function generic() {
    if (code === 3)
      return R(
        "Video can't be decoded",
        "The video data may be damaged, or this device can't keep up with this quality." +
          tail,
      );
    return R(
      "Can't play this video",
      "The browser opened the file but couldn't start it. It may be damaged or use an unusual profile." +
        tail,
    );
  }
  var mc = navigator.mediaCapabilities;
  if (mc && mc.decodingInfo) {
    try {
      return mc
        .decodingInfo({
          type: "file",
          video: {
            contentType: ct,
            width: d.width || 1920,
            height: d.height || 1080,
            bitrate: d.bitrate || 8000000,
            framerate: d.fps || 24,
          },
        })
        .then(
          function (i) {
            if (!i.supported)
              return R(
                "Too demanding for this device",
                "This device can't decode " +
                  nm +
                  (d.width ? " at " + d.width + "×" + d.height : "") +
                  "." +
                  tail,
              );
            if (!i.smooth)
              return R(
                "Too demanding for this device",
                "This quality is too heavy for this device to play smoothly." +
                  tail,
              );
            return generic();
          },
          function () {
            return generic();
          },
        );
    } catch (e) {}
  }
  if (d.width * d.height > 3840 * 2160 || d.bitrate > 80000000)
    return Promise.resolve(
      R(
        "Too demanding for this device",
        "This resolution and bitrate are too high for this device to decode." +
          tail,
      ),
    );
  return Promise.resolve(generic());
}

var LP_MEM = {};
function lpMem(path) {
  var m = LP_MEM[path];
  var version = typeof fvVersion === "function" ? fvVersion(path) : "";
  if (m && m.version !== version) {
    delete LP_MEM[path];
    m = null;
  }
  if (!m) {
    var ks = Object.keys(LP_MEM);
    if (ks.length >= 8) delete LP_MEM[ks[0]];
    m = LP_MEM[path] = { version: version, owner: null };
  }
  return m;
}
function lpInvalidatePath(path) {
  Object.keys(LP_MEM).forEach(function (video) {
    var owner = LP_MEM[video].owner;
    if (owner && owner.invalidate) owner.invalidate(path);
  });
  delete LP_MEM[path];
}
function lpSelLoad(path) {
  try {
    var o = JSON.parse(localStorage.getItem("leo_trk:" + path));
    if (o && typeof o === "object") return o;
  } catch (e) {}
  return {};
}
function lpSelSave(path, o) {
  try {
    localStorage.setItem("leo_trk:" + path, JSON.stringify(o));
  } catch (e) {}
}
function lpSubKey(it) {
  return it.kind === "ext" ? "e:" + it.file : "n:" + it.n;
}

(function () {
  try {
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (
        k &&
        (k.indexOf("leo_tl:") === 0 ||
          k.indexOf("leo_sc:") === 0 ||
          k.indexOf("leo_dur:") === 0 ||
          k === "leo_sc_idx")
      )
        localStorage.removeItem(k);
    }
  } catch (e) {}
})();

function lpOutShape(ch) {
  ch = ch || 2;
  return ch === 1 ? "mono" : ch <= 4 ? "stereo" : "5.1";
}
function lpOutput(track, mode, music) {
  track = track || {};
  if (!mode) return { kind: "native", to: "", family: "" };
  var m = /^copy-(opus|flac|aac|mp3|vorbis|ac3|eac3)(?:-(webm|mp4|ogg))?$/.exec(
    mode,
  );
  if (m)
    return {
      kind: "remux",
      to: {
        opus: "Opus",
        flac: "FLAC",
        aac: "AAC",
        mp3: "MP3",
        vorbis: "Vorbis",
        ac3: "AC-3",
        eac3: "E-AC-3",
      }[m[1]],
      box: m[2]
        ? { webm: "WebM", mp4: "MP4", ogg: "Ogg" }[m[2]]
        : {
            opus: "Ogg",
            flac: "FLAC",
            mp3: "MP3",
            vorbis: "Ogg",
            aac: "MP4",
            ac3: "MP4",
            eac3: "MP4",
          }[m[1]],
      family: m[1] === "flac" ? "Lossless" : "Lossy",
    };
  if (mode === "flac") {
    var big = (track.channels || 0) > 6;
    return {
      kind: "transcode",
      to: "FLAC",
      bits: track.bits || 0,
      rate: track.rate || 0,
      level: 0,
      ch: big ? 6 : track.channels || 2,
      downmix: big,
      family: "Lossless",
    };
  }
  return {
    kind: "transcode",
    to: "Opus",
    shape: lpOutShape(track.channels),
    level: music ? ((track.channels || 2) > 2 ? 3 : 5) : 3,
    family: "Lossy",
  };
}
function lpOutText(o) {
  if (o.kind === "native") return "Native";
  if (o.kind === "remux") return "Remux to " + o.to + " (" + o.box + ")";
  if (o.to === "FLAC")
    return (
      "Transcode to FLAC" +
      (o.bits ? " " + o.bits + "-bit" : "") +
      (o.rate ? " " + Math.round(o.rate / 100) / 10 + " kHz" : "") +
      " · C" +
      o.level
    );
  return "Transcode to Opus " + o.shape + " · C" + o.level;
}
function lpOutLine(o) {
  return (
    '<span class="lp-out-line"><span class="lp-out" title="How Leo is sending this track"><b class="lp-out-k">Output:</b> <span class="lp-out-v">' +
    esc(lpOutText(o)) +
    "</span></span></span>"
  );
}
function lpOutBadge(a, mode) {
  a = a || {};
  var o = lpOutput(a, mode, false),
    hz = a.rate ? Math.round(a.rate / 100) / 10 + " kHz" : "",
    parts;
  if (o.kind === "native" || o.kind === "remux") {
    parts = [
      lpCodec(a.codec) +
        (a.profile && a.codec === "aac" ? " " + a.profile : ""),
      a.layout || (a.channels ? a.channels + " ch" : ""),
      hz,
    ];
  } else if (o.to === "FLAC") {
    parts = ["FLAC", o.bits ? o.bits + "-bit" : "", hz, "C" + o.level];
  } else {
    parts = [
      "Opus",
      o.shape === "5.1"
        ? "5.1 surround"
        : o.shape === "mono"
          ? "Mono"
          : "Stereo",
      "48 kHz",
      "C" + o.level,
    ];
  }
  return (
    '<span class="lp-out-line"><span class="lp-out"><b class="lp-out-k">Output:</b> <span class="lp-out-v">' +
    esc(parts.filter(Boolean).join(" \u00b7 ")) +
    "</span></span></span>"
  );
}
function lpWhy(a, o) {
  var name = (a.codec_name || a.codec || "this format")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .trim();
  var res = [
    a.bits ? a.bits + "-bit" : "",
    a.rate ? Math.round(a.rate / 100) / 10 + " kHz" : "",
  ]
    .filter(Boolean)
    .join(" ");
  var big = (a.channels || 0) > 6;
  if (o.kind === "pending")
    return "Leo is checking whether your browser can play this file directly.";
  if (o.kind === "native")
    return "Your browser plays this file directly. Nothing is converted.";
  if (o.kind === "remux")
    return (
      "Your browser can't open this file as it is, so Leo repackages the audio into " +
      o.box +
      ". Nothing is re-encoded, so the quality is unchanged."
    );
  if (o.to === "FLAC") {
    var pcm = /^pcm_/.test(a.codec || ""),
      limit = pcm
        ? a.rate > 48000
          ? "48 kHz"
          : a.bits > 24
            ? "24-bit"
            : ""
        : "";
    if (limit && big)
      return (
        "Browsers can't play uncompressed audio above " +
        limit +
        " or 7.1 channels flawlessly on every device. Leo converts it to lossless FLAC 5.1."
      );
    if (limit)
      return (
        "Browsers can't play uncompressed audio above " +
        limit +
        " flawlessly on every device. Leo converts it to lossless FLAC, keeping " +
        (res || "full quality") +
        "."
      );
    if (big)
      return (
        "Browsers can't play 7.1 audio flawlessly on every device. Leo converts it to FLAC 5.1" +
        (res ? ", keeping " + res : "") +
        "."
      );
    if (pcm)
      return (
        "Your browser can't open this uncompressed file" +
        (a.container ? " (" + a.container + ")" : "") +
        ", so Leo converts it to lossless FLAC, keeping " +
        (res || "full quality") +
        "."
      );
    return (
      "Your browser can't play " +
      name +
      ", so Leo converts it to lossless FLAC" +
      (res ? ", keeping " + res : "") +
      "."
    );
  }
  if (big)
    return "Browsers can't play 7.1 audio flawlessly on every device. Leo converts it to Opus 5.1.";
  return (
    "Your browser can't play " +
    name +
    ", so Leo converts it to Opus for smooth playback."
  );
}
var PF_ICONS = {
  "bi-music-note-beamed":
    '<path d="M6 13c0 1.105-1.12 2-2.5 2S1 14.105 1 13s1.12-2 2.5-2 2.5.896 2.5 2m9-2c0 1.105-1.12 2-2.5 2s-2.5-.895-2.5-2 1.12-2 2.5-2 2.5.895 2.5 2"/><path fill-rule="evenodd" d="M14 11V2h1v9zM6 3v10H5V3z"/><path d="M5 2.905a1 1 0 0 1 .9-.995l8-.8a1 1 0 0 1 1.1.995V3L5 4z"/>',
  "bi-cpu":
    '<path d="M5 0a.5.5 0 0 1 .5.5V2h1V.5a.5.5 0 0 1 1 0V2h1V.5a.5.5 0 0 1 1 0V2h1V.5a.5.5 0 0 1 1 0V2A2.5 2.5 0 0 1 14 4.5h1.5a.5.5 0 0 1 0 1H14v1h1.5a.5.5 0 0 1 0 1H14v1h1.5a.5.5 0 0 1 0 1H14v1h1.5a.5.5 0 0 1 0 1H14a2.5 2.5 0 0 1-2.5 2.5v1.5a.5.5 0 0 1-1 0V14h-1v1.5a.5.5 0 0 1-1 0V14h-1v1.5a.5.5 0 0 1-1 0V14h-1v1.5a.5.5 0 0 1-1 0V14A2.5 2.5 0 0 1 2 11.5H.5a.5.5 0 0 1 0-1H2v-1H.5a.5.5 0 0 1 0-1H2v-1H.5a.5.5 0 0 1 0-1H2v-1H.5a.5.5 0 0 1 0-1H2A2.5 2.5 0 0 1 4.5 2V.5A.5.5 0 0 1 5 0m-.5 3A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13h7a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 11.5 3zM5 6.5A1.5 1.5 0 0 1 6.5 5h3A1.5 1.5 0 0 1 11 6.5v3A1.5 1.5 0 0 1 9.5 11h-3A1.5 1.5 0 0 1 5 9.5zM6.5 6a.5.5 0 0 0-.5.5v3a.5.5 0 0 0 .5.5h3a.5.5 0 0 0 .5-.5v-3a.5.5 0 0 0-.5-.5z"/>',
  "bi-speaker":
    '<path d="M12 1a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1zM4 0a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V2a2 2 0 0 0-2-2z"/><path d="M8 4.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5M8 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4m0 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3m-3.5 1.5a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0"/>',
};
function pfIcon(name) {
  return (
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    (PF_ICONS[name] || "") +
    "</svg>"
  );
}
function lpPropFlow(a, o) {
  var hz = function (r) {
    return r ? Math.round(r / 100) / 10 + " kHz" : "";
  };
  var chips = function (list) {
    var h = list
      .filter(Boolean)
      .map(function (c) {
        return (
          '<span class="pp-chip ' +
          (c === "Lossless" ? "ok" : c === "Lossy" ? "warn" : "blue") +
          '">' +
          esc(c) +
          "</span>"
        );
      })
      .join("");
    return h ? '<span class="pf-chips">' + h + "</span>" : "";
  };
  var src = a.compression || "";
  var codec =
    (a.codec_name || a.codec || "") + (a.profile ? " (" + a.profile + ")" : "");
  var bit = a.bits
    ? a.bits === 1
      ? "1-bit"
      : a.bits + "-bit" + (a.float ? " float" : "")
    : "";
  var lay =
    a.layout ||
    (a.channels === 1
      ? "Mono"
      : a.channels === 2
        ? "Stereo"
        : a.channels
          ? a.channels + " ch"
          : "");
  var join = function (x) {
    return x.filter(Boolean).map(esc).join(" · ");
  };
  var node = function (ico, title, main, chipHtml, why, lines) {
    return (
      '<div class="pf-n"><span class="pf-i">' +
      pfIcon(ico) +
      '</span><div class="pf-b"><div class="pf-t">' +
      title +
      "</div>" +
      '<div class="pf-m"><span class="pf-name">' +
      main +
      "</span>" +
      (chipHtml || "") +
      "</div>" +
      (why ? '<div class="pf-w">' + esc(why) + "</div>" : "") +
      lines
        .filter(Boolean)
        .map(function (l) {
          return '<div class="pf-s">' + l + "</div>";
        })
        .join("") +
      "</div></div>"
    );
  };
  var kb = a.bitrate
    ? Math.round(a.bitrate / 1000).toLocaleString() + " kb/s"
    : "";
  var dur =
    typeof propDur === "function" && a.duration ? propDur(a.duration) : "";
  var h = node(
    "bi-music-note-beamed",
    "Audio track",
    esc(codec),
    chips([src]),
    "",
    [join([bit, hz(a.rate), lay]), join([a.container, kb, dur])],
  );
  var mid,
    midLines = [],
    outMain,
    outChips,
    outLines;
  var k = function (n) {
    return Math.round(n / 1000).toLocaleString() + " kb/s";
  };
  var why = lpWhy(a, o);
  if (o.kind === "pending") {
    mid = "Checking…";
    outMain = "Detecting…";
    outChips = "";
    outLines = [];
  } else if (o.kind === "native") {
    mid = "Native";
    outMain = esc(codec);
    outChips = chips([o.family || src]);
    outLines = [join([bit, hz(a.rate), lay]), join([a.container, kb, dur])];
  } else if (o.kind === "remux") {
    mid = "Remuxing to " + esc(o.to);
    outMain = esc(o.to);
    outChips = chips([o.family || src]);
    outLines = [join([bit, hz(a.rate), lay]), join([o.box, kb, dur])];
  } else if (o.to === "FLAC") {
    mid = "Transcoding to FLAC";
    midLines = [esc("Compression level C0 · lossless")];
    var est = 0,
      ob = a.bits || 0;
    if (a.bitrate && src === "Lossless" && a.rate)
      est = (a.bitrate * (o.rate || a.rate)) / a.rate;
    else if (a.rate && ob && o.ch) est = (o.rate || a.rate) * ob * o.ch * 0.65;
    outMain = "FLAC";
    outChips = chips(["Lossless", "Optimized"]);
    outLines = [
      join([bit, hz(o.rate), o.downmix ? "5.1 surround" : lay]),
      join(["FLAC", est ? "~" + k(est) + " VBR" : "VBR", dur]),
    ];
  } else {
    var br = o.shape === "mono" ? 160 : o.shape === "stereo" ? 320 : 512;
    mid = "Transcoding to Opus";
    midLines = [esc("Compression level C" + o.level + " · VBR")];
    outMain = "Opus";
    outChips = chips(["Lossy", "Optimized"]);
    outLines = [
      join([
        "48 kHz",
        o.shape === "5.1"
          ? "5.1 surround"
          : o.shape === "mono"
            ? "Mono"
            : "Stereo",
      ]),
      join(["Ogg", "~" + br + " kb/s VBR", dur]),
    ];
  }
  h += node("bi-cpu", "Leo", mid, "", why, midLines);
  h += node("bi-speaker", "Output", outMain, outChips, "", outLines);
  return '<div class="prop-sec prop-tech prop-flow">' + h + "</div>";
}
var lpAC = null,
  lpFirefox = /firefox|fxios/i.test(navigator.userAgent);
function lpOutputStage(au) {
  if (au._lpRouted || !lpFirefox) return;
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    lpAC = lpAC || new AC({ latencyHint: "playback" });
    lpAC.createMediaElementSource(au).connect(lpAC.destination);
    au._lpRouted = true;
  } catch (e) {}
}
function lpOutputResume() {
  if (lpAC && lpAC.state !== "running") {
    try {
      lpAC.resume().catch(function () {});
    } catch (e) {}
  }
}
document.addEventListener("visibilitychange", function () {
  lpOutputResume();
});
function lpModeMime(mode, track) {
  var aac =
    "mp4a.40." +
    ({ "HE-AAC": 5, "HE-AACv2": 29, Main: 1 }[track && track.profile] || 2);
  return (
    {
      "copy-opus-webm": 'audio/webm; codecs="opus"',
      "copy-opus-mp4": 'audio/mp4; codecs="opus"',
      "copy-flac-ogg": 'audio/ogg; codecs="flac"',
      "copy-flac-mp4": 'audio/mp4; codecs="flac"',
      "copy-aac-mp4": 'audio/mp4; codecs="' + aac + '"',
      "copy-ac3-mp4": 'audio/mp4; codecs="ac-3"',
      "copy-eac3-mp4": 'audio/mp4; codecs="ec-3"',
      "copy-mp3": "audio/mpeg",
      "copy-vorbis": 'audio/ogg; codecs="vorbis"',
    }[mode] ||
    (mode.endsWith("opus") ? 'audio/ogg; codecs="opus"' : "audio/flac")
  );
}
function lpAudioModes(track, element) {
  return (track.modes || []).filter(function (mode) {
    return !!element.canPlayType(lpModeMime(mode, track));
  });
}
function lpAudioStream(path, track, version, mode, origin) {
  var token = Array.from(
    crypto.getRandomValues(new Uint8Array(12)),
    function (n) {
      return ("0" + n.toString(16)).slice(-2);
    },
  ).join("");
  return (
    "/api/vastream?path=" +
    encodeURIComponent(path) +
    "&n=" +
    track +
    "&media=" +
    encodeURIComponent(version) +
    "&mode=" +
    mode +
    "&stream=" +
    token +
    "&start=" +
    origin.toFixed(6)
  );
}
function lpAudioOrigin(url, apply) {
  return apiFetch(api(url + "&timing=1"), { cache: "no-store" })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      if (typeof d.origin !== "number")
        throw new Error("Audio timestamp unavailable.");
      apply(d.origin);
    });
}
function lpAudioControl(url, command) {
  if (url)
    apiFetch(api(url + "&control=" + command), {
      cache: "no-store",
      keepalive: true,
    }).catch(function () {});
}
function lpBufferedAt(element, t) {
  var b = element.buffered;
  for (var i = 0; i < b.length; i++)
    if (b.start(i) <= t && t < b.end(i)) return b.end(i) - t;
  return 0;
}
function lpAudioClock(url, element, health) {
  lpAudioControl(
    url,
    "clock&played=" +
      (element.currentTime || 0).toFixed(3) +
      "&rate=" +
      (element.paused ? 0 : element.playbackRate) +
      "&buffer=" +
      Math.min(3600, health).toFixed(2),
  );
}
var LP_CAP = { m: {} };
(function () {
  var el = document.createElement("audio");
  var probes = {
    aac: ['audio/mp4; codecs="mp4a.40.2"', 2],
    mp3: ["audio/mpeg", 2],
    opus: ['audio/ogg; codecs="opus"', 2],
    vorbis: ['audio/ogg; codecs="vorbis"', 2],
    flac: ["audio/flac", 2],
    alac: ['audio/mp4; codecs="alac"', 2],
    ac3: ['audio/mp4; codecs="ac-3"', 6],
    eac3: ['audio/mp4; codecs="ec-3"', 6],
  };
  Object.keys(probes).forEach(function (k) {
    var mime = probes[k][0],
      can = false;
    try {
      can = !!el.canPlayType(mime);
    } catch (e) {}
    LP_CAP.m[k] = { can: can, decode: null };
    try {
      if (
        navigator.mediaCapabilities &&
        navigator.mediaCapabilities.decodingInfo
      ) {
        navigator.mediaCapabilities
          .decodingInfo({
            type: "file",
            audio: {
              contentType: mime,
              channels: String(probes[k][1]),
              bitrate: 128000,
              samplerate: 48000,
            },
          })
          .then(
            function (r) {
              LP_CAP.m[k].decode = !!r.supported;
            },
            function () {},
          );
      }
    } catch (e) {}
  });
})();
function lpCodecOk(codec) {
  var c = LP_CAP.m[codec];
  return !(c && c.decode === false);
}
var LP_DBG = [],
  LP_DBG_T0 = Date.now();
function lpDbg(msg) {
  LP_DBG.push(((Date.now() - LP_DBG_T0) / 1000).toFixed(2) + " " + msg);
  if (LP_DBG.length > 500) LP_DBG.splice(0, 100);
}
function lpDbgText() {
  var caps = Object.keys(LP_CAP.m)
    .map(function (k) {
      var c = LP_CAP.m[k];
      return (
        k +
        ":" +
        (c.can ? "can" : "no") +
        "/" +
        (c.decode === null ? "?" : c.decode ? "dec" : "nodec")
      );
    })
    .join(" ");
  return (
    "Leo diagnostics\n" +
    navigator.userAgent +
    "\n" +
    caps +
    "\n" +
    LP_DBG.join("\n")
  );
}
function lpTracks(c) {
  var root = c.root,
    vid = c.vid,
    path = c.path,
    viewerEl = gid("viewer");
  var btnS = root.querySelector('[data-a="subs"]'),
    btnA = root.querySelector('[data-a="aud"]'),
    btnF = root.querySelector('[data-a="fit"]');
  var self = { open: false },
    dead = false,
    mode = "subs";
  var T = { ffmpeg: false, audio: [], subs: [], ext: [] };
  var sty = lpSubLoad();
  var items = [],
    curSub = -1;
  var audCur = -1,
    audErr = "",
    audBuf = -1;
  var aux = null,
    auxT = 0,
    audOff = 0,
    primed = null,
    popT = 0,
    popEl = null;
  var auxSeeking = false,
    auxSeekAt = 0,
    auxRel = 0,
    auxBootT = 0,
    auxStall = 0,
    auxTries = 0,
    auxTok = 0,
    auxRetrying = false,
    auxSoft = 0,
    auxGoodAt = 0,
    auxReadyN = -1;
  var nudging = 0,
    lastHard = 0,
    holdAt = 0,
    blocked = false,
    auxDrift = null;
  var vFrozen = false,
    vProg = -1,
    vProgAt = 0,
    aProg = -1,
    aProgAt = 0,
    vMoved = false;
  var subNext = Infinity,
    subVfc = 0;
  var subHold = false,
    subHoldTimer = 0,
    waitWindow = -1,
    waitAgain = 0;
  var mem = lpMem(path),
    sel = lpSelLoad(path);
  var auxPending = typeof sel.a === "number" && sel.a > 0;
  mem.owner = self;
  if (typeof sel.o === "number") audOff = Math.max(-5, Math.min(5, sel.o));
  function stale() {
    return mem.owner !== self;
  }
  function saveSel() {
    lpSelSave(path, sel);
  }

  var audErrN = -1;
  var POP_MS = 4000;
  function hidePop(dir) {
    clearTimeout(popT);
    if (!popEl) return;
    if (dir)
      popEl.style.setProperty(
        "--dx",
        dir * ((popEl.offsetWidth || 300) + 80) + "px",
      );
    popEl.style.opacity = "";
    popEl.classList.remove("show", "drag", "held");
  }
  function refreshPanel() {
    if (dead) return;
    renderSubs();
    renderAud();
    if (mode === "fit") renderFit();
  }
  function popup(tone, icon, title, sub, act) {
    if (!popEl) {
      popEl = document.createElement("div");
      popEl.className = "lp-pop";
      popEl.setAttribute("role", "status");
      root.appendChild(popEl);
      wirePop(popEl);
    }
    popEl.classList.add("snap");
    popEl.style.setProperty("--dx", "0px");
    popEl.style.opacity = "";
    popEl.classList.toggle("bad", tone === "bad");
    popEl.innerHTML =
      '<i class="bi ico ' +
      icon +
      '"></i><div class="lp-pop-t"><b>' +
      esc(title) +
      "</b><span>" +
      esc(sub) +
      "</span></div>";
    popEl.style.setProperty("--ms", POP_MS + "ms");
    if (act) {
      var ab = document.createElement("button");
      ab.type = "button";
      ab.className = "toast-undo lp-pop-act";
      ab.textContent = act.label;
      ab.onclick = function (e) {
        e.stopPropagation();
        hidePop();
        try {
          act.fn();
        } catch (x) {}
      };
      popEl.appendChild(ab);
      var bar = document.createElement("div");
      bar.className = "toast-bar";
      popEl.appendChild(bar);
    }
    popEl.classList.remove("show", "drag", "held");
    void popEl.offsetWidth;
    popEl.classList.remove("snap");
    popEl.classList.add("show");
    clearTimeout(popT);
    popT = setTimeout(hidePop, POP_MS);
  }
  function wirePop(el) {
    var pid = null,
      sx = 0,
      sy = 0,
      dx = 0,
      drag = false;
    function arm() {
      clearTimeout(popT);
      popT = setTimeout(hidePop, 1500);
    }
    function move(e) {
      if (e.pointerId !== pid) return;
      var mx = e.clientX - sx,
        my = e.clientY - sy;
      if (!drag) {
        if (Math.abs(mx) < 6) return;
        if (Math.abs(my) > Math.abs(mx) * 1.6 && Math.abs(my) > 12) return;
        drag = true;
        el.classList.add("drag");
      }
      dx = mx;
      if (e.cancelable) e.preventDefault();
      el.style.setProperty("--dx", dx + "px");
      el.style.opacity = String(
        Math.max(0.2, 1 - Math.abs(dx) / ((el.offsetWidth || 300) * 1.1)),
      );
    }
    function up(e) {
      if (e.pointerId !== pid) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      pid = null;
      el.classList.remove("held");
      if (drag && Math.abs(dx) > (el.offsetWidth || 300) * 0.3) {
        hidePop(dx > 0 ? 1 : -1);
        return;
      }
      el.classList.remove("drag");
      el.style.setProperty("--dx", "0px");
      el.style.opacity = "";
      if (el.classList.contains("show")) arm();
    }
    el.addEventListener("pointerdown", function (e) {
      if (
        pid !== null ||
        (e.pointerType === "mouse" && e.button !== 0) ||
        (e.target.closest && e.target.closest(".lp-pop-act"))
      )
        return;
      pid = e.pointerId;
      sx = e.clientX;
      sy = e.clientY;
      dx = 0;
      drag = false;
      clearTimeout(popT);
      el.classList.add("held");
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
    [
      "click",
      "dblclick",
      "touchstart",
      "touchmove",
      "touchend",
      "contextmenu",
    ].forEach(function (ev) {
      el.addEventListener(
        ev,
        function (e) {
          e.stopPropagation();
          if (ev === "contextmenu") e.preventDefault();
        },
        { passive: false },
      );
    });
  }
  function notifyError(kind, name, msg, act) {
    if (stale()) return;
    var isA = kind === "audio",
      why = msg || "something went wrong";
    if (dead) {
      toast(
        "Couldn't load " +
          (isA ? "audio" : "subtitle") +
          " · " +
          name +
          " — " +
          why,
        "er",
        { ms: 4000 },
      );
      return;
    }
    popup(
      "bad",
      "bi-exclamation-triangle",
      "Couldn't load " + (isA ? "audio" : "subtitle"),
      name + " · " + why,
      act,
    );
  }

  if (!lpIconOk("bi-badge-cc"))
    btnS.querySelector("i").className = "bi bi-chat-square-text";
  if (!lpIconOk("bi-soundwave"))
    btnA.querySelector("i").className = "bi bi-music-note-list";
  if (!lpIconOk("bi-aspect-ratio"))
    btnF.querySelector("i").className = "bi bi-arrows-fullscreen";
  var icS = btnS.querySelector("i").className,
    icA = btnA.querySelector("i").className,
    icF = btnF.querySelector("i").className;
  var fitMode = "fit";
  try {
    fitMode = localStorage.getItem("leo_fit") || "fit";
  } catch (e) {}
  if (
    !LP_RATIOS[fitMode] &&
    fitMode !== "fit" &&
    fitMode !== "fill" &&
    fitMode !== "stretch" &&
    fitMode !== "orig"
  )
    fitMode = "fit";

  var subEl = document.createElement("div");
  subEl.className = "lp-sub lp-subs";
  root.appendChild(subEl);
  var pan = document.createElement("div");
  pan.className = "lp-pan";
  pan.setAttribute("role", "dialog");
  root.appendChild(pan);

  function fsOn() {
    var f = vwFsEl();
    return !!f && f === viewerEl;
  }
  function pvEl() {
    return pan.querySelector("[data-pv]");
  }
  var audioOrigin = 0,
    audioUrl = "",
    clockAt = 0,
    failedAudio = {
      m: {},
      add: function (n, ms) {
        this.m[n] = ms ? Date.now() + ms : Infinity;
      },
      has: function (n) {
        var u = this.m[n];
        if (u === undefined) return false;
        if (u > Date.now()) return true;
        delete this.m[n];
        return false;
      },
    };
  var LP_CODEC_ALONE = {
    aac: 'audio/mp4; codecs="mp4a.40.2"',
    mp3: "audio/mpeg",
    opus: 'audio/ogg; codecs="opus"',
    vorbis: 'audio/ogg; codecs="vorbis"',
    flac: "audio/flac",
    alac: 'audio/mp4; codecs="alac"',
    ac3: 'audio/mp4; codecs="ac-3"',
    eac3: 'audio/mp4; codecs="ec-3"',
  };
  function nativeCodecString(a) {
    var types = {
      aac: "mp4a.40.2",
      mp3: "mp3",
      ac3: "ac-3",
      eac3: "ec-3",
      alac: "alac",
      flac: "flac",
      opus: "opus",
      vorbis: "vorbis",
      dts: "dts",
    };
    if (a.codec === "aac")
      return (
        "mp4a.40." + ({ "HE-AAC": 5, "HE-AACv2": 29, Main: 1 }[a.profile] || 2)
      );
    return types[a.codec] || a.codec;
  }
  function nativeSays(a) {
    var kind = (T.container || "").split(",")[0],
      codec = nativeCodecString(a),
      webm = /\.webm$/i.test(path);
    if (!lpCodecOk(a.codec)) return false;
    if (
      (a.codec === "ac3" || a.codec === "eac3") &&
      (kind !== "mov" || lpFirefox)
    )
      return false;
    var boxes =
      {
        mov: ["video/mp4", "video/quicktime"],
        matroska: webm ? ["video/webm"] : ["video/x-matroska", "video/webm"],
        avi: ["video/x-msvideo"],
        mpegts: ["video/mp2t"],
        ogg: ["video/ogg"],
        asf: ["video/x-ms-asf"],
        mpeg: ["video/mpeg"],
      }[kind] || [];
    for (var i = 0; i < boxes.length; i++) {
      var r = "";
      try {
        r = vid.canPlayType(boxes[i] + '; codecs="' + codec + '"');
      } catch (e) {}
      if (r) return true;
    }
    if (kind === "mov" || (kind === "matroska" && webm)) return false;
    var alone = LP_CODEC_ALONE[a.codec];
    return !!(
      alone &&
      boxes.length &&
      vid.videoWidth > 0 &&
      vid.canPlayType(alone)
    );
  }
  function isNative(n) {
    var a = T.audio[n],
      tracks = vid.audioTracks;
    if (!a || a.failedNative || a.supported === false) return false;
    if (a.uncompressed && a.native === false) return false;
    var selectable = tracks && tracks.length === T.audio.length;
    var def =
      T.audio.find(function (track) {
        return track.default;
      }) || T.audio[0];
    if (!selectable && a !== def) return false;
    if (a === def && vid.readyState >= 1 && vid.mozHasAudio === false)
      return false;
    return nativeSays(a);
  }
  var nwBase = -1,
    nwBytes = 0;
  function nativeWatch() {
    if (
      aux ||
      blocked ||
      dead ||
      audCur < 0 ||
      !T.audio[audCur] ||
      vid.paused ||
      vid.seeking ||
      vid.muted ||
      vid.volume === 0 ||
      c.holding()
    ) {
      nwBase = -1;
      return;
    }
    var a = T.audio[audCur],
      silent = false;
    if (a.failedNative) return;
    if (vid.mozHasAudio === false && vid.readyState >= 2) silent = true;
    else if (typeof vid.webkitAudioDecodedByteCount === "number") {
      if (nwBase < 0) {
        nwBase = vid.currentTime;
        nwBytes = vid.webkitAudioDecodedByteCount;
        return;
      }
      if (vid.currentTime - nwBase < 2.5) return;
      if (vid.webkitAudioDecodedByteCount === nwBytes) silent = true;
      else {
        nwBase = Infinity;
        return;
      }
    } else return;
    if (!silent) return;
    nwBase = -1;
    a.failedNative = true;
    lpDbg("native silent -> switching n=" + a.n + " codec=" + a.codec);
    if (a.supported !== false && a.available && a.available.length) {
      startAux(a.n, true);
      renderAud();
      return;
    }
    failedAudio.add(a.n);
    audCur = -1;
    var next = preferredAudio();
    if (next) {
      if (isNative(next.n)) nativeAudio(next.n);
      else startAux(next.n, true);
    } else
      c.audioFailure(
        "This browser can't decode this movie's audio.",
        audInfo(a.n) + " · " + lpCodec(a.codec),
        true,
      );
    renderAud();
  }
  c.on(vid, "timeupdate", nativeWatch);
  c.on(vid, "loadedmetadata", nativeWatch);
  function playable(a) {
    return (
      a.supported !== false &&
      !failedAudio.has(a.n) &&
      (isNative(a.n) || a.available.length)
    );
  }
  function preferredAudio() {
    var options = T.audio.filter(playable),
      lang = "";
    try {
      lang = localStorage.getItem("leo_audlang") || "";
    } catch (e) {}
    var pref = lpLangFind(lang || navigator.language).name;
    return (
      options.find(function (a) {
        return pref && lpLangFind(a.lang).name === pref;
      }) ||
      options.find(function (a) {
        return a.default;
      }) ||
      options[0]
    );
  }
  function nativeAudio(n) {
    stopAux();
    var tracks = vid.audioTracks;
    if (tracks && tracks.length === T.audio.length) {
      for (var i = 0; i < tracks.length; i++) tracks[i].enabled = i === n;
    }
    audCur = n;
    sel.a = n;
    saveSel();
    applyAudio();
    renderAud();
  }
  function effFit() {
    return fsOn() ? fitMode : "fit";
  }

  function styleApply() {
    var w = root.clientWidth || 640,
      h = root.clientHeight || 360,
      vw = vid.videoWidth,
      vh = vid.videoHeight;
    var m = effFit(),
      dh,
      bx = calcBox();
    dh = bx ? Math.min(h, bx.h) : h;
    var inFs = fsOn(),
      fs =
        ((inFs
          ? Math.max(18, dh * 0.046)
          : Math.max(11, Math.min(dh * 0.045, w * 0.034, 30))) *
          sty.size) /
        100;
    var ff = LP_SUB_FONTS[sty.font] || LP_SUB_FONTS.syne,
      pv = pvEl(),
      els = [subEl],
      i;
    var hx = /^#[0-9a-f]{6}$/i.test(sty.bgc) ? sty.bgc : "#000000";
    var rgb =
      parseInt(hx.slice(1, 3), 16) +
      "," +
      parseInt(hx.slice(3, 5), 16) +
      "," +
      parseInt(hx.slice(5, 7), 16);
    if (pv) els.push(pv);
    for (i = 0; i < els.length; i++) {
      els[i].style.color = sty.color;
      els[i].style.fontFamily = ff;
      els[i].setAttribute("data-bg", sty.bg);
      els[i].setAttribute("data-edge", sty.edge);
      if (els[i].style.setProperty) {
        els[i].style.setProperty("--sbg", "rgba(" + rgb + ",.62)");
        els[i].style.setProperty("--sbgs", hx);
      }
    }
    var bot = (h - dh) / 2 + (dh * sty.pos) / 100;
    subEl.style.fontSize = Math.round(fs) + "px";
    subEl.style.bottom = Math.round(bot) + "px";
    subEl.classList.toggle("lift", bot < 80);
    if (pv)
      pv.style.fontSize =
        Math.round(Math.max(13, Math.min(30, (17 * sty.size) / 100))) + "px";
  }
  function calcBox() {
    var vw = vid.videoWidth,
      vh = vid.videoHeight;
    if (!vw || !vh) return null;
    var m = effFit(),
      W = root.clientWidth,
      H = root.clientHeight,
      bw,
      bh,
      s;
    if (root.classList.contains("pan") && !root.classList.contains("sm"))
      W = Math.max(0, W - pan.offsetWidth);
    if (m === "fill") {
      s = Math.max(W / vw, H / vh);
      bw = vw * s;
      bh = vh * s;
    } else if (m === "stretch") {
      bw = W;
      bh = H;
    } else if (m === "orig") {
      bw = vw;
      bh = vh;
    } else if (LP_RATIOS[m]) {
      bw = W;
      bh = W / LP_RATIOS[m];
      if (bh > H) {
        bh = H;
        bw = H * LP_RATIOS[m];
      }
    } else {
      s = Math.min(W / vw, H / vh);
      bw = vw * s;
      bh = vh * s;
    }
    return { w: bw, h: bh, x: (W - bw) / 2, y: (H - bh) / 2 };
  }
  var fitAnim = null,
    fitBox = null;
  var FIT_MS = 340,
    FIT_EASE = "cubic-bezier(.45,.05,.2,1)";
  function fitApply(animate) {
    var st = vid.style,
      bx = calcBox();
    if (!bx) {
      st.objectFit = "";
      st.width = "";
      st.height = "";
      st.left = "";
      st.top = "";
      st.right = "";
      st.bottom = "";
      st.transform = "";
      fitBox = null;
      styleApply();
      return;
    }
    var from = null,
      can =
        animate === true &&
        fitBox &&
        vid.animate &&
        !(typeof leoReduced === "function" && leoReduced());
    if (can) {
      var vr = vid.getBoundingClientRect(),
        rr = root.getBoundingClientRect();
      if (vr.width > 1 && vr.height > 1)
        from = {
          x: vr.left - rr.left,
          y: vr.top - rr.top,
          w: vr.width,
          h: vr.height,
        };
    }
    if (fitAnim) {
      try {
        fitAnim.cancel();
      } catch (e) {}
      fitAnim = null;
    }
    var tw = Math.round(bx.w),
      th = Math.round(bx.h),
      tx = Math.round(bx.x),
      ty = Math.round(bx.y);
    st.transition = "none";
    st.transform = "none";
    st.objectFit = "fill";
    st.right = "auto";
    st.bottom = "auto";
    st.left = tx + "px";
    st.top = ty + "px";
    st.width = tw + "px";
    st.height = th + "px";
    fitBox = bx;
    if (
      from &&
      (Math.abs(from.w - tw) > 1 ||
        Math.abs(from.h - th) > 1 ||
        Math.abs(from.x - tx) > 1 ||
        Math.abs(from.y - ty) > 1)
    ) {
      root.classList.add("morph");
      var anim = vid.animate(
        [
          {
            left: from.x + "px",
            top: from.y + "px",
            width: from.w + "px",
            height: from.h + "px",
          },
          {
            left: tx + "px",
            top: ty + "px",
            width: tw + "px",
            height: th + "px",
          },
        ],
        { duration: FIT_MS, easing: FIT_EASE },
      );
      fitAnim = anim;
      var fin = function () {
        if (fitAnim === anim) {
          fitAnim = null;
          root.classList.remove("morph");
        }
      };
      anim.onfinish = fin;
      anim.oncancel = fin;
    } else if (!fitAnim) root.classList.remove("morph");
    styleApply();
  }
  function pickFit(id) {
    fitMode = id;
    try {
      localStorage.setItem("leo_fit", id);
    } catch (e) {}
    fitApply(true);
    renderFit();
  }
  function renderFit() {
    var el = pan.querySelector('[data-l="fit"]');
    if (!el) return;
    var h = "";
    for (var i = 0; i < LP_FITS.length; i++)
      h += itemHtml(
        ' data-fit="' + LP_FITS[i][0] + '"',
        fitMode === LP_FITS[i][0],
        LP_FITS[i][1],
        LP_FITS[i][2],
        "",
        false,
      );
    el.innerHTML = h;
  }
  function fmtOff(v) {
    return (v > 0 ? "+" : "") + (Math.round(v * 10) / 10).toFixed(1) + " s";
  }
  function syncControls() {
    var nodes = pan.querySelectorAll("[data-k]"),
      i,
      n,
      k,
      v;
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      k = n.getAttribute("data-k");
      if (n.type === "range") {
        n.value = sty[k];
        continue;
      }
      v = n.getAttribute("data-val");
      n.classList.toggle("on", String(sty[k]) === v);
    }
    var lab = {
      size: sty.size + "%",
      pos: sty.pos + "%",
      delay: fmtOff(sty.delay),
      aoff: fmtOff(audOff),
    };
    for (k in lab) {
      n = pan.querySelector('[data-v="' + k + '"]');
      if (n) n.textContent = lab[k];
    }
  }
  function setStyle(k, v) {
    if (k === "size" || k === "pos") v = parseFloat(v);
    sty[k] = v;
    lpSubSave(sty);
    styleApply();
    syncControls();
  }

  var pages = new Map(),
    request = null,
    subTimer = 0,
    subEpoch = 0,
    lastSeek = 0,
    seekAfter = 0;
  var retryAt = 0,
    retries = 0,
    aheadAt = 0,
    latency = 0.5,
    lastHtml = "",
    coverageAt = 0,
    checking = false,
    selection = 0;
  var transferRate = 0,
    windowBytes = 0;
  function subWindow() {
    return (
      Math.floor(Math.max(0, (vid.currentTime || 0) - sty.delay) / T.window) *
      T.window
    );
  }
  function subBuffer() {
    var buffered = vid.buffered;
    for (var i = 0; i < buffered.length; i++) {
      if (
        buffered.start(i) <= vid.currentTime &&
        buffered.end(i) > vid.currentTime
      )
        return (buffered.end(i) - vid.currentTime) / (vid.playbackRate || 1);
    }
    return 0;
  }
  function subLead() {
    var transfer = transferRate ? windowBytes / transferRate : 0;
    return Math.min(
      2 * T.window,
      (2 + 2 * latency + transfer) * (vid.playbackRate || 1),
    );
  }
  function subUrl(it, start) {
    var url =
      "/api/vsubprep?path=" +
      encodeURIComponent(path) +
      "&start=" +
      start +
      "&media=" +
      encodeURIComponent(T.version);
    return (
      url +
      (it.kind === "ext"
        ? "&file=" +
          encodeURIComponent(it.file) +
          "&side=" +
          encodeURIComponent(it.version)
        : "&n=" + it.n)
    );
  }
  function subCheck(it, start, coverage) {
    var token = selection;
    if (checking) return;
    checking = true;
    apiFetch(
      api(subUrl(it, start) + "&check=" + (coverage ? "coverage" : "identity")),
      { cache: "no-store" },
    )
      .then(async function (r) {
        var d = await r.json();
        if (dead || token !== selection || stale()) return;
        if (!r.ok && (r.status === 409 || r.status === 404)) {
          self.invalidate(path);
          return;
        }
        if (
          coverage &&
          r.ok &&
          d.fill != null &&
          !request &&
          Date.now() >= aheadAt &&
          !document.hidden &&
          !vid.paused &&
          !vid.seeking &&
          vid.readyState >= 3 &&
          subBuffer() >= Math.max(4, latency * 2) &&
          subWindow() === start &&
          start + T.window - (vid.currentTime - sty.delay) > subLead() &&
          !pages.has(d.fill)
        )
          subLoad(it, d.fill, true);
      })
      .catch(function () {})
      .then(function () {
        if (token === selection) checking = false;
      });
  }
  self.invalidate = function (changed) {
    if (curSub < 0 || dead) return;
    var it = items[curSub],
      parent = path.slice(0, path.lastIndexOf("/") + 1);
    if (changed !== path && (it.kind !== "ext" || changed !== parent + it.file))
      return;
    subLoadStop();
    pages.clear();
    paintSubs("");
    selection++;
    checking = false;
    if (it.state === "err") return;
    it.err =
      "The source file has changed or is inaccessible. Reopen the video.";
    subState(it, "err");
    subRelease();
    notifyError("subtitle", it.title, it.err);
  };
  function paintSubs(html) {
    if (html !== lastHtml) {
      lastHtml = html;
      subEl.innerHTML = html;
    }
  }
  function subLoadStop() {
    subEpoch++;
    if (request) {
      clearTimeout(request.timer);
      if (request.control) request.control.abort();
      if (request.reader) request.reader.cancel().catch(function () {});
      if (!request.page.done) pages.delete(request.start);
      request = null;
    }
    clearTimeout(subTimer);
  }
  function subState(it, state) {
    if (it.state !== state) {
      it.state = state;
      renderSubs();
    }
  }
  function trimPages() {
    if (pages.size >= 6) {
      var here =
        Math.floor(Math.max(0, (vid.currentTime || 0) - sty.delay) / T.window) *
        T.window;
      var keys = pages.keys(),
        oldest = keys.next().value;
      pages.delete(oldest === here ? keys.next().value : oldest);
    }
  }
  function addCue(page, a) {
    var h = lpCueLines(a[2])
      .map(function (s) {
        return '<div class="lp-sl"><span dir="auto">' + s + "</span></div>";
      })
      .join("");
    if (!h) return;
    var last = page.cues[page.cues.length - 1],
      begin = a[0] / 1000;
    if (last && last.s > begin) page.unsorted = true;
    page.cues.push({ s: begin, e: a[1] / 1000, h: h });
  }
  function subLoad(it, start, ahead) {
    var seq = ++subEpoch,
      page = { cues: [], indexed: 0, unsorted: false, done: false },
      begin = Date.now();
    var q = (request = {
      page: page,
      start: start,
      ahead: ahead,
      control: window.AbortController ? new AbortController() : null,
    });
    trimPages();
    pages.set(start, page);
    var url = subUrl(it, start);
    var opt = { cache: "no-store" };
    if (q.control) opt.signal = q.control.signal;
    function current() {
      return !dead && !stale() && seq === subEpoch && request === q;
    }
    function fail(e) {
      if (!current()) return;
      var msg = e.message || "Subtitle streaming was interrupted.";
      subLoadStop();
      pages.delete(start);
      if (q.ahead) {
        aheadAt = Date.now() + 4000;
        subTick();
        return;
      }
      if (ahead && !retries) e.transient = true;
      if (
        (e.transient || e instanceof TypeError || q.timeout) &&
        retries++ < 2
      ) {
        retryAt = Date.now() + 550 * retries + Math.random() * 250;
        subTimer = setTimeout(subTick, retryAt - Date.now() + 1);
        return;
      }
      paintSubs("");
      it.err = q.timeout
        ? "Subtitle loading timed out."
        : e instanceof TypeError
          ? "Connection to the server was lost."
          : msg;
      subState(it, "err");
      subRelease();
      notifyError("subtitle", it.title, it.err, {
        label: "Retry",
        fn: function () {
          pickSub(items.indexOf(it));
        },
      });
    }
    q.timer = setTimeout(function () {
      q.timeout = true;
      fail(new Error("Subtitle loading timed out."));
    }, 55000);
    var bytes = 0,
      firstChunk = 0,
      lastChunk = 0;
    function record(line) {
      if (!line.trim()) return;
      var row = JSON.parse(line);
      if (row.error) {
        var se = new Error(row.error);
        se.transient = /timed out|busy|interrupted/i.test(row.error);
        throw se;
      }
      if (row.end === start + T.window) {
        page.done = q.finished = true;
        return;
      }
      var a = row.cue;
      if (
        q.finished ||
        !Array.isArray(a) ||
        a.length !== 3 ||
        !isFinite(a[0]) ||
        !isFinite(a[1]) ||
        typeof a[2] !== "string"
      )
        throw new Error("The server returned invalid subtitle data.");
      addCue(page, a);
    }
    apiFetch(api(url + (ahead ? "&ahead=1" : "")), opt)
      .then(async function (r) {
        if (!current()) {
          if (r.body && r.body.cancel) r.body.cancel().catch(function () {});
          return;
        }
        if (!r.ok) {
          var d = await r.json().catch(function () {
            return {};
          });
          var e = new Error(
            r.status === 404
              ? "The source file is missing or inaccessible."
              : d.error || "Subtitle loading failed.",
          );
          e.transient = !!d.retry || r.status === 503;
          throw e;
        }
        if (r.body && r.body.getReader && window.TextDecoder) {
          var rd = (q.reader = r.body.getReader()),
            dec = new TextDecoder(),
            tail = "";
          while (current()) {
            var part = await rd.read();
            if (!current()) return;
            if (!part.done && part.value.length) {
              lastChunk = Date.now();
              if (!firstChunk) firstChunk = lastChunk;
              bytes += part.value.byteLength;
            }
            tail += part.done
              ? dec.decode()
              : dec.decode(part.value, { stream: true });
            var lines = tail.split("\n");
            tail = lines.pop();
            lines.forEach(record);
            if (lines.length) subTick();
            if (q.finished) {
              if (!part.done) rd.cancel().catch(function () {});
              break;
            }
            if (part.done) {
              if (tail.trim()) record(tail);
              break;
            }
          }
        } else {
          var body = await r.text();
          if (!current()) return;
          body.split("\n").forEach(record);
        }
        if (!current()) return;
        if (!q.finished) {
          var err = new Error("Subtitle streaming was interrupted.");
          err.transient = true;
          throw err;
        }
        request = null;
        clearTimeout(q.timer);
        latency = Math.max(
          0.03,
          Math.min(16, 0.65 * latency + (0.35 * (Date.now() - begin)) / 1000),
        );
        if (bytes)
          windowBytes = windowBytes ? 0.7 * windowBytes + 0.3 * bytes : bytes;
        if (lastChunk - firstChunk >= 20 && bytes >= 1024) {
          var sample = (bytes * 1000) / (lastChunk - firstChunk);
          transferRate = transferRate
            ? 0.7 * transferRate + 0.3 * sample
            : sample;
        }
        if (
          !ahead &&
          Date.now() - coverageAt > 90000 &&
          !document.hidden &&
          !vid.paused &&
          vid.readyState >= 3
        ) {
          coverageAt = Date.now();
          subCheck(it, start, true);
        }
        retryAt = retries = 0;
        subTick();
      })
      .catch(fail);
  }
  function subTick() {
    clearTimeout(subTimer);
    if (dead || curSub < 0 || stale()) {
      subRelease();
      paintSubs("");
      return;
    }
    if (vid.seeking) {
      paintSubs("");
      return;
    }
    var it = items[curSub];
    if (it.state === "err") {
      subRelease();
      return;
    }
    var t = (vid.currentTime || 0) - sty.delay,
      rate = vid.playbackRate || 1;
    var start = Math.floor(Math.max(0, t) / T.window) * T.window,
      end = start + T.window;
    var page = pages.get(start),
      next = end,
      html = "";
    if (request && request.start !== start && (!page || !page.done))
      subLoadStop();
    if (request && request.start === start) request.ahead = false;
    if (page) {
      var cues = page.cues;
      if (page.unsorted) {
        cues.sort(function (a, b) {
          return a.s - b.s;
        });
        page.unsorted = false;
        page.indexed = 0;
      }
      while (page.indexed < cues.length) {
        var k = page.indexed++;
        cues[k].until = Math.max(k ? cues[k - 1].until : 0, cues[k].e);
      }
      var lo = 0,
        hi = cues.length,
        active = [];
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (cues[mid].s <= t) lo = mid + 1;
        else hi = mid;
      }
      if (lo < cues.length) next = Math.min(next, cues[lo].s);
      for (var j = lo - 1; j >= 0 && cues[j].until > t; j--) {
        if (cues[j].e > t) {
          active.push(cues[j].h);
          next = Math.min(next, cues[j].e);
        }
      }
      html = active.reverse().join("");
    }
    paintSubs(html);
    var ready = page && (page.done || html);
    if (ready) it.fresh = false;
    subState(it, ready || !it.fresh ? "live" : "load");
    if (ready || waitWindow !== start || document.hidden || vid.ended) {
      waitWindow = -1;
      subRelease();
    } else if (subHold && !c.holding()) {
      waitWindow = -1;
      subRelease();
    } else if (
      !subHold &&
      !vid.paused &&
      vid.readyState >= 2 &&
      Date.now() >= seekAfter
    ) {
      subHold = true;
      holdVideo();
      waitAgain = holdAt + 4500;
      subHoldTimer = setTimeout(
        function () {
          waitWindow = -1;
          subRelease();
        },
        Math.round(Math.max(250, Math.min(2200, 150 + latency * 1400))),
      );
    }
    if (!request && !page && seekAfter > Date.now()) {
      subTimer = setTimeout(subTick, seekAfter - Date.now() + 1);
      return;
    }
    if (!request && Date.now() >= retryAt) {
      if (!page || !page.done) subLoad(it, start, false);
      else if (
        !vid.paused &&
        !vid.ended &&
        !document.hidden &&
        vid.readyState >= 3 &&
        Date.now() >= aheadAt
      ) {
        var health = subBuffer();
        if (health >= 2) {
          var lead = Math.min(2 * T.window, Math.max(subLead(), 12 * rate)),
            target = end;
          if (health >= Math.max(4, 2 * latency))
            lead = Math.max(T.window, lead);
          while (target < end + 2 * T.window && pages.has(target))
            target += T.window;
          if (
            target < end + 2 * T.window &&
            target < vid.duration - sty.delay
          ) {
            if (target - t <= lead) subLoad(it, target, true);
            else next = Math.min(next, target - lead);
          }
        }
      }
    }
    var wake =
      !vid.paused && !vid.ended && vid.readyState >= 2 && !document.hidden
        ? Math.max(12, ((next - t) * 1000) / rate)
        : Infinity;
    if (!request && retryAt > Date.now() && (!page || !page.done))
      wake = Math.min(wake, retryAt - Date.now() + 1);
    if (isFinite(wake)) subTimer = setTimeout(subTick, wake);
    subNext = next;
    subArm();
  }
  function subFrame(now, meta) {
    subVfc = 0;
    if (dead || stale()) return;
    if (curSub >= 0 && !vid.paused && !vid.seeking) {
      var mt =
        meta && typeof meta.mediaTime === "number"
          ? meta.mediaTime
          : vid.currentTime || 0;
      if (mt - sty.delay >= subNext - 0.005) {
        subTick();
        return;
      }
    }
    subArm();
  }
  function subArm() {
    if (
      subVfc ||
      dead ||
      stale() ||
      curSub < 0 ||
      !vid.requestVideoFrameCallback
    )
      return;
    try {
      subVfc = vid.requestVideoFrameCallback(subFrame);
    } catch (e) {
      subVfc = 0;
    }
  }
  function subRelease() {
    clearTimeout(subHoldTimer);
    if (!subHold) return;
    subHold = false;
    if (c.holding && c.holding() && audReady()) c.hold(false);
  }
  function pickSub(k) {
    var it = items[k];
    if (k >= 0 && (!it || !it.ok)) return;
    if (k === curSub && (k < 0 || it.state !== "err")) return;
    waitWindow = it ? subWindow() : -1;
    subRelease();
    selection++;
    checking = false;
    coverageAt = 0;
    subLoadStop();
    pages.clear();
    retries = retryAt = aheadAt = 0;
    paintSubs("");
    if (curSub >= 0) items[curSub].state = "";
    curSub = k;
    sel.s = it ? lpSubKey(it) : "";
    saveSel();
    try {
      localStorage.setItem("leo_sublang", it ? it.lname || "" : "");
    } catch (e) {}
    if (it) {
      it.err = "";
      it.state = "";
      it.fresh = true;
      subTick();
    }
    renderSubs();
  }

  function applyAudio() {
    vid.muted = aux || auxRetrying || auxPending ? true : c.uiMuted();
    if (aux) {
      try {
        aux.volume = vid.volume;
        aux.muted = c.muted();
      } catch (e) {}
    }
  }
  function auxTarget() {
    return Math.max(0, (vid.currentTime || 0) - audOff);
  }
  var bgPlay = false,
    pictureWaiting = false;
  function auxWant() {
    if (!aux || vid.ended || vid.seeking || c.holding()) return false;
    if (document.hidden) return bgPlay && (vid.paused || !pictureWaiting);
    return !vid.paused && vid.readyState >= 3 && !pictureWaiting && !vFrozen;
  }
  function watchStall(now) {
    var vt = vid.currentTime || 0;
    if (
      vid.paused ||
      vid.seeking ||
      vid.ended ||
      c.holding() ||
      document.hidden
    ) {
      vProg = -1;
      vFrozen = false;
      vMoved = false;
    } else if (vProg < 0) {
      vProg = vt;
      vProgAt = now;
      vFrozen = false;
    } else if (Math.abs(vt - vProg) > 0.0005) {
      vProg = vt;
      vProgAt = now;
      vFrozen = false;
      vMoved = true;
    } else if (vMoved && now - vProgAt > 350) vFrozen = true;
    if (
      !aux ||
      aux.paused ||
      auxSeeking ||
      !aux.mapping ||
      c.holding() ||
      document.hidden
    ) {
      aProg = -1;
      return;
    }
    var at = aux.currentTime;
    if (at < 0.4) {
      aProg = -1;
      return;
    }
    if (aProg < 0 || Math.abs(at - aProg) > 0.0005) {
      aProg = at;
      aProgAt = now;
    } else if (now - aProgAt > 600 && !vFrozen) {
      aProg = -1;
      holdVideo(true);
    }
  }
  function auxBg() {
    if (!aux || aux.ended || auxSeeking || !aux.mapping) return;
    if (c.holding() && !subHold && audReady()) c.hold(false);
    if (!auxWant()) {
      if (!aux.paused) {
        try {
          aux.pause();
        } catch (e) {}
      }
      return;
    }
    if (aux.paused && aux.readyState >= 2) {
      var p = aux.play();
      if (p && p.catch) p.catch(function () {});
    }
  }
  function auxClockNow() {
    if (!aux || !audioUrl) return;
    clockAt = Date.now() + 2500;
    lpAudioClock(audioUrl, aux, auxAhead() / (aux.playbackRate || 1));
  }
  function bgBack() {
    var was = bgPlay;
    bgPlay = false;
    if (!aux || !was || blocked || dead || !aux.mapping || aux.ended) return;
    var t = audioOrigin + aux.currentTime + audOff;
    if (vid.paused || Math.abs(vid.currentTime - t) > 0.5) {
      try {
        if (Math.abs(vid.currentTime - t) > 0.25) vid.currentTime = t;
      } catch (e) {}
      if (vid.paused) {
        var p = vid.play();
        if (p && p.catch) p.catch(function () {});
      }
    }
  }
  c.on(document, "visibilitychange", function () {
    if (!aux) {
      bgPlay = false;
      return;
    }
    if (document.hidden) bgPlay = !vid.paused || c.holding();
    else bgBack();
    auxClockNow();
  });
  c.on(vid, "play", function () {
    if (document.hidden && aux) bgPlay = true;
  });
  function auxHard() {
    if (!aux) return;
    var target = auxTarget() - audioOrigin;
    if (
      target < 0 &&
      aux.currentTime < 0.05 &&
      Math.abs(auxTarget() - aux.requestedTime) < 0.2
    )
      return;
    if (Math.abs(target - aux.currentTime) < 0.05) return;
    if (!lpBufferedAt(aux, target)) {
      lpDbg("auxHard restart target=" + target.toFixed(2));
      startAux(audCur, true);
      return;
    }
    clearTimeout(auxRel);
    try {
      aux.pause();
    } catch (e) {}
    auxSeeking = true;
    auxSeekAt = lastHard = Date.now();
    nudging = 0;
    auxDrift = null;
    try {
      aux.currentTime = target;
    } catch (e) {
      startAux(audCur, true);
    }
  }
  function auxRelease() {
    clearTimeout(auxRel);
    if (!aux || !aux.mapping || auxSeeking || aux.readyState < 2) return;
    if (!auxWant()) {
      if (!aux.paused) {
        try {
          aux.pause();
        } catch (e) {}
      }
      return;
    }
    var r = vid.playbackRate || 1,
      d = audioOrigin + aux.currentTime - auxTarget();
    if (d > 0.03) {
      auxRel = setTimeout(
        auxRelease,
        Math.min(3000, Math.max(10, ((d - 0.02) / r) * 1000)),
      );
      return;
    }
    if (d < -0.4 && Date.now() - lastHard > 1500) {
      auxHard();
      return;
    }
    if (aux.paused) {
      if (aux.playbackRate !== r) aux.playbackRate = r;
      var au = aux,
        p = au.play();
      if (p && p.catch)
        p.catch(function (e) {
          if (aux === au && auxWant() && e.name !== "AbortError")
            auxFail(
              au,
              audCur,
              e.name === "NotAllowedError"
                ? "The browser blocked audio playback. Tap Retry to play."
                : "The browser could not start audio playback.",
              true,
            );
        });
    }
  }
  function auxSync() {
    if (!aux || auxSeeking || aux.paused || aux.readyState < 1) return;
    var now = Date.now();
    if (aux.readyState < 3) {
      if (!auxStall) auxStall = now;
      if (now - auxStall > 600) holdVideo(true);
      return;
    } else auxStall = 0;
    if (!auxGoodAt) auxGoodAt = now;
    else if (now - auxGoodAt > 20000) {
      auxTries = 0;
      auxSoft = 0;
    }
    var r = vid.playbackRate || 1,
      d = audioOrigin + aux.currentTime - auxTarget(),
      ad = Math.abs(d);
    auxDrift = auxDrift === null ? d : auxDrift * 0.6 + d * 0.4;
    var sd = auxDrift,
      sa = Math.abs(sd);
    if (
      (sa > 0.35 && now - lastHard > 2500) ||
      (ad > 0.7 && now - lastHard > 1500)
    ) {
      auxStall = 0;
      auxDrift = null;
      auxHard();
      return;
    }
    var multi = T.audio[audCur] && T.audio[audCur].channels > 2;
    if (!nudging && sa > (multi ? 0.06 : 0.04)) nudging = 1;
    else if (nudging && sa < 0.015) nudging = 0;
    var step = !nudging
      ? 0
      : sa > 0.25
        ? 0.04
        : sa > 0.12
          ? 0.025
          : sa > 0.06
            ? 0.015
            : 0.008;
    var want = Math.round(r * (1 - (sd > 0 ? step : -step)) * 1000) / 1000;
    var keep = r !== 1;
    try {
      if (aux.preservesPitch !== keep) {
        aux.preservesPitch = keep;
        aux.mozPreservesPitch = keep;
        aux.webkitPreservesPitch = keep;
      }
    } catch (e) {}
    if (aux.playbackRate !== want && (want === r || now - auxRateAt > 1000)) {
      aux.playbackRate = want;
      auxRateAt = now;
    }
  }
  var auxRateAt = 0;
  function auxAhead() {
    var b = aux.buffered,
      t = aux.currentTime,
      i;
    for (i = 0; i < b.length; i++)
      if (b.start(i) <= t + 0.3 && b.end(i) >= t) return b.end(i) - t;
    return 0;
  }
  var holdNeed = 1.5,
    holdLast = 0;
  function audNeed() {
    return holdNeed;
  }
  function audReady() {
    if (!aux || aux.ended) return true;
    if (!aux.mapping) return false;
    var left = isFinite(vid.duration) ? vid.duration - vid.currentTime : 9,
      ahead = auxAhead();
    return (
      aux.readyState >= 3 &&
      (ahead >= Math.min(holdNeed, Math.max(0.2, left)) ||
        (Date.now() - holdAt > 5000 && aux.networkState === 1 && ahead > 0.5))
    );
  }
  function holdVideo(stall) {
    if (c.holding()) return;
    var nowH = Date.now();
    if (stall) {
      holdNeed = nowH - holdLast < 60000 ? Math.min(8, holdNeed + 1.5) : 1.5;
      holdLast = nowH;
    }
    holdAt = nowH;
    lpDbg(
      "hold(" +
        (stall ? "stall" : "start") +
        ") need=" +
        holdNeed +
        " v=" +
        (vid.currentTime || 0).toFixed(2),
    );
    c.hold(true);
    if (aux && !aux.paused) aux.pause();
  }
  function auxTick() {
    if (!aux) return;
    if (audioUrl && Date.now() >= clockAt) {
      clockAt = Date.now() + 3500;
      lpAudioClock(audioUrl, aux, auxAhead() / (aux.playbackRate || 1));
    }
    if (document.hidden) {
      auxBg();
      return;
    }
    if (aux.ended) {
      if (c.holding() && !subHold) c.hold(false);
      return;
    }
    if (auxSeeking) {
      if (Date.now() - auxSeekAt > 8000) {
        auxSeeking = false;
        auxRelease();
      }
      return;
    }
    watchStall(Date.now());
    if (c.holding()) {
      var left = isFinite(vid.duration) ? vid.duration - vid.currentTime : 9;
      if (Date.now() - holdAt > 20000) {
        auxFail(aux, audCur, "Audio could not synchronize with the video.");
        return;
      }
      if (audReady() && !subHold) c.hold(false);
      else if (Date.now() - holdAt > 8000 && Date.now() - lastHard > 8000)
        auxHard();
      return;
    }
    if (auxWant() && !auxSeeking) {
      var pr = aux.paused ? -1 : aux.currentTime;
      if (aux._pr !== pr || !aux._prAt) {
        aux._pr = pr;
        aux._prAt = Date.now();
      } else if (Date.now() - aux._prAt > 4500) {
        aux._prAt = 0;
        auxFail(
          aux,
          audCur,
          aux.paused
            ? "The audio did not start."
            : "The audio stopped playing.",
        );
        return;
      }
    } else if (aux) aux._prAt = 0;
    if (auxWant()) {
      if (aux.paused) {
        auxRelease();
        if (aux.paused && !auxSeeking && aux.readyState < 2) {
          if (!auxStall) auxStall = Date.now();
          if (Date.now() - auxStall > 300) holdVideo(true);
        } else if (aux.readyState >= 2) auxStall = 0;
      } else auxSync();
    } else if (!aux.paused) {
      try {
        aux.pause();
      } catch (e) {}
    }
  }
  function stopAux(keepHold) {
    clearInterval(auxT);
    auxT = 0;
    clearTimeout(auxRel);
    clearTimeout(auxBootT);
    lpAudioControl(audioUrl, "stop");
    audioUrl = "";
    clockAt = 0;
    auxTok++;
    auxSeeking = false;
    auxRetrying = false;
    auxStall = 0;
    nudging = 0;
    auxDrift = null;
    audBuf = -1;
    vFrozen = false;
    vProg = -1;
    aProg = -1;
    auxGoodAt = 0;
    if (!keepHold && !subHold && !blocked && !dead && c.holding && c.holding())
      c.hold(false);
    if (aux) {
      var old = aux;
      aux = null;
      try {
        old.pause();
        old.removeAttribute("src");
        old.load();
      } catch (e) {}
    }
    applyAudio();
  }
  function audInfo(n) {
    for (var i = 0; i < T.audio.length; i++)
      if (T.audio[i].n === n) return lpTrackName(T.audio[i], i, "Track");
    return "Audio track";
  }
  function auxFail(au, n, msg, permanent) {
    if (aux !== au) return;
    lpDbg(
      "auxFail n=" +
        n +
        " permanent=" +
        !!permanent +
        " tries=" +
        auxTries +
        " soft=" +
        auxSoft +
        " msg=" +
        msg,
    );
    if (!permanent && auxTries < 2) {
      auxTries++;
      stopAux(true);
      auxRetrying = true;
      applyAudio();
      if (!vid.paused) holdVideo();
      var rt = auxTok;
      renderAud();
      setTimeout(function () {
        if (!dead && rt === auxTok) startAux(n, true);
      }, 700 * auxTries);
      return;
    }
    stopAux();
    auxTries = 0;
    var track = T.audio[n];
    audErr = msg || "The audio stream was interrupted.";
    audErrN = n;
    if (track.available.length > 1) {
      track.available.shift();
      startAux(n, true);
      return;
    }
    if (!permanent && auxSoft < 3) {
      auxSoft++;
      var rt2 = auxTok;
      if (!vid.paused && auxSoft === 1) holdVideo();
      renderAud();
      setTimeout(function () {
        if (!dead && !blocked && rt2 === auxTok && !aux) startAux(n, true);
      }, 1000 * auxSoft);
      return;
    }
    failedAudio.add(n, permanent ? 0 : 30000);
    audCur = -1;
    var next = preferredAudio();
    if (!next && !permanent) {
      notifyError("audio", audInfo(n), audErr);
      setTimeout(function () {
        if (dead || blocked || aux || audCur >= 0) return;
        auxSoft = 0;
        var nx = preferredAudio();
        if (nx) {
          audErr = "";
          if (isNative(nx.n)) nativeAudio(nx.n);
          else startAux(nx.n, true);
        }
      }, 30000);
      renderAud();
      return;
    }
    if (!next) {
      c.audioFailure(audErr, audInfo(n) + " · " + lpCodec(track.codec));
      return;
    }
    notifyError("audio", audInfo(n), audErr);
    if (isNative(next.n)) nativeAudio(next.n);
    else startAux(next.n, true);
  }
  function startAux(n, quiet) {
    if (blocked) return;
    if (n === auxReadyN) quiet = true;
    stopAux(true);
    var au = primed || new Audio(),
      ready = false;
    audioOrigin = Math.min(T.duration || Infinity, auxTarget());
    au.requestedTime = audioOrigin;
    au.mapping = T.audio[n].available[0].indexOf("copy-") !== 0;
    var stream = (audioUrl = lpAudioStream(
      path,
      n,
      T.version,
      T.audio[n].available[0],
      audioOrigin,
    ));
    lastHard = Date.now();
    primed = null;
    try {
      au.pause();
    } catch (e) {}
    au.preload = "auto";
    try {
      au.preservesPitch = true;
      au.mozPreservesPitch = true;
      au.webkitPreservesPitch = true;
    } catch (e) {}
    sel.a = n;
    saveSel();
    aux = au;
    audCur = n;
    audErr = "";
    audBuf = quiet ? -1 : n;
    lpDbg(
      "startAux n=" +
        n +
        " mode=" +
        T.audio[n].available[0] +
        " quiet=" +
        !!quiet +
        " origin=" +
        audioOrigin.toFixed(2),
    );
    if (!vid.paused) holdVideo();
    function audioCanPlay() {
      if (aux !== au || auxSeeking) return;
      markReady();
      if (c.holding() && !subHold && !vid.seeking && audReady()) c.hold(false);
      auxRelease();
    }
    function markReady() {
      if (ready) return;
      ready = true;
      auxReadyN = n;
      lpDbg("audio ready n=" + n);
      clearTimeout(auxBootT);
      audBuf = -1;
      renderAud();
    }
    if (!au.mapping)
      au.addEventListener("loadedmetadata", function () {
        if (aux !== au) return;
        lpAudioOrigin(stream, function (origin) {
          if (aux === au) audioOrigin = origin;
        })
          .then(function () {
            if (aux === au) {
              au.mapping = true;
              auxRelease();
            }
          })
          .catch(function () {
            if (aux === au)
              auxFail(au, n, "Audio timing information was unavailable.");
          });
      });
    au.addEventListener("ended", function () {
      if (
        aux !== au ||
        vid.ended ||
        (T.duration && auxTarget() >= T.duration - 0.3)
      )
        return;
      apiFetch(api(stream + "&failure=1"), { cache: "no-store" })
        .then(function (r) {
          return r.json();
        })
        .then(function (d) {
          if (d.error) auxFail(au, n, d.error, !d.retry);
        })
        .catch(function () {});
    });
    au.addEventListener("seeked", function () {
      if (aux !== au || !auxSeeking) return;
      auxSeeking = false;
      audioCanPlay();
    });
    au.addEventListener("canplay", audioCanPlay);
    au.addEventListener("timeupdate", function () {
      if (aux === au && Date.now() >= clockAt) auxClockNow();
    });
    ["play", "pause", "seeking"].forEach(function (ev) {
      au.addEventListener(ev, function () {
        if (aux === au) auxClockNow();
      });
    });
    au.addEventListener("error", function () {
      if (aux !== au || !au.error || au.error.code === 1) return;
      var code = au.error.code,
        msg =
          code === 2
            ? "Audio streaming was interrupted."
            : code === 3
              ? "The browser could not decode this audio."
              : "The browser could not play the audio stream.";
      apiFetch(api(stream + "&failure=1"), { cache: "no-store" })
        .then(function (r) {
          if (r.status === 404)
            return { error: "The source file is missing or inaccessible." };
          return r.json();
        })
        .then(function (d) {
          auxFail(au, n, d.error || msg, d.error ? !d.retry : code >= 3);
        })
        .catch(function () {
          auxFail(au, n, "Connection to the server was lost.");
        });
    });
    au.src = api(stream + fvq(path));
    applyAudio();
    clearInterval(auxT);
    auxT = setInterval(auxTick, 80);
    clearTimeout(auxBootT);
    auxBootT = setTimeout(function () {
      if (aux === au && !ready) auxFail(au, n, "Took too long to start");
    }, 20000);
    renderAud();
    try {
      au.load();
    } catch (e) {}
  }
  function pickAud(n) {
    var a = T.audio[n];
    if (!a || !playable(a) || (n === audCur && (aux || isNative(n)))) return;
    try {
      if (a.lang) localStorage.setItem("leo_audlang", a.lang);
    } catch (e) {}
    if (isNative(n)) {
      nativeAudio(n);
      return;
    }
    if (!primed) {
      try {
        primed = new Audio();
        primed.src = LP_SILENT;
        var pp = primed.play();
        if (pp && pp.catch) pp.catch(function () {});
      } catch (e) {
        primed = null;
      }
    }
    audErr = "";
    auxTries = 0;
    if (n !== audCur) auxReadyN = -1;
    startAux(n);
  }

  c.on(window, "pagehide", function () {
    if (aux) stopAux(true);
  });
  c.on(window, "pageshow", function (e) {
    if (
      e.persisted &&
      !dead &&
      !blocked &&
      !aux &&
      T.audio[audCur] &&
      !isNative(audCur)
    )
      startAux(audCur, true);
  });

  function shakeRow(b) {
    var w = b.parentNode;
    if (!w || !w.classList) return;
    clearTimeout(w._noT);
    w.classList.remove("lp-no");
    void w.offsetWidth;
    w.classList.add("lp-no");
    w._noT = setTimeout(function () {
      w.classList.remove("lp-no");
    }, 520);
    try {
      if (navigator.vibrate) navigator.vibrate(35);
    } catch (e) {}
  }
  function itemHtml(attr, on, title, sub, right, disabled, prog, chip) {
    return (
      '<button class="lp-it' +
      (on ? " on" : "") +
      '"' +
      attr +
      (disabled ? " disabled" : "") +
      '><span class="lp-it-d"></span>' +
      '<span class="lp-it-t">' +
      esc(title) +
      (sub ? "<small>" + esc(sub) + "</small>" : "") +
      (chip
        ? '<span class="lp-chip ' + chip[0] + '">' + esc(chip[1]) + "</span>"
        : "") +
      "</span>" +
      (right ? '<span class="lp-it-r">' + right + "</span>" : "") +
      "</button>" +
      (prog || "")
    );
  }
  function stHtml(k, main, hint) {
    var h =
      '<span class="lp-chip ' +
      (k === "pill" ? "warn" : k) +
      '">' +
      esc(main) +
      "</span>";
    return h + (hint ? '<span class="lp-hint">' + esc(hint) + "</span>" : "");
  }
  function updRow(w, r) {
    var btn = w.firstElementChild,
      nm = btn.querySelector(".lp-nm"),
      meta = btn.querySelector(".lp-meta"),
      st = btn.querySelector(".lp-st"),
      rt = btn.querySelector(".lp-it-r");
    btn.classList.toggle("on", !!r.on);
    if (r.disabled) btn.setAttribute("aria-disabled", "true");
    else btn.removeAttribute("aria-disabled");
    if (nm.textContent !== r.title) nm.textContent = r.title;
    if ((meta.textContent || "") !== (r.sub || ""))
      meta.textContent = r.sub || "";
    if (st._v !== r.st) {
      var first = st._v === undefined;
      st._v = r.st;
      st.innerHTML = r.st;
      if (!first) {
        st.classList.remove("swap");
        void st.offsetWidth;
        st.classList.add("swap");
      }
    }
    if (rt._v !== (r.right || "")) {
      rt._v = r.right || "";
      rt.innerHTML = rt._v;
      rt.style.display = rt._v ? "" : "none";
    }
  }
  function syncList(el, rows) {
    var have = {};
    Array.prototype.slice.call(el.children).forEach(function (k) {
      var key = k.getAttribute("data-k");
      if (key) have[key] = k;
      else k.remove();
    });
    rows.forEach(function (r, idx) {
      var w = have[r.key];
      if (!w) {
        w = document.createElement("div");
        w.className = "lp-itw";
        w.setAttribute("data-k", r.key);
        w.innerHTML =
          '<button class="lp-it"' +
          r.attr +
          '><span class="lp-it-d"></span><span class="lp-it-t"><span class="lp-nm"></span><small class="lp-meta"></small><span class="lp-st"></span></span><span class="lp-it-r" style="display:none"></span></button>';
      }
      delete have[r.key];
      updRow(w, r);
      if (el.children[idx] !== w) el.insertBefore(w, el.children[idx] || null);
    });
    Object.keys(have).forEach(function (k) {
      have[k].remove();
    });
  }
  function renderSubs() {
    var el = pan.querySelector('[data-l="subs"]');
    if (!el) return;
    var rows = [
        {
          key: "s-1",
          attr: ' data-sub="-1"',
          on: curSub < 0 || items[curSub].state === "err",
          title: "Off",
          sub: "",
          st: "",
        },
      ],
      i,
      it,
      st;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      var right = "";
      if (!it.ok)
        st = stHtml("bad", "Not supported", "Image-based, can't be shown");
      else if (it.state === "load") {
        st = stHtml("warn", "Starting subtitles.");
        right = '<span class="lp-mini"></span>';
      } else if (it.state === "err") st = stHtml("bad", it.err, "tap to retry");
      else if (curSub === i) st = stHtml("ok", "Live · On");
      else st = stHtml("mut", "Live stream", "tap to use");
      rows.push({
        key: "s" + i,
        attr: ' data-sub="' + i + '"',
        on: curSub === i && it.state !== "err",
        disabled: !it.ok,
        title: it.title,
        sub: it.sub || "",
        st: st,
        right: right,
      });
    }
    syncList(el, rows);
  }
  function renderAud() {
    var el = pan.querySelector('[data-l="aud"]');
    if (!el) return;
    var rows = [],
      i,
      a,
      st,
      right,
      meta;
    for (i = 0; i < T.audio.length; i++) {
      a = T.audio[i];
      right = "";
      meta = [
        lpCodec(a.codec) +
          (a.profile && a.codec === "aac" ? " " + a.profile : ""),
        a.layout,
        a.rate ? Math.round(a.rate / 100) / 10 + " kHz" : "",
        a.default ? "default" : "",
      ]
        .filter(function (x) {
          return x;
        })
        .join(" · ");
      if (!playable(a))
        st = stHtml(
          "bad",
          "Not supported",
          a.supported === false
            ? a.short || "Format not supported"
            : a.lossless
              ? a.default
                ? "Browser can't play lossless"
                : "Lossless can't be streamed"
              : "Can't be streamed",
        );
      else if (audBuf === a.n) {
        st = stHtml("warn", "Starting audio…");
        right = '<span class="lp-mini"></span>';
      } else if (audErr && audErrN === a.n)
        st = stHtml("bad", audErr, "tap to retry");
      else if (isNative(a.n))
        st =
          audCur === a.n
            ? stHtml("ok", "Built in · On") + lpOutBadge(a, "")
            : stHtml("ok", "Built in", "tap to use");
      else if (audCur === a.n && aux)
        st = stHtml("ok", "Live · On") + lpOutBadge(a, a.available[0]);
      else st = stHtml("mut", "Live stream", "tap to use");
      rows.push({
        key: "a" + a.n,
        attr: ' data-aud="' + a.n + '"',
        disabled: !playable(a),
        on: audCur === a.n,
        title: lpTrackName(a, i, "Track"),
        sub: meta,
        st: st,
        right: right,
        prog: "",
        progId: "a" + a.n,
        pct: 0,
        eta: "",
        finish: false,
      });
    }
    syncList(el, rows);
    var old = el.querySelector(".lp-note");
    if (old) old.remove();
    if (audErr && audErrN < 0) {
      var pn = document.createElement("p");
      pn.className = "lp-note bad";
      pn.textContent = audErr;
      el.appendChild(pn);
    }
    var fld = pan.querySelector(".lp-async");
    if (fld) fld.style.display = aux ? "" : "none";
  }
  function head(title, ico) {
    return (
      '<div class="lp-pan-h"><span><i class="' +
      ico +
      '"></i> ' +
      title +
      '</span><button class="lp-b" data-p="close" title="Close"><i class="bi bi-x-lg"></i></button></div>'
    );
  }
  function chips(k, opts) {
    var h = '<div class="lp-ch">';
    for (var i = 0; i < opts.length; i++)
      h +=
        '<button data-k="' +
        k +
        '" data-val="' +
        opts[i][0] +
        '">' +
        opts[i][1] +
        "</button>";
    return h + "</div>";
  }
  function fld(label, k, inner, extra) {
    return (
      '<div class="lp-fld"' +
      (extra || "") +
      "><label>" +
      label +
      (k ? ' <b data-v="' + k + '"></b>' : "") +
      "</label>" +
      inner +
      "</div>"
    );
  }
  function swatches(k, list) {
    var h = '<div class="lp-sw">';
    for (var i = 0; i < list.length; i++)
      h +=
        '<button data-k="' +
        k +
        '" data-val="' +
        list[i] +
        '" style="background:' +
        list[i] +
        '" aria-label="Colour ' +
        (i + 1) +
        '"></button>';
    return h + "</div>";
  }
  function build() {
    var h;
    if (mode === "subs") {
      var sw = swatches("color", LP_SUB_COLORS),
        sb = swatches("bgc", LP_BG_COLORS);
      h =
        head("Subtitles", icS) +
        '<div class="lp-pan-b"><div class="lp-sec-t">Track</div><div class="lp-list" data-l="subs"></div>' +
        '<div class="lp-sec-t">Look</div>' +
        '<div class="lp-prev"><div class="lp-subs lp-sub-pv" data-pv><div class="lp-sl"><span dir="auto">Sample subtitle text</span></div></div></div>' +
        fld(
          "Text size",
          "size",
          '<input class="lp-rng" type="range" min="50" max="250" step="10" data-k="size" aria-label="Text size">',
        ) +
        fld("Text colour", "", sw) +
        fld(
          "Background",
          "",
          chips("bg", [
            ["none", "None"],
            ["dim", "Dim"],
            ["solid", "Solid"],
          ]),
        ) +
        fld("Background colour", "", sb) +
        fld(
          "Text edge",
          "",
          chips("edge", [
            ["none", "None"],
            ["outline", "Outline"],
            ["shadow", "Shadow"],
          ]),
        ) +
        fld(
          "Font",
          "",
          chips("font", [
            ["syne", "Syne"],
            ["mono", "DM Mono"],
            ["sys", "System"],
          ]),
        ) +
        fld(
          "Height from bottom",
          "pos",
          '<input class="lp-rng" type="range" min="0" max="40" step="1" data-k="pos" aria-label="Position">',
        ) +
        fld(
          "Timing",
          "delay",
          '<div class="lp-ch"><button data-nudge="-0.5" data-t="sub">−0.5</button><button data-nudge="-0.1" data-t="sub">−0.1</button><button data-nudge="0" data-t="sub">Reset</button><button data-nudge="0.1" data-t="sub">+0.1</button><button data-nudge="0.5" data-t="sub">+0.5</button></div>',
        ) +
        '<button class="lp-reset" data-reset="1"><i class="bi bi-arrow-counterclockwise"></i> Reset look</button></div>';
    } else if (mode === "fit") {
      h =
        head("Aspect ratio", icF) +
        '<div class="lp-pan-b"><div class="lp-sec-t">Aspect ratio</div><div class="lp-list" data-l="fit"></div></div>';
    } else if (mode === "chap") {
      h =
        head("Chapters", "bi bi-collection-play") +
        '<div class="lp-pan-b"></div>';
    } else {
      h =
        head("Audio", icA) +
        '<div class="lp-pan-b"><div class="lp-sec-t">Track</div><div class="lp-list" data-l="aud"></div>' +
        fld(
          "Audio sync",
          "aoff",
          '<div class="lp-ch"><button data-nudge="-0.1" data-t="aud">−0.1</button><button data-nudge="0" data-t="aud">Reset</button><button data-nudge="0.1" data-t="aud">+0.1</button></div>',
          ' class="lp-fld lp-async"',
        ) +
        '<p class="lp-note">The video stays in its original quality. Other audio tracks are streamed live from the PC. Nothing is saved, so they start right away.</p><button class="btn" data-dbg="1" style="margin-top:10px"><i class="bi bi-clipboard"></i> Copy diagnostics</button></div>';
    }
    pan.innerHTML = h;
    if (mode === "chap") {
      c.chapters(pan.querySelector(".lp-pan-b"), self.fresh);
      self.fresh = false;
    } else if (mode === "subs") renderSubs();
    else if (mode === "fit") renderFit();
    else renderAud();
    syncControls();
    styleApply();
  }
  function openPanel(which) {
    mode = which;
    self.open = true;
    self.fresh = true;
    pan.classList.toggle("chap", which === "chap");
    build();
    pan.classList.add("open");
    root.classList.add("pan");
    fitApply(true);
    c.poke();
  }
  function closePanel() {
    if (!self.open) return;
    self.open = false;
    pan.classList.remove("open");
    root.classList.remove("pan");
    fitApply(true);
    c.poke();
  }
  self.close = closePanel;
  self.toggle = function (which) {
    if (which === "fit") {
      self.cycleFit();
      return;
    }
    var b = which === "subs" ? btnS : btnA;

    if (which !== "chap" && b.classList.contains("lp-trk-off")) return;
    if (self.open && mode === which) closePanel();
    else openPanel(which);
  };
  self.applyAudio = applyAudio;
  self.block = function () {
    blocked = true;
    auxPending = false;
    stopAux();
  };
  self.userPaused = function () {
    bgPlay = false;
    if (aux && document.hidden && !aux.paused) {
      try {
        aux.pause();
      } catch (e) {}
    }
  };
  self.auxOn = function () {
    return !!aux;
  };
  self.audioPct = function () {
    if (!aux) return 0;
    var left = isFinite(vid.duration) ? vid.duration - vid.currentTime : 9;
    return Math.min(
      99,
      Math.round((auxAhead() / Math.min(audNeed(), Math.max(0.2, left))) * 100),
    );
  };
  self.cycleFit = function () {
    if (!fsOn()) return;
    var i = 0;
    while (i < LP_FITS.length && LP_FITS[i][0] !== fitMode) i++;
    var nx = LP_FITS[(i + 1) % LP_FITS.length];
    pickFit(nx[0]);
    if (c.flash) c.flash(icF.replace(/^bi\s+/, ""), nx[1]);
  };
  self.isDead = function () {
    return dead;
  };
  var dbgT = setInterval(function () {
    if (dead || (vid.paused && !aux)) return;
    var d =
      aux && aux.mapping
        ? (audioOrigin + aux.currentTime - auxTarget()).toFixed(3)
        : "-";
    lpDbg(
      "S v=" +
        (vid.currentTime || 0).toFixed(2) +
        " vr=" +
        vid.playbackRate +
        " vs=" +
        vid.readyState +
        (vid.paused ? " vP" : "") +
        (aux
          ? " a=" +
            aux.currentTime.toFixed(2) +
            " ar=" +
            aux.playbackRate.toFixed(3) +
            " as=" +
            aux.readyState +
            (aux.paused ? " aP" : "") +
            " ahead=" +
            auxAhead().toFixed(1) +
            " drift=" +
            d
          : " noaux") +
        (c.holding() ? " HOLD" : ""),
    );
  }, 1000);
  self.destroy = function () {
    clearInterval(dbgT);
    dead = true;
    subHold = false;
    clearTimeout(subHoldTimer);
    if (subVfc && vid.cancelVideoFrameCallback) {
      try {
        vid.cancelVideoFrameCallback(subVfc);
      } catch (e) {}
      subVfc = 0;
    }
    subLoadStop();
    pages.clear();
    if (ro2) {
      try {
        ro2.disconnect();
      } catch (e) {}
      ro2 = null;
    }
    clearTimeout(popT);
    stopAux();
  };

  function fsSync() {
    var on = fsOn();
    root.classList.toggle("fs", on);
    if (on) askTracks();
    if (!on) closePanel();
    if (c.fit) c.fit();
    fitApply(false);
  }
  c.on(document, "fullscreenchange", fsSync);
  c.on(document, "webkitfullscreenchange", fsSync);
  c.on(window, "resize", function () {
    fitApply(false);
  });
  c.on(window, "orientationchange", function () {
    fitApply(false);
  });
  var roT = 0,
    ro2 = null;
  if (window.ResizeObserver) {
    var roW = 0,
      roH = 0;
    ro2 = new ResizeObserver(function () {
      if (roT) return;
      roT = requestAnimationFrame(function () {
        roT = 0;
        if (dead) return;
        var w = root.clientWidth,
          h = root.clientHeight;
        if (w !== roW || h !== roH) {
          roW = w;
          roH = h;
          fitApply(false);
        } else styleApply();
      });
    });
    ro2.observe(root);
  }
  c.on(vid, "loadedmetadata", function () {
    fitApply(false);
  });
  c.on(pan, "click", function (e) {
    e.__lpPan = true;
    var b = e.target.closest ? e.target.closest("button") : null;
    if (!b || b.disabled) return;
    if (b.getAttribute("aria-disabled") === "true") {
      shakeRow(b);
      return;
    }
    if (b.getAttribute("data-p") === "close") closePanel();
    else if (b.hasAttribute("data-sub"))
      pickSub(parseInt(b.getAttribute("data-sub"), 10));
    else if (b.hasAttribute("data-aud"))
      pickAud(parseInt(b.getAttribute("data-aud"), 10));
    else if (b.hasAttribute("data-fit")) pickFit(b.getAttribute("data-fit"));
    else if (b.hasAttribute("data-k"))
      setStyle(b.getAttribute("data-k"), b.getAttribute("data-val"));
    else if (b.hasAttribute("data-nudge")) {
      var d = parseFloat(b.getAttribute("data-nudge")),
        isA = b.getAttribute("data-t") === "aud";
      if (isA) {
        audOff =
          d === 0
            ? 0
            : Math.max(-5, Math.min(5, Math.round((audOff + d) * 10) / 10));
        sel.o = audOff;
        saveSel();
        auxHard();
      } else {
        sty.delay =
          d === 0
            ? 0
            : Math.max(
                -30,
                Math.min(30, Math.round((sty.delay + d) * 10) / 10),
              );
        subTick();
      }
      syncControls();
    } else if (b.hasAttribute("data-reset")) {
      var keep = sty.delay;
      for (var k in LP_SUB_DEF) sty[k] = LP_SUB_DEF[k];
      sty.delay = keep;
      lpSubSave(sty);
      styleApply();
      syncControls();
    }
    try {
      root.focus({ preventScroll: true });
    } catch (x) {}
  });
  c.on(pan, "click", function (e) {
    var b =
      e.target && e.target.closest ? e.target.closest("[data-dbg]") : null;
    if (!b) return;
    var txt = lpDbgText();
    lpCopy(txt).then(function (ok) {
      toast(
        ok ? "Diagnostics copied" : "Couldn't copy diagnostics",
        ok ? "ok" : "er",
      );
      if (ok) return;
      var host =
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.body;
      var box = document.createElement("div");
      box.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.85);display:flex;flex-direction:column;gap:10px;padding:16px";
      var ta = document.createElement("textarea");
      ta.readOnly = true;
      ta.value = txt;
      ta.style.cssText =
        "flex:1;width:100%;font:12px monospace;color:#eee;background:#111;border:1px solid #444;border-radius:8px;padding:8px";
      var cl = document.createElement("button");
      cl.className = "btn pri";
      cl.textContent = "Close";
      cl.onclick = function () {
        box.remove();
      };
      box.appendChild(ta);
      box.appendChild(cl);
      host.appendChild(box);
      try {
        ta.focus();
        ta.select();
      } catch (x) {}
    });
  });
  c.on(pan, "input", function (e) {
    var t = e.target;
    if (t && t.type === "range" && t.getAttribute("data-k"))
      setStyle(t.getAttribute("data-k"), t.value);
  });
  [
    "timeupdate",
    "playing",
    "pause",
    "waiting",
    "ratechange",
    "seeked",
    "ended",
  ].forEach(function (ev) {
    c.on(vid, ev, subTick);
  });
  c.on(document, "visibilitychange", subTick);
  c.on(vid, "seeked", function () {
    if (curSub < 0) return;
    var start =
      Math.floor(Math.max(0, vid.currentTime - sty.delay) / T.window) *
      T.window;
    if (pages.get(start) && pages.get(start).done)
      subCheck(items[curSub], start, false);
  });
  c.on(vid, "seeking", function () {
    var start =
      Math.floor(Math.max(0, vid.currentTime - sty.delay) / T.window) *
      T.window;
    var currentPage = pages.get(start);
    if (
      request &&
      request.start !== start &&
      !(
        request.ahead &&
        request.start === start + T.window &&
        currentPage &&
        currentPage.done
      )
    )
      subLoadStop();
    else clearTimeout(subTimer);
    var now = Date.now();
    seekAfter = now - lastSeek < 180 ? now + 100 : 0;
    lastSeek = now;
    waitWindow = subHold || now >= waitAgain ? start : -1;
    retryAt = retries = aheadAt = 0;
    paintSubs("");
  });
  c.on(window, "pagehide", subLoadStop);
  c.on(vid, "waiting", function () {
    pictureWaiting = true;
    if (aux && (!document.hidden || !vid.paused) && !aux.paused) aux.pause();
  });
  c.on(vid, "playing", function () {
    pictureWaiting = false;
    if (aux) auxTick();
  });
  c.on(vid, "ratechange", function () {
    if (!aux) return;
    nudging = 0;
    auxDrift = null;
    auxRateAt = Date.now();
    if (aux.playbackRate !== vid.playbackRate)
      aux.playbackRate = vid.playbackRate;
    auxClockNow();
  });
  var evs = ["play", "pause", "ended"],
    i;
  for (i = 0; i < evs.length; i++)
    c.on(vid, evs[i], function () {
      if (aux) auxTick();
    });
  c.on(vid, "seeking", function () {
    if (aux) {
      clearTimeout(auxRel);
      try {
        aux.pause();
      } catch (e) {}
    }
  });
  c.on(vid, "seeked", function () {
    if (aux) {
      if (!vid.paused) holdVideo();
      auxHard();
    }
  });

  function buildItems() {
    var n = 0;
    items = [];
    for (n = 0; n < T.ext.length; n++) {
      var e = T.ext[n],
        lf = lpLangFind(e.label);
      items.push({
        kind: "ext",
        file: e.file,
        ok: true,
        forced: /forced/i.test(e.label),
        lname: lf.name,
        title: lf.name || e.label || "Subtitle file",
        sub:
          (lf.rest ? lf.rest + " · " : "") +
          String(e.fmt).toUpperCase() +
          " file",
        state: "",
        err: "",
        version: e.version,
      });
    }
    for (n = 0; n < T.subs.length; n++) {
      var s = T.subs[n];
      items.push({
        kind: "emb",
        n: s.n,
        ok: !!s.text,
        forced: !!s.forced,
        lname: lpLangFind(s.lang).name,
        title: lpTrackName(s, n, "Subtitle"),
        sub: [
          lpCodec(s.codec),
          s.default ? "default" : "",
          s.forced ? "forced" : "",
        ]
          .filter(function (x) {
            return x;
          })
          .join(" · "),
        state: "",
        err: "",
      });
    }
  }
  function restore() {
    var a = T.audio[sel.a];
    if (!a || !playable(a)) a = preferredAudio();
    if (a) {
      if (isNative(a.n)) nativeAudio(a.n);
      else startAux(a.n);
    } else if (T.ffmpeg && T.audio.length) {
      c.audioFailure(
        T.audio.length === 1 && T.audio[0].supported === false && T.audio[0].why
          ? T.audio[0].why
          : T.audio.every(function (t) {
                return t.lossless;
              })
            ? "This movie only has lossless audio, and Leo plays that only when the browser supports it natively."
            : "None of this movie's audio tracks are supported by Leo or this browser.",
        T.audio
          .map(function (t, i) {
            return (
              "Audio track " +
              (i + 1) +
              " \u2013 " +
              (t.label || lpCodec(t.codec))
            );
          })
          .join("\n"),
        true,
      );
      return;
    }
    for (var i = 0; i < items.length; i++) {
      if (items[i].ok && lpSubKey(items[i]) === sel.s) {
        pickSub(i);
        break;
      }
    }
  }
  function ready() {
    buildItems();
    T.audio.forEach(function (a) {
      a.available = lpAudioModes(a, vid);
    });
    audCur = -1;
    btnS.classList.toggle("lp-trk-off", !items.length);
    btnA.classList.toggle(
      "lp-trk-off",
      !(T.ffmpeg && T.audio.length && (T.audio.length > 1 || !isNative(0))),
    );
    if (c.fit) c.fit();
    restore();
    auxPending = false;
    applyAudio();
  }
  var tracksDone = false,
    readyCbs = [];
  function fireReady() {
    tracksDone = true;
    readyCbs.splice(0).forEach(function (f) {
      try {
        f();
      } catch (e) {}
    });
  }
  self.whenReady = function (cb) {
    if (tracksDone) cb();
    else readyCbs.push(cb);
  };
  self.holdForStart = function () {
    if (aux && !blocked && !dead && !c.holding()) holdVideo();
  };
  var tracksAsked = false;
  function askTracks() {
    if (tracksAsked) return;
    tracksAsked = true;
    apiFetch(api("/api/vtracks?path=" + encodeURIComponent(path)), {
      cache: "no-store",
      headers: leoAnalyzer.capabilityHeaders(path),
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (dead || blocked) return;
        if (!d) {
          auxPending = false;
          applyAudio();
          fireReady();
          return;
        }
        T = d;
        ready();
        fireReady();
      })
      .catch(function (e) {
        tracksAsked = false;
        auxPending = false;
        applyAudio();
        fireReady();
      });
  }
  askTracks();
  fsSync();
  applyAudio();
  return self;
}

var LP_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
var LP_BAD = {},
  _lpNavNext = 0;

function lpOpen(nm, body) {
  var viewer = gid("viewer");
  viewer.classList.add("ovl");
  viewer.classList.remove("idle");
  var root = document.createElement("div");
  root.className = "lp";
  root.tabIndex = 0;
  root.innerHTML =
    '<video class="lp-video" playsinline webkit-playsinline preload="auto"></video>' +
    '<div class="lp-flash"><i class="bi"></i><span></span></div>' +
    '<div class="lp-spin show" data-pct="0%"></div>' +
    '<div class="lp-err"></div>' +
    '<div class="lp-ctl">' +
    '<div class="lp-seek"><div class="lp-track"><div class="lp-buf"></div><div class="lp-prog"></div></div>' +
    '<div class="lp-knob"></div><div class="lp-tip">0:00</div></div>' +
    '<div class="lp-row">' +
    '<div class="lp-grp">' +
    '<button class="lp-b lp-nav" data-a="prev" title="Previous (P)"><i class="bi bi-skip-start-fill"></i></button>' +
    '<button class="lp-b lp-skip" data-a="back" title="Back 10s (J)"><i class="bi bi-arrow-counterclockwise"></i><small>10</small></button>' +
    '<button class="lp-b lp-play" data-a="play" title="Play / Pause (Space)"><i class="bi bi-play-fill"></i></button>' +
    '<button class="lp-b lp-skip" data-a="fwd" title="Forward 10s (L)"><i class="bi bi-arrow-clockwise"></i><small>10</small></button>' +
    '<button class="lp-b lp-nav" data-a="next" title="Next (N)"><i class="bi bi-skip-end-fill"></i></button>' +
    '<span class="lp-time"><b class="lp-cur">0:00</b><i>/</i><span class="lp-tot">--:--</span></span>' +
    '</div><div class="lp-grp">' +
    '<span class="lp-volwrap">' +
    '<button class="lp-b lp-mutebtn" data-a="mute" title="Mute (M)"><i class="bi bi-volume-up-fill"></i></button>' +
    '<div class="lp-volpop">' +
    '<input class="lp-vol" type="range" min="0" max="1" step="0.02" value="1" aria-label="Volume">' +
    "</div>" +
    "</span>" +
    '<button class="lp-b lp-txt" data-a="speed" title="Speed">1x</button>' +
    '<button class="lp-b lp-fsonly" data-a="fit" title="Aspect ratio (Z)"><i class="bi bi-aspect-ratio"></i></button>' +
    '<button class="lp-b lp-fsonly lp-trk-off" data-a="subs" title="Subtitles (C)"><i class="bi bi-badge-cc"></i></button>' +
    '<button class="lp-b lp-fsonly lp-trk-off" data-a="aud" title="Audio track"><i class="bi bi-soundwave"></i></button>' +
    '<button class="lp-b lp-fsonly" data-a="chap" title="Chapters" aria-label="Chapters" hidden><i class="bi bi-collection-play"></i></button>' +
    '<button class="lp-b" data-a="fs" title="Fullscreen (F)"><i class="bi bi-fullscreen"></i></button>' +
    "</div></div></div>";
  body.appendChild(root);

  function q(s) {
    return root.querySelector(s);
  }
  var vid = q(".lp-video");
  var path = vPath,
    listeners = [],
    destroyed = false;
  var list = sortedView(all)
    .filter(function (f) {
      return !f.is_dir && isVid(f.name);
    })
    .map(function (f) {
      return f.name;
    });
  if (list.indexOf(nm) < 0) list.unshift(nm);
  var idx = list.indexOf(nm);
  var navDir = _lpNavNext;
  _lpNavNext = 0;
  function badKey(n) {
    return (cur ? cur + "/" : "") + n;
  }
  var cur_ = q(".lp-cur"),
    tot = q(".lp-tot"),
    prog = q(".lp-prog"),
    buf = q(".lp-buf"),
    knob = q(".lp-knob");
  var seek = q(".lp-seek"),
    spin = q(".lp-spin"),
    flashEl = q(".lp-flash"),
    err = q(".lp-err"),
    volEl = q(".lp-vol");
  var idleT = 0,
    nextT = 0,
    lastClick = 0,
    lastSave = 0,
    resumeAt = 0,
    resumed = false;
  var uiMuted = false,
    trk = null,
    netWait = false,
    wantPlay = false,
    netT = 0,
    netTry = 0;
  var holdOn = false,
    holdSkip = false,
    holdResume = false,
    holdPoll = 0,
    streamUrl = "",
    failTok = 0,
    dead = false;
  var morphing = false,
    morphT = 0,
    flashT = 0,
    skipAcc = 0,
    skipDir = 0,
    skipTo = 0,
    skipT = 0;
  var fitRaf = 0,
    remain = false;
  function rowNeed(g) {
    var w = 0,
      n = 0;
    Array.prototype.forEach.call(g.children, function (el) {
      var cs = getComputedStyle(el);
      if (cs.display === "none") return;
      w +=
        (el.classList.contains("lp-time") ? el.scrollWidth : el.offsetWidth) +
        (parseFloat(cs.marginLeft) || 0) +
        (parseFloat(cs.marginRight) || 0);
      if (
        el.classList.contains("lp-volwrap") &&
        typeof vol !== "undefined" &&
        vol
      )
        w += vol.width();
      n++;
    });
    return w + Math.max(0, n - 1) * 2;
  }
  function fitRow() {
    fitRaf = 0;
    if (destroyed) return;
    var row = q(".lp-row"),
      gs = row.children;
    var seq = [
      '[data-a="aud"]',
      '[data-a="subs"]',
      '[data-a="fit"]',
      '[data-a="speed"]',
      ".lp-volwrap",
    ];
    seq.forEach(function (sel) {
      var el = q(sel);
      if (el) el.classList.remove("lp-hid");
    });
    for (var i = 0; i < seq.length; i++) {
      if (rowNeed(gs[0]) + rowNeed(gs[1]) + 8 <= row.clientWidth) break;
      var el = q(seq[i]);
      if (el) el.classList.add("lp-hid");
    }
  }
  function fitRowSoon() {
    if (!fitRaf) fitRaf = requestAnimationFrame(fitRow);
  }
  function offlineNow() {
    return typeof _hbOk !== "undefined" && !_hbOk;
  }
  function bufAhead() {
    var b = vid.buffered,
      ct = vid.currentTime || 0,
      i;
    for (i = 0; i < b.length; i++)
      if (b.start(i) <= ct + 0.3 && b.end(i) >= ct) return b.end(i) - ct;
    return 0;
  }
  var vld = lpLoader(spin);
  function updPct() {
    if (holdOn && trk) {
      vld.set(trk.audioPct());
      return;
    }
    var d = dur(),
      need = Math.min(8, Math.max(1, (d || 8) - (vid.currentTime || 0)));
    var vp = Math.round((bufAhead() / need) * 100);
    if (trk && trk.auxOn && trk.auxOn()) vp = Math.min(vp, trk.audioPct());
    vld.set(vp);
  }
  function setDead(on) {
    dead = on;
    root.classList.toggle("lp-failed", on);
    if (on) {
      clearTimeout(spinStopT);
      spin.classList.remove("show");
      vld.stop();
    }
    var c = q(".lp-ctl");
    if (c) {
      c.inert = on;
      c.style.visibility = on ? "hidden" : "";
    }
    if (on && trk && trk.open) {
      try {
        trk.close();
      } catch (e) {}
    }
  }
  var spinStopT = 0;
  function showSpin() {
    if (dead) return;
    clearTimeout(spinStopT);
    vld.start();
    updPct();
    spin.classList.add("show");
  }
  function hideSpin() {
    if (holdOn) return;
    spin.classList.remove("show");
    clearTimeout(spinStopT);
    spinStopT = setTimeout(function () {
      if (!spin.classList.contains("show")) vld.stop();
    }, 1500);
  }
  function retryVid() {
    clearTimeout(netT);
    if (destroyed || !netWait) return;
    netWait = false;
    resumeAt = vid.currentTime || resumeAt || 0;
    err.classList.remove("show");
    setDead(false);
    showSpin();
    try {
      vid.load();
    } catch (e) {}
  }
  function hold(on) {
    if (destroyed) return;
    if (on) {
      if (holdOn || vid.paused || vid.ended) return;
      holdOn = true;
      holdSkip = true;
      vid.pause();
      showSpin();
      icons();
      clearInterval(holdPoll);
      holdPoll = setInterval(updPct, 200);
    } else if (holdOn) {
      holdOn = false;
      clearInterval(holdPoll);
      hideSpin();
      holdResume = true;
      play();
      icons();
    }
  }
  function lpFail(audioReason, audioDetail, wholeMovie) {
    var code = vid.error ? vid.error.code : 0,
      mine = ++failTok;
    if (!audioReason || wholeMovie) {
      LP_BAD[badKey(nm)] = 1;
      if (navDir && !destroyed) {
        var j = idx + navDir;
        while (j >= 0 && j < list.length && LP_BAD[badKey(list[j])])
          j += navDir;
        if (j >= 0 && j < list.length) {
          toast("Skipped " + nm + " (can't be played here)", "er", {
            ms: 2500,
          });
          _lpNavNext = navDir;
          openViewer(list[j], navDir);
          return;
        }
      }
    }
    wantPlay = false;
    holdOn = false;
    clearInterval(holdPoll);
    try {
      vid.pause();
    } catch (e) {}
    if (trk) trk.block();
    hideSpin();
    clearTimeout(idleT);
    viewer.classList.remove("idle");
    gid("vbody").classList.remove("loading");
    setDead(true);
    err.className = "lp-err vid";
    err.innerHTML = "";
    streamUrl = "";
    var noFF = typeof _ffOk !== "undefined" && !_ffOk;
    var pd =
      noFF || audioReason
        ? Promise.resolve({})
        : Promise.race([
            apiFetch(
              api("/api/vdiag?path=" + encodeURIComponent(path) + fvq(path)),
              { cache: "no-store" },
            )
              .then(function (r) {
                return r.ok ? r.json() : {};
              })
              .catch(function () {
                return {};
              }),
            new Promise(function (res) {
              setTimeout(function () {
                res({});
              }, 8000);
            }),
          ]);
    function getLink() {
      return apiFetch(
        api("/api/streamlink?path=" + encodeURIComponent(path) + fvq(path)),
        { cache: "no-store" },
      )
        .then(function (r) {
          return r.ok ? r.json() : {};
        })
        .then(function (d) {
          return (d && d.url) || "";
        })
        .catch(function () {
          return "";
        });
    }
    var pl = pd
      .then(function (d) {
        if (d && d.broken) return "";
        return getLink().then(function (u) {
          return u || wait(600).then(getLink);
        });
      })
      .then(function (u) {
        streamUrl = u;
      });
    Promise.all([
      pd.then(function (d) {
        return lpExplain(d || {}, code, vid);
      }),
      pl,
    ]).then(function (res) {
      if (mine !== failTok || destroyed) return;
      var ex = res[0],
        broken = !!ex.broken;
      if (audioReason)
        ex = {
          title: wholeMovie ? "Movie not supported" : "No playable audio track",
          detail: audioDetail || ex.detail,
          why:
            audioReason +
            " You can download it or copy the stream link and play it in VLC or other supported players.",
        };
      if (noFF) {
        ex = {
          title: ex.title,
          detail: ex.detail,
          why:
            ex.why.replace(/ You can download it.*$/, "") +
            " Leo can't tell why because ffmpeg isn't installed (run Start-Leo.bat to add it). You can download it, or copy the stream link and play it in VLC or other supported players.",
        };
      }
      if (!streamUrl)
        ex.why = ex.why.replace(
          " or copy the stream link and play it in VLC or other supported players.",
          ".",
        );
      if (broken) ex = { title: ex.title, detail: ex.detail, why: ex.why };
      err.className = "lp-err vid show";
      err.innerHTML =
        '<i class="bi bi-exclamation-triangle"></i>' +
        (streamUrl || broken
          ? ""
          : '<div class="lp-linkerr" role="alert">Can\'t generate the stream link. Please restart Leo.</div>') +
        "<b>" +
        esc(ex.title) +
        "</b><p>" +
        esc(ex.why) +
        "</p>" +
        (ex.detail ? '<p class="lp-det">' + esc(ex.detail) + "</p>" : "") +
        '<div class="lp-acts"><button class="btn pri" data-e="dl"><i class="bi bi-download"></i> Download</button>' +
        (streamUrl
          ? '<button class="btn" data-e="cp"><i class="bi bi-link-45deg"></i> Copy stream link</button>'
          : "") +
        "</div>" +
        (streamUrl
          ? '<p class="lp-hint lp-hint2"><i class="bi bi-wifi"></i> Link works only on the same network as this PC (' +
            esc(streamUrl.replace(/^https?:\/\/([^\/]+).*$/, "$1")) +
            ") and expires in 12 hours.</p>"
          : "");
    });
  }
  function isMuted() {
    return uiMuted || vid.volume === 0;
  }
  function applyAud() {
    if (trk) trk.applyAudio();
    else vid.muted = uiMuted;
  }
  function on(t, ev, fn, o) {
    vwOn(listeners, t, ev, fn, o);
  }
  function dur() {
    return isFinite(vid.duration) ? vid.duration : 0;
  }
  function setIcon(sel, cls) {
    var i = q(sel + " i"),
      n = "bi " + cls;
    if (i._ic === cls) return;
    var first = i._ic === undefined && i.className === n;
    i._ic = cls;
    i.className = n;
    if (!first && sel === ".lp-play") {
      void i.offsetWidth;
      i.classList.add("sw");
    }
  }

  function savePos() {
    try {
      var d = dur(),
        t = vid.currentTime || 0,
        key = "leo_pos:" + path;
      if (t > 5 && d && t < d - 15)
        localStorage.setItem(key, String(Math.floor(t)));
      else localStorage.removeItem(key);
    } catch (e) {}
  }
  var sk = bindSeek(
    seek,
    q(".lp-tip"),
    dur,
    function (t) {
      seekTo(t);
    },
    ui,
  );

  function ui() {
    if (destroyed) return;
    var d = dur(),
      t = sk.scrub ? sk.t : now();
    chMark(t);
    chSplit();
    var rem = remain && d > 0;
    if (!morphing)
      cur_.textContent = rem ? "-" + lpFmt(Math.max(0, d - t)) : lpFmt(t);
    tot.textContent = d ? lpFmt(d) : "--:--";
    var mw = tot.textContent.length + (rem ? 1 : 0) + "ch";
    if (!morphing && cur_.style.minWidth !== mw) {
      cur_.style.minWidth = mw;
      fitRowSoon();
    }
    kick();
    var be = 0,
      b = vid.buffered,
      ct = vid.currentTime;
    for (var i = 0; i < b.length; i++)
      if (b.start(i) <= ct + 0.5 && b.end(i) >= ct) be = b.end(i);
    buf.style.width = (d ? Math.min(100, (be / d) * 100) : 0) + "%";
    seek.classList.toggle("off", !d);
  }
  function icons() {
    setIcon(
      ".lp-play",
      vid.ended
        ? "bi-arrow-repeat"
        : vid.paused && !holdOn
          ? "bi-play-fill"
          : "bi-pause-fill",
    );
    var m = isMuted();
    setIcon(
      ".lp-mutebtn",
      m
        ? "bi-volume-mute-fill"
        : vid.volume < 0.5
          ? "bi-volume-down-fill"
          : "bi-volume-up-fill",
    );
    volEl.value = m ? 0 : vid.volume;
    volEl.style.backgroundSize = parseFloat(volEl.value) * 100 + "% 100%";
    volEl.style.setProperty(
      "--fill",
      "calc(8px + (100% - 16px) * " + parseFloat(volEl.value) + ")",
    );
    q(".lp-txt").textContent = vid.playbackRate + "x";
    q('[data-a="prev"]').disabled = idx <= 0;
    q('[data-a="next"]').disabled = idx < 0 || idx >= list.length - 1;
  }
  function flash(icon, text) {
    clearTimeout(flashT);
    flashEl.querySelector("i").className = "bi " + icon;
    flashEl.querySelector("span").textContent = text || "";
    flashEl.classList.remove("go", "keep", "out");
    void flashEl.offsetWidth;
    flashEl.classList.add("go");
  }
  function flashKeep(icon, text) {
    flashEl.querySelector("i").className = "bi " + icon;
    flashEl.querySelector("span").textContent = text;
    clearTimeout(flashT);
    if (!flashEl.classList.contains("keep")) {
      flashEl.classList.remove("go", "out");
      void flashEl.offsetWidth;
      flashEl.classList.add("keep");
    }
    flashT = setTimeout(function () {
      flashEl.classList.remove("keep");
      void flashEl.offsetWidth;
      flashEl.classList.add("out");
    }, 700);
  }
  var pokeAt = 0;
  function ctlBusy() {
    return (
      (vid.paused && !holdOn) ||
      sk.scrub ||
      seekOver ||
      (trk && trk.open) ||
      err.classList.contains("show")
    );
  }
  function poke() {
    viewer.classList.remove("idle");
    clearTimeout(idleT);
    pokeAt = Date.now();
    if (!ctlBusy())
      idleT = setTimeout(function () {
        if (!ctlBusy()) viewer.classList.add("idle");
      }, 3000);
  }
  var seekOver = false;
  [
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointerleave",
    "pointercancel",
  ].forEach(function (ev) {
    on(seek, ev, function (e) {
      seekOver =
        ev === "pointerleave" || ev === "pointercancel"
          ? false
          : ev === "pointerup"
            ? e.pointerType === "mouse"
            : true;
      poke();
    });
  });
  var idleW = setInterval(function () {
    if (
      !viewer.classList.contains("idle") &&
      !ctlBusy() &&
      Date.now() - pokeAt > 3500
    )
      viewer.classList.add("idle");
  }, 1000);
  function toggleControls() {
    if (viewer.classList.contains("idle")) poke();
    else if (!vid.paused) {
      clearTimeout(idleT);
      viewer.classList.add("idle");
    }
  }
  function play() {
    var p = vid.play();
    if (p && p.catch) p.catch(function () {});
  }
  function toggle() {
    if (holdOn) {
      holdOn = false;
      clearInterval(holdPoll);
      hideSpin();
      icons();
      flash("bi-pause-fill", "");
      if (trk && trk.userPaused) trk.userPaused();
      return;
    }
    if (vid.ended) {
      vid.currentTime = 0;
      play();
      flash("bi-arrow-repeat", "");
      return;
    }
    if (vid.paused) {
      play();
      flash("bi-play-fill", "");
    } else {
      vid.pause();
      if (trk && trk.userPaused) trk.userPaused();
      flash("bi-pause-fill", "");
    }
  }
  var want = -1,
    wantT = 0,
    sentAt = 0,
    raf = 0;
  function now() {
    return want >= 0 ? want : vid.currentTime || 0;
  }
  function seekTo(t) {
    var d = dur();
    want = Math.max(0, d ? Math.min(t, d - 0.1) : t);
    flush();
    ui();
  }
  function flush() {
    clearTimeout(wantT);
    if (destroyed || want < 0) return;
    var wait = 400 - (Date.now() - sentAt);
    if (vid.seeking && wait > 0) {
      wantT = setTimeout(flush, wait);
      return;
    }
    var t = want;
    want = -1;
    sentAt = Date.now();
    try {
      vid.currentTime = t;
    } catch (e) {}
  }
  on(vid, "seeked", flush);
  var shown = -1,
    aim = 0,
    from = 0,
    t0 = 0;
  function kick() {
    if (!raf && !destroyed) raf = requestAnimationFrame(frame);
  }
  function frame(ts) {
    raf = 0;
    if (destroyed) return;
    var d = dur(),
      t = sk.scrub ? sk.t : now();
    if (shown < 0 || (sk.scrub && sk.moved)) {
      shown = t;
      t0 = 0;
    } else {
      if (d && Math.abs(t - aim) > Math.min(1, d * 0.001)) {
        from = shown;
        t0 = ts;
      }
      var k = t0 ? Math.min(1, (ts - t0) / 450) : 1;
      shown = k < 1 ? from + (t - from) * (1 - Math.pow(1 - k, 3)) : t;
      if (k === 1) t0 = 0;
    }
    aim = t;
    var p = (d ? Math.max(0, Math.min(100, (shown / d) * 100)) : 0) + "%";
    prog.style.width = p;
    knob.style.left = p;
    hotPaint();
    if (!vid.paused || t0) kick();
  }
  on(vid, "playing", kick);

  var chTop = 0,
    chaps = [],
    cur2 = -1,
    chip = document.createElement("button"),
    chList = document.createElement("div");
  var chBtn = q('[data-a="chap"]');
  chip.type = "button";
  chip.className = "lp-chip";
  chip.hidden = true;
  chip.innerHTML = '<span></span><i class="bi bi-chevron-right"></i>';
  var chName = chip.firstChild,
    hot = document.createElement("div"),
    hotI = -1;
  hot.className = "lp-hot";
  seek.insertBefore(hot, knob);
  function hotPaint() {
    var d = dur();
    if (hotI < 0 || !d) return;
    var a = chaps[hotI].t,
      b = hotI + 1 < chaps.length ? chaps[hotI + 1].t : d;
    var p =
      Math.max(
        0,
        Math.min(100, (((shown < 0 ? now() : shown) - a) / (b - a)) * 100),
      ) + "%";
    var l = hotI ? 1 : 0,
      r = hotI + 1 < chaps.length ? 1 : 0;
    hot.style.left = "calc(" + (a / d) * 100 + "% + " + l + "px)";
    hot.style.width =
      "calc(" + (Math.max(0, b - a) / d) * 100 + "% - " + (l + r) + "px)";
    hot.style.background =
      "linear-gradient(90deg, var(--acc) " + p + ", #8c8c8c " + p + ")";
  }
  function hotAt(e) {
    var d = dur();
    if (!d || !chaps.length) return;
    var r = seek.getBoundingClientRect(),
      t = Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))) * d,
      i = 0;
    while (i + 1 < chaps.length && chaps[i + 1].t <= t) i++;
    hotI = i;
    hotPaint();
    hot.classList.add("on");
  }
  function hotOff() {
    hot.classList.remove("on");
  }
  on(seek, "pointerdown", hotAt);
  on(seek, "pointermove", hotAt);
  on(seek, "pointerleave", hotOff);
  on(seek, "pointercancel", hotOff);
  on(seek, "pointerup", function (e) {
    if (e.pointerType !== "mouse") hotOff();
  });
  seek.parentNode.insertBefore(chip, seek);
  var track = seek.querySelector(".lp-track"),
    cut = 0;
  function chSplit() {
    var d = dur();
    if (!d || d === cut || !chaps.length) return;
    cut = d;
    var stops = ["#000 0"];
    chaps.forEach(function (c) {
      var x = (c.t / d) * 100;
      if (x <= 0 || x >= 100) return;
      var a = "calc(" + x + "% - 1.5px)",
        b = "calc(" + x + "% + 1.5px)";
      stops.push(
        "#000 " + a,
        "transparent " + a,
        "transparent " + b,
        "#000 " + b,
      );
    });
    seek.classList.add("seg");
    var mask = "linear-gradient(to right," + stops.join(",") + ",#000 100%)";
    track.style.webkitMaskImage = mask;
    track.style.maskImage = mask;
  }
  chList.className = "lp-chlist";
  on(chip, "click", function () {
    if (trk) trk.toggle("chap");
  });
  function chFollow() {
    var row = chList.children[cur2],
      box = chList.parentNode;
    if (!row || !box) return;
    var a = row.getBoundingClientRect(),
      b = box.getBoundingClientRect();
    box.scrollTop += a.top - b.top - (box.clientHeight - a.height) / 2;
  }
  function chLoad(queue) {
    var item = queue.shift();
    if (!item || destroyed) return;
    var tries = 0;
    item.img.onload = function () {
      item.box.appendChild(item.img);
      item.box.classList.add("ok");
      chLoad(queue);
    };
    item.img.onerror = function () {
      if (tries++ || destroyed) chLoad(queue);
      else
        setTimeout(function () {
          item.img.src = item.url + "&retry=1";
        }, 1500);
    };
    item.img.src = item.url;
  }
  function chMark(t) {
    if (!chaps || !chaps.length) return;
    var i = 0;
    while (i + 1 < chaps.length && chaps[i + 1].t <= t + 0.25) i++;
    if (i === cur2) return;
    if (chList.children[cur2])
      chList.children[cur2].removeAttribute("aria-current");
    cur2 = i;
    chList.children[i].setAttribute("aria-current", "true");
    chName.textContent = chaps[i].title;
    chip.title = chaps[i].title;
  }
  apiFetch(
    api("/api/thumb?chapters=1&path=" + encodeURIComponent(path)) + fvq(path),
  )
    .then(function (r) {
      return r.ok ? r.json() : null;
    })
    .then(function (d) {
      if (destroyed || !d || !d.chapters || !d.chapters.length) return;
      chaps = d.chapters;
      var queue = [];
      chaps.forEach(function (c) {
        var row = document.createElement("button"),
          img = document.createElement("img"),
          txt = document.createElement("span"),
          time = document.createElement("small");
        row.type = "button";
        row.className = "lp-chrow";
        var shot = document.createElement("i");
        shot.className = "lp-shot";
        img.alt = "";
        queue.push({
          img: img,
          box: shot,
          url:
            api(
              "/api/thumb?at=" +
                c.t.toFixed(1) +
                "&path=" +
                encodeURIComponent(path),
            ) + fvq(path),
        });
        txt.textContent = c.title;
        time.textContent = lpFmt(c.t);
        txt.appendChild(time);
        row.appendChild(shot);
        row.appendChild(txt);
        on(row, "click", function () {
          seekTo(c.t);
        });
        chList.appendChild(row);
      });
      chip.hidden = false;
      chBtn.hidden = false;
      fitRowSoon();
      ui();
      var at = Math.max(0, cur2);
      var order = queue.slice(at).concat(queue.slice(0, at));
      for (var n = 0; n < 3; n++) chLoad(order);
    })
    .catch(function () {});
  function skip(sec) {
    var dir = sec < 0 ? -1 : 1,
      live = !!skipT;
    if (!live || dir !== skipDir) {
      skipAcc = 0;
      skipTo = now();
    }
    skipDir = dir;
    skipAcc += sec;
    skipTo = Math.max(0, Math.min(skipTo + sec, dur() || Infinity));
    seekTo(skipTo);
    clearTimeout(skipT);
    skipT = setTimeout(function () {
      skipT = 0;
      skipAcc = 0;
      skipDir = 0;
    }, 900);
    flashKeep(
      dir < 0 ? "bi-arrow-counterclockwise" : "bi-arrow-clockwise",
      (skipAcc > 0 ? "+" : "") + skipAcc + "s",
    );
  }
  function go(d) {
    var i = idx + d;
    if (idx < 0) return;
    while (i >= 0 && i < list.length && LP_BAD[badKey(list[i])]) i += d;
    if (i < 0 || i >= list.length) return;
    _lpNavNext = d;
    openViewer(list[i], d);
  }
  function setVol(v) {
    v = Math.max(0, Math.min(1, v));
    vid.volume = v;
    uiMuted = v === 0;
    applyAud();
    icons();
    try {
      localStorage.setItem("leo_vol", String(v));
    } catch (e) {}
  }
  function toggleMute() {
    if (isMuted()) {
      uiMuted = false;
      if (vid.volume === 0) vid.volume = 0.6;
    } else uiMuted = true;
    applyAud();
    icons();
  }
  var wantRate = 1;
  function setSpeed(i) {
    i = Math.max(0, Math.min(LP_SPEEDS.length - 1, i));
    wantRate = LP_SPEEDS[i];
    vid.playbackRate = LP_SPEEDS[i];
    flash("bi-speedometer2", LP_SPEEDS[i] + "x");
  }
  on(vid, "ratechange", function () {
    if (vid.playbackRate !== wantRate) vid.playbackRate = wantRate;
  });
  function cycleSpeed() {
    var i = LP_SPEEDS.indexOf(vid.playbackRate);
    setSpeed(i + 1 >= LP_SPEEDS.length ? 0 : i + 1);
  }
  function togglePip() {
    try {
      if (document.pictureInPictureElement) document.exitPictureInPicture();
      else if (vid.requestPictureInPicture) vid.requestPictureInPicture();
    } catch (e) {}
  }

  on(vid, "timeupdate", function () {
    ui();
    var n = Date.now();
    if (n - lastSave > 4000) {
      lastSave = n;
      savePos();
    }
  });
  on(vid, "progress", ui);
  on(vid, "durationchange", ui);
  on(vid, "play", function () {
    icons();
    if (holdResume) holdResume = false;
    else poke();
    clearTimeout(nextT);
    err.classList.remove("show");
    setDead(false);
  });
  on(vid, "pause", function () {
    var auto = holdSkip;
    if (holdSkip) holdSkip = false;
    else if (holdOn) holdOn = false;
    icons();
    if (!auto) poke();
  });
  on(vid, "volumechange", icons);
  on(vid, "ratechange", icons);
  on(vid, "waiting", function () {
    lpDbg(
      "video waiting v=" +
        (vid.currentTime || 0).toFixed(2) +
        " buf=" +
        bufAhead().toFixed(1),
    );
    showSpin();
  });
  on(vid, "stalled", function () {
    lpDbg("video stalled");
  });
  on(vid, "ratechange", function () {
    lpDbg("video ratechange " + vid.playbackRate);
  });
  on(vid, "seeking", showSpin);
  on(vid, "progress", function () {
    if (spin.classList.contains("show")) updPct();
  });
  on(vid, "loadstart", updPct);
  on(vid, "loadeddata", updPct);
  on(window, "leoconn", function () {
    if (netWait && !offlineNow()) retryVid();
  });
  on(vid, "playing", function () {
    hideSpin();
    gid("vbody").classList.remove("loading");
    icons();
  });
  on(vid, "seeked", function () {
    hideSpin();
  });
  on(vid, "canplay", function () {
    netTry = 0;
    hideSpin();
    gid("vbody").classList.remove("loading");
    if (wantPlay) {
      wantPlay = false;
      var pp = vid.play();
      if (pp && pp.catch) pp.catch(function () {});
    }
  });
  on(vid, "loadedmetadata", function () {
    if (vid.videoWidth === 0 && offlineNow()) {
      netWait = true;
      showSpin();
      return;
    }
    if (vid.videoWidth === 0) {
      spin.classList.remove("show");
      lpFail();
      return;
    }
    if (resumeAt > 1) {
      var t = resumeAt;
      resumeAt = 0;
      try {
        vid.currentTime = t;
      } catch (e) {}
      if (!resumed) {
        resumed = true;
        toast("Resumed from " + lpFmt(t), "ok");
      }
    }
    ui();
  });
  on(vid, "error", function () {
    var netErr = vid.error && vid.error.code === 2;
    if (offlineNow() || (netErr && netTry < 3)) {
      if (!netWait) wantPlay = !vid.paused || wantPlay;
      netWait = true;
      showSpin();
      if (!offlineNow()) {
        netTry++;
        clearTimeout(netT);
        netT = setTimeout(retryVid, 2500);
      }
      return;
    }
    spin.classList.remove("show");
    lpFail();
  });
  on(err, "click", function (e) {
    var b = e.target.closest ? e.target.closest("button[data-e]") : null;
    if (!b) return;
    if (b.getAttribute("data-e") === "dl") {
      viewerDl();
      return;
    }
    lpCopy(streamUrl).then(function (ok) {
      if (ok) {
        toast("Stream link copied", "ok");
        var old = b.innerHTML;
        b.innerHTML = '<i class="bi bi-check2"></i> Copied';
        setTimeout(function () {
          if (!destroyed) b.innerHTML = old;
        }, 2000);
      } else if (!err.querySelector(".lp-url")) {
        var inp = document.createElement("input");
        inp.className = "lp-url";
        inp.readOnly = true;
        inp.value = streamUrl;
        err.appendChild(inp);
        inp.focus();
        inp.select();
      }
    });
  });
  on(vid, "ended", function () {
    icons();
    viewer.classList.remove("idle");
    try {
      localStorage.removeItem("leo_pos:" + path);
    } catch (e) {}
    if (idx >= 0 && idx < list.length - 1) {
      toast("Next: " + list[idx + 1], "ok");
      nextT = setTimeout(function () {
        go(1);
      }, 1800);
    }
  });

  on(q(".lp-ctl"), "click", function (e) {
    var b = e.target.closest("button[data-a]");
    if (!b) return;
    var a = b.getAttribute("data-a");
    if (a === "play") toggle();
    else if (a === "back") skip(-10);
    else if (a === "fwd") skip(10);
    else if (a === "prev") go(-1);
    else if (a === "next") go(1);
    else if (a === "mute") vol.press();
    else if (a === "speed") cycleSpeed();
    else if (a === "fs") vwToggleFs(vid);
    else if (a === "subs" || a === "aud" || a === "fit" || a === "chap") {
      if (trk) trk.toggle(a);
    }
    b.blur();
    poke();
  });
  var timeEl = q(".lp-time");
  timeEl.setAttribute("role", "button");
  timeEl.setAttribute("title", "Tap to show time left");
  function endMorph() {
    clearTimeout(morphT);
    morphing = false;
    cur_.style.display = "";
    cur_.style.width = "";
    cur_.style.transition = "";
    cur_.style.minWidth = "";
    ui();
  }
  on(timeEl, "click", function (e) {
    e.stopPropagation();
    if (morphing) endMorph();
    var oldT = cur_.textContent,
      oldW = cur_.getBoundingClientRect().width;
    remain = !remain;
    ui();
    var nw = cur_.textContent;
    if (nw !== oldT && !(typeof leoReduced === "function" && leoReduced())) {
      var off = nw.length - oldT.length,
        html = "",
        i,
        j;
      for (i = 0; i < nw.length; i++) {
        j = i - off;
        html +=
          j < 0 || oldT.charAt(j) !== nw.charAt(i)
            ? '<span class="mc" style="animation-delay:' +
              i * 28 +
              'ms">' +
              nw.charAt(i) +
              "</span>"
            : nw.charAt(i);
      }
      morphing = true;
      cur_.innerHTML = html;
      cur_.style.minWidth = "0";
      cur_.style.display = "inline-block";
      cur_.style.width = "auto";
      var newW = cur_.getBoundingClientRect().width;
      cur_.style.width = oldW + "px";
      void cur_.offsetWidth;
      cur_.style.transition = "width .34s cubic-bezier(.22,.8,.24,1)";
      cur_.style.width = newW + "px";
      morphT = setTimeout(endMorph, 620);
    }
    poke();
  });
  var volWrap = q(".lp-volwrap");
  var volOK = vwVolOk(vid);
  var vol = vwVolWire(volWrap, on, toggleMute, volOK);
  on(volEl, "input", function () {
    setVol(parseFloat(volEl.value));
    vol.keep();
  });

  on(root, "click", function (e) {
    if (
      e.__lpPan ||
      e.target.closest(".lp-ctl, .lp-err, .lp-pan, .lp-pop, .lp-chbox")
    )
      return;
    if (dead || gid("vbody").classList.contains("loading")) return;
    if (trk && trk.open) {
      trk.close();
      return;
    }
    var now = Date.now(),
      dbl = now - lastClick < 300;
    lastClick = dbl ? 0 : now;
    var r = root.getBoundingClientRect(),
      zone = (e.clientX - r.left) / r.width;
    if (lpTouch(e)) {
      if (!dbl) {
        toggleControls();
        return;
      }
      if (zone < 0.33) skip(-10);
      else if (zone > 0.66) skip(10);
      else toggle();
      poke();
    } else {
      if (dbl) {
        toggle();
        vwToggleFs(vid);
      } else toggle();
    }
  });
  var mvX = -1,
    mvY = -1;
  on(viewer, "pointermove", function (e) {
    if (e.pointerType === "touch") return;
    if (
      mvX >= 0 &&
      Math.abs(e.clientX - mvX) < 4 &&
      Math.abs(e.clientY - mvY) < 4
    )
      return;
    mvX = e.clientX;
    mvY = e.clientY;
    poke();
  });
  on(document, "fullscreenchange", function () {
    setIcon('[data-a="fs"]', vwFsEl() ? "bi-fullscreen-exit" : "bi-fullscreen");
    if (!vwFsEl()) {
      try {
        if (screen.orientation && screen.orientation.unlock)
          screen.orientation.unlock();
      } catch (e) {}
    }
  });

  on(document, "keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var tg = e.target;
    if (tg && tg.closest && tg.closest(".lp-pan")) return;
    if (tg && tg.tagName === "INPUT" && tg.type !== "range") return;
    if (tg && tg.tagName === "BUTTON" && (e.key === " " || e.key === "Enter"))
      return;
    if (dead || gid("vbody").classList.contains("loading")) return;
    var k = e.key,
      handled = true;
    if (k === " " || k === "k" || k === "K") toggle();
    else if (k === "ArrowLeft") skip(-5);
    else if (k === "ArrowRight") skip(5);
    else if (k === "j" || k === "J") skip(-10);
    else if (k === "l" || k === "L") skip(10);
    else if (k === "ArrowUp") {
      setVol((isMuted() ? 0 : vid.volume) + 0.05);
      flash("bi-volume-up-fill", Math.round(vid.volume * 100) + "%");
    } else if (k === "ArrowDown") {
      setVol(vid.volume - 0.05);
      flash("bi-volume-down-fill", Math.round(vid.volume * 100) + "%");
    } else if (k === "m" || k === "M") toggleMute();
    else if (k === "f" || k === "F") vwToggleFs(vid);
    else if ((k === "c" || k === "C") && trk) trk.toggle("subs");
    else if ((k === "z" || k === "Z") && trk) trk.cycleFit();
    else if (k === "p" || k === "P") go(-1);
    else if (k === "n" || k === "N") go(1);
    else if (k === ">" || k === ".")
      setSpeed(LP_SPEEDS.indexOf(vid.playbackRate) + 1);
    else if (k === "<" || k === ",")
      setSpeed(LP_SPEEDS.indexOf(vid.playbackRate) - 1);
    else if (k === "Home") seekTo(0);
    else if (k === "End") seekTo(dur() - 1);
    else if (/^[0-9]$/.test(k) && dur()) seekTo((dur() * +k) / 10);
    else handled = false;
    if (handled) {
      e.preventDefault();
      poke();
    }
  });

  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: nm,
        artist: "Project Leo",
      });
      navigator.mediaSession.setActionHandler("play", play);
      navigator.mediaSession.setActionHandler("pause", function () {
        holdOn = false;
        vid.pause();
        if (trk && trk.userPaused) trk.userPaused();
      });
      navigator.mediaSession.setActionHandler("seekbackward", function () {
        skip(-10);
      });
      navigator.mediaSession.setActionHandler("seekforward", function () {
        skip(10);
      });
      navigator.mediaSession.setActionHandler(
        "previoustrack",
        idx > 0
          ? function () {
              go(-1);
            }
          : null,
      );
      navigator.mediaSession.setActionHandler(
        "nexttrack",
        idx >= 0 && idx < list.length - 1
          ? function () {
              go(1);
            }
          : null,
      );
    } catch (e) {}
  }

  var offSize = vwSizeClasses(root, fitRowSoon);

  try {
    var sv = parseFloat(localStorage.getItem("leo_vol"));
    if (!isNaN(sv)) {
      vid.volume = sv;
      uiMuted = sv === 0;
      applyAud();
    }
    resumeAt = parseFloat(localStorage.getItem("leo_pos:" + path)) || 0;
  } catch (e) {}
  icons();
  ui();
  poke();
  trk = lpTracks({
    audioFailure: lpFail,
    root: root,
    vid: vid,
    path: path,
    on: on,
    poke: poke,
    flash: flash,
    hold: hold,
    holding: function () {
      return holdOn;
    },
    fit: fitRowSoon,
    uiMuted: function () {
      return uiMuted;
    },
    muted: isMuted,
    chapters: function (box, fresh) {
      box.appendChild(chList);
      box.onscroll = function () {
        chTop = box.scrollTop;
      };
      requestAnimationFrame(function () {
        if (fresh) chFollow();
        else box.scrollTop = chTop;
      });
    },
  });
  showSpin();
  vid.src = api(
    "/api/view?path=" +
      encodeURIComponent(path) +
      fvq(path) +
      leoAnalyzer.mediaQuery(path),
  );
  var startedOnce = false,
    startGate = 0;
  function startNow() {
    if (startedOnce || destroyed) return;
    startedOnce = true;
    clearTimeout(startGate);
    play();
    if (trk && trk.holdForStart) trk.holdForStart();
  }
  startGate = setTimeout(startNow, 3500);
  trk.whenReady(startNow);
  try {
    root.focus({ preventScroll: true });
  } catch (e) {}

  return function destroy() {
    destroyed = true;
    vld.stop();
    clearTimeout(netT);
    clearInterval(holdPoll);
    savePos();
    clearTimeout(idleT);
    clearInterval(idleW);
    clearTimeout(nextT);
    clearTimeout(flashT);
    clearTimeout(skipT);
    clearTimeout(morphT);
    vwOff(listeners);
    offSize();
    if (trk) {
      trk.destroy();
      trk = null;
    }
    try {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    } catch (e) {}
    if ("mediaSession" in navigator) {
      [
        "play",
        "pause",
        "seekbackward",
        "seekforward",
        "previoustrack",
        "nexttrack",
      ].forEach(function (a) {
        try {
          navigator.mediaSession.setActionHandler(a, null);
        } catch (e) {}
      });
    }
  };
}

function pvOpen(nm, body) {
  var viewer = gid("viewer");
  viewer.classList.add("ovl");
  viewer.classList.remove("idle");
  var root = document.createElement("div");
  root.className = "pv";
  root.innerHTML =
    '<div class="pv-stage"><img class="pv-img" draggable="false" alt=""></div>' +
    '<div class="lp-spin show" data-pct=""></div><div class="lp-err"></div>' +
    '<div class="pv-hd" data-pct="" aria-live="polite"></div>' +
    '<button class="pv-nav prev" data-a="prev" title="Previous (←)"><i class="bi bi-chevron-left"></i></button>' +
    '<button class="pv-nav next" data-a="next" title="Next (→)"><i class="bi bi-chevron-right"></i></button>' +
    '<div class="fbar pv-bar">' +
    '<span class="pv-pn">' +
    '<button class="lp-b" data-a="prev" title="Previous"><i class="bi bi-chevron-left"></i></button>' +
    '<span class="pv-count">1 / 1</span>' +
    '<button class="lp-b" data-a="next" title="Next"><i class="bi bi-chevron-right"></i></button>' +
    '<span class="fbar-sep"></span></span>' +
    '<button class="lp-b pv-z" data-a="out" title="Zoom out (-)"><i class="bi bi-zoom-out"></i></button>' +
    '<span class="pv-zoom">100%</span>' +
    '<button class="lp-b pv-z" data-a="in" title="Zoom in (+)"><i class="bi bi-zoom-in"></i></button>' +
    '<span class="fbar-sep"></span>' +
    '<button class="lp-b" data-a="fit" title="Fit / actual size (0 / 1)"><i class="bi bi-arrows-angle-expand"></i></button>' +
    '<button class="lp-b" data-a="rot" title="Rotate (R)"><i class="bi bi-arrow-clockwise"></i></button>' +
    '<button class="lp-b" data-a="props" title="Properties (I)"><i class="bi bi-info-circle"></i></button>' +
    '<button class="lp-b" data-a="fs" title="Fullscreen (F)"><i class="bi bi-fullscreen"></i></button>' +
    "</div>";
  body.appendChild(root);
  var props = gid("propov"),
    propsHome = props.parentNode,
    propsNext = props.nextSibling;
  viewer.appendChild(props);

  function q(s) {
    return root.querySelector(s);
  }
  var stage = q(".pv-stage"),
    img = q(".pv-img"),
    spin = q(".lp-spin"),
    err = q(".lp-err");
  var zoomLbl = q(".pv-zoom"),
    countLbl = q(".pv-count");
  var listeners = [],
    destroyed = false;
  function on(t, ev, fn, o) {
    vwOn(listeners, t, ev, fn, o);
  }
  var list = sortedView(all)
    .filter(function (f) {
      return !f.is_dir && isImg(f.name);
    })
    .map(function (f) {
      return f.name;
    });
  if (list.indexOf(nm) < 0) list.unshift(nm);
  var idx = Math.max(0, list.indexOf(nm));
  var st = {
    s: 1,
    tx: 0,
    ty: 0,
    rot: 0,
    nw: 0,
    nh: 0,
    fit: 1,
    dragX: 0,
    k: 1,
    preview: false,
  };
  var ctrl = null,
    blobUrl = "",
    prevW = 1600,
    spinT = 0,
    outAnim = null,
    goDir = 0,
    outUntil = 0,
    pld = lpLoader(spin);
  var cw = 0,
    ch = 0,
    loadSeq = 0,
    tapT = 0,
    lastTap = 0,
    lastTapPos = { x: 0, y: 0 };

  function measure() {
    cw = stage.clientWidth;
    ch = stage.clientHeight;
  }
  function swapped() {
    return ((Math.round(st.rot / 90) % 2) + 2) % 2 === 1;
  }
  function dims() {
    return swapped() ? [st.nh, st.nw] : [st.nw, st.nh];
  }
  function calcFit() {
    var d = dims();
    st.fit = Math.min(cw / d[0], ch / d[1], 3);
    if (!isFinite(st.fit) || st.fit <= 0) st.fit = 1;
  }
  function maxS() {
    return Math.max(st.fit * 8, 4);
  }
  function isFit() {
    return st.s <= st.fit * 1.02;
  }
  function clampPan() {
    var d = dims(),
      mx = Math.max(0, (d[0] * st.s - cw) / 2),
      my = Math.max(0, (d[1] * st.s - ch) / 2);
    st.tx = Math.max(-mx, Math.min(mx, st.tx));
    st.ty = Math.max(-my, Math.min(my, st.ty));
  }
  var applyRaf = 0,
    applyAnim = false,
    lastPct = -1,
    lastTr = "",
    wcT = 0,
    lblT = 0;
  function setLbl() {
    lblT = 0;
    var pct = Math.round(st.s * 100);
    if (pct !== lastPct) {
      lastPct = pct;
      zoomLbl.textContent = pct + "%";
    }
  }
  function boost() {
    if (img.style.willChange !== "transform")
      img.style.willChange = "transform";
    clearTimeout(wcT);
    wcT = setTimeout(function () {
      img.style.willChange = "";
    }, 1200);
  }
  function flushApply() {
    applyRaf = 0;
    if (destroyed) return;
    var tr = applyAnim ? "transform .22s cubic-bezier(.2,.8,.2,1)" : "none";
    if (tr !== lastTr) {
      lastTr = tr;
      img.style.transition = tr;
    }
    img.style.transform =
      "translate(" +
      (st.tx + st.dragX) +
      "px," +
      st.ty +
      "px) rotate(" +
      st.rot +
      "deg) scale(" +
      st.s / st.k +
      ")";
    if (!lblT) lblT = setTimeout(setLbl, 90);
  }
  function apply(anim) {
    applyAnim = anim;
    boost();
    if (!applyRaf) applyRaf = requestAnimationFrame(flushApply);
  }
  function zoomAt(ns, px, py, anim) {
    ns = Math.max(st.fit, Math.min(maxS(), ns));
    var r = ns / st.s;
    st.tx = px - (px - st.tx) * r;
    st.ty = py - (py - st.ty) * r;
    st.s = ns;
    clampPan();
    apply(anim);
  }
  function resetFit(anim) {
    st.s = st.fit;
    st.tx = 0;
    st.ty = 0;
    st.dragX = 0;
    apply(anim);
  }
  function rel(x, y) {
    var r = stage.getBoundingClientRect();
    return { x: x - (r.left + r.width / 2), y: y - (r.top + r.height / 2) };
  }

  function labels() {
    countLbl.textContent = idx + 1 + " / " + list.length;
    root.classList.toggle("single", list.length < 2);
    root.querySelectorAll('[data-a="prev"]').forEach(function (b) {
      b.disabled = idx <= 0;
    });
    root.querySelectorAll('[data-a="next"]').forEach(function (b) {
      b.disabled = idx >= list.length - 1;
    });
  }
  function sizeImg(ow, oh, k) {
    st.nw = ow;
    st.nh = oh;
    st.k = k;
    var w = ow * k,
      h = oh * k;
    img.style.width = w + "px";
    img.style.height = h + "px";
    img.style.marginLeft = -w / 2 + "px";
    img.style.marginTop = -h / 2 + "px";
  }
  function revoke() {
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (e) {}
      blobUrl = "";
    }
  }
  function directUrl(p) {
    return api("/api/view?path=" + encodeURIComponent(p) + fvq(p));
  }
  function previewUrl(p) {
    return api(
      "/api/preview?w=" + prevW + "&path=" + encodeURIComponent(p) + fvq(p),
    );
  }
  function canPreview(n) {
    return /\.(jpe?g|jfif|png|webp|bmp)$/i.test(n);
  }
  function ready() {
    measure();
    calcFit();
    resetFit(false);
    if (applyRaf) {
      cancelAnimationFrame(applyRaf);
      flushApply();
    }
    clearTimeout(spinT);
    if (outAnim) {
      try {
        outAnim.cancel();
      } catch (e) {}
      outAnim = null;
    }
    img.style.opacity = "1";
    spin.classList.remove("show");
    pld.stop();
    gid("vbody").classList.remove("loading");
    if (img.animate) {
      try {
        img.animate(
          goDir
            ? [
                { opacity: 0, translate: goDir * 30 + "px 0" },
                { opacity: 1, translate: "0 0" },
              ]
            : [{ opacity: 0 }, { opacity: 1 }],
          {
            duration: goDir ? 300 : 220,
            easing: "cubic-bezier(.22,.8,.24,1)",
            fill: "backwards",
          },
        );
      } catch (e) {}
    }
    var mySeq = loadSeq;
    var nbGo = function () {
      if (destroyed || mySeq !== loadSeq || nbGo.d) return;
      nbGo.d = 1;
      [idx - 1, idx + 1].forEach(function (j) {
        if (j >= 0 && j < list.length && canPreview(list[j]))
          apiFetch(previewUrl(cur ? cur + "/" + list[j] : list[j]), {
            headers: leoAnalyzer.previewHeaders(),
            priority: "low",
            signal: ctrl ? ctrl.signal : undefined,
          })
            .then(function (r) {
              return r.blob();
            })
            .catch(function () {});
      });
    };
    nbFn = nbGo;
    if (st.preview) startFull();
    else setTimeout(nbGo, 350);
  }
  var fullJob = null,
    nbFn = null,
    hdEl = q(".pv-hd");
  function hdShow(on, pct) {
    if (!hdEl) return;
    if (on) hdEl.setAttribute("data-pct", (pct > 0 ? pct : 0) + "%");
    hdEl.classList.toggle("show", !!on);
  }
  function dropFullPre() {
    var j = fullJob;
    fullJob = null;
    hdShow(false);
    if (j) {
      j.dead = true;
      try {
        if (j.ctl) j.ctl.abort();
      } catch (e) {}
      var cur_ = img.getAttribute("src");
      if (j.url && j.url !== cur_) {
        try {
          URL.revokeObjectURL(j.url);
        } catch (e) {}
      }
    }
  }
  function applyNow() {
    if (applyRaf) {
      cancelAnimationFrame(applyRaf);
      applyRaf = 0;
    }
    applyAnim = false;
    flushApply();
  }
  function swapFull(job) {
    if (job.swapped || job.dead || destroyed || job.seq !== loadSeq || !job.url)
      return;
    job.swapped = true;
    var im = new Image(),
      go_ = function () {
        if (job.dead || destroyed || job.seq !== loadSeq) return;
        var preview = blobUrl;
        blobUrl = job.url;
        job.url = "";
        img.onload = null;
        img.onerror = null;
        img.src = blobUrl;
        st.preview = false;
        hdShow(false);
        sizeImg(st.nw, st.nh, st.k);
        calcFit();
        applyNow();
        if (preview) URL.revokeObjectURL(preview);
        if (nbFn) nbFn();
      };
    var fired = false;
    function once() {
      if (fired) return;
      fired = true;
      go_();
    }
    im.onload = function () {
      if (!im.decode) once();
    };
    im.onerror = function () {
      if (job.dead || fullJob !== job) return;
      URL.revokeObjectURL(job.url);
      job.url = "";
      hdShow(false);
    };
    im.src = job.url;
    if (im.decode)
      im.decode().then(once, function () {
        if (im.complete && im.naturalWidth) once();
      });
  }
  function startFull() {
    if (fullJob || !st.preview || destroyed) return fullJob;
    var job = (fullJob = { seq: loadSeq, ctl: ctrl, url: "", tries: 0 });
    var path = vPath,
      lastPct = -1;
    function progress(pct) {
      if (!job.dead && pct !== lastPct) {
        lastPct = pct;
        hdShow(true, pct);
      }
    }
    function run() {
      if (job.dead || destroyed || job.seq !== loadSeq) return;
      progress(0);
      apiFetch(directUrl(path), {
        priority: "high",
        signal: ctrl ? ctrl.signal : undefined,
      })
        .then(function (r) {
          if (!r.ok) throw new Error("full");
          return lpReadBlob(r, progress);
        })
        .then(function (blob) {
          if (job.dead || fullJob !== job) return;
          job.url = URL.createObjectURL(blob);
          swapFull(job);
        })
        .catch(function (e) {
          if (job.dead || fullJob !== job || (e && e.name === "AbortError"))
            return;
          if (++job.tries <= 3) {
            setTimeout(run, 1200 * job.tries);
            return;
          }
          fullJob = null;
          hdShow(false);
        });
    }
    run();
    return job;
  }
  function swapTo(u, my, cb, bad) {
    function put() {
      var wait = Math.max(0, outUntil - Date.now());
      setTimeout(function () {
        if (my !== loadSeq || destroyed) return;
        img.onload = function () {
          if (my !== loadSeq || destroyed) return;
          cb();
        };
        img.onerror = function () {
          if (my === loadSeq && !destroyed) bad();
        };
        img.src = u;
      }, wait);
    }
    var pre = new Image();
    pre.onerror = put;
    pre.src = u;
    if (pre.decode) pre.decode().then(put, put);
    else pre.onload = put;
  }
  function show(i, dir, fromX) {
    idx = i;
    var name = list[idx] || nm;
    vPath = cur ? cur + "/" + name : name;
    gid("vtitle").textContent = name;
    labels();
    var my = ++loadSeq;
    if (ctrl) {
      try {
        ctrl.abort();
      } catch (e) {}
      ctrl = null;
    }
    dropFullPre();
    revoke();
    clearTimeout(spinT);
    spin.classList.remove("show");
    pld.stop();
    pld.start();
    spinT = setTimeout(function () {
      if (!destroyed && my === loadSeq) spin.classList.add("show");
    }, 200);
    err.classList.remove("show");
    goDir = dir || 0;
    if (outAnim) {
      try {
        outAnim.cancel();
      } catch (e) {}
      outAnim = null;
    }
    outUntil = 0;
    if (img.style.opacity === "1" && img.animate) {
      outUntil = Date.now() + 170;
      fromX = fromX || 0;
      outAnim = img.animate(
        [
          { opacity: 1, translate: fromX + "px 0" },
          { opacity: 0, translate: fromX - goDir * 30 + "px 0" },
        ],
        { duration: 170, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" },
      );
      var oa = outAnim;
      oa.onfinish = function () {
        img.style.opacity = "0";
        try {
          oa.cancel();
        } catch (e) {}
        if (outAnim === oa) outAnim = null;
      };
    } else img.style.opacity = "0";
    st.rot = 0;
    st.dragX = 0;
    st.preview = false;
    ctrl = window.AbortController ? new AbortController() : null;
    function setPct(p) {
      if (my === loadSeq && !destroyed) pld.set(p);
    }
    function fatal() {
      clearTimeout(spinT);
      spin.classList.remove("show");
      pld.stop();
      if (typeof _hbOk !== "undefined" && !_hbOk) return;
      vwErr(
        err,
        "Can't open this image",
        "The browser couldn't load or decode it.",
      );
    }
    function showBlobLike(u, isBlob) {
      swapTo(
        u,
        my,
        function () {
          sizeImg(img.naturalWidth || 1000, img.naturalHeight || 1000, 1);
          ready();
        },
        function () {
          if (isBlob) viaDirect(true);
          else fatal();
        },
      );
    }
    function viaDirect(plain) {
      if (plain || !window.fetch) {
        showBlobLike(directUrl(vPath), false);
        return;
      }
      apiFetch(directUrl(vPath), {
        priority: "high",
        signal: ctrl ? ctrl.signal : undefined,
      })
        .then(function (r) {
          if (!r.ok) throw new Error("load");
          return lpReadBlob(r, setPct);
        })
        .then(function (b) {
          if (my !== loadSeq || destroyed) return;
          blobUrl = URL.createObjectURL(b);
          showBlobLike(blobUrl, true);
        })
        .catch(function (e) {
          if (my !== loadSeq || destroyed) return;
          if (e && e.name === "AbortError") return;
          showBlobLike(directUrl(vPath), false);
        });
    }
    if (!canPreview(name)) {
      viaDirect();
      return;
    }
    measure();
    var want = Math.max(cw, ch) * Math.min(window.devicePixelRatio || 1, 2);
    prevW = Math.max(1024, Math.min(2048, Math.ceil(want / 256) * 256));
    apiFetch(previewUrl(vPath), {
      priority: "high",
      signal: ctrl ? ctrl.signal : undefined,
    })
      .then(function (r) {
        if (!r.ok) throw new Error("no preview");
        var ow = parseInt(r.headers.get("X-Orig-Width"), 10),
          oh = parseInt(r.headers.get("X-Orig-Height"), 10);
        return lpReadBlob(r, setPct).then(function (b) {
          return { b: b, ow: ow, oh: oh };
        });
      })
      .then(function (o) {
        if (my !== loadSeq || destroyed) return;
        blobUrl = URL.createObjectURL(o.b);
        swapTo(
          blobUrl,
          my,
          function () {
            var nw = img.naturalWidth,
              nh = img.naturalHeight;
            var ow = o.ow > 0 ? o.ow : nw,
              oh = o.oh > 0 ? o.oh : nh;
            st.preview = ow > nw || oh > nh;
            sizeImg(ow, oh, st.preview ? nw / ow : 1);
            ready();
          },
          function () {
            viaDirect(true);
          },
        );
      })
      .catch(function (e) {
        if (my !== loadSeq || destroyed) return;
        if (e && e.name === "AbortError") return;
        viaDirect();
      });
  }

  function go(d, fromX) {
    if (!d) return;
    var i = idx + d;
    if (i < 0 || i >= list.length) {
      st.dragX = 0;
      apply(true);
      return;
    }
    show(i, d, fromX);
  }
  function rotate() {
    st.rot += 90;
    calcFit();
    resetFit(true);
  }
  function actualOrFit() {
    if (Math.abs(st.s - 1) < 0.02 || st.s > 1) resetFit(true);
    else zoomAt(Math.min(1, maxS()), 0, 0, true);
  }

  var ptrs = {},
    pinch = null,
    drag = null;
  function ptList() {
    return Object.keys(ptrs).map(function (k) {
      return ptrs[k];
    });
  }
  on(stage, "pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    try {
      stage.setPointerCapture(e.pointerId);
    } catch (x) {}
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    var p = ptList();
    if (p.length === 2) {
      var r0 = rel((p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
      pinch = {
        d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1,
        s: st.s,
        mx: r0.x,
        my: r0.y,
        tx: st.tx,
        ty: st.ty,
      };
      drag = null;
      st.dragX = 0;
    } else if (p.length === 1) {
      drag = {
        x0: e.clientX,
        y0: e.clientY,
        tx: st.tx,
        ty: st.ty,
        t: Date.now(),
        moved: false,
      };
    }
    stage.classList.add("grab");
  });
  on(stage, "pointermove", function (e) {
    if (!ptrs[e.pointerId]) return;
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    var p = ptList();
    if (pinch && p.length === 2) {
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      var m = rel((p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
      var ns = Math.max(
          st.fit * 0.7,
          Math.min(maxS() * 1.2, (pinch.s * d) / pinch.d),
        ),
        r = ns / pinch.s;
      st.s = ns;
      st.tx = m.x - (pinch.mx - pinch.tx) * r;
      st.ty = m.y - (pinch.my - pinch.ty) * r;
      apply(false);
    } else if (drag) {
      var dx = e.clientX - drag.x0,
        dy = e.clientY - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) > 7) drag.moved = true;
      if (!drag.moved) return;
      if (isFit()) {
        st.dragX = dx;
      } else {
        st.tx = drag.tx + dx;
        st.ty = drag.ty + dy;
        clampPan();
      }
      apply(false);
    }
  });
  function endPtr(e) {
    if (!ptrs[e.pointerId]) return;
    delete ptrs[e.pointerId];
    stage.classList.remove("grab");
    if (pinch) {
      if (ptList().length < 2) {
        pinch = null;
        if (st.s < st.fit) st.s = st.fit;
        if (st.s > maxS()) st.s = maxS();
        clampPan();
        apply(true);
      }
      drag = null;
      return;
    }
    if (!drag) return;
    var d = drag;
    drag = null;
    var dt = Date.now() - d.t;
    if (!d.moved) {
      if (e.type === "pointercancel") return;
      var now = Date.now(),
        r = rel(e.clientX, e.clientY);
      var touch = e.pointerType === "touch";
      if (
        now - lastTap < 300 &&
        Math.hypot(r.x - lastTapPos.x, r.y - lastTapPos.y) < 40
      ) {
        clearTimeout(tapT);
        lastTap = 0;
        if (!isFit()) resetFit(true);
        else
          zoomAt(Math.min(maxS(), Math.max(st.fit * 2.5, 1)), r.x, r.y, true);
      } else {
        lastTap = now;
        lastTapPos = r;
        if (touch)
          tapT = setTimeout(function () {
            viewer.classList.toggle("idle");
          }, 280);
      }
      return;
    }
    if (isFit() && st.dragX) {
      var dx = st.dragX,
        flick = Math.abs(dx) > 40 && dt < 260;
      st.dragX = 0;
      if (Math.abs(dx) > Math.min(110, cw * 0.22) || flick) {
        var tgt = idx + (dx < 0 ? 1 : -1);
        if (tgt >= 0 && tgt < list.length) {
          if (applyRaf) {
            cancelAnimationFrame(applyRaf);
            applyRaf = 0;
          }
          applyAnim = false;
          flushApply();
          go(dx < 0 ? 1 : -1, dx);
        } else apply(true);
      } else apply(true);
    }
  }
  on(stage, "pointerup", endPtr);
  on(stage, "pointercancel", endPtr);
  on(
    stage,
    "wheel",
    function (e) {
      e.preventDefault();
      var r = rel(e.clientX, e.clientY),
        k = e.ctrlKey ? 0.012 : 0.0018;
      zoomAt(st.s * Math.exp(-e.deltaY * k), r.x, r.y, false);
    },
    { passive: false },
  );

  on(root, "click", function (e) {
    var b = e.target.closest("button[data-a]");
    if (!b) return;
    var a = b.getAttribute("data-a");
    if (a === "prev") go(-1);
    else if (a === "next") go(1);
    else if (a === "in") zoomAt(st.s * 1.35, 0, 0, true);
    else if (a === "out") zoomAt(st.s / 1.35, 0, 0, true);
    else if (a === "fit") actualOrFit();
    else if (a === "rot") rotate();
    else if (a === "props") showProps([vPath]);
    else if (a === "fs") vwToggleFs();
    b.blur();
  });
  on(document, "fullscreenchange", function () {
    q('[data-a="fs"] i').className =
      "bi " + (vwFsEl() ? "bi-fullscreen-exit" : "bi-fullscreen");
    setTimeout(onResize, 60);
  });
  on(document, "keydown", function (e) {
    if (_propHist || e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key,
      h = true;
    if (k === "ArrowLeft") go(-1);
    else if (k === "ArrowRight") go(1);
    else if (k === "+" || k === "=") zoomAt(st.s * 1.35, 0, 0, true);
    else if (k === "-" || k === "_") zoomAt(st.s / 1.35, 0, 0, true);
    else if (k === "0") resetFit(true);
    else if (k === "1") actualOrFit();
    else if (k === "r" || k === "R") rotate();
    else if (k === "f" || k === "F") vwToggleFs();
    else if (k === "i" || k === "I") showProps([vPath]);
    else if (k === "Home") go(-idx);
    else if (k === "End") go(list.length - 1 - idx);
    else h = false;
    if (h) e.preventDefault();
  });
  function onResize() {
    var was = isFit();
    measure();
    calcFit();
    if (was) resetFit(false);
    else {
      st.s = Math.max(st.fit, Math.min(maxS(), st.s));
      clampPan();
      apply(false);
    }
  }
  var offSize = vwSizeClasses(root, function () {
    if (st.nw) onResize();
    else measure();
  });

  show(idx);
  _vwApi = {
    kind: "img",
    remove: function (name) {
      var i = list.indexOf(name);
      if (i < 0) return null;
      if (list.length < 2) return { at: i, empty: true };
      list.splice(i, 1);
      if (i === idx) {
        var n = Math.min(i, list.length - 1);
        show(n, n >= i ? 1 : -1);
      } else {
        if (i < idx) idx--;
        labels();
      }
      return { at: i };
    },
    restore: function (name, at) {
      if (list.indexOf(name) >= 0) return;
      at = Math.max(0, Math.min(at, list.length));
      var d = at > idx ? 1 : -1;
      list.splice(at, 0, name);
      show(at, d);
    },
  };

  return function destroy() {
    propsHome.insertBefore(props, propsNext);
    destroyed = true;
    loadSeq++;
    pld.stop();
    clearTimeout(tapT);
    clearTimeout(wcT);
    clearTimeout(lblT);
    if (applyRaf) cancelAnimationFrame(applyRaf);
    if (ctrl) {
      try {
        ctrl.abort();
      } catch (e) {}
    }
    vwOff(listeners);
    offSize();
    img.onload = img.onerror = null;
    img.removeAttribute("src");
    dropFullPre();
    revoke();
  };
}

var PDFJS_VER = "3.11.174";
var _pdfLibP = null;
function pdLoadLib() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (_pdfLibP) return _pdfLibP;
  _pdfLibP = new Promise(function (res, rej) {
    var base = "/assets/pdfjs/";
    var s = document.createElement("script");
    s.src = base + "pdf.min.js";
    s.onload = function () {
      if (!window.pdfjsLib) {
        rej(new Error("pdf.js missing"));
        return;
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        base + "pdf.worker.min.js";
      res(window.pdfjsLib);
    };
    s.onerror = function () {
      _pdfLibP = null;
      rej(new Error("Couldn't load PDF engine (offline?)"));
    };
    document.head.appendChild(s);
  });
  return _pdfLibP;
}

function pdOpen(nm, body, url) {
  var viewer = gid("viewer");
  var path = vPath;
  var root = document.createElement("div");
  root.className = "pd";
  root.innerHTML =
    '<div class="pd-scroll" tabindex="0"><div class="pd-pages"></div></div>' +
    '<div class="pd-loading"><div class="lp-spin show" data-pct="0%"></div></div>' +
    '<div class="lp-err"></div>' +
    '<div class="fbar pd-bar">' +
    '<button class="lp-b" data-a="out" title="Zoom out (-)"><i class="bi bi-zoom-out"></i></button>' +
    '<button class="lp-b pd-zoom" data-a="reset" title="Tap to reset zoom (0)">100%</button>' +
    '<button class="lp-b" data-a="in" title="Zoom in (+)"><i class="bi bi-zoom-in"></i></button>' +
    '<button class="lp-b" data-a="rot" title="Rotate pages (R)"><i class="bi bi-arrow-clockwise"></i></button>' +
    '<span class="fbar-sep"></span>' +
    '<button class="lp-b" data-a="pprev" title="Previous page"><i class="bi bi-chevron-up"></i></button>' +
    '<input class="pd-pg" type="number" min="1" value="1" aria-label="Page number">' +
    '<span class="pd-tot">/ 1</span>' +
    '<button class="lp-b" data-a="pnext" title="Next page"><i class="bi bi-chevron-down"></i></button>' +
    "</div>";
  body.appendChild(root);

  function q(s) {
    return root.querySelector(s);
  }
  var scroller = q(".pd-scroll"),
    pagesEl = q(".pd-pages"),
    loading = q(".pd-loading"),
    err = q(".lp-err");
  var zoomLbl = q(".pd-zoom"),
    pgIn = q(".pd-pg"),
    totLbl = q(".pd-tot");
  var listeners = [],
    destroyed = false;
  function on(t, ev, fn, o) {
    vwOn(listeners, t, ev, fn, o);
  }
  var S = {
    doc: null,
    n: 0,
    pw: 612,
    ph: 792,
    sizes: [],
    els: [],
    fit: 1,
    mult: 1,
    scale: 1,
    gen: 0,
    io: null,
    tasks: {},
    vis: {},
    rot: 0,
    queue: [],
    inq: {},
    active: 0,
  };
  try {
    S.rot =
      (((parseInt(localStorage.getItem("leo_pdfrot:" + path), 10) || 0) % 360) +
        360) %
      360;
  } catch (e) {}
  var renderT = 0,
    pageRaf = 0,
    curPage = 1,
    rotT = 0,
    Z = null,
    zoomT = 0;

  var PERF = false,
    perfEl = null,
    perfV = {};
  try {
    var pm = /[?&]pdperf=([01])/.exec(location.search);
    if (pm) localStorage.setItem("leo_pdperf", pm[1]);
    PERF = localStorage.getItem("leo_pdperf") === "1";
  } catch (e) {}
  function perf(k, v) {
    if (!PERF) return;
    if (!perfEl) {
      perfEl = document.createElement("div");
      perfEl.style.cssText =
        "position:absolute;left:6px;top:calc(6px + env(safe-area-inset-top,0px));z-index:9;padding:4px 7px;border-radius:6px;background:rgba(0,0,0,.78);color:#7dd3fc;font:10px/1.4 'DM Mono',monospace;white-space:pre;pointer-events:none";
      root.appendChild(perfEl);
    }
    perfV[k] = v;
    perfEl.textContent = Object.keys(perfV)
      .map(function (x) {
        return x + ": " + perfV[x];
      })
      .join("\n");
  }

  function vpOf(page, scale) {
    return page.getViewport({
      scale: scale,
      rotation: (page.rotate + S.rot) % 360,
    });
  }
  function clampM(m) {
    return Math.max(0.25, Math.min(5, m));
  }
  function pad() {
    return scroller.clientWidth < 500 ? 6 : 16;
  }
  function layout() {
    S.fit = Math.max(0.05, (scroller.clientWidth - 2 * pad()) / S.pw);
    S.scale = S.fit * S.mult;
    pagesEl.style.setProperty("--pw", S.pw);
    pagesEl.style.setProperty("--ph", S.ph);
    pagesEl.style.setProperty("--k", S.scale);
    pagesEl.style.paddingLeft = pagesEl.style.paddingRight = pad() + "px";
    if (!Z) zoomLbl.textContent = Math.round(S.mult * 100) + "%";
  }
  function setPageSize(i) {
    var el = S.els[i],
      sz = S.sizes[i];
    if (!sz || (Math.abs(sz[0] - S.pw) < 0.5 && Math.abs(sz[1] - S.ph) < 0.5)) {
      el.style.removeProperty("--pw");
      el.style.removeProperty("--ph");
    } else {
      el.style.setProperty("--pw", sz[0]);
      el.style.setProperty("--ph", sz[1]);
    }
  }

  var COARSE = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  var TILE_PAD = COARSE ? 0.4 : 0.5,
    COVER_PAD = COARSE ? 0.15 : 0.25;
  function curKey() {
    return (
      S.scale.toFixed(4) + "@" + (window.devicePixelRatio || 1) + "r" + S.rot
    );
  }
  function release(i) {
    var el = S.els[i];
    if (S.tasks[i]) {
      try {
        S.tasks[i].cancel();
      } catch (e) {}
      delete S.tasks[i];
    }
    if (S.inq[i]) {
      delete S.inq[i];
      S.queue = S.queue.filter(function (x) {
        return x !== i;
      });
    }
    if (el._cv) {
      el._cv.remove();
      el._cv = null;
    }
    el._key = null;
    el._tile = null;
    el.classList.remove("done");
  }

  function visRect(el, pad) {
    var sr = scroller.getBoundingClientRect(),
      er = el.getBoundingClientRect();
    var W = el.clientWidth || er.width,
      H = el.clientHeight || er.height,
      px = sr.width * pad,
      py = sr.height * pad;
    var r = {
      x0: Math.max(0, sr.left - px - er.left),
      y0: Math.max(0, sr.top - py - er.top),
      x1: Math.min(W, sr.right + px - er.left),
      y1: Math.min(H, sr.bottom + py - er.top),
    };
    if (r.y1 <= r.y0) {
      var span = Math.min(H, sr.height * (1 + 2 * pad));
      if (er.bottom <= sr.top) {
        r.y0 = H - span;
        r.y1 = H;
      } else {
        r.y0 = 0;
        r.y1 = span;
      }
    }
    if (r.x1 <= r.x0) {
      r.x0 = 0;
      r.x1 = Math.min(W, sr.width * (1 + 2 * pad));
    }
    return r;
  }
  function tileCovers(el, pad) {
    var t = el._tile;
    if (!t) return true;
    var r = visRect(el, pad);
    return (
      t.x0 <= r.x0 + 1 &&
      t.y0 <= r.y0 + 1 &&
      t.x1 >= r.x1 - 1 &&
      t.y1 >= r.y1 - 1
    );
  }
  function checkTiles() {
    for (var i = 0; i < S.n; i++) {
      var el = S.els[i];
      if (
        el._tile &&
        S.vis[i] &&
        !S.tasks[i] &&
        !S.inq[i] &&
        !tileCovers(el, COVER_PAD)
      )
        renderPage(i);
    }
  }
  function renderPage(i) {
    var el = S.els[i];
    if (
      (el._key === curKey() && tileCovers(el, COVER_PAD)) ||
      S.tasks[i] ||
      S.inq[i]
    )
      return;
    S.inq[i] = true;
    S.queue.push(i);
    pump();
  }
  function pump() {
    while (!destroyed && S.active < (COARSE ? 1 : 2) && S.queue.length) {
      var mid = scroller.scrollTop + scroller.clientHeight / 2,
        best = 0,
        bd = Infinity;
      for (var k = 0; k < S.queue.length; k++) {
        var e = S.els[S.queue[k]],
          d = Math.abs(e.offsetTop + e.offsetHeight / 2 - mid);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      var i = S.queue.splice(best, 1)[0];
      delete S.inq[i];
      if (S.vis[i]) startRender(i);
    }
  }
  function startRender(i) {
    var el = S.els[i],
      key = curKey(),
      gen = S.gen,
      ph = { cancel: function () {} },
      done = false,
      t0 = PERF ? performance.now() : 0;
    S.tasks[i] = ph;
    S.active++;
    function fin() {
      if (done) return;
      done = true;
      S.active--;
      pump();
    }
    S.doc.getPage(i + 1).then(
      function (page) {
        if (destroyed || gen !== S.gen || S.tasks[i] !== ph) {
          if (S.tasks[i] === ph) delete S.tasks[i];
          fin();
          return;
        }
        var v1 = vpOf(page, 1);
        S.sizes[i] = [v1.width, v1.height];
        setPageSize(i);
        var vc = vpOf(page, S.scale);
        var W = Math.floor(vc.width),
          H = Math.floor(vc.height);
        var dpr = window.devicePixelRatio || 1,
          CAP = COARSE ? 2.8e6 : 7e6,
          osFull = Math.min(dpr, COARSE ? 2 : 2.5);
        var cv = document.createElement("canvas"),
          task,
          tile = null;
        if (W * H * osFull * osFull <= CAP) {
          var vp = vpOf(page, S.scale * osFull);
          cv.width = Math.floor(vp.width);
          cv.height = Math.floor(vp.height);
          task = page.render({
            canvasContext: cv.getContext("2d"),
            viewport: vp,
          });
        } else {
          var rc = visRect(el, TILE_PAD);
          tile = {
            x0: Math.floor(rc.x0),
            y0: Math.floor(rc.y0),
            x1: Math.ceil(rc.x1),
            y1: Math.ceil(rc.y1),
          };
          var tw = Math.max(1, tile.x1 - tile.x0),
            th = Math.max(1, tile.y1 - tile.y0);
          var os = Math.min(
            Math.min(dpr, COARSE ? 2.5 : 3),
            Math.sqrt(CAP / (tw * th)),
          );
          var vp2 = vpOf(page, S.scale * os);
          cv.width = Math.max(1, Math.ceil(tw * os));
          cv.height = Math.max(1, Math.ceil(th * os));
          task = page.render({
            canvasContext: cv.getContext("2d"),
            viewport: vp2,
            transform: [1, 0, 0, 1, -tile.x0 * os, -tile.y0 * os],
          });
          cv.style.cssText =
            "left:" +
            (tile.x0 / W) * 100 +
            "%;top:" +
            (tile.y0 / H) * 100 +
            "%;width:" +
            (tw / W) * 100 +
            "%;height:" +
            (th / H) * 100 +
            "%;right:auto;bottom:auto";
        }
        S.tasks[i] = task;
        task.promise.then(
          function () {
            if (PERF)
              perf(
                "render",
                Math.round(performance.now() - t0) +
                  " ms  p" +
                  (i + 1) +
                  "  " +
                  ((cv.width * cv.height) / 1e6).toFixed(1) +
                  " MP" +
                  (tile ? " tile" : ""),
              );
            if (S.tasks[i] === task) delete S.tasks[i];
            if (!destroyed && gen === S.gen) {
              if (el._cv) el._cv.remove();
              el._cv = cv;
              el._key = key;
              el._tile = tile;
              el.appendChild(cv);
              el.classList.add("done");
            }
            fin();
            if (!destroyed) checkTiles();
          },
          function () {
            if (S.tasks[i] === task) delete S.tasks[i];
            fin();
          },
        );
      },
      function () {
        if (S.tasks[i] === ph) delete S.tasks[i];
        fin();
      },
    );
  }
  function rerenderVisible() {
    for (var i = 0; i < S.n; i++) {
      if (S.vis[i]) renderPage(i);
      else if (S.els[i]._cv) release(i);
    }
  }
  function cancelAll() {
    Object.keys(S.tasks).forEach(function (k) {
      try {
        S.tasks[k].cancel();
      } catch (e) {}
      delete S.tasks[k];
    });
    S.queue = [];
    S.inq = {};
  }
  function applyMult(m) {
    S.mult = m;
    S.gen++;
    cancelAll();
    layout();
    clearTimeout(renderT);
    renderT = setTimeout(rerenderVisible, 100);
  }
  function makeSnap() {
    var t0 = PERF ? performance.now() : 0;
    try {
      var cw = scroller.clientWidth,
        ch = scroller.clientHeight;
      if (!cw || !ch) return null;
      var sc = Math.min(window.devicePixelRatio || 1, 2);
      var c = document.createElement("canvas");
      c.className = "pd-snap";
      c.width = Math.round(cw * sc);
      c.height = Math.round(ch * sc);
      c.style.width = cw + "px";
      c.style.height = ch + "px";
      var g = c.getContext("2d"),
        sr = scroller.getBoundingClientRect();
      for (var i = 0; i < S.n; i++) {
        if (!S.vis[i]) continue;
        var el = S.els[i],
          er = el.getBoundingClientRect();
        if (
          er.bottom < sr.top ||
          er.top > sr.bottom ||
          er.right < sr.left ||
          er.left > sr.right
        )
          continue;
        g.fillStyle = "#fff";
        g.fillRect(
          (er.left - sr.left) * sc,
          (er.top - sr.top) * sc,
          er.width * sc,
          er.height * sc,
        );
        if (el._cv) {
          var cr = el._cv.getBoundingClientRect();
          g.drawImage(
            el._cv,
            (cr.left - sr.left) * sc,
            (cr.top - sr.top) * sc,
            cr.width * sc,
            cr.height * sc,
          );
        }
      }
      scroller.insertAdjacentElement("afterend", c);
      if (PERF) perf("snapshot", Math.round(performance.now() - t0) + " ms");
      return c;
    } catch (e) {
      return null;
    }
  }
  function zoomBegin(cx, cy, lock) {
    if (Z) return Z;
    clearTimeout(renderT);
    cancelAll();
    Z = {
      m0: S.mult,
      k: 1,
      cx: cx,
      cy: cy,
      dx: 0,
      dy: 0,
      fx: scroller.scrollLeft + cx,
      fy: scroller.scrollTop + cy,
      lock: !!lock,
      snap: makeSnap(),
    };
    if (Z.snap) {
      Z.snap.style.transformOrigin = cx + "px " + cy + "px";
      pagesEl.style.visibility = "hidden";
    } else {
      pagesEl.style.transformOrigin = Z.fx + "px " + Z.fy + "px";
      pagesEl.style.willChange = "transform";
    }
    return Z;
  }
  var zRaf = 0;
  function zoomShow() {
    if (zRaf) return;
    zRaf = requestAnimationFrame(function () {
      zRaf = 0;
      if (!Z) return;
      (Z.snap || pagesEl).style.transform =
        "translate3d(" + Z.dx + "px," + Z.dy + "px,0) scale(" + Z.k + ")";
      zoomLbl.textContent = Math.round(Z.m0 * Z.k * 100) + "%";
    });
  }
  function zoomCommit() {
    clearTimeout(zoomT);
    if (!Z) return;
    var z = Z;
    Z = null;
    var t0 = PERF ? performance.now() : 0;
    pagesEl.style.transform = "";
    pagesEl.style.transformOrigin = "";
    pagesEl.style.willChange = "";
    var m = clampM(z.m0 * z.k),
      r = m / z.m0;
    if (Math.abs(r - 1) < 0.001) {
      pagesEl.style.visibility = "";
      if (z.snap) z.snap.remove();
      zoomLbl.textContent = Math.round(S.mult * 100) + "%";
      rerenderVisible();
      return;
    }
    applyMult(m);
    scroller.scrollLeft = z.fx * r - (z.cx + z.dx);
    scroller.scrollTop = z.fy * r - (z.cy + z.dy);
    pagesEl.style.visibility = "";
    if (z.snap) z.snap.remove();
    if (PERF) {
      void pagesEl.offsetHeight;
      perf(
        "commit",
        Math.round(performance.now() - t0) + " ms  (" + S.n + " pages)",
      );
    }
  }
  function zoomStep(factor, cx, cy, smooth) {
    var z = zoomBegin(cx, cy, false);
    z.k = Math.max(0.25 / z.m0, Math.min(5 / z.m0, z.k * factor));
    if (z.snap && smooth)
      z.snap.style.transition = "transform .18s cubic-bezier(.2,.8,.2,1)";
    zoomShow();
    clearTimeout(zoomT);
    zoomT = setTimeout(zoomCommit, smooth ? 220 : 170);
  }
  function zoomTo(m, cx, cy, smooth) {
    var z = zoomBegin(cx, cy, false);
    z.k = clampM(m) / z.m0;
    if (z.snap && smooth)
      z.snap.style.transition = "transform .18s cubic-bezier(.2,.8,.2,1)";
    zoomShow();
    clearTimeout(zoomT);
    zoomT = setTimeout(zoomCommit, smooth ? 220 : 0);
  }
  function zoomMid(fn, a) {
    fn(a, scroller.clientWidth / 2, scroller.clientHeight / 2, true);
  }

  function rotate() {
    if (!S.n) return;
    zoomCommit();
    var cp = curPage,
      shown = [];
    for (var i = 0; i < S.n; i++) {
      var el = S.els[i];
      if (el._cv && S.vis[i] && !el._tile)
        shown.push([el, el._cv, el.clientWidth, el.clientHeight]);
    }
    S.rot = (S.rot + 90) % 360;
    S.sizes = S.sizes.map(function (z) {
      return z ? [z[1], z[0]] : z;
    });
    var t = S.pw;
    S.pw = S.ph;
    S.ph = t;
    for (var q = 0; q < S.n; q++) if (S.sizes[q]) setPageSize(q);
    S.mult = 1;
    S.gen++;
    cancelAll();
    for (var j = 0; j < S.n; j++) {
      if (S.vis[j] && S.els[j]._cv && !S.els[j]._tile) S.els[j]._key = null;
      else release(j);
    }
    layout();
    goPage(cp);
    shown.forEach(function (o) {
      var el = o[0],
        cv = o[1],
        ow = o[2],
        oh = o[3],
        sc = el.clientWidth / (oh || 1);
      cv.style.cssText =
        "position:absolute;left:50%;top:50%;right:auto;bottom:auto;width:" +
        ow * sc +
        "px;height:" +
        oh * sc +
        "px;transform:translate(-50%,-50%) rotate(90deg)";
    });
    clearTimeout(rotT);
    rotT = setTimeout(rerenderVisible, 60);
    try {
      if (S.rot) localStorage.setItem("leo_pdfrot:" + path, String(S.rot));
      else localStorage.removeItem("leo_pdfrot:" + path);
    } catch (e) {}
  }

  function goPage(n) {
    n = Math.max(1, Math.min(S.n, n | 0));
    scroller.scrollTop = Math.max(0, S.els[n - 1].offsetTop - 8);
    setCur(n);
  }
  function setCur(n) {
    curPage = n;
    if (document.activeElement !== pgIn) pgIn.value = n;
  }
  function detectPage() {
    pageRaf = 0;
    if (!S.n) return;
    var y = scroller.scrollTop + scroller.clientHeight * 0.35,
      lo = 0,
      hi = S.n - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (S.els[mid].offsetTop <= y) lo = mid;
      else hi = mid - 1;
    }
    setCur(lo + 1);
    checkTiles();
  }

  function build() {
    totLbl.textContent = "/ " + S.n;
    pgIn.max = S.n;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < S.n; i++) {
      var el = document.createElement("div");
      el.className = "pd-page";
      el._i = i;
      S.els.push(el);
      frag.appendChild(el);
    }
    pagesEl.appendChild(frag);
    layout();
    setPageSize(0);
    S.io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          var i = en.target._i;
          S.vis[i] = en.isIntersecting;
          if (en.isIntersecting) renderPage(i);
          else if (en.target._cv || S.tasks[i]) release(i);
        });
      },
      { root: scroller, rootMargin: COARSE ? "350px 0px" : "700px 0px" },
    );
    S.els.forEach(function (el) {
      S.io.observe(el);
    });
    loading.style.display = "none";
    dld.stop();
    gid("vbody").classList.remove("loading");
  }

  var pzd = null;
  function tpoint(e) {
    var a = e.touches[0],
      b = e.touches[1],
      r = scroller.getBoundingClientRect();
    return {
      d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
      x: (a.clientX + b.clientX) / 2 - r.left,
      y: (a.clientY + b.clientY) / 2 - r.top,
    };
  }
  on(
    scroller,
    "touchstart",
    function (e) {
      if (e.touches.length !== 2 || !S.n) return;
      zoomCommit();
      var p = tpoint(e);
      pzd = { d0: p.d, x0: p.x, y0: p.y };
      zoomBegin(p.x, p.y, true);
    },
    { passive: true },
  );
  on(
    scroller,
    "touchmove",
    function (e) {
      if (!pzd || !Z || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      var p = tpoint(e);
      Z.k = Math.max(0.25 / Z.m0, Math.min(5 / Z.m0, p.d / pzd.d0));
      Z.dx = p.x - pzd.x0;
      Z.dy = p.y - pzd.y0;
      zoomShow();
    },
    { passive: false },
  );
  function endPinch() {
    if (!pzd) return;
    pzd = null;
    zoomCommit();
  }
  on(scroller, "touchend", function (e) {
    if (pzd && e.touches.length < 2) endPinch();
  });
  on(scroller, "touchcancel", endPinch);

  on(
    scroller,
    "scroll",
    function () {
      if (!pageRaf) pageRaf = requestAnimationFrame(detectPage);
    },
    { passive: true },
  );
  on(
    scroller,
    "wheel",
    function (e) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      var r = scroller.getBoundingClientRect();
      zoomStep(
        Math.exp(-e.deltaY * 0.01),
        e.clientX - r.left,
        e.clientY - r.top,
      );
    },
    { passive: false },
  );
  on(root, "click", function (e) {
    var b = e.target.closest("button[data-a]");
    if (!b) return;
    var a = b.getAttribute("data-a");
    if (a === "in") zoomMid(zoomStep, 1.25);
    else if (a === "out") zoomMid(zoomStep, 1 / 1.25);
    else if (a === "reset") zoomMid(zoomTo, 1);
    else if (a === "rot") rotate();
    else if (a === "pprev") goPage(curPage - 1);
    else if (a === "pnext") goPage(curPage + 1);
    b.blur();
  });
  on(pgIn, "keydown", function (e) {
    if (e.key === "Enter") {
      goPage(parseInt(pgIn.value, 10) || 1);
      pgIn.blur();
      scroller.focus();
    }
    e.stopPropagation();
  });
  on(pgIn, "change", function () {
    goPage(parseInt(pgIn.value, 10) || 1);
  });
  on(document, "keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var tg = e.target;
    if (tg && tg.tagName === "INPUT") return;
    var k = e.key,
      h = true;
    if (k === "+" || k === "=") zoomMid(zoomStep, 1.25);
    else if (k === "-" || k === "_") zoomMid(zoomStep, 1 / 1.25);
    else if (k === "0") zoomMid(zoomTo, 1);
    else if (k === "r" || k === "R") rotate();
    else if (k === "Home") scroller.scrollTop = 0;
    else if (k === "End") scroller.scrollTop = scroller.scrollHeight;
    else if (k === "ArrowRight" || k === "n") goPage(curPage + 1);
    else if (k === "ArrowLeft" || k === "p") goPage(curPage - 1);
    else h = false;
    if (h) e.preventDefault();
  });
  var lastW = 0;
  var offSize = vwSizeClasses(root, function () {
    var w = scroller.clientWidth;
    if (S.n && w && Math.abs(w - lastW) > 2) {
      lastW = w;
      S.gen++;
      layout();
      clearTimeout(renderT);
      renderT = setTimeout(rerenderVisible, 160);
    }
    lastW = w;
  });

  function fallback(msg) {
    loading.style.display = "none";
    dld.stop();
    scroller.style.display = "none";
    q(".pd-bar").style.display = "none";
    var f = document.createElement("iframe");
    f.className = "pd-frame";
    f.src = url;
    root.appendChild(f);
    gid("vbody").classList.remove("loading");
    toast(msg + " — using the browser's viewer", "er");
  }

  var dld = lpLoader(loading.querySelector(".lp-spin"));
  dld.start();
  pdLoadLib()
    .then(function (lib) {
      var task = lib.getDocument({
        url: url,
        isEvalSupported: false,
        disableAutoFetch: true,
        rangeChunkSize: 1 << 20,
      });
      task.onProgress = function (p) {
        if (p && p.total) {
          var pc = Math.min(99, Math.round((p.loaded / p.total) * 100));
          dld.set(pc);
        }
      };
      task.onPassword = function (cb, reason) {
        var pw = window.prompt(
          reason === 2
            ? "Wrong password. Try again:"
            : "This PDF is password protected:",
        );
        if (pw === null) {
          loading.style.display = "none";
          dld.stop();
          vwErr(err, "Password required", "This PDF is locked.");
        } else cb(pw);
      };
      return task.promise;
    })
    .then(function (doc) {
      if (destroyed) {
        try {
          doc.destroy();
        } catch (e) {}
        return;
      }
      S.doc = doc;
      S.n = doc.numPages;
      return doc.getPage(1).then(function (p1) {
        var v = vpOf(p1, 1);
        S.pw = v.width;
        S.ph = v.height;
        S.sizes[0] = [v.width, v.height];
        build();
      });
    })
    .catch(function (e) {
      if (destroyed) return;
      var m = e && e.message ? e.message : "Couldn't open PDF";
      if (/offline|Couldn't load PDF engine|pdf\.js missing/i.test(m))
        fallback(m);
      else {
        loading.style.display = "none";
        dld.stop();
        vwErr(err, "Can't open this PDF", esc(m));
      }
    });
  try {
    scroller.focus({ preventScroll: true });
  } catch (e) {}

  return function destroy() {
    destroyed = true;
    S.gen++;
    dld.stop();
    clearTimeout(renderT);
    clearTimeout(rotT);
    clearTimeout(zoomT);
    if (pageRaf) cancelAnimationFrame(pageRaf);
    vwOff(listeners);
    offSize();
    if (S.io) S.io.disconnect();
    cancelAll();
    if (S.doc) {
      try {
        S.doc.destroy();
      } catch (e) {}
    }
  };
}

var AP_META = {},
  AP_PEND = {},
  _apBatch = [],
  _apBatchT = 0,
  _apFlight = false;
var AP_BAD = {},
  AP_HOOK = null;
function apNotify() {
  if (AP_HOOK) {
    try {
      AP_HOOK();
    } catch (e) {}
  }
}
function apPost(paths) {
  return apiFetch(api("/api/audiometa"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths: paths }),
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      return (d && d.meta) || {};
    });
}
function apFetchMeta(path, urgent) {
  if (AP_META[path]) return Promise.resolve(AP_META[path]);
  if (AP_PEND[path]) return AP_PEND[path];
  var p;
  if (urgent) {
    p = apPost([path]).then(
      function (m) {
        if (m[path]) AP_META[path] = m[path];
        delete AP_PEND[path];
        apNotify();
        return AP_META[path] || {};
      },
      function () {
        delete AP_PEND[path];
        return {};
      },
    );
  } else {
    p = new Promise(function (res) {
      _apBatch.push({ path: path, res: res });
      if (!_apBatchT && !_apFlight) _apBatchT = setTimeout(apFlush, 25);
    });
  }
  AP_PEND[path] = p;
  return p;
}
function apFlush() {
  _apBatchT = 0;
  if (_apFlight || !_apBatch.length) return;
  var items = _apBatch.splice(0, 40);
  _apFlight = true;
  function done() {
    _apFlight = false;
    if (_apBatch.length) _apBatchT = setTimeout(apFlush, 10);
  }
  apPost(
    items.map(function (i) {
      return i.path;
    }),
  ).then(
    function (m) {
      items.forEach(function (it) {
        if (m[it.path]) AP_META[it.path] = m[it.path];
        delete AP_PEND[it.path];
        it.res(AP_META[it.path] || {});
      });
      done();
      apNotify();
    },
    function () {
      items.forEach(function (it) {
        delete AP_PEND[it.path];
        it.res({});
      });
      done();
    },
  );
}
function apBlurUrl(img) {
  try {
    var W = 96,
      H = 96,
      m = 10,
      c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    var x = c.getContext("2d");
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = "high";
    if ("filter" in x) {
      x.filter = "blur(7px)";
      x.drawImage(img, -m, -m, W + 2 * m, H + 2 * m);
      x.filter = "none";
    } else {
      var t = document.createElement("canvas");
      t.width = t.height = 12;
      var tx = t.getContext("2d");
      tx.imageSmoothingQuality = "high";
      tx.drawImage(img, 0, 0, 12, 12);
      x.drawImage(t, -m, -m, W + 2 * m, H + 2 * m);
    }
    var u = document.createElement("canvas");
    u.width = u.height = 8;
    var ux = u.getContext("2d");
    ux.imageSmoothingEnabled = true;
    ux.imageSmoothingQuality = "high";
    ux.drawImage(img, 0, 0, 8, 8);
    x.globalCompositeOperation = "destination-over";
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = "high";
    x.drawImage(u, -m, -m, W + 2 * m, H + 2 * m);
    x.globalCompositeOperation = "source-over";
    return c.toDataURL("image/jpeg", 0.85);
  } catch (e) {
    return img.src;
  }
}
var AP_FULL_W = 1200;
function apFullUrl(path) {
  return api(
    "/api/cover?full=1&w=" +
      AP_FULL_W +
      "&path=" +
      encodeURIComponent(path) +
      fvq(path),
  );
}
function apCoverUrl(path, w) {
  return api(
    "/api/cover?w=" +
      (w || 600) +
      "&path=" +
      encodeURIComponent(path) +
      fvq(path),
  );
}
function apNorm(s) {
  try {
    return String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  } catch (e) {
    return String(s || "").toLowerCase();
  }
}

function apOpen(nm, body) {
  var root = document.createElement("div");
  root.className = "ap";
  root.innerHTML =
    '<div class="ap-bgs"></div>' +
    '<div class="ap-scroll"><div class="ap-main">' +
    '<div class="ap-artbox"><div class="ap-art"><div class="ap-disc"><i class="bi bi-music-note-beamed"></i></div><div class="ap-imgs"></div>' +
    '<div class="ap-eq"><i></i><i></i><i></i><i></i><i></i></div></div></div>' +
    '<div class="ap-info"><div class="ap-title"></div><div class="ap-artist"></div><div class="ap-album"></div></div>' +
    '<div class="ap-seekrow"><span class="ap-cur">0:00</span>' +
    '<div class="lp-seek"><div class="lp-track"><div class="lp-buf"></div><div class="lp-prog"></div></div><div class="lp-knob"></div><div class="lp-tip">0:00</div></div>' +
    '<span class="ap-tot">--:--</span></div>' +
    '<div class="ap-ctl">' +
    '<button class="lp-b" data-a="shuf" title="Shuffle (S)"><i class="bi bi-shuffle"></i></button>' +
    '<button class="lp-b" data-a="prev" title="Previous (P)"><i class="bi bi-skip-start-fill"></i></button>' +
    '<button class="lp-b lp-play" data-a="play" title="Play / Pause (Space)"><i class="bi bi-play-fill"></i></button>' +
    '<button class="lp-b" data-a="next" title="Next (N)"><i class="bi bi-skip-end-fill"></i></button>' +
    '<button class="lp-b" data-a="rep" title="Repeat (R)"><i class="bi bi-repeat"></i></button></div>' +
    '<div class="ap-ctl2">' +
    '<span class="lp-volwrap ap-volwrap">' +
    '<button class="lp-b" data-a="mute" title="Mute (M)"><i class="bi bi-volume-up-fill"></i></button>' +
    '<div class="lp-volpop"><input class="lp-vol ap-vol" type="range" min="0" max="1" step="0.02" value="1" aria-label="Volume"></div></span>' +
    '<button class="lp-b lp-txt" data-a="speed" title="Speed">1x</button>' +
    '<button class="lp-b" data-a="props" title="Properties"><i class="bi bi-info-circle"></i></button>' +
    '<button class="lp-b ap-lbtn" data-a="lyrics" title="Lyrics (L)" aria-label="Lyrics" aria-pressed="false" tabindex="-1"><i class="bi bi-music-note-list"></i></button>' +
    '<button class="lp-b ap-sbtn" data-a="search" title="Search songs ( / )"><i class="bi bi-search"></i></button></div>' +
    "</div>" +
    '<div class="ap-listwrap">' +
    '<div class="ap-search"><div class="ap-sclip"><div class="ap-sin"><label class="ap-sbox"><i class="bi bi-search"></i>' +
    '<input type="search" placeholder="Search songs, artists, albums" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Search songs">' +
    '<span class="ap-scount"></span>' +
    '<button class="ap-sclr" type="button" title="Clear"><i class="bi bi-x-lg"></i></button></label></div></div></div>' +
    '<div class="ap-list"></div>' +
    '<div class="ap-empty"><i class="bi bi-search"></i>No songs match your search</div>' +
    "</div>" +
    '<div class="ap-lyr" aria-hidden="true"><div class="ap-lscroll"><div class="ap-lines"></div></div></div>' +
    "</div>" +
    '<div class="ap-topwrap"><button class="ap-top" title="Back to top" aria-label="Back to top"><i class="bi bi-arrow-up"></i></button></div>' +
    '<audio preload="auto"></audio>';
  body.appendChild(root);
  gid("viewer").classList.add("aud");
  document.body.classList.add("ap-open");
  gid("vbody").classList.remove("loading");

  function q(s) {
    return root.querySelector(s);
  }
  var au = q("audio"),
    listEl = q(".ap-list"),
    seek = q(".lp-seek"),
    scroller = q(".ap-scroll"),
    main = q(".ap-main");
  var prog = q(".lp-prog"),
    buf = q(".lp-buf"),
    knob = q(".lp-knob"),
    volEl = q(".ap-vol"),
    topBtn = q(".ap-top");
  var imgsEl = q(".ap-imgs"),
    bgsEl = q(".ap-bgs"),
    artEl = q(".ap-art");
  var bglEl = document.createElement("div");
  bglEl.className = "ap-bgl";
  bgsEl.insertBefore(bglEl, bgsEl.firstChild);
  var bgMaxH = 0,
    bgW = 0;
  function bgPin() {
    var h = root.clientHeight,
      w = root.clientWidth;
    if (!h || !w) return;
    if (w !== bgW) {
      bgW = w;
      bgMaxH = 0;
    }
    if (h > bgMaxH) bgMaxH = h;
    bgsEl.style.bottom = "auto";
    bgsEl.style.height = bgMaxH + "px";
  }
  var vhMax = 0,
    vhW = 0;
  function vhPin() {
    var h = window.innerHeight,
      w = window.innerWidth;
    if (!h || !w) return;
    if (w !== vhW) {
      vhW = w;
      vhMax = 0;
    }
    if (h > vhMax) vhMax = h;
    root.style.setProperty("--aph", vhMax + "px");
  }
  vhPin();
  bgPin();
  if (window.ResizeObserver) {
    try {
      new ResizeObserver(function () {
        bgPin();
        vhPin();
      }).observe(root);
    } catch (e) {}
  }
  window.addEventListener("resize", function () {
    bgPin();
    vhPin();
  });
  var titleEl = q(".ap-title"),
    artistEl = q(".ap-artist"),
    albumEl = q(".ap-album");
  var searchBar = q(".ap-search"),
    searchIn = q(".ap-search input"),
    searchCount = q(".ap-scount"),
    emptyEl = q(".ap-empty"),
    wrapEl = q(".ap-listwrap");
  var listeners = [],
    destroyed = false,
    seq = 0,
    io = null,
    loadT = 0,
    filterT = 0,
    allMetaAsked = false;
  function on(t, ev, fn, o) {
    vwOn(listeners, t, ev, fn, o);
  }
  var list = sortedView(all)
    .filter(function (f) {
      return !f.is_dir && isAud(f.name);
    })
    .map(function (f) {
      return f.name;
    });
  if (list.indexOf(nm) < 0) list.unshift(nm);
  var idx = Math.max(0, list.indexOf(nm));
  var shuffle = false,
    repeat = 0;
  var pend = false;
  function fp(i) {
    return cur ? cur + "/" + list[i] : list[i];
  }
  function base(n) {
    return n.replace(/\.[^.]+$/, "");
  }
  var musicRate = 1,
    musicPlan = null,
    musicURL = "",
    musicMode = "",
    musicBase = 0,
    musicChoices = [],
    musicResume = 0,
    musicNative = false;
  function propSync() {
    if (typeof refreshPropFlow === "function") refreshPropFlow();
  }
  var musicBeat = 0,
    musicTimer = 0,
    musicAttempt = 0,
    failedMusic = new Set(),
    blocked = null;
  function dur() {
    return musicURL
      ? musicPlan.duration
      : isFinite(au.duration)
        ? au.duration
        : 0;
  }
  function musicTime() {
    return musicBase + (au.currentTime || 0);
  }
  function stopMusicStream() {
    musicAttempt++;
    clearInterval(musicBeat);
    clearTimeout(musicTimer);
    lpAudioControl(musicURL, "stop");
    musicURL = "";
  }
  function playMusicSource(url, play) {
    au.src = api(url);
    au.defaultPlaybackRate = musicRate;
    au.playbackRate = musicRate;
    try {
      au.preservesPitch = true;
      au.mozPreservesPitch = true;
      au.webkitPreservesPitch = true;
    } catch (e) {}
    if (play) {
      var promise = au.play();
      if (promise)
        promise.catch(function (e) {
          if (e && e.name === "NotAllowedError") {
            pend = false;
            loadSync();
          }
        });
    }
  }
  function streamMusic(mode, target, play) {
    var tr = musicPlan && musicPlan.audio && musicPlan.audio[0];
    if (tr && tr.rate > 96000 && /flac/.test(mode)) lpOutputStage(au);
    stopMusicStream();
    musicMode = mode;
    musicBase = target;
    musicNative = false;
    musicURL = lpAudioStream(fp(idx), 0, musicPlan.version, mode, target);
    var mine = musicAttempt;
    propSync();
    musicBeat = setInterval(function () {
      if (musicURL)
        lpAudioClock(musicURL, au, lpBufferedAt(au, au.currentTime));
    }, 3500);
    musicTimer = setTimeout(function () {
      if (mine === musicAttempt && au.readyState < 2)
        musicFailed("Audio loading timed out.");
    }, 30000);
    if (mode.indexOf("copy-") === 0) {
      var url = musicURL;
      au.addEventListener(
        "loadedmetadata",
        function () {
          if (url === musicURL)
            lpAudioOrigin(url, function (origin) {
              if (url === musicURL) musicBase = origin;
            }).catch(function () {});
        },
        { once: true },
      );
    }
    playMusicSource(musicURL, play);
  }
  window.propExtraFor = function (it) {
    if (
      destroyed ||
      !it ||
      !it.audio ||
      it.name !== list[idx] ||
      blocked ||
      failedMusic.has(fp(idx))
    )
      return "";
    var a = it.audio,
      mode = musicURL ? musicMode : "";
    if (!musicURL && !musicNative)
      return lpPropFlow(a, { kind: "pending", family: "" });
    return lpPropFlow(a, lpOutput(a, mode, true));
  };
  function musicProps() {
    showProps([fp(idx)]);
  }
  function musicSeek(t) {
    t = Math.max(0, Math.min(t, dur() || t));
    var local = t - musicBase;
    if (musicURL && !lpBufferedAt(au, local))
      streamMusic(musicMode, t, !au.paused || au.ended);
    else
      try {
        au.currentTime = local;
      } catch (e) {}
  }
  function dropRow(i) {
    var row = listEl.children[i];
    list.splice(i, 1);
    if (row) {
      visibleRows.delete(row);
      if (io) io.unobserve(row);
      row.remove();
    }
    if (i < idx) idx--;
  }
  function pruneUnsupported() {
    if (destroyed) return;
    var changed = false;
    for (var i = list.length - 1; i >= 0; i--) {
      if (i === idx || list.length < 2) continue;
      var pth = fp(i),
        m = AP_META[pth];
      if ((m && m.unsupported) || AP_BAD[pth]) {
        dropRow(i);
        changed = true;
      }
    }
    if (changed) {
      reindexFrom(0, 0);
      if (searchIn.value) applyFilter();
      icons();
    }
  }
  function skipCurrent(d) {
    var i = idx;
    d = d < 0 ? -1 : 1;
    dropRow(i);
    var t = d > 0 ? (i < list.length ? i : 0) : i > 0 ? i - 1 : list.length - 1;
    reindexFrom(0, 0);
    if (searchIn.value) applyFilter();
    playIdx(t, d, true);
  }
  var lastDir = 1;
  function musicBlocked(by, label, why, auto) {
    pend = false;
    stopMusicStream();
    au.pause();
    au.removeAttribute("src");
    try {
      au.load();
    } catch (e) {}
    var path = fp(idx);
    AP_BAD[path] = { by: by, label: label, why: why };
    failedMusic.add(path);
    prog.style.width = "0%";
    knob.style.left = "0%";
    if (list.length > 1) {
      skipCurrent(auto ? 1 : lastDir);
      return;
    }
    blocked = { path: path, by: by, label: label, why: why };
    musicBlockedToast();
    icons();
  }
  function musicBlockedToast() {
    if (!blocked) return;
    if (blocked.by === "leo")
      toast(
        blocked.why ||
          (blocked.label || "This") + " audio isn't supported by Leo.",
        "er",
        { icon: "bi-music-note-beamed", wrap: true },
      );
    else
      toast(
        "This browser can't play " +
          (blocked.label ? blocked.label + " " : "") +
          "audio.",
        "er",
        { icon: "bi-music-note-beamed", wrap: true },
      );
  }
  function musicFailed(reason) {
    if (destroyed || failedMusic.has(fp(idx))) return;
    if (musicChoices.length) {
      streamMusic(musicChoices.shift(), musicTime(), true);
      return;
    }
    pend = false;
    stopMusicStream();
    au.pause();
    failedMusic.add(fp(idx));
    if (!/connection to the server was lost/i.test(reason))
      toast(reason, "er", { icon: "bi-music-note-beamed", wrap: true });
    for (var offset = 1; offset < list.length; offset++) {
      var next = (idx + offset) % list.length;
      if (!failedMusic.has(fp(next))) {
        playIdx(next, 1, true);
        break;
      }
    }
  }
  function musicError() {
    if (
      destroyed ||
      !au.error ||
      au.error.code === 1 ||
      !au.getAttribute("src")
    )
      return;
    var generation = seq,
      attempt = musicAttempt,
      url = musicURL,
      path = fp(idx);
    var code = au.error.code,
      reason =
        code === 2
          ? "Connection to the server was lost."
          : code === 3
            ? "The browser could not decode the audio."
            : "This browser cannot play the audio format.";
    function current() {
      return !destroyed && generation === seq && attempt === musicAttempt;
    }
    if (url) {
      apiFetch(api(url + "&failure=1"), { cache: "no-store" })
        .then(function (r) {
          return r.json();
        })
        .then(function (d) {
          if (current()) musicFailed(d.error || reason);
        })
        .catch(function () {
          if (current()) musicFailed("Connection to the server was lost.");
        });
    } else if (code === 2) musicFailed(reason);
    else {
      apiFetch(api("/api/vtracks?path=" + encodeURIComponent(path)), {
        cache: "no-store",
      })
        .then(async function (r) {
          var d = await r.json();
          if (!current()) return;
          if (!r.ok || !d.ffmpeg || !d.audio.length) {
            musicFailed(
              d.error ||
                (!d.ffmpeg
                  ? "FFmpeg is unavailable on the server."
                  : "No readable audio track was found."),
            );
            return;
          }
          var track = d.audio[0];
          if (track.supported === false) {
            musicBlocked("leo", track.label, track.why);
            return;
          }
          musicPlan = d;
          musicChoices = lpAudioModes(track, au);
          if (!musicChoices.length) {
            musicBlocked("browser", track.label);
            return;
          }
          musicFailed(reason);
        })
        .catch(function () {
          if (current()) musicFailed("Connection to the server was lost.");
        });
    }
    icons();
  }
  function setIcon(sel, cls) {
    var i = q(sel + " i"),
      n = "bi " + cls;
    if (i._ic === cls) return;
    var first = i._ic === undefined && i.className === n;
    i._ic = cls;
    i.className = n;
    if (!first && sel === ".lp-play") {
      void i.offsetWidth;
      i.classList.add("sw");
    }
  }
  var sk = bindSeek(seek, q(".lp-tip"), dur, musicSeek, ui);

  function ui() {
    if (destroyed) return;
    var d = dur(),
      t = sk.scrub ? sk.t : musicTime();
    q(".ap-cur").textContent = lpFmt(t);
    q(".ap-tot").textContent = d ? lpFmt(d) : "--:--";
    var pct = d ? Math.max(0, Math.min(100, (t / d) * 100)) : 0;
    prog.style.width = pct + "%";
    knob.style.left = pct + "%";
    var be = 0,
      bs = 0,
      b = au.buffered,
      ct = au.currentTime,
      dl = ct - advT;
    if (dl > 0 && dl < 1.2 && !au.paused && !au.seeking) advAt = Date.now();
    advT = ct;
    for (var i = 0; i < b.length; i++)
      if (b.start(i) <= ct + 0.5 && b.end(i) >= ct) {
        bs = musicBase + b.start(i);
        be = musicBase + b.end(i);
      }
    var bl = d ? Math.min(100, (bs / d) * 100) : 0;
    buf.style.left = bl + "%";
    buf.style.width =
      (d ? Math.max(0, Math.min(100, (be / d) * 100) - bl) : 0) + "%";
    seek.classList.toggle("off", !d);
  }
  var busySince = 0,
    busyT = 0,
    advAt = 0,
    advT = -1;
  function bufSettled() {
    var tm = au.currentTime,
      b = au.buffered,
      d = au.duration,
      i;
    for (i = 0; i < b.length; i++) {
      if (b.start(i) <= tm + 0.05 && b.end(i) > tm)
        return b.end(i) - tm > 0.4 || (isFinite(d) && b.end(i) >= d - 0.35);
    }
    return false;
  }
  function loadSync() {
    var hasSrc = !!au.getAttribute("src");
    var rolling = !au.paused && !au.seeking && Date.now() - advAt < 500;
    if (pend && rolling) pend = false;
    if (
      pend &&
      (au.error ||
        blocked ||
        (hasSrc &&
          (au.readyState >= 3 || (au.paused && au.networkState !== 2))))
    )
      pend = false;
    var soft =
      hasSrc &&
      !au.error &&
      au.readyState < 3 &&
      (!au.paused || au.networkState === 2) &&
      !bufSettled() &&
      !rolling;
    var want = pend || soft,
      nowMs = Date.now();
    if (!want) busySince = 0;
    else if (!busySince) busySince = nowMs;
    var busy = want && (pend || nowMs - busySince >= 220);
    clearTimeout(busyT);
    if (want && !busy)
      busyT = setTimeout(function () {
        if (!destroyed) loadSync();
      }, 240);
    var pb = q(".lp-play");
    var was = pb.classList.contains("ld");
    if (was && !busy) {
      var tf = getComputedStyle(pb).transform;
      pb.classList.remove("ld");
      if (tf && tf !== "none") {
        pb.style.transition = "none";
        pb.style.transform = tf;
        void pb.offsetWidth;
        pb.style.transition = "transform .45s cubic-bezier(.22,.8,.22,1)";
        pb.style.transform = "";
        clearTimeout(pb._ldT);
        pb._ldT = setTimeout(function () {
          pb.style.transition = "";
        }, 500);
      }
    } else if (busy && !was) {
      clearTimeout(pb._ldT);
      pb.style.transition = "";
      pb.style.transform = "";
      pb.classList.add("ld");
    }
    if (busy) pb.setAttribute("aria-busy", "true");
    else pb.removeAttribute("aria-busy");
  }
  function icons() {
    setIcon(
      ".lp-play",
      au.ended
        ? "bi-arrow-repeat"
        : au.paused
          ? "bi-play-fill"
          : "bi-pause-fill",
    );
    root.classList.toggle("playing", !au.paused && !au.ended);
    loadSync();
    var m = au.muted || au.volume === 0;
    setIcon(
      '[data-a="mute"]',
      m
        ? "bi-volume-mute-fill"
        : au.volume < 0.5
          ? "bi-volume-down-fill"
          : "bi-volume-up-fill",
    );
    volEl.value = m ? 0 : au.volume;
    volEl.style.backgroundSize = parseFloat(volEl.value) * 100 + "% 100%";
    volEl.style.setProperty(
      "--fill",
      "calc(8px + (100% - 16px) * " + parseFloat(volEl.value) + ")",
    );
    q(".lp-txt").textContent = au.playbackRate + "x";
    q('[data-a="shuf"]').classList.toggle("on", shuffle);
    var rb = q('[data-a="rep"]');
    rb.classList.toggle("on", repeat > 0);
    rb.querySelector("i").className =
      "bi " + (repeat === 2 ? "bi-repeat-1" : "bi-repeat");
    q('[data-a="prev"]').disabled = list.length < 2;
    q('[data-a="next"]').disabled = list.length < 2;
  }

  var coverSeq = 0,
    pendImg = null,
    pendBg = null;
  function retire(arr) {
    arr.forEach(function (n) {
      n.classList.remove("in");
      setTimeout(function () {
        if (n.parentNode) n.remove();
      }, 700);
    });
  }
  function dropCover() {
    coverSeq++;
    if (pendImg) {
      pendImg.onload = pendImg.onerror = null;
      pendImg = null;
    }
    if (pendBg) {
      pendBg.onload = pendBg.onerror = null;
      pendBg = null;
    }
    [].slice.call(imgsEl.children).forEach(function (n) {
      n.remove();
    });
    [].slice.call(bglEl.children).forEach(function (n) {
      n.style.transition = "opacity .2s";
      n.classList.remove("in");
      setTimeout(function () {
        if (n.parentNode) n.remove();
      }, 240);
    });
    artEl.classList.remove("has");
    artEl.style.removeProperty("--ar");
  }
  function setCover(path, has, onSwap) {
    var my = ++coverSeq;
    if (pendImg) {
      pendImg.onload = pendImg.onerror = null;
      pendImg = null;
    }
    if (pendBg) {
      pendBg.onload = pendBg.onerror = null;
      pendBg = null;
    }
    function fire() {
      var f = onSwap;
      onSwap = null;
      if (f) f();
    }
    if (!has) {
      dropCover();
      fire();
      return;
    }
    var im = new Image(),
      done = false,
      slow = 0,
      blurSrc = "";
    pendImg = im;
    pendBg = null;
    im.className = "ap-img";
    im.alt = "";
    im.draggable = false;
    function swap(ok) {
      if (done || destroyed || my !== coverSeq) return;
      done = true;
      clearTimeout(slow);
      pendImg = pendBg = null;
      im.onload = null;
      if (!ok) {
        dropCover();
        fire();
        return;
      }
      var proceed = function () {
        requestAnimationFrame(function () {
          if (destroyed || my !== coverSeq) return;
          var olds = [].slice.call(imgsEl.children),
            obg = [].slice.call(bglEl.children);
          var ar =
            im.naturalWidth > 0 && im.naturalHeight > 0
              ? im.naturalWidth / im.naturalHeight
              : 1;
          artEl.style.setProperty(
            "--ar",
            Math.max(0.4, Math.min(2.5, ar)).toFixed(4),
          );
          if (olds.length) {
            im.style.transition = "none";
            olds.forEach(function (o) {
              o.style.transition = "none";
            });
          }
          imgsEl.appendChild(im);
          var bg = document.createElement("div");
          bg.className = "ap-bg";
          bg.style.backgroundImage = 'url("' + blurSrc + '")';
          bglEl.appendChild(bg);
          void im.offsetWidth;
          im.classList.add("in");
          bg.classList.add("in");
          artEl.classList.add("has");
          if (olds.length)
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                retire(olds);
              });
            });
          obg.forEach(function (n) {
            setTimeout(function () {
              if (n.parentNode) n.remove();
            }, 750);
          });
          fire();
          setTimeout(function () {
            if (destroyed || my !== coverSeq || !im.parentNode) return;
            var big = Math.max(im.naturalWidth || 0, im.naturalHeight || 0);
            if (big && (big >= AP_FULL_W * 0.95 || big < 600)) return;
            var tries = 0;
            (function loadFull() {
              if (destroyed || my !== coverSeq || !im.parentNode) return;
              var up = new Image(),
                settled = false,
                wd = 0;
              function retry() {
                if (settled) return;
                settled = true;
                clearTimeout(wd);
                up.onload = up.onerror = null;
                if (++tries > 8) return;
                setTimeout(loadFull, Math.min(8000, 1200 * tries));
              }
              wd = setTimeout(retry, 25000);
              up.onerror = retry;
              up.onload = function () {
                if (settled) return;
                settled = true;
                clearTimeout(wd);
                var go = function () {
                  if (destroyed || my !== coverSeq || !im.parentNode) return;
                  var upBig = Math.max(
                      up.naturalWidth || 0,
                      up.naturalHeight || 0,
                    ),
                    imBig = Math.max(
                      im.naturalWidth || 0,
                      im.naturalHeight || 0,
                    );
                  if (!upBig || upBig <= imBig) return;
                  up.className = "ap-img";
                  up.alt = "";
                  up.draggable = false;
                  up.decoding = "sync";
                  up.style.transform = "none";
                  up.style.opacity = "0";
                  up.style.transition = "opacity .5s ease";
                  imgsEl.appendChild(up);
                  void up.offsetWidth;
                  up.style.opacity = "1";
                  setTimeout(function () {
                    up.style.transition = "none";
                    up.classList.add("in");
                    if (im.parentNode) im.remove();
                  }, 560);
                };
                if (up.decode) up.decode().then(go, go);
                else go();
              };
              up.src = apFullUrl(path) + (tries ? "&r=" + tries : "");
            })();
          }, 900);
        });
      };
      if (im.decode) im.decode().then(proceed, proceed);
      else proceed();
    }
    function one() {
      blurSrc = apBlurUrl(im);
      var pre = new Image();
      pre.onload = function () {
        swap(true);
      };
      pre.onerror = function () {
        blurSrc = im.src;
        swap(true);
      };
      pre.src = blurSrc;
    }
    im.onload = one;
    im.onerror = function () {
      swap(false);
    };
    slow = setTimeout(function () {
      if (my === coverSeq) fire();
    }, 2500);
    im.src = coverPre(path) || apCoverUrl(path, 600);
  }
  var coverBlobs = {},
    coverOrder = [],
    coverAsked = {};
  function coverPre(path) {
    var c = coverBlobs[path];
    return c && c.url && AP_META[path] === c.m ? c.url : "";
  }
  function warmCover(i) {
    if (i < 0 || i >= list.length) return;
    var path = fp(i);
    if (coverAsked[path]) return;
    coverAsked[path] = 1;
    try {
      apFetchMeta(path)
        .then(function (m) {
          if (destroyed || !m || !(m.cover || m.probeCover)) return;
          return apiFetch(apCoverUrl(path, 600))
            .then(function (r) {
              return r.blob();
            })
            .then(function (b) {
              if (destroyed) return;
              coverBlobs[path] = {
                m: AP_META[path] || m,
                url: URL.createObjectURL(b),
              };
              coverOrder.push(path);
              while (coverOrder.length > 4) {
                var o = coverOrder.shift(),
                  c = coverBlobs[o];
                delete coverBlobs[o];
                delete coverAsked[o];
                if (c) URL.revokeObjectURL(c.url);
              }
            });
        })
        .catch(function () {
          delete coverAsked[path];
        });
    } catch (e) {
      delete coverAsked[path];
    }
  }
  function animateSwap(dir) {
    main.style.setProperty(
      "--dx",
      dir > 0 ? "30px" : dir < 0 ? "-30px" : "0px",
    );
    main.style.setProperty("--dy", dir === 0 ? "12px" : "0px");
    artEl.style.transition = "box-shadow .55s";
    artEl.style.transform = "none";
    clearTimeout(artHoldT);
    artHoldT = setTimeout(function () {
      artEl.style.removeProperty("transition");
      artEl.style.removeProperty("transform");
    }, 1500);
    main.classList.remove("swap");
    void main.offsetWidth;
    main.classList.add("swap");
    clearTimeout(swapT);
    swapT = setTimeout(function () {
      main.classList.remove("swap");
    }, 1100);
  }
  var artHoldT = 0,
    swapT = 0;
  var infoBox = titleEl.parentNode,
    infoAnim = null;
  var lyrBtn = q('[data-a="lyrics"]'),
    lyrEl = q(".ap-lyr"),
    lyrScroll = q(".ap-lscroll"),
    lyrLines = q(".ap-lines");
  var LYR_MS = 700,
    LYR_EASE = "cubic-bezier(0.22, 1, 0.36, 1)",
    LYR_EASE_INT = "cubic-bezier(0.4, 0.1, 0.2, 1)",
    LYR_HOLD = 2500,
    lyrIntT = 0;
  var lyrAvail = false,
    lyrWant = false,
    lyrOn = false,
    lyrData = null,
    lyrPath = "",
    lyrRendered = "",
    lyrBusy = "",
    lyrReady = true;
  var lyrCache = {},
    lyrTimes = [],
    lyrEls = [],
    lyrSync = false,
    lyrCur = -2,
    lyrRaf = 0,
    lyrTween = 0,
    lyrSelf = 0,
    lyrFreeAt = 0;
  var lyrWd = {},
    lyrBtnAnim = [],
    lyrCloseT = 0,
    lyrGate = 0,
    lyrRo = null,
    lyrFlip = [],
    lyrSavedTop = 0,
    lyrHoldT = 0,
    lyrSwapT = 0,
    lyrResumeT = 0,
    lyrSizeRaf = 0,
    lyrTouch = 0,
    lyrPrimeTok = 0,
    lyrChkAt = 0,
    lyrTouchAt = 0,
    lyrSetAt = 0,
    lyrRenderAt = 0;
  var lyrCanFlip = !!(
    window.CSS &&
    CSS.supports &&
    CSS.supports("translate", "1px 1px") &&
    CSS.supports("scale", "1") &&
    Element.prototype.animate
  );
  var lyrMotion = window.matchMedia
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  function lyrCalm() {
    return !!(lyrMotion && lyrMotion.matches);
  }
  function lyrBez(x1, y1, x2, y2) {
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      var t = x,
        i,
        cx,
        dx;
      for (i = 0; i < 8; i++) {
        cx =
          3 * x1 * t * (1 - t) * (1 - t) +
          3 * x2 * t * t * (1 - t) +
          t * t * t -
          x;
        dx =
          3 * x1 * (1 - t) * (1 - t) +
          6 * (x2 - x1) * t * (1 - t) +
          3 * (1 - x2) * t * t;
        if (Math.abs(cx) < 1e-5 || Math.abs(dx) < 1e-6) break;
        t -= cx / dx;
      }
      t = Math.max(0, Math.min(1, t));
      return (
        3 * y1 * t * (1 - t) * (1 - t) + 3 * y2 * t * t * (1 - t) + t * t * t
      );
    };
  }
  var lyrEase = lyrBez(0.22, 1, 0.36, 1),
    lyrEaseInt = lyrBez(0.4, 0.1, 0.2, 1);

  function lyrSetScroll(y) {
    lyrScroll.scrollTop = y;
    lyrSelf = lyrScroll.scrollTop;
    lyrSetAt = performance.now();
  }
  function lyrStopTween() {
    if (lyrTween) {
      cancelAnimationFrame(lyrTween);
      lyrTween = 0;
    }
  }
  function lyrTarget(el) {
    var ch = lyrScroll.clientHeight,
      max = Math.max(0, lyrScroll.scrollHeight - ch);
    return Math.max(
      0,
      Math.min(el.offsetTop + el.offsetHeight / 2 - ch * 0.38, max),
    );
  }
  function lyrGoto(get, instant) {
    lyrStopTween();
    var from = lyrScroll.scrollTop,
      to = get();
    if (instant || lyrCalm() || Math.abs(to - from) < 1) {
      lyrSetScroll(to);
      return;
    }
    var t0 = 0;
    var frame = function (t) {
      if (!t0) t0 = t;
      var p = Math.min(1, (t - t0) / LYR_MS);
      lyrSetScroll(from + (get() - from) * lyrEase(p));
      lyrTween = p < 1 ? requestAnimationFrame(frame) : 0;
    };
    lyrTween = requestAnimationFrame(frame);
  }
  function lyrScrollTo(y, instant) {
    lyrGoto(function () {
      return y;
    }, instant);
  }
  function lyrFree() {
    var now = performance.now();
    return (
      (lyrTouch > 0 && now - lyrTouchAt < 8000) ||
      (lyrFreeAt && now - lyrFreeAt < LYR_HOLD)
    );
  }
  function lyrFollow(el, instant) {
    if (!el || !lyrOn || (!instant && lyrFree())) return;
    lyrGoto(function () {
      return lyrTarget(el);
    }, instant);
  }
  function lyrFind(t) {
    var lo = 0,
      hi = lyrTimes.length - 1,
      r = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (lyrTimes[mid] <= t) {
        r = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return r;
  }
  var lyrCk = { ct: -1, at: 0, t: 0 };
  function lyrClock() {
    var ct = musicTime(),
      now = performance.now();
    if (au.paused || au.seeking || au.readyState < 3) {
      lyrCk.ct = ct;
      lyrCk.at = now;
      lyrCk.t = ct;
      return ct;
    }
    if (ct !== lyrCk.ct) {
      lyrCk.ct = ct;
      lyrCk.at = now;
      lyrCk.t = ct;
    }
    return Math.min(
      lyrCk.t + ((now - lyrCk.at) / 1000) * (au.playbackRate || 1),
      ct + 0.25,
    );
  }
  function lyrWordsSet(d, q) {
    for (var k = 0; k < d.els.length; k++) {
      if (d.v[k] !== q) {
        d.v[k] = q;
        d.els[k].style.setProperty("--q", q);
      }
    }
  }
  function lyrWords(d, t) {
    var n = d.t.length,
      k,
      s,
      e,
      q;
    for (k = 0; k < n; k++) {
      s = d.t[k];
      e = k + 1 < n ? d.t[k + 1] : d.end;
      q = t >= e ? 1 : t <= s ? 0 : (t - s) / Math.max(0.05, e - s);
      q = Math.round(q * 400) / 400;
      if (d.v[k] !== q) {
        d.v[k] = q;
        d.els[k].style.setProperty("--q", q);
      }
    }
  }
  var lyrHotIdx = [];
  function lyrWarm(i) {
    var want = [i - 3, i - 2, i - 1, i, i + 1, i + 2, i + 3, i + 4, i + 5],
      k,
      el;
    lyrHotIdx.forEach(function (n) {
      if (want.indexOf(n) < 0 && lyrEls[n]) lyrEls[n].classList.remove("hot");
    });
    lyrHotIdx = [];
    for (k = 0; k < want.length; k++) {
      el = lyrEls[want[k]];
      if (el && el.classList.contains("sync")) {
        el.classList.add("hot");
        lyrHotIdx.push(want[k]);
      }
    }
  }
  function lyrRelease(el) {
    el.classList.remove("on");
  }
  function lyrEngage(el, i) {
    var d = lyrWd[i],
      cold = !el.classList.contains("hot");
    if (d) lyrWordsSet(d, 0);
    lyrWarm(i);
    if (!cold) {
      el.classList.add("on");
      return;
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (lyrCur === i && !destroyed) el.classList.add("on");
      });
    });
  }
  function lyrSetActive(i, instant) {
    var prev = lyrEls[lyrCur];
    if (prev) lyrRelease(prev);
    var stray = lyrLines.querySelectorAll(".ap-ll.on");
    for (var k = 0; k < stray.length; k++)
      if (stray[k] !== lyrEls[i]) stray[k].classList.remove("on");
    lyrCur = i;
    var el = lyrEls[i];
    if (!el) {
      if (i < 0 && instant) lyrScrollTo(0, true);
      return;
    }
    if (el.classList.contains("gap")) return;
    lyrEngage(el, i);
    lyrFollow(el, instant);
  }
  function lyrAlign(instant) {
    if (!lyrSync) return;
    var i = lyrFind(lyrClock() + 0.08);
    if (i !== lyrCur) {
      lyrSetActive(i, instant);
      return;
    }
    var el = lyrEls[i];
    if (el && !el.classList.contains("gap")) lyrFollow(el, instant);
    else if (i < 0) lyrScrollTo(0, instant);
  }
  function lyrVerify(now) {
    if (now - lyrChkAt < 600) return;
    lyrChkAt = now;
    if (
      lyrReady &&
      lyrRendered === lyrPath &&
      now - lyrRenderAt > 1500 &&
      lyrLines.classList.contains("out")
    )
      lyrLines.classList.remove("out");
    if (lyrCur < 0 || lyrTween || lyrFree()) return;
    var el = lyrEls[lyrCur];
    if (!el || el.classList.contains("gap")) return;
    var r = el.getBoundingClientRect(),
      s = lyrScroll.getBoundingClientRect();
    if (!s.height) return;
    var mid = r.top + r.height / 2 - s.top;
    if (mid < s.height * 0.12 || mid > s.height * 0.72) lyrFollow(el, true);
  }
  function lyrTick() {
    lyrRaf = 0;
    if (destroyed || !lyrOn || !lyrSync) return;
    var t = lyrClock(),
      i = lyrFind(t + 0.08);
    if (i !== lyrCur) lyrSetActive(i, false);
    lyrVerify(performance.now());
    if (lyrCur >= 0 && lyrWd[lyrCur]) lyrWords(lyrWd[lyrCur], t + 0.04);
    if (!au.paused) lyrRaf = requestAnimationFrame(lyrTick);
  }
  function lyrKick() {
    if (!lyrRaf && lyrOn && lyrSync && !destroyed)
      lyrRaf = requestAnimationFrame(lyrTick);
  }

  function lyrRender() {
    if (!lyrData || !lyrReady || lyrRendered === lyrPath) return;
    lyrRendered = lyrPath;
    var d = lyrData,
      frag = document.createDocumentFragment();
    lyrEls = [];
    lyrTimes = [];
    lyrCur = -2;
    lyrSync = !!d.sync;
    lyrWd = {};
    lyrHotIdx = [];
    lyrRenderAt = performance.now();
    if (d.err || !d.lines.length) {
      var msg = document.createElement("div");
      msg.className = "ap-lnote";
      msg.textContent = d.err ? "Couldn't load lyrics" : "No lyrics found";
      frag.appendChild(msg);
    } else {
      if (!lyrSync) {
        var note = document.createElement("div");
        note.className = "ap-lnote";
        note.textContent = "Lyrics \u00b7 not time-synced";
        frag.appendChild(note);
      }
      d.lines.forEach(function (row, i) {
        var tx = lyrSync ? row[1] : row,
          ex = lyrSync ? row[2] : null,
          el = document.createElement("div");
        el.className =
          "ap-ll" + (lyrSync ? " sync" : " plain") + (tx ? "" : " gap");
        if (ex && ex.v > 1 && ex.v % 2 === 0) el.classList.add("v2");
        if (ex && ex.b) el.classList.add("bg");
        if (lyrSync && tx) {
          var lb = document.createElement("span"),
            lh = document.createElement("span");
          lb.className = "ap-lb";
          lh.className = "ap-lh";
          lh.setAttribute("aria-hidden", "true");
          if (ex && ex.w && ex.w.length > 1) {
            var nxt = d.lines[i + 1],
              wd = {
                els: [],
                t: [],
                v: [],
                end:
                  ex.e !== undefined
                    ? ex.e / 1000
                    : nxt
                      ? nxt[0] / 1000
                      : row[0] / 1000 + 3,
              };
            el.classList.add("ws");
            lb.textContent = ex.w
              .map(function (w) {
                return w[1];
              })
              .join("");
            ex.w.forEach(function (w) {
              var sp = document.createElement("span");
              sp.className = "ap-w";
              sp.textContent = w[1];
              lh.appendChild(sp);
              wd.els.push(sp);
              wd.t.push(w[0] / 1000);
              wd.v.push(0);
            });
            if (wd.end <= wd.t[wd.t.length - 1])
              wd.end = wd.t[wd.t.length - 1] + 0.6;
            lyrWd[i] = wd;
          } else {
            var ls = document.createElement("span");
            lb.textContent = tx;
            ls.className = "ap-ls";
            ls.textContent = tx;
            lh.appendChild(ls);
          }
          el.appendChild(lb);
          el.appendChild(lh);
        } else el.textContent = tx;
        if (lyrSync) {
          el.setAttribute("data-i", i);
          lyrTimes.push(row[0] / 1000);
        }
        lyrEls.push(el);
        frag.appendChild(el);
      });
    }
    if (!lyrLines.classList.contains("out")) {
      lyrLines.style.transition = "none";
      lyrLines.classList.add("out");
      void lyrLines.offsetWidth;
      lyrLines.style.transition = "";
    }
    lyrLines.textContent = "";
    lyrLines.classList.toggle("plain", !lyrSync);
    lyrLines.appendChild(frag);
    lyrStopTween();
    lyrSetScroll(0);
    lyrFreeAt = 0;
    var tok = ++lyrPrimeTok;
    requestAnimationFrame(function () {
      if (!destroyed && tok === lyrPrimeTok) lyrLines.classList.remove("out");
    });
    if (lyrOn) {
      lyrAlign(true);
      lyrKick();
    }
  }
  function lyrArrive() {
    var has = !!lyrData && !lyrData.err && lyrData.lines.length > 0;
    if (!has) lyrWant = false;
    if (has) lyrSwap();
    lyrSetAvail(has);
  }
  function loadLyr() {
    var path = lyrPath;
    if (!path) return;
    if (lyrData) {
      lyrRender();
      return;
    }
    if (lyrBusy === path) return;
    lyrBusy = path;
    apiFetch(api("/api/lyrics?path=" + encodeURIComponent(path) + fvq(path)), {
      cache: "no-store",
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (d) {
        if (!d || d.error || !Array.isArray(d.lines)) throw new Error("lyrics");
        return d;
      })
      .catch(function () {
        return { sync: false, lines: [], err: true };
      })
      .then(function (d) {
        if (lyrBusy === path) lyrBusy = "";
        if (destroyed) return;
        if (!d.err) lyrCache[path] = d;
        if (path === lyrPath) {
          lyrData = d;
          lyrArrive();
        }
      });
  }
  function lyrSwap() {
    clearTimeout(lyrSwapT);
    var fade = lyrOn && lyrLines.firstChild && !lyrCalm();
    lyrReady = !fade;
    if (fade) lyrLines.classList.add("out");
    lyrSwapT = setTimeout(
      function () {
        lyrReady = true;
        if (destroyed) return;
        var rendered = lyrRendered === lyrPath;
        if (lyrData) lyrRender();
        else loadLyr();
        if (rendered && lyrData) lyrLines.classList.remove("out");
      },
      fade ? 240 : lyrOn ? 120 : 720,
    );
  }
  function lyrBegin(path) {
    if (path === lyrPath) return;
    lyrPath = path;
    lyrData = lyrCache[path] || null;
    lyrRendered = "";
    lyrBusy = "";
    clearTimeout(lyrSwapT);
    lyrReady = true;
    if (lyrData) lyrArrive();
    else {
      if (lyrOn && lyrLines.firstChild && !lyrCalm())
        lyrLines.classList.add("out");
      loadLyr();
    }
  }
  function lyrBtnShift(sibs, first) {
    sibs.forEach(function (el, k) {
      var dx = first[k] - el.getBoundingClientRect().left;
      if (Math.abs(dx) < 0.5) return;
      var an = el.animate(
        [{ translate: dx + "px 0px" }, { translate: "0px 0px" }],
        { duration: LYR_MS, easing: LYR_EASE },
      );
      lyrBtnAnim.push(an);
    });
  }
  function lyrSetAvail(v) {
    if (v === lyrAvail) return;
    lyrAvail = v;
    lyrBtn.tabIndex = v ? 0 : -1;
    var sibs = Array.prototype.filter.call(
      lyrBtn.parentNode.children,
      function (c) {
        return c !== lyrBtn && c.offsetParent;
      },
    );
    var smooth = lyrCanFlip && !lyrCalm() && !!lyrBtn.parentNode.offsetParent;
    lyrBtnAnim.forEach(function (a) {
      try {
        a.cancel();
      } catch (e) {}
    });
    lyrBtnAnim = [];
    if (!smooth) lyrBtn.classList.toggle("show", v);
    else if (v) {
      var first = sibs.map(function (el) {
        return el.getBoundingClientRect().left;
      });
      lyrBtn.classList.add("show");
      lyrBtnShift(sibs, first);
      lyrBtnAnim.push(
        lyrBtn.animate(
          [
            { opacity: 0, scale: "0.5" },
            { opacity: 1, scale: "1" },
          ],
          { duration: LYR_MS, easing: LYR_EASE },
        ),
      );
    } else {
      var out = lyrBtn.animate(
        [
          { opacity: 1, scale: "1" },
          { opacity: 0, scale: "0.5" },
        ],
        { duration: 260, easing: "ease-out", fill: "forwards" },
      );
      lyrBtnAnim.push(out);
      out.onfinish = function () {
        if (lyrAvail) return;
        var pre = sibs.map(function (el) {
          return el.getBoundingClientRect().left;
        });
        lyrBtn.classList.remove("show");
        try {
          out.cancel();
        } catch (e) {}
        lyrBtnShift(sibs, pre);
      };
    }
    lyrSyncMode();
  }
  function lyrApply(want) {
    lyrOn = want;
    lyrEl.setAttribute("aria-hidden", want ? "false" : "true");
    if (want && searchBar.classList.contains("open")) closeSearch();
    lyrLayout(want);
    if (want)
      setTimeout(
        function () {
          if (lyrOn && !destroyed) {
            loadLyr();
            lyrKick();
          }
        },
        !root.classList.contains("wide") && lyrCanFlip && !lyrCalm()
          ? LYR_MS + 40
          : 120,
      );
    else {
      lyrStopTween();
      lyrTouch = 0;
      lyrFreeAt = 0;
      clearTimeout(lyrResumeT);
    }
  }
  function lyrSyncMode() {
    var want = lyrAvail && lyrWant;
    lyrBtn.classList.toggle("on", want);
    lyrBtn.setAttribute("aria-pressed", want ? "true" : "false");
    if (want === lyrOn) return;
    lyrApply(want);
  }
  function toggleLyr() {
    if (!lyrAvail) return;
    lyrWant = !lyrWant;
    lyrSyncMode();
  }

  function lyrTargets() {
    return [
      { el: artEl, kind: "box" },
      { el: titleEl, kind: "text" },
      { el: artistEl, kind: "text" },
      { el: albumEl, kind: "text" },
      { el: q(".ap-seekrow"), kind: "move" },
      { el: q(".ap-ctl"), kind: "move" },
      { el: q(".ap-ctl2"), kind: "move" },
    ];
  }
  function lyrScalePx(str, k) {
    return String(str).replace(/(-?\d*\.?\d+)px/g, function (m, n) {
      return parseFloat(n) * k + "px";
    });
  }
  function lyrMeasure(items) {
    return items.map(function (it) {
      var r;
      if (it.kind === "text") {
        if (!it.el.textContent) return null;
        var rg = document.createRange();
        rg.selectNodeContents(it.el);
        r = rg.getBoundingClientRect();
      } else r = it.el.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      var out = { x: r.left, y: r.top, w: r.width, h: r.height, r: 0 };
      if (it.kind === "box") {
        var cs = getComputedStyle(it.el),
          sc = 1;
        out.r = parseFloat(cs.borderTopLeftRadius) || 0;
        try {
          sc = new DOMMatrix(cs.transform).a || 1;
        } catch (e) {
          sc = 1;
        }
        if (sc !== 1) {
          out.x = r.left + r.width / 2 - r.width / sc / 2;
          out.y = r.top + r.height / 2 - r.height / sc / 2;
          out.w = r.width / sc;
          out.h = r.height / sc;
        }
        var lw = it.el.offsetWidth,
          k = lyrFlip.length && lw ? out.w / lw : 1;
        out.vr = out.r * k;
        out.sh = cs.boxShadow;
        if (out.sh && out.sh !== "none") out.sh = lyrScalePx(out.sh, k);
        var eq = it.el.querySelector(".ap-eq");
        if (eq) {
          var er = eq.getBoundingClientRect(),
            bar = eq.firstElementChild,
            bcs = bar ? getComputedStyle(bar) : null,
            brc = bar ? bar.getBoundingClientRect() : null;
          out.eq = {
            bottom: (r.bottom - er.bottom) / sc,
            height: er.height / sc,
            gap: 0,
            bw: brc ? brc.width / sc : 0,
            br: bcs ? (parseFloat(bcs.borderTopLeftRadius) || 0) * k : 0,
          };
        }
      }
      return out;
    });
  }
  function lyrCancelFlip() {
    lyrFlip.forEach(function (a) {
      try {
        a.cancel();
      } catch (e) {}
    });
    lyrFlip = [];
  }
  function lyrTrack(an) {
    lyrFlip.push(an);
    var done = function () {
      var at = lyrFlip.indexOf(an);
      if (at >= 0) lyrFlip.splice(at, 1);
    };
    an.onfinish = done;
    an.oncancel = done;
  }
  function lyrPlay(items, first, last, inter) {
    var ez = inter ? lyrEaseInt : lyrEase,
      opt = { duration: LYR_MS, easing: inter ? LYR_EASE_INT : LYR_EASE };
    items.forEach(function (it, k) {
      var a = first[k],
        b = last[k],
        f0,
        f1;
      if (!a || !b) return;
      if (it.kind === "box") {
        if (a.w < 1 || b.w < 1) return;
        var s = a.w / b.w,
          sy = a.h / Math.max(1, b.h),
          dx = a.x + a.w / 2 - (b.x + b.w / 2),
          dy = a.y + a.h / 2 - (b.y + b.h / 2);
        if (
          Math.abs(dx) < 0.5 &&
          Math.abs(dy) < 0.5 &&
          Math.abs(s - 1) < 0.005 &&
          Math.abs(sy - 1) < 0.005
        )
          return;
        f0 = { translate: dx + "px " + dy + "px", scale: s + " " + sy };
        f1 = { translate: "0px 0px", scale: "1" };
        var g0 = { borderRadius: a.vr / s + "px" },
          g1 = { borderRadius: b.r + "px" };
        lyrTrack(it.el.animate([g0, g1], opt));
        if (a.eq && b.eq && a.eq.height > 0 && b.eq.height > 0) {
          var eq = it.el.querySelector(".ap-eq");
          if (eq) {
            var fr = [],
              N = 24,
              n,
              t,
              p,
              S,
              hv,
              bv,
              wv;
            for (n = 0; n <= N; n++) {
              t = n / N;
              p = ez(t);
              S = s + (1 - s) * p;
              hv = a.eq.height + (b.eq.height - a.eq.height) * p;
              bv = a.eq.bottom + (b.eq.bottom - a.eq.bottom) * p;
              wv =
                b.eq.bw > 0
                  ? (a.eq.bw + (b.eq.bw - a.eq.bw) * p) / b.eq.bw
                  : hv / b.eq.height;
              fr.push({
                translate: "0px " + (b.eq.bottom - bv / S) + "px",
                scale: wv / S + " " + hv / b.eq.height / S,
              });
            }
            lyrTrack(eq.animate(fr, { duration: LYR_MS, easing: "linear" }));
          }
        }
      } else {
        var tx = a.x - b.x,
          ty = a.y - b.y;
        if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) return;
        f0 = { translate: tx + "px " + ty + "px" };
        f1 = { translate: "0px 0px" };
      }
      lyrTrack(it.el.animate([f0, f1], opt));
    });
  }
  function lyrHoldPanel() {
    var r = lyrEl.getBoundingClientRect(),
      s = scroller.getBoundingClientRect();
    if (!r.width || !r.height) return;
    lyrEl.style.top = r.top - s.top + lyrSavedTop + "px";
    lyrEl.style.left = r.left - s.left + "px";
    lyrEl.style.width = r.width + "px";
    lyrEl.style.height = r.height + "px";
    clearTimeout(lyrHoldT);
    lyrHoldT = setTimeout(lyrReleasePanel, LYR_MS + 60);
  }
  function lyrReleasePanel() {
    clearTimeout(lyrHoldT);
    ["top", "left", "width", "height"].forEach(function (p) {
      lyrEl.style.removeProperty(p);
    });
  }
  function lyrLayout(want) {
    var mobile = !root.classList.contains("wide");
    if (!mobile) {
      lyrReleasePanel();
      root.classList.toggle("lyr-on", want);
      if (want) lyrAlign(true);
      return;
    }
    var flip = lyrCanFlip && !lyrCalm(),
      items = null,
      first = null,
      inter = lyrFlip.length > 0;
    if (flip) {
      items = lyrTargets();
      first = lyrMeasure(items);
    }
    lyrCancelFlip();
    clearTimeout(lyrIntT);
    root.classList.toggle("lyr-int", flip && inter);
    if (flip && inter)
      lyrIntT = setTimeout(function () {
        root.classList.remove("lyr-int");
      }, LYR_MS + 100);
    if (flip) artEl.style.transition = "none";
    if (want) {
      lyrReleasePanel();
      lyrSavedTop = scroller.scrollTop;
    } else lyrHoldPanel();
    root.classList.toggle("lyr-on", want);
    if (!want) scroller.scrollTop = lyrSavedTop;
    if (want) lyrAlign(true);
    if (flip) {
      var last = lyrMeasure(items);
      artEl.style.transition = "";
      lyrPlay(items, first, last, inter);
    }
  }

  function lyrArm() {
    clearTimeout(lyrResumeT);
    if (lyrTouch > 0) return;
    lyrResumeT = setTimeout(lyrResume, LYR_HOLD + 30);
  }
  function lyrResume() {
    if (destroyed || lyrTouch > 0) return;
    var rest = LYR_HOLD - (performance.now() - lyrFreeAt);
    if (lyrFreeAt && rest > 20) {
      lyrResumeT = setTimeout(lyrResume, rest + 10);
      return;
    }
    lyrFreeAt = 0;
    if (!lyrOn || !lyrSync || au.paused) return;
    lyrAlign(false);
  }
  function lyrUser() {
    lyrStopTween();
    lyrFreeAt = performance.now();
    lyrArm();
  }
  function lyrTouchEnd(e) {
    lyrTouch = e.touches ? e.touches.length : 0;
    if (lyrTouch) return;
    lyrFreeAt = performance.now();
    lyrArm();
  }
  on(lyrScroll, "wheel", lyrUser, { passive: true });
  on(
    lyrScroll,
    "touchstart",
    function (e) {
      lyrTouch = e.touches.length;
      lyrTouchAt = performance.now();
      lyrUser();
    },
    { passive: true },
  );
  on(
    lyrScroll,
    "touchmove",
    function () {
      lyrTouchAt = performance.now();
    },
    { passive: true },
  );
  on(lyrScroll, "touchend", lyrTouchEnd, { passive: true });
  on(lyrScroll, "touchcancel", lyrTouchEnd, { passive: true });
  on(
    lyrScroll,
    "pointerdown",
    function (e) {
      if (e.pointerType !== "touch") lyrUser();
    },
    { passive: true },
  );
  on(
    lyrScroll,
    "scroll",
    function () {
      if (lyrTween || performance.now() - lyrSetAt < 200) return;
      if (Math.abs(lyrScroll.scrollTop - lyrSelf) > 1.5) lyrUser();
    },
    { passive: true },
  );
  on(lyrLines, "click", function (e) {
    var el = e.target.closest(".ap-ll.sync");
    if (!el || el.classList.contains("gap")) return;
    var i = parseInt(el.getAttribute("data-i"), 10);
    if (!(i >= 0) || lyrTimes[i] === undefined) return;
    lyrFreeAt = 0;
    lyrTouch = 0;
    clearTimeout(lyrResumeT);
    lyrStopTween();
    musicSeek(lyrTimes[i]);
    lyrSetActive(i, false);
    lyrKick();
  });
  ["play", "playing", "seeked", "timeupdate"].forEach(function (ev) {
    on(au, ev, lyrKick);
  });
  on(au, "play", function () {
    if (lyrOn && lyrSync && !lyrFree()) lyrAlign(false);
  });
  if (window.ResizeObserver) {
    try {
      lyrRo = new ResizeObserver(function () {
        if (lyrSizeRaf) return;
        lyrSizeRaf = requestAnimationFrame(function () {
          lyrSizeRaf = 0;
          if (!lyrOn || !lyrEl.clientHeight) return;
          if (lyrSync && lyrCur >= 0 && !lyrFlip.length && !lyrFree())
            lyrFollow(lyrEls[lyrCur], true);
        });
      });
      lyrRo.observe(lyrEl);
      lyrRo.observe(lyrLines);
    } catch (e) {}
  }
  function lyrDestroy() {
    lyrStopTween();
    lyrCancelFlip();
    clearTimeout(lyrIntT);
    if (lyrRo) lyrRo.disconnect();
    if (lyrRaf) cancelAnimationFrame(lyrRaf);
    if (lyrSizeRaf) cancelAnimationFrame(lyrSizeRaf);
    clearTimeout(lyrHoldT);
    clearTimeout(lyrSwapT);
    clearTimeout(lyrResumeT);
    clearTimeout(lyrCloseT);
  }
  function paintInfo(m, fallback) {
    var t = (m && m.title) || fallback;
    var h0 = infoBox.getBoundingClientRect().height;
    if (infoAnim) {
      try {
        infoAnim.cancel();
      } catch (e) {}
      infoAnim = null;
    }
    titleEl.textContent = t;
    artistEl.textContent = (m && m.artist) || "";
    albumEl.textContent = m
      ? [m.album, m.year].filter(Boolean).join(" · ")
      : "";
    gid("vtitle").textContent = m && m.artist ? m.artist + " – " + t : t;
    var h1 = infoBox.getBoundingClientRect().height;
    var calm =
      window.matchMedia &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!calm && infoBox.animate && h0 > 0 && h1 > 0 && Math.abs(h1 - h0) > 1) {
      infoBox.style.overflow = "hidden";
      var a = (infoAnim = infoBox.animate(
        [{ height: h0 + "px" }, { height: h1 + "px" }],
        { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" },
      ));
      var end = function () {
        if (infoAnim === a) {
          infoAnim = null;
          infoBox.style.removeProperty("overflow");
        }
      };
      a.onfinish = end;
      a.oncancel = end;
    } else infoBox.style.removeProperty("overflow");
  }

  var coverQ = [],
    coverBusy = 0;
  function pumpCovers() {
    while (coverBusy < 4 && coverQ.length) {
      var it = coverQ.shift(),
        row = it.row;
      if (destroyed || !row._vis || row._cov) continue;
      coverBusy++;
      row._cov = true;
      (function (row, it) {
        var th = row.querySelector(".ap-th"),
          im = new Image();
        function fin() {
          coverBusy--;
          pumpCovers();
        }
        im.onload = function () {
          if (!destroyed) {
            th.innerHTML = "";
            th.appendChild(im);
            void im.offsetWidth;
            im.classList.add("in");
          }
          fin();
        };
        im.onerror = function () {
          fin();
        };
        im.src = apCoverUrl(it.path, 96);
      })(row, it);
    }
  }
  function fillRowText(row, m) {
    if (!m) return;
    row._meta = true;
    if (m.title) row.querySelector(".ap-nm").textContent = m.title;
    if (m.artist) row.querySelector(".ap-ar").textContent = m.artist;
  }
  function wantCover(row, i, m) {
    if (m && (m.cover || m.probeCover) && !row._cov && row._vis) {
      coverQ.push({ row: row, path: fp(i) });
      pumpCovers();
    }
  }
  function rowHtml(n, i) {
    var m = AP_META[fp(i)];
    return (
      '<div class="ap-row' +
      (i === idx ? " cur" : "") +
      '" data-i="' +
      i +
      '"><span class="ap-n">' +
      (i === idx ? '<i class="bi bi-volume-up-fill"></i>' : i + 1) +
      "</span>" +
      '<span class="ap-th"><i class="bi bi-music-note-beamed"></i></span>' +
      '<span class="ap-rt"><span class="ap-nm">' +
      esc(m && m.title ? m.title : base(n)) +
      "</span>" +
      '<span class="ap-ar">' +
      esc(m && m.artist ? m.artist : "") +
      "</span></span></div>"
    );
  }
  var pend = [];
  function flushPend() {
    pend.slice().forEach(function (f) {
      f();
    });
  }
  var visibleRows = new Set(),
    currentRow = null;
  function updateNumber(row, i) {
    var num = row.firstChild,
      current = i === idx;
    row.classList.toggle("cur", current);
    if (current) {
      if (!num.firstElementChild)
        num.innerHTML = '<i class="bi bi-volume-up-fill"></i>';
    } else if (num.firstElementChild || num.textContent !== String(i + 1)) {
      num.textContent = String(i + 1);
    }
  }
  function rowIndex(row) {
    var i = Number(row.getAttribute("data-i"));
    return list[i] === row._leoFile ? i : list.indexOf(row._leoFile);
  }
  function syncRow(row, i) {
    if (i < 0) return;
    if (row.getAttribute("data-i") !== String(i)) row.setAttribute("data-i", i);
    updateNumber(row, i);
  }
  function reindexFrom(start, shift) {
    visibleRows.forEach(function (row) {
      var i = Number(row.getAttribute("data-i"));
      if (i >= start) {
        var next = i + shift;
        syncRow(row, list[next] === row._leoFile ? next : rowIndex(row));
      }
    });
    markCurrent();
  }
  function insertRow(at) {
    var tmp = document.createElement("div");
    tmp.innerHTML = rowHtml(list[at], at);
    var row = tmp.firstChild;
    row._leoFile = list[at];
    leoFileMotion(
      listEl,
      [],
      function () {
        listEl.insertBefore(row, listEl.children[at] || null);
        if (searchIn.value) applyFilter();
        return [row];
      },
      false,
      activeScroller(),
    );
    if (io) io.observe(row);
    else {
      row._vis = true;
      visibleRows.add(row);
    }
    return row;
  }
  function renderList() {
    listEl.innerHTML = list.map(rowHtml).join("");
    if (io) io.disconnect();
    var rows = [].slice.call(listEl.children);
    io = window.IntersectionObserver
      ? new IntersectionObserver(
          function (es) {
            es.forEach(function (en) {
              var row = en.target;
              if (row.parentNode !== listEl) return;
              row._vis = en.isIntersecting;
              if (!en.isIntersecting) {
                visibleRows.delete(row);
                return;
              }
              visibleRows.add(row);
              var i = rowIndex(row);
              if (i < 0) return;
              syncRow(row, i);
              var path = fp(i),
                m = AP_META[path];
              if (m) {
                fillRowText(row, m);
                wantCover(row, i, m);
                return;
              }
              apFetchMeta(path).then(function (mm) {
                if (destroyed) return;
                fillRowText(row, mm);
                wantCover(row, i, mm);
                scheduleFilter();
              });
            });
          },
          { rootMargin: "250px 0px" },
        )
      : null;
    visibleRows.clear();
    rows.forEach(function (r, i) {
      r._leoFile = list[i];
      if (io) io.observe(r);
      else {
        r._vis = true;
        visibleRows.add(r);
      }
    });
  }
  function markCurrent() {
    var next = listEl.children[idx];
    if (currentRow && currentRow !== next && currentRow.parentNode === listEl)
      syncRow(currentRow, rowIndex(currentRow));
    currentRow = next;
    if (next) syncRow(next, idx);
  }

  var filterFrame = 0,
    searchFrame = 0,
    openT = 0,
    skipMotion = false;
  var searchMotion = new Map(),
    searchReduce =
      window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)");

  function queueFilter() {
    if (!filterFrame) filterFrame = requestAnimationFrame(applyFilter);
  }
  function scheduleFilter() {
    if (!searchBar.classList.contains("open") || !searchIn.value) return;
    if (!filterT)
      filterT = setTimeout(function () {
        filterT = 0;
        queueFilter();
      }, 120);
  }
  function searchText(row, name, i) {
    var m = AP_META[fp(i)];
    if (row._searchText === undefined || row._searchMeta !== m) {
      row._searchMeta = m;
      row._searchText = apNorm(
        name +
          (m
            ? " " +
              (m.title || "") +
              " " +
              (m.artist || "") +
              " " +
              (m.album || "")
            : ""),
      );
    }
    return row._searchText;
  }

  function stopSearchMotion(row, motion) {
    motion.animation.onfinish = null;
    motion.animation.cancel();
    row.classList.remove("ap-filter-motion");
    row.removeAttribute("aria-hidden");
    searchMotion.delete(row);
    if (!searchMotion.size) listEl.classList.remove("ap-filter-running");
  }
  function applyFilter() {
    cancelAnimationFrame(filterFrame);
    filterFrame = 0;
    var still = skipMotion;
    skipMotion = false;
    if (destroyed) return;
    var terms = apNorm(
      searchBar.classList.contains("open") ? searchIn.value : "",
    )
      .split(/\s+/)
      .filter(Boolean);
    var rows = listEl.children,
      shown = 0,
      changes = new Map();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i],
        show = true;
      if (terms.length) {
        var text = searchText(row, list[i], i);
        for (var t = 0; t < terms.length; t++) {
          if (text.indexOf(terms[t]) < 0) {
            show = false;
            break;
          }
        }
      }
      if (show) shown++;
      if (show === row.classList.contains("hide")) changes.set(row, show);
    }

    if (changes.size) {
      var animate =
        listEl.animate && !(searchReduce && searchReduce.matches) && !still;
      var moves = [],
        height,
        padding;
      if (animate) {
        var viewport = activeScroller().getBoundingClientRect(),
          rect = listEl.getBoundingClientRect();
        var style = getComputedStyle(listEl);
        height = parseFloat(style.getPropertyValue("--ap-row-height"));
        padding = parseFloat(style.paddingTop);
        var origin = rect.top + listEl.clientTop + padding;
        var margin = Math.min(viewport.height, 400);
        var low = viewport.top - origin - margin,
          high = viewport.bottom - origin + margin;
        var oldTop = 0,
          newTop = 0,
          previousBottom = 0;
        function bound(y) {
          return Math.min(high, Math.max(low, y));
        }
        for (var j = 0; j < rows.length; j++) {
          var r = rows[j],
            visible = !r.classList.contains("hide");
          var next = changes.has(r) ? changes.get(r) : visible;
          var from = visible ? oldTop : previousBottom,
            size = visible ? height : 0;
          var motion = searchMotion.get(r);
          if (motion) {
            var progress =
              motion.animation.effect.getComputedTiming().progress || 0;
            from = motion.from + (motion.to - motion.from) * progress;
            size = motion.size + (motion.endSize - motion.size) * progress;
          }
          previousBottom = from + size;
          var a = bound(from),
            b = bound(previousBottom);
          var c = bound(newTop),
            d = bound(newTop + (next ? height : 0));
          if ((b > a || d > c) && (a !== c || b !== d)) {
            moves.push({
              row: r,
              from: a,
              size: b - a,
              to: c,
              endSize: d - c,
              base: next ? newTop : -padding,
            });
          }
          if (visible) oldTop += height;
          if (next) newTop += height;
        }
      }
      searchMotion.forEach(function (motion, row) {
        stopSearchMotion(row, motion);
      });
      changes.forEach(function (show, row) {
        row.classList.toggle("hide", !show);
      });
      if (moves.length) listEl.classList.add("ap-filter-running");
      var start = document.timeline && document.timeline.currentTime;
      moves.forEach(function (m) {
        var row = m.row;
        row.classList.add("ap-filter-motion");
        if (row.classList.contains("hide"))
          row.setAttribute("aria-hidden", "true");
        function pose(y, size) {
          var scale = size / height;
          return {
            transform:
              "translateY(" +
              (y - m.base) +
              "px) scale(" +
              (0.94 + 0.06 * scale) +
              "," +
              scale +
              ")",
            opacity: scale,
          };
        }
        m.animation = row.animate(
          [pose(m.from, m.size), pose(m.to, m.endSize)],
          {
            duration: 380,
            easing: "cubic-bezier(.34,.05,.24,1)",
            fill: "both",
          },
        );
        if (start != null) m.animation.startTime = start;
        searchMotion.set(row, m);
        m.animation.onfinish = function () {
          stopSearchMotion(row, m);
        };
      });
    }
    searchBar.classList.toggle("has-q", terms.length > 0);
    var count = terms.length ? shown + " / " + list.length : "";
    if (searchCount.textContent !== count) searchCount.textContent = count;
    emptyEl.classList.toggle("show", terms.length > 0 && shown === 0);
    if (alignSearch) queueSearchViewport();
  }
  var metaRows = null,
    metaCursor = 0,
    metaBusy = false;
  function loadAllMeta() {
    if (
      allMetaAsked ||
      metaBusy ||
      destroyed ||
      !searchBar.classList.contains("open")
    )
      return;
    if (!metaRows) metaRows = Array.prototype.slice.call(listEl.children);
    var end = Math.min(metaCursor + 40, metaRows.length),
      pending = [];
    metaBusy = true;
    for (; metaCursor < end; metaCursor++) {
      var row = metaRows[metaCursor],
        name = row._leoFile;
      var path = cur ? cur + "/" + name : name;
      if (row.parentNode === listEl && !AP_META[path])
        pending.push(fetchRow(row, path));
    }
    function fetchRow(row, path) {
      return apFetchMeta(path).then(function (m) {
        if (!destroyed && row.parentNode === listEl) fillRowText(row, m);
      });
    }
    Promise.all(pending).then(function () {
      metaBusy = false;
      if (destroyed) return;
      if (pending.length) scheduleFilter();
      if (metaCursor === metaRows.length) {
        metaRows = null;
        allMetaAsked = true;
        return;
      }
      openT = setTimeout(loadAllMeta, 16);
    });
  }
  var searchPanel = gid("viewer"),
    alignSearch = false,
    alignAnim = 0,
    lastReveal = 0;
  function searchTarget(box) {
    if (box === wrapEl) return 0;
    return Math.max(
      0,
      box.scrollTop +
        searchBar.getBoundingClientRect().top -
        box.getBoundingClientRect().top -
        1,
    );
  }
  function fitSearchViewport() {
    searchFrame = 0;
    if (!searchBar.classList.contains("open")) return;
    var vv = window.visualViewport,
      pTop = "",
      pH = "";
    if (vv && window.innerHeight - vv.height > 80) {
      pTop = Math.round(vv.offsetTop) + "px";
      pH = Math.round(vv.height) + "px";
    }
    if (searchPanel.style.top !== pTop) searchPanel.style.top = pTop;
    if (searchPanel.style.height !== pH) searchPanel.style.height = pH;
    if (alignSearch && !alignAnim) {
      var box = activeScroller(),
        top = searchTarget(box);
      if (Math.abs(box.scrollTop - top) > 1) box.scrollTop = top;
    }
  }
  function stopAlignAnim() {
    if (alignAnim) {
      cancelAnimationFrame(alignAnim);
      alignAnim = 0;
    }
  }
  function glideTo(box, to) {
    stopAlignAnim();
    var from = box.scrollTop,
      dist = to - from;
    if (Math.abs(dist) <= 1) return;
    if (searchReduce && searchReduce.matches) {
      box.scrollTop = to;
      return;
    }
    var dur = Math.round(
        Math.min(480, Math.max(300, 220 + Math.sqrt(Math.abs(dist)) * 7)),
      ),
      t0 = 0;
    function frame(t) {
      if (!t0) t0 = t;
      var p = Math.min(1, (t - t0) / dur);
      box.scrollTop = from + dist * (1 - Math.pow(1 - p, 3));
      if (p < 1) alignAnim = requestAnimationFrame(frame);
      else {
        alignAnim = 0;
        queueSearchViewport();
      }
    }
    alignAnim = requestAnimationFrame(frame);
  }
  function releaseAlignment() {
    if (Date.now() - lastReveal < 450) return;
    alignSearch = false;
    stopAlignAnim();
  }
  on(scroller, "wheel", releaseAlignment, { passive: true });
  on(scroller, "touchmove", releaseAlignment, { passive: true });
  on(scroller, "pointerdown", function (e) {
    if (e.target === activeScroller()) releaseAlignment();
  });
  on(scroller, "keydown", function (e) {
    if (
      e.target !== searchIn &&
      /^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(e.key)
    )
      releaseAlignment();
  });
  function queueSearchViewport() {
    if (!searchFrame && searchBar.classList.contains("open"))
      searchFrame = requestAnimationFrame(fitSearchViewport);
  }
  if (window.visualViewport) {
    on(window.visualViewport, "resize", queueSearchViewport);
    on(window.visualViewport, "scroll", queueSearchViewport);
  }
  on(window, "resize", queueSearchViewport);
  var searchObserver =
    window.ResizeObserver &&
    new ResizeObserver(function () {
      if (alignSearch) queueSearchViewport();
    });
  if (searchObserver) searchObserver.observe(main, { box: "border-box" });
  function relock() {
    if (!alignSearch || alignAnim || Date.now() - lastReveal > 1800) return;
    var box = activeScroller();
    if (Math.abs(box.scrollTop - searchTarget(box)) > 1) queueSearchViewport();
  }
  on(scroller, "scroll", relock, { passive: true });
  on(wrapEl, "scroll", relock, { passive: true });

  function focusSearch() {
    try {
      searchIn.focus({ preventScroll: true });
    } catch (e) {
      searchIn.focus();
    }
  }
  var focusT = 0,
    laterFocus =
      !!(window.matchMedia && matchMedia("(pointer: coarse)").matches) &&
      !(
        /iP(hone|ad|od)/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
      );
  function revealSearch(later) {
    var box = activeScroller();
    lastReveal = Date.now();
    alignSearch = false;
    fitSearchViewport();
    alignSearch = true;
    clearTimeout(focusT);
    if (later)
      focusT = setTimeout(function () {
        if (!destroyed && searchBar.classList.contains("open")) focusSearch();
      }, 340);
    else focusSearch();
    glideTo(box, searchTarget(box));
  }
  on(searchIn, "focus", function () {
    if (!alignSearch) revealSearch();
  });
  on(searchIn, "click", function () {
    if (!alignSearch) revealSearch();
  });
  function openSearch() {
    if (lyrOn) {
      lyrWant = false;
      lyrSyncMode();
    }
    if (!searchBar.classList.contains("open")) {
      root.classList.add("ap-search-open");
      searchBar.classList.add("open");
      q(".ap-sbtn").classList.add("on");
      revealSearch(laterFocus);
      if (searchIn.value) queueFilter();
      openT = setTimeout(loadAllMeta, 440);
      setTimeout(queueSearchViewport, 480);
    } else focusSearch();
    queueSearchViewport();
  }
  function closeSearch() {
    searchIn.blur();
    clearTimeout(openT);
    clearTimeout(filterT);
    filterT = 0;
    clearTimeout(focusT);
    cancelAnimationFrame(searchFrame);
    searchFrame = 0;
    alignSearch = false;
    stopAlignAnim();
    searchPanel.style.top = "";
    searchPanel.style.height = "";
    root.classList.remove("ap-search-open");
    searchBar.classList.remove("open");
    q(".ap-sbtn").classList.remove("on");
    applyFilter();
  }
  function holdBar() {
    var box = activeScroller(),
      to = searchTarget(box);
    alignSearch = true;
    lastReveal = Date.now();
    if (Math.abs(box.scrollTop - to) > 1) glideTo(box, to);
  }
  on(searchIn, "input", function () {
    queueFilter();
    holdBar();
  });
  on(searchIn, "keydown", function (e) {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (searchIn.value) {
        searchIn.value = "";
        applyFilter();
      } else closeSearch();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filterFrame) applyFilter();
      var first = [].slice.call(listEl.children).findIndex(function (r) {
        return !r.classList.contains("hide");
      });
      if (first >= 0) {
        playIdx(first, first > idx ? 1 : -1);
        searchIn.blur();
      }
    }
  });
  function clearSearchNow() {
    if (!searchIn.value) {
      focusSearch();
      return;
    }
    searchIn.value = "";
    searchBar.classList.remove("has-q");
    queueFilter();
    focusSearch();
  }
  on(q(".ap-sclr"), "pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    clearSearchNow();
  });
  on(q(".ap-sclr"), "click", function (e) {
    if (e.detail === 0) clearSearchNow();
  });

  var sessArt = {},
    sessArtOrder = [];
  function artDataUrl(path) {
    if (sessArt[path]) return Promise.resolve(sessArt[path]);
    return apiFetch(apCoverUrl(path, 600))
      .then(function (r) {
        if (!r.ok) throw new Error("cover");
        return r.blob();
      })
      .then(function (b) {
        return new Promise(function (res, rej) {
          var fr = new FileReader();
          fr.onload = function () {
            res(fr.result);
          };
          fr.onerror = rej;
          fr.readAsDataURL(b);
        });
      })
      .then(function (u) {
        sessArt[path] = u;
        sessArtOrder.push(path);
        while (sessArtOrder.length > 6) delete sessArt[sessArtOrder.shift()];
        return u;
      });
  }
  function setSessionMeta(m, path) {
    function put(art) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: m.title || base(list[idx]),
          artist: m.artist || "Project Leo",
          album: m.album || "",
          artwork: art,
        });
      } catch (e) {}
    }
    put([]);
    if (!(m.cover || m.probeCover)) return;
    artDataUrl(path)
      .then(function (u) {
        if (destroyed || path !== fp(idx)) return;
        put([{ src: u, sizes: "600x600" }]);
      })
      .catch(function () {});
  }
  function applyMeta(m, path, sync) {
    var fname = base(list[idx]);
    if (!m.cover && m.probeCover) dropCover();
    setCover(path, !!(m.cover || m.probeCover), function () {
      if (destroyed || path !== fp(idx)) return;
      paintInfo(m, fname);
      if (sync) animateSwap(sync.dir);
    });
    if ("mediaSession" in navigator) setSessionMeta(m, path);
    var row = listEl.children[idx];
    if (row) fillRowText(row, m);
  }
  function lyrProbe(path, cb) {
    var d = lyrCache[path],
      m = AP_META[path],
      done = false;
    function fin(v) {
      if (done) return;
      done = true;
      cb(v);
    }
    if (d) {
      fin(!d.err && d.lines.length > 0);
      return;
    }
    if (m && m.lyr !== undefined) {
      fin(!!m.lyr);
      return;
    }
    setTimeout(function () {
      fin(true);
    }, 900);
    apiFetch(api("/api/lyrics?path=" + encodeURIComponent(path) + fvq(path)), {
      cache: "no-store",
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j || j.error || !Array.isArray(j.lines)) {
          fin(true);
          return;
        }
        lyrCache[path] = j;
        fin(j.lines.length > 0);
      })
      .catch(function () {
        fin(true);
      });
  }
  function playIdx(i, dir, skipping, auto) {
    var token = ++lyrGate;
    clearTimeout(lyrCloseT);
    if (!lyrOn || destroyed || list[i] === undefined) {
      playNow(i, dir, skipping, auto);
      return;
    }
    lyrProbe(fp(i), function (has) {
      if (destroyed || token !== lyrGate) return;
      if (has) {
        playNow(i, dir, skipping, auto);
        return;
      }
      lyrWant = false;
      lyrSyncMode();
      lyrCloseT = setTimeout(function () {
        if (!destroyed && token === lyrGate) playNow(i, dir, skipping, auto);
      }, LYR_MS + 40);
    });
  }
  function playNow(i, dir, skipping, auto) {
    if (!skipping) failedMusic.clear();
    blocked = null;
    stopMusicStream();
    musicPlan = null;
    musicMode = "";
    musicBase = 0;
    musicChoices = [];
    musicResume = 0;
    musicNative = false;
    au.pause();
    au.removeAttribute("src");
    au.load();
    pend = true;
    idx = i;
    lastDir = dir < 0 ? -1 : 1;
    var mine = ++seq;
    clearTimeout(loadT);
    propSync();
    var path = fp(idx),
      name = list[idx],
      cached = AP_META[path];
    vPath = path;
    if (!lyrOn) lyrWant = false;
    lyrBegin(path);
    markCurrent();
    icons();
    prog.style.width = "0%";
    knob.style.left = "0%";
    q(".ap-cur").textContent = "0:00";
    q(".ap-tot").textContent = "--:--";
    var sync = { dir: dir || 0 },
      usedSync = false,
      got = false,
      fb = 0,
      due = false,
      started = false,
      metaWait = 0,
      refused = false;
    function begin(m) {
      if (destroyed || mine !== seq) return;
      if (m && m.unsupported) {
        if (refused) return;
        refused = started = true;
        musicBlocked("leo", m.fmt, m.why, auto);
        return;
      }
      if (started) return;
      started = true;
      var nativeSrc =
        "/api/view?path=" +
        encodeURIComponent(path) +
        fvq(path) +
        leoAnalyzer.mediaQuery(path);
      if (m && m.ch > 6) {
        apiFetch(api("/api/vtracks?path=" + encodeURIComponent(path)), {
          cache: "no-store",
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (d) {
            if (destroyed || mine !== seq) return;
            var t = d && d.audio && d.audio[0],
              modes = (t && t.modes) || [];
            var mode =
              t && t.supported !== false
                ? modes.indexOf("flac") >= 0
                  ? "flac"
                  : modes.indexOf("opus") >= 0
                    ? "opus"
                    : ""
                : "";
            if (mode) {
              musicPlan = d;
              musicChoices = [];
              streamMusic(mode, 0, true);
            } else playMusicSource(nativeSrc, true);
          })
          .catch(function () {
            if (!destroyed && mine === seq) playMusicSource(nativeSrc, true);
          });
        return;
      }
      if (/\.(wav|wave|bwf|aif|aiff|aifc)$/i.test(path)) {
        apiFetch(api("/api/vtracks?path=" + encodeURIComponent(path)), {
          cache: "no-store",
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (d) {
            if (destroyed || mine !== seq) return;
            var t = d && d.audio && d.audio[0];
            if (
              t &&
              t.uncompressed &&
              t.native === false &&
              t.supported !== false &&
              (t.modes || []).indexOf("flac") >= 0
            ) {
              musicPlan = d;
              musicChoices = [];
              streamMusic("flac", 0, true);
            } else playMusicSource(nativeSrc, true);
          })
          .catch(function () {
            if (!destroyed && mine === seq) playMusicSource(nativeSrc, true);
          });
        return;
      }
      playMusicSource(nativeSrc, true);
    }
    if (cached) applyMeta(cached, path, sync);
    else {
      dropCover();
      fb = setTimeout(function () {
        if (destroyed || mine !== seq || got) return;
        usedSync = true;
        applyMeta({}, path, sync);
      }, 300);
      apFetchMeta(path, true).then(function (m) {
        got = true;
        clearTimeout(fb);
        if (!destroyed && mine === seq) {
          applyMeta(m, path, usedSync ? null : sync);
          if (due || m.unsupported) {
            clearTimeout(metaWait);
            begin(m);
          }
        }
      });
    }
    loadT = setTimeout(
      function () {
        if (destroyed || mine !== seq) return;
        due = true;
        var m = AP_META[path];
        if (m) begin(m);
        else
          metaWait = setTimeout(function () {
            begin(AP_META[path] || null);
          }, 900);
      },
      dir === 0 ? 0 : 140,
    );
    warmCover(idx - 1);
    warmCover(idx + 1);
  }
  function step(d, auto) {
    if (list.length < 2) return;
    if (shuffle) {
      var j;
      do {
        j = Math.floor(Math.random() * list.length);
      } while (j === idx);
      playIdx(j, 1, false, auto);
    } else playIdx((idx + d + list.length) % list.length, d, false, auto);
  }
  function prev() {
    if (musicTime() > 3) {
      musicSeek(0);
      return;
    }
    step(-1);
  }
  function toggle() {
    if (blocked && blocked.path === fp(idx)) {
      musicBlockedToast();
      return;
    }
    if (au.ended) {
      musicSeek(0);
    }
    if (au.paused) {
      var p = au.play();
      if (p && p.catch) p.catch(function () {});
    } else au.pause();
  }
  function setVol(v) {
    v = Math.max(0, Math.min(1, v));
    au.volume = v;
    au.muted = v === 0;
    try {
      localStorage.setItem("leo_vol", String(v));
    } catch (e) {}
  }
  function skip(s) {
    musicSeek(musicTime() + s);
  }

  on(au, "timeupdate", ui);
  on(au, "progress", ui);
  on(au, "durationchange", ui);
  on(au, "loadedmetadata", ui);
  [
    "loadstart",
    "waiting",
    "stalled",
    "canplay",
    "playing",
    "seeked",
    "seeking",
    "emptied",
    "suspend",
  ].forEach(function (ev) {
    on(au, ev, loadSync);
  });
  on(au, "play", icons);
  on(au, "pause", icons);
  on(au, "volumechange", icons);
  on(au, "ratechange", icons);
  on(au, "loadedmetadata", function () {
    if (au.playbackRate !== musicRate) au.playbackRate = musicRate;
  });
  on(au, "play", lpOutputResume);
  on(au, "playing", lpOutputResume);
  var musicClockAt = 0;
  function musicClockNow() {
    if (!musicURL) return;
    musicClockAt = Date.now() + 2500;
    lpAudioClock(musicURL, au, lpBufferedAt(au, au.currentTime));
  }
  on(au, "timeupdate", function () {
    if (musicURL && Date.now() >= musicClockAt) musicClockNow();
  });
  on(au, "play", musicClockNow);
  on(au, "pause", musicClockNow);
  on(au, "seeking", musicClockNow);
  on(document, "visibilitychange", musicClockNow);
  on(window, "pagehide", function () {
    if (musicURL) {
      musicBase = musicTime();
      stopMusicStream();
    }
  });
  on(window, "pageshow", function (e) {
    if (e.persisted && !destroyed && musicMode && !musicURL)
      streamMusic(musicMode, musicBase, !au.paused);
  });
  on(au, "error", musicError);
  on(au, "canplay", function () {
    clearTimeout(musicTimer);
  });
  function nativeStarted() {
    if (!musicURL && au.getAttribute("src") && !musicNative) {
      musicNative = true;
      propSync();
    }
  }
  on(au, "loadedmetadata", nativeStarted);
  on(au, "canplay", nativeStarted);
  function musicEnded() {
    if (destroyed || failedMusic.has(fp(idx))) return;
    icons();
    if (repeat === 2) {
      musicSeek(0);
      var p = au.play();
      if (p && p.catch) p.catch(function () {});
    } else if (shuffle || idx < list.length - 1 || repeat === 1) step(1, true);
  }
  on(au, "ended", function () {
    if (!musicURL || !dur() || musicTime() >= dur() - 0.5) {
      musicEnded();
      return;
    }
    var attempt = musicAttempt;
    apiFetch(api(musicURL + "&failure=1"), { cache: "no-store" })
      .then(function (r) {
        return r.json();
      })
      .then(function (d) {
        if (destroyed || attempt !== musicAttempt) return;
        if (d.error) musicFailed(d.error);
        else if (musicResume < 3) {
          musicResume++;
          streamMusic(musicMode, musicTime(), true);
        } else musicEnded();
      })
      .catch(function () {
        if (!destroyed && attempt === musicAttempt)
          musicFailed("Connection to the server was lost.");
      });
  });
  on(root, "click", function (e) {
    var row = e.target.closest(".ap-row");
    if (row) {
      if (Date.now() - lastReveal < 600) return;
      var i = rowIndex(row);
      if (i !== idx) playIdx(i, i > idx ? 1 : -1);
      else toggle();
      return;
    }
    var b = e.target.closest("button[data-a]");
    if (!b) return;
    var a = b.getAttribute("data-a");
    if (a === "play") toggle();
    else if (a === "prev") prev();
    else if (a === "next") step(1);
    else if (a === "shuf") {
      shuffle = !shuffle;
      icons();
    } else if (a === "rep") {
      repeat = (repeat + 1) % 3;
      icons();
    } else if (a === "mute") vol.press();
    else if (a === "speed") {
      var s = [0.75, 1, 1.25, 1.5, 2],
        k = s.indexOf(musicRate);
      musicRate = s[(k + 1) % s.length];
      au.defaultPlaybackRate = musicRate;
      au.playbackRate = musicRate;
    } else if (a === "props") musicProps();
    else if (a === "lyrics") toggleLyr();
    else if (a === "search") {
      if (searchBar.classList.contains("open")) closeSearch();
      else openSearch();
    }
    b.blur();
  });
  function toggleMute() {
    if (au.muted || au.volume === 0) {
      au.muted = false;
      if (au.volume === 0) au.volume = 0.6;
    } else au.muted = true;
  }
  var vol = vwVolWire(q(".ap-volwrap"), on, toggleMute, vwVolOk(au));
  on(volEl, "input", function () {
    setVol(parseFloat(volEl.value));
    vol.keep();
  });

  function activeScroller() {
    return root.classList.contains("wide") ? wrapEl : scroller;
  }
  var topShown = false,
    topRaf = 0,
    topJump = 0,
    topOff = null;
  function topUpdate() {
    topRaf = 0;
    var sc = activeScroller(),
      past = sc.scrollTop - searchTarget(sc);
    var want = !topJump && (topShown ? past > 140 : past > 260);
    if (want !== topShown) {
      topShown = want;
      topBtn.classList.toggle("show", want);
    }
  }
  function topCheck() {
    if (!topRaf) topRaf = requestAnimationFrame(topUpdate);
  }
  function stopJump() {
    if (!topJump) return;
    cancelAnimationFrame(topJump);
    topJump = 0;
    if (topOff) {
      topOff();
      topOff = null;
    }
    topCheck();
  }
  on(scroller, "scroll", topCheck, { passive: true });
  on(wrapEl, "scroll", topCheck, { passive: true });
  on(window, "resize", topCheck);
  var typingAtDown = false;
  on(topBtn, "pointerdown", function () {
    typingAtDown = document.activeElement === searchIn;
  });
  on(topBtn, "mousedown", function (e) {
    e.preventDefault();
  });
  on(topBtn, "click", function () {
    var sc = activeScroller(),
      from = sc.scrollTop;
    var to =
      typingAtDown && searchBar.classList.contains("open")
        ? Math.min(from, searchTarget(sc))
        : 0;
    typingAtDown = false;
    if (document.activeElement !== searchIn) topBtn.blur();
    if (from - to < 2) return;
    stopJump();
    topShown = false;
    topBtn.classList.remove("show");
    var dur =
      searchReduce && searchReduce.matches
        ? 0
        : Math.round(
            Math.min(700, Math.max(320, 220 + Math.sqrt(from - to) * 9)),
          );
    var t0 = 0,
      evs = ["wheel", "touchstart", "pointerdown", "keydown"];
    function cancel() {
      stopJump();
    }
    evs.forEach(function (n) {
      sc.addEventListener(n, cancel, { passive: true });
    });
    topOff = function () {
      evs.forEach(function (n) {
        sc.removeEventListener(n, cancel);
      });
    };
    function frame(t) {
      if (!t0) t0 = t;
      var p = dur ? Math.min(1, (t - t0) / dur) : 1;
      sc.scrollTop =
        to +
        (from - to) *
          (1 - (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2));
      if (p < 1) topJump = requestAnimationFrame(frame);
      else {
        topJump = 0;
        if (topOff) {
          topOff();
          topOff = null;
        }
        topCheck();
      }
    }
    topJump = requestAnimationFrame(frame);
  });

  on(document, "keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var tg = e.target;
    if (tg && tg.tagName === "INPUT" && tg.type !== "range") return;
    if (tg && tg.tagName === "BUTTON" && (e.key === " " || e.key === "Enter"))
      return;
    var k = e.key,
      h = true;
    if (k === " " || k === "k") toggle();
    else if (k === "ArrowLeft") skip(-5);
    else if (k === "ArrowRight") skip(5);
    else if (k === "ArrowUp") setVol((au.muted ? 0 : au.volume) + 0.05);
    else if (k === "ArrowDown") setVol(au.volume - 0.05);
    else if (k === "n" || k === "N") step(1);
    else if (k === "p" || k === "P") prev();
    else if (k === "m" || k === "M") au.muted = !au.muted;
    else if (k === "s" || k === "S") {
      shuffle = !shuffle;
      icons();
    } else if (k === "r" || k === "R") {
      repeat = (repeat + 1) % 3;
      icons();
    } else if (k === "l" || k === "L") {
      if (!lyrAvail) h = false;
      else toggleLyr();
    } else if (k === "/") openSearch();
    else h = false;
    if (h) e.preventDefault();
  });
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.setActionHandler("play", toggle);
      navigator.mediaSession.setActionHandler("pause", toggle);
      navigator.mediaSession.setActionHandler("previoustrack", prev);
      navigator.mediaSession.setActionHandler("nexttrack", function () {
        step(1);
      });
      navigator.mediaSession.setActionHandler("seekbackward", function () {
        skip(-10);
      });
      navigator.mediaSession.setActionHandler("seekforward", function () {
        skip(10);
      });
    } catch (e) {}
  }
  var offSize = vwSizeClasses(root);
  try {
    var sv = parseFloat(localStorage.getItem("leo_vol"));
    if (!isNaN(sv)) {
      au.volume = sv;
      au.muted = sv === 0;
    }
  } catch (e) {}
  var cmEl = null,
    cmRow = -1,
    cmAt = 0,
    cmX = 0,
    cmY = 0;
  function cmClose() {
    if (cmEl) cmEl.classList.remove("show");
    cmRow = -1;
  }
  function cmKill() {
    if (cmEl && cmEl.parentNode) cmEl.parentNode.removeChild(cmEl);
    cmEl = null;
  }
  function cmOpen(i, x, y) {
    if (!cmEl) {
      cmEl = document.createElement("div");
      cmEl.className = "ctx ap-ctx";
      cmEl.innerHTML =
        '<div class="ci" data-c="view"><i class="bi bi-eye"></i> View</div>' +
        '<div class="ci" data-c="dl"><i class="bi bi-download"></i> Download</div>' +
        '<div class="ctx-sep"></div>' +
        '<div class="ci" data-c="move"><i class="bi bi-folder-symlink"></i> Move to...</div>' +
        '<div class="ci" data-c="props"><i class="bi bi-info-circle"></i> Properties</div>' +
        '<div class="ctx-sep"></div>' +
        '<div class="ci dan" data-c="del"><i class="bi bi-trash3"></i> Delete</div>';
      gid("viewer").appendChild(cmEl);
    }
    cmRow = i;
    cmAt = Date.now();
    cmEl.classList.remove("hide");
    cmEl.classList.add("show");
    cmX = x;
    cmY = y;
    cmPlace();
    var ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName)) ae.blur();
  }
  function cmPlace() {
    if (!cmEl) return;
    var w = cmEl.offsetWidth,
      h = cmEl.offsetHeight;
    cmEl.style.left =
      Math.max(8, Math.min(cmX, window.innerWidth - w - 8)) + "px";
    cmEl.style.top =
      Math.max(8, Math.min(cmY, window.innerHeight - h - 8)) + "px";
  }
  function rowDelete(i) {
    var name = list[i],
      path = fp(i),
      dirAtDel = cur,
      wasCur = i === idx;
    if (protBlock([path], "delete")) return;
    if (!confirm('Delete "' + name + '"?')) return;
    var res = null,
      a0 = _vwApi;
    if (a0 && a0.remove) {
      try {
        res = a0.remove(name);
      } catch (e) {
        res = null;
      }
    }
    if (res && res.alreadyClosing) return;
    softDelete([path], 'Deleted "' + name + '"', function () {
      if (cur !== dirAtDel) return;
      var open = gid("viewer").classList.contains("show");
      if (open && res && (!res.empty || res.closing) && a0 && _vwApi === a0) {
        a0.restore(name, res.at, !wasCur);
        return;
      }
      openViewer(name, 0, res && res.empty);
    });
    if (res && res.empty && !res.closing) closeViewer();
  }
  function cmRun(c) {
    var i = cmRow;
    cmClose();
    if (i < 0 || i >= list.length) return;
    var name = list[i],
      path = fp(i);
    if (c === "view") {
      if (i !== idx) playIdx(i, i > idx ? 1 : -1);
      else if (au.paused) toggle();
    } else if (c === "dl") downloadFile(path, name);
    else if (c === "move") showMoveModal(path);
    else if (c === "props") showProps([path]);
    else if (c === "del") rowDelete(i);
  }
  on(listEl, "contextmenu", function (e) {
    var row = e.target.closest && e.target.closest(".ap-row");
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    var x = e.clientX,
      y = e.clientY;
    if (!x && !y) {
      var r = row.getBoundingClientRect();
      x = r.left + 48;
      y = r.top + r.height / 2;
    }
    cmOpen(rowIndex(row), x, y);
  });
  on(
    document,
    "click",
    function (e) {
      if (!cmEl || !cmEl.classList.contains("show")) return;
      e.stopPropagation();
      e.preventDefault();
      var it = e.target.closest && e.target.closest(".ap-ctx .ci");
      if (it) cmRun(it.getAttribute("data-c"));
      else if (Date.now() - cmAt > 350) cmClose();
    },
    true,
  );
  on(
    document,
    "keydown",
    function (e) {
      if (e.key === "Escape" && cmEl && cmEl.classList.contains("show")) {
        cmClose();
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
  function cmScroll() {
    if (Date.now() - cmAt > 900) cmClose();
  }
  on(scroller, "scroll", cmScroll, { passive: true });
  on(wrapEl, "scroll", cmScroll, { passive: true });
  on(window, "resize", function () {
    if (cmEl && cmEl.classList.contains("show")) cmPlace();
  });
  var lpT = 0,
    lpX = 0,
    lpY = 0,
    lpRow = null,
    lpFired = false;
  function lpClear() {
    clearTimeout(lpT);
    lpT = 0;
  }
  on(
    listEl,
    "touchstart",
    function (e) {
      lpClear();
      lpFired = false;
      var row = e.target.closest && e.target.closest(".ap-row");
      if (!row || e.touches.length !== 1) return;
      lpRow = row;
      lpX = e.touches[0].clientX;
      lpY = e.touches[0].clientY;
      lpT = setTimeout(function () {
        lpT = 0;
        if (!lpRow || !lpRow.parentNode) return;
        lpFired = true;
        cmOpen(rowIndex(lpRow), lpX, lpY);
      }, 420);
    },
    { passive: true },
  );
  on(
    listEl,
    "touchmove",
    function (e) {
      if (!lpT) return;
      var t = e.touches[0];
      if (Math.abs(t.clientX - lpX) > 10 || Math.abs(t.clientY - lpY) > 10)
        lpClear();
    },
    { passive: true },
  );
  on(
    listEl,
    "touchend",
    function () {
      lpClear();
      if (lpFired) cmAt = Date.now();
    },
    { passive: true },
  );
  on(listEl, "touchcancel", lpClear, { passive: true });

  renderList();
  playIdx(idx, 0);
  AP_HOOK = pruneUnsupported;
  var bgOrder = null,
    bgPos = 0;
  function bgMeta() {
    if (destroyed) return;
    if (!bgOrder) {
      bgOrder = [];
      for (var k = 1; k < list.length; k++)
        bgOrder.push(list[(idx + k) % list.length]);
    }
    var batch = [];
    while (bgPos < bgOrder.length && batch.length < 40) {
      var nm0 = bgOrder[bgPos++],
        pth = cur ? cur + "/" + nm0 : nm0;
      if (!AP_META[pth] && !AP_BAD[pth]) batch.push(apFetchMeta(pth));
    }
    if (batch.length)
      Promise.all(batch).then(function () {
        if (!destroyed) {
          pruneUnsupported();
          setTimeout(bgMeta, 40);
        }
      });
    else if (bgPos < bgOrder.length) bgMeta();
    else pruneUnsupported();
  }
  setTimeout(bgMeta, 250);

  var lastExit = null;
  _vwApi = {
    kind: "aud",
    popCurrentRow: function () {
      var row = listEl.children[idx];
      if (row)
        leoFileMotion(
          listEl,
          [],
          function () {
            return [row];
          },
          false,
          activeScroller(),
        );
    },
    remove: function (name) {
      var i = list.indexOf(name);
      if (i < 0) return null;
      if (lastExit) return { alreadyClosing: true };
      var row = listEl.children[i],
        was = i === idx;
      if (row) row._leoFile = name;
      var last = list.length === 1;
      if (!last) list.splice(i, 1);
      leoFileMotion(
        listEl,
        row ? [row] : [],
        function () {
          if (row) {
            visibleRows.delete(row);
            if (io) io.unobserve(row);
            row.remove();
          }
        },
        false,
        activeScroller(),
      );
      if (last) {
        var ghost = listEl._leoExits && listEl._leoExits.get(name);
        if (!ghost) return { at: i, empty: true };
        var exit = (lastExit = ghost._leoMotion),
          view = _vsw;
        exit.addEventListener("finish", function () {
          if (!destroyed && view === _vsw && lastExit === exit) closeViewer();
        });
        return { at: i, empty: true, closing: true };
      }
      var n = 0;
      if (was) {
        n = Math.min(i, list.length - 1);
        idx = n;
      } else if (i < idx) idx--;
      reindexFrom(i, -1);
      if (searchIn.value) applyFilter();
      if (was) {
        try {
          au.pause();
        } catch (e) {}
        playIdx(n, n >= i ? 1 : -1);
      }
      return { at: i };
    },
    restore: function (name, at, quiet) {
      if (lastExit) {
        lastExit = null;
        if (list[idx] === name) {
          insertRow(idx);
          return;
        }
        list.splice(idx, 1);
        quiet = false;
      }
      if (list.indexOf(name) >= 0) return;
      at = Math.max(0, Math.min(at, list.length));
      var d = at > idx ? 1 : -1;
      list.splice(at, 0, name);
      if (quiet && at <= idx) idx++;
      insertRow(at);
      reindexFrom(at, 1);
      if (!quiet)
        requestAnimationFrame(function () {
          if (!destroyed) playIdx(at, d);
        });
    },
  };

  return function destroy() {
    destroyed = true;
    AP_HOOK = null;
    window.propExtraFor = null;
    stopMusicStream();
    seq++;
    coverSeq++;
    pend.length = 0;
    lyrDestroy();
    coverOrder.forEach(function (o) {
      try {
        URL.revokeObjectURL(coverBlobs[o].url);
      } catch (e) {}
    });
    coverBlobs = {};
    clearTimeout(loadT);
    clearTimeout(filterT);
    clearTimeout(openT);
    coverQ.length = 0;
    cancelAnimationFrame(searchFrame);
    cancelAnimationFrame(filterFrame);
    if (searchObserver) searchObserver.disconnect();
    stopAlignAnim();
    searchPanel.style.top = "";
    searchPanel.style.height = "";
    searchMotion.forEach(function (motion, row) {
      stopSearchMotion(row, motion);
    });
    if (pendImg) {
      pendImg.onload = pendImg.onerror = null;
    }
    if (io) io.disconnect();
    vwOff(listeners);
    offSize();
    cmKill();
    gid("viewer").classList.remove("aud");
    document.body.classList.remove("ap-open");
    try {
      au.pause();
      au.removeAttribute("src");
      au.load();
    } catch (e) {}
    if ("mediaSession" in navigator) {
      [
        "play",
        "pause",
        "previoustrack",
        "nexttrack",
        "seekbackward",
        "seekforward",
      ].forEach(function (a) {
        try {
          navigator.mediaSession.setActionHandler(a, null);
        } catch (e) {}
      });
    }
  };
}

(function () {
  var SEL =
    "#viewer button, #viewer .ap-row, #viewer .lp-it, #viewer a, #viewer .lp-seek";
  var held = [];
  document.addEventListener(
    "pointerover",
    function (e) {
      if (e.pointerType !== "mouse" || !e.target.closest) return;
      var button = e.target.closest(".pv-bar button[data-touch]");
      if (button) button.removeAttribute("data-touch");
    },
    true,
  );
  function sweep(except) {
    [].forEach.call(
      document.querySelectorAll("#viewer .is-pressed"),
      function (n) {
        if (n !== except && held.indexOf(n) < 0)
          n.classList.remove("is-pressed");
      },
    );
  }
  document.addEventListener(
    "pointerdown",
    function (e) {
      var v = document.getElementById("viewer");
      if (!v || !v.classList.contains("show") || !e.target.closest) return;
      var t = e.target.closest(SEL);
      var photoButton = t && t.matches(".pv-bar button");
      if (photoButton) {
        t.toggleAttribute("data-touch", e.pointerType !== "mouse");
      }
      sweep(t);
      if (
        !t ||
        t.disabled ||
        (t.getAttribute && t.getAttribute("aria-disabled") === "true")
      )
        return;
      var t0 = Date.now(),
        done = false,
        cap = 0,
        bar = !!t.closest(".fbar");
      held.push(t);
      t.classList.add("is-pressed");
      var evs = [
        "pointerup",
        "pointercancel",
        "touchend",
        "touchcancel",
        "mouseup",
        "dragend",
        "contextmenu",
      ];
      function drop() {
        var i = held.indexOf(t);
        if (i >= 0) held.splice(i, 1);
        t.classList.remove("is-pressed");
        if (bar || t.tagName === "BUTTON") {
          try {
            t.blur();
          } catch (x) {}
        }
        void t.offsetWidth;
      }
      function end(event) {
        if (
          photoButton &&
          event &&
          event.pointerId != null &&
          event.pointerId !== e.pointerId
        )
          return;
        if (done) return;
        done = true;
        clearTimeout(cap);
        evs.forEach(function (n) {
          document.removeEventListener(n, end, true);
        });
        window.removeEventListener("blur", end);
        if (photoButton) t.removeEventListener("lostpointercapture", end);
        setTimeout(
          function () {
            drop();
            setTimeout(function () {
              if (held.indexOf(t) < 0) drop();
            }, 320);
          },
          Math.max(0, 140 - (Date.now() - t0)),
        );
      }
      evs.forEach(function (n) {
        document.addEventListener(n, end, true);
      });
      window.addEventListener("blur", end);
      if (photoButton) t.addEventListener("lostpointercapture", end);
      cap = setTimeout(end, bar ? 1500 : 4000);
    },
    true,
  );
})();
(function () {
  var v = gid("viewer");
  if (!v) return;
  function pin(e) {
    var t = e.target,
      c = t && t.classList;
    if (
      t === v ||
      t === gid("vbody") ||
      (c &&
        (c.contains("ap") ||
          c.contains("lp") ||
          c.contains("pv") ||
          c.contains("pd")))
    ) {
      if (t.scrollTop) t.scrollTop = 0;
      if (t.scrollLeft) t.scrollLeft = 0;
    }
  }
  v.addEventListener("scroll", pin, true);
  function unstick() {
    [].forEach.call(document.querySelectorAll(".is-pressed"), function (n) {
      n.classList.remove("is-pressed");
    });
  }
  document.addEventListener("visibilitychange", unstick);
  window.addEventListener("pagehide", unstick);
  ["pointerup", "pointercancel", "touchcancel"].forEach(function (ev) {
    document.addEventListener(
      ev,
      function (e) {
        if (e.pointerType === "mouse") return;
        setTimeout(function () {
          var a = document.activeElement;
          if (a && a.tagName === "BUTTON") a.blur();
          unstick();
        }, 200);
      },
      true,
    );
  });
})();

(function () {
  var cur = "",
    timer = 0;
  function send(path, end) {
    try {
      apiFetch(
        api(
          "/api/viewing?path=" +
            encodeURIComponent(path) +
            (end ? "&end=1" : ""),
        ),
        { cache: "no-store", keepalive: true },
      ).catch(function () {});
    } catch (e) {}
  }
  function tick() {
    var open =
      gid("viewer") &&
      gid("viewer").classList.contains("show") &&
      typeof vPath === "string" &&
      vPath;
    var now = open ? vPath : "";
    if (cur && cur !== now) send(cur, true);
    if (now) send(now, false);
    cur = now;
  }
  timer = setInterval(tick, 3000);
  setTimeout(tick, 800);
  window.addEventListener("pagehide", function () {
    if (cur) send(cur, true);
  });
})();
